using AKSale.Native.Windows.Data;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using System.Collections.ObjectModel;
using System.Globalization;

namespace AKSale.Native.Windows;

public sealed partial class MainWindow : Window
{
    private const string PreviewShopId = "LOCAL_PREVIEW_ONLY";
    private const string PreviewCurrencyCode = "MMK";
    private string _imageUrl = "";
    private string _imagePath = "";
    private readonly SqliteProductStore _store = new();
    private readonly ObservableCollection<ProductRecord> _products = new();
    private CancellationTokenSource? _searchCancellation;
    private string? _editingId;

    public MainWindow()
    {
        InitializeComponent();
        ProductList.ItemsSource = _products;
        Closed += (_, _) => _searchCancellation?.Cancel();
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        try
        {
            await _store.InitializeAsync();
            await RefreshProductsAsync();
            StatusText.Text = "Local SQLite database ready. No cloud account is connected.";
        }
        catch (Exception ex)
        {
            StatusText.Text = "Database could not be opened: " + ex.Message;
        }
    }

    private async Task RefreshProductsAsync()
    {
        var rows = await _store.SearchAsync(
            PreviewShopId,
            SearchBox.Text,
            ArchivedCheckBox.IsChecked == true);
        _products.Clear();
        foreach (var product in rows) _products.Add(product);
        CountText.Text = $"{_products.Count} result(s) · maximum 200";
        var pending = await _store.PendingOutboxCountAsync(PreviewShopId);
        PendingSyncText.Text = $"Pending local sync: {pending} · Cloud is not connected";
    }

    private async void SearchBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        _searchCancellation?.Cancel();
        _searchCancellation?.Dispose();
        _searchCancellation = new CancellationTokenSource();
        var token = _searchCancellation.Token;
        try
        {
            await Task.Delay(180, token);
            await RefreshProductsAsync();
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { StatusText.Text = "Search failed: " + ex.Message; }
    }

    private async void ArchivedCheckBox_Changed(object sender, RoutedEventArgs e)
    {
        try { await RefreshProductsAsync(); }
        catch (Exception ex) { StatusText.Text = "Could not load products: " + ex.Message; }
    }

    private async void SaveProduct_Click(object sender, RoutedEventArgs e)
    {
        var name = NameBox.Text.Trim();
        var sku = SkuBox.Text.Trim().ToUpperInvariant();
        if (name.Length == 0 || sku.Length == 0)
        {
            StatusText.Text = "Product name and SKU are required.";
            return;
        }

        if (!TryParseQuantity(StockBox.Text, out var stock) ||
            !TryParseQuantity(AlertBox.Text, out var alert) ||
            !TryParseMoneyMinor(RetailBox.Text, PreviewCurrencyCode, out var retail) ||
            !TryParseMoneyMinor(WholesaleBox.Text, PreviewCurrencyCode, out var wholesale) ||
            !TryParseMoneyMinor(CostBox.Text, PreviewCurrencyCode, out var cost) ||
            string.IsNullOrWhiteSpace(UnitBox.Text))
        {
            StatusText.Text = "Enter valid stock/alert quantities and prices for " + PreviewCurrencyCode + ".";
            return;
        }

        try
        {
            var record = new ProductRecord(
                _editingId ?? Guid.NewGuid().ToString("N"),
                PreviewShopId,
                name,
                sku,
                BarcodeBox.Text.Trim(),
                CategoryBox.Text.Trim(),
                UnitBox.Text.Trim(),
                stock,
                alert,
                PreviewCurrencyCode,
                retail,
                wholesale,
                cost,
                _imageUrl,
                _imagePath,
                false,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

            if (_editingId is null) await _store.InsertAsync(record);
            else await _store.UpdateAsync(record);

            _editingId = null;
            ClearForm();
            await RefreshProductsAsync();
            StatusText.Text = "Product saved on this computer only.";
        }
        catch (Exception ex)
        {
            StatusText.Text = "Save failed. Check duplicate SKU and data values: " + ex.Message;
        }
    }

    private void EditSelected_Click(object sender, RoutedEventArgs e)
    {
        if (ProductList.SelectedItem is not ProductRecord item)
        {
            StatusText.Text = "Select a product first.";
            return;
        }
        _editingId = item.Id;
        NameBox.Text = item.Name;
        SkuBox.Text = item.Sku;
        BarcodeBox.Text = item.Barcode;
        CategoryBox.Text = item.Category;
        UnitBox.Text = item.Unit;
        StockBox.Text = item.StockText;
        RetailBox.Text = item.RetailPriceMmk.ToString(CultureInfo.InvariantCulture);
        WholesaleBox.Text = item.WholesalePriceMmk.ToString(CultureInfo.InvariantCulture);
        AlertBox.Text = FormatMilli(item.AlertMilli);
        RetailBox.Text = FormatMoneyMinor(item.RetailPriceMinor, item.CurrencyCode);
        WholesaleBox.Text = FormatMoneyMinor(item.WholesalePriceMinor, item.CurrencyCode);
        CostBox.Text = FormatMoneyMinor(item.CostPriceMinor, item.CurrencyCode);
        _imageUrl = item.ImageUrl;
        _imagePath = item.ImagePath;
        StatusText.Text = "Editing selected product.";
    }

    private async void ToggleArchive_Click(object sender, RoutedEventArgs e)
    {
        if (ProductList.SelectedItem is not ProductRecord item)
        {
            StatusText.Text = "Select a product first.";
            return;
        }
        try
        {
            await _store.SetArchivedAsync(item.Id, PreviewShopId, !item.Archived);
            await RefreshProductsAsync();
            StatusText.Text = item.Archived ? "Product restored." : "Product archived.";
        }
        catch (Exception ex) { StatusText.Text = "Archive action failed: " + ex.Message; }
    }

    private void ClearForm_Click(object sender, RoutedEventArgs e) => ClearForm();

    private void ClearForm()
    {
        _editingId = null;
        NameBox.Text = "";
        SkuBox.Text = "";
        BarcodeBox.Text = "";
        CategoryBox.Text = "";
        UnitBox.Text = "ခု";
        StockBox.Text = "0";
        AlertBox.Text = "0";
        RetailBox.Text = "0";
        WholesaleBox.Text = "0";
        CostBox.Text = "0";
        _imageUrl = "";
        _imagePath = "";
    }

    private static bool TryParseMoneyMinor(string input, string currencyCode, out long value)
    {
        value = 0;
        var code = currencyCode.Trim().ToUpperInvariant();
        var decimals = code switch { "MMK" => 0, "CNY" => 2, _ => -1 };
        if (decimals < 0) return false;

        var whole = @"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)";
        var pattern = decimals == 0
            ? "^" + whole + "$"
            : "^" + whole + @"(?:[.][0-9]{1,2})?$";
        var clean = input.Trim();
        if (!System.Text.RegularExpressions.Regex.IsMatch(clean, pattern)) return false;

        var parts = clean.Replace(",", "").Split('.');
        if (!long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var wholeValue))
            return false;
        var fractionText = parts.Length > 1 ? parts[1] : "";
        var factor = decimals == 0 ? 1L : 100L;
        var fraction = decimals == 0 ? 0L :
            long.Parse(fractionText.PadRight(2, '0'), CultureInfo.InvariantCulture);
        try
        {
            value = checked(wholeValue * factor + fraction);
            return true;
        }
        catch (OverflowException) { return false; }
    }

    private static string FormatMoneyMinor(long value, string currencyCode) =>
        currencyCode == "CNY"
            ? (value / 100L).ToString(CultureInfo.InvariantCulture) + "." + (value % 100L).ToString("D2", CultureInfo.InvariantCulture)
            : value.ToString(CultureInfo.InvariantCulture);

    private static string FormatMilli(long value)
    {
        var whole = value / 1000L;
        var fraction = Math.Abs(value % 1000L).ToString("D3", CultureInfo.InvariantCulture).TrimEnd('0');
        return fraction.Length == 0 ? whole.ToString(CultureInfo.InvariantCulture)
            : whole.ToString(CultureInfo.InvariantCulture) + "." + fraction;
    }

    private static bool TryParseQuantity(string input, out long milli)
    {
        milli = 0;
        var clean = input.Trim();
        if (!System.Text.RegularExpressions.Regex.IsMatch(clean, @"^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:[.][0-9]{1,3})?$"))
            return false;
        var normalized = clean.Replace(",", "");
        if (!decimal.TryParse(normalized, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var quantity))
            return false;
        try
        {
            milli = checked((long)(quantity * 1000m));
            return true;
        }
        catch (OverflowException) { return false; }
    }
}
