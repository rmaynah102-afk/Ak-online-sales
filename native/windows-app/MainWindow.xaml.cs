using Microsoft.Web.WebView2.Core;
using System;
using System.IO;
using System.Net.Sockets;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Win32;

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

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DOC_INFO_1
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string? pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DCB
    {
        public uint DCBlength;
        public uint BaudRate;
        public uint Flags;
        public ushort wReserved;
        public ushort XonLim;
        public ushort XoffLim;
        public byte ByteSize;
        public byte Parity;
        public byte StopBits;
        public byte XonChar;
        public byte XoffChar;
        public byte ErrorChar;
        public byte EofChar;
        public byte EvtChar;
        public ushort wReserved1;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct COMMTIMEOUTS
    {
        public uint ReadIntervalTimeout;
        public uint ReadTotalTimeoutMultiplier;
        public uint ReadTotalTimeoutConstant;
        public uint WriteTotalTimeoutMultiplier;
        public uint WriteTotalTimeoutConstant;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateFile(string fileName, uint desiredAccess, uint shareMode, IntPtr securityAttributes, uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetCommState(IntPtr file, ref DCB dcb);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetCommState(IntPtr file, ref DCB dcb);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetCommTimeouts(IntPtr file, ref COMMTIMEOUTS timeouts);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool WriteFile(IntPtr file, IntPtr bytes, uint count, out uint written, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FlushFileBuffers(IntPtr file);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    private static bool IsWindowsComPort(string name)
    {
        if (!name.StartsWith("COM", StringComparison.OrdinalIgnoreCase)) return false;
        return int.TryParse(name.Substring(3), out var number) && number > 0 && number <= 256;
    }

    private static void SendRawToSerialPort(string portName, int baudRate, byte[] data)
    {
        if (!IsWindowsComPort(portName))
            throw new InvalidOperationException("Bluetooth serial printer must use a Windows COM port such as COM5.");
        if (baudRate is not (9600 or 19200 or 38400 or 57600 or 115200))
            throw new InvalidOperationException("Bluetooth COM baud rate is not supported.");
        var handle = CreateFile("\\\\.\\" + portName.ToUpperInvariant(), 0x40000000, 0, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Bluetooth COM port could not be opened: " + portName);
        try
        {
            var dcb = new DCB { DCBlength = (uint)Marshal.SizeOf<DCB>() };
            if (!GetCommState(handle, ref dcb))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not read Bluetooth COM port settings.");
            dcb.BaudRate = (uint)baudRate;
            dcb.ByteSize = 8;
            dcb.Parity = 0;
            dcb.StopBits = 0;
            dcb.Flags = 0x1011; // Binary, DTR enabled, RTS enabled; no software/hardware flow control.
            if (!SetCommState(handle, ref dcb))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not configure Bluetooth COM port baud rate.");
            var timeouts = new COMMTIMEOUTS { WriteTotalTimeoutMultiplier = 10, WriteTotalTimeoutConstant = 5000 };
            if (!SetCommTimeouts(handle, ref timeouts))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not configure Bluetooth COM port timeouts.");
            var buffer = Marshal.AllocHGlobal(data.Length);
            try
            {
                Marshal.Copy(data, 0, buffer, data.Length);
                if (!WriteFile(handle, buffer, (uint)data.Length, out var written, IntPtr.Zero))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not send ESC/POS bytes to Bluetooth COM port.");
                if (written != data.Length)
                    throw new IOException("Bluetooth COM port accepted only " + written + " of " + data.Length + " receipt bytes.");
                if (!FlushFileBuffers(handle))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not flush Bluetooth COM printer data.");
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenPrinter(string printerName, out IntPtr printerHandle, IntPtr defaults);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int StartDocPrinter(IntPtr printerHandle, int level, ref DOC_INFO_1 documentInfo);

    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool StartPagePrinter(IntPtr printerHandle);

    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool WritePrinter(IntPtr printerHandle, IntPtr bytes, int count, out int written);

    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EndPagePrinter(IntPtr printerHandle);

    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EndDocPrinter(IntPtr printerHandle);

    [DllImport("winspool.drv", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ClosePrinter(IntPtr printerHandle);

    private static void SendRawToWindowsPrinter(string printerName, byte[] data)
    {
        if (string.IsNullOrWhiteSpace(printerName))
            throw new InvalidOperationException("Windows Printer queue name is required. Enter the exact installed printer name.");
        if (data.Length == 0 || data.Length > 1024 * 1024)
            throw new InvalidOperationException("ESC/POS print data must be between 1 byte and 1 MB.");

        if (!OpenPrinter(printerName.Trim(), out var handle, IntPtr.Zero))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows Printer queue could not be opened: " + printerName);

        var document = new DOC_INFO_1
        {
            pDocName = "AAK POS ESC/POS Receipt",
            pOutputFile = null,
            pDatatype = "RAW"
        };
        var documentId = StartDocPrinter(handle, 1, ref document);
        if (documentId <= 0)
        {
            var error = Marshal.GetLastWin32Error();
            ClosePrinter(handle);
            throw new Win32Exception(error, "Windows could not start a RAW receipt print job.");
        }

        var pageStarted = false;
        try
        {
            if (!StartPagePrinter(handle))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not start the printer page.");
            pageStarted = true;
            var buffer = Marshal.AllocHGlobal(data.Length);
            try
            {
                Marshal.Copy(data, 0, buffer, data.Length);
                if (!WritePrinter(handle, buffer, data.Length, out var written))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows could not send ESC/POS bytes to the printer.");
                if (written != data.Length)
                    throw new IOException("Windows accepted only " + written + " of " + data.Length + " receipt bytes.");
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        finally
        {
            if (pageStarted) EndPagePrinter(handle);
            EndDocPrinter(handle);
            ClosePrinter(handle);
        }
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
            await PrintView.EnsureCoreWebView2Async(environment);
            var printCore = PrintView.CoreWebView2;
            printCore.Settings.AreDevToolsEnabled = false;
            printCore.Settings.AreDefaultContextMenusEnabled = false;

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

            // Route exported POS backups, CSV and Excel files through a native Save dialog.
            core.DownloadStarting += (_, args) =>
            {
                try
                {
                    var suggestedName = Path.GetFileName(args.ResultFilePath);
                    if (string.IsNullOrWhiteSpace(suggestedName)) suggestedName = "AAK-POS-export.json";
                    var dialog = new SaveFileDialog
                    {
                        FileName = suggestedName,
                        InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                        Filter = "POS data and backup files|*.json;*.csv;*.xlsx|All files|*.*",
                        AddExtension = true,
                        OverwritePrompt = true
                    };
                    if (dialog.ShowDialog(this) == true)
                    {
                        args.ResultFilePath = dialog.FileName;
                        args.Handled = true;
                    }
                    else args.Cancel = true;
                }
                catch (Exception downloadError)
                {
                    args.Cancel = true;
                    StatusText.Text = "ဖိုင်သိမ်းဆည်းမရပါ။ " + downloadError.Message;
                    LoadingPanel.Visibility = Visibility.Visible;
                }
            };

            // Windows native RAW ESC/POS bridge for Wi-Fi/LAN TCP 9100 and installed Bluetooth/USB queues.
            core.WebMessageReceived += async (_, args) =>
            {
                string? requestId = null;
                try
                {
                    using var message = JsonDocument.Parse(args.WebMessageAsJson);
                    var root = message.RootElement;
                    if (!root.TryGetProperty("type", out var type))
                        return;

                    requestId = root.TryGetProperty("id", out var idElement) ? idElement.GetString() : null;
                    if (type.GetString() == "aak-pos-print-html")
                    {
                        var html = root.GetProperty("html").GetString() ?? "";
                        if (string.IsNullOrWhiteSpace(html) || html.Length > 2_000_000)
                            throw new InvalidOperationException("Receipt HTML is empty or too large.");
                        var widthMm = root.TryGetProperty("paperWidthMm", out var widthElement) ? widthElement.GetDouble() : 80d;
                        var heightMm = root.TryGetProperty("paperHeightMm", out var heightElement) ? heightElement.GetDouble() : 250d;
                        if (widthMm < 20 || widthMm > 500 || heightMm < 30 || heightMm > 1000)
                            throw new InvalidOperationException("Receipt paper dimensions are invalid.");
                        var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                        void OnLoaded(object? sender, CoreWebView2NavigationCompletedEventArgs navigation)
                        {
                            printCore.NavigationCompleted -= OnLoaded;
                            if (navigation.IsSuccess) loaded.TrySetResult(true);
                            else loaded.TrySetException(new InvalidOperationException("Windows print content could not be loaded."));
                        }
                        printCore.NavigationCompleted += OnLoaded;
                        printCore.NavigateToString(html);
                        await loaded.Task.WaitAsync(TimeSpan.FromSeconds(15));
                        var settings = environment.CreatePrintSettings();
                        settings.ShouldPrintBackgrounds = true;
                        settings.ShouldPrintHeaderAndFooter = false;
                        settings.PageWidth = widthMm / 25.4;
                        settings.PageHeight = heightMm / 25.4;
                        settings.MarginTop = 0;
                        settings.MarginBottom = 0;
                        settings.MarginLeft = 0;
                        settings.MarginRight = 0;
                        var printStatus = await printCore.PrintAsync(settings);
                        if (printStatus != CoreWebView2PrintStatus.Succeeded)
                            throw new InvalidOperationException("Windows printer did not complete the receipt print job: " + printStatus);
                        core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "aak-pos-print-result", id = requestId, ok = true, transport = "windows-system-printer" }));
                        return;
                    }
                    if (type.GetString() != "aak-pos-print-raw")
                        return;

                    var printer = root.GetProperty("printer");
                    var transport = printer.GetProperty("type").GetString();
                    var data = Convert.FromBase64String(root.GetProperty("data").GetString() ?? "");
                    if (data.Length == 0 || data.Length > 1024 * 1024)
                        throw new InvalidOperationException("ESC/POS print data must be between 1 byte and 1 MB.");

                    if (transport == "bluetooth" || transport == "usb")
                    {
                        var queueName = printer.TryGetProperty("name", out var nameElement) ? nameElement.GetString() : null;
                        if (transport == "bluetooth" && IsWindowsComPort(queueName ?? ""))
                        {
                            var baudRate = printer.TryGetProperty("baudRate", out var baudElement) ? baudElement.GetInt32() : 9600;
                            SendRawToSerialPort(queueName!, baudRate, data);
                            core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "aak-pos-print-result", id = requestId, ok = true, transport = "windows-bluetooth-com" }));
                            return;
                        }
                        SendRawToWindowsPrinter(queueName ?? "", data);
                        core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "aak-pos-print-result", id = requestId, ok = true, transport = "windows-spooler-" + transport }));
                        return;
                    }

                    if (transport != "wifi")
                        throw new InvalidOperationException("Windows RAW printing supports Wi-Fi/LAN TCP 9100 or an installed Bluetooth/USB printer queue.");

                    var host = printer.GetProperty("host").GetString();
                    var port = printer.TryGetProperty("port", out var portElement) ? portElement.GetInt32() : 9100;
                    if (string.IsNullOrWhiteSpace(host) || port < 1 || port > 65535)
                        throw new InvalidOperationException("Printer IP address or port is invalid.");

                    using var client = new TcpClient();
                    await client.ConnectAsync(host, port).WaitAsync(TimeSpan.FromSeconds(6));
                    using var stream = client.GetStream();
                    await stream.WriteAsync(data);
                    await stream.FlushAsync();
                    core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "aak-pos-print-result", id = requestId, ok = true, transport = "wifi" }));
                }
                catch (Exception printError)
                {
                    core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "aak-pos-print-result", id = requestId, ok = false, error = printError.Message }));
                }
            };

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
