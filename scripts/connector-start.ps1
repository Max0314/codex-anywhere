# Task Scheduler must start a GUI host. PowerShell's own -WindowStyle
# runs too late to prevent Windows Terminal allocating a visible window.
function Write-ConnectorLauncher([string]$Path,[string]$Script,[switch]$Apply, [guid]$Attempt) {
    $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $command = '"""'+$powershell+'"" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""'+$Script+'""'
    if($Apply){
        if(!$Attempt -or $Attempt -eq [guid]::Empty){throw 'Missing update attempt'}
        $command += ' -Apply -Attempt '+$Attempt.ToString()
    }
    # Wait and forward the exit code so IgnoreNew and failure recovery still work.
    $code = 'Set shell = CreateObject("WScript.Shell")' + [Environment]::NewLine + 'WScript.Quit shell.Run('+$command+'", 0, True)'
    [IO.File]::WriteAllText($Path,$code,[Text.UnicodeEncoding]::new($false,$true))
}

# Verify the host before draining a working installation. Some Windows
# policies disable VBScript even when wscript.exe exists.
function Assert-ConnectorLauncher([string]$Directory) {
    $file = Join-Path $Directory ('check-'+[Guid]::NewGuid().ToString('N')+'.vbs')
    [IO.File]::WriteAllText($file,'WScript.Quit 42',[Text.Encoding]::ASCII)
    try {
        $check = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32/wscript.exe') -ArgumentList ('//B //NoLogo "'+$file+'"') -WindowStyle Hidden -PassThru
        try {
            if(!$check.WaitForExit(5000) -or $check.ExitCode -ne 42){throw 'Windows Script Host is unavailable.'}
        } finally { $check.Dispose() }
    } finally { [IO.File]::Delete($file) }
}

function New-ConnectorTaskAction([string]$Launcher) {
    $hostPath = Join-Path $env:SystemRoot 'System32/wscript.exe'
    New-ScheduledTaskAction -Execute $hostPath -Argument ('//B //NoLogo "'+$Launcher+'"') -WorkingDirectory (Split-Path -Parent $Launcher)
}

function Start-ConnectorRuntime([string]$InstallBase) {
    $task = Get-ScheduledTask -TaskName 'Codex Anywhere Connector' -ErrorAction SilentlyContinue
    if($task) {
        try { Start-ScheduledTask -TaskName 'Codex Anywhere Connector' -ErrorAction Stop; return } catch { }
    }
    $fallback = Join-Path $InstallBase 'startup.vbs'
    if(Test-Path -LiteralPath $fallback) {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32/wscript.exe') -ArgumentList ('//B //NoLogo "'+$fallback+'"') -WindowStyle Hidden
    } else {
        $info = New-Object Diagnostics.ProcessStartInfo
        $info.FileName = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
        $info.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+(Join-Path $InstallBase 'launch.ps1')+'"'
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        [Diagnostics.Process]::Start($info).Dispose()
    }
}
