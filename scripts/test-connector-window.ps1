$ErrorActionPreference = 'Stop'
$appRoot = Join-Path $PSScriptRoot 'assets'
$config = @{deviceLabel='DESKTOP-EXAMPLE'}
$env:BRIDGE_INSTALL_VERSION = '0.5.0-fribench.15'
$installBase = Join-Path $PSScriptRoot '../build/window-check'
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'connector-window.ps1'))))
function Assert($Condition,$Message) { if(!$Condition){throw $Message} }
function Check-Layout($Parent) {
    foreach($child in $Parent.Controls){
        if(!$child.Visible){continue}
        Assert ($child.Right -le $Parent.ClientSize.Width -and $child.Bottom -le $Parent.ClientSize.Height) ('Clipped '+$child.Text+' '+$child.Bounds+' parent '+$Parent.ClientSize)
        Check-Layout $child
    }
}
try {
    $form.Opacity = 0
    $form.ShowInTaskbar = $false
    $form.Show()
    Show-ConnectorState $null
    Assert (!$login.Visible -and !$update.Enabled) 'Unavailable backend'
    Show-ConnectorState @{needsLogin=$true}
    Assert ($login.Visible -and !$update.Visible) 'Sign in'
    $state = @{connected=$true;desktopReady=$true;update=@{mode='notify';phase='current'};tools=@(
        @{engine='claude';installed=$false},
        @{engine='opencode';installed=$true;writable=$true;version='1.2.3'}
    )}
    Show-ConnectorState $state
    Assert (!$login.Visible -and $update.Enabled -and !$advanced.Visible -and !$detail.Visible) 'Compact state'
    $availableLabel = $statusLabel.Text
    foreach($phase in @('idle','starting')){
        $state.appServerState = $phase
        Show-ConnectorState $state
        Assert ($statusLabel.Text -ne $availableLabel) 'Uninitialized Codex announced as ready'
        Check-Layout $form
    }
    $state.appServerState = 'ready'
    $state.codexStartupFailed = $true
    Show-ConnectorState $state
    Assert ($statusLabel.Text -ne $availableLabel -and $statusLabel.Text.Contains('Codex')) 'Show startup failure even with another engine installed'
    Check-Layout $form
    $state.codexStartupFailed = $false
    Show-ConnectorState $state
    Assert ($statusLabel.Text -eq $availableLabel) 'Restore availability after Codex initializes'
    $compact = $form.Height
    Check-Layout $form
    $more.PerformClick()
    Assert ($advanced.Visible -and $form.Height -gt $compact -and $modeMenu.SelectedIndex -eq 1) 'Expand settings'
    Assert ($rows.claude.link.Visible -and !$rows.opencode.link.Visible) 'Only show necessary actions'
    Check-Layout $form
    $state.tools[1].chooseExecutable = $true
    $state.tools[1].writable = $false
    $state.update.mode = 'manual'
    Show-ConnectorState $state
    Assert ($rows.opencode.link.Visible -and $modeMenu.SelectedIndex -eq 2) 'Incompatible version'
    $more.PerformClick()
    Assert ($form.Height -eq $compact) 'Collapse settings'
    $heading.Text = 'Long & device '+('W'*80)
    $state.tools = @()
    $state.desktopReady = $false
    Show-ConnectorState $state
    Show-Notice 'Please retry'
    $more.PerformClick()
    Assert (!$rows.claude.panel.Visible -and $detail.Visible) 'No disabled engines'
    Check-Layout $form
    $state.update.phase = 'available'
    Show-ConnectorState $state
    Assert ($update.Tag -and $update.Enabled) 'Notify mode installation'
    $state.update.phase = 'deferred'
    Show-ConnectorState $state
    Assert (!$update.Tag) 'Do not override deferral'
    $view.install = $true
    Show-ConnectorState $state
    Assert ($update.Tag) 'Manual install after an explicit check'
    $state.update.phase = 'installing'
    Show-ConnectorState $state
    Assert (!$modeMenu.Enabled -and !$update.Enabled) 'Block overlapping actions'
    $state.version = '0.5.0-fribench.16'
    $state.installRoot = Join-Path $installBase ('versions/'+$state.version)
    $pointer = @{current=$state.installRoot;pending=$true}
    function Test-Path { param($LiteralPath,$PathType) return $LiteralPath -like '*connector-settings.ps1' }
    Assert (!(Test-WindowRefresh $state $pointer)) 'Pending update'
    $pointer.pending = $false
    $view.modal = $true
    Assert (!(Test-WindowRefresh $state $pointer)) 'File picker'
    $view.modal = $false
    Assert (Test-WindowRefresh $state $pointer) 'Settled update'
    $pointer.current = $appRoot
    Assert (!(Test-WindowRefresh $state $pointer)) 'Mismatched installation'
    $form.Scale([Drawing.SizeF]::new(1.5,1.5))
    Check-Layout $form
    Write-Output "PASS compact=$compact, expanded scaled=$($form.Size)"
} finally { $form.Dispose() }
