using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Native;

public sealed class ShortcutItem
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Target { get; set; } = "";
    public string Args { get; set; } = "";
    public string WorkingDir { get; set; } = "";
    public string Url { get; set; } = "";
    public string Source { get; set; } = "";
    public string Kind { get; set; } = "";
    public string Icon { get; set; } = "";

    // 只给 /launch 用，序列化时忽略，避免把本机路径发给页面。
    [System.Text.Json.Serialization.JsonIgnore]
    public string Path { get; set; } = "";
}

public sealed class ShortcutSnapshot
{
    public string UpdatedAt { get; set; } = "";
    public List<ShortcutItem> Items { get; set; } = new();
    public string Error { get; set; } = "";
    public bool Refreshing { get; set; }
}

public static class ShellLauncher
{
    private const int SW_SHOWNORMAL = 1;

    public static bool IsHttpUrl(string? value)
    {
        return Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
               (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps) &&
               !string.IsNullOrEmpty(uri.Host);
    }

    public static void OpenUrl(string url)
    {
        if (!IsHttpUrl(url)) throw new ArgumentException("只允许 http(s) 链接", nameof(url));
        Execute("open", url, null, null);
    }

    public static void Launch(ShortcutItem item)
    {
        if (!string.IsNullOrWhiteSpace(item.Url) && IsHttpUrl(item.Url))
        {
            OpenUrl(item.Url);
            return;
        }

        var file = !string.IsNullOrWhiteSpace(item.Path) ? item.Path : item.Target;
        if (string.IsNullOrWhiteSpace(file))
            throw new InvalidOperationException("快捷方式没有可启动的目标。");

        Execute("open", file, string.IsNullOrWhiteSpace(item.Args) ? null : item.Args,
            string.IsNullOrWhiteSpace(item.WorkingDir) ? null : item.WorkingDir);
    }

    private static void Execute(string operation, string file, string? parameters, string? directory)
    {
        var result = Win32.ShellExecuteW(IntPtr.Zero, operation, file, parameters, directory, SW_SHOWNORMAL);
        if (result.ToInt64() <= 32)
            throw new Win32Exception(Marshal.GetLastWin32Error(), $"ShellExecute 失败：{file}");
    }
}
