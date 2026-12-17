using System.Diagnostics;
using System.Text;
using Ohmydesk.Desktop.Native;

namespace Ohmydesk.Desktop.Native.Media;

/// <summary>
/// 媒体控制。没有 app 时直接打系统媒体键（和 Wallpaper Engine 一样，
/// 谁持有 SMTC 就控制谁）；钉了某个应用时走 WinRT，只对该会话生效。
/// </summary>
public static class MediaControl
{
    private const byte VkMediaNextTrack = 0xB0;
    private const byte VkMediaPrevTrack = 0xB1;
    private const byte VkMediaStop = 0xB2;
    private const byte VkMediaPlayPause = 0xB3;
    private const uint KeyeventfKeyup = 0x0002;

    public static string SendAction(string action)
    {
        byte vk;
        switch (action)
        {
            case "toggle":
            case "playpause":
            case "play":
            case "pause":
                vk = VkMediaPlayPause;
                break;
            case "next":
                vk = VkMediaNextTrack;
                break;
            case "prev":
            case "previous":
                vk = VkMediaPrevTrack;
                break;
            case "stop":
                vk = VkMediaStop;
                break;
            default:
                throw new ArgumentException($"不支持的媒体操作：{action}");
        }

        Win32.keybd_event(vk, 0, 0, UIntPtr.Zero);
        Win32.keybd_event(vk, 0, KeyeventfKeyup, UIntPtr.Zero);
        return "";
    }

    public static void SendActionForApp(string action, string app)
    {
        var script = """
            $ErrorActionPreference='Stop'
            [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
            Add-Type -AssemblyName System.Runtime.WindowsRuntime
            $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
            function Await($WinRtTask, $ResultType) {
              $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
              $netTask = $asTask.Invoke($null, @($WinRtTask))
              $netTask.Wait(-1) | Out-Null
              $netTask.Result
            }
            [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
            $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
            $target = $null
            foreach ($item in $manager.GetSessions()) {
              if ([string]$item.SourceAppUserModelId -eq $env:WM_SMTC_APP) { $target = $item; break }
            }
            if ($null -eq $target) { Write-Error 'media session not found'; exit 3 }
            $ok = $false
            switch ($env:WM_SMTC_ACTION) {
              'next' { $ok = Await ($target.TrySkipNextAsync()) ([bool]) }
              'prev' { $ok = Await ($target.TrySkipPreviousAsync()) ([bool]) }
              'stop' { $ok = Await ($target.TryStopAsync()) ([bool]) }
              'play' { $ok = Await ($target.TryPlayAsync()) ([bool]) }
              'pause' { $ok = Await ($target.TryPauseAsync()) ([bool]) }
              default { $ok = Await ($target.TryTogglePlayPauseAsync()) ([bool]) }
            }
            if (-not $ok) { Write-Error 'media action unsupported'; exit 4 }
            """;

        Run(script, 8000, ("WM_SMTC_APP", app), ("WM_SMTC_ACTION", action));
    }

    public static void Seek(double seconds, string app)
    {
        var targetLookup = string.IsNullOrEmpty(app)
            ? "$session = $manager.GetCurrentSession()\nif ($null -eq $session) { Write-Error 'no media session'; exit 3 }"
            : """
              $session = $null
              foreach ($item in $manager.GetSessions()) {
                if ([string]$item.SourceAppUserModelId -eq $env:WM_SMTC_APP) { $session = $item; break }
              }
              if ($null -eq $session) { Write-Error 'media session not found'; exit 3 }
              """;

        var script = $$"""
            $ErrorActionPreference='Stop'
            [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
            Add-Type -AssemblyName System.Runtime.WindowsRuntime
            $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
            function Await($WinRtTask, $ResultType) {
              $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
              $netTask = $asTask.Invoke($null, @($WinRtTask))
              $netTask.Wait(-1) | Out-Null
              $netTask.Result
            }
            [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
            $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
            {{targetLookup}}
            $ticks = [long]({{seconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)}} * 10000000)
            $ok = Await ($session.TryChangePlaybackPositionAsync($ticks)) ([bool])
            if (-not $ok) { Write-Error 'seek unsupported'; exit 4 }
            """;

        Run(script, 6000, ("WM_SMTC_APP", app));
    }

    private static void Run(string script, int timeoutMs, params (string Key, string Value)[] env)
    {
        var psi = new ProcessStartInfo("powershell.exe")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var arg in new[]
                 {
                     "-NoLogo", "-NoProfile", "-NonInteractive",
                     "-ExecutionPolicy", "Bypass", "-Command", script
                 })
        {
            psi.ArgumentList.Add(arg);
        }
        foreach (var (key, value) in env) psi.Environment[key] = value;

        using var process = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 powershell.exe");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();

        if (!process.WaitForExit(timeoutMs))
        {
            try
            {
                process.Kill(true);
            }
            catch
            {
                // ignore
            }
            throw new TimeoutException("控制当前播放器超时");
        }

        var message = (stderr.GetAwaiter().GetResult() + stdout.GetAwaiter().GetResult()).Trim();
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException(message.Length > 0 ? message : $"powershell exited {process.ExitCode}");
        }
    }
}
