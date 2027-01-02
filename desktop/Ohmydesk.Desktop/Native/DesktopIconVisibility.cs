using Microsoft.Win32;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 隐藏 / 恢复 Windows 桌面图标。
///
/// 启动时默认隐藏桌面图标，只留下 Ohmydesk 的组件；具体做法是给桌面视图
/// SHELLDLL_DefView 发资源管理器自己的「显示桌面图标」命令 0x7402，
/// 由 shell 同步更新图标列表可见性和 HKCU 的 HideIcons 注册表值。
/// 这样桌面右键菜单的勾选状态、explorer 重启后的状态都保持一致，
/// 托盘菜单里也可以用同一条命令随时恢复。
/// </summary>
internal static class DesktopIconVisibility
{
    private const uint WM_COMMAND = 0x0111;
    private static readonly IntPtr ShowDesktopIconsCommand = new(0x7402);
    private const uint SMTO_ABORTIFHUNG = 0x0002;
    private const uint SendTimeoutMs = 1500;

    private const string AdvancedKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
    private const string HideIconsValueName = "HideIcons";

    public enum HideResult
    {
        ShellNotReady,
        Hidden,
        AlreadyHidden,
        Failed
    }

    /// <summary>
    /// 启动时确保桌面图标是隐藏状态。ShellNotReady / Failed 时调用方稍后重试。
    /// attempt 用来区分「explorer 刚登录还没把图标显示出来」和「用户本来就关了桌面图标」。
    /// </summary>
    public static HideResult HideForStartup(int attempt)
    {
        if (!TryFindViews(out var defView, out var listView)) return HideResult.ShellNotReady;

        if (!Win32.IsWindowVisible(listView))
        {
            // 已经看不到图标：HideIcons=1 是用户本来就关了；否则可能 explorer 仍在初始化，
            // 多等几轮再看，避免把「还没画出来」误判成已隐藏、随后图标又冒出来。
            if (ReadHideIcons() == 1 || attempt >= 20)
            {
                DesktopIcons.OnVisibilityChanged(hidden: true);
                return HideResult.AlreadyHidden;
            }
            return HideResult.ShellNotReady;
        }

        SendShowDesktopIconsCommand(defView);
        if (Win32.IsWindowVisible(listView)) return HideResult.Failed;

        DesktopIcons.OnVisibilityChanged(hidden: true);
        return HideResult.Hidden;
    }

    /// <summary>托盘菜单切换桌面图标显示状态。返回 null 表示桌面图标列表不可用或切换未生效。</summary>
    public static bool? Toggle()
    {
        if (!TryFindViews(out var defView, out var listView)) return null;

        var wasHidden = !Win32.IsWindowVisible(listView);
        SendShowDesktopIconsCommand(defView);
        var nowHidden = !Win32.IsWindowVisible(listView);
        if (nowHidden == wasHidden) return null;

        DesktopIcons.OnVisibilityChanged(nowHidden);
        return nowHidden;
    }

    public static bool TryGetHidden(out bool hidden)
    {
        hidden = false;
        var listView = DesktopHost.FindDesktopListView();
        if (listView == IntPtr.Zero) return false;
        hidden = !Win32.IsWindowVisible(listView);
        return true;
    }

    private static bool TryFindViews(out IntPtr defView, out IntPtr listView)
    {
        defView = DesktopHost.FindDefView();
        listView = DesktopHost.FindDesktopListView();
        return defView != IntPtr.Zero && listView != IntPtr.Zero;
    }

    private static void SendShowDesktopIconsCommand(IntPtr defView)
    {
        Win32.SendMessageTimeoutW(defView, WM_COMMAND, ShowDesktopIconsCommand, IntPtr.Zero,
            SMTO_ABORTIFHUNG, SendTimeoutMs, out _);
    }

    private static int ReadHideIcons()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(AdvancedKeyPath);
            return key?.GetValue(HideIconsValueName) is int value ? value : -1;
        }
        catch
        {
            return -1;
        }
    }
}
