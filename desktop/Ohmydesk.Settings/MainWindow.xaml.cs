using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Windowing;
using Microsoft.UI.Input;
using Ohmydesk.Settings.Services;
using Ohmydesk.Settings.Ui;
using Windows.Graphics;
using Windows.System;

namespace Ohmydesk.Settings;

public sealed partial class MainWindow : Window
{
    private readonly Dictionary<string, ToggleButton> _chips = new();
    private string _current = "general";
    private bool _dirty;
    private bool _connected;
    private bool _allowClose;
    private Microsoft.UI.Dispatching.DispatcherQueueTimer? _messageTimer;

    public ConfigDraft? Draft => App.Config;

    public MainWindow()
    {
        InitializeComponent();
        ExtendsContentIntoTitleBar = true;
        // 顶栏整条可拖动，仅中央控件组穿透接收点击（非客户区精确划分）。
        TitleBarRow.SizeChanged += (_, _) => UpdateTitleBarRegions();
        TopCluster.SizeChanged += (_, _) => UpdateTitleBarRegions();
        Root.Loaded += (_, _) =>
        {
            UpdateTitleBarRegions();
            if (Root.XamlRoot != null) Root.XamlRoot.Changed += (_, _) => UpdateTitleBarRegions();
        };

        if (Environment.GetEnvironmentVariable("OHMYDESK_SETTINGS_PREVIEW") == "1")
            AppWindow.Title = "Ohmydesk 设置 · 新版预览";

        try { SystemBackdrop = new MicaBackdrop(); }
        catch { /* 老系统或远程桌面没有 Mica 时保持普通窗口背景 */ }

        var width = 1180;
        var height = 820;
        try
        {
            var area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary);
            width = Math.Min(width, Math.Max(960, area.WorkArea.Width - 80));
            height = Math.Min(height, Math.Max(660, area.WorkArea.Height - 80));
            AppWindow.Resize(new SizeInt32(width, height));
            AppWindow.Move(new PointInt32(
                area.WorkArea.X + (area.WorkArea.Width - width) / 2,
                area.WorkArea.Y + (area.WorkArea.Height - height) / 2));
        }
        catch
        {
            AppWindow.Resize(new SizeInt32(width, height));
        }

        Root.KeyboardAccelerators.Add(new KeyboardAccelerator
        {
            Modifiers = VirtualKeyModifiers.Control,
            Key = VirtualKey.S
        }.With(a => a.Invoked += async (_, args) => { args.Handled = true; await SaveNowAsync(); }));
        Root.KeyboardAccelerators.Add(new KeyboardAccelerator
        {
            Modifiers = VirtualKeyModifiers.Control,
            Key = VirtualKey.F
        }.With(a => a.Invoked += (_, args) => { args.Handled = true; SearchInput.Focus(FocusState.Programmatic); }));

        AppWindow.Closing += AppWindow_Closing;
        Scroller.SizeChanged += (_, _) => UpdateBodyWidth();
        Activated += OnFirstActivated;
    }

    private async void OnFirstActivated(object sender, WindowActivatedEventArgs args)
    {
        if (args.WindowActivationState == WindowActivationState.Deactivated) return;
        Activated -= OnFirstActivated;
        await ConnectAsync();
    }

    private async void RetryButton_Click(object sender, RoutedEventArgs e)
    {
        RetryButton.Visibility = Visibility.Collapsed;
        StartupErrorText.Visibility = Visibility.Collapsed;
        StartupRing.IsActive = true;
        StartupRing.Visibility = Visibility.Visible;
        LoadingText.Text = "正在连接桌面宿主";
        await ConnectAsync();
    }

    private async Task ConnectAsync()
    {
        var connected = false;
        try { connected = await HostProcess.EnsureRunningAsync(); }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); }

        if (!connected)
        {
            StartupRing.IsActive = false;
            StartupRing.Visibility = Visibility.Collapsed;
            LoadingText.Text = "无法连接桌面宿主";
            StartupErrorText.Visibility = Visibility.Visible;
            RetryButton.Visibility = Visibility.Visible;
            HostDot.Fill = new SolidColorBrush(Microsoft.UI.Colors.IndianRed);
            HostText.Text = "未连接";
            return;
        }

        try
        {
            await App.LoadConfigAsync();
        }
        catch (Exception ex)
        {
            StartupRing.IsActive = false;
            LoadingText.Text = "读取配置失败 " + ex.Message;
            StartupErrorText.Visibility = Visibility.Visible;
            RetryButton.Visibility = Visibility.Visible;
            return;
        }

        _connected = true;
        HostDot.Fill = new SolidColorBrush(Microsoft.UI.Colors.SeaGreen);
        HostText.Text = "已连接";
        StartupOverlay.Visibility = Visibility.Collapsed;
        BuildNav();
        NavigateTo("general");
    }

    private void BuildNav()
    {
        NavBar.Children.Clear();
        _chips.Clear();
        foreach (var (key, label, glyph) in Sections.Nav)
        {
            var chip = new ToggleButton
            {
                Content = new StackPanel
                {
                    Orientation = Orientation.Horizontal,
                    Spacing = 6,
                    Children =
                    {
                        new FontIcon { Glyph = glyph, FontSize = 12, VerticalAlignment = VerticalAlignment.Center },
                        new TextBlock { Text = label, FontSize = 12, VerticalAlignment = VerticalAlignment.Center }
                    }
                },
                Padding = new Thickness(10, 5, 10, 5),
                CornerRadius = new CornerRadius(5),
                Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent),
                BorderThickness = new Thickness(0)
            };
            chip.Click += (_, _) =>
            {
                SearchInput.Text = "";
                NavigateTo(key);
            };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(chip, label);
            _chips[key] = chip;
            NavBar.Children.Add(chip);
        }
    }

    public void NavigateTo(string key)
    {
        if (!_connected || Draft is null) return;
        _current = key;
        foreach (var (name, chip) in _chips)
            chip.IsChecked = name == key;
        Body.Children.Clear();
        ImmersiveHost.Children.Clear();
        // 插件页是沉浸式双栏：两栏各自滚动，外层不再套 ScrollViewer。
        if (key == "plugins")
        {
            Scroller.Visibility = Visibility.Collapsed;
            ImmersiveHost.Visibility = Visibility.Visible;
            ImmersiveHost.Children.Add(PluginsSection.Build(this));
        }
        else
        {
            ImmersiveHost.Visibility = Visibility.Collapsed;
            Scroller.Visibility = Visibility.Visible;
            Body.Children.Add(Sections.Build(this, key));
            Scroller.ChangeView(null, 0, null);
        }
        UpdateBodyWidth();
    }

    private void UpdateBodyWidth()
    {
        if (Scroller.Visibility != Visibility.Visible) return;
        // ScrollViewer 对 Stretch+MaxWidth 内容的居中测量不可靠，
        // 这里按视口宽度显式给定内容宽度，保证行控件不被裁切。
        var width = Scroller.ViewportWidth - 48;
        if (width > 240) Body.Width = Math.Min(width, 920);
    }

    /// <summary>供分区布局读取内容视口尺寸（插件页双栏独立滚动用）。</summary>
    public ScrollViewer BodyScroller => Scroller;

    /// <summary>把顶栏整条设为拖动区，仅中央控件组穿透接收点击。</summary>
    private void UpdateTitleBarRegions()
    {
        if (Root.XamlRoot == null || TitleBarRow.ActualWidth <= 0) return;
        var scale = Root.XamlRoot.RasterizationScale;

        RectInt32 RectOf(FrameworkElement el)
        {
            var p = el.TransformToVisual(Root).TransformPoint(new Windows.Foundation.Point(0, 0));
            return new RectInt32(
                (int)Math.Round(p.X * scale), (int)Math.Round(p.Y * scale),
                (int)Math.Round(el.ActualWidth * scale), (int)Math.Round(el.ActualHeight * scale));
        }

        var row = RectOf(TitleBarRow);
        var cluster = RectOf(TopCluster);
        var leftWidth = Math.Max(0, cluster.X - row.X);
        var rightX = cluster.X + cluster.Width;
        var rightWidth = Math.Max(0, row.X + row.Width - rightX);

        var source = InputNonClientPointerSource.GetForWindowId(AppWindow.Id);
        source.SetRegionRects(NonClientRegionKind.Caption, new[]
        {
            new RectInt32(row.X, row.Y, leftWidth, row.Height),
            new RectInt32(rightX, row.Y, rightWidth, row.Height)
        });
        source.SetRegionRects(NonClientRegionKind.Passthrough, new[] { cluster });
    }

    public void RebuildCurrent()
    {
        if (SearchInput.Text.Trim().Length > 0) ShowSearchResults(SearchInput.Text.Trim());
        else NavigateTo(_current);
    }

    // ---- 全局搜索 ----

    private void SearchInput_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (!_connected) return;
        var query = SearchInput.Text.Trim();
        if (query.Length == 0) NavigateTo(_current);
        else ShowSearchResults(query);
    }

    private void ShowSearchResults(string query)
    {
        foreach (var chip in _chips.Values) chip.IsChecked = false;
        ImmersiveHost.Children.Clear();
        ImmersiveHost.Visibility = Visibility.Collapsed;
        Scroller.Visibility = Visibility.Visible;
        Body.Children.Clear();

        var hits = Sections.Catalog
            .Where(entry =>
                entry.Title.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                entry.Keywords.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                entry.SectionLabel.Contains(query, StringComparison.OrdinalIgnoreCase))
            .ToList();

        if (hits.Count == 0)
        {
            Body.Children.Add(Rows.Muted($"没有匹配 {query} 的设置"));
            return;
        }

        foreach (var group in hits.GroupBy(h => h.Section))
        {
            Body.Children.Add(Rows.Header(group.First().SectionLabel));
            foreach (var entry in group)
                Body.Children.Add(entry.Build(this));
        }
    }

    // ---- 草稿与保存 ----

    public void MarkDirty()
    {
        if (_dirty) return;
        _dirty = true;
        SaveButton.Content = "保存并应用 ●";
        SaveButton.IsEnabled = true;
        SaveButton.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
    }

    public void ClearDirty()
    {
        _dirty = false;
        SaveButton.Content = "已保存";
        SaveButton.IsEnabled = false;
        SaveButton.Style = (Style)Application.Current.Resources["DefaultButtonStyle"];
    }

    private async void SaveButton_Click(object sender, RoutedEventArgs e) => await SaveNowAsync();

    public async Task SaveNowAsync()
    {
        if (!_dirty || Draft is null) return;
        var error = Validate(Draft);
        if (error is not null)
        {
            Notify(error, InfoBarSeverity.Error);
            return;
        }

        SaveButton.IsEnabled = false;
        try
        {
            var reloaded = await App.SaveConfigAsync(Draft);
            ClearDirty();
            RebuildCurrent();
            Notify(reloaded ? "已保存并应用" : "已保存 但桌面重载失败",
                reloaded ? InfoBarSeverity.Success : InfoBarSeverity.Warning);
        }
        catch (Exception ex)
        {
            SaveButton.IsEnabled = true;
            Notify("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private static string? Validate(ConfigDraft draft)
    {
        var accent = draft.GetString("accent").Trim();
        if (accent.Length > 0)
        {
            var hex = accent.TrimStart('#');
            if (hex.Length != 6 || hex.Any(c => !Uri.IsHexDigit(c)))
                return "强调色需要 #RRGGBB 格式";
        }

        if (draft.Root["search"] is JsonObject search && search["engines"] is JsonArray engines)
        {
            if (engines.Count == 0) return "至少保留一个搜索引擎";
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var node in engines.OfType<JsonObject>())
            {
                var name = ConfigDraft.Text(node["name"]);
                var key = ConfigDraft.Text(node["key"]);
                var url = ConfigDraft.Text(node["url"]);
                if (name.Length == 0 || key.Length == 0 || url.Length == 0)
                    return "搜索引擎的名称 key URL 都不能为空";
                if (!keys.Add(key)) return $"搜索引擎 key 重复: {key}";
            }
        }
        return null;
    }

    // ---- 宿主操作 / 对话框 / 提示 ----

    public async Task HostActionAsync(string path, string successMessage)
    {
        try
        {
            var result = await App.Host.PostJsonAsync(path);
            if (ConfigDraft.Flag(result["ok"]))
                Notify(successMessage, InfoBarSeverity.Success);
            else
                Notify(ConfigDraft.Text(result["error"], "操作失败"), InfoBarSeverity.Error);
        }
        catch (Exception ex)
        {
            Notify("操作失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    public async Task<bool> ConfirmAsync(string title, string content, string primary)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = Content.XamlRoot,
            Title = title,
            Content = content,
            PrimaryButtonText = primary,
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Close
        };
        return await dialog.ShowAsync() == ContentDialogResult.Primary;
    }

    public void OpenLegacySettings() => LegacySettingsWindow.Open();

    public void Notify(string text, InfoBarSeverity severity)
    {
        MessageBar.Message = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;

        _messageTimer ??= DispatcherQueue.CreateTimer().With(t =>
        {
            t.Interval = TimeSpan.FromSeconds(4);
            t.IsRepeating = false;
            t.Tick += (_, _) => MessageBar.IsOpen = false;
        });
        _messageTimer.Stop();
        _messageTimer.Start();
    }

    // ---- 关闭前守卫 ----

    private async void AppWindow_Closing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        if (!_dirty || _allowClose) return;
        args.Cancel = true;

        var dialog = new ContentDialog
        {
            XamlRoot = Content.XamlRoot,
            Title = "有未保存的修改",
            Content = "保存后关闭 还是放弃本次修改",
            PrimaryButtonText = "保存并关闭",
            SecondaryButtonText = "放弃修改",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        var choice = await dialog.ShowAsync();
        if (choice == ContentDialogResult.Primary)
        {
            await SaveNowAsync();
            if (_dirty) return; // 保存失败 留在窗口
        }
        else if (choice != ContentDialogResult.Secondary)
        {
            return;
        }
        _allowClose = true;
        Close();
    }
}
