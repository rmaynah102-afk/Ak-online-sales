namespace AKSale.Native.Windows.Data;

public sealed record ProductRecord(
    string Id,
    string ShopId,
    string Name,
    string Sku,
    string Barcode,
    string Category,
    string Unit,
    long StockMilli,
    long AlertMilli,
    string CurrencyCode,
    long RetailPriceMinor,
    long WholesalePriceMinor,
    long CostPriceMinor,
    string ImageUrl,
    string ImagePath,
    bool Archived,
    long UpdatedAtMillis)
{
    public string StockText
    {
        get
        {
            var whole = StockMilli / 1000L;
            var fractional = Math.Abs(StockMilli % 1000L).ToString("D3").TrimEnd('0');
            return fractional.Length == 0 ? whole.ToString() : $"{whole}.{fractional}";
        }
    }

    public string RetailText => CurrencyCode == "CNY" ? $"¥{RetailPriceMinor / 100m:N2}" : $"{RetailPriceMinor:N0} MMK";
    public string SkuText => $"SKU: {Sku}";
}


public sealed record SyncOutboxRecord(
    string OperationId,
    string ShopId,
    string EntityType,
    string EntityId,
    string OperationType,
    string PayloadJson,
    string Status,
    int Attempts,
    long CreatedAtMillis,
    string? LastError);
