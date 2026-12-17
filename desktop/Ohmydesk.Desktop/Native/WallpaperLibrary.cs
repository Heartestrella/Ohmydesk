using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace Ohmydesk.Desktop.Native;

public sealed class WallpaperItem
{
    public string Id { get; set; } = "";
    public string Title { get; set; } = "";
    public string Type { get; set; } = "";
    public string Source { get; set; } = "";
    public string Kind { get; set; } = "";
    public string? CoverUrl { get; set; }
    public string? MediaUrl { get; set; }
    public string? SourceName { get; set; }
    public bool NeedsConvert { get; set; }
    public bool Converted { get; set; }
    public string? Note { get; set; }

    [System.Text.Json.Serialization.JsonIgnore] public string PreviewPath { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public string MediaPath { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public string SourcePath { get; set; } = "";
    [System.Text.Json.Serialization.JsonIgnore] public string ProjectDir { get; set; } = "";
}

public sealed class WallpaperSnapshot
{
    public string UpdatedAt { get; set; } = "";
    public List<WallpaperItem> Items { get; set; } = new();
    public string? Error { get; set; }
}

/// <summary>
/// 壁纸库：只读 Wallpaper Engine 的 project.json，给页面提供“换一张背景”。
/// 不调用 WE 私有 API，也不改用户工程文件（和 Go companion 的只读策略一致）。
/// </summary>
public sealed class WallpaperLibrary
{
    private static readonly HashSet<string> VideoExts = new(StringComparer.OrdinalIgnoreCase)
    {
        ".webm", ".ogv", ".ogg", ".mp4", ".m4v", ".mkv", ".mov", ".avi", ".wmv", ".flv", ".ts", ".m2ts", ".mpg", ".mpeg"
    };

    private static readonly HashSet<string> ImageExts = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"
    };

    private readonly object _gate = new();
    private WallpaperSnapshot _snapshot = new();
    private DateTime _loaded;

    public WallpaperSnapshot Get(bool refresh)
    {
        lock (_gate)
        {
            if (refresh || _loaded == default || DateTime.UtcNow - _loaded > TimeSpan.FromSeconds(60))
            {
                var snapshot = new WallpaperSnapshot { UpdatedAt = DateTime.UtcNow.ToString("O") };
                try
                {
                    snapshot.Items = Scan();
                }
                catch (Exception ex)
                {
                    snapshot.Error = ex.Message;
                    snapshot.Items = new List<WallpaperItem>();
                }
                _snapshot = snapshot;
                _loaded = DateTime.UtcNow;
            }

            return new WallpaperSnapshot
            {
                UpdatedAt = _snapshot.UpdatedAt,
                Error = _snapshot.Error,
                Items = _snapshot.Items.Select(Clone).ToList()
            };
        }
    }

    public WallpaperItem? Find(string id)
    {
        // 页面恢复上次的“背景=视频”配置时，会在任何 /wallpapers 请求之前
        // 直接打 /wallpaper-media?id=…；此时快照还没建，Find 会误报 404，
        // WebView2 拿到 MEDIA_ELEMENT_ERROR: Format error。这里先保证扫过一轮。
        if (_snapshot.Items.Count == 0) Get(false);

        lock (_gate)
        {
            return _snapshot.Items.FirstOrDefault(i => i.Id == id) is { } item ? Clone(item) : null;
        }
    }

    private static WallpaperItem Clone(WallpaperItem item) => new()
    {
        Id = item.Id,
        Title = item.Title,
        Type = item.Type,
        Source = item.Source,
        Kind = item.Kind,
        CoverUrl = item.CoverUrl,
        MediaUrl = item.MediaUrl,
        SourceName = item.SourceName,
        NeedsConvert = item.NeedsConvert,
        Converted = item.Converted,
        Note = item.Note,
        PreviewPath = item.PreviewPath,
        MediaPath = item.MediaPath,
        SourcePath = item.SourcePath,
        ProjectDir = item.ProjectDir
    };

    private static List<WallpaperItem> Scan()
    {
        var roots = DiscoverRoots();
        if (roots.Count == 0) throw new InvalidOperationException("没有找到 Wallpaper Engine 壁纸目录");

        var items = new List<WallpaperItem>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var (root, source) in roots)
        {
            IEnumerable<string> dirs;
            try
            {
                dirs = Directory.EnumerateDirectories(root);
            }
            catch
            {
                continue;
            }

            foreach (var dir in dirs)
            {
                if (!seen.Add(dir)) continue;
                var item = ReadProject(dir, source);
                if (item is null) continue;

                items.Add(item);
                if (items.Count >= 2000) break;
            }
        }

        if (items.Count == 0) throw new InvalidOperationException("壁纸目录里没有可读取的 project.json");

        return items
            .OrderBy(i => i.Title, StringComparer.OrdinalIgnoreCase)
            .ThenBy(i => i.Id, StringComparer.Ordinal)
            .ToList();
    }

    private static WallpaperItem? ReadProject(string dir, string source)
    {
        var projectJson = Path.Combine(dir, "project.json");
        if (!File.Exists(projectJson)) return null;

        ProjectMeta? meta;
        try
        {
            var raw = File.ReadAllText(projectJson).TrimStart('\uFEFF');
            meta = JsonSerializer.Deserialize<ProjectMeta>(raw, Plugins.Json.Options);
        }
        catch
        {
            return null;
        }

        if (meta is null) return null;

        var title = (meta.Title ?? "").Trim();
        if (title.Length == 0) title = Path.GetFileName(dir);
        var projectType = (meta.Type ?? "").Trim().ToLowerInvariant();
        if (projectType.Length == 0) projectType = "unknown";

        var cover = ResolveAsset(dir, meta.Preview);
        if (cover.Length == 0 || !ImageExts.Contains(Path.GetExtension(cover)))
            cover = FindPreviewFallback(dir);

        var media = ResolveAsset(dir, meta.File);

        var item = new WallpaperItem
        {
            Id = StableId(projectJson),
            Title = title,
            Type = projectType,
            Source = source,
            ProjectDir = dir,
            PreviewPath = cover
        };

        var cached = FindGeneratedWallpaper(dir, projectType == "video");
        if (cached.Length > 0)
        {
            item.Kind = "video";
            item.MediaPath = cached;
            item.Converted = true;
            item.Note = "已转码：ohmydesk_output.webm";
            return item;
        }

        if (projectType == "video")
        {
            string sourcePath;
            if (IsAnyVideo(media) && !IsAuxiliaryVideo(media))
                sourcePath = media;
            else
                sourcePath = FindMostLikelyVideo(dir);

            if (sourcePath.Length > 0)
            {
                var output = Path.Combine(Path.GetDirectoryName(sourcePath)!, "ohmydesk_output.webm");
                if (File.Exists(output) && new FileInfo(output).Length > 0)
                {
                    item.Kind = "video";
                    item.MediaPath = output;
                    item.Converted = true;
                    item.Note = "已转码：ohmydesk_output.webm";
                    return item;
                }

                item.SourcePath = sourcePath;
                item.SourceName = Path.GetFileName(sourcePath);
                if (IsWebVideo(sourcePath))
                {
                    item.Kind = "video";
                    item.MediaPath = sourcePath;
                }
                else
                {
                    item.Kind = "image";
                    item.NeedsConvert = true;
                    item.Note = "检测到视频源，点击自动转码为 ohmydesk_output.webm";
                }
            }
        }

        if (item.Kind.Length == 0 && cover.Length > 0)
        {
            item.Kind = "image";
            if (projectType == "video" && item.SourcePath.Length == 0 && media.Length > 0)
                item.Note = "没有找到可用的视频源，使用封面图";
        }

        return item.Kind.Length == 0 ? null : item;
    }

    private static string ResolveAsset(string dir, string? rawValue)
    {
        var raw = (rawValue ?? "").Trim();
        if (raw.Length == 0) return "";

        raw = raw.Replace("file:///", "").Replace(@"\\", "/");
        var path = Path.IsPathFullyQualified(raw) ? raw : Path.Combine(dir, raw.Replace('/', Path.DirectorySeparatorChar));
        path = Path.GetFullPath(path);
        if (!Within(dir, path)) return "";

        return File.Exists(path) ? path : "";
    }

    private static string FindPreviewFallback(string dir)
    {
        foreach (var name in new[] { "preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "preview.gif" })
        {
            var path = Path.Combine(dir, name);
            if (File.Exists(path)) return path;
        }
        return "";
    }

    private static bool IsAnyVideo(string path) => path.Length > 0 && VideoExts.Contains(Path.GetExtension(path));

    private static bool IsWebVideo(string path)
    {
        var ext = Path.GetExtension(path).ToLowerInvariant();
        return ext is ".webm" or ".ogv" or ".ogg";
    }

    private static bool IsAuxiliaryVideo(string path)
    {
        if (path.Length == 0) return false;
        var name = Path.GetFileNameWithoutExtension(path).ToLowerInvariant();
        string[] prefixes = { "preview", "cover", "thumbnail", "thumb", "icon", "logo", "banner", "poster", "sample", "trailer" };
        return prefixes.Any(name.StartsWith);
    }

    private static string FindGeneratedWallpaper(string dir, bool scanNested)
    {
        var root = Path.Combine(dir, "ohmydesk_output.webm");
        if (File.Exists(root) && new FileInfo(root).Length > 0) return root;
        if (!scanNested) return "";

        try
        {
            foreach (var file in Directory.EnumerateFiles(dir, "ohmydesk_output.webm", SearchOption.AllDirectories))
            {
                if (new FileInfo(file).Length > 0) return file;
            }
        }
        catch
        {
            // 权限问题按找不到处理。
        }

        return "";
    }

    private static string FindMostLikelyVideo(string dir)
    {
        var candidates = new List<(string Path, long Score, long Size)>();
        try
        {
            foreach (var file in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
            {
                var info = new FileInfo(file);
                if (info.Length <= 0 || !IsAnyVideo(file) || IsAuxiliaryVideo(file)) continue;
                if (string.Equals(info.Name, "ohmydesk_output.webm", StringComparison.OrdinalIgnoreCase)) continue;
                if (info.Name.StartsWith("ohmydesk_output.", StringComparison.OrdinalIgnoreCase)) continue;

                var baseName = info.Name.ToLowerInvariant();
                long score = 0;
                foreach (var token in new[] { "wallpaper", "video", "loop", "main", "background" })
                    if (baseName.Contains(token)) score += 100;

                score += Path.GetExtension(file).ToLowerInvariant() switch
                {
                    ".mp4" or ".m4v" => 30,
                    ".webm" or ".ogv" or ".ogg" => 25,
                    ".mkv" or ".mov" => 15,
                    _ => 0
                };

                score += Math.Min(info.Length / (1024 * 1024), 300);
                candidates.Add((file, score, info.Length));
            }
        }
        catch
        {
            // 同上。
        }

        return candidates
            .OrderByDescending(c => c.Score)
            .ThenByDescending(c => c.Size)
            .ThenBy(c => c.Path, StringComparer.OrdinalIgnoreCase)
            .Select(c => c.Path)
            .FirstOrDefault() ?? "";
    }

    private static bool Within(string baseDir, string target)
    {
        var rel = Path.GetRelativePath(baseDir, target);
        return rel != ".." && !rel.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    private static string StableId(string path)
    {
        var hash = SHA1.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant()));
        return Convert.ToHexString(hash)[..16].ToLowerInvariant();
    }

    private static List<(string Path, string Source)> DiscoverRoots()
    {
        var roots = new List<(string Path, string Source)>();

        // 和 Go 版一致：允许用环境变量指定自己的壁纸目录（测试/非 Steam 部署）。
        var custom = Environment.GetEnvironmentVariable("GO_HOMEPAGE_WALLPAPER_ROOTS");
        if (!string.IsNullOrWhiteSpace(custom))
        {
            foreach (var part in custom.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                var trimmed = part.Trim();
                if (trimmed.Length > 0 && Directory.Exists(trimmed)) roots.Add((trimmed, "custom"));
            }
            return roots;
        }

        void Add(string path, string source)
        {
            if (string.IsNullOrWhiteSpace(path) || !Directory.Exists(path)) return;
            var clean = Path.GetFullPath(path);
            if (roots.Any(r => string.Equals(r.Path, clean, StringComparison.OrdinalIgnoreCase))) return;
            roots.Add((clean, source));
        }

        foreach (var steam in DiscoverSteamRoots())
        {
            var we = Path.Combine(steam, "steamapps", "common", "wallpaper_engine");
            Add(Path.Combine(we, "projects", "myprojects"), "myprojects");
            Add(Path.Combine(we, "projects", "431960"), "workshop");
            Add(Path.Combine(we, "projects", "backup"), "backup");
            Add(Path.Combine(steam, "steamapps", "workshop", "content", "431960"), "workshop");
        }

        return roots;
    }

    private static List<string> DiscoverSteamRoots()
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var result = new List<string>();

        void Add(string? path)
        {
            if (string.IsNullOrWhiteSpace(path)) return;
            if (!Directory.Exists(path)) return;
            var clean = Path.GetFullPath(path);
            if (!seen.Add(clean)) return;
            result.Add(clean);
        }

        var programFiles = new[]
        {
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"),
            Environment.GetEnvironmentVariable("ProgramFiles"),
            @"C:\Program Files (x86)",
            @"C:\Program Files"
        };
        foreach (var baseDir in programFiles)
        {
            if (!string.IsNullOrEmpty(baseDir)) Add(Path.Combine(baseDir!, "Steam"));
        }

        Add(ReadRegistry(@"{HKCU}\Software\Valve\Steam", "SteamPath"));
        Add(ReadRegistry(@"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"));
        Add(ReadRegistry(@"HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam", "InstallPath"));

        // 其他 Steam 库可能装着 Wallpaper Engine，libraryfolders.vdf 里有全部路径。
        foreach (var steam in result.ToList())
        {
            var vdf = Path.Combine(steam, "steamapps", "libraryfolders.vdf");
            if (!File.Exists(vdf)) continue;
            try
            {
                var text = File.ReadAllText(vdf);
                foreach (System.Text.RegularExpressions.Match match in
                         System.Text.RegularExpressions.Regex.Matches(text, "\"path\"\\s+\"([^\"]+)\""))
                {
                    Add(match.Groups[1].Value.Replace(@"\\", @"\"));
                }
            }
            catch
            {
                // 解析失败就只用已发现的库。
            }
        }

        return result;
    }

    private static string? ReadRegistry(string key, string name)
    {
        try
        {
            using var baseKey = key.StartsWith("{HKCU}") 
                ? Registry.CurrentUser
                : Registry.LocalMachine;
            var sub = key.StartsWith("{HKCU}") ? key["{HKCU}\\".Length..] : key.Replace(@"HKEY_LOCAL_MACHINE\", "");
            using var registryKey = baseKey.OpenSubKey(sub);
            return registryKey?.GetValue(name) as string;
        }
        catch
        {
            return null;
        }
    }

    private sealed class ProjectMeta
    {
        public string? Title { get; set; }
        public string? Type { get; set; }
        public string? File { get; set; }
        public string? Preview { get; set; }
    }
}
