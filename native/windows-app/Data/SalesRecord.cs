namespace AKSale.Native.Windows.Data;

public sealed record SaleCartLineInput(
    string ProductId,
    long QuantityMilli,
    long UnitPriceMinor,
    string PriceType = "RETAIL");

public sealed record SalePaymentInput(
    string TenderType,
    long AmountMinor,
    string Reference = "");

public sealed record SaleRecord(
    string Id,
    string ShopId,
    string ReceiptNumber,
    string CurrencyCode,
    long SubtotalMinor,
    long DiscountMinor,
    long TotalMinor,
    long TenderedMinor,
    long ChangeMinor,
    long BalanceDueMinor,
    string Status,
    string? CustomerId,
    long CreatedAtMillis,
    string CreatedByUid,
    string RequestFingerprint);

public sealed record SaleLineRecord(
    string Id,
    string SaleId,
    string ShopId,
    string ProductId,
    string SkuSnapshot,
    string NameSnapshot,
    string Unit,
    string CurrencyCode,
    long QuantityMilli,
    long UnitPriceMinor,
    long LineTotalMinor,
    string PriceType,
    long CreatedAtMillis);

public sealed record SalePaymentRecord(
    string Id,
    string SaleId,
    string ShopId,
    string TenderType,
    long AmountMinor,
    string Reference,
    long CreatedAtMillis,
    string CreatedByUid);

public sealed record StockMovementRecord(
    string Id,
    string ShopId,
    string ProductId,
    string SourceType,
    string SourceId,
    long QuantityDeltaMilli,
    long BalanceAfterMilli,
    string Reason,
    long CreatedAtMillis,
    string CreatedByUid);

public sealed record CustomerLedgerRecord(
    string Id,
    string ShopId,
    string CustomerId,
    string SourceType,
    string SourceId,
    string EntryType,
    string CurrencyCode,
    long DebitMinor,
    long CreditMinor,
    long CreatedAtMillis,
    string CreatedByUid);

public sealed record SaleCommitResult(
    SaleRecord Sale,
    IReadOnlyList<SaleLineRecord> Lines,
    IReadOnlyList<SalePaymentRecord> Payments,
    IReadOnlyList<StockMovementRecord> StockMovements,
    CustomerLedgerRecord? CustomerLedgerEntry,
    bool Replayed);
