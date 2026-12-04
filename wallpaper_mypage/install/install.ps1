<#
  wallpaper_mypage wallpaper installer
  把当前目录的 Web 壁纸项目复制到 Wallpaper Engine 的 myprojects 目录，
  可选启动快捷方式 companion，并调用 wallpaper32/64.exe 打开壁纸。

  这不是 .pkg 安装器：Wallpaper Engine 的 .pkg 只用于 Scene 壁纸。
#>
[CmdletBinding()]
param(
  [switch]$NoLaunch,
  [switch]$NoCompanion
)

$ErrorActionPreference = 'Stop'
$projectName = 'wallpaper_mypage'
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
  throw '没有找到 Wallpaper Engine。请先在 Steam 安装，或手动把项目复制到 wallpaper_engine\projects\myprojects。'
}

$we = Find-WallpaperEngine
$dest = Join-Path $we "projects\myprojects\$projectName"
Write-Host "Wallpaper Engine: $we"
Write-Host "项目目录: $dest"

$hereResolved = (Resolve-Path -LiteralPath $here).Path
if ($hereResolved -ne $dest) {
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  Copy-Item -Path (Join-Path $here '*') -Destination $dest -Recurse -Force
}

$projectFile = Join-Path $dest 'project.json'
if (-not (Test-Path -LiteralPath $projectFile)) {
  throw "复制后找不到 project.json：$projectFile"
}

if (-not $NoCompanion) {
  $companion = Join-Path $dest 'companion\wallpaper_mypage-companion.exe'
  if (Test-Path -LiteralPath $companion) {
    Write-Host '启动 companion（后台托盘；右键托盘图标可打开面板）...'
    Start-Process -FilePath $companion -ArgumentList '-token','gh039test','-minimized' -WorkingDirectory (Split-Path -Parent $companion)
  } else {
    Write-Warning '没有找到 companion\wallpaper_mypage-companion.exe，桌面快捷方式 Dock 将不可用。'
  }
}

if (-not $NoLaunch) {
  $exe = Join-Path $we 'wallpaper64.exe'
  if (-not (Test-Path -LiteralPath $exe)) { $exe = Join-Path $we 'wallpaper32.exe' }
  Write-Host '打开壁纸...'
  Start-Process -FilePath $exe -ArgumentList "-control openWallpaper -file `"$projectFile`""
}

Write-Host ''
Write-Host '完成。若壁纸没有立即切换，请在 Wallpaper Engine 的 Installed 里手动选择 Mypage（UI）。'
Write-Host '桌面快捷方式：右键系统托盘里的 companion 图标 →「复制服务地址」，把 http://127.0.0.1:17321/?token=... 填到壁纸属性「快捷方式 / 壁纸库助手地址」。'
