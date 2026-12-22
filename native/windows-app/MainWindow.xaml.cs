using AKSale.Native.Windows.Data;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using System.Collections.ObjectModel;
using System.Globalization;

namespace AKSale.Native.Windows;

public sealed partial class MainWindow : Window
{
    private const string PreviewShopId = "LOCAL_PREVIEW_ONLY";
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
            !TryParseMmk(RetailBox.Text, out var retail) ||
            !TryParseMmk(WholesaleBox.Text, out var wholesale) ||
            !TryParseMmk(CostBox.Text, out var cost) ||
            string.IsNullOrWhiteSpace(UnitBox.Text))
        {
            StatusText.Text = "Enter valid stock and whole-MMK prices. Quantity allows up to 3 decimals.";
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
                retail,
                wholesale,
                cost,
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
        CostBox.Text = item.CostPriceMmk.ToString(CultureInfo.InvariantCulture);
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
        RetailBox.Text = "0";
        WholesaleBox.Text = "0";
        CostBox.Text = "0";
    }

    private static bool TryParseMmk(string input, out long value)
    {
        value = 0;
        var clean = input.Trim();
        if (!System.Text.RegularExpressions.Regex.IsMatch(clean, @"^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)$"))
            return false;
        return long.TryParse(clean.Replace(",", ""), NumberStyles.None, CultureInfo.InvariantCulture, out value);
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
