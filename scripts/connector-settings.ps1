[CmdletBinding()]
param([switch]$Background, [switch]$Bind)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$appRoot = Split-Path -Parent $PSScriptRoot
$stateRoot = Join-Path $env:USERPROFILE '.codex-anywhere'
$configFile = Join-Path $stateRoot 'connector.json'
New-Item -ItemType Directory -Path $stateRoot -Force | Out-Null
if (-not (Test-Path -LiteralPath $configFile)) {
    @{bridgeUrl='wss://codex.fribench.cn/ws/connector';deviceId=('pc-'+[Guid]::NewGuid().ToString('N'));deviceLabel=$env:COMPUTERNAME;networkAccess=$false;allowFullAccess=$false} | ConvertTo-Json | Set-Content -LiteralPath $configFile -Encoding UTF8
}
$config = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
$keyFile = Join-Path $stateRoot 'connector-device-key.dpapi'
if (-not (Test-Path -LiteralPath $keyFile)) {
    $key = [byte[]]::new(32)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($key)
    [IO.File]::WriteAllText($keyFile,[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($key,$null,'CurrentUser')))
    $rng.Dispose()
    [Array]::Clear($key,0,$key.Length)
}
$key = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String([IO.File]::ReadAllText($keyFile)),$null,'CurrentUser')
$env:BRIDGE_DEVICE_PRIVATE_KEY = ([BitConverter]::ToString($key) -replace '-','').ToLowerInvariant()
[Array]::Clear($key,0,$key.Length)
$env:BRIDGE_DEVICE_ID = $config.deviceId
$env:BRIDGE_DEVICE_LABEL = $config.deviceLabel
$env:BRIDGE_OWNER_MODE = '1'
$env:BRIDGE_CONFIG_FILE = $configFile
$releaseFile = Join-Path $appRoot 'connector-release.json'
if(Test-Path -LiteralPath $releaseFile){$env:BRIDGE_INSTALL_VERSION = (Get-Content -LiteralPath $releaseFile -Raw | ConvertFrom-Json).version}
$env:BRIDGE_INSTALL_ROOT = $appRoot
if (-not $env:BRIDGE_URL) { $env:BRIDGE_URL = 'wss://codex.fribench.cn/ws/connector' }
$env:CODEX_NETWORK_ACCESS = if($config.networkAccess){'1'}else{'0'}
$env:CODEX_ALLOW_FULL_ACCESS = if($config.allowFullAccess){'1'}else{'0'}
$node = Join-Path $appRoot 'runtime/node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = (Get-Command node.exe).Source }
if($Background){
    # WinPS 5.1 can turn native stderr into terminating ErrorRecords under Stop.
    # Keep the child independent of PowerShell's native-command redirection.
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $node
    $info.Arguments = '"'+(Join-Path $appRoot 'build/connector/index.js')+'"'
    $info.WorkingDirectory = $appRoot
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $outputLog = [IO.FileStream]::new((Join-Path $stateRoot 'connector-runtime.log'),'Create','Write','ReadWrite',1)
    $errorLog = [IO.FileStream]::new((Join-Path $stateRoot 'connector-errors.log'),'Create','Write','ReadWrite',1)
    try {
        $child = [Diagnostics.Process]::Start($info)
        Remove-Item Env:BRIDGE_DEVICE_PRIVATE_KEY -ErrorAction SilentlyContinue
        $output = $child.StandardOutput.BaseStream.CopyToAsync($outputLog)
        $errors = $child.StandardError.BaseStream.CopyToAsync($errorLog)
        $child.WaitForExit()
        $output.GetAwaiter().GetResult()
        $errors.GetAwaiter().GetResult()
        $code = $child.ExitCode
        $child.Dispose()
    } finally {
        $outputLog.Dispose()
        $errorLog.Dispose()
    }
    exit $code
}
if($Bind){
    & $node (Join-Path $appRoot 'build/connector/owner-bind.js')
    exit $LASTEXITCODE
}
Remove-Item Env:BRIDGE_DEVICE_PRIVATE_KEY -ErrorAction SilentlyContinue
function Start-WindowCommand($File,$Arguments) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName=$File
    $info.Arguments=$Arguments
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true
    $info.RedirectStandardError=$true
    $info.StandardOutputEncoding=[Text.UTF8Encoding]::new($false)
    $info.StandardErrorEncoding=[Text.UTF8Encoding]::new($false)
    $child=[Diagnostics.Process]::Start($info)
    return @{process=$child; output=$child.StandardOutput.ReadToEndAsync(); errors=$child.StandardError.ReadToEndAsync()}
}

$installBase = Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector'
$pointerPath = Join-Path $installBase 'current.json'
$settingsFile = $PSCommandPath
. (Join-Path $PSScriptRoot 'connector-window.ps1')
function Start-Action($Kind,$File,$Arguments,$Text) {
    if($view.action){return}
    try {
        $pointer = Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json
        if($pointer.pending -or $pointer.current -ne $appRoot){
            $view.nextProbe = [datetime]::MinValue
            Show-Notice '正在切换版本，请稍候…'
            return
        }
        $view.action = Start-WindowCommand $File $Arguments
        $view.kind = $Kind
        Show-Notice $Text
        Show-ConnectorState $view.state
    } catch { Show-Notice '操作未能启动，请稍后重试。' }
}
$modeMenu.Add_SelectionChangeCommitted({
    if($modeMenu.SelectedIndex -lt 0){return}
    $mode = $modes[$modeMenu.SelectedIndex]
    if($mode -eq $view.state.update.mode){return}
    Start-Action 'mode' $node ('"'+(Join-Path $appRoot 'build/connector/owner-cli.js')+'" update --mode '+$mode) '正在保存…'
})
foreach($row in $rows.Values){
    $row.link.Add_LinkClicked({
        param($sender,$eventArgs)
        $dialog = New-Object Windows.Forms.OpenFileDialog
        $dialog.Title = '选择 '+$toolNames[$sender.Tag]+' 可执行文件'
        $dialog.Filter = '应用程序 (*.exe)|*.exe'
        $dialog.RestoreDirectory = $true
        $view.modal = $true
        try {
            if($dialog.ShowDialog($form) -ne [Windows.Forms.DialogResult]::OK){return}
            Start-Action 'configure' $node ('"'+(Join-Path $appRoot 'build/connector/owner-cli.js')+'" configure '+$sender.Tag+' --bin "'+$dialog.FileName+'"') '正在检测工具…'
        } finally { $view.modal = $false; $dialog.Dispose() }
    })
}
$login.Add_Click({
    $ps = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    Start-Action 'bind' $ps ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$settingsFile+'" -Bind') '请在浏览器登录并确认这台电脑。'
})
$update.Add_Click({
    $flag = if($update.Tag){' --install'}else{''}
    $kind = if($update.Tag){'install'}else{'check'}
    $text = if($update.Tag){'正在下载安装…'}else{'正在检查更新…'}
    Start-Action $kind $node ('"'+(Join-Path $appRoot 'build/connector/owner-update.js')+'"'+$flag) $text
})
function Complete-Action {
    $ok = $view.action.process.ExitCode -eq 0
    $message = if($ok){$view.action.output.Result.Trim()}else{$view.action.errors.Result.Trim()}
    $view.action.process.Dispose()
    $view.action = $null
    $view.install = $ok -and $view.kind -eq 'check' -and $message.StartsWith('可更新至 ')
    $notice = if($view.kind -eq 'bind'){
        if($ok){'已绑定这台电脑'}
        elseif($message -match 'bind_expired'){'确认超时，请重新登录。'}
        elseif($message -match 'bind_account_denied'){'请使用与手机相同的 Fribench 账号确认。'}
        elseif($message -match 'bind_browser_failed'){'请检查 Windows 默认浏览器后重试。'}
        else{'暂时无法连接，请检查网络后重新登录。'}
    }elseif($view.kind -eq 'configure'){
        if($ok){'已保存，正在检测工具…'}else{'请选择工具的可执行文件。'}
    }elseif($view.kind -eq 'mode'){
        if($ok){'已保存更新方式'}else{'保存失败，请稍后重试。'}
    }elseif(!$ok){
        if($view.kind -eq 'install'){'安装未完成，请在任务和文件传输结束后重试。'}else{'暂时无法检查更新，请稍后重试。'}
    }elseif($view.install){'发现新版本，可安装更新'}
    elseif($view.kind -eq 'install'){'已安装更新'}else{'已是最新版本'}
    Show-Notice $notice
    $view.kind = ''
    $view.nextProbe = [datetime]::MinValue
}
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 400
$timer.Add_Tick({
    if($view.modal -or $modeMenu.DroppedDown){return}
    if($view.action){
        if(!$view.action.process.HasExited){return}
        Complete-Action
        # A probe started before the click can report a stale mode or tool path.
        if($view.probe){$view.probe.process.Dispose(); $view.probe = $null}
    }
    if($detail.Visible -and [datetime]::UtcNow -ge $view.until){Show-Notice ''}
    if($view.probe -and $view.probe.process.HasExited){
        $state = $null
        try {
            if($view.probe.process.ExitCode -eq 0){
                $state = $view.probe.output.Result | ConvertFrom-Json
                if($state.version -ne $env:BRIDGE_INSTALL_VERSION){
                    $pointer = Get-Content -LiteralPath $pointerPath -Raw | ConvertFrom-Json
                    # Never bring a background window to the foreground on update.
                    if($form.ContainsFocus -and (Test-WindowRefresh $state $pointer)){
                        $view.reload = $true
                        $form.Close()
                        return
                    }
                    $state = $null
                }
            }
        } catch { $state = $null }
        finally { $view.probe.process.Dispose(); $view.probe = $null }
        Show-ConnectorState $state
        $seconds = if($state.connected){10}else{5}
        $view.nextProbe = [datetime]::UtcNow.AddSeconds($seconds)
    }
    if(!$view.probe -and [datetime]::UtcNow -ge $view.nextProbe){
        try {
            $view.probe = Start-WindowCommand $node ('"'+(Join-Path $appRoot 'build/connector/owner-status.js')+'" --display')
        } catch {
            Show-ConnectorState $null
            $view.nextProbe = [datetime]::UtcNow.AddSeconds(5)
        }
    }
})
$form.Add_Activated({ $view.nextProbe = [datetime]::MinValue })
$form.Add_Resize({
    if($form.WindowState -eq 'Minimized'){$timer.Stop()}
    elseif(!$timer.Enabled){$view.nextProbe = [datetime]::MinValue; $timer.Start()}
})
$timer.Start()
try { [void]$form.ShowDialog() } finally {
    $timer.Dispose()
    $form.Dispose()
    foreach($child in @($view.probe,$view.action)){if($child){$child.process.Dispose()}}
}
if($view.reload){'reload'}
