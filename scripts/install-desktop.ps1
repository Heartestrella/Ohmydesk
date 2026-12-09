# 把 Release 输出安装到当前用户目录，并创建启动快捷方式。
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'desktop\Mypage.Desktop\bin\Release\net8.0-windows10.0.19041.0\win-x64'
$target = Join-Path $env:LOCALAPPDATA 'MypageDesktop\app'
$exe = Join-Path $target 'Mypage.Desktop.exe'

if (-not (Test-Path -LiteralPath (Join-Path $source 'Mypage.Desktop.exe'))) {
    throw "找不到 Release 输出，请先运行 dotnet build -c Release：$source"
}

Get-Process -Name 'Mypage.Desktop' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

if (Test-Path -LiteralPath $target) {
    Remove-Item -LiteralPath $target -Recurse -Force
}
New-Item -ItemType Directory -Path $target -Force | Out-Null
Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force

$startup = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startup 'Mypage Desktop.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = $target
$shortcut.Description = 'Mypage Desktop'
$shortcut.Save()

Write-Output "installed: $exe"
Write-Output "startup:   $shortcutPath"
