using Microsoft.UI.Xaml;
using Microsoft.Web.WebView2.Core;
using System;
using System.IO;

namespace AKSale.Native.Windows;

public sealed partial class MainWindow : Window
{
    private const string VirtualHost = "rmaynah102-afk.github.io";
    private const string AppUrl = "https://rmaynah102-afk.github.io/Ak-online-sales/v2/index.html";
    private bool _started;

    public MainWindow()
    {
        InitializeComponent();
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        if (_started) return;
        _started = true;

        try
        {
            var contentRoot = Path.Combine(AppContext.BaseDirectory, "PosApp");
            var appIndex = Path.Combine(contentRoot, "Ak-online-sales", "v2", "index.html");
            if (!File.Exists(appIndex))
                throw new FileNotFoundException("Bundled AAK POS web application was not found.", appIndex);

            await PosView.EnsureCoreWebView2Async();
            var core = PosView.CoreWebView2;

            // Serve the bundled POS under its existing HTTPS origin. This keeps
            // Firebase OAuth authorized-domain and Cloudflare CORS behavior aligned
            // with the phone/browser application, without deploying or using paid hosting.
            core.SetVirtualHostNameToFolderMapping(
                VirtualHost,
                contentRoot,
                CoreWebView2HostResourceAccessKind.Allow);

            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = true;
            core.Settings.IsZoomControlEnabled = true;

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
                    StatusText.Text = "AAK POS ကို ဖွင့်မရပါ။ Internet နှင့် bundled app ဖိုင်များကို စစ်ဆေးပါ။";
                    LoadingPanel.Visibility = Visibility.Visible;
                }
            };

            PosView.Source = new Uri(AppUrl);
        }
        catch (Exception ex)
        {
            StatusText.Text = "စနစ်ဖွင့်မရပါ။ Microsoft Edge WebView2 Runtime တပ်ဆင်ထားကြောင်းနှင့် AAK POS ဖိုင်များ ပြည့်စုံကြောင်း စစ်ပါ။\n" + ex.Message;
            LoadingPanel.Visibility = Visibility.Visible;
        }
    }
}
