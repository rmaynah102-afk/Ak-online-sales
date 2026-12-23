using AKSale.Native.Windows.Data;
using Xunit;

namespace AKSale.Native.Windows.Tests;

public sealed class SqliteSalesStoreTests : IAsyncLifetime
{
    private readonly string _databasePath = Path.Combine(
        Path.GetTempPath(), "ak-sale-sales-tests", Guid.NewGuid().ToString("N"), "sales.db");

    private SqliteProductStore _products = null!;
    private SqliteSalesStore _sales = null!;

    public async Task InitializeAsync()
    {
        _products = new SqliteProductStore(_databasePath);
        await _products.InitializeAsync();
        _sales = new SqliteSalesStore(_products);
    }

    public Task DisposeAsync()
    {
        try
        {
            var directory = Path.GetDirectoryName(_databasePath);
            if (!string.IsNullOrWhiteSpace(directory) && Directory.Exists(directory))
                Directory.Delete(directory, recursive: true);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return Task.CompletedTask;
    }

    [Fact]
    public async Task PaidSaleAtomicallyRecordsPaymentLinesMovementAndOutbox()
    {
        var product = Product("shop-a", "WIRE-1", stock: 10000, price: 100);
        await _products.InsertAsync(product);

        var result = await _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK",
            new[] { new SaleCartLineInput(product.Id, 1500, 100) },
            new[] { new SalePaymentInput("CASH", 150) },
            saleId: "sale-paid-0001",
            createdAtMillis: 1000);

        Assert.Equal("PAID", result.Sale.Status);
        Assert.Equal(150, result.Sale.TotalMinor);
        Assert.Equal(150, result.Sale.TenderedMinor);
        Assert.Equal(0, result.Sale.ChangeMinor);
        Assert.Equal(0, result.Sale.BalanceDueMinor);
        Assert.Equal(150, Assert.Single(result.Lines).LineTotalMinor);
        Assert.Equal(-1500, Assert.Single(result.StockMovements).QuantityDeltaMilli);
        Assert.Equal(8500, Assert.Single(await _products.SearchAsync("shop-a", "WIRE-1", false)).StockMilli);
        Assert.Single(result.Payments);
        Assert.False(result.Replayed);

        var outbox = await _products.PendingOutboxAsync("shop-a");
        Assert.Equal(5, outbox.Count); // one product insert + four sale events
        Assert.Contains(outbox, item => item.EntityType == "sale");
        Assert.Contains(outbox, item => item.EntityType == "saleLine");
        Assert.Contains(outbox, item => item.EntityType == "payment");
        Assert.Contains(outbox, item => item.EntityType == "stockMovement");
    }

    [Fact]
    public async Task InsufficientStockRollsBackSaleAndOutboxEvents()
    {
        var product = Product("shop-a", "WIRE-2", stock: 1000, price: 100);
        await _products.InsertAsync(product);

        await Assert.ThrowsAsync<InvalidOperationException>(() => _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK",
            new[] { new SaleCartLineInput(product.Id, 2000, 100) },
            new[] { new SalePaymentInput("CASH", 200) },
            saleId: "sale-no-stock-01"));

        Assert.Null(await _sales.GetSaleAsync("sale-no-stock-01", "shop-a"));
        Assert.Equal(1000, Assert.Single(await _products.SearchAsync("shop-a", "WIRE-2", false)).StockMilli);
        var outbox = await _products.PendingOutboxAsync("shop-a");
        Assert.Single(outbox);
        Assert.Equal("product", outbox[0].EntityType);
    }

    [Fact]
    public async Task IdenticalOperationReplayDoesNotDeductStockOrDuplicateOutbox()
    {
        var product = Product("shop-a", "WIRE-3", stock: 5000, price: 100);
        await _products.InsertAsync(product);
        var lines = new[] { new SaleCartLineInput(product.Id, 1000, 100) };
        var tenders = new[] { new SalePaymentInput("CASH", 100) };

        var first = await _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK", lines, tenders,
            saleId: "sale-replay-001");
        var firstCount = (await _products.PendingOutboxAsync("shop-a")).Count;

        var replay = await _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK", lines, tenders,
            saleId: "sale-replay-001");

        Assert.False(first.Replayed);
        Assert.True(replay.Replayed);
        Assert.Single(await _sales.RecentSalesAsync("shop-a"));
        Assert.Equal(4000, Assert.Single(await _products.SearchAsync("shop-a", "WIRE-3", false)).StockMilli);
        Assert.Equal(firstCount, (await _products.PendingOutboxAsync("shop-a")).Count);
    }

    [Fact]
    public async Task PartialPaymentCreatesCustomerDebitLedgerInSameCommit()
    {
        var product = Product("shop-a", "WIRE-4", stock: 5000, price: 100);
        await _products.InsertAsync(product);

        var result = await _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK",
            new[] { new SaleCartLineInput(product.Id, 1000, 100) },
            new[] { new SalePaymentInput("CASH", 40) },
            customerId: "customer-1",
            saleId: "sale-credit-01");

        Assert.Equal("PARTIAL", result.Sale.Status);
        Assert.Equal(60, result.Sale.BalanceDueMinor);
        Assert.NotNull(result.CustomerLedgerEntry);
        Assert.Equal("customer-1", result.CustomerLedgerEntry!.CustomerId);
        Assert.Equal("DEBIT", result.CustomerLedgerEntry.EntryType);
        Assert.Equal(60, result.CustomerLedgerEntry.DebitMinor);
        Assert.Equal(0, result.CustomerLedgerEntry.CreditMinor);
        // One product-create operation was already pending before checkout; the sale adds five atomic operations.
        Assert.Equal(6, (await _products.PendingOutboxAsync("shop-a")).Count);
    }

    [Fact]
    public async Task PartialPaymentWithoutCustomerIsRejectedBeforeStockChange()
    {
        var product = Product("shop-a", "WIRE-5", stock: 5000, price: 100);
        await _products.InsertAsync(product);

        await Assert.ThrowsAsync<InvalidOperationException>(() => _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK",
            new[] { new SaleCartLineInput(product.Id, 1000, 100) },
            new[] { new SalePaymentInput("CASH", 40) },
            saleId: "sale-no-cust1"));

        Assert.Equal(5000, Assert.Single(await _products.SearchAsync("shop-a", "WIRE-5", false)).StockMilli);
        Assert.Empty(await _sales.RecentSalesAsync("shop-a"));
    }

    [Fact]
    public async Task CrossShopProductAndCashierDiscountAreRejected()
    {
        var product = Product("shop-b", "WIRE-6", stock: 5000, price: 100);
        await _products.InsertAsync(product);

        await Assert.ThrowsAsync<InvalidOperationException>(() => _sales.CommitSaleAsync(
            "shop-a", "owner-uid", NativeShopRole.Owner, "MMK",
            new[] { new SaleCartLineInput(product.Id, 1000, 100) },
            new[] { new SalePaymentInput("CASH", 100) },
            saleId: "sale-other-shop"));

        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => _sales.CommitSaleAsync(
            "shop-b", "cashier-uid", NativeShopRole.Cashier, "MMK",
            new[] { new SaleCartLineInput(product.Id, 1000, 100) },
            new[] { new SalePaymentInput("CASH", 90) },
            discountMinor: 10,
            saleId: "sale-cashier-1"));

        Assert.Equal(5000, Assert.Single(await _products.SearchAsync("shop-b", "WIRE-6", false)).StockMilli);
        Assert.Empty(await _sales.RecentSalesAsync("shop-a"));
    }

    private static ProductRecord Product(string shopId, string sku, long stock, long price) =>
        new(
            Guid.NewGuid().ToString("N"), shopId, "Copper Wire", sku, "", "Electrical", "m",
            stock, 0, "MMK", price, price, 0, "", "", false,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
}
