using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class HomePage : Page
{
    public HomePage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await RefreshAsync();
    }

    private async Task RefreshAsync()
    {
        try
        {
            var health = await App.Host.GetJsonAsync("/health");
            var status = await App.Host.GetJsonAsync("/desktop/status");

            ConnectionDot.Opacity = 1;
            ConnectionText.Text = "桌面宿主已连接";
            VersionText.Text = "版本 " + GetString(health, "version", "未知");
            var layer = GetString(status, "layer", "wallpaper");
            LayerText.Text = "当前层级 " + LayerLabel(layer);
            LayerBox.IsEnabled = true;
            ApplyLayerButton.IsEnabled = true;
            SelectLayer(layer);
            MessageBar.IsOpen = false;
        }
        catch (Exception ex)
        {
            ConnectionDot.Opacity = 0.3;
            ConnectionText.Text = "桌面宿主未连接";
            VersionText.Text = "版本 未知";
            LayerText.Text = "当前层级 未知";
            LayerBox.SelectedIndex = -1;
            LayerBox.IsEnabled = false;
            ApplyLayerButton.IsEnabled = false;
            System.Diagnostics.Debug.WriteLine(ex);
            ShowMessage("无法连接桌面宿主 请确认桌面组件正在运行", InfoBarSeverity.Error);
        }
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await RefreshAsync();

    private async void ApplyLayer_Click(object sender, RoutedEventArgs e)
    {
        if (LayerBox.SelectedItem is not ComboBoxItem item) return;
        var layer = item.Tag?.ToString() ?? "wallpaper";

        await RunAsync(async () =>
        {
            await App.Host.PostJsonAsync("/desktop/layer", $"{{\"layer\":\"{layer}\"}}");
            await Task.Delay(700);
        }, "桌面层级已切换");
    }

    private async void ToggleOverlay_Click(object sender, RoutedEventArgs e)
        => await RunAsync(() => App.Host.PostJsonAsync("/desktop/toggle"), "已切换桌面组件显示");

    private async void ReloadOverlay_Click(object sender, RoutedEventArgs e)
        => await RunAsync(() => App.Host.PostJsonAsync("/desktop/reload"), "桌面组件已重载");

    private async void OpenConfig_Click(object sender, RoutedEventArgs e)
        => await RunAsync(() => App.Host.PostJsonAsync("/config/reveal"), "已打开配置目录");

    private async Task RunAsync(Func<Task> action, string successMessage)
    {
        try
        {
            await action();
            ShowMessage(successMessage, InfoBarSeverity.Success);
            await RefreshAsync();
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine(ex);
            ShowMessage("操作失败 请确认桌面组件正在运行", InfoBarSeverity.Error);
        }
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }

    private void SelectLayer(string layer)
    {
        for (var i = 0; i < LayerBox.Items.Count; i++)
        {
            if (LayerBox.Items[i] is ComboBoxItem item &&
                string.Equals(item.Tag?.ToString(), layer, StringComparison.OrdinalIgnoreCase))
            {
                LayerBox.SelectedIndex = i;
                return;
            }
        }

        LayerBox.SelectedIndex = 0;
    }

    private static string LayerLabel(string layer) => layer switch
    {
        "desktop" => "桌面层",
        "floating" => "悬浮窗",
        _ => "壁纸层"
    };

    private static string GetString(JsonObject obj, string key, string fallback)
    {
        try { return obj[key]?.GetValue<string>() ?? fallback; }
        catch { return fallback; }
    }
}
