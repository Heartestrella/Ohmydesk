using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Ohmydesk.Settings.Services;
using Microsoft.UI.Xaml.Controls.Primitives;

namespace Ohmydesk.Settings.Pages;

public sealed partial class LyricsPage : Page
{
    public LyricsPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            var draft = await App.LoadConfigAsync();
            var lyrics = draft.GetObject("lyrics");

            IndependentSwitch.IsOn = GetBool(lyrics, "independent", true);
            AmbientSwitch.IsOn = GetBool(lyrics, "ambient", true);
            AmbientSecondsSlider.Value = Math.Clamp(GetInt(lyrics, "ambientSeconds", 10), 3, 120);
        }
        catch (Exception ex)
        {
            ShowMessage("读取配置失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private async void Reload_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            var draft = App.Config ?? await App.LoadConfigAsync();
            var lyrics = draft.GetObject("lyrics");
            lyrics["independent"] = IndependentSwitch.IsOn;
            lyrics["ambient"] = AmbientSwitch.IsOn;
            lyrics["ambientSeconds"] = (int)AmbientSecondsSlider.Value;

            await App.SaveConfigAsync(draft);
            ShowMessage("歌词设置已保存 桌面组件已重载", InfoBarSeverity.Success);
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private void AmbientSecondsSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (AmbientSecondsValue is not null) AmbientSecondsValue.Text = $"{(int)e.NewValue} 秒";
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }

    private static bool GetBool(JsonObject obj, string key, bool fallback)
    {
        try { return obj[key]?.GetValue<bool>() ?? fallback; }
        catch { return fallback; }
    }

    private static int GetInt(JsonObject obj, string key, int fallback)
    {
        try { return obj[key]?.GetValue<int>() ?? fallback; }
        catch { return fallback; }
    }
}
