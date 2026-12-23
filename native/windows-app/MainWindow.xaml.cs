using Microsoft.Web.WebView2.Core;
using System;
using System.IO;
using System.Windows;

namespace AKSale.Native.Windows;

public partial class MainWindow : Window
{
    private const string VirtualHost = "rmaynah102-afk.github.io";
    private const string AppUrl = "https://rmaynah102-afk.github.io/Ak-online-sales/v2/index.html";
    private bool _started;

    public MainWindow()
    {
        InitializeComponent();
    }

    private async void Window_Loaded(object sender, RoutedEventArgs e)
    {
        if (_started) return;
        _started = true;

        try
        {
            var contentRoot = Path.Combine(AppContext.BaseDirectory, "PosApp");
            var appIndex = Path.Combine(contentRoot, "Ak-online-sales", "v2", "index.html");
            if (!File.Exists(appIndex))
                throw new FileNotFoundException("Bundled AAK POS web application was not found.", appIndex);

            var userData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "AAK POS",
                "WebView2");
            Directory.CreateDirectory(userData);

            var environment = await CoreWebView2Environment.CreateAsync(null, userData);
            await PosView.EnsureCoreWebView2Async(environment);
            var core = PosView.CoreWebView2;

            // Use the app's existing HTTPS origin so Firebase OAuth and Worker CORS
            // remain consistent across Android, Windows and browser sessions.
            core.SetVirtualHostNameToFolderMapping(
                VirtualHost,
                contentRoot,
                CoreWebView2HostResourceAccessKind.Allow);

            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = true;
            core.Settings.IsZoomControlEnabled = true;
            core.Settings.IsPrintEnabled = true;

            core.PermissionRequested += (_, args) =>
            {
                args.State = args.PermissionKind == CoreWebView2PermissionKind.Camera
                    ? CoreWebView2PermissionState.Allow
                    : CoreWebView2PermissionState.Deny;
            };

            core.NavigationCompleted += (_, args) =>
            {
                if (args.IsSuccess)
                {
                    LoadingPanel.Visibility = Visibility.Collapsed;
                }
                else
                {
                    StatusText.Text = "AAK POS ကို ဖွင့်မရပါ။ App ဖိုင်များနှင့် Internet ကို စစ်ဆေးပါ။";
                    LoadingPanel.Visibility = Visibility.Visible;
                }
            };

            PosView.Source = new Uri(AppUrl);
        }
        catch (Exception ex)
        {
            StatusText.Text = "AAK POS မဖွင့်နိုင်ပါ။ Microsoft Edge WebView2 Runtime တပ်ဆင်ထားကြောင်းနှင့် App ဖိုင်များ ပြည့်စုံကြောင်း စစ်ပါ။\n" + ex.Message;
            LoadingPanel.Visibility = Visibility.Visible;
        }
    }
}
