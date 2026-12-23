using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace AKSale.Native.Windows.Data;

public sealed class SqliteProductStore
{
    private readonly string _connectionString;
    internal string ConnectionString => _connectionString;

    public SqliteProductStore(string? databasePath = null)
    {
        if (string.IsNullOrWhiteSpace(databasePath))
        {
            var appData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var folder = Path.Combine(appData, "AKSale", "NativeWindowsPreview");
            Directory.CreateDirectory(folder);
            databasePath = Path.Combine(folder, "ak-sale-native.db");
        }
        else
        {
            var directory = Path.GetDirectoryName(Path.GetFullPath(databasePath));
            if (!string.IsNullOrWhiteSpace(directory)) Directory.CreateDirectory(directory);
        }

        _connectionString = new SqliteConnectionStringBuilder { DataSource = databasePath }.ToString();
    }

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS products (
                id TEXT NOT NULL PRIMARY KEY,
                shopId TEXT NOT NULL,
                name TEXT NOT NULL,
                sku TEXT NOT NULL,
                barcode TEXT NOT NULL,
                category TEXT NOT NULL,
                unit TEXT NOT NULL,
                stockMilli INTEGER NOT NULL CHECK(stockMilli >= 0),
                alertMilli INTEGER NOT NULL DEFAULT 0 CHECK(alertMilli >= 0),
                currencyCode TEXT NOT NULL DEFAULT 'MMK' CHECK(currencyCode IN ('MMK','CNY')),
                retailPriceMinor INTEGER NOT NULL CHECK(retailPriceMinor >= 0),
                wholesalePriceMinor INTEGER NOT NULL CHECK(wholesalePriceMinor >= 0),
                costPriceMinor INTEGER NOT NULL CHECK(costPriceMinor >= 0),
                imageUrl TEXT NOT NULL DEFAULT '',
                imagePath TEXT NOT NULL DEFAULT '',
                archived INTEGER NOT NULL DEFAULT 0,
                updatedAtMillis INTEGER NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS index_products_shopId_sku
                ON products(shopId, sku);
            CREATE INDEX IF NOT EXISTS index_products_shopId_barcode
                ON products(shopId, barcode);
            CREATE INDEX IF NOT EXISTS index_products_shopId_archived_name
                ON products(shopId, archived, name);
            CREATE TABLE IF NOT EXISTS sync_outbox (
                operationId TEXT NOT NULL PRIMARY KEY,
                shopId TEXT NOT NULL,
                entityType TEXT NOT NULL,
                entityId TEXT NOT NULL,
                operationType TEXT NOT NULL,
                payloadJson TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING',
                attempts INTEGER NOT NULL DEFAULT 0,
                createdAtMillis INTEGER NOT NULL,
                lastError TEXT
            );
            CREATE INDEX IF NOT EXISTS index_sync_outbox_shopId_status_createdAtMillis
                ON sync_outbox(shopId, status, createdAtMillis);
            """;
        await command.ExecuteNonQueryAsync(cancellationToken);
        await MigrateProductColumnsAsync(connection, cancellationToken);
        await MigrateSalesTablesAsync(connection, cancellationToken);
    }

    public async Task<IReadOnlyList<ProductRecord>> SearchAsync(
        string shopId,
        string query,
        bool includeArchived,
        CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT id, shopId, name, sku, barcode, category, unit,
                   stockMilli, alertMilli, currencyCode, retailPriceMinor, wholesalePriceMinor,
                   costPriceMinor, imageUrl, imagePath, archived, updatedAtMillis
            FROM products
            WHERE shopId = $shopId
              AND archived = $archived
              AND (
                    $query = ''
                    OR instr(lower(name), lower($query)) > 0
                    OR instr(lower(sku), lower($query)) > 0
                    OR instr(lower(barcode), lower($query)) > 0
                    OR instr(lower(category), lower($query)) > 0
              )
            ORDER BY name COLLATE NOCASE
            LIMIT 200;
            """;
        command.Parameters.AddWithValue("$shopId", shopId);
        command.Parameters.AddWithValue("$archived", includeArchived ? 1 : 0);
        command.Parameters.AddWithValue("$query", query.Trim());

        var results = new List<ProductRecord>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            results.Add(new ProductRecord(
                reader.GetString(0), reader.GetString(1), reader.GetString(2),
                reader.GetString(3), reader.GetString(4), reader.GetString(5),
                reader.GetString(6), reader.GetInt64(7), reader.GetInt64(8),
                reader.GetString(9), reader.GetInt64(10), reader.GetInt64(11),
                reader.GetInt64(12), reader.GetString(13), reader.GetString(14),
                reader.GetInt64(15) != 0, reader.GetInt64(16)));
        }
        return results;
    }

    public async Task InsertAsync(ProductRecord product, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = (SqliteTransaction)transaction;
            command.CommandText = """
                INSERT INTO products (
                    id, shopId, name, sku, barcode, category, unit, stockMilli, alertMilli,
                    currencyCode, retailPriceMinor, wholesalePriceMinor, costPriceMinor,
                    imageUrl, imagePath, archived, updatedAtMillis
                ) VALUES (
                    $id, $shopId, $name, $sku, $barcode, $category, $unit, $stockMilli, $alertMilli,
                    $currencyCode, $retail, $wholesale, $cost, $imageUrl, $imagePath, $archived, $updated
                );
                """;
            AddProductParameters(command, product);
            await command.ExecuteNonQueryAsync(cancellationToken);
        }

        await EnqueueOutboxAsync(connection, (SqliteTransaction)transaction, product.ShopId,
            "product", product.Id, "UPSERT", ProductPayload(product), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async Task UpdateAsync(ProductRecord product, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = (SqliteTransaction)transaction;
            command.CommandText = """
                UPDATE products SET
                    name = $name, sku = $sku, barcode = $barcode, category = $category,
                    unit = $unit, stockMilli = $stockMilli, alertMilli = $alertMilli,
                    currencyCode = $currencyCode, retailPriceMinor = $retail,
                    wholesalePriceMinor = $wholesale, costPriceMinor = $cost,
                    imageUrl = $imageUrl, imagePath = $imagePath, updatedAtMillis = $updated
                WHERE id = $id AND shopId = $shopId;
                """;
            AddProductParameters(command, product);
            var changed = await command.ExecuteNonQueryAsync(cancellationToken);
            if (changed == 0) throw new InvalidOperationException("Product was not found in this shop.");
        }

        await EnqueueOutboxAsync(connection, (SqliteTransaction)transaction, product.ShopId,
            "product", product.Id, "UPSERT", ProductPayload(product), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async Task SetArchivedAsync(
        string id,
        string shopId,
        bool archived,
        CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = (SqliteTransaction)transaction;
            command.CommandText = """
                UPDATE products
                SET archived = $archived, updatedAtMillis = $updated
                WHERE id = $id AND shopId = $shopId;
                """;
            command.Parameters.AddWithValue("$archived", archived ? 1 : 0);
            command.Parameters.AddWithValue("$updated", updatedAt);
            command.Parameters.AddWithValue("$id", id);
            command.Parameters.AddWithValue("$shopId", shopId);
            var changed = await command.ExecuteNonQueryAsync(cancellationToken);
            if (changed == 0) throw new InvalidOperationException("Product was not found in this shop.");
        }

        var payload = JsonSerializer.Serialize(new { id, shopId, archived, updatedAtMillis = updatedAt });
        await EnqueueOutboxAsync(connection, (SqliteTransaction)transaction, shopId,
            "product", id, archived ? "ARCHIVE" : "RESTORE", payload, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<SyncOutboxRecord>> PendingOutboxAsync(
        string shopId,
        int limit = 100,
        CancellationToken cancellationToken = default)
    {
        var safeLimit = Math.Clamp(limit, 1, 500);
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT operationId, shopId, entityType, entityId, operationType,
                   payloadJson, status, attempts, createdAtMillis, lastError
            FROM sync_outbox
            WHERE shopId = $shopId AND status IN ('PENDING', 'RETRY')
            ORDER BY rowid ASC
            LIMIT $limit;
            """;
        command.Parameters.AddWithValue("$shopId", shopId);
        command.Parameters.AddWithValue("$limit", safeLimit);

        var result = new List<SyncOutboxRecord>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result.Add(new SyncOutboxRecord(
                reader.GetString(0), reader.GetString(1), reader.GetString(2),
                reader.GetString(3), reader.GetString(4), reader.GetString(5),
                reader.GetString(6), reader.GetInt32(7), reader.GetInt64(8),
                reader.IsDBNull(9) ? null : reader.GetString(9)));
        }
        return result;
    }

    public async Task<int> PendingOutboxCountAsync(string shopId, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT COUNT(*) FROM sync_outbox
            WHERE shopId = $shopId AND status IN ('PENDING', 'RETRY');
            """;
        command.Parameters.AddWithValue("$shopId", shopId);
        var result = await command.ExecuteScalarAsync(cancellationToken);
        return Convert.ToInt32(result);
    }

    public async Task MarkOutboxRetryAsync(string operationId, string error, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE sync_outbox
            SET status = 'RETRY', attempts = attempts + 1, lastError = $error
            WHERE operationId = $operationId;
            """;
        command.Parameters.AddWithValue("$error", error.Length > 1000 ? error[..1000] : error);
        command.Parameters.AddWithValue("$operationId", operationId);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task MarkOutboxSyncedAsync(string operationId, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE sync_outbox
            SET status = 'SYNCED', lastError = NULL
            WHERE operationId = $operationId;
            """;
        command.Parameters.AddWithValue("$operationId", operationId);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task MigrateSalesTablesAsync(SqliteConnection connection, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS sales (
                id TEXT NOT NULL PRIMARY KEY,
                shopId TEXT NOT NULL,
                receiptNumber TEXT NOT NULL,
                currencyCode TEXT NOT NULL CHECK(currencyCode IN ('MMK','CNY')),
                subtotalMinor INTEGER NOT NULL CHECK(subtotalMinor >= 0),
                discountMinor INTEGER NOT NULL CHECK(discountMinor >= 0),
                totalMinor INTEGER NOT NULL CHECK(totalMinor >= 0),
                tenderedMinor INTEGER NOT NULL CHECK(tenderedMinor >= 0),
                changeMinor INTEGER NOT NULL CHECK(changeMinor >= 0),
                balanceDueMinor INTEGER NOT NULL CHECK(balanceDueMinor >= 0),
                status TEXT NOT NULL CHECK(status IN ('PAID','PARTIAL','CREDIT')),
                customerId TEXT,
                createdAtMillis INTEGER NOT NULL,
                createdByUid TEXT NOT NULL,
                requestFingerprint TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS index_sales_shopId_receiptNumber
                ON sales(shopId, receiptNumber);
            CREATE INDEX IF NOT EXISTS index_sales_shopId_createdAtMillis
                ON sales(shopId, createdAtMillis);
            CREATE INDEX IF NOT EXISTS index_sales_shopId_customerId_createdAtMillis
                ON sales(shopId, customerId, createdAtMillis);

            CREATE TABLE IF NOT EXISTS sale_lines (
                id TEXT NOT NULL PRIMARY KEY,
                saleId TEXT NOT NULL,
                shopId TEXT NOT NULL,
                productId TEXT NOT NULL,
                skuSnapshot TEXT NOT NULL,
                nameSnapshot TEXT NOT NULL,
                unit TEXT NOT NULL,
                currencyCode TEXT NOT NULL CHECK(currencyCode IN ('MMK','CNY')),
                quantityMilli INTEGER NOT NULL CHECK(quantityMilli > 0),
                unitPriceMinor INTEGER NOT NULL CHECK(unitPriceMinor >= 0),
                lineTotalMinor INTEGER NOT NULL CHECK(lineTotalMinor >= 0),
                priceType TEXT NOT NULL,
                createdAtMillis INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS index_sale_lines_shopId_saleId
                ON sale_lines(shopId, saleId);
            CREATE INDEX IF NOT EXISTS index_sale_lines_shopId_productId_createdAtMillis
                ON sale_lines(shopId, productId, createdAtMillis);

            CREATE TABLE IF NOT EXISTS sale_payments (
                id TEXT NOT NULL PRIMARY KEY,
                saleId TEXT NOT NULL,
                shopId TEXT NOT NULL,
                tenderType TEXT NOT NULL,
                amountMinor INTEGER NOT NULL CHECK(amountMinor > 0),
                reference TEXT NOT NULL,
                createdAtMillis INTEGER NOT NULL,
                createdByUid TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS index_sale_payments_shopId_saleId
                ON sale_payments(shopId, saleId);
            CREATE INDEX IF NOT EXISTS index_sale_payments_shopId_createdAtMillis
                ON sale_payments(shopId, createdAtMillis);

            CREATE TABLE IF NOT EXISTS stock_movements (
                id TEXT NOT NULL PRIMARY KEY,
                shopId TEXT NOT NULL,
                productId TEXT NOT NULL,
                sourceType TEXT NOT NULL,
                sourceId TEXT NOT NULL,
                quantityDeltaMilli INTEGER NOT NULL,
                balanceAfterMilli INTEGER NOT NULL CHECK(balanceAfterMilli >= 0),
                reason TEXT NOT NULL,
                createdAtMillis INTEGER NOT NULL,
                createdByUid TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS index_stock_movements_shopId_productId_createdAtMillis
                ON stock_movements(shopId, productId, createdAtMillis);
            CREATE INDEX IF NOT EXISTS index_stock_movements_shopId_sourceType_sourceId
                ON stock_movements(shopId, sourceType, sourceId);

            CREATE TABLE IF NOT EXISTS customer_ledger (
                id TEXT NOT NULL PRIMARY KEY,
                shopId TEXT NOT NULL,
                customerId TEXT NOT NULL,
                sourceType TEXT NOT NULL,
                sourceId TEXT NOT NULL,
                entryType TEXT NOT NULL CHECK(entryType IN ('DEBIT','CREDIT')),
                currencyCode TEXT NOT NULL CHECK(currencyCode IN ('MMK','CNY')),
                debitMinor INTEGER NOT NULL CHECK(debitMinor >= 0),
                creditMinor INTEGER NOT NULL CHECK(creditMinor >= 0),
                createdAtMillis INTEGER NOT NULL,
                createdByUid TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS index_customer_ledger_shopId_customerId_createdAtMillis
                ON customer_ledger(shopId, customerId, createdAtMillis);
            CREATE INDEX IF NOT EXISTS index_customer_ledger_shopId_sourceType_sourceId
                ON customer_ledger(shopId, sourceType, sourceId);

            PRAGMA user_version = 4;
            """;
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task MigrateProductColumnsAsync(SqliteConnection connection, CancellationToken cancellationToken)
    {
        await RenameColumnIfNeededAsync(connection, "retailPriceMmk", "retailPriceMinor", cancellationToken);
        await RenameColumnIfNeededAsync(connection, "wholesalePriceMmk", "wholesalePriceMinor", cancellationToken);
        await RenameColumnIfNeededAsync(connection, "costPriceMmk", "costPriceMinor", cancellationToken);
        await EnsureColumnAsync(connection, "alertMilli", "INTEGER NOT NULL DEFAULT 0 CHECK(alertMilli >= 0)", cancellationToken);
        await EnsureColumnAsync(connection, "currencyCode", "TEXT NOT NULL DEFAULT 'MMK' CHECK(currencyCode IN ('MMK','CNY'))", cancellationToken);
        await EnsureColumnAsync(connection, "imageUrl", "TEXT NOT NULL DEFAULT ''", cancellationToken);
        await EnsureColumnAsync(connection, "imagePath", "TEXT NOT NULL DEFAULT ''", cancellationToken);

        await using var versionCommand = connection.CreateCommand();
        versionCommand.CommandText = "PRAGMA user_version = 3;";
        await versionCommand.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task RenameColumnIfNeededAsync(
        SqliteConnection connection, string oldName, string newName, CancellationToken cancellationToken)
    {
        var hasOld = await HasColumnAsync(connection, oldName, cancellationToken);
        var hasNew = await HasColumnAsync(connection, newName, cancellationToken);
        if (hasOld && !hasNew)
        {
            await using var command = connection.CreateCommand();
            command.CommandText = $"ALTER TABLE products RENAME COLUMN {oldName} TO {newName};";
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    private static async Task EnsureColumnAsync(
        SqliteConnection connection, string columnName, string definition, CancellationToken cancellationToken)
    {
        if (await HasColumnAsync(connection, columnName, cancellationToken)) return;
        await using var command = connection.CreateCommand();
        command.CommandText = $"ALTER TABLE products ADD COLUMN {columnName} {definition};";
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<bool> HasColumnAsync(
        SqliteConnection connection, string columnName, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA table_info(products);";
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            if (StringComparer.OrdinalIgnoreCase.Equals(reader.GetString(1), columnName)) return true;
        }
        return false;
    }

    private static async Task EnqueueOutboxAsync(
        SqliteConnection connection,
        SqliteTransaction transaction,
        string shopId,
        string entityType,
        string entityId,
        string operationType,
        string payloadJson,
        CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO sync_outbox (
                operationId, shopId, entityType, entityId, operationType,
                payloadJson, status, attempts, createdAtMillis, lastError
            ) VALUES (
                $operationId, $shopId, $entityType, $entityId, $operationType,
                $payloadJson, 'PENDING', 0, $createdAtMillis, NULL
            );
            """;
        command.Parameters.AddWithValue("$operationId", Guid.NewGuid().ToString("N"));
        command.Parameters.AddWithValue("$shopId", shopId);
        command.Parameters.AddWithValue("$entityType", entityType);
        command.Parameters.AddWithValue("$entityId", entityId);
        command.Parameters.AddWithValue("$operationType", operationType);
        command.Parameters.AddWithValue("$payloadJson", payloadJson);
        command.Parameters.AddWithValue("$createdAtMillis", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static string ProductPayload(ProductRecord product) => JsonSerializer.Serialize(new
    {
        name = product.Name,
        sku = product.Sku,
        barcode = product.Barcode,
        category = product.Category,
        unit = product.Unit,
        stock = product.StockMilli / 1000.0,
        alert = product.AlertMilli / 1000.0,
        currencyCode = product.CurrencyCode,
        retail = product.CurrencyCode == "CNY" ? product.RetailPriceMinor / 100.0 : product.RetailPriceMinor,
        wholesale = product.CurrencyCode == "CNY" ? product.WholesalePriceMinor / 100.0 : product.WholesalePriceMinor,
        imageUrl = product.ImageUrl,
        imagePath = product.ImagePath,
        archived = product.Archived
    });

    private static void AddProductParameters(SqliteCommand command, ProductRecord product)
    {
        command.Parameters.AddWithValue("$id", product.Id);
        command.Parameters.AddWithValue("$shopId", product.ShopId);
        command.Parameters.AddWithValue("$name", product.Name);
        command.Parameters.AddWithValue("$sku", product.Sku);
        command.Parameters.AddWithValue("$barcode", product.Barcode);
        command.Parameters.AddWithValue("$category", product.Category);
        command.Parameters.AddWithValue("$unit", product.Unit);
        command.Parameters.AddWithValue("$stockMilli", product.StockMilli);
        command.Parameters.AddWithValue("$alertMilli", product.AlertMilli);
        command.Parameters.AddWithValue("$currencyCode", product.CurrencyCode);
        command.Parameters.AddWithValue("$retail", product.RetailPriceMinor);
        command.Parameters.AddWithValue("$wholesale", product.WholesalePriceMinor);
        command.Parameters.AddWithValue("$cost", product.CostPriceMinor);
        command.Parameters.AddWithValue("$imageUrl", product.ImageUrl);
        command.Parameters.AddWithValue("$imagePath", product.ImagePath);
        command.Parameters.AddWithValue("$archived", product.Archived ? 1 : 0);
        command.Parameters.AddWithValue("$updated", product.UpdatedAtMillis);
    }
}


#if WINDOWS_TEST
public sealed class SqliteProductStoreTests : Xunit.IAsyncLifetime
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

    [Xunit.Fact]
    public async Task SkuIsUniqueWithinShopButCanRepeatAcrossShops()
    {
        await _store.InsertAsync(Product("shop-a", "AK-001", "Copper Cable"));
        await Xunit.Assert.ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "AK-001", "Duplicate Cable")));

        await _store.InsertAsync(Product("shop-b", "AK-001", "Other Shop Cable"));

        var shopA = await _store.SearchAsync("shop-a", "", includeArchived: false);
        var shopB = await _store.SearchAsync("shop-b", "", includeArchived: false);

        Xunit.Assert.Single(shopA);
        Xunit.Assert.Single(shopB);
        Xunit.Assert.Equal("Copper Cable", shopA[0].Name);
        Xunit.Assert.Equal("Other Shop Cable", shopB[0].Name);
    }

    [Xunit.Fact]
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

        Xunit.Assert.Equal("Copper Wire", Xunit.Assert.Single(await _store.SearchAsync("shop-a", "Copper", false)).Name);
        Xunit.Assert.Equal("Copper Wire", Xunit.Assert.Single(await _store.SearchAsync("shop-a", "899001", false)).Name);
        Xunit.Assert.Equal("Copper Wire", Xunit.Assert.Single(await _store.SearchAsync("shop-a", "Electrical", false)).Name);
        Xunit.Assert.Equal("LED Lamp", Xunit.Assert.Single(await _store.SearchAsync("shop-a", "LAMP-1", false)).Name);
        Xunit.Assert.Empty(await _store.SearchAsync("shop-a", "Other Shop", false));
    }

    [Xunit.Fact]
    public async Task UpdateArchiveRestoreAndSearchCapWork()
    {
        var original = Product("shop-a", "AK-002", "Switch");
        await _store.InsertAsync(original);
        await _store.UpdateAsync(original with { Name = "Heavy Duty Switch", RetailPriceMinor = 2500 });

        var updated = Xunit.Assert.Single(await _store.SearchAsync("shop-a", "AK-002", false));
        Xunit.Assert.Equal(original.Id, updated.Id);
        Xunit.Assert.Equal("Heavy Duty Switch", updated.Name);
        Xunit.Assert.Equal(2500L, updated.RetailPriceMinor);

        await _store.SetArchivedAsync(updated.Id, "shop-a", archived: true);
        Xunit.Assert.Empty(await _store.SearchAsync("shop-a", "", false));
        Xunit.Assert.Single(await _store.SearchAsync("shop-a", "", true));
        await _store.SetArchivedAsync(updated.Id, "shop-a", archived: false);
        Xunit.Assert.Single(await _store.SearchAsync("shop-a", "", false));

        for (var index = 0; index < 205; index++)
            await _store.InsertAsync(Product("shop-a", "SKU-" + index, "Product " + index));

        Xunit.Assert.Equal(200, (await _store.SearchAsync("shop-a", "", false)).Count);
    }

    [Xunit.Fact]
    public async Task DatabaseRejectsNegativeStockAndNegativeMoney()
    {
        await Xunit.Assert.ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "BAD-STOCK", "Invalid") with { StockMilli = -1 }));
        await Xunit.Assert.ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(
            () => _store.InsertAsync(Product("shop-a", "BAD-PRICE", "Invalid") with { RetailPriceMinor = -1 }));
    }

    [Xunit.Fact]
    public async Task ProductMutationsAndOutboxWritesCommitAtomically()
    {
        var product = Product("shop-a", "OUTBOX-1", "Copper Cable");
        await _store.InsertAsync(product);
        var duplicate = Product("shop-a", "OUTBOX-1", "Duplicate Cable");

        await Xunit.Assert.ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(
            () => _store.InsertAsync(duplicate));

        var pending = await _store.PendingOutboxAsync("shop-a");
        Xunit.Assert.Single(pending);
        Xunit.Assert.Equal("UPSERT", pending[0].OperationType);
        Xunit.Assert.Equal(product.Id, pending[0].EntityId);
        Xunit.Assert.Contains("Copper Cable", pending[0].PayloadJson);

        var updated = product with { Name = "Copper Cable 2", UpdatedAtMillis = product.UpdatedAtMillis + 10 };
        await _store.UpdateAsync(updated);
        pending = await _store.PendingOutboxAsync("shop-a");
        Xunit.Assert.Equal(new[] { "UPSERT", "UPSERT" }, pending.Select(x => x.OperationType).ToArray());
        Xunit.Assert.Equal("Copper Cable 2", System.Text.Json.JsonDocument.Parse(pending[1].PayloadJson)
            .RootElement.GetProperty("name").GetString());
    }

    [Xunit.Fact]
    public async Task ArchiveRestoreAndRetryStateAreRecordedInInsertionOrder()
    {
        var product = Product("shop-a", "OUTBOX-2", "Socket");
        await _store.InsertAsync(product);
        await _store.SetArchivedAsync(product.Id, "shop-a", archived: true);
        await _store.SetArchivedAsync(product.Id, "shop-a", archived: false);

        var pending = await _store.PendingOutboxAsync("shop-a");
        Xunit.Assert.Equal(new[] { "UPSERT", "ARCHIVE", "RESTORE" }, pending.Select(x => x.OperationType).ToArray());

        await _store.MarkOutboxRetryAsync(pending[0].OperationId, "offline");
        var retry = await _store.PendingOutboxAsync("shop-a");
        Xunit.Assert.Equal("RETRY", retry[0].Status);
        Xunit.Assert.Equal(1, retry[0].Attempts);
        Xunit.Assert.Equal("offline", retry[0].LastError);

        await _store.MarkOutboxSyncedAsync(pending[0].OperationId);
        retry = await _store.PendingOutboxAsync("shop-a");
        Xunit.Assert.Equal(2, retry.Count);
        Xunit.Assert.DoesNotContain(retry, x => x.OperationId == pending[0].OperationId);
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
#endif
