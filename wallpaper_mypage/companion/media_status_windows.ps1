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

while ($true) {
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }

  try {
    if ($null -eq $manager) {
      $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) {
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

      Write-Status ([ordered]@{
        ok = $true
        title = $title
        artist = $artist
        album = $album
        position = $position
        duration = $duration
        state = [string]$info.PlaybackStatus
        canSeek = [bool]$info.Controls.IsPlaybackPositionEnabled
        source = [string]$session.SourceAppUserModelId
        readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      })
    }
  } catch {
    $manager = $null
    Write-Status ([ordered]@{ ok = $false; error = [string]$_.Exception.Message; readAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() })
  }

  Start-Sleep -Milliseconds 250
}
