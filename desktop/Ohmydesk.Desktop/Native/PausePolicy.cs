using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 桌面组件的自动暂停策略。配置存在 main.json 顶层，设置页直接读写。
/// </summary>
internal sealed record PausePolicy(bool PauseOnMaximized, bool PauseOnFocus)
{
    public static readonly PausePolicy Default = new(true, false);

    public static PausePolicy FromConfig(JsonObject? config)
    {
        if (config is null) return Default;
        return new PausePolicy(
            ReadBool(config["pauseOnMaximized"], true),
            ReadBool(config["pauseOnFocus"], false));
    }

    private static bool ReadBool(JsonNode? node, bool fallback)
    {
        if (node is not JsonValue value) return fallback;
        if (value.TryGetValue<bool>(out var flag)) return flag;
        if (value.TryGetValue<string>(out var text) && bool.TryParse(text, out var parsed)) return parsed;
        return fallback;
    }
}

internal enum PauseReason
{
    None,
    Maximized,
    Foreground
}

/// <summary>
/// 判断是否需要暂停桌面层。只关心主屏：当前桌面宿主只覆盖主屏，
/// 副屏上的最大化窗口不影响它。
/// </summary>
internal static class PauseDetector
{
    private const int CoverTolerance = 2;
    private const int DwmwaCloaked = 14;

    private static readonly HashSet<string> ShellClasses = new(StringComparer.OrdinalIgnoreCase)
    {
        "Progman",
        "WorkerW",
        "SHELLDLL_DefView",
        "Shell_TrayWnd",
        "NotifyIconOverflowWindow",
        "Windows.UI.Core.CoreWindow",
        "XamlExplorerHostIslandWindow",
        "MultitaskingViewFrame",
        "ForegroundStaging",
        "ApplicationManager_DesktopShellWindow",
        "TaskListThumbnailWnd"
    };

    public static PauseReason Evaluate(IntPtr overlayHwnd, PausePolicy policy)
    {
        if (!policy.PauseOnMaximized && !policy.PauseOnFocus)
            return PauseReason.None;

        var foreground = Win32.GetForegroundWindow();
        if (policy.PauseOnFocus && IsOtherAppWindow(foreground, overlayHwnd))
            return PauseReason.Foreground;

        if (policy.PauseOnMaximized && HasMaximizedWindow(overlayHwnd))
            return PauseReason.Maximized;

        return PauseReason.None;
    }

    private static bool HasMaximizedWindow(IntPtr overlayHwnd)
    {
        var primary = Win32.MonitorFromPoint(
            new Win32.POINT { X = 0, Y = 0 },
            Win32.MONITOR_DEFAULTTOPRIMARY);
        var found = false;

        Win32.EnumWindows((hwnd, _) =>
        {
            if (found || !IsOtherAppWindow(hwnd, overlayHwnd)) return true;

            // 副屏最大化不影响主屏桌面层。
            if (Win32.MonitorFromWindow(hwnd, Win32.MONITOR_DEFAULTTONEAREST) != primary)
                return true;

            if (!Win32.GetWindowRect(hwnd, out var rect)) return true;
            if (!Win32.IsZoomed(hwnd) && !CoversWorkAreaOrMonitor(hwnd, rect)) return true;

            found = true;
            return false;
        }, IntPtr.Zero);

        return found;
    }

    private static bool IsOtherAppWindow(IntPtr hwnd, IntPtr overlayHwnd)
    {
        if (hwnd == IntPtr.Zero || hwnd == overlayHwnd) return false;
        if (!Win32.IsWindowVisible(hwnd) || Win32.IsIconic(hwnd)) return false;

        // 有 owner 的多是对话框/工具窗，不作为“其他软件主窗口”。
        if (Win32.GetWindow(hwnd, Win32.GW_OWNER) != IntPtr.Zero) return false;

        var exStyle = Win32.GetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE).ToInt64();
        if ((exStyle & (Win32.WS_EX_TOOLWINDOW | Win32.WS_EX_NOACTIVATE)) != 0) return false;

        if (ShellClasses.Contains(Win32.GetClassName(hwnd))) return false;

        var title = Win32.GetWindowText(hwnd);
        if (title.Contains("Ohmydesk 设置", StringComparison.Ordinal) ||
            title.Contains("Ohmydesk Desktop", StringComparison.Ordinal))
            return false;

        Win32.GetWindowThreadProcessId(hwnd, out var pid);
        if (pid == Environment.ProcessId) return false;

        if (!Win32.GetWindowRect(hwnd, out var rect)) return false;
        if (rect.Width <= 0 || rect.Height <= 0) return false;

        // DWM 隐身窗口（其他虚拟桌面、挂起的 UWP）不算。
        if (Win32.DwmGetWindowAttribute(hwnd, DwmwaCloaked, out var cloaked, sizeof(int)) == 0 &&
            cloaked != 0)
            return false;

        return true;
    }

    private static bool CoversWorkAreaOrMonitor(IntPtr hwnd, Win32.RECT rect)
    {
        var monitor = Win32.MonitorFromWindow(hwnd, Win32.MONITOR_DEFAULTTONEAREST);
        var info = new Win32.MONITORINFO { cbSize = Marshal.SizeOf<Win32.MONITORINFO>() };
        if (!Win32.GetMonitorInfoW(monitor, ref info)) return false;

        return Covers(rect, info.rcWork) || Covers(rect, info.rcMonitor);
    }

    private static bool Covers(Win32.RECT rect, Win32.RECT target)
        => rect.Left <= target.Left + CoverTolerance &&
           rect.Top <= target.Top + CoverTolerance &&
           rect.Right >= target.Right - CoverTolerance &&
           rect.Bottom >= target.Bottom - CoverTolerance;
}
