using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Ohmydesk.Settings.Services;

namespace Ohmydesk.Settings.Pages;

public sealed partial class AppearancePage : Page
{
    public AppearancePage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            var draft = await App.LoadConfigAsync();

            TitleBox.Text = draft.GetString("title");
            SubtitleBox.Text = draft.GetString("subtitle");
            AccentBox.Text = draft.GetString("accent");
            SelectTag(ThemeBox, draft.GetString("theme", "auto"));
            SelectTag(MotionBox, draft.GetString("motion", "full"));
            SelectTag(FontBox, draft.GetString("font", "sans"));
            SelectTag(SkinBox, draft.GetString("skin", "zcode"));
            FontCustomBox.Text = draft.GetString("fontCustom");
            FontCustomPanel.Visibility = SelectedTag(FontBox, "sans") == "custom"
                ? Visibility.Visible
                : Visibility.Collapsed;

            FontSizeSlider.Value = Math.Clamp(draft.GetInt("fontSize", 14), 12, 18);
            ColumnsSlider.Value = Math.Clamp(draft.GetInt("columns", 4), 2, 8);
            OpacitySlider.Value = Math.Clamp(draft.GetDouble("componentOpacity", 1), 0.2, 1);
            TaskbarSlider.Value = Math.Clamp(draft.GetInt("taskbarInset", 0), 0, 120);
            FreeLayoutSwitch.IsOn = draft.GetString("layoutMode", "grid") == "free";
            DesktopGlassSwitch.IsOn = draft.GetBool("desktopGlass", false);
            IdleFadeSwitch.IsOn = draft.GetBool("idleFade", true);
            IdleSecondsSlider.Value = Math.Clamp(draft.GetInt("idleSeconds", 60), 5, 3600);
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
            draft.Set("title", TitleBox.Text.Trim());
            draft.Set("subtitle", SubtitleBox.Text.Trim());
            draft.Set("theme", SelectedTag(ThemeBox, "auto"));
            draft.Set("accent", AccentBox.Text.Trim());
            draft.Set("font", SelectedTag(FontBox, "sans"));
            draft.Set("fontCustom", FontCustomBox.Text.Trim());
            draft.Set("fontSize", (int)FontSizeSlider.Value);
            draft.Set("skin", SelectedTag(SkinBox, "zcode"));
            draft.Set("motion", SelectedTag(MotionBox, "full"));
            draft.Set("columns", (int)ColumnsSlider.Value);
            draft.Set("layoutMode", FreeLayoutSwitch.IsOn ? "free" : "grid");
            draft.Set("desktopGlass", DesktopGlassSwitch.IsOn);
            draft.Set("componentOpacity", Math.Round(OpacitySlider.Value, 2));
            draft.Set("taskbarInset", (int)TaskbarSlider.Value);
            draft.Set("idleFade", IdleFadeSwitch.IsOn);
            draft.Set("idleSeconds", (int)IdleSecondsSlider.Value);

            await App.SaveConfigAsync(draft);
            ShowMessage("外观设置已保存 桌面组件已重载", InfoBarSeverity.Success);
            await ReloadAsync();
        }
        catch (Exception ex)
        {
            ShowMessage("保存失败 " + ex.Message, InfoBarSeverity.Error);
        }
    }

    private void FontBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (FontCustomPanel is null) return;
        FontCustomPanel.Visibility = SelectedTag(FontBox, "sans") == "custom"
            ? Visibility.Visible
            : Visibility.Collapsed;
    }

    private void FontSizeSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (FontSizeValue is not null) FontSizeValue.Text = ((int)e.NewValue).ToString();
    }

    private void ColumnsSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (ColumnsValue is not null) ColumnsValue.Text = ((int)e.NewValue).ToString();
    }

    private void OpacitySlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (OpacityValue is not null) OpacityValue.Text = $"{Math.Round(e.NewValue * 100)}%";
    }

    private void TaskbarSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (TaskbarValue is not null)
            TaskbarValue.Text = (int)e.NewValue == 0 ? "自动" : $"{(int)e.NewValue} px";
    }

    private void IdleSecondsSlider_ValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (IdleSecondsValue is not null) IdleSecondsValue.Text = $"{(int)e.NewValue} 秒";
    }

    private void ShowMessage(string text, InfoBarSeverity severity)
    {
        MessageBar.Title = UiText.Clean(text);
        MessageBar.Severity = severity;
        MessageBar.IsOpen = true;
    }

    private static string SelectedTag(ComboBox box, string fallback)
        => box.SelectedItem is ComboBoxItem item ? item.Tag?.ToString() ?? fallback : fallback;

    private static void SelectTag(ComboBox box, string tag)
    {
        for (var i = 0; i < box.Items.Count; i++)
        {
            if (box.Items[i] is ComboBoxItem item &&
                string.Equals(item.Tag?.ToString(), tag, StringComparison.OrdinalIgnoreCase))
            {
                box.SelectedIndex = i;
                return;
            }
        }

        box.SelectedIndex = 0;
    }
}
