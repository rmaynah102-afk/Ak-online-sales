using AKSale.Native.Windows.Data;
using Microsoft.Data.Sqlite;
using Xunit;

namespace AKSale.Native.Windows.Tests;

public sealed class SqliteProductStoreTests : IAsyncLifetime
{
    private readonly string _databasePath = Path.Combine(
        Path.GetTempPath(),
        "ak-sale-tests",
        Guid.NewGuid().ToString("N"),
        "ak-sale-test.db");

    private SqliteProductStore _store = null!;

    public async Task InitializeAsync()
    {
        _store = new SqliteProductStore(_databasePath);
        await _store.InitializeAsync();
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
    public async Task SkuIsUniqueWithinShopButCanRepeatAcrossShops()
    {
        await _store.InsertAsync(Product("shop-a", "AK-001", "Copper Cable"));

        await Assert.ThrowsAsync<SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "AK-001", "Duplicate Cable")));

        await _store.InsertAsync(Product("shop-b", "AK-001", "Other Shop Cable"));

        var shopA = await _store.SearchAsync("shop-a", "", includeArchived: false);
        var shopB = await _store.SearchAsync("shop-b", "", includeArchived: false);

        Assert.Single(shopA);
        Assert.Single(shopB);
        Assert.Equal("Copper Cable", shopA[0].Name);
        Assert.Equal("Other Shop Cable", shopB[0].Name);
    }

    [Fact]
    public async Task SearchIsShopScopedAndMatchesNameSkuBarcodeAndCategory()
    {
        var cable = Product("shop-a", "WIRE-1", "Copper Wire") with
        {
            Barcode = "899001",
            Category = "Electrical"
        };
        var lamp = Product("shop-a", "LAMP-1", "LED Lamp") with
        {
            Barcode = "899002",
            Category = "Lighting"
        };
        await _store.InsertAsync(cable);
        await _store.InsertAsync(lamp);
        await _store.InsertAsync(Product("shop-b", "WIRE-1", "Other Shop Wire") with
        {
            Barcode = "899003"
        });

        Assert.Equal("Copper Wire", Assert.Single(await _store.SearchAsync("shop-a", "Copper", false)).Name);
        Assert.Equal("Copper Wire", Assert.Single(await _store.SearchAsync("shop-a", "899001", false)).Name);
        Assert.Equal("Copper Wire", Assert.Single(await _store.SearchAsync("shop-a", "Electrical", false)).Name);
        Assert.Equal("LED Lamp", Assert.Single(await _store.SearchAsync("shop-a", "LAMP-1", false)).Name);
        Assert.Empty(await _store.SearchAsync("shop-a", "Other Shop", false));
    }

    [Fact]
    public async Task UpdateChangesProductWithoutChangingItsIdentity()
    {
        var original = Product("shop-a", "AK-002", "Switch");
        await _store.InsertAsync(original);

        await _store.UpdateAsync(original with
        {
            Name = "Heavy Duty Switch",
            RetailPriceMinor = 2500,
            UpdatedAtMillis = original.UpdatedAtMillis + 1000
        });

        var updated = Assert.Single(await _store.SearchAsync("shop-a", "AK-002", false));
        Assert.Equal(original.Id, updated.Id);
        Assert.Equal("Heavy Duty Switch", updated.Name);
        Assert.Equal(2500L, updated.RetailPriceMinor);
    }

    [Fact]
    public async Task ArchiveAndRestoreRetainsTheProduct()
    {
        var product = Product("shop-a", "AK-003", "Socket");
        await _store.InsertAsync(product);

        await _store.SetArchivedAsync(product.Id, "shop-a", archived: true);
        Assert.Empty(await _store.SearchAsync("shop-a", "", includeArchived: false));
        Assert.Equal(product.Id, Assert.Single(await _store.SearchAsync("shop-a", "", includeArchived: true)).Id);

        await _store.SetArchivedAsync(product.Id, "shop-a", archived: false);
        Assert.Equal(product.Id, Assert.Single(await _store.SearchAsync("shop-a", "", includeArchived: false)).Id);
    }

    [Fact]
    public async Task SearchReturnsAtMost200Rows()
    {
        for (var index = 0; index < 205; index++)
        {
            await _store.InsertAsync(Product("shop-a", "SKU-" + index, "Product " + index));
        }

        var rows = await _store.SearchAsync("shop-a", "", includeArchived: false);
        Assert.Equal(200, rows.Count);
    }

    [Fact]
    public async Task DatabaseRejectsNegativeStockAndNegativeMoney()
    {
        await Assert.ThrowsAsync<SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "BAD-STOCK", "Invalid") with { StockMilli = -1 }));

        await Assert.ThrowsAsync<SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "BAD-PRICE", "Invalid") with { RetailPriceMinor = -1 }));
    }

    private static ProductRecord Product(string shopId, string sku, string name) =>
        new(
            Guid.NewGuid().ToString("N"),
            shopId,
            name,
            sku,
            "",
            "",
            "ခု",
            0,
            0,
            "MMK",
            0,
            0,
            0,
            "",
            "",
            false,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
}
