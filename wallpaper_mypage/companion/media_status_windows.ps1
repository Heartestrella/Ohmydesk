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
  $json = $obj | ConvertTo-Json -Compress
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

$lastThumbKey = ''
$lastThumbUri = ''
$lastThumbAttempt = [DateTime]::UtcNow
$thumbDirty = $false

while ($true) {
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }

  try {
    if ($null -eq $manager) {
      $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) {
      $lastThumbKey = ''
      $lastThumbUri = ''
      Write-Status ([ordered]@{ ok = $false; error = 'no media session'; readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() })
    } else {
      $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $timeline = $session.GetTimelineProperties()
      $info = $session.GetPlaybackInfo()

      $title = [string]$props.Title
      $artist = [string]$props.Artist
      $album = [string]$props.AlbumTitle
      $position = [double]$timeline.Position.TotalSeconds - [double]$timeline.StartTime.TotalSeconds
      $duration = [double]$timeline.EndTime.TotalSeconds - [double]$timeline.StartTime.TotalSeconds
      if ($position -lt 0) { $position = 0 }
      if ($duration -lt 0) { $duration = 0 }

      $thumbKey = $title + '|' + $artist + '|' + $album
      $thumbDirty = $false
      $now = [DateTime]::UtcNow
      $needsThumb = ($thumbKey -ne $lastThumbKey) -or ([string]::IsNullOrEmpty($lastThumbUri) -and ($now - $lastThumbAttempt).TotalSeconds -ge 5)
      if ($needsThumb) {
        $lastThumbKey = $thumbKey
        $lastThumbAttempt = $now
        $lastThumbUri = Get-ThumbnailDataUri $props.Thumbnail
        $thumbDirty = $true
      }

      $status = [ordered]@{
        ok = $true
        title = $title
        artist = $artist
        album = $album
        position = $position
        duration = $duration
        state = [string]$info.PlaybackStatus
        canSeek = [bool]$info.Controls.IsPlaybackPositionEnabled
        source = [string]$session.SourceAppUserModelId
        thumbnailKey = $thumbKey
        readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      }
      if ($thumbDirty) { $status['thumbnail'] = $lastThumbUri }
      Write-Status $status
    }
  } catch {
    $manager = $null
    $lastThumbKey = ''
    $lastThumbUri = ''
    Write-Status ([ordered]@{ ok = $false; error = [string]$_.Exception.Message; readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() })
  }

  Start-Sleep -Milliseconds 250
}
