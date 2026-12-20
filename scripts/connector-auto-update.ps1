[CmdletBinding()]
param([switch]$Apply, [Parameter(Mandatory)][guid]$Attempt)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$node=Join-Path $root 'runtime/node.exe'
$entry=Join-Path $root 'build/connector/owner-update.js'
# A scheduled supervisor is stopped by the installer. Keep the verified
# updater in a separate, same-user, on-demand task until it has finished.
if(-not $Apply){
    $task=Get-ScheduledTask -TaskName 'Codex Anywhere Connector' -ErrorAction SilentlyContinue
    if($task -and $task.State -eq 'Running'){
        . (Join-Path $PSScriptRoot 'connector-start.ps1')
        $name='Fribench Codex Connector Update'
        $launcher=Join-Path $PSScriptRoot 'update.vbs'
        Write-ConnectorLauncher $launcher $PSCommandPath -Apply -Attempt $Attempt
        $limit=[TimeSpan]::FromMinutes(15)
        $action=New-ConnectorTaskAction $launcher
        $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit $limit -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        try {
            Start-ScheduledTask -TaskName $name
            # If installation succeeds this supervisor exits before the task.
            # Apply unregisters on completion. Allow the scheduler its full
            # execution limit, including a short grace period for startup.
            $watch=[Diagnostics.Stopwatch]::StartNew()
            do {
                Start-Sleep -Seconds 2
                $active=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
                if(-not $active){break}
                if($watch.Elapsed.TotalSeconds -ge 15 -and $active.State -notin @('Running','Queued')){break}
            } while($watch.Elapsed -lt $limit.Add([TimeSpan]::FromSeconds(15)))
            exit 1
        } catch {
            Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
            throw
        }
    }
}
try {
    & $node $entry --install --staged $Attempt.ToString()
    $result=$LASTEXITCODE
} finally {
    if($Apply){
        Unregister-ScheduledTask -TaskName 'Fribench Codex Connector Update' -Confirm:$false -ErrorAction SilentlyContinue
    }
}
exit $result
