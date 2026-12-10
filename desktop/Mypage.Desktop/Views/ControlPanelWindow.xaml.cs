using System.Windows;
using MessageBox = System.Windows.MessageBox;
using Mypage.Desktop.Hosting;

namespace Mypage.Desktop.Views;

public partial class ControlPanelWindow : Window
{
    private readonly NativeHostService _host;

    public ControlPanelWindow(NativeHostService host)
    {
        _host = host;
        InitializeComponent();
        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            var environment = await WebViewEnvironment.GetAsync();
            await View.EnsureCoreWebView2Async(environment);
            var core = View.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = true;
            await WebViewHostSetup.PrepareAsync(core, _host);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(_host.BuildBootstrapScript(false, transparent: false, settingsWindow: true));
            View.Source = new Uri(WebViewHostSetup.IndexUrl + "#edit");
        }
        catch (Exception ex)
        {
            MessageBox.Show($"控制台 WebView2 初始化失败 {ex.Message}", "Mypage Desktop",
                MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    protected override void OnClosed(EventArgs e)
    {
        try { View.Dispose(); } catch { }
        base.OnClosed(e);
    }
}
