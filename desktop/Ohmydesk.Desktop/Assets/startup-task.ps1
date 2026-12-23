param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('install', 'uninstall')]
    [string]$Action,
    [string]$ExePath = '',
    [string]$TaskName = 'Ohmydesk Desktop',
    [string]$StartupFolder = ''
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($StartupFolder)) {
    $StartupFolder = [Environment]::GetFolderPath('Startup')
}
$logDir = Join-Path $env:LOCALAPPDATA 'OhmydeskDesktop'
$logPath = Join-Path $logDir 'startup-task.log'

function Write-TaskLog([string]$message) {
    try {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
        Add-Content -LiteralPath $logPath -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $message) -Encoding UTF8
    } catch {
        # 日志写入失败不能影响安装或卸载。
    }
}

function Remove-LegacyStartupShortcuts {
    foreach ($name in @('Ohmydesk 桌面组件.lnk', 'Ohmydesk Desktop.lnk')) {
        $path = Join-Path $StartupFolder $name
        if (Test-Path -LiteralPath $path) {
            Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
            Write-TaskLog "removed legacy startup shortcut: $name"
        }
    }
}

function New-FallbackStartupShortcut([string]$target) {
    if (-not (Test-Path -LiteralPath $StartupFolder)) {
        New-Item -ItemType Directory -Path $StartupFolder -Force | Out-Null
    }
    $path = Join-Path $StartupFolder 'Ohmydesk Desktop.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($path)
    $shortcut.TargetPath = $target
    $shortcut.Arguments = '--background'
    $shortcut.WorkingDirectory = Split-Path -Parent $target
    $shortcut.Description = 'Ohmydesk 桌面组件'
    $shortcut.Save()
    Write-TaskLog "fallback startup shortcut: $path"
}

try {
    if ($Action -eq 'uninstall') {
        try {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            Write-TaskLog "startup task removed: $TaskName"
        } catch {
            Write-TaskLog "startup task removal skipped: $($_.Exception.Message)"
        }
        Remove-LegacyStartupShortcuts
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($ExePath)) {
        throw 'ExePath is required for install.'
    }
    if (-not (Test-Path -LiteralPath $ExePath)) {
        throw "ExePath not found: $ExePath"
    }

    $userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $workingDirectory = Split-Path -Parent $ExePath
    $taskRegistered = $false
    try {
        Import-Module ScheduledTasks -ErrorAction Stop
        $taskAction = New-ScheduledTaskAction -Execute $ExePath -Argument '--background' -WorkingDirectory $workingDirectory
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
        $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
        # Task Scheduler 的 Priority=1 对应进程 High 优先级；0 是 RealTime，会抢占系统关键线程，不采用。
        $settings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -StartWhenAvailable `
            -Priority 1 `
            -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -RestartCount 3 `
            -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask `
            -TaskName $TaskName `
            -Action $taskAction `
            -Trigger $trigger `
            -Settings $settings `
            -Principal $principal `
            -Force | Out-Null
        $taskRegistered = $true
        Write-TaskLog "startup task registered: $TaskName user=$userId trigger=AtLogOn priority=High shell=--background"
    } catch {
        Write-TaskLog "startup task registration failed: $($_.Exception.Message)"
    }

    Remove-LegacyStartupShortcuts
    if (-not $taskRegistered) {
        New-FallbackStartupShortcut $ExePath
    }
    exit 0
} catch {
    Write-TaskLog "startup task action failed: $($_.Exception.Message)"
    exit 1
}