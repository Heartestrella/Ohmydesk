using System.IO;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 桌面注入的调试日志：注入失败大多是环境问题（explorer 未起、权限、多桌面），
/// 光弹窗说不清，统一记到 %LOCALAPPDATA%\OhmydeskDesktop\desktop-host.log。
/// </summary>
internal static class DesktopLog
{
    private static readonly object Gate = new();
    private static string? _file;

    private static string FilePath
    {
        get
        {
            if (_file is not null) return _file;
            var dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OhmydeskDesktop");
            Directory.CreateDirectory(dir);
            _file = Path.Combine(dir, "desktop-host.log");
            return _file;
        }
    }

    public static void Write(string message)
    {
        try
        {
            lock (Gate)
            {
                File.AppendAllText(FilePath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} {message}{Environment.NewLine}");
            }
        }
        catch
        {
            // 日志失败不能影响主流程。
        }
    }
}
