[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$base = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Fribench/CodexConnector'))
$versions = Join-Path $base 'versions'
$taskName = 'Codex Anywhere Connector'
$mutex = New-Object Threading.Mutex($false,'Local\Fribench-Codex-Installer')
if (-not $mutex.WaitOne(0)) { throw '正在安装或更新，请完成后再卸载。' }

# Only descend into real directories. A junction inside an installation is removed as a link.
function Remove-ProgramDirectory([IO.DirectoryInfo]$Directory) {
    if (-not ($Directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        foreach ($item in $Directory.GetFileSystemInfos()) {
            if ($item -is [IO.DirectoryInfo]) { Remove-ProgramDirectory $item }
            else { Remove-Item -LiteralPath $item.FullName -Force }
        }
    }
    $Directory.Delete()
}
try {
    if (-not (Test-Path -LiteralPath $base -PathType Container)) { exit 0 }
    foreach ($path in @((Split-Path -Parent $base), $base)) {
        if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw '安装目录已被替换为链接，请检查安装位置。'
        }
    }
    $pointer = Join-Path $base 'current.json'
    if (Test-Path -LiteralPath $pointer -PathType Leaf) {
        $current = [IO.Path]::GetFullPath((Get-Content -LiteralPath $pointer -Raw | ConvertFrom-Json).current)
        if ((Split-Path -Parent $current) -ne $versions) { throw '当前安装目录无法识别。' }
        $node = Join-Path $current 'runtime/node.exe'
        $currentProcesses = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
            $_.ExecutablePath -eq $node -and $_.CommandLine -and $_.CommandLine.Replace('/','\').IndexOf((Join-Path $current 'build\connector\index.js'),[StringComparison]::OrdinalIgnoreCase) -ge 0
        })
        if ($currentProcesses.Count) {
            & $node (Join-Path $current 'build/connector/owner-maintenance.js')
            if ($LASTEXITCODE -ne 0) { throw 'Connector 正在处理任务或传输文件，请完成后再卸载。' }
            foreach ($worker in $currentProcesses) {
                $process = Get-Process -Id $worker.ProcessId -ErrorAction SilentlyContinue
                if ($process -and -not $process.WaitForExit(10000)) { throw '后台正在退出，请稍后再试。' }
            }
        }
        # Release the trayless settings window's installed icon and status timer.
        foreach ($window in @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
            $_.CommandLine -and $_.CommandLine.Contains((Join-Path $base 'settings.ps1'))
        })) {
            $process = Get-Process -Id $window.ProcessId -ErrorAction SilentlyContinue
            if ($process -and $process.CloseMainWindow()) { [void]$process.WaitForExit(3000) }
        }
    }
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task -and $task.Actions[0].WorkingDirectory -eq $base) {
        Stop-ScheduledTask -InputObject $task
        Unregister-ScheduledTask -InputObject $task -Confirm:$false
    }
    foreach ($folder in @('Startup','Programs')) {
        $shortcut = Join-Path ([Environment]::GetFolderPath($folder)) 'Fribench Codex Connector.lnk'
        if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
    }
    foreach ($name in @('versions','staging')) {
        $path = [IO.Path]::GetFullPath((Join-Path $base $name))
        if ((Split-Path -Parent $path) -ne $base) { throw '安装目录无法识别。' }
        if (Test-Path -LiteralPath $path -PathType Container) { Remove-ProgramDirectory (Get-Item -LiteralPath $path -Force) }
    }
    foreach ($name in @('current.json','current.json.tmp','last-install-result.json','launch.ps1','settings.ps1','settings.vbs','startup.vbs')) {
        $path = Join-Path $base $name
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
