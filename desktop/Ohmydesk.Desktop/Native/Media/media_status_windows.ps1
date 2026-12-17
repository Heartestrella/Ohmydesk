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

$sha1 = [System.Security.Cryptography.SHA1]::Create()

# 返回 @{ uri; hash }。hash 用来判断“这张图是不是上一首那张”：
# SMTC 换歌时标题先到、封面后到，只按标题去重会把旧图挂到新歌头上。
function Get-ThumbnailDataUri($thumbRef) {
  $none = @{ uri = ''; hash = '' }
  if ($null -eq $thumbRef) { return $none }
  try {
    $stream = Await ($thumbRef.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $method = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1
    } | Select-Object -First 1
    if ($null -eq $method) { return $none }
    $netStream = $method.Invoke($null, @($stream))
    $memory = New-Object System.IO.MemoryStream
    try {
      $netStream.CopyTo($memory)
      $bytes = $memory.ToArray()
    } finally {
      $memory.Dispose()
      $netStream.Dispose()
    }
    if ($null -eq $bytes -or $bytes.Length -eq 0 -or $bytes.Length -gt 2097152) { return $none }
    $contentType = Get-ImageContentType $bytes
    $hash = ([BitConverter]::ToString($sha1.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    return @{
      uri = 'data:' + $contentType + ';base64,' + [Convert]::ToBase64String($bytes)
      hash = $hash
    }
  } catch {
    return $none
  }
}

# 每个应用单独记一份“已确认封面”，避免多会话轮询互相覆盖：
#   artKeys   app -> 已确认封面所属的曲目 key
#   artHashes app -> 已确认封面的内容哈希
#   artUris   app -> 已确认封面的 data URI（同专辑切歌时直接复用，不重读流）
#   artAlbums app -> 已确认封面所属的专辑
#   artPending app -> @{ key; since; attempt }，换歌后还在等新封面
$artKeys = @{}
$artHashes = @{}
$artUris = @{}
$artAlbums = @{}
$artPending = @{}
# 换歌后封面最多等多久；等不到就接受“没有封面”，但不能接受上一首的旧图。
$artSettleSeconds = 6
# 每次重读封面的最小间隔，别在 250ms 的轮询里反复开流。
$artRetrySeconds = 0.4
# 超过等待时间仍只读到旧图时放慢重试，继续等播放器刷新封面；
# 绝不能把旧图记到新歌头上，否则封面会永久停在换歌前那一张。
$artStaleRetrySeconds = 2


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
      $readAt = [DateTimeOffset]::Now
      $position = [double]$timeline.Position.TotalSeconds - [double]$timeline.StartTime.TotalSeconds
      $duration = [double]$timeline.EndTime.TotalSeconds - [double]$timeline.StartTime.TotalSeconds

      # Position 是“LastUpdatedTime 时刻”的位置，不是读取瞬间的位置。
      # 网易云的 SMTC 通常一两秒才刷新一次 timeline；如果只搬 Position，
      # 前端会在 3s/2s/3s 之间反复回拨。这里按时间差补上从上次更新到现在的播放量。
      if ([string]$info.PlaybackStatus -eq 'Playing') {
        try {
          $lastUpdated = $timeline.LastUpdatedTime
          if ($lastUpdated -ne $null -and $lastUpdated -ne [DateTimeOffset]::MinValue) {
            $ageSeconds = ($readAt - $lastUpdated).TotalSeconds
            if ($ageSeconds -gt 0 -and $ageSeconds -lt 30) { $position += $ageSeconds }
          }
        } catch {
          # 某些播放器不提供 LastUpdatedTime，保留原始 Position。
        }
      }
      if ($position -lt 0) { $position = 0 }
      if ($duration -lt 0) { $duration = 0 }
      if ($duration -gt 0 -and $position -gt $duration) { $position = $duration }

      $thumbKey = $app + '|' + $title + '|' + $artist + '|' + $album
      $now = [DateTime]::UtcNow
      $thumbUri = ''
      if ($thumbKey -ne [string]$artKeys[$app]) {
        # 只有“专辑名非空且确实相同”才能复用旧封面。网易云等播放器的
        # SMTC AlbumTitle 经常为空，空字符串也会等于上一首的空专辑，
        # 旧逻辑因此把第一张封面永久贴到后面每一首歌上。
        if ($artUris[$app] -and -not [string]::IsNullOrEmpty($album) -and $album -eq [string]$artAlbums[$app]) {
          # 同一张专辑换了曲目：封面本来就一样，直接复用，不用再读流。
          $artKeys[$app] = $thumbKey
          $thumbUri = $artUris[$app]
          $artPending.Remove($app)
        } else {
          $pending = $artPending[$app]
          if ($null -eq $pending -or $pending.key -ne $thumbKey) {
            $pending = @{ key = $thumbKey; since = $now; attempt = [DateTime]::MinValue }
            $artPending[$app] = $pending
          }
          $waited = ($now - $pending.since).TotalSeconds
          $attempt = $pending.attempt
          $retrySeconds = $artRetrySeconds
          if ($waited -ge $artSettleSeconds) { $retrySeconds = $artStaleRetrySeconds }
          if ($null -eq $attempt -or ($now - $attempt).TotalSeconds -ge $retrySeconds) {
            $pending.attempt = $now
            $art = Get-ThumbnailDataUri $props.Thumbnail
            if (-not [string]::IsNullOrEmpty($art.uri)) {
              # 内容和上一首完全一样，说明读到的是 SMTC 还没更新的旧封面。
              # 这里不能因为“等够了”就收下旧图：宁可先留白，继续等播放器
              # 刷新，也不能让封面永久停留在上一首。
              $sameAlbumCover = (-not [string]::IsNullOrEmpty($album)) -and ($album -eq [string]$artAlbums[$app])
              if ($art.hash -ne [string]$artHashes[$app] -or $sameAlbumCover) {
                $artKeys[$app] = $thumbKey
                $artHashes[$app] = $art.hash
                $artUris[$app] = $art.uri
                $artAlbums[$app] = $album
                $thumbUri = $art.uri
                $artPending.Remove($app)
              }
            } elseif ($waited -ge $artSettleSeconds) {
              # 等够了还是没有封面（有些播放器/视频压根没有）：记下来停止重试，
              # 免得每 400ms 一直去开一次流。
              $artKeys[$app] = $thumbKey
              $artHashes[$app] = ''
              $artUris[$app] = ''
              $artAlbums[$app] = $album
              $artPending.Remove($app)
            }
          }
        }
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
        readAt = $readAt.ToUnixTimeMilliseconds()
      }
      # 只在确认了新封面时才带上 thumbnail；否则留空，让前端先清掉旧图。
      if (-not [string]::IsNullOrEmpty($thumbUri)) { $row['thumbnail'] = $thumbUri }
      $sessions += $row
    }

    if ($sessions.Count -eq 0) {
      $artKeys = @{}
      $artHashes = @{}
      $artUris = @{}
      $artAlbums = @{}
      $artPending = @{}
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
    $artKeys = @{}
    $artHashes = @{}
    $artUris = @{}
    $artAlbums = @{}
    $artPending = @{}
    Write-Status ([ordered]@{
      ok = $false
      error = [string]$_.Exception.Message
      sessions = @()
      readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    })
  }

  Start-Sleep -Milliseconds 250
}
