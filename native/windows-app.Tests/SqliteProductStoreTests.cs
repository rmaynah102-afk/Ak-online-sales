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

    [Fact]
    public async Task CnyPricesSyncAsDecimalValuesAndProductPayloadNeverContainsCost()
    {
        var product = Product("shop-a", "CNY-001", "LED Strip") with
        {
            CurrencyCode = "CNY",
            RetailPriceMinor = 12345,
            WholesalePriceMinor = 11000,
            CostPriceMinor = 9000,
            AlertMilli = 1500,
            ImageUrl = "data:image/jpeg;base64,AA=="
        };

        await _store.InsertAsync(product);
        var row = Assert.Single(await _store.SearchAsync("shop-a", "CNY-001", false));
        Assert.Equal("CNY", row.CurrencyCode);
        Assert.Equal(12345L, row.RetailPriceMinor);
        Assert.Equal(1500L, row.AlertMilli);

        var pending = Assert.Single(await _store.PendingOutboxAsync("shop-a"));
        using var payload = System.Text.Json.JsonDocument.Parse(pending.PayloadJson);
        var root = payload.RootElement;
        Assert.Equal(123.45, root.GetProperty("retail").GetDouble(), 0.000001);
        Assert.Equal(110.0, root.GetProperty("wholesale").GetDouble(), 0.000001);
        Assert.Equal(1.5, root.GetProperty("alert").GetDouble(), 0.000001);
        Assert.Equal("CNY", root.GetProperty("currencyCode").GetString());
        Assert.Equal("data:image/jpeg;base64,AA==", root.GetProperty("imageUrl").GetString());
        Assert.False(root.TryGetProperty("cost", out _));
        Assert.False(root.TryGetProperty("costPrice", out _));
        Assert.False(root.TryGetProperty("costPriceMinor", out _));
    }

    [Fact]
    public async Task CnyProductPayloadUsesDecimalMoneyAndNeverContainsCost()
    {
        var product = Product("shop-a", "CNY-001", "LED Strip") with
        {
            CurrencyCode = "CNY",
            RetailPriceMinor = 12345,
            WholesalePriceMinor = 11000,
            CostPriceMinor = 9000,
            AlertMilli = 1500,
            ImageUrl = "data:image/jpeg;base64,AA=="
        };

        await _store.InsertAsync(product);
        var row = Assert.Single(await _store.SearchAsync("shop-a", "CNY-001", false));
        Assert.Equal("CNY", row.CurrencyCode);
        Assert.Equal(12345L, row.RetailPriceMinor);
        Assert.Equal(1500L, row.AlertMilli);
        Assert.Equal("¥123.45", row.RetailText);

        var pending = Assert.Single(await _store.PendingOutboxAsync("shop-a"));
        using var payload = System.Text.Json.JsonDocument.Parse(pending.PayloadJson);
        var root = payload.RootElement;
        Assert.Equal(123.45, root.GetProperty("retail").GetDouble(), 0.000001);
        Assert.Equal(110.0, root.GetProperty("wholesale").GetDouble(), 0.000001);
        Assert.Equal(1.5, root.GetProperty("alert").GetDouble(), 0.000001);
        Assert.Equal("CNY", root.GetProperty("currencyCode").GetString());
        Assert.Equal("data:image/jpeg;base64,AA==", root.GetProperty("imageUrl").GetString());
        Assert.False(root.TryGetProperty("cost", out _));
        Assert.False(root.TryGetProperty("costPrice", out _));
        Assert.False(root.TryGetProperty("costPriceMinor", out _));
    }

    [Fact]
    public async Task ExistingMmkDatabaseMigratesToCurrencyMinorUnitsWithoutLosingRows()
    {
        var legacyDirectory = Path.Combine(Path.GetTempPath(), "ak-sale-migration-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(legacyDirectory);
        var legacyDatabasePath = Path.Combine(legacyDirectory, "legacy.db");

        await using (var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = legacyDatabasePath
        }.ToString()))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE products (
                    id TEXT NOT NULL PRIMARY KEY,
                    shopId TEXT NOT NULL,
                    name TEXT NOT NULL,
                    sku TEXT NOT NULL,
                    barcode TEXT NOT NULL,
                    category TEXT NOT NULL,
                    unit TEXT NOT NULL,
                    stockMilli INTEGER NOT NULL CHECK(stockMilli >= 0),
                    retailPriceMmk INTEGER NOT NULL CHECK(retailPriceMmk >= 0),
                    wholesalePriceMmk INTEGER NOT NULL CHECK(wholesalePriceMmk >= 0),
                    costPriceMmk INTEGER NOT NULL CHECK(costPriceMmk >= 0),
                    archived INTEGER NOT NULL DEFAULT 0,
                    updatedAtMillis INTEGER NOT NULL
                );
                CREATE UNIQUE INDEX index_products_shopId_sku ON products(shopId, sku);
                INSERT INTO products (
                    id, shopId, name, sku, barcode, category, unit, stockMilli,
                    retailPriceMmk, wholesalePriceMmk, costPriceMmk, archived, updatedAtMillis
                ) VALUES (
                    'old-product', 'shop-a', 'Old Copper Cable', 'OLD-001', '899111',
                    'Electrical', 'ခု', 2500, 150000, 135000, 100000, 0, 1000
                );
                """;
            await command.ExecuteNonQueryAsync();
        }

        try
        {
            var migratedStore = new SqliteProductStore(legacyDatabasePath);
            await migratedStore.InitializeAsync();
            var productAfterMigration = Assert.Single(
                await migratedStore.SearchAsync("shop-a", "OLD-001", includeArchived: false));

            Assert.Equal("Old Copper Cable", productAfterMigration.Name);
            Assert.Equal(2500L, productAfterMigration.StockMilli);
            Assert.Equal(150000L, productAfterMigration.RetailPriceMinor);
            Assert.Equal(135000L, productAfterMigration.WholesalePriceMinor);
            Assert.Equal(100000L, productAfterMigration.CostPriceMinor);
            Assert.Equal(0L, productAfterMigration.AlertMilli);
            Assert.Equal("MMK", productAfterMigration.CurrencyCode);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (Directory.Exists(legacyDirectory)) Directory.Delete(legacyDirectory, recursive: true);
        }
    }

    [Fact]
    public void PlatformOwnerRequiresVerifiedGoogleAndOwnUidPath()
    {
        var snapshot = new NativeAccessSnapshot(
            "platform-owner-uid", NativeShopAccessPolicy.PlatformOwnerEmail, true, "google.com",
            "platform-owner-uid", "owner", null, null, null, null, false);

        Assert.Equal(NativeShopRole.PlatformOwner, NativeShopAccessPolicy.Resolve(snapshot)?.Role);
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { ProviderId = "password" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { EmailVerified = false }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { ShopId = "other-shop" }));
    }

    [Fact]
    public void PrimaryOwnerRequiresActiveLicenseAndVerifiedGoogle()
    {
        var snapshot = new NativeAccessSnapshot(
            "shop-a", "owner@example.com", true, "google.com", "shop-a", "owner",
            null, null, null, null, true);

        Assert.Equal(NativeShopRole.Owner, NativeShopAccessPolicy.Resolve(snapshot)?.Role);
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { LicenseActive = false }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { ProviderId = "password" }));
    }

    [Fact]
    public void SecondaryMemberRequiresExactShopRoleStatusAndActiveLicense()
    {
        var snapshot = new NativeAccessSnapshot(
            "manager-uid", "manager@example.com", true, "google.com", "shop-a", "manager",
            "manager-uid", "shop-a", "manager", "active", true);

        Assert.Equal(NativeShopRole.Manager, NativeShopAccessPolicy.Resolve(snapshot)?.Role);
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { MembershipShopId = "shop-b" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { MembershipStatus = "suspended" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { MembershipRole = "cashier" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { LicenseActive = false }));
    }

    [Fact]
    public void MerchantCodeStaffIsNotAdmittedThroughGoogleMemberPath()
    {
        const string code = "A1B2C3D4E5F6";
        var snapshot = new NativeAccessSnapshot(
            "staff-uid",
            "staff.a1b2c3d4e5f6@akstaff.app",
            true,
            "password",
            "shop-a",
            "cashier",
            "staff-uid",
            "shop-a",
            "cashier",
            "active",
            true,
            MerchantCodeAuthenticated: false,
            MerchantStaff: true,
            MerchantCode: code,
            MerchantCodeHash: NativeShopAccessPolicy.MerchantCodeHash(code));

        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot));
        Assert.Equal(
            NativeShopRole.Cashier,
            NativeShopAccessPolicy.Resolve(snapshot with { MerchantCodeAuthenticated = true })?.Role);
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with
        {
            MerchantCodeAuthenticated = true,
            MembershipStatus = "suspended"
        }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with
        {
            MerchantCodeAuthenticated = true,
            MerchantCodeHash = "wrong"
        }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with
        {
            MerchantCodeAuthenticated = true,
            ProviderId = "google.com"
        }));
    }

    [Fact]
    public void MerchantCodeMapsToWorkerAccountAndSha256Hash()
    {
        const string code = "A1B2C3D4E5F6";
        Assert.Equal("staff.a1b2c3d4e5f6@akstaff.app", NativeShopAccessPolicy.MerchantEmailForCode(code));
        Assert.Equal(
            "8ec2ba71a9cf0e2f802779698e4a2deaa81686e4462da41befe2d6bc8fae3123",
            NativeShopAccessPolicy.MerchantCodeHash(code));
        Assert.True(NativeShopAccessPolicy.VerifyMerchantCode(
            code,
            "staff.a1b2c3d4e5f6@akstaff.app",
            NativeShopAccessPolicy.MerchantCodeHash(code)!));
        Assert.False(NativeShopAccessPolicy.VerifyMerchantCode(
            code,
            "staff.other@akstaff.app",
            NativeShopAccessPolicy.MerchantCodeHash(code)!));
        Assert.Null(NativeShopAccessPolicy.MerchantEmailForCode("BAD"));
        Assert.Null(NativeShopAccessPolicy.MerchantCodeHash("BAD"));
    }

    [Fact]
    public void MerchantCodeSessionRequiresPasswordProviderActiveMemberAndVerifiedCodeHash()
    {
        const string code = "A1B2C3D4E5F6";
        var snapshot = new NativeAccessSnapshot(
            "merchant-uid",
            "staff.a1b2c3d4e5f6@akstaff.app",
            true,
            "password",
            "shop-a",
            "cashier",
            "merchant-uid",
            "shop-a",
            "cashier",
            "active",
            true,
            MerchantCodeAuthenticated: true,
            MerchantStaff: true,
            MerchantCode: code,
            MerchantCodeHash: NativeShopAccessPolicy.MerchantCodeHash(code));

        Assert.Equal(NativeShopRole.Cashier, NativeShopAccessPolicy.Resolve(snapshot)?.Role);
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { EmailVerified = false }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { ProviderId = "google.com" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { MerchantCodeHash = "wrong" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { MembershipStatus = "suspended" }));
        Assert.Null(NativeShopAccessPolicy.Resolve(snapshot with { LicenseActive = false }));
    }

    [Fact]
    public void DirectPosRulesProtectCostAndLimitCashierOperations()
    {
        Assert.False(NativeShopAccessPolicy.CanRead(NativeShopRole.Cashier, "productCosts"));
        Assert.False(NativeShopAccessPolicy.CanRead(NativeShopRole.Employee, "productCosts"));
        Assert.True(NativeShopAccessPolicy.CanRead(NativeShopRole.Manager, "productCosts"));
        Assert.True(NativeShopAccessPolicy.CanCreate(NativeShopRole.Cashier, "sales"));
        Assert.False(NativeShopAccessPolicy.CanCreate(NativeShopRole.Cashier, "payments"));
        Assert.True(NativeShopAccessPolicy.CanRead(NativeShopRole.Cashier, "payments"));
        Assert.False(NativeShopAccessPolicy.CanUpdate(NativeShopRole.Cashier, "products", new HashSet<string> { "retail" }));
        Assert.True(NativeShopAccessPolicy.CanUpdate(NativeShopRole.Cashier, "products", new HashSet<string> { "stock" }));
        Assert.False(NativeShopAccessPolicy.CanApplySaleDiscount(NativeShopRole.Cashier, 100));
        Assert.True(NativeShopAccessPolicy.CanApplySaleDiscount(NativeShopRole.Cashier, 0));
        Assert.False(NativeShopAccessPolicy.CanCreateStockMovement(NativeShopRole.Employee, "ADJUSTMENT", 1));
        Assert.True(NativeShopAccessPolicy.CanCreateStockMovement(NativeShopRole.Employee, "SALE_OUT", -1));
    }

    [Fact]
    public void WorkspaceCallablePermissionsRemainDistinctFromDirectCollectionRules()
    {
        Assert.False(NativeShopAccessPolicy.CanWriteVersionedWorkspace(NativeShopRole.Manager, "products"));
        Assert.True(NativeShopAccessPolicy.CanWriteVersionedWorkspace(NativeShopRole.Cashier, "products"));
        Assert.False(NativeShopAccessPolicy.CanWriteVersionedWorkspace(NativeShopRole.Employee, "people"));
        Assert.True(NativeShopAccessPolicy.CanWriteWorkspaceMeta(NativeShopRole.Cashier));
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
