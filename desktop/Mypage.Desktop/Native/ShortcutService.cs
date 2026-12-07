using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Mypage.Desktop.Native;

/// <summary>
/// 用 IShellLink/IPersistFile 读桌面和开始菜单快捷方式，替代原 companion 的 PowerShell 扫描。
/// 图标用 SHGetFileInfo 取大图标再转成 data:image/png;base64（和 companion 输出一致）。
/// </summary>
public sealed class ShortcutService
{
    private readonly object _lock = new();
    private static readonly Dictionary<string, (DateTime Stamp, string Icon)> IconCache = new(StringComparer.OrdinalIgnoreCase);
    private List<ShortcutItem> _items = new();
    private DateTime _lastScan = DateTime.MinValue;
    private string _lastError = "";

    public int Count
    {
        get { lock (_lock) return _items.Count; }
    }

    public ShortcutSnapshot GetSnapshot(bool refresh)
    {
        lock (_lock)
        {
            if (refresh || _lastScan == DateTime.MinValue ||
                DateTime.UtcNow - _lastScan > TimeSpan.FromSeconds(5))
            {
                ScanLocked();
            }

            return new ShortcutSnapshot
            {
                UpdatedAt = _lastScan.ToString("O"),
                Items = _items.Select(ClonePublic).ToList(),
                Error = _lastError,
                Refreshing = false
            };
        }
    }

    public ShortcutItem? Find(string id)
    {
        lock (_lock)
        {
            var hit = _items.FirstOrDefault(x => x.Id == id);
            if (hit is not null) return CloneServer(hit);
            ScanLocked();
            hit = _items.FirstOrDefault(x => x.Id == id);
            return hit is null ? null : CloneServer(hit);
        }
    }

    private static ShortcutItem ClonePublic(ShortcutItem item) => new()
    {
        Id = item.Id,
        Name = item.Name,
        Target = item.Target,
        Args = item.Args,
        WorkingDir = item.WorkingDir,
        Url = item.Url,
        Source = item.Source,
        Kind = item.Kind,
        Icon = item.Icon
    };

    private static ShortcutItem CloneServer(ShortcutItem item)
    {
        var clone = ClonePublic(item);
        clone.Path = item.Path;
        return clone;
    }

    private void ScanLocked()
    {
        var items = new List<ShortcutItem>();
        var errors = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var roots = new (string Path, string Source)[]
        {
            (Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "desktop"),
            (Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), "desktop"),
            (Environment.GetFolderPath(Environment.SpecialFolder.StartMenu), "startmenu"),
            (Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu), "startmenu")
        };

        foreach (var (root, source) in roots)
        {
            if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root)) continue;

            IEnumerable<string> files;
            try
            {
                files = Directory.EnumerateFiles(root, "*.*", new EnumerationOptions
                    {
                        RecurseSubdirectories = true,
                        IgnoreInaccessible = true,
                        AttributesToSkip = FileAttributes.System
                    })
                    .Where(x => x.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) ||
                                x.EndsWith(".url", StringComparison.OrdinalIgnoreCase))
                    // 枚举是惰性的，必须在这里落成列表：否则权限异常会在下面的 foreach 里抛。
                    .ToList();
            }
            catch (Exception ex)
            {
                errors.Add($"{root}: {ex.Message}");
                continue;
            }

            foreach (var file in files)
            {
                if (!seen.Add(file)) continue;
                try
                {
                    var item = file.EndsWith(".url", StringComparison.OrdinalIgnoreCase)
                        ? ReadInternetShortcut(file, source)
                        : ReadShellLink(file, source);
                    if (item is not null && !string.IsNullOrWhiteSpace(item.Name))
                        items.Add(item);
                }
                catch (Exception ex)
                {
                    errors.Add($"{Path.GetFileName(file)}: {ex.Message}");
                }
            }
        }

        _items = items
            .OrderBy(x => x.Source == "desktop" ? 0 : 1)
            .ThenBy(x => x.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
        _lastScan = DateTime.UtcNow;
        _lastError = string.Join("; ", errors.Take(6));
    }

    private static ShortcutItem? ReadShellLink(string path, string source)
    {
        var link = (IShellLinkW)new ShellLink();
        ((IPersistFile)link).Load(path, 0);

        var target = new StringBuilder(1024);
        var args = new StringBuilder(1024);
        var workingDir = new StringBuilder(1024);
        var iconPath = new StringBuilder(1024);

        link.GetPath(target, target.Capacity, IntPtr.Zero, 0);
        link.GetArguments(args, args.Capacity);
        link.GetWorkingDirectory(workingDir, workingDir.Capacity);
        link.GetIconLocation(iconPath, iconPath.Capacity, out _);

        return new ShortcutItem
        {
            Id = IdFor(path),
            Name = Path.GetFileNameWithoutExtension(path),
            Target = target.ToString(),
            Args = args.ToString(),
            WorkingDir = workingDir.ToString(),
            Source = source,
            Kind = "lnk",
            Icon = IconDataUrl(path),
            Path = path
        };
    }

    private static ShortcutItem? ReadInternetShortcut(string path, string source)
    {
        string? url = null;
        foreach (var line in File.ReadLines(path))
        {
            var trimmed = line.Trim();
            if (trimmed.StartsWith("URL=", StringComparison.OrdinalIgnoreCase))
            {
                url = trimmed[4..].Trim();
                break;
            }
        }

        if (string.IsNullOrWhiteSpace(url)) return null;

        return new ShortcutItem
        {
            Id = IdFor(path),
            Name = Path.GetFileNameWithoutExtension(path),
            Target = url,
            Url = url,
            Source = source,
            Kind = "url",
            Icon = IconDataUrl(path),
            Path = path
        };
    }

    private static string IconDataUrl(string path)
    {
        DateTime stamp;
        try
        {
            stamp = File.GetLastWriteTimeUtc(path);
        }
        catch
        {
            stamp = DateTime.MinValue;
        }

        lock (IconCache)
        {
            if (IconCache.TryGetValue(path, out var cached) && cached.Stamp == stamp)
                return cached.Icon;

            // WPF 的位图对象要在 STA 线程建，这里同步回 UI 线程取图标。
            var app = System.Windows.Application.Current;
            string icon;
            if (app is not null && !app.Dispatcher.CheckAccess())
                icon = app.Dispatcher.Invoke(() => ExtractIcon(path));
            else
                icon = ExtractIcon(path);

            IconCache[path] = (stamp, icon);
            return icon;
        }
    }

    private static string ExtractIcon(string path)
    {
        var info = new SHFILEINFO();
        var result = SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf<SHFILEINFO>(),
            SHGFI_ICON | SHGFI_LARGEICON);

        if (result == IntPtr.Zero || info.hIcon == IntPtr.Zero) return "";

        try
        {
            var source = System.Windows.Interop.Imaging.CreateBitmapSourceFromHIcon(
                info.hIcon,
                System.Windows.Int32Rect.Empty,
                System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions());

            var encoder = new System.Windows.Media.Imaging.PngBitmapEncoder();
            encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(source));

            using var stream = new MemoryStream();
            encoder.Save(stream);
            if (stream.Length is 0 or > 262144) return "";
            return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
        catch
        {
            return "";
        }
        finally
        {
            DestroyIcon(info.hIcon);
        }
    }

    private const uint SHGFI_ICON = 0x000000100;
    private const uint SHGFI_LARGEICON = 0x000000000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct SHFILEINFO
    {
        public IntPtr hIcon;
        public int iIcon;
        public uint dwAttributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SHGetFileInfo(string pszPath, uint dwFileAttributes,
        ref SHFILEINFO psfi, uint cbFileInfo, uint uFlags);

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    private static string IdFor(string path)
    {
        var hash = SHA1.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant()));
        return Convert.ToHexString(hash)[..16].ToLowerInvariant();
    }

    [ComImport]
    [Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink
    {
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW
    {
        // 方法顺序必须严格等于 IShellLinkW 的 vtable 顺序，否则取出来的是隔壁字段的垃圾。
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    [Guid("0000010b-0000-0000-C000-000000000046")]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string? pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }
}
