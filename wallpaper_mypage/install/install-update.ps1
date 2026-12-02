<#
  wallpaper_mypage 0.4.5 更新脚本

  只覆盖现有 Wallpaper Engine 工程里的页面代码和 companion，
  不动 project.json、壁纸库列表和 localStorage 配置。

  用法（在解压后的包目录里执行）：
    powershell -ExecutionPolicy Bypass -File .\install-update.ps1
    powershell -ExecutionPolicy Bypass -File .\install-update.ps1 -ProjectPath "F:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects\go-homepage-wallpaper"

  说明：
  - 默认 token 为 gh039test，与现有壁纸属性里的助手地址一致。
  - 更新后会调用 companion 的 -install-autostart，写入当前用户启动目录。
  - 旧文件备份在目标工程的 _update-backup-时间戳 目录。
#>
[CmdletBinding()]
param(
  [string]$ProjectPath = '',
  [string]$Token = 'gh039test',
  [switch]$NoStart,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Find-WallpaperEngine {
  $candidates = New-Object System.Collections.Generic.List[string]
  foreach ($key in @('HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam')) {
    try {
      $steamPath = (Get-ItemProperty -Path $key -ErrorAction Stop).SteamPath
      if ($steamPath) {
        [void]$candidates.Add((Join-Path $steamPath 'steamapps\common\wallpaper_engine'))
      }
    } catch { }
  }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432)) {
    if ($base) { [void]$candidates.Add((Join-Path $base 'Steam\steamapps\common\wallpaper_engine')) }
  }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath (Join-Path $candidate 'wallpaper32.exe'))) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  return ''
}

function Find-TargetProject {
  param([string]$Explicit, [string]$WeRoot)
  if ($Explicit) {
    if (-not (Test-Path -LiteralPath $Explicit)) { throw "找不到指定工程：$Explicit" }
    $resolved = (Resolve-Path -LiteralPath $Explicit).Path
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'project.json'))) {
      throw "指定目录不是 Wallpaper Engine 工程（缺少 project.json）：$resolved"
    }
    return $resolved
  }
  if (-not $WeRoot) { throw '没有找到 Wallpaper Engine，请用 -ProjectPath 指定工程目录。' }
  $myProjects = Join-Path $WeRoot 'projects\myprojects'
  if (-not (Test-Path -LiteralPath $myProjects)) { throw "找不到 myprojects 目录：$myProjects" }
  foreach ($name in @('go-homepage-wallpaper', 'wallpaper_mypage')) {
    $candidate = Join-Path $myProjects $name
    if (Test-Path -LiteralPath (Join-Path $candidate 'project.json')) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  foreach ($dir in Get-ChildItem -LiteralPath $myProjects -Directory) {
    $projectFile = Join-Path $dir.FullName 'project.json'
    if ((Test-Path -LiteralPath $projectFile) -and (Select-String -LiteralPath $projectFile -Pattern 'Mypage|mypage' -Quiet)) {
      return $dir.FullName
    }
  }
  throw "在 $myProjects 里没有找到 Mypage 工程，请用 -ProjectPath 指定。"
}

$weRoot = ''
if ($ProjectPath) {
  $target = Find-TargetProject -Explicit $ProjectPath -WeRoot ''
  $weRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $target))
} else {
  $weRoot = Find-WallpaperEngine
  $target = Find-TargetProject -Explicit '' -WeRoot $weRoot
}

$companion = Join-Path $target 'companion\wallpaper_mypage-companion.exe'
Write-Host "目标工程：$target"
Write-Host "Wallpaper Engine：$weRoot"

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $target "_update-backup-$stamp"
New-Item -ItemType Directory -Path $backup -Force | Out-Null
foreach ($item in @('index.html', 'wallpaper.css', 'wallpaper-bridge.js', 'preview.png', 'css', 'js', 'plugins', 'fixtures', 'vendor', 'companion')) {
  $source = Join-Path $target $item
  if (Test-Path -LiteralPath $source) {
    Copy-Item -LiteralPath $source -Destination (Join-Path $backup $item) -Recurse -Force
  }
}
Write-Host "旧文件已备份：$backup"

# 只停止目标工程目录下的 companion，避免误杀源码调试进程。
$running = Get-CimInstance Win32_Process -Filter "Name = 'wallpaper_mypage-companion.exe'" -ErrorAction SilentlyContinue
foreach ($proc in @($running)) {
  $exePath = $proc.ExecutablePath
  if ($exePath -and $exePath.StartsWith($target, [System.StringComparison]::OrdinalIgnoreCase)) {
    Write-Host "停止旧 companion：PID $($proc.ProcessId)"
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Milliseconds 400

foreach ($item in @('index.html', 'wallpaper.css', 'wallpaper-bridge.js', 'preview.png', 'css', 'js', 'plugins', 'fixtures', 'vendor', 'companion')) {
  $source = Join-Path $here $item
  if (Test-Path -LiteralPath $source) {
    Copy-Item -LiteralPath $source -Destination (Join-Path $target $item) -Recurse -Force
    Write-Host "已更新：$item"
  }
}

if (-not (Test-Path -LiteralPath $companion)) {
  throw "更新后找不到 companion：$companion"
}

Write-Host '注册开机启动...'
Start-Process -FilePath $companion -ArgumentList @('-token', $Token, '-install-autostart') -Wait -WindowStyle Hidden
if (-not $NoStart) {
  Write-Host '启动 companion（最小化）...'
  Start-Process -FilePath $companion -ArgumentList @('-token', $Token, '-minimized') -WorkingDirectory (Split-Path -Parent $companion)
}

if (-not $NoLaunch -and $weRoot) {
  $weExe = Join-Path $weRoot 'wallpaper64.exe'
  if (-not (Test-Path -LiteralPath $weExe)) { $weExe = Join-Path $weRoot 'wallpaper32.exe' }
  if (Test-Path -LiteralPath $weExe) {
    Write-Host '重新打开壁纸...'
    Start-Process -FilePath $weExe -ArgumentList @('-control', 'openWallpaper', '-file', (Join-Path $target 'project.json'))
  }
}

Write-Host ''
Write-Host '更新完成。开机启动已注册到当前用户 Startup：wallpaper_mypage-companion.vbs'
Write-Host '如果壁纸没有立即刷新，请重新选择一次 Mypage（UI），或重启验证。'
