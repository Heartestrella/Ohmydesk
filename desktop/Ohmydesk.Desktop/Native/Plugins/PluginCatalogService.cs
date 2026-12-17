using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Ohmydesk.Desktop.Native.Plugins;

public sealed class PluginCatalogEntry
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Version { get; set; }
    public string? Description { get; set; }
    public string? Source { get; set; }
    public string? Entry { get; set; }
    public string? ManifestUrl { get; set; }
    public string? Repo { get; set; }
    public string? Icon { get; set; }
    public string? Size { get; set; }
    public string? Author { get; set; }
    public string? Engine { get; set; }
    public bool Official { get; set; }
    public List<string>? Tags { get; set; }
    public Dictionary<string, JsonElement>? Options { get; set; }
    public bool Installable { get; set; }
    public string? Note { get; set; }
}

public sealed class PluginCatalog
{
    public bool Ok { get; set; }
    public string? Path { get; set; }
    public string? Updated { get; set; }
    public List<PluginCatalogEntry> Plugins { get; set; } = new();
    public string? Error { get; set; }
}

/// <summary>
/// 可安装插件目录：直接读壁纸工程里的 static/plugins/plugins.json，
/// 只登记 bundled 插件为“可安装”，外部仓库插件交给壁纸页自己处理。
/// </summary>
public sealed class PluginCatalogService
{
    private readonly string _staticRoot;

    public PluginCatalogService(string staticRoot)
    {
        _staticRoot = staticRoot;
    }

    public PluginCatalog Load()
    {
        var path = Path.Combine(_staticRoot, "plugins", "plugins.json");
        var catalog = new PluginCatalog { Ok = true, Path = path };

        if (!File.Exists(path))
        {
            catalog.Ok = false;
            catalog.Error = "没有找到 static/plugins/plugins.json；请确认应用静态资源完整";
            return catalog;
        }

        RawFile? file;
        try
        {
            file = JsonSerializer.Deserialize<RawFile>(File.ReadAllText(path), Plugins.Json.Options);
        }
        catch (Exception ex)
        {
            catalog.Ok = false;
            catalog.Error = "解析插件目录失败：" + ex.Message;
            return catalog;
        }

        if (file is null)
        {
            catalog.Ok = false;
            catalog.Error = "插件目录为空";
            return catalog;
        }

        catalog.Updated = (file.Updated ?? "").Trim();
        foreach (var raw in file.Plugins ?? new List<RawRecord>())
        {
            var entry = Convert(raw);
            if (entry is not null) catalog.Plugins.Add(entry);
        }

        catalog.Plugins = catalog.Plugins
            .OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(p => p.Id, StringComparer.Ordinal)
            .ToList();
        return catalog;
    }

    private static PluginCatalogEntry? Convert(RawRecord raw)
    {
        var id = (raw.Id ?? "").Trim();
        if (id.Length == 0) return null;

        var source = (raw.Source ?? "").Trim().ToLowerInvariant();
        if (source.Length == 0) source = "bundled";
        if (source == "repository") source = "repo";

        var entry = new PluginCatalogEntry
        {
            Id = id,
            Name = (raw.Name ?? "").Trim(),
            Version = (raw.Version ?? "").Trim(),
            Description = (raw.Description ?? "").Trim(),
            Source = source,
            Entry = PagePluginUrl(FirstNonEmpty(raw.Entry, raw.Url)),
            ManifestUrl = PagePluginUrl(FirstNonEmpty(raw.Manifest, raw.ManifestUrl)),
            Repo = (raw.Repo ?? "").Trim(),
            Icon = (raw.Icon ?? "").Trim(),
            Size = (raw.Size ?? "").Trim(),
            Author = (raw.Author ?? "").Trim(),
            Engine = (raw.Engine ?? "").Trim(),
            Tags = CleanList(raw.Tags),
            Options = raw.Options
        };

        if (entry.Name.Length == 0) entry.Name = id;
        if (entry.Size!.Length == 0) entry.Size = "medium";
        if (entry.Engine!.Length == 0) entry.Engine = "js";
        entry.Official = raw.Official ?? source == "bundled";

        if (entry.ManifestUrl!.Length == 0 && entry.Entry!.Length > 0)
            entry.ManifestUrl = DeriveManifest(entry.Entry);

        entry.Installable = source == "bundled" &&
                            entry.Entry!.Length > 0 &&
                            entry.ManifestUrl!.Length > 0 &&
                            entry.Version!.Length > 0;

        if (!entry.Installable)
        {
            if (source != "bundled")
                entry.Note = "外部仓库插件请到插件页安装；nativeHost 只负责内置插件";
            else if (entry.Entry!.Length == 0 || entry.ManifestUrl!.Length == 0)
                entry.Note = "插件注册表缺少 entry / manifest 地址";
            else if (entry.Version!.Length == 0)
                entry.Note = "插件注册表缺少版本号";
        }

        return entry;
    }

    private static string? FirstNonEmpty(params string?[] values) =>
        values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));

    private static string PagePluginUrl(string? raw)
    {
        raw = (raw ?? "").Trim().Replace('\\', '/');
        if (raw.Length == 0) return "";
        if (raw.StartsWith("http://") || raw.StartsWith("https://") || raw.StartsWith("data:")) return raw;
        if (raw.StartsWith("//")) return "https:" + raw;
        if (raw.StartsWith("./") || raw.StartsWith("../")) return raw;
        if (raw.StartsWith('/')) return "." + raw;
        return "./" + raw;
    }

    private static string DeriveManifest(string entry) =>
        entry.EndsWith(".js", StringComparison.OrdinalIgnoreCase)
            ? entry[..^3] + ".manifest.json"
            : "";

    private static List<string>? CleanList(List<string>? input)
    {
        if (input is null) return null;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<string>();
        foreach (var item in input)
        {
            var value = (item ?? "").Trim();
            if (value.Length == 0 || !seen.Add(value)) continue;
            result.Add(value);
        }
        return result.Count > 0 ? result : null;
    }

    private sealed class RawFile
    {
        public int Schema { get; set; }
        public string? Name { get; set; }
        public string? Updated { get; set; }
        public List<RawRecord>? Plugins { get; set; }
    }

    private sealed class RawRecord
    {
        public string? Id { get; set; }
        public string? Source { get; set; }
        public string? Entry { get; set; }
        public string? Url { get; set; }
        public string? Manifest { get; set; }
        public string? ManifestUrl { get; set; }
        public string? Name { get; set; }
        public string? Version { get; set; }
        public string? Description { get; set; }
        public string? Repo { get; set; }
        public string? Icon { get; set; }
        public string? Size { get; set; }
        public string? Author { get; set; }
        public string? Engine { get; set; }
        public bool? Official { get; set; }
        public List<string>? Tags { get; set; }
        public Dictionary<string, JsonElement>? Options { get; set; }
    }
}
