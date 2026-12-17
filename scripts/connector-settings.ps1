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
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Fribench Codex Connector'
$form.StartPosition = 'CenterScreen'
$form.AutoScaleMode = 'Dpi'
$form.Font = New-Object Drawing.Font('Microsoft YaHei UI',10)
$form.BackColor = [Drawing.Color]::White
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.ClientSize = New-Object Drawing.Size(440,340)
$form.Icon = New-Object Drawing.Icon((Join-Path $appRoot 'connector.ico'))
$layout = New-Object Windows.Forms.FlowLayoutPanel
$layout.Dock = 'Fill'
$layout.FlowDirection = 'TopDown'
$layout.WrapContents = $false
$layout.Padding = New-Object Windows.Forms.Padding(22,16,22,14)
$form.Controls.Add($layout)
function Add-StatusLabel([string]$Text,[int]$Size,[string]$Color) {
    $label = New-Object Windows.Forms.Label
    $label.AutoSize = $true
    $label.MaximumSize = New-Object Drawing.Size(388,0)
    $label.Text = $Text
    $label.ForeColor = [Drawing.ColorTranslator]::FromHtml($Color)
    $label.Font = New-Object Drawing.Font('Microsoft YaHei UI',$Size)
    $label.Margin = New-Object Windows.Forms.Padding(0,2,0,5)
    $layout.Controls.Add($label)
    return $label
}
$heading = Add-StatusLabel $config.deviceLabel 18 '#20242b'
$versionLabel = Add-StatusLabel ("Codex Connector   ·   " + $env:BRIDGE_INSTALL_VERSION) 9 '#596273'
$statusLabel = Add-StatusLabel '正在读取连接状态…' 11 '#244c72'
$detail = Add-StatusLabel '登录 Windows 后自动连接。' 9 '#596273'
$actions = New-Object Windows.Forms.FlowLayoutPanel
$actions.AutoSize = $true
$layout.Controls.Add($actions)
function Add-Action([string]$Text) {
    $button = New-Object Windows.Forms.Button
    $button.Text=$Text
    $button.AutoSize=$true
    $button.FlatStyle='Flat'
    $button.Padding=New-Object Windows.Forms.Padding(8,3,8,3)
    $button.Margin=New-Object Windows.Forms.Padding(0,7,10,0)
    $button.FlatAppearance.BorderColor=[Drawing.Color]::Gainsboro
    $actions.Controls.Add($button)
    return $button
}
$login = Add-Action '登录 Fribench'
$update = Add-Action '检查更新'
$login.BackColor = [Drawing.ColorTranslator]::FromHtml('#254e78')
$login.ForeColor = [Drawing.Color]::White
$update.Enabled = $false
$choose = New-Object Windows.Forms.LinkLabel
$choose.Text = '选择工具位置…'
$choose.AutoSize = $true
$choose.Visible = $false
$layout.Controls.Add($choose)
$toolsMenu = New-Object Windows.Forms.ContextMenuStrip
$toolNames = @{opencode='OpenCode';claude='Claude Code';codex='Codex CLI'}
$view = @{probe=$null; action=$null; kind=''; nextProbe=[datetime]::MinValue; install=$false; online=$false}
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
$updateState = Add-StatusLabel '客户端更新' 9 '#596273'
$modeMenu = New-Object Windows.Forms.ComboBox
$modeMenu.DropDownStyle = 'DropDownList'
$modeMenu.Width = 305
$modes = @('auto','notify','manual')
[void]$modeMenu.Items.AddRange(@('自动更新 · 空闲 3 分钟后安装','仅提醒 · 手动安装','手动检查更新'))
$modeMenu.Enabled = $false
$layout.Controls.Add($modeMenu)
$modeMenu.Add_SelectionChangeCommitted({
    if($view.action -or $modeMenu.SelectedIndex -lt 0){return}
    $current=(Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector/current.json') -Raw | ConvertFrom-Json).current
    $view.kind='mode'
    $view.action=Start-WindowCommand (Join-Path $current 'runtime/node.exe') ('"'+(Join-Path $current 'build/connector/owner-cli.js')+'" update --mode '+$modes[$modeMenu.SelectedIndex])
    $modeMenu.Enabled=$false
})
$settingsFile = $PSCommandPath
$choose.Add_LinkClicked({
    $toolsMenu.Items.Clear()
    foreach ($tool in $view.tools) {
        $item=$toolsMenu.Items.Add($toolNames[$tool.engine])
        $item.Tag=[string]$tool.engine
        $item.Add_Click({
            param($sender,$eventArgs)
            $dialog=New-Object Windows.Forms.OpenFileDialog
            $dialog.Title='选择 '+$sender.Text+' 可执行文件'
            $dialog.Filter='应用程序 (*.exe)|*.exe'
            try {
                if ($dialog.ShowDialog($form) -ne [Windows.Forms.DialogResult]::OK) { return }
                $current=(Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector/current.json') -Raw | ConvertFrom-Json).current
                $view.kind='configure'
                $view.action=Start-WindowCommand (Join-Path $current 'runtime/node.exe') ('"'+(Join-Path $current 'build/connector/owner-cli.js')+'" configure '+$sender.Tag+' --bin "'+$dialog.FileName+'"')
                $detail.Text='正在读取工具位置…'
            } finally { $dialog.Dispose() }
        })
    }
    $toolsMenu.Show($choose,0,$choose.Height)
})
$login.Add_Click({
    $ps=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $view.kind='bind'
    $view.action=Start-WindowCommand $ps ('-NoProfile -ExecutionPolicy Bypass -File "'+$settingsFile+'" -Bind')
    $login.Enabled=$false
    $update.Enabled=$false
    $detail.Text='请在浏览器登录并确认这台电脑。'
})
$update.Add_Click({
    $flag=if($view.install){' --install'}else{''}
    $view.kind=if($view.install){'install'}else{'check'}
    $current=(Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector/current.json') -Raw | ConvertFrom-Json).current
    $view.action=Start-WindowCommand (Join-Path $current 'runtime/node.exe') ('"'+(Join-Path $current 'build/connector/owner-update.js')+'"'+$flag)
    $login.Enabled=$false
    $update.Enabled=$false
    $detail.Text=if($view.install){'正在下载安装…'}else{'正在检查版本…'}
})
$timer=New-Object Windows.Forms.Timer
$timer.Interval=400
$timer.Add_Tick({
    if($view.action -and $view.action.process.HasExited){
        $ok=$view.action.process.ExitCode -eq 0
        $message=$view.action.output.Result.Trim()
        if(-not $ok){$message=$view.action.errors.Result.Trim()}
        $view.action.process.Dispose()
        $view.action=$null
        if($view.kind -eq 'bind'){
            $detail.Text=if($ok){'这台电脑已绑定。从手机打开 Codex Anywhere，选择这台电脑。'}
                elseif($message -match 'bind_expired'){'浏览器确认已超时。请重新点击「登录 Fribench」并完成确认。'}
                elseif($message -match 'bind_account_denied'){'当前账号未完成授权。请在浏览器里确认使用与手机相同的 Fribench 账号。'}
                elseif($message -match 'bind_browser_failed'){'未能打开默认浏览器。请检查 Windows 默认浏览器后重试。'}
                else{'暂时无法完成连接。请检查这台电脑能访问 codex.fribench.cn，再点击登录。'}
        }elseif($view.kind -eq 'configure'){
            $detail.Text=if($ok){'已保存，正在重新检测工具。'}else{'无法使用这个文件，请选择工具的可执行文件。'}
        }else{
            $detail.Text=$message
            $view.install=$ok -and $view.kind -eq 'check' -and $message.StartsWith('可更新至 ')
            $update.Text=if($view.install){'安装更新'}else{'检查更新'}
        }
        $view.nextProbe=[datetime]::MinValue
    }
    if($view.probe -and $view.probe.process.HasExited){
        $state=if($view.probe.process.ExitCode -eq 0){$view.probe.output.Result | ConvertFrom-Json}else{$null}
        $view.probe.process.Dispose()
        $view.probe=$null
        $view.online=$state -and $state.connected
        $modeMenu.Enabled=($null -ne $state.update) -and -not $view.action
        if($modeMenu.Enabled -and -not $modeMenu.DroppedDown){
            $modeMenu.SelectedIndex=[Array]::IndexOf($modes,$state.update.mode)
            $phases=@{idle='等待检查';checking='正在检查';current='已是最新版本';available='可更新';downloading='正在下载';waiting='等待空闲安装';installing='正在安装';paused='发布暂停';deferred='已推迟';failed='更新失败，请检查更新'}
            $updateState.Text='客户端更新 · '+$phases[$state.update.phase]
            if($state.update.latest -and $state.update.latest -ne $state.version){$updateState.Text+=' · '+$state.update.latest}
        }
        $installed=@($state.tools | Where-Object { $_ -and $_.installed })
        $view.tools=@($state.tools | Where-Object { $_ -and ($_.chooseExecutable -or -not $_.installed) })
        $choose.Visible=$view.online -and $view.tools.Count -gt 0
        $statusLabel.Text=if($view.online -and ($state.desktopReady -or $installed.Count)){'已连接 · 手机可访问'}elseif($view.online -and $view.tools.Count){'已连接 · 等待电脑上的编程工具'}elseif($view.online){'已登录 · 等待 Codex Desktop'}elseif($state.needsLogin){'等待登录 Fribench'}else{'正在连接 Fribench…'}
        $login.Text=if($view.online){'已登录 Fribench'}else{'登录 Fribench'}
        if($state.version){$versionLabel.Text='Codex Connector   ·   '+$state.version}
        $view.nextProbe=[datetime]::UtcNow.AddSeconds(5)
    }
    $login.Enabled=-not $view.action -and -not $view.online
    $choose.Enabled=-not $view.action
    $update.Enabled=-not $view.action -and $view.online
    if(-not $view.probe -and [datetime]::UtcNow -ge $view.nextProbe){
        # The running version can change while this window stays open.
        $pointer=Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector/current.json') -Raw | ConvertFrom-Json
        $probeRoot=$pointer.current
        $view.probe=Start-WindowCommand (Join-Path $probeRoot 'runtime/node.exe') ('"'+(Join-Path $probeRoot 'build/connector/owner-status.js')+'" --display')
    }
})
$timer.Start()
try { [void]$form.ShowDialog() } finally { $timer.Dispose(); $toolsMenu.Dispose(); $form.Dispose() }
