<#
  list-shortcuts.ps1
  枚举当前用户桌面、公共桌面和 OneDrive 桌面上的快捷方式、文件夹和普通文件，
  解析 .lnk / .url 的目标、参数、工作目录、URL 和图标，输出 JSON 数组给 companion.exe。

  只读操作；不启动任何快捷方式。兼容 Windows PowerShell 5.1。
#>
param(
  [switch]$Pretty,
  [switch]$NoIcons,
  [string[]]$OnlyPath
)

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

Add-Type -AssemblyName System.Drawing
$script:shellIconReady = $false
try {
  Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class MypageShellIcon {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct SHFILEINFO {
    public IntPtr hIcon;
    public int iIcon;
    public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Auto)]
  private static extern IntPtr SHGetFileInfo(string pszPath, uint dwFileAttributes, ref SHFILEINFO psfi, uint cbFileInfo, uint uFlags);
  [DllImport("user32.dll")]
  private static extern bool DestroyIcon(IntPtr hIcon);
  public static Icon GetLargeIcon(string path, uint attributes) {
    SHFILEINFO info = new SHFILEINFO();
    IntPtr result = SHGetFileInfo(path, attributes, ref info, (uint)Marshal.SizeOf(info), 0x000000100);
    if (result == IntPtr.Zero || info.hIcon == IntPtr.Zero) return null;
    try { return (Icon)Icon.FromHandle(info.hIcon).Clone(); }
    finally { DestroyIcon(info.hIcon); }
  }
}
"@ -ReferencedAssemblies System.Drawing -ErrorAction Stop
  $script:shellIconReady = $true
} catch { }

$script:iconDeadline = [DateTime]::UtcNow.AddSeconds(15)

function Convert-IconToPngData {
  param([System.Drawing.Icon]$Icon)
  if (-not $Icon) { return '' }
  try {
    $bitmap = $Icon.ToBitmap()
    $stream = New-Object System.IO.MemoryStream
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $stream.ToArray()
    $stream.Dispose()
    $bitmap.Dispose()
    if ($bytes.Length -gt 0 -and $bytes.Length -lt 262144) {
      return 'data:image/png;base64,' + [Convert]::ToBase64String($bytes)
    }
  } catch { }
  return ''
}

function Test-LocalIconPath {
  param([string]$Path)
  if (-not $Path) { return $false }
  # 网络路径/URL 的图标查询可能卡住资源管理器；只读本地盘符路径。
  return ($Path -match '^[A-Za-z]:\\')
}

function Get-ShellIconData {
  param([string]$Path, [bool]$Folder = $false)
  if ($NoIcons -or -not $script:shellIconReady) { return '' }
  if ([DateTime]::UtcNow -gt $script:iconDeadline) { return '' }
  if (-not (Test-LocalIconPath $Path)) { return '' }
  try {
    $attributes = if ($Folder) { [uint32]0x10 } else { [uint32]0 }
    $icon = [MypageShellIcon]::GetLargeIcon($Path, $attributes)
    if (-not $icon) { return '' }
    $data = Convert-IconToPngData $icon
    $icon.Dispose()
    return $data
  } catch { return '' }
}

function Get-ShortcutIconData {
  param([string]$ShortcutPath, [string]$TargetPath, [string]$IconLocation)

  if ($NoIcons) { return '' }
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
      if (-not (Test-LocalIconPath $candidate)) { continue }
      if ([DateTime]::UtcNow -gt $script:iconDeadline) { break }
      if (-not (Test-Path -LiteralPath $candidate)) { continue }
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($candidate)
      if (-not $icon) { continue }
      $data = Convert-IconToPngData $icon
      $icon.Dispose()
      if ($data) { return $data }
    } catch { }
  }
  # 目标图标不可用时退回快捷方式自身的系统图标，至少不会出现空白块。
  return Get-ShellIconData -Path $ShortcutPath -Folder $false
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
if ($env:PUBLIC) { Add-DesktopDirectory (Join-Path $env:PUBLIC 'Desktop') '公共桌面' }
if ($env:OneDrive) { Add-DesktopDirectory (Join-Path $env:OneDrive 'Desktop') 'OneDrive' }
if ($env:OneDriveCommercial) { Add-DesktopDirectory (Join-Path $env:OneDriveCommercial 'Desktop') 'OneDrive 工作' }

# watcher 增量模式只处理变化路径；Path 由 companion 以参数传入。
$onlyPathKeys = @{}
foreach ($p in @($OnlyPath)) {
  if (-not $p) { continue }
  try { $onlyPathKeys[[IO.Path]::GetFullPath($p).ToLowerInvariant()] = $true } catch { }
}

$items = New-Object System.Collections.ArrayList
$seenFiles = @{}
$seenEntries = @{}
$wsh = New-Object -ComObject WScript.Shell

function Add-ShortcutItem {
  param($File, [string]$Source)
  $fullPath = [string]$File.FullName
  $fileKey = $fullPath.ToLowerInvariant()
  if ($seenFiles.ContainsKey($fileKey)) { return }
  $seenFiles[$fileKey] = $true

  $target = ''
  $arguments = ''
  $workingDir = ''
  $url = ''
  $iconLocation = ''
  $extension = [string]$File.Extension

  if ($extension -eq '.lnk') {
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

  $displayName = if ($File.BaseName) { $File.BaseName } else { $File.Name }
  # 用户桌面、公共桌面和 OneDrive 桌面可能指向同一套快捷方式；
  # 按“显示名 + 目标”去重，保留先枚举到的项。
  $dedupeTarget = if ($url) { $url } elseif ($target) { $target } else { $arguments }
  $dedupeKey = (($displayName + '|' + $dedupeTarget).ToLowerInvariant())
  if ($seenEntries.ContainsKey($dedupeKey)) { return }
  $seenEntries[$dedupeKey] = $true

  if (-not $target -and -not $url -and -not $arguments) { return }

  $icon = Get-ShortcutIconData -ShortcutPath $fullPath -TargetPath $target -IconLocation $iconLocation
  [void]$items.Add([pscustomobject]@{
    id         = Get-StableId $fullPath
    name       = $displayName
    target     = $target
    args       = $arguments
    workingDir = $workingDir
    url        = $url
    source     = $Source
    kind       = $extension.TrimStart('.').ToLowerInvariant()
    icon       = $icon
    path       = $fullPath
  })
}

foreach ($dir in $directories) {
  Get-ChildItem -LiteralPath $dir.Path -Force -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Name -ne 'desktop.ini' -and
      -not ($_.Attributes -band [System.IO.FileAttributes]::Hidden) -and
      -not ($_.Attributes -band [System.IO.FileAttributes]::System) -and
      ($onlyPathKeys.Count -eq 0 -or $onlyPathKeys.ContainsKey(([string]$_.FullName).ToLowerInvariant()))
    } |
    ForEach-Object {
      $fullPath = [string]$_.FullName
      $fileKey = $fullPath.ToLowerInvariant()
      $isDir = [bool]$_.PSIsContainer
      $extension = [string]$_.Extension

      if (-not $isDir -and ($extension -eq '.lnk' -or $extension -eq '.url')) {
        Add-ShortcutItem -File $_ -Source $dir.Source
        return
      }

      if ($seenFiles.ContainsKey($fileKey)) { return }
      $seenFiles[$fileKey] = $true

      $kind = if ($isDir) { 'folder' } elseif ($extension) { $extension.TrimStart('.').ToLowerInvariant() } else { 'file' }
      $displayName = if ($_.BaseName) { $_.BaseName } else { $_.Name }
      $icon = if ($isDir) {
        Get-ShellIconData -Path $fullPath -Folder $true
      } else {
        Get-ShellIconData -Path $fullPath -Folder $false
      }

      [void]$items.Add([pscustomobject]@{
        id         = Get-StableId $fullPath
        name       = $displayName
        target     = $fullPath
        args       = ''
        workingDir = ''
        url        = ''
        source     = $dir.Source
        kind       = $kind
        icon       = $icon
        path       = $fullPath
      })
    }
}

# 文件夹优先，其它按名称排序；页面选择器仍按这个顺序显示，选中角标另存显示顺序。
$ordered = @($items | Sort-Object `
  @{ Expression = { if ($_.kind -eq 'folder') { 0 } else { 1 } } },
  @{ Expression = { ([string]$_.name).ToLowerInvariant() } })

if ($Pretty) {
  ConvertTo-Json -InputObject $ordered -Depth 4
} else {
  ConvertTo-Json -InputObject $ordered -Depth 4 -Compress
}
