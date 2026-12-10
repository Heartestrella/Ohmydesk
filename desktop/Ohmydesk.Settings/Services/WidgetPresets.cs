using System.Text.Json.Nodes;

namespace Ohmydesk.Settings.Services;

internal sealed record WidgetPreset(
    string Type,
    string Name,
    string DefaultTitle,
    string DefaultSize,
    string OptionsJson)
{
    public JsonObject CreateOptions()
        => JsonNode.Parse(OptionsJson) as JsonObject ?? new JsonObject();
}

internal static class WidgetPresets
{
    public static IReadOnlyList<WidgetPreset> All { get; } = new List<WidgetPreset>
    {
        new("bookmarks", "导航书签", "常用导航", "large",
            """{"columns":3,"links":[]}"""),
        new("weather", "天气", "天气", "medium",
            """{"location":"南平","latitude":26.64,"longitude":118.17,"unit":"celsius","refresh":900}"""),
        new("runtime", "性能监控", "性能监控", "medium",
            """{"refresh":5,"display":"bars","showCpu":true,"showMemory":true,"showDisk":true,"showUptime":true,"showFps":true}"""),
        new("custom", "自定义 API", "自定义数据", "medium",
            """{"method":"GET","refresh":300}"""),
        new("chart", "图表 API", "趋势", "medium",
            """{"kind":"area","method":"GET","refresh":300,"max":0}"""),
        new("alarm", "闹钟提醒", "闹钟", "small",
            """{"time":"07:30","label":"起床","days":"daily","enabled":true,"sound":true}"""),
        new("browser", "浏览器环境", "浏览器环境", "medium",
            """{"refresh":60}"""),
        new("jsplugin", "JS 插件", "JS 插件", "medium",
            """{"pluginUrl":"./plugins/sine.js","manifestUrl":"","pluginCode":"","runtime":"worker","timeout":8000,"refresh":60,"openUrl":""}"""),
    };

    public static WidgetPreset? Find(string type)
        => All.FirstOrDefault(p => string.Equals(p.Type, type, StringComparison.OrdinalIgnoreCase));
}
