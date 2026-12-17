[CmdletBinding()]
param([switch]$Apply)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$node=Join-Path $root 'runtime/node.exe'
$entry=Join-Path $root 'build/connector/owner-update.js'
# A scheduled supervisor is stopped by the installer. Keep the verified
# updater in a separate, same-user, on-demand task until it has finished.
if(-not $Apply){
    $task=Get-ScheduledTask -TaskName 'Codex Anywhere Connector' -ErrorAction SilentlyContinue
    if($task -and $task.State -eq 'Running'){
        $powershell=Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
        $name='Fribench Codex Connector Update'
        $action=New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Apply') -WorkingDirectory $root
        $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromMinutes(15)) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        try {
            Start-ScheduledTask -TaskName $name
            # If installation succeeds this supervisor exits before the task.
            for($n=0;$n -lt 90;$n++){
                Start-Sleep -Seconds 1
                $active=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
                if(-not $active -or ($n -gt 4 -and $active.State -ne 'Running')){break}
            }
            exit 1
        } catch {
            Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
            throw
        }
    }
}
try {
    & $node $entry --install --staged
    $result=$LASTEXITCODE
} finally {
    if($Apply){
        Unregister-ScheduledTask -TaskName 'Fribench Codex Connector Update' -Confirm:$false -ErrorAction SilentlyContinue
    }
}
exit $result
