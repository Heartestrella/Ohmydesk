using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Ui;

/// <summary>组件管理：选目标页面，一行一个组件，编辑选项走对话框。</summary>
internal static class WidgetsSection
{
    private static readonly (string Key, string Label, string Glyph)[] Types =
    {
        ("bookmarks", "导航书签", "\uE8A4"),
        ("weather", "天气", "\uE9CA"),
        ("runtime", "性能监控", "\uE9D9"),
        ("custom", "自定义 API", "\uE943"),
        ("chart", "图表 API", "\uE9D2"),
        ("alarm", "闹钟提醒", "\uE823"),
        ("browser", "浏览器环境", "\uE774"),
        ("jsplugin", "JS 插件", "\uE943"),
    };

    private static readonly (string Tag, string Label)[] Sizes =
    {
        ("small", "小"), ("medium", "中"), ("large", "大 2列"), ("full", "整行"),
    };

    public static StackPanel Build(MainWindow w)
    {
        var panel = new StackPanel();
        panel.Children.Add(Rows.Header("桌面组件"));

        var list = new StackPanel();
        var count = new TextBlock { FontSize = 11, Opacity = 0.6, VerticalAlignment = VerticalAlignment.Center };

        void Rebuild()
        {
            list.Children.Clear();
            var widgets = ConfigDraft.WidgetsOf(w.Draft!.ActivePage);
            count.Text = $"{widgets.Count} 个";
            if (widgets.Count == 0)
            {
                list.Children.Add(Rows.Muted("当前页面还没有组件 点下方 添加组件"));
                return;
            }
            for (var i = 0; i < widgets.Count; i++)
            {
                if (widgets[i] is JsonObject widget)
                    list.Children.Add(WidgetRow(w, widget, i, widgets.Count, Rebuild));
            }
        }

        var loading = true;
        var pageOptions = w.Draft!.Pages.OfType<JsonObject>()
            .Select(p => (ConfigDraft.Text(p["id"]), ConfigDraft.Text(p["name"], ConfigDraft.Text(p["id"]))))
            .ToArray();
        var pageBox = Rows.Combo(pageOptions, w.Draft!.ActivePageId, id =>
        {
            if (loading) return;
            w.Draft!.SetActivePage(id);
            w.MarkDirty();
            Rebuild();
        }, 160);
        loading = false;

        panel.Children.Add(Rows.Row("目标页面", "切换会同时改变桌面当前页面", Rows.Buttons(count, pageBox), "\uE8A5"));
        panel.Children.Add(list);
        Rebuild();

        var add = Rows.ActionButton("添加组件", async () =>
        {
            if (await AddDialogAsync(w)) Rebuild();
        });
        add.Margin = new Thickness(2, 8, 0, 0);
        add.HorizontalAlignment = HorizontalAlignment.Left;
        panel.Children.Add(add);
        panel.Children.Add(Rows.Muted("修改后点右上角 保存并应用 生效"));
        return panel;
    }

    private static Border WidgetRow(MainWindow w, JsonObject widget, int index, int total, Action rebuild)
    {
        var type = ConfigDraft.Text(widget["type"], "custom");
        var options = widget["options"] as JsonObject;

        var right = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };

        if (type == "jsplugin")
        {
            var enabled = ConfigDraft.Flag(options?["pluginEnabled"], true);
            right.Children.Add(Rows.Toggle(enabled, v =>
            {
                var opts = widget["options"] as JsonObject ?? new JsonObject();
                widget["options"] = opts;
                opts["pluginEnabled"] = v;
                w.MarkDirty();
            }));
        }

        var sizeBox = Rows.Combo(Sizes, ConfigDraft.Text(widget["size"], "medium"),
            v => { widget["size"] = v; w.MarkDirty(); }, 96);
        right.Children.Add(sizeBox);
        right.Children.Add(Rows.IconButton("\uE70F", "编辑标题与选项", async () =>
        {
            if (await EditDialogAsync(w, widget)) rebuild();
        }));
        right.Children.Add(Rows.IconButton("\uE70E", "上移", () => Move(w, widget, index - 1, rebuild), index > 0));
        right.Children.Add(Rows.IconButton("\uE70D", "下移", () => Move(w, widget, index + 1, rebuild), index < total - 1));
        right.Children.Add(Rows.IconButton("\uE74D", "删除组件", async () =>
        {
            if (!await w.ConfirmAsync("删除组件", $"确定删除 {ConfigDraft.Text(widget["title"], "这个组件")} 吗", "删除")) return;
            ConfigDraft.WidgetsOf(w.Draft!.ActivePage).Remove(widget);
            w.MarkDirty();
            rebuild();
        }));

        return Rows.Row(ConfigDraft.Text(widget["title"], TypeLabel(type)), SummaryOf(widget, type), right, GlyphFor(type));
    }

    private static void Move(MainWindow w, JsonObject widget, int target, Action rebuild)
    {
        var widgets = ConfigDraft.WidgetsOf(w.Draft!.ActivePage);
        target = Math.Clamp(target, 0, widgets.Count - 1);
        if (!widgets.Remove(widget)) return;
        widgets.Insert(target, widget);
        w.MarkDirty();
        rebuild();
    }

    private static async Task<bool> AddDialogAsync(MainWindow w)
    {
        var presetBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var preset in WidgetPresets.All)
            presetBox.Items.Add(new ComboBoxItem { Content = $"{preset.Name}  ({preset.Type})", Tag = preset.Type });
        presetBox.SelectedIndex = 0;

        var titleBox = new TextBox { Text = WidgetPresets.All[0].DefaultTitle };
        var sizeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var size in Sizes) sizeBox.Items.Add(new ComboBoxItem { Content = size.Label, Tag = size.Tag });
        Rows.SelectTag(sizeBox, WidgetPresets.All[0].DefaultSize);

        presetBox.SelectionChanged += (_, _) =>
        {
            if (presetBox.SelectedItem is ComboBoxItem item && WidgetPresets.Find(item.Tag?.ToString() ?? "") is { } preset)
            {
                titleBox.Text = preset.DefaultTitle;
                Rows.SelectTag(sizeBox, preset.DefaultSize);
            }
        };

        var panel = new StackPanel { Spacing = 8, MinWidth = 340 };
        panel.Children.Add(new TextBlock { Text = "类型", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(presetBox);
        panel.Children.Add(new TextBlock { Text = "标题", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(titleBox);
        panel.Children.Add(new TextBlock { Text = "尺寸", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(sizeBox);

        var dialog = new ContentDialog
        {
            XamlRoot = w.Content.XamlRoot,
            Title = "添加组件",
            Content = panel,
            PrimaryButtonText = "添加",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return false;

        var type = Rows.SelectedTag(presetBox, "bookmarks");
        var preset2 = WidgetPresets.Find(type) ?? WidgetPresets.All[0];
        ConfigDraft.WidgetsOf(w.Draft!.ActivePage).Add(new JsonObject
        {
            ["id"] = ConfigDraft.NewId("widget"),
            ["type"] = preset2.Type,
            ["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? preset2.DefaultTitle : titleBox.Text.Trim(),
            ["size"] = Rows.SelectedTag(sizeBox, preset2.DefaultSize),
            ["options"] = preset2.CreateOptions()
        });
        w.MarkDirty();
        return true;
    }

    private static async Task<bool> EditDialogAsync(MainWindow w, JsonObject widget)
    {
        var type = ConfigDraft.Text(widget["type"], "custom");
        var options = widget["options"] as JsonObject ?? new JsonObject();
        widget["options"] = options;

        var titleBox = new TextBox { Text = ConfigDraft.Text(widget["title"], TypeLabel(type)) };
        var sizeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
        foreach (var size in Sizes) sizeBox.Items.Add(new ComboBoxItem { Content = size.Label, Tag = size.Tag });
        Rows.SelectTag(sizeBox, ConfigDraft.Text(widget["size"], "medium"));
        var optionsBox = new TextBox
        {
            Text = options.ToJsonString(ConfigDraft.PrettyJson),
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            FontSize = 12,
            MinHeight = 160,
            MaxHeight = 260
        };

        var panel = new StackPanel { Spacing = 8, MinWidth = 420 };
        panel.Children.Add(new TextBlock { Text = "标题", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(titleBox);
        panel.Children.Add(new TextBlock { Text = "尺寸", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(sizeBox);

        TextBox? pluginUrlBox = null, manifestBox = null;
        ComboBox? runtimeBox = null;
        NumberBox? timeoutBox = null, refreshBox = null;
        if (type == "jsplugin")
        {
            pluginUrlBox = new TextBox { Text = ConfigDraft.Text(options["pluginUrl"]), PlaceholderText = "./plugins/example.js" };
            manifestBox = new TextBox { Text = ConfigDraft.Text(options["manifestUrl"]), PlaceholderText = "./plugins/example.manifest.json" };
            runtimeBox = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch };
            runtimeBox.Items.Add(new ComboBoxItem { Content = "Web Worker", Tag = "worker" });
            runtimeBox.Items.Add(new ComboBoxItem { Content = "主线程", Tag = "main" });
            Rows.SelectTag(runtimeBox, ConfigDraft.Text(options["runtime"], "worker"));
            timeoutBox = new NumberBox { Value = ConfigDraft.Number(options["timeout"], 8000), Minimum = 1000, Maximum = 60000, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
            refreshBox = new NumberBox { Value = ConfigDraft.Number(options["refresh"], 60), Minimum = 0, Maximum = 86400, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact };
            panel.Children.Add(new TextBlock { Text = "插件地址", FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(pluginUrlBox);
            panel.Children.Add(new TextBlock { Text = "Manifest 地址", FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(manifestBox);
            panel.Children.Add(new TextBlock { Text = "运行位置", FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(runtimeBox);
            panel.Children.Add(new TextBlock { Text = "超时 (毫秒)", FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(timeoutBox);
            panel.Children.Add(new TextBlock { Text = "刷新间隔 (秒)", FontSize = 12, Opacity = 0.7 });
            panel.Children.Add(refreshBox);
        }

        panel.Children.Add(new TextBlock { Text = "选项 JSON", FontSize = 12, Opacity = 0.7 });
        panel.Children.Add(optionsBox);
        var error = new TextBlock
        {
            Foreground = new SolidColorBrush(Microsoft.UI.Colors.IndianRed),
            FontSize = 12,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed
        };
        panel.Children.Add(error);

        JsonObject? parsed = null;
        var dialog = new ContentDialog
        {
            XamlRoot = w.Content.XamlRoot,
            Title = "编辑组件",
            Content = new ScrollViewer { Content = panel, MaxHeight = 560 },
            PrimaryButtonText = "确定",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        dialog.PrimaryButtonClick += (_, args) =>
        {
            try
            {
                parsed = JsonNode.Parse(optionsBox.Text) as JsonObject
                    ?? throw new InvalidOperationException("选项必须是 JSON 对象");
                if (pluginUrlBox is not null)
                {
                    parsed["pluginUrl"] = pluginUrlBox.Text.Trim();
                    parsed["manifestUrl"] = manifestBox?.Text.Trim() ?? "";
                    parsed["runtime"] = Rows.SelectedTag(runtimeBox!, "worker");
                    parsed["timeout"] = (int)Math.Max(1000, double.IsNaN(timeoutBox!.Value) ? 8000 : timeoutBox.Value);
                    parsed["refresh"] = (int)Math.Max(0, double.IsNaN(refreshBox!.Value) ? 60 : refreshBox.Value);
                }
            }
            catch (Exception ex)
            {
                parsed = null;
                error.Text = "选项 JSON 无效 " + ex.Message;
                error.Visibility = Visibility.Visible;
                args.Cancel = true;
            }
        };
        if (await dialog.ShowAsync() != ContentDialogResult.Primary || parsed is null) return false;

        widget["title"] = string.IsNullOrWhiteSpace(titleBox.Text) ? TypeLabel(type) : titleBox.Text.Trim();
        widget["size"] = Rows.SelectedTag(sizeBox, "medium");
        widget["options"] = parsed;
        w.MarkDirty();
        return true;
    }

    private static string SummaryOf(JsonObject widget, string type)
    {
        var options = widget["options"] as JsonObject;
        if (type == "jsplugin")
        {
            var url = ConfigDraft.Text(options?["pluginUrl"]);
            var version = ConfigDraft.Text(options?["pluginVersion"]);
            return string.IsNullOrWhiteSpace(version) ? url : $"{url} · v{version}";
        }
        if (options is null || options.Count == 0) return TypeLabel(type);
        var keys = string.Join(" ", options.Select(pair => pair.Key).Take(5));
        return $"{TypeLabel(type)} · {keys}";
    }

    private static string TypeLabel(string type)
        => Types.FirstOrDefault(t => string.Equals(t.Key, type, StringComparison.OrdinalIgnoreCase)).Label ?? type;

    private static string GlyphFor(string type)
        => Types.FirstOrDefault(t => string.Equals(t.Key, type, StringComparison.OrdinalIgnoreCase)).Glyph ?? "\uE8A5";
}
