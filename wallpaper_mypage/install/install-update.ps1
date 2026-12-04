<#
  wallpaper_mypage 0.5.17 更新脚本

  只覆盖现有 Wallpaper Engine 工程里的页面代码和 companion，
  不动 project.json、壁纸库列表和 localStorage 配置。

  用法（在解压后的包目录里执行）：
    powershell -ExecutionPolicy Bypass -File .\install-update.ps1
    powershell -ExecutionPolicy Bypass -File .\install-update.ps1 -ProjectPath "F:\SteamLibrary\steamapps\common\wallpaper_engine\projects\myprojects\go-homepage-wallpaper"

  说明：
  - 默认 token 为 gh039test，与现有壁纸属性里的助手地址一致。
  - 更新脚本直接写 HKCU Run 注册表，避免 VBS 被安全软件拦截。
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

# 递归复制目录内容到已存在的目标目录，避免 Copy-Item 目录到已存在目录时
# 生成 js\js、css\css、companion\companion 这样的嵌套副本。
function Copy-Tree {
  param([string]$Source, [string]$Destination)
  if (Test-Path -LiteralPath $Source -PathType Container) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    Get-ChildItem -LiteralPath $Source -Force | ForEach-Object {
      Copy-Tree -Source $_.FullName -Destination (Join-Path $Destination $_.Name)
    }
    return
  }
  $parent = Split-Path -Parent $Destination
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  Copy-Item -LiteralPath $Source -Destination $Destination -Force
}

function Find-WallpaperEngine {
  $candidates = New-Object System.Collections.Generic.List[string]
  $steamRoots = New-Object System.Collections.Generic.List[string]
  foreach ($key in @('HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam')) {
    try {
      $steamPath = (Get-ItemProperty -Path $key -ErrorAction Stop).SteamPath
      if ($steamPath) { [void]$steamRoots.Add($steamPath) }
    } catch { }
  }
  foreach ($steamPath in @($steamRoots)) {
    [void]$candidates.Add((Join-Path $steamPath 'steamapps\common\wallpaper_engine'))
    # Wallpaper Engine 可能装在非 C 盘的 Steam Library；从 libraryfolders.vdf 补齐。
    $libraryFile = Join-Path $steamPath 'steamapps\libraryfolders.vdf'
    if (Test-Path -LiteralPath $libraryFile) {
      foreach ($line in Get-Content -LiteralPath $libraryFile -Encoding UTF8 -ErrorAction SilentlyContinue) {
        if ($line -match '"path"\s+"([^"]+)"') {
          $libraryPath = $matches[1].Replace('\\', '\')
          [void]$candidates.Add((Join-Path $libraryPath 'steamapps\common\wallpaper_engine'))
        }
      }
    }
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
foreach ($item in @('index.html', 'wallpaper.css', 'wallpaper-bridge.js', 'preview.png', 'version.json', 'css', 'js', 'plugins', 'fixtures', 'vendor', 'companion', 'scene', 'scene-demo.html')) {
  $source = Join-Path $target $item
  if (Test-Path -LiteralPath $source) {
    Copy-Tree -Source $source -Destination (Join-Path $backup $item)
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

foreach ($item in @('index.html', 'wallpaper.css', 'wallpaper-bridge.js', 'preview.png', 'version.json', 'css', 'js', 'plugins', 'fixtures', 'vendor', 'companion', 'scene', 'scene-demo.html')) {
  $source = Join-Path $here $item
  if (Test-Path -LiteralPath $source) {
    Copy-Tree -Source $source -Destination (Join-Path $target $item)
    Write-Host "已更新：$item"
  }
}

# 0.5.11 起歌词改成 plugins/lyrics.js；旧内置引擎如果不在更新包里，需要主动清掉。
$obsoleteLyrics = Join-Path $target 'js\lyrics-engine.js'
if (Test-Path -LiteralPath $obsoleteLyrics) {
  Remove-Item -LiteralPath $obsoleteLyrics -Force
  Write-Host '已清理旧歌词引擎：js\lyrics-engine.js'
}

if (-not (Test-Path -LiteralPath $companion)) {
  throw "更新后找不到 companion：$companion"
}

Write-Host '注册开机启动...'
$companionDir = Split-Path -Parent $companion
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runValue = '"' + $companion + '" -token "' + $Token + '" -minimized'
try {
  New-Item -Path $runKey -Force | Out-Null
  Set-ItemProperty -Path $runKey -Name 'wallpaper_mypage-companion' -Value $runValue -Type String
  $saved = (Get-ItemProperty -Path $runKey -Name 'wallpaper_mypage-companion').'wallpaper_mypage-companion'
  if ($saved -ne $runValue) { throw '注册表值校验失败' }
  Write-Host "开机启动已写入 HKCU Run：wallpaper_mypage-companion"
} catch {
  Write-Warning "开机启动写入失败：$($_.Exception.Message)"
}
if (-not $NoStart) {
  Write-Host '启动 companion（后台托盘）...'
  Start-Process -FilePath $companion -ArgumentList @('-token', $Token, '-minimized') -WorkingDirectory $companionDir
  # 页面里的天气/股票/歌词等插件会在加载时立即请求 companion；
  # 如果 companion 还没监听，首屏会显示“插件执行超时”，所以先等健康检查通过。
  Write-Host '等待 companion 就绪...'
  $healthUrl = 'http://127.0.0.1:17321/api?op=health&token=' + [uri]::EscapeDataString($Token)
  $healthy = $false
  for ($i = 0; $i -lt 40; $i++) {
    $health = & curl.exe -s --max-time 2 $healthUrl 2>$null
    if ($health -match '"ok"\s*:\s*true') { $healthy = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if ($healthy) {
    Write-Host 'companion 已就绪。'
  } else {
    Write-Warning 'companion 健康检查未通过，壁纸首屏插件可能暂时超时。'
  }
}

if (-not $NoLaunch -and $weRoot) {
  $weExe = Join-Path $weRoot 'wallpaper64.exe'
  if (-not (Test-Path -LiteralPath $weExe)) { $weExe = Join-Path $weRoot 'wallpaper32.exe' }
  if (Test-Path -LiteralPath $weExe) {
    $projectFile = Join-Path $target 'project.json'

    function Test-WallpaperRenderer {
      return [bool](Get-Process -Name 'webwallpaper64' -ErrorAction SilentlyContinue)
    }

    function Open-WallpaperProject {
      & $weExe -control openWallpaper -file $projectFile 2>$null | Out-Null
    }

    # 2.8.52 的 closeWallpaper 在本机会让 wallpaper64.exe 访问冲突崩溃，
    # 因此这里不再用 close/open 组合，而是重启 WE 主进程后重新打开工程。
    $weProcesses = @(Get-Process -Name 'wallpaper64', 'wallpaperui', 'webwallpaper64' -ErrorAction SilentlyContinue)
    if ($weProcesses.Count -gt 0) {
      Write-Host '重启 Wallpaper Engine（避免 closeWallpaper 崩溃）...'
      $weProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
      for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 250
        if (-not (Get-Process -Name 'wallpaper64', 'wallpaperui', 'webwallpaper64' -ErrorAction SilentlyContinue)) { break }
      }
    }

    Write-Host '启动 Wallpaper Engine...'
    Start-Process -FilePath $weExe
    for ($i = 0; $i -lt 30 -and -not (Get-Process -Name 'wallpaper64' -ErrorAction SilentlyContinue); $i++) {
      Start-Sleep -Milliseconds 500
    }
    # 等 UI 进程就绪后再发控制命令，否则 openWallpaper 可能落空。
    for ($i = 0; $i -lt 20 -and -not (Get-Process -Name 'wallpaperui' -ErrorAction SilentlyContinue); $i++) {
      Start-Sleep -Milliseconds 500
    }

    Write-Host '打开壁纸工程...'
    Open-WallpaperProject

    $rendererReady = $false
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Milliseconds 500
      if (Test-WallpaperRenderer) { $rendererReady = $true; break }
    }
    if (-not $rendererReady) {
      Write-Host '首次打开没有检测到渲染进程，重试 openWallpaper...'
      Open-WallpaperProject
      for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-WallpaperRenderer) { $rendererReady = $true; break }
      }
    }

    if ($rendererReady) {
      Write-Host '壁纸渲染进程已启动。'
    } else {
      Write-Warning '壁纸渲染进程仍未启动，请在 Wallpaper Engine 中手动重新选择 Mypage（UI）。'
    }
  }
}

Write-Host ''
Write-Host '更新完成。开机启动已注册到当前用户 HKCU Run：wallpaper_mypage-companion'
Write-Host '如果壁纸没有立即刷新，请重新选择一次 Mypage（UI），或重启验证。'
