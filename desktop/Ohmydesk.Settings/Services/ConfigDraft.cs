using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;

namespace Ohmydesk.Settings.Services;

/// <summary>
/// 对 main.json 合并后的完整配置做局部修改。保留页面、组件和插件字段，
/// 只改设置页关心的顶层键，保存时整份交回宿主。
/// </summary>
public sealed class ConfigDraft
{
    private ConfigDraft(JsonObject root, string rootPath)
    {
        Root = root;
        RootPath = rootPath;
    }

    public JsonObject Root { get; }
    public string RootPath { get; }

    // 设置页展示 JSON 时保留中文，不要把中文转成 \uXXXX。
    public static readonly JsonSerializerOptions PrettyJson = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver()
    };

    private static readonly JsonSerializerOptions CompactJson = new()
    {
        WriteIndented = false,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver()
    };

    public static ConfigDraft FromEnvelope(JsonObject envelope)
    {
        if (envelope["config"] is not JsonObject config)
            throw new InvalidOperationException("配置响应缺少 config");

        return new ConfigDraft(config, envelope["root"]?.GetValue<string>() ?? "");
    }

    public static ConfigDraft FromRoot(JsonObject root, string rootPath = "")
        => new(root, rootPath);

    public string GetString(string key, string fallback = "")
        => Root[key] is JsonValue value && value.TryGetValue<string>(out var text) ? text : fallback;

    public bool GetBool(string key, bool fallback = false)
        => Root[key] is JsonValue value && value.TryGetValue<bool>(out var flag) ? flag : fallback;

    public int GetInt(string key, int fallback = 0)
        => Root[key] is JsonValue value && value.TryGetValue<int>(out var number) ? number : fallback;

    public double GetDouble(string key, double fallback = 0)
        => Root[key] is JsonValue value && value.TryGetValue<double>(out var number) ? number : fallback;

    public JsonObject GetObject(string key)
    {
        if (Root[key] is JsonObject obj) return obj;
        var created = new JsonObject();
        Root[key] = created;
        return created;
    }

    public JsonArray GetArray(string key)
    {
        if (Root[key] is JsonArray array) return array;
        var created = new JsonArray();
        Root[key] = created;
        return created;
    }

    public JsonArray Pages
    {
        get
        {
            if (Root["pages"] is JsonArray { Count: > 0 } pages) return pages;

            var page = new JsonObject
            {
                ["id"] = "home",
                ["name"] = "主页",
                ["icon"] = "grid"
            };
            page["widgets"] = Root["widgets"]?.DeepClone() ?? new JsonArray();
            var created = new JsonArray(page);
            Root["pages"] = created;
            Root["activePage"] = "home";
            return created;
        }
    }

    public JsonObject ActivePage
    {
        get
        {
            var activeId = GetString("activePage");
            var pages = Pages.OfType<JsonObject>().ToList();
            var page = pages.FirstOrDefault(p => Text(p["id"]) == activeId) ?? pages[0];
            if (Text(page["id"]) != activeId) Root["activePage"] = Text(page["id"]);
            return page;
        }
    }

    public string ActivePageId => Text(ActivePage["id"]);

    public void SetActivePage(string id)
    {
        if (Pages.OfType<JsonObject>().Any(p => Text(p["id"]) == id))
            Root["activePage"] = id;
    }

    public static JsonArray WidgetsOf(JsonObject page)
    {
        if (page["widgets"] is JsonArray widgets) return widgets;
        var created = new JsonArray();
        page["widgets"] = created;
        return created;
    }

    public static string Text(JsonNode? node, string fallback = "")
    {
        try { return node?.GetValue<string>()?.Trim() ?? fallback; }
        catch { return fallback; }
    }

    public static bool Flag(JsonNode? node, bool fallback = false)
    {
        try { return node?.GetValue<bool>() ?? fallback; }
        catch { return fallback; }
    }

    public static int Number(JsonNode? node, int fallback = 0)
    {
        try { return node?.GetValue<int>() ?? fallback; }
        catch
        {
            try { return (int)Math.Round(node?.GetValue<double>() ?? fallback); }
            catch { return fallback; }
        }
    }

    public static string NewId(string prefix)
        => $"{prefix}-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds():x}";

    public void Set(string key, string value) => Root[key] = value;

    public void Set(string key, bool value) => Root[key] = value;

    public void Set(string key, int value) => Root[key] = value;

    public void Set(string key, double value) => Root[key] = value;

    public string ToJson() => Root.ToJsonString(CompactJson);
}
