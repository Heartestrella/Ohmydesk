# 把 Release 输出安装到当前用户目录，并自动注册登录触发的高优先级启动任务。
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'desktop\Ohmydesk.Desktop\bin\Release\net8.0-windows10.0.19041.0\win-x64'
$target = Join-Path $env:LOCALAPPDATA 'OhmydeskDesktop\app'
$exe = Join-Path $target 'Ohmydesk.Desktop.exe'

if (-not (Test-Path -LiteralPath (Join-Path $source 'Ohmydesk.Desktop.exe'))) {
    throw "找不到 Release 输出，请先运行 dotnet build -c Release：$source"
}

Get-Process -Name 'Ohmydesk.Desktop' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

if (Test-Path -LiteralPath $target) {
    Remove-Item -LiteralPath $target -Recurse -Force
}
New-Item -ItemType Directory -Path $target -Force | Out-Null
Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force

$startupTaskScript = Join-Path $target 'startup-task.ps1'
if (-not (Test-Path -LiteralPath $startupTaskScript)) {
    throw "找不到启动项配置脚本：$startupTaskScript"
}
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startupTaskScript install -ExePath $exe
if ($LASTEXITCODE -ne 0) {
    throw "注册启动项失败（exit $LASTEXITCODE）"
}

Write-Output "installed: $exe"
Write-Output "startup:   scheduled task 'Ohmydesk Desktop' (AtLogOn, High priority; fallback shortcut if unavailable)"
