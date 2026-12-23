# A scanner can hold the staged files or pointer briefly. Retry only Windows
# lock errors. Directory.Move can report IOException/5 for an open child.
function Invoke-ConnectorFileOperation([scriptblock]$Operation, [switch]$DirectoryMove) {
    for($attempt=0; ;$attempt++) {
        try { & $Operation; return } catch {
            $failure = $_.Exception.GetBaseException()
            $code = $failure.HResult -band 0xffff
            $heldChild = $DirectoryMove -and $failure -is [IO.IOException] -and $code -eq 5
            if(($code -notin @(32,33) -and -not $heldChild) -or $attempt -ge 4){ throw }
            Start-Sleep -Milliseconds (150 * [Math]::Pow(2,$attempt))
        }
    }
}

function Write-ConnectorPointer($Path, $Value) {
    [IO.File]::WriteAllText(($Path+'.tmp'),($Value | ConvertTo-Json),[Text.UTF8Encoding]::new($true))
    Invoke-ConnectorFileOperation { Move-Item -LiteralPath ($Path+'.tmp') -Destination $Path -Force -ErrorAction Stop }
}

function Assert-ConnectorChildPath([string]$Path, [string]$Parent) {
    $resolved = [IO.Path]::GetFullPath($Path)
    $prefix = [IO.Path]::GetFullPath($Parent).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
    if (-not $resolved.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid Connector installation path' }
    return $resolved
}

function Install-ConnectorFiles([string]$Payload, [string]$InstallBase) {
    $metadata = Get-Content -LiteralPath (Join-Path $Payload 'connector-release.json') -Raw | ConvertFrom-Json
    if ($metadata.version -notmatch '^\d+\.\d+\.\d+[-.a-zA-Z0-9]*$') { throw 'Invalid Connector version' }
    foreach ($file in @('runtime/node.exe','build/connector/index.js','scripts/connector-settings.ps1','release.pub')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Payload $file) -PathType Leaf)) { throw ('安装文件不完整：'+$file) }
    }
    $versions = Join-Path $InstallBase 'versions'
    New-Item -ItemType Directory -Path $versions -Force | Out-Null
    $destination = Assert-ConnectorChildPath (Join-Path $versions $metadata.version) $versions
    $pointerPath = Join-Path $InstallBase 'current.json'
    $old = if(Test-Path -LiteralPath $pointerPath){ Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json }else{ $null }
    $previous = if($old){ Assert-ConnectorChildPath $old.current $versions }else{ '' }
    if([IO.Path]::GetFullPath($Payload) -eq $destination) {
        Write-ConnectorPointer $pointerPath @{current=$destination;previous=if($previous -eq $destination){$old.previous}else{$previous};pending=$true}
        return @{root=$destination;pointer=$pointerPath;old=$old;backup='';version=$metadata.version}
    }
    $Payload = Assert-ConnectorChildPath $Payload (Join-Path $InstallBase 'staging')
    $backup = ''
    if(Test-Path -LiteralPath $destination) {
        $backup = Assert-ConnectorChildPath ($destination+'.previous-'+[Guid]::NewGuid().ToString('N')) $versions
        Invoke-ConnectorFileOperation { [IO.Directory]::Move($destination, $backup) } -DirectoryMove
        if($previous -eq $destination){ $previous = $backup }
    }
    try {
        Invoke-ConnectorFileOperation { [IO.Directory]::Move($Payload, $destination) } -DirectoryMove
        Write-ConnectorPointer $pointerPath @{current=$destination;previous=$previous;pending=$true}
        return @{root=$destination;pointer=$pointerPath;old=$old;backup=$backup;version=$metadata.version}
    } catch {
        Restore-ConnectorFiles @{root=$destination;pointer=$pointerPath;old=$old;backup=$backup} $InstallBase
        throw
    }
}

function Restore-ConnectorFiles($Transaction, [string]$InstallBase) {
    $versions = Join-Path $InstallBase 'versions'
    $destination = Assert-ConnectorChildPath $Transaction.root $versions
    if($Transaction.backup) {
        $backup = Assert-ConnectorChildPath $Transaction.backup $versions
        if(Test-Path -LiteralPath $destination) {
            $failed = Assert-ConnectorChildPath ($destination+'.failed-'+[Guid]::NewGuid().ToString('N')) $versions
            Move-Item -LiteralPath $destination -Destination $failed
        }
        Move-Item -LiteralPath $backup -Destination $destination
    }
    if($Transaction.old){ Write-ConnectorPointer $Transaction.pointer $Transaction.old }
    elseif(Test-Path -LiteralPath $Transaction.pointer){ Remove-Item -LiteralPath $Transaction.pointer -Force }
}
