using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 用户配置的磁盘持久化。目录固定为 %USERPROFILE%\ohmydesk：
///   main.json         全局设置、活动桌面和桌面子文件索引
///   desk1.json ...    每个桌面的布局与组件
/// 页面仍然把完整配置交给宿主，宿主按页面拆分文件，避免把整套状态塞进
/// WebView2 的 localStorage（卸载/重装/换端口时容易丢）。
/// </summary>
public sealed class OhmydeskConfigStore
{
    private const int FileSchemaVersion = 1;
    private const string ProductName = "Ohmydesk";
    private static readonly JsonSerializerOptions FileJson = new()
    {
        WriteIndented = true
    };

    private readonly object _gate = new();
    private readonly string _root;

    /// <summary>区分“首次创建默认文件”和“已有用户配置”，用于前端迁移 localStorage。</summary>
    public bool HasStoredConfig { get; private set; }

    public OhmydeskConfigStore(string? root = null)
    {
        var overrideRoot = Environment.GetEnvironmentVariable("OHMYDESK_CONFIG_ROOT");
        _root = !string.IsNullOrWhiteSpace(root)
            ? Path.GetFullPath(root)
            : !string.IsNullOrWhiteSpace(overrideRoot)
                ? Path.GetFullPath(overrideRoot)
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "ohmydesk");
        HasStoredConfig = File.Exists(MainPath);
        lock (_gate) EnsureInitializedLocked();
    }

    public string Root => _root;
    public string MainPath => Path.Combine(_root, "main.json");

    /// <summary>读取并合并 main.json + deskN.json，返回页面可直接消费的配置对象。</summary>
    public JsonObject Load()
    {
        lock (_gate)
        {
            EnsureInitializedLocked();
            var main = ReadObject(MainPath) ?? new JsonObject();
            var pages = new JsonArray();
            var seenFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            if (main["desks"] is JsonArray descriptors)
            {
                foreach (var descriptor in descriptors.OfType<JsonObject>())
                {
                    var file = GetString(descriptor["file"]);
                    if (!TryNormalizeDeskFile(file, out var safeFile)) continue;
                    var page = ReadObject(Path.Combine(_root, safeFile));
                    if (page is null) continue;
                    ApplyDescriptor(page, descriptor);
                    if (page["widgets"] is not JsonArray) page["widgets"] = new JsonArray();
                    pages.Add(page);
                    seenFiles.Add(safeFile);
                }
            }

            // 兼容用户手工放进来的 deskN.json：main.json 还没登记时也能恢复。
            if (pages.Count == 0)
            {
                foreach (var path in EnumerateDeskFiles())
                {
                    var file = Path.GetFileName(path);
                    if (!seenFiles.Add(file)) continue;
                    var page = ReadObject(path);
                    if (page is null) continue;
                    if (page["widgets"] is not JsonArray) page["widgets"] = new JsonArray();
                    pages.Add(page);
                }
            }

            if (pages.Count == 0)
                pages.Add(CreateDefaultDesk("home", "主页", "grid"));

            var config = (JsonObject)main.DeepClone();
            foreach (var key in new[] { "product", "desks", "activeDesk", "fileSchemaVersion", "updatedAt", "createdAt" })
                config.Remove(key);

            config["schemaVersion"] = 2;
            config["pages"] = pages;

            var activeId = GetString(main["activeDesk"]);
            var activePage = pages.OfType<JsonObject>().FirstOrDefault(page =>
                string.Equals(GetString(page["id"]), activeId, StringComparison.Ordinal))
                ?? pages.OfType<JsonObject>().First();
            config["activePage"] = GetString(activePage["id"]);
            config["widgets"] = activePage["widgets"]?.DeepClone() ?? new JsonArray();

            return config;
        }
    }

    /// <summary>把页面提交的完整配置拆成 main.json 与 deskN.json，并清理已被删除页面的旧文件。</summary>
    public ConfigSaveResult Save(JsonObject config)
    {
        lock (_gate)
        {
            EnsureInitializedLocked();

            var pageObjects = new List<JsonObject>();
            if (config["pages"] is JsonArray pages)
            {
                foreach (var page in pages.OfType<JsonObject>())
                    pageObjects.Add((JsonObject)page.DeepClone());
            }

            if (pageObjects.Count == 0)
            {
                var page = CreateDefaultDesk("home", "主页", "grid");
                page["widgets"] = config["widgets"]?.DeepClone() ?? new JsonArray();
                pageObjects.Add(page);
            }

            var oldMain = ReadObject(MainPath);
            var oldFiles = ReadRegisteredFiles(oldMain);

            var main = (JsonObject)config.DeepClone();
            foreach (var key in new[] { "pages", "widgets", "activePage", "product", "desks", "activeDesk", "fileSchemaVersion", "updatedAt", "createdAt" })
                main.Remove(key);

            main["product"] = ProductName;
            main["fileSchemaVersion"] = FileSchemaVersion;

            var descriptors = new JsonArray();
            var newFiles = new List<string>();
            var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            for (var i = 0; i < pageObjects.Count; i++)
            {
                var page = pageObjects[i];
                var id = NormalizeId(GetString(page["id"]), i, ids);
                var name = NormalizeName(GetString(page["name"]), i);
                var icon = NormalizeIcon(GetString(page["icon"]));
                page["id"] = id;
                page["name"] = name;
                page["icon"] = icon;
                if (page["widgets"] is not JsonArray) page["widgets"] = new JsonArray();

                var file = $"desk{i + 1}.json";
                WriteJson(Path.Combine(_root, file), page);
                newFiles.Add(file);
                descriptors.Add(new JsonObject
                {
                    ["file"] = file,
                    ["id"] = id,
                    ["name"] = name,
                    ["icon"] = icon
                });
            }

            var requestedActive = GetString(config["activePage"]);
            var active = ids.FirstOrDefault(id => string.Equals(id, requestedActive, StringComparison.Ordinal))
                ?? ids.FirstOrDefault()
                ?? "home";
            main["activeDesk"] = active;
            main["desks"] = descriptors;
            main["updatedAt"] = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
            WriteJson(MainPath, main);
            HasStoredConfig = true;

            // 只删除 main.json 曾登记、这次已不存在的 deskN.json；不碰用户自己的其他文件。
            foreach (var oldFile in oldFiles)
            {
                if (newFiles.Contains(oldFile, StringComparer.OrdinalIgnoreCase)) continue;
                try
                {
                    var path = Path.Combine(_root, oldFile);
                    if (File.Exists(path)) File.Delete(path);
                }
                catch (Exception ex)
                {
                    DesktopLog.Write($"清理旧桌面配置失败({oldFile}): {ex.Message}");
                }
            }

            return new ConfigSaveResult(_root, MainPath, newFiles);
        }
    }

    public IReadOnlyList<string> ListFiles()
    {
        lock (_gate)
        {
            var files = new List<string>();
            if (File.Exists(MainPath)) files.Add("main.json");
            foreach (var path in EnumerateDeskFiles()) files.Add(Path.GetFileName(path));
            return files;
        }
    }

    private void EnsureInitializedLocked()
    {
        Directory.CreateDirectory(_root);

        if (!File.Exists(MainPath))
        {
            var desk = CreateDefaultDesk("home", "主页", "grid");
            WriteJson(Path.Combine(_root, "desk1.json"), desk);
            WriteJson(MainPath, new JsonObject
            {
                ["product"] = ProductName,
                ["fileSchemaVersion"] = FileSchemaVersion,
                ["activeDesk"] = "home",
                ["desks"] = new JsonArray(new JsonObject
                {
                    ["file"] = "desk1.json",
                    ["id"] = "home",
                    ["name"] = "主页",
                    ["icon"] = "grid"
                }),
                ["createdAt"] = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)
            });
            DesktopLog.Write($"创建配置目录: {_root}");
            return;
        }

        // main 被手工删掉 desk1 时补一个最小桌面，页面下次保存会恢复完整布局。
        if (!File.Exists(Path.Combine(_root, "desk1.json")))
            WriteJson(Path.Combine(_root, "desk1.json"), CreateDefaultDesk("home", "主页", "grid"));
    }

    private static JsonObject CreateDefaultDesk(string id, string name, string icon) => new()
    {
        ["id"] = id,
        ["name"] = name,
        ["icon"] = icon,
        ["widgets"] = new JsonArray()
    };

    private static void ApplyDescriptor(JsonObject page, JsonObject descriptor)
    {
        if (string.IsNullOrWhiteSpace(GetString(page["id"]))) page["id"] = GetString(descriptor["id"]);
        if (string.IsNullOrWhiteSpace(GetString(page["name"]))) page["name"] = GetString(descriptor["name"]);
        if (string.IsNullOrWhiteSpace(GetString(page["icon"]))) page["icon"] = GetString(descriptor["icon"]);
    }

    private static string NormalizeId(string raw, int index, HashSet<string> used)
    {
        var id = Regex.Replace(raw.Trim(), "[^\\w-]", "-", RegexOptions.CultureInvariant);
        id = Regex.Replace(id, "-{2,}", "-").Trim('-');
        if (id.Length == 0) id = $"page-{index + 1}";
        if (id.Length > 64) id = id[..64];
        var candidate = id;
        var suffix = 2;
        while (!used.Add(candidate)) candidate = $"{id}-{suffix++}";
        return candidate;
    }

    private static string NormalizeName(string raw, int index)
    {
        var name = raw.Trim();
        if (name.Length == 0) name = $"桌面 {index + 1}";
        return name.Length > 28 ? name[..28] : name;
    }

    private static string NormalizeIcon(string raw)
    {
        var icon = raw.Trim();
        return icon.Length is > 0 and <= 24 ? icon : "grid";
    }

    private static bool TryNormalizeDeskFile(string? raw, out string safe)
    {
        safe = "";
        var file = (raw ?? "").Trim().ToLowerInvariant();
        if (!Regex.IsMatch(file, "^desk[0-9]+\\.json$", RegexOptions.CultureInvariant)) return false;
        safe = file;
        return true;
    }

    private IEnumerable<string> EnumerateDeskFiles()
    {
        if (!Directory.Exists(_root)) yield break;
        foreach (var path in Directory.EnumerateFiles(_root, "desk*.json", SearchOption.TopDirectoryOnly)
                     .OrderBy(path => DeskFileNumber(path)))
        {
            if (TryNormalizeDeskFile(Path.GetFileName(path), out _)) yield return path;
        }
    }

    private static int DeskFileNumber(string path)
    {
        var name = Path.GetFileNameWithoutExtension(path);
        return int.TryParse(name.AsSpan(4), NumberStyles.Integer, CultureInfo.InvariantCulture, out var number)
            ? number
            : int.MaxValue;
    }

    private static HashSet<string> ReadRegisteredFiles(JsonObject? main)
    {
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (main?["desks"] is not JsonArray descriptors) return files;
        foreach (var descriptor in descriptors.OfType<JsonObject>())
        {
            if (TryNormalizeDeskFile(GetString(descriptor["file"]), out var file))
                files.Add(file);
        }
        return files;
    }

    private static JsonObject? ReadObject(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            return JsonNode.Parse(File.ReadAllText(path, Encoding.UTF8)) as JsonObject;
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"读取配置失败({Path.GetFileName(path)}): {ex.Message}");
            return null;
        }
    }

    private static void WriteJson(string path, JsonNode node)
    {
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, node.ToJsonString(FileJson), new UTF8Encoding(false));
        File.Move(tmp, path, true);
    }

    private static string GetString(JsonNode? node)
    {
        try { return node?.GetValue<string>()?.Trim() ?? ""; }
        catch { return ""; }
    }
}

public sealed record ConfigSaveResult(string Root, string MainPath, IReadOnlyList<string> Files);
