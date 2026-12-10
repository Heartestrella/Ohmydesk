using System.Diagnostics;
using System.IO;

namespace Mypage.Desktop.Views;

/// <summary>
/// 新设置前端是独立的 WinUI 3 程序。找不到时回退到旧的 WPF 控制台，
/// 这样开发环境和旧安装都不会因为缺少第二个 exe 而打不开设置。
/// </summary>
internal static class SettingsLauncher
{
    public static bool TryOpen()
    {
        var root = AppContext.BaseDirectory;
        var exe = Path.Combine(root, "settings", "Ohmydesk.Settings.exe");
        if (!File.Exists(exe)) exe = Path.Combine(root, "Ohmydesk.Settings.exe");
        if (!File.Exists(exe)) return false;

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = exe,
                WorkingDirectory = Path.GetDirectoryName(exe) ?? root,
                UseShellExecute = true
            });
            return true;
        }
        catch
        {
            return false;
        }
    }
}
