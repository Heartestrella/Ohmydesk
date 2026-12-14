using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Ohmydesk.Settings.Services;
using Windows.Storage;
using Windows.Storage.Pickers;

namespace Ohmydesk.Settings.Ui;

internal sealed record SearchEntry(
    string Section,
    string SectionLabel,
    string Title,
    string Keywords,
    Func<MainWindow, FrameworkElement> Build);

/// <summary>
/// 各设置分区。每个标量设置行只写一次，分区页面与全局搜索共用同一份定义。
/// </summary>
internal static class Sections
{
    public static readonly (string Key, string Label, string Glyph)[] Nav =
    {
        ("general", "常规", "\uE80F"),
        ("appearance", "外观", "\uE790"),
        ("pages", "页面", "\uE8A5"),
        ("widgets", "组件", "\uE71D"),
        ("plugins", "插件", "\uE943"),
        ("lyrics", "歌词", "\uE8D6"),
        ("search", "搜索", "\uE721"),
        ("advanced", "高级", "\uE713"),
    };

    private sealed record RowDef(string Title, string Keywords, Func<MainWindow, Border> Build);

    // ---- 常规 ----

    private static readonly RowDef[] General =
    {
        new("桌面宿主", "host status version 连接 状态 版本", HostRow),
        new("桌面层级", "layer wallpaper desktop floating 壁纸 悬浮", LayerRow),
        new("桌面组件", "toggle reload 显示 隐藏 重载 刷新", OverlayRow),
        new("桌面标题", "title 标题", w => Rows.Row("桌面标题", "显示在桌面左上角",
            Rows.Text(w.Draft!.GetString("title"), "Ohmydesk", v => { w.Draft!.Set("title", v.Trim()); w.MarkDirty(); }), "\uE8AC")),
        new("副标题", "subtitle 副标题", w => Rows.Row("副标题", "标题下方的一句话",
            Rows.Text(w.Draft!.GetString("subtitle"), "可留空", v => { w.Draft!.Set("subtitle", v.Trim()); w.MarkDirty(); }), "\uE8AC")),
    };

    private static Border HostRow(MainWindow w)
    {
        var status = new TextBlock { FontSize = 12, Opacity = 0.75, VerticalAlignment = VerticalAlignment.Center };
        var refresh = Rows.IconButton("\uE72C", "重新检测", async () => await UpdateAsync());
        var panel = Rows.Buttons(status, refresh);
        var row = Rows.Row("桌面宿主", "设置通过宿主进程读写配置并控制桌面", panel, "\uE968");

        async Task UpdateAsync()
        {
            try
            {
                var health = await App.Host.GetJsonAsync("/health");
                var version = ConfigDraft.Text(health["version"], "未知");
                status.Text = $"已连接 · v{version}";
            }
            catch
            {
                status.Text = "未连接";
            }
        }
        _ = UpdateAsync();
        return row;
    }

    private static Border LayerRow(MainWindow w)
    {
        var loading = true;
        var combo = Rows.Combo(
            new[] { ("wallpaper", "壁纸层"), ("desktop", "桌面层"), ("floating", "悬浮窗") },
            "wallpaper",
            async layer =>
            {
                if (loading) return;
                try
                {
                    var result = await App.Host.PostJsonAsync("/desktop/layer", $"{{\"layer\":\"{layer}\"}}");
                    w.Notify(ConfigDraft.Flag(result["ok"]) ? "桌面层级已切换" : "切换失败", InfoBarSeverity.Success);
                }
                catch (Exception ex)
                {
                    w.Notify("切换层级失败 " + ex.Message, InfoBarSeverity.Error);
                }
            });

        _ = Task.Run(async () =>
        {
            try
            {
                var status = await App.Host.GetJsonAsync("/desktop/status");
                var layer = ConfigDraft.Text(status["layer"], "wallpaper");
                w.DispatcherQueue.TryEnqueue(() => { Rows.SelectTag(combo, layer); loading = false; });
            }
            catch
            {
                w.DispatcherQueue.TryEnqueue(() => loading = false);
            }
        });

        return Rows.Row("桌面层级", "壁纸层在图标下方 桌面层在图标上方 悬浮窗置顶", combo, "\uE7C4");
    }

    private static Border OverlayRow(MainWindow w)
    {
        var toggle = Rows.ActionButton("显示 / 隐藏", async () => await w.HostActionAsync("/desktop/toggle", "已切换桌面显示"));
        var reload = Rows.ActionButton("重载", async () => await w.HostActionAsync("/desktop/reload", "桌面组件已重载"));
        return Rows.Row("桌面组件", "立即生效 无需保存", Rows.Buttons(toggle, reload), "\uE71D");
    }

    // ---- 外观 ----

    private static readonly RowDef[] Appearance =
    {
        new("主题", "theme dark light auto 深色 浅色", w => Rows.Row("主题", "桌面配色跟随系统或固定",
            Rows.Combo(new[] { ("auto", "跟随系统"), ("dark", "深色"), ("light", "浅色") },
                w.Draft!.GetString("theme", "auto"), v => { w.Draft!.Set("theme", v); w.MarkDirty(); }), "\uE790")),
        new("皮肤", "skin zcode vercel linear github catppuccin nord 风格", w => Rows.Row("皮肤", "整体视觉风格",
            Rows.Combo(new[] { ("zcode", "Zcode"), ("vercel", "Vercel"), ("linear", "Linear"), ("github", "GitHub"), ("catppuccin", "Catppuccin"), ("nord", "Nord") },
                w.Draft!.GetString("skin", "zcode"), v => { w.Draft!.Set("skin", v); w.MarkDirty(); }), "\uE771")),
        new("强调色", "accent color 颜色 主题色", AccentRow),
        new("字体", "font sans serif kai mono rounded custom 宋体 楷体", FontRow),
        new("自定义字体", "fontcustom 字体名", w => Rows.Row("自定义字体", "字体选 自定义 时生效 填系统字体名",
            Rows.Text(w.Draft!.GetString("fontCustom"), "如 霞鹜文楷", v => { w.Draft!.Set("fontCustom", v.Trim()); w.MarkDirty(); }), "\uE8D2")),
        new("字号", "fontsize 大小", w => Rows.Row("字号", "桌面正文基准字号",
            Rows.Slider(Math.Clamp(w.Draft!.GetInt("fontSize", 14), 12, 18), 12, 18,
                v => $"{(int)v} px", v => { w.Draft!.Set("fontSize", (int)v); w.MarkDirty(); }), "\uE8E9")),
        new("网格列数", "columns 列 布局", w => Rows.Row("网格列数", "组件网格的列数",
            Rows.Slider(Math.Clamp(w.Draft!.GetInt("columns", 4), 2, 8), 2, 8,
                v => $"{(int)v} 列", v => { w.Draft!.Set("columns", (int)v); w.MarkDirty(); }), "\uE80A")),
        new("自由布局", "layout free grid 拖拽 自由", w => Rows.Row("自由布局", "关闭时为网格排列 开启后可自由拖动组件",
            Rows.Toggle(w.Draft!.GetString("layoutMode", "grid") == "free",
                v => { w.Draft!.Set("layoutMode", v ? "free" : "grid"); w.MarkDirty(); }), "\uE759")),
        new("桌面毛玻璃", "glass blur 毛玻璃 透明", w => Rows.Row("桌面毛玻璃", "壁纸层背景加模糊",
            Rows.Toggle(w.Draft!.GetBool("desktopGlass"), v => { w.Draft!.Set("desktopGlass", v); w.MarkDirty(); }), "\uE727")),
        new("组件不透明度", "opacity 透明", w => Rows.Row("组件不透明度", "所有组件卡片的整体透明度",
            Rows.Slider(Math.Clamp(w.Draft!.GetDouble("componentOpacity", 1), 0.2, 1) * 100, 20, 100,
                v => $"{(int)v}%", v => { w.Draft!.Set("componentOpacity", Math.Round(v / 100, 2)); w.MarkDirty(); }), "\uE7B3")),
        new("任务栏避让", "taskbar inset 边距 底部", w => Rows.Row("任务栏避让", "底部预留高度 0 为自动",
            Rows.Number(Math.Clamp(w.Draft!.GetInt("taskbarInset", 0), 0, 120), 0, 120,
                v => { w.Draft!.Set("taskbarInset", (int)v); w.MarkDirty(); }), "\uE75B")),
        new("动效", "motion animation 动画", w => Rows.Row("动效", "组件过渡动画强度",
            Rows.Combo(new[] { ("full", "完整"), ("subtle", "轻微"), ("off", "关闭") },
                w.Draft!.GetString("motion", "full"), v => { w.Draft!.Set("motion", v); w.MarkDirty(); }), "\uE945")),
        new("闲置隐藏", "idle fade 隐藏 淡出", w => Rows.Row("闲置隐藏", "无操作一段时间后淡出组件",
            Rows.Toggle(w.Draft!.GetBool("idleFade", true), v => { w.Draft!.Set("idleFade", v); w.MarkDirty(); }), "\uE916")),
        new("闲置时间", "idle seconds 秒 等待", w => Rows.Row("闲置时间", "多少秒无操作后隐藏",
            Rows.Number(Math.Clamp(w.Draft!.GetInt("idleSeconds", 60), 5, 3600), 5, 3600,
                v => { w.Draft!.Set("idleSeconds", (int)v); w.MarkDirty(); }), "\uE823")),
        new("最大化时暂停", "pause maximized fullscreen 全屏 暂停", w => Rows.Row("最大化时暂停", "其他窗口最大化或全屏时暂停桌面渲染",
            Rows.Toggle(w.Draft!.GetBool("pauseOnMaximized", true), v => { w.Draft!.Set("pauseOnMaximized", v); w.MarkDirty(); }), "\uE73F")),
        new("失焦时暂停", "pause focus 焦点 暂停", w => Rows.Row("失焦时暂停", "其他软件获得焦点时也暂停渲染",
            Rows.Toggle(w.Draft!.GetBool("pauseOnFocus"), v => { w.Draft!.Set("pauseOnFocus", v); w.MarkDirty(); }), "\uE73F")),
    };

    private static Border AccentRow(MainWindow w)
    {
        var preview = new Border
        {
            Width = 22,
            Height = 22,
            CornerRadius = new CornerRadius(4),
            VerticalAlignment = VerticalAlignment.Center
        };
        void Paint(string hex)
        {
            try
            {
                var text = hex.TrimStart('#');
                if (text.Length == 6)
                {
                    var color = Windows.UI.Color.FromArgb(255,
                        Convert.ToByte(text[..2], 16), Convert.ToByte(text[2..4], 16), Convert.ToByte(text[4..6], 16));
                    preview.Background = new SolidColorBrush(color);
                    return;
                }
            }
            catch { }
            preview.Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        }
        var box = Rows.Text(w.Draft!.GetString("accent"), "#4F8EF7", v =>
        {
            w.Draft!.Set("accent", v.Trim());
            w.MarkDirty();
            Paint(v.Trim());
        }, 110);
        Paint(w.Draft!.GetString("accent"));
        return Rows.Row("强调色", "十六进制颜色 如 #4F8EF7", Rows.Buttons(preview, box), "\uE2B1");
    }

    private static Border FontRow(MainWindow w) => Rows.Row("字体", "桌面文字字体",
        Rows.Combo(new[]
        {
            ("sans", "系统无衬线"), ("serif", "宋体"), ("kai", "楷体"),
            ("mono", "等宽"), ("rounded", "圆体"), ("custom", "自定义")
        }, w.Draft!.GetString("font", "sans"), v => { w.Draft!.Set("font", v); w.MarkDirty(); }), "\uE8D2");

    // ---- 歌词 ----

    private static JsonObject LyricsOf(MainWindow w) => w.Draft!.GetObject("lyrics");

    private static readonly RowDef[] Lyrics =
    {
        new("独立歌词窗口", "lyrics independent 独立 窗口", w => Rows.Row("独立歌词窗口", "歌词单独成窗 不占用组件位置",
            Rows.Toggle(ConfigDraft.Flag(LyricsOf(w)["independent"], true), v => { LyricsOf(w)["independent"] = v; w.MarkDirty(); }), "\uE8D6")),
        new("氛围模式", "ambient 氛围 沉浸", w => Rows.Row("氛围模式", "无歌词时显示氛围画面",
            Rows.Toggle(ConfigDraft.Flag(LyricsOf(w)["ambient"], true), v => { LyricsOf(w)["ambient"] = v; w.MarkDirty(); }), "\uE727")),
        new("双语字幕", "bilingual 翻译 双语", w => Rows.Row("双语字幕", "同时显示原文与翻译",
            Rows.Toggle(ConfigDraft.Flag(LyricsOf(w)["bilingual"], true), v => { LyricsOf(w)["bilingual"] = v; w.MarkDirty(); }), "\uE8C1")),
        new("氛围等待", "ambient seconds 秒", w => Rows.Row("氛围等待", "歌词停顿多少秒后进入氛围",
            Rows.Number(Math.Clamp(ConfigDraft.Number(LyricsOf(w)["ambientSeconds"], 10), 3, 120), 3, 120,
                v => { LyricsOf(w)["ambientSeconds"] = (int)v; w.MarkDirty(); }), "\uE823")),
        new("媒体来源", "media source smtc 来源 播放器", MediaModeRow),
        new("来源关键词", "media apps keyword 关键词 应用", MediaAppsRow),
        new("仅关键词来源", "media only 过滤 仅限", MediaOnlyRow),
    };

    private static JsonObject MediaOf(MainWindow w)
    {
        var lyrics = LyricsOf(w);
        if (lyrics["mediaSource"] is not JsonObject media)
        {
            media = new JsonObject();
            lyrics["mediaSource"] = media;
        }
        return media;
    }

    private static string MediaMode(MainWindow w)
    {
        var mode = ConfigDraft.Text(MediaOf(w)["mode"], "auto");
        return mode is "playing" or "keyword" or "priority" ? (mode == "priority" ? "keyword" : mode) : "auto";
    }

    private static Border MediaModeRow(MainWindow w) => Rows.Row("媒体来源", "自动选择 / 只取正在播放 / 按关键词匹配",
        Rows.Combo(new[] { ("auto", "自动"), ("playing", "正在播放"), ("keyword", "按关键词") },
            MediaMode(w), v => { MediaOf(w)["mode"] = v; w.MarkDirty(); }, 132), "\uE93D");

    private static Border MediaAppsRow(MainWindow w)
    {
        var apps = MediaOf(w)["apps"] as JsonArray ?? new JsonArray();
        var box = new TextBox
        {
            Text = string.Join(", ", apps.Select(a => ConfigDraft.Text(a)).Where(s => s.Length > 0)),
            PlaceholderText = "如 网易云, QQ音乐",
            Width = 260,
            FontSize = 12,
            Padding = new Thickness(8, 5, 8, 5),
            MinHeight = 0,
            IsEnabled = MediaMode(w) == "keyword"
        };
        box.TextChanged += (_, _) =>
        {
            var list = new JsonArray();
            foreach (var part in box.Text.Split(new[] { ',', '，', ';', '；', '\n', '\r' },
                         StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                if (!list.Any(n => string.Equals(ConfigDraft.Text(n), part, StringComparison.OrdinalIgnoreCase)))
                    list.Add(part);
            }
            MediaOf(w)["apps"] = list;
            w.MarkDirty();
        };
        return Rows.Row("来源关键词", "媒体来源选 按关键词 时生效 逗号分隔", box, "\uE71C");
    }

    private static Border MediaOnlyRow(MainWindow w) => Rows.Row("仅关键词来源", "忽略不匹配关键词的播放器",
        new ToggleSwitch
        {
            IsOn = ConfigDraft.Flag(MediaOf(w)["only"]) && MediaMode(w) == "keyword",
            IsEnabled = MediaMode(w) == "keyword",
            OnContent = null,
            OffContent = null,
            MinWidth = 0,
            Width = 44
        }.With(t => t.Toggled += (_, _) => { MediaOf(w)["only"] = t.IsOn; w.MarkDirty(); }), "\uE71C");

    // ---- 搜索 ----

    public static StackPanel BuildSearch(MainWindow w)
    {
        var panel = new StackPanel();
        var search = w.Draft!.GetObject("search");
        var engines = search["engines"] as JsonArray ?? new JsonArray();
        search["engines"] = engines;

        panel.Children.Add(Rows.Header("默认引擎"));
        var options = engines.OfType<JsonObject>()
            .Select(e => (ConfigDraft.Text(e["key"]), ConfigDraft.Text(e["name"], ConfigDraft.Text(e["key"]))))
            .Where(e => e.Item1.Length > 0)
            .ToArray();
        if (options.Length == 0) options = new[] { ("bing", "必应") };
        panel.Children.Add(Rows.Row("默认搜索引擎", "桌面搜索框使用的引擎",
            Rows.Combo(options, ConfigDraft.Text(search["engine"], "bing"),
                v => { search["engine"] = v; w.MarkDirty(); }), "\uE721"));

        panel.Children.Add(Rows.Header("引擎列表"));
        var list = new StackPanel();
        panel.Children.Add(list);

        void Rebuild()
        {
            list.Children.Clear();
            foreach (var engine in engines.OfType<JsonObject>().ToList())
                list.Children.Add(EngineRow(w, engine, engines, Rebuild));
            if (engines.Count == 0)
                list.Children.Add(Rows.Muted("没有引擎 点下方 添加引擎"));
        }
        Rebuild();

        var add = Rows.ActionButton("添加引擎", () =>
        {
            engines.Add(new JsonObject { ["name"] = "新引擎", ["key"] = $"engine-{engines.Count + 1}", ["url"] = "https://example.com/search?q={q}" });
            w.MarkDirty();
            Rebuild();
        });
        add.Margin = new Thickness(2, 8, 0, 0);
        add.HorizontalAlignment = HorizontalAlignment.Left;
        panel.Children.Add(add);
        panel.Children.Add(Rows.Muted("URL 中的 {q} 会替换为搜索词"));
        return panel;
    }

    private static Border EngineRow(MainWindow w, JsonObject engine, JsonArray engines, Action rebuild)
    {
        var grid = new Grid { ColumnSpacing = 8 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(90) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var name = Rows.Text(ConfigDraft.Text(engine["name"]), "名称", v => { engine["name"] = v.Trim(); w.MarkDirty(); }, double.NaN);
        name.HorizontalAlignment = HorizontalAlignment.Stretch;
        grid.Children.Add(name);

        var key = Rows.Text(ConfigDraft.Text(engine["key"]), "key", v => { engine["key"] = v.Trim(); w.MarkDirty(); }, double.NaN);
        key.HorizontalAlignment = HorizontalAlignment.Stretch;
        Grid.SetColumn(key, 1);
        grid.Children.Add(key);

        var url = Rows.Text(ConfigDraft.Text(engine["url"]), "https://…{q}", v => { engine["url"] = v.Trim(); w.MarkDirty(); }, double.NaN);
        url.HorizontalAlignment = HorizontalAlignment.Stretch;
        Grid.SetColumn(url, 2);
        grid.Children.Add(url);

        var delete = Rows.IconButton("\uE74D", "删除引擎", () => { engines.Remove(engine); w.MarkDirty(); rebuild(); });
        Grid.SetColumn(delete, 3);
        grid.Children.Add(delete);

        return new Border
        {
            Child = grid,
            Padding = new Thickness(2, 5, 2, 5),
            BorderThickness = new Thickness(0, 0, 0, 1),
            BorderBrush = (Brush)Application.Current.Resources["DividerStrokeColorDefaultBrush"]
        };
    }

    // ---- 高级 / 数据 / 关于 ----

    private static readonly RowDef[] Advanced =
    {
        new("配置目录", "config folder path 目录 路径 打开", ConfigPathRow),
        new("导出配置", "export backup 导出 备份", w => Rows.Row("导出配置", "把当前配置保存为 JSON 文件",
            Rows.ActionButton("导出…", async () => await ExportAsync(w)), "\uEDE1")),
        new("导入配置", "import restore 导入 恢复", w => Rows.Row("导入配置", "从 JSON 文件恢复 会覆盖现有配置",
            Rows.ActionButton("导入…", async () => await ImportAsync(w)), "\uE8B5")),
        new("配置 JSON", "json preview 预览 源码", JsonRow),
        new("旧版设置", "legacy webview 旧版 兼容", w => Rows.Row("旧版设置", "打开旧版 WebView 设置界面",
            Rows.ActionButton("打开", () => w.OpenLegacySettings()), "\uE774")),
        new("退出桌面宿主", "exit quit 退出 关闭", w => Rows.Row("退出桌面宿主", "桌面组件会消失 直到下次启动",
            Rows.ActionButton("退出…", async () =>
            {
                if (!await w.ConfirmAsync("退出桌面宿主", "桌面组件会消失 直到下次启动 确定继续吗", "退出")) return;
                await w.HostActionAsync("/app/exit", "已请求退出桌面宿主");
            }), "\uE7E8")),
        new("关于", "about version github 版本 开源", AboutRow),
    };

    private static Border ConfigPathRow(MainWindow w)
    {
        var path = string.IsNullOrWhiteSpace(w.Draft!.RootPath) ? App.ConfigRoot : w.Draft!.RootPath;
        var text = new TextBlock
        {
            Text = path,
            FontSize = 11,
            Opacity = 0.6,
            MaxWidth = 320,
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center
        };
        var open = Rows.ActionButton("打开目录", async () => await w.HostActionAsync("/config/reveal", "已打开配置目录"));
        return Rows.Row("配置目录", "main.json 所在位置", Rows.Buttons(text, open), "\uE838");
    }

    private static Border JsonRow(MainWindow w)
    {
        var box = new TextBox
        {
            Text = w.Draft!.Root.ToJsonString(ConfigDraft.PrettyJson),
            IsReadOnly = true,
            AcceptsReturn = true,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
            FontSize = 11,
            Height = 280,
            HorizontalAlignment = HorizontalAlignment.Stretch
        };
        var expander = new Expander
        {
            Header = "查看配置 JSON (含未保存修改)",
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Content = box,
            MinWidth = 520
        };
        return Rows.Row("配置 JSON", "只读预览当前草稿", expander, "\uE943");
    }

    private static Border AboutRow(MainWindow w)
    {
        var version = new TextBlock { FontSize = 12, Opacity = 0.7, VerticalAlignment = VerticalAlignment.Center };
        _ = Task.Run(async () =>
        {
            var text = "v" + await App.GetVersionAsync();
            w.DispatcherQueue.TryEnqueue(() => version.Text = text);
        });
        var github = Rows.ActionButton("GitHub", async () =>
            await Windows.System.Launcher.LaunchUriAsync(new Uri("https://github.com/Heartestrella/Ohmydesk")));
        return Rows.Row("Ohmydesk", "开源桌面起始页", Rows.Buttons(version, github), "\uE946");
    }

    public static async Task ExportAsync(MainWindow w)
    {
        try
        {
            var picker = new FileSavePicker
            {
                SuggestedStartLocation = PickerLocationId.DocumentsLibrary,
                SuggestedFileName = "ohmydesk-config"
            };
            picker.FileTypeChoices.Add("JSON 配置", new List<string> { ".json" });
            WinRT.Interop.InitializeWithWindow.Initialize(
                picker, WinRT.Interop.WindowNative.GetWindowHandle(w));
            var file = await picker.PickSaveFileAsync();
            if (file is null) return;
            await FileIO.WriteTextAsync(file, w.Draft!.Root.ToJsonString(ConfigDraft.PrettyJson));
            w.Notify("配置已导出 " + file.Path, InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            w.Notify("导出失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    public static async Task ImportAsync(MainWindow w)
    {
        try
        {
            var picker = new FileOpenPicker
            {
                SuggestedStartLocation = PickerLocationId.DocumentsLibrary,
                ViewMode = PickerViewMode.List
            };
            picker.FileTypeFilter.Add(".json");
            WinRT.Interop.InitializeWithWindow.Initialize(
                picker, WinRT.Interop.WindowNative.GetWindowHandle(w));
            var file = await picker.PickSingleFileAsync();
            if (file is null) return;

            var root = JsonNode.Parse(await FileIO.ReadTextAsync(file)) as JsonObject
                ?? throw new InvalidOperationException("配置文件必须是 JSON 对象");
            if (!await w.ConfirmAsync("导入配置", "导入会覆盖当前所有页面 组件和设置 确定继续吗", "导入")) return;

            var draft = ConfigDraft.FromRoot(root, w.Draft!.RootPath);
            var reloaded = await App.SaveConfigAsync(draft);
            w.ClearDirty();
            w.RebuildCurrent();
            w.Notify(reloaded ? "配置已导入并应用" : "配置已导入 但桌面重载失败",
                reloaded ? InfoBarSeverity.Success : InfoBarSeverity.Warning);
        }
        catch (Exception ex)
        {
            w.Notify("导入失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    // ---- 分区构建与搜索目录 ----

    public static StackPanel Build(MainWindow w, string key) => key switch
    {
        "general" => BuildRows(w, General, "桌面"),
        "appearance" => BuildRows(w, Appearance, "外观与行为"),
        "pages" => PagesSection.Build(w),
        "widgets" => WidgetsSection.Build(w),
        // 插件页走 MainWindow.ImmersiveHost（自带双栏独立滚动），这里只作兜底。
        "plugins" => BuildRows(w, General, "桌面"),
        "lyrics" => BuildRows(w, Lyrics, "桌面歌词"),
        "search" => BuildSearch(w),
        "advanced" => BuildRows(w, Advanced, "数据与维护"),
        _ => BuildRows(w, General, "桌面"),
    };

    private static StackPanel BuildRows(MainWindow w, RowDef[] defs, string header)
    {
        var panel = new StackPanel();
        panel.Children.Add(Rows.Header(header));
        foreach (var def in defs) panel.Children.Add(def.Build(w));
        return panel;
    }

    public static IReadOnlyList<SearchEntry> Catalog { get; } = BuildCatalog();

    private static IReadOnlyList<SearchEntry> BuildCatalog()
    {
        var list = new List<SearchEntry>();
        void Add(string section, RowDef[] defs)
        {
            var label = Nav.First(n => n.Key == section).Label;
            list.AddRange(defs.Select(d => new SearchEntry(section, label, d.Title, d.Keywords, w => d.Build(w))));
        }
        Add("general", General);
        Add("appearance", Appearance);
        Add("lyrics", Lyrics);
        Add("advanced", Advanced);

        list.Add(new SearchEntry("search", "搜索", "搜索引擎", "engine 引擎 默认 bing baidu google",
            w => BuildSearch(w)));
        list.Add(new SearchEntry("pages", "页面", "页面管理", "page 页面 新建 排序 侧栏",
            w => NavJump(w, "pages", "页面管理", "新建 排序 改名 删除页面")));
        list.Add(new SearchEntry("widgets", "组件", "组件管理", "widget 组件 天气 书签 闹钟 添加",
            w => NavJump(w, "widgets", "组件管理", "添加 编辑 排序桌面组件")));
        list.Add(new SearchEntry("plugins", "插件", "插件管理", "plugin 插件 安装 目录 js",
            w => NavJump(w, "plugins", "插件管理", "安装 停用 删除 JS 插件")));
        return list;
    }

    private static Border NavJump(MainWindow w, string key, string title, string desc)
        => Rows.Row(title, desc, Rows.ActionButton("前往", () => w.NavigateTo(key)), "\uE72A");
}

internal static class Fluent
{
    public static T With<T>(this T element, Action<T> configure)
    {
        configure(element);
        return element;
    }
}
