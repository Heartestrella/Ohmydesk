using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Ohmydesk.Desktop.Native.Plugins;

/// <summary>nativeHost 侧保存的已安装插件镜像（页面 localStorage 的副本）。</summary>
public sealed class InstalledPlugin
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string? Version { get; set; }
    public string? Description { get; set; }
    public string? Source { get; set; }
    public string? Entry { get; set; }
    public string? ManifestUrl { get; set; }
    public string? Repo { get; set; }
    public bool Enabled { get; set; }
    public string? InstalledAt { get; set; }
    public string? UpdatedAt { get; set; }
    public bool Deleted { get; set; }
}

/// <summary>面板里点了“安装”、等壁纸页下次同步时落地的插件。</summary>
public sealed class PendingPlugin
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
    public List<string>? Tags { get; set; }
    public Dictionary<string, JsonElement>? Options { get; set; }
    public bool Official { get; set; }
    public string? RequestedAt { get; set; }
}

public sealed class PluginState
{
    public bool Ok { get; set; }
    public long Revision { get; set; }
    public List<InstalledPlugin> Plugins { get; set; } = new();
    public List<string>? Deleted { get; set; }
    public List<PendingPlugin>? Pending { get; set; }
}

/// <summary>
/// 插件安装状态库，语义照搬 Go nativeHost 的 pluginRegistry：
/// 页面每 15 秒同步一次，元数据没变就不写盘、不涨 revision；
/// 删除用 tombstone 传到页面，等页面下一次 authoritative 同步再清掉。
/// </summary>
public sealed class PluginRegistry
{
    private readonly object _gate = new();
    private readonly Dictionary<string, InstalledPlugin> _plugins = new(StringComparer.Ordinal);
    private readonly Dictionary<string, PendingPlugin> _pending = new(StringComparer.Ordinal);
    private readonly string _path;
    private long _revision;

    public PluginRegistry(string path)
    {
        _path = path;
        Load();
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_path)) return;
            var file = JsonSerializer.Deserialize<RegistryFile>(File.ReadAllText(_path), Json.Options);
            if (file is null) return;

            _revision = file.Revision;
            foreach (var plugin in file.Plugins ?? new List<InstalledPlugin>())
            {
                var id = (plugin.Id ?? "").Trim();
                if (id.Length == 0) continue;
                plugin.Id = id;
                if (string.IsNullOrEmpty(plugin.Name)) plugin.Name = id;
                _plugins[id] = plugin;
            }

            foreach (var pending in file.Pending ?? new List<PendingPlugin>())
            {
                var id = (pending.Id ?? "").Trim();
                if (id.Length == 0) continue;
                pending.Id = id;
                if (string.IsNullOrEmpty(pending.Name)) pending.Name = id;
                _pending[id] = pending;
            }
        }
        catch (Exception ex)
        {
            DesktopLog.Write($"读取插件状态失败: {ex.Message}");
        }
    }

    private void SaveLocked()
    {
        var file = new RegistryFile
        {
            Revision = _revision,
            Plugins = _plugins.Values.OrderBy(p => p.Id, StringComparer.Ordinal).ToList(),
            Pending = _pending.Values.OrderBy(p => p.Id, StringComparer.Ordinal).ToList()
        };

        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllText(_path, JsonSerializer.Serialize(file, Json.Options));
    }

    public PluginState Snapshot()
    {
        lock (_gate) return SnapshotLocked();
    }

    private PluginState SnapshotLocked()
    {
        var plugins = _plugins.Values
            .OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(p => p.Id, StringComparer.Ordinal)
            .Select(Clone)
            .ToList();
        var deleted = _plugins.Values.Where(p => p.Deleted).Select(p => p.Id).ToList();
        var pending = _pending.Values.OrderBy(p => p.Id, StringComparer.Ordinal).Select(Clone).ToList();

        return new PluginState
        {
            Ok = true,
            Revision = _revision,
            Plugins = plugins,
            Deleted = deleted.Count > 0 ? deleted : null,
            Pending = pending.Count > 0 ? pending : null
        };
    }

    public PluginState Sync(IEnumerable<InstalledPlugin> input, bool authoritative)
    {
        lock (_gate)
        {
            var next = new Dictionary<string, InstalledPlugin>(_plugins, StringComparer.Ordinal);
            var incoming = new HashSet<string>(StringComparer.Ordinal);
            var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
            var dirty = false;

            foreach (var raw in input)
            {
                var id = (raw.Id ?? "").Trim();
                if (id.Length == 0) continue;
                incoming.Add(id);

                if (next.TryGetValue(id, out var existing) && existing.Deleted) continue;

                var plugin = Clone(raw);
                plugin.Id = id;
                plugin.Name = (plugin.Name ?? "").Trim();
                if (plugin.Name.Length == 0) plugin.Name = id;
                plugin.Version = plugin.Version?.Trim();
                plugin.Entry = plugin.Entry?.Trim();
                plugin.ManifestUrl = plugin.ManifestUrl?.Trim();
                plugin.Repo = plugin.Repo?.Trim();
                plugin.Source = plugin.Source?.Trim();
                plugin.Description = plugin.Description?.Trim();
                if (string.IsNullOrEmpty(plugin.Source)) plugin.Source = "unknown";
                plugin.Deleted = false;

                if (existing is not null)
                {
                    plugin.Enabled = existing.Enabled;
                    plugin.InstalledAt = existing.InstalledAt;
                    if (MetaEqual(existing, plugin))
                    {
                        plugin.UpdatedAt = existing.UpdatedAt;
                    }
                    else
                    {
                        plugin.UpdatedAt = now;
                        dirty = true;
                    }
                }
                else
                {
                    plugin.Enabled = true;
                    plugin.UpdatedAt = now;
                    dirty = true;
                }

                if (string.IsNullOrEmpty(plugin.InstalledAt))
                {
                    plugin.InstalledAt = now;
                    dirty = true;
                }

                next[id] = plugin;
            }

            foreach (var id in incoming)
            {
                if (_pending.Remove(id)) dirty = true;
            }

            if (authoritative)
            {
                foreach (var id in next.Keys.ToList())
                {
                    if (incoming.Contains(id)) continue;
                    next.Remove(id);
                    dirty = true;
                }
            }

            if (!dirty) return SnapshotLocked();

            _plugins.Clear();
            foreach (var (id, plugin) in next) _plugins[id] = plugin;
            _revision++;
            SaveLocked();
            return SnapshotLocked();
        }
    }

    public PluginState SetEnabled(string id, bool enabled)
    {
        lock (_gate)
        {
            if (!_plugins.TryGetValue(id, out var plugin) || plugin.Deleted)
                throw new KeyNotFoundException($"插件不存在：{id}");

            if (plugin.Enabled == enabled) return SnapshotLocked();

            plugin.Enabled = enabled;
            plugin.UpdatedAt = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
            _revision++;
            SaveLocked();
            return SnapshotLocked();
        }
    }

    public PluginState Remove(string id)
    {
        lock (_gate)
        {
            if (!_plugins.TryGetValue(id, out var plugin)) throw new KeyNotFoundException($"插件不存在：{id}");

            // 记录 tombstone，页面下一次同步据此删卡片；页面报告完再真正清除。
            plugin.Deleted = true;
            plugin.Enabled = false;
            plugin.UpdatedAt = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
            _revision++;
            SaveLocked();
            return SnapshotLocked();
        }
    }

    public PluginState Queue(PendingPlugin pending)
    {
        lock (_gate)
        {
            pending.Id = (pending.Id ?? "").Trim();
            if (pending.Id.Length == 0) throw new ArgumentException("插件 id 不能为空");
            if (string.IsNullOrEmpty(pending.Name)) pending.Name = pending.Id;
            pending.RequestedAt ??= DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
            _pending[pending.Id] = pending;
            _revision++;
            SaveLocked();
            return SnapshotLocked();
        }
    }

    public PluginState CancelPending(string id)
    {
        lock (_gate)
        {
            if (!_pending.Remove(id)) throw new KeyNotFoundException($"没有排队的插件：{id}");
            _revision++;
            SaveLocked();
            return SnapshotLocked();
        }
    }

    private static bool MetaEqual(InstalledPlugin a, InstalledPlugin b)
    {
        return a.Name == b.Name &&
               a.Version == b.Version &&
               a.Description == b.Description &&
               a.Source == b.Source &&
               a.Entry == b.Entry &&
               a.ManifestUrl == b.ManifestUrl &&
               a.Repo == b.Repo;
    }

    private static InstalledPlugin Clone(InstalledPlugin p) =>
        JsonSerializer.Deserialize<InstalledPlugin>(
            JsonSerializer.Serialize(p, Json.Options), Json.Options)!;

    private static PendingPlugin Clone(PendingPlugin p) =>
        JsonSerializer.Deserialize<PendingPlugin>(
            JsonSerializer.Serialize(p, Json.Options), Json.Options)!;

    private sealed class RegistryFile
    {
        public long Revision { get; set; }
        public List<InstalledPlugin>? Plugins { get; set; }
        public List<PendingPlugin>? Pending { get; set; }
    }
}

internal static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };
}
