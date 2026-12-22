using Microsoft.Data.Sqlite;

namespace AKSale.Native.Windows.Data;

public sealed class SqliteProductStore
{
    private readonly string _connectionString;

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
                retailPriceMmk INTEGER NOT NULL CHECK(retailPriceMmk >= 0),
                wholesalePriceMmk INTEGER NOT NULL CHECK(wholesalePriceMmk >= 0),
                costPriceMmk INTEGER NOT NULL CHECK(costPriceMmk >= 0),
                archived INTEGER NOT NULL DEFAULT 0,
                updatedAtMillis INTEGER NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS index_products_shopId_sku
                ON products(shopId, sku);
            CREATE INDEX IF NOT EXISTS index_products_shopId_barcode
                ON products(shopId, barcode);
            CREATE INDEX IF NOT EXISTS index_products_shopId_archived_name
                ON products(shopId, archived, name);
            PRAGMA user_version = 1;
            """;
        await command.ExecuteNonQueryAsync(cancellationToken);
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
                   stockMilli, retailPriceMmk, wholesalePriceMmk, costPriceMmk,
                   archived, updatedAtMillis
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
                reader.GetInt64(9), reader.GetInt64(10), reader.GetInt64(11) != 0,
                reader.GetInt64(12)));
        }
        return results;
    }

    public async Task InsertAsync(ProductRecord product, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            INSERT INTO products (
                id, shopId, name, sku, barcode, category, unit, stockMilli,
                retailPriceMmk, wholesalePriceMmk, costPriceMmk, archived, updatedAtMillis
            ) VALUES (
                $id, $shopId, $name, $sku, $barcode, $category, $unit, $stockMilli,
                $retail, $wholesale, $cost, $archived, $updated
            );
            """;
        AddProductParameters(command, product);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task UpdateAsync(ProductRecord product, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE products SET
                name = $name, sku = $sku, barcode = $barcode, category = $category,
                unit = $unit, stockMilli = $stockMilli, retailPriceMmk = $retail,
                wholesalePriceMmk = $wholesale, costPriceMmk = $cost,
                updatedAtMillis = $updated
            WHERE id = $id AND shopId = $shopId;
            """;
        AddProductParameters(command, product);
        var changed = await command.ExecuteNonQueryAsync(cancellationToken);
        if (changed == 0) throw new InvalidOperationException("Product was not found in this shop.");
    }

    public async Task SetArchivedAsync(
        string id,
        string shopId,
        bool archived,
        CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE products
            SET archived = $archived, updatedAtMillis = $updated
            WHERE id = $id AND shopId = $shopId;
            """;
        command.Parameters.AddWithValue("$archived", archived ? 1 : 0);
        command.Parameters.AddWithValue("$updated", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        command.Parameters.AddWithValue("$id", id);
        command.Parameters.AddWithValue("$shopId", shopId);
        var changed = await command.ExecuteNonQueryAsync(cancellationToken);
        if (changed == 0) throw new InvalidOperationException("Product was not found in this shop.");
    }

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
        command.Parameters.AddWithValue("$retail", product.RetailPriceMmk);
        command.Parameters.AddWithValue("$wholesale", product.WholesalePriceMmk);
        command.Parameters.AddWithValue("$cost", product.CostPriceMmk);
        command.Parameters.AddWithValue("$archived", product.Archived ? 1 : 0);
        command.Parameters.AddWithValue("$updated", product.UpdatedAtMillis);
    }
}
