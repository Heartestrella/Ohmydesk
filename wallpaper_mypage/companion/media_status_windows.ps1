$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$parentPid = __PARENT_PID__

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$manager = $null

function Write-Status($obj) {
  # 会话是嵌套数组，-Depth 不够会被 ConvertTo-Json 折成字符串。
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Get-ImageContentType([byte[]]$bytes) {
  if ($null -eq $bytes -or $bytes.Length -lt 4) { return 'image/jpeg' }
  if ($bytes.Length -ge 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { return 'image/png' }
  if ($bytes.Length -ge 12) {
    $head = [Text.Encoding]::ASCII.GetString($bytes, 0, 12)
    if ($head.StartsWith('RIFF') -and $head.Substring(8, 4) -eq 'WEBP') { return 'image/webp' }
  }
  if ($bytes.Length -ge 6) {
    $head = [Text.Encoding]::ASCII.GetString($bytes, 0, 6)
    if ($head -eq 'GIF87a' -or $head -eq 'GIF89a') { return 'image/gif' }
  }
  return 'image/jpeg'
}

function Get-ThumbnailDataUri($thumbRef) {
  if ($null -eq $thumbRef) { return '' }
  try {
    $stream = Await ($thumbRef.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $method = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1
    } | Select-Object -First 1
    if ($null -eq $method) { return '' }
    $netStream = $method.Invoke($null, @($stream))
    $memory = New-Object System.IO.MemoryStream
    try {
      $netStream.CopyTo($memory)
      $bytes = $memory.ToArray()
    } finally {
      $memory.Dispose()
      $netStream.Dispose()
    }
    if ($null -eq $bytes -or $bytes.Length -eq 0 -or $bytes.Length -gt 2097152) { return '' }
    $contentType = Get-ImageContentType $bytes
    return 'data:' + $contentType + ';base64,' + [Convert]::ToBase64String($bytes)
  } catch {
    return ''
  }
}

# 每个应用单独记一次封面，避免多会话轮询时互相覆盖。
$lastThumbKeys = @{}
$lastThumbUris = @{}
$lastThumbAttempts = @{}

while ($true) {
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }

  try {
    if ($null -eq $manager) {
      $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }

    $current = $manager.GetCurrentSession()
    $currentApp = ''
    if ($null -ne $current) { $currentApp = [string]$current.SourceAppUserModelId }

    $sessions = @()
    foreach ($session in $manager.GetSessions()) {
      if ($null -eq $session) { continue }
      $app = [string]$session.SourceAppUserModelId
      try {
        $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $timeline = $session.GetTimelineProperties()
        $info = $session.GetPlaybackInfo()
      } catch {
        continue
      }

      $title = [string]$props.Title
      $artist = [string]$props.Artist
      $album = [string]$props.AlbumTitle
      $position = [double]$timeline.Position.TotalSeconds - [double]$timeline.StartTime.TotalSeconds
      $duration = [double]$timeline.EndTime.TotalSeconds - [double]$timeline.StartTime.TotalSeconds
      if ($position -lt 0) { $position = 0 }
      if ($duration -lt 0) { $duration = 0 }

      $thumbKey = $app + '|' + $title + '|' + $artist + '|' + $album
      $now = [DateTime]::UtcNow
      $needsThumb = ($thumbKey -ne $lastThumbKeys[$app])
      if (-not $needsThumb -and [string]::IsNullOrEmpty($lastThumbUris[$app])) {
        $attempt = $lastThumbAttempts[$app]
        if ($null -eq $attempt -or ($now - $attempt).TotalSeconds -ge 5) { $needsThumb = $true }
      }
      $thumbUri = ''
      if ($needsThumb) {
        $lastThumbKeys[$app] = $thumbKey
        $lastThumbAttempts[$app] = $now
        $thumbUri = Get-ThumbnailDataUri $props.Thumbnail
        $lastThumbUris[$app] = $thumbUri
      }

      $row = [ordered]@{
        app = $app
        title = $title
        artist = $artist
        album = $album
        position = $position
        duration = $duration
        state = [string]$info.PlaybackStatus
        canSeek = [bool]$info.Controls.IsPlaybackPositionEnabled
        isCurrent = ($app -ne '' -and $app -eq $currentApp)
        thumbnailKey = $thumbKey
        readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      }
      if ($needsThumb -and -not [string]::IsNullOrEmpty($thumbUri)) { $row['thumbnail'] = $thumbUri }
      $sessions += $row
    }

    if ($sessions.Count -eq 0) {
      $lastThumbKeys = @{}
      $lastThumbUris = @{}
      $lastThumbAttempts = @{}
      Write-Status ([ordered]@{
        ok = $false
        error = 'no media session'
        sessions = @()
        readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      })
    } else {
      # 顶层字段保持旧契约（当前会话）；前端按设置挑 sessions 里的任意一组。
      $top = $null
      if ($currentApp -ne '') {
        $top = $sessions | Where-Object { $_.app -eq $currentApp } | Select-Object -First 1
      }
      if ($null -eq $top) {
        $top = $sessions | Where-Object { $_.state -eq 'Playing' -and $_.title -ne '' } | Select-Object -First 1
      }
      if ($null -eq $top) {
        $top = $sessions | Where-Object { $_.title -ne '' } | Select-Object -First 1
      }
      if ($null -eq $top) { $top = $sessions[0] }

      $status = [ordered]@{
        ok = $true
        title = $top.title
        artist = $top.artist
        album = $top.album
        position = $top.position
        duration = $top.duration
        state = $top.state
        canSeek = $top.canSeek
        source = $top.app
        thumbnailKey = $top.thumbnailKey
        sessions = $sessions
        readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      }
      if ($top.Contains('thumbnail')) { $status['thumbnail'] = $top['thumbnail'] }
      Write-Status $status
    }
  } catch {
    $manager = $null
    $lastThumbKeys = @{}
    $lastThumbUris = @{}
    $lastThumbAttempts = @{}
    Write-Status ([ordered]@{
      ok = $false
      error = [string]$_.Exception.Message
      sessions = @()
      readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    })
  }

  Start-Sleep -Milliseconds 250
}
