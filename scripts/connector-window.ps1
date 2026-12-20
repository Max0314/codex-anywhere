# Loaded only for the interactive settings window.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
function Get-ConnectorColors {
    if([Windows.Forms.SystemInformation]::HighContrast){
        return @([Drawing.SystemColors]::Window,[Drawing.SystemColors]::WindowText,[Drawing.SystemColors]::WindowText,[Drawing.SystemColors]::HotTrack,[Drawing.SystemColors]::WindowText)
    }
    $theme = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme -ErrorAction SilentlyContinue
    $palette = if($theme -and $theme.AppsUseLightTheme -eq 0){
        '#222427','#f0f1f3','#bbbec6','#8ac5ff','#50535a'
    }else{ '#ffffff','#202329','#616975','#125aa0','#d1d7de' }
    foreach($hex in $palette){ [Drawing.ColorTranslator]::FromHtml($hex) }
}
$surface,$ink,$muted,$accent,$line = Get-ConnectorColors
$form = New-Object Windows.Forms.Form
$form.Text = 'Fribench Codex Connector'
$form.StartPosition = 'CenterScreen'
$form.AutoScaleDimensions = [Drawing.SizeF]::new(96,96)
$form.AutoScaleMode = 'Dpi'
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI',10)
$form.BackColor = $surface
$form.ForeColor = $ink
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.AutoSize = $true
$form.AutoSizeMode = 'GrowAndShrink'
$form.Icon = [Drawing.Icon]::new((Join-Path $appRoot 'connector.ico'))
$form.SuspendLayout()
function Add-Panel($Parent,$Direction) {
    $panel = New-Object Windows.Forms.FlowLayoutPanel
    $panel.AutoSize = $true
    $panel.AutoSizeMode = 'GrowAndShrink'
    $panel.FlowDirection = $Direction
    $panel.WrapContents = $false
    $panel.Margin = [Windows.Forms.Padding]::Empty
    $Parent.Controls.Add($panel)
    return $panel
}
$layout = Add-Panel $form 'TopDown'
$layout.Padding = [Windows.Forms.Padding]::new(22,17,22,18)
function Add-Label($Parent,$Text,$Size,$Color) {
    $label = New-Object Windows.Forms.Label
    $label.AutoSize = $true
    $label.MaximumSize = [Drawing.Size]::new(356,0)
    $label.UseMnemonic = $false
    $label.Text = $Text
    $label.ForeColor = $Color
    $label.Font = [Drawing.Font]::new('Microsoft YaHei UI',$Size)
    $label.Margin = [Windows.Forms.Padding]::new(0,0,0,6)
    $Parent.Controls.Add($label)
    return $label
}
$heading = Add-Label $layout $config.deviceLabel 16 $ink
$heading.AutoSize = $false
$heading.AutoEllipsis = $true
$heading.Size = [Drawing.Size]::new(356,36)
$statusLabel = Add-Label $layout '正在读取连接状态…' 10 $accent
$detail = Add-Label $layout '' 9 $muted
$detail.Visible = $false
$actions = Add-Panel $layout 'LeftToRight'
function Add-Action($Text) {
    $button = New-Object Windows.Forms.Button
    $button.Text = $Text
    $button.AutoSize = $true
    $button.FlatStyle = 'Flat'
    $button.Padding = [Windows.Forms.Padding]::new(6,3,6,3)
    $button.Margin = [Windows.Forms.Padding]::new(0,8,10,0)
    $button.FlatAppearance.BorderColor = $line
    $actions.Controls.Add($button)
    return $button
}
$login = Add-Action '登录 Fribench'
$login.Visible = $false
$update = Add-Action '检查更新'
$update.Enabled = $false
$more = Add-Action '更多设置'
$more.ForeColor = $accent
$more.FlatAppearance.BorderSize = 0
$advanced = Add-Panel $layout 'TopDown'
$advanced.Padding = [Windows.Forms.Padding]::new(0,18,0,0)
$advanced.Visible = $false
$more.Add_Click({
    $advanced.Visible = -not $advanced.Visible
    $more.Text = if($advanced.Visible){'收起设置'}else{'更多设置'}
})
$versionLabel = Add-Label $advanced ('连接器  ·  '+$env:BRIDGE_INSTALL_VERSION) 9 $muted
$modeMenu = New-Object Windows.Forms.ComboBox
$modeMenu.DropDownStyle = 'DropDownList'
$modeMenu.Width = 350
$modeMenu.Margin = [Windows.Forms.Padding]::new(0,0,0,16)
$modeMenu.ForeColor = $ink
$modeMenu.BackColor = $surface
$modes = @('auto','notify','manual')
[void]$modeMenu.Items.AddRange(@('自动更新 · 空闲 3 分钟后安装','仅提醒 · 手动安装','手动检查更新'))
$modeMenu.Enabled = $false
$modeMenu.AccessibleName = '更新方式'
$advanced.Controls.Add($modeMenu)
$desktop = Add-Label $advanced '' 10 $ink
$toolNames = [ordered]@{opencode='OpenCode';claude='Claude Code'}
$rows = @{}
foreach($id in $toolNames.Keys){
    $row = Add-Panel $advanced 'LeftToRight'
    $row.Visible = $false
    $label = Add-Label $row '' 10 $ink
    $label.MaximumSize = [Drawing.Size]::new(252,0)
    $link = New-Object Windows.Forms.LinkLabel
    $link.AutoSize = $true
    $link.Text = '选择位置…'
    $link.LinkColor = $accent
    $link.AccessibleName = '选择 '+$toolNames[$id]+' 位置'
    $link.Tag = $id
    $row.Controls.Add($link)
    $rows[$id] = @{panel=$row;label=$label;link=$link}
}
$form.ResumeLayout($true)
$view = @{probe=$null; action=$null; kind=''; nextProbe=[datetime]::MinValue; install=$false; state=$null; modal=$false; reload=$false; until=[datetime]::MinValue}
function Show-Notice([string]$Text,[int]$Seconds=5) {
    $detail.Text = $Text
    $detail.Visible = [bool]$Text
    $view.until = [datetime]::UtcNow.AddSeconds($Seconds)
}
function Show-ConnectorState($State) {
    $view.state = $State
    $online = $State.connected
    $phase = $State.update.phase
    $blocked = $State.maintenance -or $phase -in @('installing','downloading','checking')
    $idle = -not $view.action -and -not $blocked
    $form.SuspendLayout()
    try {
        $available = !!$State.desktopReady
        $desktop.Text = if(-not $online){'等待连接后检测工具'}elseif($available){'Codex Desktop  ·  可用'}else{'Codex Desktop  ·  未就绪'}
        if($online -and $State.appServerState -eq 'starting'){ $desktop.Text = 'Codex  ·  正在启动服务' }
        if($online -and $available -and $State.appServerState -eq 'idle'){ $desktop.Text = 'Codex Desktop  ·  待命' }
        foreach($id in $toolNames.Keys){
            $tool = $State.tools | Where-Object { $_.engine -eq $id } | Select-Object -First 1
            $row = $rows[$id]
            $row.panel.Visible = $online -and $null -ne $tool
            if(-not $tool){continue}
            $available = $available -or $tool.installed
            $summary = if(-not $tool.installed){'未找到'}elseif($tool.writable){'可用'}else{'只读'}
            $row.label.Text = ($toolNames[$id]+' '+$tool.version).Trim()+'  ·  '+$summary
            $row.link.Visible = $tool.chooseExecutable -or -not $tool.installed
            $row.link.Enabled = $idle
        }
        $statusLabel.Text = if($State.maintenance -or $phase -eq 'installing'){'正在安装更新…'}
            elseif($online -and $State.codexStartupFailed){'已连接 · Codex 服务启动失败'}
            elseif($online -and $State.appServerState -eq 'starting'){'已连接 · Codex 正在启动'}
            elseif($online -and $State.desktopReady -and $State.appServerState -eq 'idle'){'已连接 · Codex 待命'}
            elseif($online -and $available){'已连接 · 手机可访问'}
            elseif($online){'已连接 · 请打开 Codex 或在更多设置中检查工具'}
            elseif($State.needsLogin){'请登录 Fribench 连接这台电脑'}
            elseif($State){'正在连接 Fribench…'}else{'连接器暂未就绪，正在重试…'}
        $login.Visible = !$online -and ($null -ne $State -or $view.kind -eq 'bind') -and !$State.maintenance
        $login.Enabled = $idle
        if(!$online -or $phase -in @('paused','installing')){ $view.install = $false }
        $offer = $view.install -or $phase -eq 'available'
        $update.Visible = !$login.Visible
        $update.Enabled = $idle -and $online -and $phase -ne 'paused'
        $update.Tag = $offer
        $update.Text = if($offer){'安装更新'}else{'检查更新'}
        $modeMenu.Enabled = $idle -and ($null -ne $State.update)
        if(!$modeMenu.DroppedDown -and !$view.action){
            $modeMenu.SelectedIndex = [Array]::IndexOf($modes,$State.update.mode)
        }
        $phases = @{checking='正在检查';current='已是最新版';available='有新版本';downloading='正在下载';waiting='等待空闲安装';installing='正在安装';paused='发布暂停';deferred='已推迟';failed='更新未完成'}
        $note = if($phase){$phases[$phase]}
        $versionLabel.Text = '连接器  ·  '+$env:BRIDGE_INSTALL_VERSION
        if($note){ $versionLabel.Text += '  ·  '+$note }
    } finally { $form.ResumeLayout($true) }
}

function Test-WindowRefresh($State,$Pointer) {
    if($view.action -or $view.modal -or $modeMenu.DroppedDown -or $Pointer.pending -or $State.maintenance -or !$State.version){return $false}
    if($State.version -eq $env:BRIDGE_INSTALL_VERSION -or $State.version -notmatch '^\d+\.\d+\.\d+[-.a-zA-Z0-9]*$'){return $false}
    $expected = Join-Path $installBase ('versions/'+$State.version)
    return $Pointer.current -eq $expected -and $State.installRoot -eq $expected -and (Test-Path -LiteralPath (Join-Path $expected 'scripts/connector-settings.ps1') -PathType Leaf)
}
