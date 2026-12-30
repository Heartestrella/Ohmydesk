using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 对齐 nativeHost 的 list-shortcuts.ps1：扫桌面目录第一层（用户/公共/OneDrive），
/// .lnk/.url 用 IShellLink/IPersistFile 解析，文件夹与普通文件也作为条目。
/// 图标用 SHGetFileInfo 取大图标再转成 data:image/png;base64（和 nativeHost 输出一致）。
/// </summary>
public sealed class ShortcutService
{
    private sealed class CacheItem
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
        public long IconStampTicks { get; set; }
        public string Path { get; set; } = "";
    }

    private sealed class CacheFile
    {
        public DateTime Stamp { get; set; }
        public List<CacheItem> Items { get; set; } = new();
    }

    private readonly object _lock = new();
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime Stamp, string Icon)> IconCache = new(StringComparer.OrdinalIgnoreCase);
    private List<ShortcutItem> _items = new();
    private List<string> _extraPaths = new();
    private DateTime _lastScan = DateTime.MinValue;
    private string _lastError = "";
    private bool _cacheLoaded;
    private bool _extraLoaded;
    private bool _scanning;

    private static string CachePath => System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "OhmydeskDesktop", "shortcuts-cache.json");

    private static string ExtraPathsPath => System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "OhmydeskDesktop", "shortcuts-extra.json");

    public int Count
    {
        get { lock (_lock) return _items.Count; }
    }

    public ShortcutService()
    {
        // 冷启动预热：WebView2 初始化 + 页面脚本加载要好几秒，让扫描和它并行跑，
        // 等页面第一次请求 /shortcuts 时缓存基本已经落盘，避 5s 超时。
        _ = Task.Run(() =>
        {
            try
            {
                GetSnapshot(false);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"shortcuts warmup failed: {ex.GetType().Name} {ex.Message}");
            }
        });
    }

    /// <summary>
    /// 和 nativeHost 一样先给磁盘缓存，再后台刷新：
    /// 首屏请求永远不会等整轮图标扫描，否则页面 2.5s 后会重跑插件、
    /// AbortController 把还在飞的请求打断，卡片上就永久留着
    /// “nativeHost 未连接：signal is aborted without reason”。
    /// </summary>
    public ShortcutSnapshot GetSnapshot(bool refresh)
    {
        lock (_lock)
        {
            if (!_cacheLoaded)
            {
                _cacheLoaded = true;
                if (TryLoadCacheLocked())
                {
                    MergeExtraItemsLocked(computeIcons: true);
                }
                else
                {
                    // 第一次装：没有缓存只能同步扫一轮，之后都走缓存。
                    ScanLocked();
                    SaveCacheLocked();
                }
            }

            if (refresh)
            {
                ScanLocked();
                SaveCacheLocked();
            }
            else if (DateTime.UtcNow - _lastScan > TimeSpan.FromSeconds(5) && !_scanning)
            {
                _scanning = true;
                _ = Task.Run(() =>
                {
                    try
                    {
                        lock (_lock)
                        {
                            ScanLocked();
                            SaveCacheLocked();
                        }
                    }
                    catch (Exception ex)
                    {
                        DesktopLog.Write($"shortcuts background scan failed: {ex.GetType().Name} {ex.Message}");
                    }
                    finally
                    {
                        Volatile.Write(ref _scanning, false);
                    }
                });
            }

            return new ShortcutSnapshot
            {
                UpdatedAt = _lastScan.ToString("O"),
                Items = _items.Select(ClonePublic).ToList(),
                Error = "",
                Refreshing = refresh || _scanning
            };
        }
    }

    private bool TryLoadCacheLocked()
    {
        try
        {
            if (!File.Exists(CachePath)) return false;
            var cache = System.Text.Json.JsonSerializer.Deserialize<CacheFile>(File.ReadAllText(CachePath));
            if (cache?.Items is null || cache.Items.Count == 0) return false;

            _items = new List<ShortcutItem>();
            foreach (var x in cache.Items)
            {
                _items.Add(new ShortcutItem
                {
                    Id = x.Id,
                    Name = x.Name,
                    Target = x.Target,
                    Args = x.Args,
                    WorkingDir = x.WorkingDir,
                    Url = x.Url,
                    Source = x.Source,
                    Kind = x.Kind,
                    Icon = x.Icon,
                    Path = x.Path
                });

                // 把上一轮落盘的图标重新灌进进程内 IconCache（按文件时间戳校验），
                // 这样重启后的首轮扫描不会为 250 个未变化的桌面项重新 SHGetFileInfo + PNG 编码。
                if (!string.IsNullOrEmpty(x.Icon) && !string.IsNullOrEmpty(x.Path) && x.IconStampTicks != 0)
                {
                    var stamp = FileStampTicks(x.Path);
                    if (stamp == x.IconStampTicks)
                        IconCache[x.Path] = (new DateTime(stamp, DateTimeKind.Utc), x.Icon);
                }
            }
            _lastScan = cache.Stamp == default ? DateTime.UtcNow : cache.Stamp;
            _lastError = "";
            return true;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"shortcuts cache load failed: {ex.GetType().Name} {ex.Message}");
            return false;
        }
    }

    private void SaveCacheLocked()
    {
        try
        {
            var cache = new CacheFile
            {
                Stamp = _lastScan,
                Items = _items.Select(x => new CacheItem
                {
                    Id = x.Id,
                    Name = x.Name,
                    Target = x.Target,
                    Args = x.Args,
                    WorkingDir = x.WorkingDir,
                    Url = x.Url,
                    Source = x.Source,
                    Kind = x.Kind,
                    Icon = x.Icon,
                    IconStampTicks = string.IsNullOrEmpty(x.Icon) ? 0 : FileStampTicks(x.Path),
                    Path = x.Path
                }).ToList()
            };

            var dir = System.IO.Path.GetDirectoryName(CachePath)!;
            Directory.CreateDirectory(dir);
            var tmp = CachePath + ".tmp";
            File.WriteAllText(tmp, System.Text.Json.JsonSerializer.Serialize(cache));
            File.Copy(tmp, CachePath, true);
            File.Delete(tmp);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"shortcuts cache save failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    public ShortcutItem? Find(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        // 图标/启动请求可能早于页面第一次 /shortcuts；先把缓存加载或扫一轮。
        if (!_cacheLoaded) GetSnapshot(false);
        lock (_lock)
        {
            var hit = _items.FirstOrDefault(x => x.Id == id);
            if (hit is not null) return CloneServer(hit);
            ScanLocked();
            hit = _items.FirstOrDefault(x => x.Id == id);
            return hit is null ? null : CloneServer(hit);
        }
    }

    /// <summary>
    /// 接收从资源管理器拖入的文件/文件夹，持久化到单独的快捷项列表并并入 /shortcuts。
    /// 只由原生热区的 WM_DROPFILES 调用，不接受页面直接传任意路径。
    /// </summary>
    public List<ShortcutItem> AddDroppedPaths(IEnumerable<string> rawPaths)
    {
        var added = new List<ShortcutItem>();
        lock (_lock)
        {
            if (!_cacheLoaded)
            {
                _cacheLoaded = true;
                if (!TryLoadCacheLocked())
                {
                    ScanLocked();
                    SaveCacheLocked();
                }
            }
            EnsureExtraLoadedLocked();

            var changedItems = false;
            var changedExtra = false;
            var seenAdded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var raw in rawPaths)
            {
                var path = NormalizePath(raw);
                if (path.Length == 0) continue;
                if (!Directory.Exists(path) && !File.Exists(path)) continue;

                var item = BuildPathItem(path, "拖入");
                if (item is null || string.IsNullOrWhiteSpace(item.Name)) continue;

                var existing = _items.FirstOrDefault(x =>
                    string.Equals(x.Id, item.Id, StringComparison.OrdinalIgnoreCase));
                if (existing is null)
                {
                    item.Icon = IconDataUrl(path);
                    _items.Add(item);
                    existing = item;
                    changedItems = true;
                }

                var alreadyExtra = _extraPaths.Any(p =>
                    string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
                if (!alreadyExtra && existing == item)
                {
                    // 新拖入的路径才写入持久化列表；如果它本来就是桌面扫描项，
                    // 只在当前 selection 里引用即可，避免以后删掉桌面文件又被“复活”。
                    _extraPaths.Add(path);
                    changedExtra = true;
                }

                if (seenAdded.Add(existing.Id))
                    added.Add(ClonePublic(existing));
            }

            if (changedExtra) SaveExtraLocked();
            if (changedItems || changedExtra) SaveCacheLocked();
        }
        return added;
    }

    private void EnsureExtraLoadedLocked()
    {
        if (_extraLoaded) return;
        _extraLoaded = true;
        try
        {
            if (!File.Exists(ExtraPathsPath)) return;
            var list = System.Text.Json.JsonSerializer.Deserialize<List<string>>(
                File.ReadAllText(ExtraPathsPath));
            if (list is null) return;
            _extraPaths = list
                .Select(NormalizePath)
                .Where(p => p.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"shortcuts extra load failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void SaveExtraLocked()
    {
        try
        {
            var dir = System.IO.Path.GetDirectoryName(ExtraPathsPath)!;
            Directory.CreateDirectory(dir);
            var tmp = ExtraPathsPath + ".tmp";
            File.WriteAllText(tmp, System.Text.Json.JsonSerializer.Serialize(_extraPaths));
            File.Copy(tmp, ExtraPathsPath, true);
            File.Delete(tmp);
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"shortcuts extra save failed: {ex.GetType().Name} {ex.Message}");
        }
    }

    private void MergeExtraItemsLocked(bool computeIcons)
    {
        EnsureExtraLoadedLocked();
        if (_extraPaths.Count == 0) return;
        var seenIds = new HashSet<string>(_items.Select(x => x.Id), StringComparer.OrdinalIgnoreCase);
        foreach (var path in _extraPaths)
        {
            if (!Directory.Exists(path) && !File.Exists(path)) continue;
            try
            {
                var item = BuildPathItem(path, "拖入");
                if (item is null || !seenIds.Add(item.Id)) continue;
                if (computeIcons) item.Icon = IconDataUrl(path);
                _items.Add(item);
            }
            catch (Exception ex)
            {
                DesktopLog.Write($"shortcuts extra item failed [{path}]: {ex.GetType().Name} {ex.Message}");
            }
        }
    }

    private static string NormalizePath(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        try
        {
            var value = raw.Trim().Trim('"');
            if (value.Length == 0) return "";
            return System.IO.Path.TrimEndingDirectorySeparator(System.IO.Path.GetFullPath(value));
        }
        catch
        {
            return "";
        }
    }

    private static ShortcutItem? BuildPathItem(string entry, string source)
    {
        if (Directory.Exists(entry))
        {
            var folderName = System.IO.Path.GetFileName(System.IO.Path.TrimEndingDirectorySeparator(entry));
            return new ShortcutItem
            {
                Id = IdFor(entry),
                Name = string.IsNullOrEmpty(folderName) ? entry : folderName,
                Target = entry,
                Source = source,
                Kind = "folder",
                Icon = "",
                Path = entry
            };
        }

        if (!File.Exists(entry)) return null;
        if (entry.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))
            return ReadShellLink(entry, source);
        if (entry.EndsWith(".url", StringComparison.OrdinalIgnoreCase))
            return ReadInternetShortcut(entry, source);

        var extension = System.IO.Path.GetExtension(entry);
        var name = System.IO.Path.GetFileNameWithoutExtension(entry);
        return new ShortcutItem
        {
            Id = IdFor(entry),
            Name = string.IsNullOrEmpty(name) ? System.IO.Path.GetFileName(entry) : name,
            Target = entry,
            Source = source,
            Kind = string.IsNullOrEmpty(extension) ? "file" : extension.TrimStart('.').ToLowerInvariant(),
            Icon = "",
            Path = entry
        };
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
        var startedAt = Environment.TickCount64;
        var items = new List<ShortcutItem>();
        var errors = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var seenDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // 和 nativeHost/list-shortcuts.ps1 完全对齐：只扫桌面目录的“第一层”，
        // 既包含 .lnk/.url，也包含文件夹和普通文件；不递归（用户桌面可能有十几万文件的工程目录），
        // 也不扫开始菜单（旧版 nativeHost 本来就不含开始菜单，之前多出来的 74 项是两边不一致的根源）。
        var candidates = new List<(string Path, string Source)>
        {
            (Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "用户桌面"),
            (Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), "公共桌面")
        };

        var publicDir = Environment.GetEnvironmentVariable("PUBLIC");
        if (!string.IsNullOrWhiteSpace(publicDir))
            candidates.Add((Path.Combine(publicDir, "Desktop"), "公共桌面"));

        var oneDrive = Environment.GetEnvironmentVariable("OneDrive");
        if (!string.IsNullOrWhiteSpace(oneDrive))
            candidates.Add((Path.Combine(oneDrive, "Desktop"), "OneDrive"));

        var oneDriveWork = Environment.GetEnvironmentVariable("OneDriveCommercial");
        if (!string.IsNullOrWhiteSpace(oneDriveWork))
            candidates.Add((Path.Combine(oneDriveWork, "Desktop"), "OneDrive 工作"));

        foreach (var (root, source) in candidates)
        {
            if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root)) continue;
            if (!seenDirs.Add(root.TrimEnd('\\'))) continue;

            IEnumerable<string> entries;
            try
            {
                entries = Directory.EnumerateFileSystemEntries(root)
                    .Where(x => !string.Equals(Path.GetFileName(x), "desktop.ini", StringComparison.OrdinalIgnoreCase))
                    // 枚举是惰性的，先落成列表，权限异常在下面统一接住。
                    .ToList();
            }
            catch (Exception ex)
            {
                errors.Add($"{root}: {ex.Message}");
                continue;
            }

            foreach (var entry in entries)
            {
                if (!seen.Add(entry)) continue;

                try
                {
                    FileAttributes attributes;
                    try
                    {
                        attributes = File.GetAttributes(entry);
                    }
                    catch
                    {
                        continue;
                    }

                    if ((attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0) continue;

                    var isDir = (attributes & FileAttributes.Directory) != 0;
                    ShortcutItem? item;

                    if (isDir)
                    {
                        item = new ShortcutItem
                        {
                            Id = IdFor(entry),
                            Name = Path.GetFileName(entry.TrimEnd('\\')),
                            Target = entry,
                            Source = source,
                            Kind = "folder",
                            Icon = "",
                            Path = entry
                        };
                    }
                    else if (entry.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))
                    {
                        item = ReadShellLink(entry, source);
                    }
                    else if (entry.EndsWith(".url", StringComparison.OrdinalIgnoreCase))
                    {
                        item = ReadInternetShortcut(entry, source);
                    }
                    else
                    {
                        var extension = Path.GetExtension(entry);
                        var name = Path.GetFileNameWithoutExtension(entry);
                        item = new ShortcutItem
                        {
                            Id = IdFor(entry),
                            Name = string.IsNullOrEmpty(name) ? Path.GetFileName(entry) : name,
                            Target = entry,
                            Source = source,
                            Kind = string.IsNullOrEmpty(extension) ? "file" : extension.TrimStart('.').ToLowerInvariant(),
                            Icon = "",
                            Path = entry
                        };
                    }

                    if (item is not null && !string.IsNullOrWhiteSpace(item.Name))
                    {
                        items.Add(item);
                    }
                }
                catch (Exception ex)
                {
                    errors.Add($"{Path.GetFileName(entry)}: {ex.Message}");
                }
            }
        }

        var metaMs = Environment.TickCount64 - startedAt;

        // nativeHost 的顺序：文件夹优先，其余按名称（小写）排。
        _items = items
            .OrderBy(x => x.Kind == "folder" ? 0 : 1)
            .ThenBy(x => x.Name.ToLowerInvariant(), StringComparer.Ordinal)
            .ToList();

        var seenIds = new HashSet<string>(_items.Select(x => x.Id), StringComparer.OrdinalIgnoreCase);
        EnsureExtraLoadedLocked();
        foreach (var path in _extraPaths)
        {
            if (!Directory.Exists(path) && !File.Exists(path)) continue;
            try
            {
                var item = BuildPathItem(path, "拖入");
                if (item is null || !seenIds.Add(item.Id)) continue;
                _items.Add(item);
            }
            catch (Exception ex)
            {
                errors.Add($"{System.IO.Path.GetFileName(path)}: {ex.Message}");
            }
        }

        // 图标是整轮扫描里最贵的部分（逐个 SHGetFileInfo + PNG 编码）。
        // 串行 + 每个都切回 WPF UI 线程要 9s，首屏请求 5s 就超时；这里改用 GDI+ 在本线程取，
        // 单轮 ~1s，且不再依赖 Dispatcher。注意不能并行：SHGetFileInfo 并发取文件夹图标
        // 会随机失败（实测桌面文件夹 50/64 拿不到图标），串行后稳定。
        foreach (var item in _items)
        {
            if (item.Path.Length > 0)
            {
                item.Icon = IconDataUrl(item.Path);
            }
        }

        var iconMs = Environment.TickCount64 - startedAt - metaMs;
        _lastScan = DateTime.UtcNow;
        _lastError = string.Join("; ", errors.Take(6));
        DesktopLog.Write($"shortcuts scan {Environment.TickCount64 - startedAt}ms (meta={metaMs}ms icons={iconMs}ms) items={_items.Count} errors={errors.Count}");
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
            Icon = "",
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
            Icon = "",
            Path = path
        };
    }

    private static long FileStampTicks(string path)
    {
        if (string.IsNullOrWhiteSpace(path)) return 0;
        try { return File.GetLastWriteTimeUtc(path).Ticks; }
        catch { return 0; }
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

        if (IconCache.TryGetValue(path, out var cached) && cached.Stamp == stamp)
            return cached.Icon;

        var icon = ExtractIcon(path);
        // 只缓存成功结果：失败（比如 OneDrive 占位文件）下次刷新还有机会补上。
        if (icon.Length > 0) IconCache[path] = (stamp, icon);
        return icon;
    }

    private static string ExtractIcon(string path)
    {
        var info = new SHFILEINFO();
        var result = SHGetFileInfo(path, 0, ref info, (uint)Marshal.SizeOf<SHFILEINFO>(),
            SHGFI_ICON | SHGFI_LARGEICON);

        if (result == IntPtr.Zero || info.hIcon == IntPtr.Zero) return "";

        try
        {
            // 走 GDI+ 而不是 WPF Imaging：任意线程都能调用，不用 Dispatcher 往返。
            using var icon = System.Drawing.Icon.FromHandle(info.hIcon);
            using var bitmap = icon.ToBitmap();
            using var stream = new MemoryStream();
            bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
            if (stream.Length is 0 or > 262144) return "";
            return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"icon fail [{path}]: {ex.GetType().Name} {ex.Message}");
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
        // 必须和 nativeHost 的 stableID 完全一致：sha1(小写路径) 前 12 位十六进制。
        // 位数不同的话，旧版保存的“显示与排序”勾选在原生宿主里全部对不上。
        var hash = SHA1.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant()));
        return Convert.ToHexString(hash)[..12].ToLowerInvariant();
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
