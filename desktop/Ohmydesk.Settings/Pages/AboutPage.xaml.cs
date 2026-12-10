using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Ohmydesk.Settings.Pages;

public sealed partial class AboutPage : Page
{
    public AboutPage()
    {
        InitializeComponent();
        Loaded += async (_, _) => await LoadAsync();
    }

    private async Task LoadAsync()
    {
        VersionText.Text = "版本 " + await App.GetVersionAsync();

        try
        {
            var draft = await App.LoadConfigAsync();
            ConfigPathText.Text = draft.RootPath;
        }
        catch (Exception ex)
        {
            ConfigPathText.Text = "读取失败 " + ex.Message;
        }
    }

    private async void OpenConfig_Click(object sender, RoutedEventArgs e)
    {
        try { await App.Host.PostJsonAsync("/config/reveal"); }
        catch { }
    }

    private async void OpenGitHub_Click(object sender, RoutedEventArgs e)
    {
        await Windows.System.Launcher.LaunchUriAsync(
            new Uri("https://github.com/Heartestrella/Ohmydesk"));
    }
}
