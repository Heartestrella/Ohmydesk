<#
  list-shortcuts.ps1
  枚举当前用户桌面、公共桌面和 OneDrive 桌面上的 .lnk / .url，
  解析目标、参数、工作目录、URL 和图标，输出 JSON 数组给 companion.exe。

  只读操作；不启动任何快捷方式。兼容 Windows PowerShell 5.1。
#>
param(
  [switch]$Pretty
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

Add-Type -AssemblyName System.Drawing

function Get-ShortcutIconData {
  param([string]$ShortcutPath, [string]$TargetPath, [string]$IconLocation)

  $candidates = New-Object System.Collections.Generic.List[string]
  if ($IconLocation) {
    $iconFile = ($IconLocation -split ',')[0].Trim()
    $iconFile = [Environment]::ExpandEnvironmentVariables($iconFile)
    if ($iconFile) { [void]$candidates.Add($iconFile) }
  }
  if ($TargetPath) { [void]$candidates.Add($TargetPath) }
  if ($ShortcutPath) { [void]$candidates.Add($ShortcutPath) }

  foreach ($candidate in $candidates) {
    try {
      if (-not (Test-Path -LiteralPath $candidate)) { continue }
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($candidate)
      if (-not $icon) { continue }
      $bitmap = $icon.ToBitmap()
      $stream = New-Object System.IO.MemoryStream
      $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
      $bytes = $stream.ToArray()
      $stream.Dispose()
      $bitmap.Dispose()
      $icon.Dispose()
      if ($bytes.Length -gt 0 -and $bytes.Length -lt 262144) {
        return 'data:image/png;base64,' + [Convert]::ToBase64String($bytes)
      }
    } catch { }
  }
  return ''
}

function Get-StableId {
  param([string]$Value)
  try {
    $sha = [System.Security.Cryptography.SHA1]::Create()
    $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Value.ToLowerInvariant()))
    return ([System.BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant().Substring(0, 12)
  } catch {
    return [guid]::NewGuid().ToString('N').Substring(0, 12)
  }
}

$directories = New-Object System.Collections.ArrayList
$seenDirs = @{}

function Add-DesktopDirectory {
  param([string]$Path, [string]$Source)
  if (-not $Path) { return }
  $expanded = [Environment]::ExpandEnvironmentVariables($Path)
  if (-not (Test-Path -LiteralPath $expanded -PathType Container)) { return }
  $key = $expanded.TrimEnd('\').ToLowerInvariant()
  if ($seenDirs.ContainsKey($key)) { return }
  $seenDirs[$key] = $true
  [void]$directories.Add([pscustomobject]@{ Path = $expanded; Source = $Source })
}

Add-DesktopDirectory ([Environment]::GetFolderPath('Desktop')) '用户桌面'
Add-DesktopDirectory ([Environment]::GetFolderPath('CommonDesktopDirectory')) '公共桌面'
Add-DesktopDirectory (Join-Path $env:PUBLIC 'Desktop') '公共桌面'
if ($env:OneDrive) { Add-DesktopDirectory (Join-Path $env:OneDrive 'Desktop') 'OneDrive' }
if ($env:OneDriveCommercial) { Add-DesktopDirectory (Join-Path $env:OneDriveCommercial 'Desktop') 'OneDrive 工作' }

$items = New-Object System.Collections.ArrayList
$seenFiles = @{}
$seenEntries = @{}
$wsh = New-Object -ComObject WScript.Shell

foreach ($dir in $directories) {
  Get-ChildItem -LiteralPath $dir.Path -File -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -eq '.lnk' -or $_.Extension -eq '.url' } |
    ForEach-Object {
      $fullPath = $_.FullName
      $fileKey = $fullPath.ToLowerInvariant()
      if ($seenFiles.ContainsKey($fileKey)) { return }
      $seenFiles[$fileKey] = $true

      $target = ''
      $arguments = ''
      $workingDir = ''
      $url = ''
      $iconLocation = ''

      if ($_.Extension -eq '.lnk') {
        try {
          $shortcut = $wsh.CreateShortcut($fullPath)
          $target = [string]$shortcut.TargetPath
          $arguments = [string]$shortcut.Arguments
          $workingDir = [string]$shortcut.WorkingDirectory
          $iconLocation = [string]$shortcut.IconLocation
        } catch { }
      } else {
        $lines = Get-Content -LiteralPath $fullPath -ErrorAction SilentlyContinue
        $urlLine = $lines | Where-Object { $_ -match '^\s*URL=' } | Select-Object -First 1
        if ($urlLine) { $url = ($urlLine -replace '^\s*URL=\s*', '').Trim() }
        $iconLine = $lines | Where-Object { $_ -match '^\s*IconFile=' } | Select-Object -First 1
        if ($iconLine) { $iconLocation = ($iconLine -replace '^\s*IconFile=\s*', '').Trim() }
        $target = $url
      }

      $icon = Get-ShortcutIconData -ShortcutPath $fullPath -TargetPath $target -IconLocation $iconLocation
      $displayName = if ($_.BaseName) { $_.BaseName } else { $_.Name }

      # 用户桌面、公共桌面和 OneDrive 桌面可能指向同一套快捷方式；只按文件路径
      # 去重会把同一个应用算多次。这里按“显示名 + 目标”去重，保留先枚举到的项。
      $dedupeTarget = if ($url) { $url } elseif ($target) { $target } else { $arguments }
      $dedupeKey = (($displayName + '|' + $dedupeTarget).ToLowerInvariant())
      if ($seenEntries.ContainsKey($dedupeKey)) { return }
      $seenEntries[$dedupeKey] = $true

      # 目标、URL、参数全空的快捷方式无法启动，通常是损坏项或安装残留；
      # 留在列表里只会出现空图标，并让数量对不上。
      if (-not $target -and -not $url -and -not $arguments) { return }

      [void]$items.Add([pscustomobject]@{
        id         = Get-StableId $fullPath
        name       = $displayName
        target     = $target
        args       = $arguments
        workingDir = $workingDir
        url        = $url
        source     = $dir.Source
        kind       = $_.Extension.TrimStart('.').ToLowerInvariant()
        icon       = $icon
        path       = $fullPath
      })
    }
}

$json = ConvertTo-Json -InputObject @($items) -Depth 4 -Compress
if ($Pretty) {
  $json = ConvertTo-Json -InputObject @($items) -Depth 4
}
Write-Output $json
