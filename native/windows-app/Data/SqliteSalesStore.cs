using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace AKSale.Native.Windows.Data;

/// <summary>
/// Offline-first SQLite sales store. Local data integrity is enforced in one
/// transaction; cloud authorization and remote idempotency remain server duties.
/// </summary>
public sealed class SqliteSalesStore
{
    private readonly string _connectionString;
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public SqliteSalesStore(SqliteProductStore products)
    {
        ArgumentNullException.ThrowIfNull(products);
        _connectionString = products.ConnectionString;
    }

    public async Task<SaleCommitResult> CommitSaleAsync(
        string shopId,
        string createdByUid,
        NativeShopRole role,
        string currencyCode,
        IReadOnlyList<SaleCartLineInput> cartLines,
        IReadOnlyList<SalePaymentInput> paymentInputs,
        long discountMinor = 0,
        string? customerId = null,
        string? saleId = null,
        long? createdAtMillis = null,
        CancellationToken cancellationToken = default)
    {
        shopId = shopId.Trim();
        createdByUid = createdByUid.Trim();
        currencyCode = currencyCode.Trim().ToUpperInvariant();
        customerId = string.IsNullOrWhiteSpace(customerId) ? null : customerId.Trim();
        saleId = string.IsNullOrWhiteSpace(saleId) ? Guid.NewGuid().ToString("N") : saleId.Trim();

        if (shopId.Length == 0 || createdByUid.Length == 0)
            throw new ArgumentException("Shop and user identity are required.");
        if (currencyCode is not ("MMK" or "CNY"))
            throw new ArgumentException("Unsupported sale currency.");
        if (!NativeShopAccessPolicy.CanCreate(role, "sales"))
            throw new UnauthorizedAccessException("This staff role cannot create sales.");
        if (cartLines is null || cartLines.Count == 0)
            throw new ArgumentException("Add at least one product to the cart.");
        if (cartLines.Select(x => x.ProductId.Trim()).Distinct(StringComparer.Ordinal).Count() != cartLines.Count)
            throw new ArgumentException("The cart contains the same product more than once.");
        if (discountMinor < 0)
            throw new ArgumentOutOfRangeException(nameof(discountMinor), "Discount cannot be negative.");
        if (!NativeShopAccessPolicy.CanApplySaleDiscount(role, discountMinor))
            throw new UnauthorizedAccessException("This staff role cannot apply a sale discount.");
        if (!System.Text.RegularExpressions.Regex.IsMatch(saleId, "^[A-Za-z0-9_-]{8,128}$"))
            throw new ArgumentException("Sale operation ID is invalid.", nameof(saleId));

        var privilegedPrice = role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager;
        var normalizedLines = cartLines.Select(line =>
        {
            var productId = line.ProductId.Trim();
            var priceType = line.PriceType.Trim().ToUpperInvariant();
            if (productId.Length == 0) throw new ArgumentException("Cart product ID is required.");
            if (line.QuantityMilli <= 0 || line.UnitPriceMinor < 0)
                throw new ArgumentException("Quantity must be positive and price cannot be negative.");
            if (priceType is not ("RETAIL" or "WHOLESALE" or "CUSTOM"))
                throw new ArgumentException("Unsupported sale price type.");
            if (priceType is "WHOLESALE" or "CUSTOM" && !privilegedPrice)
                throw new UnauthorizedAccessException("Only an owner or manager can authorize wholesale or custom pricing.");
            return new SaleCartLineInput(productId, line.QuantityMilli, line.UnitPriceMinor, priceType);
        }).ToArray();

        var normalizedPayments = (paymentInputs ?? Array.Empty<SalePaymentInput>()).Select(payment =>
        {
            var type = payment.TenderType.Trim().ToUpperInvariant();
            if (type is not ("CASH" or "BANK_TRANSFER" or "CARD" or "MOBILE_WALLET" or "OTHER"))
                throw new ArgumentException("Unsupported payment type.");
            if (payment.AmountMinor <= 0)
                throw new ArgumentException("Payment amount must be positive.");
            return new SalePaymentInput(type, payment.AmountMinor,
                (payment.Reference ?? string.Empty).Trim()[..Math.Min((payment.Reference ?? string.Empty).Trim().Length, 160)]);
        }).ToArray();

        var fingerprint = CreateRequestFingerprint(
            shopId, createdByUid, currencyCode, normalizedLines, normalizedPayments, discountMinor, customerId);
        var timestamp = createdAtMillis ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var transaction = (SqliteTransaction)await connection.BeginTransactionAsync(cancellationToken);

        var prior = await ReadSaleHeaderAsync(connection, transaction, saleId, shopId, cancellationToken);
        if (prior is not null)
        {
            if (!string.Equals(prior.RequestFingerprint, fingerprint, StringComparison.Ordinal))
                throw new InvalidOperationException("This sale operation ID was already used for different checkout data.");
            var replay = await ReadSaleCommitResultAsync(connection, transaction, saleId, shopId, replayed: true, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return replay;
        }

        var snapshots = new List<(SaleLineRecord Line, ProductRecord Product)>();
        long subtotalMinor = 0;
        foreach (var line in normalizedLines)
        {
            var product = await ReadProductAsync(connection, transaction, line.ProductId, shopId, cancellationToken)
                ?? throw new InvalidOperationException("A cart product does not belong to the active shop.");
            if (product.Archived)
                throw new InvalidOperationException("Archived products cannot be sold.");
            if (!string.Equals(product.CurrencyCode, currencyCode, StringComparison.Ordinal))
                throw new InvalidOperationException("Cart products must use the selected sale currency.");

            var expectedPrice = line.PriceType switch
            {
                "RETAIL" => product.RetailPriceMinor,
                "WHOLESALE" => product.WholesalePriceMinor,
                _ => line.UnitPriceMinor
            };
            if (line.PriceType is not "CUSTOM" && line.UnitPriceMinor != expectedPrice)
                throw new InvalidOperationException("The selected price no longer matches the product price.");

            var lineTotal = CalculateLineTotalMinor(line.QuantityMilli, line.UnitPriceMinor);
            subtotalMinor = checked(subtotalMinor + lineTotal);
            snapshots.Add((new SaleLineRecord(
                Guid.NewGuid().ToString("N"), saleId, shopId, product.Id, product.Sku, product.Name,
                product.Unit, currencyCode, line.QuantityMilli, line.UnitPriceMinor, lineTotal,
                line.PriceType, timestamp), product));
        }

        if (discountMinor > subtotalMinor)
            throw new ArgumentOutOfRangeException(nameof(discountMinor), "Discount cannot exceed the cart subtotal.");
        var totalMinor = checked(subtotalMinor - discountMinor);
        long tenderedMinor = 0;
        long cashTenderedMinor = 0;
        foreach (var payment in normalizedPayments)
        {
            tenderedMinor = checked(tenderedMinor + payment.AmountMinor);
            if (payment.TenderType == "CASH")
                cashTenderedMinor = checked(cashTenderedMinor + payment.AmountMinor);
        }
        var changeMinor = Math.Max(0, tenderedMinor - totalMinor);
        var balanceDueMinor = Math.Max(0, totalMinor - tenderedMinor);
        if (changeMinor > cashTenderedMinor)
            throw new InvalidOperationException("Change must be returned from the cash tender portion.");
        if (balanceDueMinor > 0 && customerId is null)
            throw new InvalidOperationException("A customer account is required when a sale has an unpaid balance.");

        // Detect concurrent product edits before changing any stock.
        foreach (var snapshot in snapshots)
        {
            var current = await ReadProductAsync(connection, transaction, snapshot.Product.Id, shopId, cancellationToken);
            if (current != snapshot.Product)
                throw new InvalidOperationException("A cart product changed during checkout. Refresh the cart and retry.");
        }

        var receiptNumber = $"AK-{timestamp}-{saleId[..8].ToUpperInvariant()}";
        var status = balanceDueMinor == 0 ? "PAID" : tenderedMinor == 0 ? "CREDIT" : "PARTIAL";
        var sale = new SaleRecord(
            saleId, shopId, receiptNumber, currencyCode, subtotalMinor, discountMinor, totalMinor,
            tenderedMinor, changeMinor, balanceDueMinor, status, customerId, timestamp, createdByUid, fingerprint);

        var movements = new List<StockMovementRecord>();
        foreach (var snapshot in snapshots)
        {
            await using (var update = connection.CreateCommand())
            {
                update.Transaction = transaction;
                update.CommandText = """
                    UPDATE products
                    SET stockMilli = stockMilli - $quantity, updatedAtMillis = $updated
                    WHERE id = $id AND shopId = $shopId
                      AND archived = 0 AND stockMilli >= $quantity;
                    """;
                update.Parameters.AddWithValue("$quantity", snapshot.Line.QuantityMilli);
                update.Parameters.AddWithValue("$updated", timestamp);
                update.Parameters.AddWithValue("$id", snapshot.Product.Id);
                update.Parameters.AddWithValue("$shopId", shopId);
                if (await update.ExecuteNonQueryAsync(cancellationToken) != 1)
                    throw new InvalidOperationException("Insufficient stock or product became unavailable. Checkout was cancelled.");
            }

            long balanceAfter;
            await using (var balance = connection.CreateCommand())
            {
                balance.Transaction = transaction;
                balance.CommandText = "SELECT stockMilli FROM products WHERE id = $id AND shopId = $shopId LIMIT 1;";
                balance.Parameters.AddWithValue("$id", snapshot.Product.Id);
                balance.Parameters.AddWithValue("$shopId", shopId);
                balanceAfter = Convert.ToInt64(await balance.ExecuteScalarAsync(cancellationToken));
            }

            movements.Add(new StockMovementRecord(
                Guid.NewGuid().ToString("N"), shopId, snapshot.Product.Id, "SALE", saleId,
                -snapshot.Line.QuantityMilli, balanceAfter, "Sale " + receiptNumber,
                timestamp, createdByUid));
        }

        var payments = normalizedPayments.Select(payment => new SalePaymentRecord(
            Guid.NewGuid().ToString("N"), saleId, shopId, payment.TenderType, payment.AmountMinor,
            payment.Reference, timestamp, createdByUid)).ToArray();

        await InsertSaleAsync(connection, transaction, sale, cancellationToken);
        foreach (var line in snapshots.Select(x => x.Line))
            await InsertSaleLineAsync(connection, transaction, line, cancellationToken);
        foreach (var payment in payments)
            await InsertPaymentAsync(connection, transaction, payment, cancellationToken);
        foreach (var movement in movements)
            await InsertStockMovementAsync(connection, transaction, movement, cancellationToken);

        CustomerLedgerRecord? ledger = null;
        if (balanceDueMinor > 0)
        {
            ledger = new CustomerLedgerRecord(
                Guid.NewGuid().ToString("N"), shopId, customerId!, "SALE", saleId, "DEBIT",
                currencyCode, balanceDueMinor, 0, timestamp, createdByUid);
            await InsertCustomerLedgerAsync(connection, transaction, ledger, cancellationToken);
        }

        await EnqueueOutboxAsync(connection, transaction, shopId, "sale", saleId, "CREATE",
            JsonSerializer.Serialize(new
            {
                id = sale.Id, shopId = sale.ShopId, receiptNumber = sale.ReceiptNumber,
                currencyCode = sale.CurrencyCode, subtotalMinor = sale.SubtotalMinor,
                discountMinor = sale.DiscountMinor, totalMinor = sale.TotalMinor,
                tenderedMinor = sale.TenderedMinor, changeMinor = sale.ChangeMinor,
                balanceDueMinor = sale.BalanceDueMinor, status = sale.Status,
                customerId = sale.CustomerId, createdAtMillis = sale.CreatedAtMillis,
                createdByUid = sale.CreatedByUid, requestFingerprint = sale.RequestFingerprint
            }, JsonOptions), cancellationToken);

        foreach (var line in snapshots.Select(x => x.Line))
            await EnqueueOutboxAsync(connection, transaction, shopId, "saleLine", line.Id, "CREATE",
                JsonSerializer.Serialize(line, JsonOptions), cancellationToken);
        foreach (var payment in payments)
            await EnqueueOutboxAsync(connection, transaction, shopId, "payment", payment.Id, "CREATE",
                JsonSerializer.Serialize(payment, JsonOptions), cancellationToken);
        foreach (var movement in movements)
            await EnqueueOutboxAsync(connection, transaction, shopId, "stockMovement", movement.Id, "CREATE",
                JsonSerializer.Serialize(movement, JsonOptions), cancellationToken);
        if (ledger is not null)
            await EnqueueOutboxAsync(connection, transaction, shopId, "customerLedger", ledger.Id, "CREATE",
                JsonSerializer.Serialize(ledger, JsonOptions), cancellationToken);

        await transaction.CommitAsync(cancellationToken);
        return new SaleCommitResult(
            sale, snapshots.Select(x => x.Line).ToArray(), payments, movements, ledger, Replayed: false);
    }

    public async Task<SaleRecord?> GetSaleAsync(
        string saleId, string shopId, CancellationToken cancellationToken = default)
    {
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        return await ReadSaleHeaderAsync(connection, null, saleId, shopId, cancellationToken);
    }

    public async Task<IReadOnlyList<SaleRecord>> RecentSalesAsync(
        string shopId, int limit = 100, CancellationToken cancellationToken = default)
    {
        var safeLimit = Math.Clamp(limit, 1, 500);
        await using var connection = new SqliteConnection(_connectionString);
        await connection.OpenAsync(cancellationToken);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT id, shopId, receiptNumber, currencyCode, subtotalMinor, discountMinor,
                   totalMinor, tenderedMinor, changeMinor, balanceDueMinor, status,
                   customerId, createdAtMillis, createdByUid, requestFingerprint
            FROM sales WHERE shopId = $shopId
            ORDER BY createdAtMillis DESC LIMIT $limit;
            """;
        command.Parameters.AddWithValue("$shopId", shopId);
        command.Parameters.AddWithValue("$limit", safeLimit);
        var results = new List<SaleRecord>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            results.Add(MapSale(reader));
        return results;
    }

    private static long CalculateLineTotalMinor(long quantityMilli, long unitPriceMinor)
    {
        if (quantityMilli <= 0 || unitPriceMinor < 0)
            throw new ArgumentOutOfRangeException(nameof(quantityMilli));
        var numerator = new BigInteger(quantityMilli) * unitPriceMinor;
        var quotient = BigInteger.DivRem(numerator, 1000, out var remainder);
        if (remainder * 2 >= 1000) quotient += BigInteger.One;
        if (quotient > long.MaxValue) throw new OverflowException("Sale line total exceeds supported range.");
        return (long)quotient;
    }

    private static string CreateRequestFingerprint(
        string shopId,
        string userId,
        string currency,
        IReadOnlyList<SaleCartLineInput> lines,
        IReadOnlyList<SalePaymentInput> payments,
        long discount,
        string? customerId)
    {
        var payload = JsonSerializer.Serialize(new
        {
            shopId, userId, currency, discountMinor = discount, customerId,
            lines = lines.Select(x => new
            {
                productId = x.ProductId,
                quantityMilli = x.QuantityMilli,
                unitPriceMinor = x.UnitPriceMinor,
                priceType = x.PriceType
            }).ToArray(),
            payments = payments.Select(x => new
            {
                tenderType = x.TenderType,
                amountMinor = x.AmountMinor,
                reference = x.Reference
            }).ToArray()
        }, JsonOptions);
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(payload))).ToLowerInvariant();
    }

    private static async Task<ProductRecord?> ReadProductAsync(
        SqliteConnection connection,
        SqliteTransaction transaction,
        string productId,
        string shopId,
        CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            SELECT id, shopId, name, sku, barcode, category, unit, stockMilli, alertMilli,
                   currencyCode, retailPriceMinor, wholesalePriceMinor, costPriceMinor,
                   imageUrl, imagePath, archived, updatedAtMillis
            FROM products WHERE id = $id AND shopId = $shopId LIMIT 1;
            """;
        command.Parameters.AddWithValue("$id", productId);
        command.Parameters.AddWithValue("$shopId", shopId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken)) return null;
        return new ProductRecord(
            reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
            reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetInt64(7),
            reader.GetInt64(8), reader.GetString(9), reader.GetInt64(10), reader.GetInt64(11),
            reader.GetInt64(12), reader.GetString(13), reader.GetString(14),
            reader.GetInt64(15) != 0, reader.GetInt64(16));
    }

    private static async Task InsertSaleAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        SaleRecord sale, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO sales (
                id, shopId, receiptNumber, currencyCode, subtotalMinor, discountMinor,
                totalMinor, tenderedMinor, changeMinor, balanceDueMinor, status, customerId,
                createdAtMillis, createdByUid, requestFingerprint
            ) VALUES (
                $id, $shopId, $receipt, $currency, $subtotal, $discount,
                $total, $tendered, $change, $due, $status, $customer,
                $created, $createdBy, $fingerprint
            );
            """;
        command.Parameters.AddWithValue("$id", sale.Id);
        command.Parameters.AddWithValue("$shopId", sale.ShopId);
        command.Parameters.AddWithValue("$receipt", sale.ReceiptNumber);
        command.Parameters.AddWithValue("$currency", sale.CurrencyCode);
        command.Parameters.AddWithValue("$subtotal", sale.SubtotalMinor);
        command.Parameters.AddWithValue("$discount", sale.DiscountMinor);
        command.Parameters.AddWithValue("$total", sale.TotalMinor);
        command.Parameters.AddWithValue("$tendered", sale.TenderedMinor);
        command.Parameters.AddWithValue("$change", sale.ChangeMinor);
        command.Parameters.AddWithValue("$due", sale.BalanceDueMinor);
        command.Parameters.AddWithValue("$status", sale.Status);
        command.Parameters.AddWithValue("$customer", (object?)sale.CustomerId ?? DBNull.Value);
        command.Parameters.AddWithValue("$created", sale.CreatedAtMillis);
        command.Parameters.AddWithValue("$createdBy", sale.CreatedByUid);
        command.Parameters.AddWithValue("$fingerprint", sale.RequestFingerprint);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task InsertSaleLineAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        SaleLineRecord line, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO sale_lines (
                id, saleId, shopId, productId, skuSnapshot, nameSnapshot, unit, currencyCode,
                quantityMilli, unitPriceMinor, lineTotalMinor, priceType, createdAtMillis
            ) VALUES (
                $id, $sale, $shop, $product, $sku, $name, $unit, $currency,
                $quantity, $price, $total, $priceType, $created
            );
            """;
        command.Parameters.AddWithValue("$id", line.Id);
        command.Parameters.AddWithValue("$sale", line.SaleId);
        command.Parameters.AddWithValue("$shop", line.ShopId);
        command.Parameters.AddWithValue("$product", line.ProductId);
        command.Parameters.AddWithValue("$sku", line.SkuSnapshot);
        command.Parameters.AddWithValue("$name", line.NameSnapshot);
        command.Parameters.AddWithValue("$unit", line.Unit);
        command.Parameters.AddWithValue("$currency", line.CurrencyCode);
        command.Parameters.AddWithValue("$quantity", line.QuantityMilli);
        command.Parameters.AddWithValue("$price", line.UnitPriceMinor);
        command.Parameters.AddWithValue("$total", line.LineTotalMinor);
        command.Parameters.AddWithValue("$priceType", line.PriceType);
        command.Parameters.AddWithValue("$created", line.CreatedAtMillis);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task InsertPaymentAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        SalePaymentRecord payment, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO sale_payments (
                id, saleId, shopId, tenderType, amountMinor, reference, createdAtMillis, createdByUid
            ) VALUES ($id, $sale, $shop, $type, $amount, $reference, $created, $user);
            """;
        command.Parameters.AddWithValue("$id", payment.Id);
        command.Parameters.AddWithValue("$sale", payment.SaleId);
        command.Parameters.AddWithValue("$shop", payment.ShopId);
        command.Parameters.AddWithValue("$type", payment.TenderType);
        command.Parameters.AddWithValue("$amount", payment.AmountMinor);
        command.Parameters.AddWithValue("$reference", payment.Reference);
        command.Parameters.AddWithValue("$created", payment.CreatedAtMillis);
        command.Parameters.AddWithValue("$user", payment.CreatedByUid);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task InsertStockMovementAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        StockMovementRecord movement, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO stock_movements (
                id, shopId, productId, sourceType, sourceId, quantityDeltaMilli,
                balanceAfterMilli, reason, createdAtMillis, createdByUid
            ) VALUES ($id, $shop, $product, $sourceType, $source, $delta, $balance, $reason, $created, $user);
            """;
        command.Parameters.AddWithValue("$id", movement.Id);
        command.Parameters.AddWithValue("$shop", movement.ShopId);
        command.Parameters.AddWithValue("$product", movement.ProductId);
        command.Parameters.AddWithValue("$sourceType", movement.SourceType);
        command.Parameters.AddWithValue("$source", movement.SourceId);
        command.Parameters.AddWithValue("$delta", movement.QuantityDeltaMilli);
        command.Parameters.AddWithValue("$balance", movement.BalanceAfterMilli);
        command.Parameters.AddWithValue("$reason", movement.Reason);
        command.Parameters.AddWithValue("$created", movement.CreatedAtMillis);
        command.Parameters.AddWithValue("$user", movement.CreatedByUid);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task InsertCustomerLedgerAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        CustomerLedgerRecord entry, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO customer_ledger (
                id, shopId, customerId, sourceType, sourceId, entryType, currencyCode,
                debitMinor, creditMinor, createdAtMillis, createdByUid
            ) VALUES ($id, $shop, $customer, $sourceType, $source, $entryType, $currency,
                $debit, $credit, $created, $user);
            """;
        command.Parameters.AddWithValue("$id", entry.Id);
        command.Parameters.AddWithValue("$shop", entry.ShopId);
        command.Parameters.AddWithValue("$customer", entry.CustomerId);
        command.Parameters.AddWithValue("$sourceType", entry.SourceType);
        command.Parameters.AddWithValue("$source", entry.SourceId);
        command.Parameters.AddWithValue("$entryType", entry.EntryType);
        command.Parameters.AddWithValue("$currency", entry.CurrencyCode);
        command.Parameters.AddWithValue("$debit", entry.DebitMinor);
        command.Parameters.AddWithValue("$credit", entry.CreditMinor);
        command.Parameters.AddWithValue("$created", entry.CreatedAtMillis);
        command.Parameters.AddWithValue("$user", entry.CreatedByUid);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task EnqueueOutboxAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        string shopId, string entityType, string entityId, string operationType,
        string payloadJson, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO sync_outbox (
                operationId, shopId, entityType, entityId, operationType,
                payloadJson, status, attempts, createdAtMillis, lastError
            ) VALUES ($operationId, $shopId, $entityType, $entityId, $operationType,
                $payload, 'PENDING', 0, $created, NULL);
            """;
        command.Parameters.AddWithValue("$operationId", Guid.NewGuid().ToString("N"));
        command.Parameters.AddWithValue("$shopId", shopId);
        command.Parameters.AddWithValue("$entityType", entityType);
        command.Parameters.AddWithValue("$entityId", entityId);
        command.Parameters.AddWithValue("$operationType", operationType);
        command.Parameters.AddWithValue("$payload", payloadJson);
        command.Parameters.AddWithValue("$created", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task<SaleRecord?> ReadSaleHeaderAsync(
        SqliteConnection connection, SqliteTransaction? transaction,
        string saleId, string shopId, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            SELECT id, shopId, receiptNumber, currencyCode, subtotalMinor, discountMinor,
                   totalMinor, tenderedMinor, changeMinor, balanceDueMinor, status,
                   customerId, createdAtMillis, createdByUid, requestFingerprint
            FROM sales WHERE id = $id AND shopId = $shopId LIMIT 1;
            """;
        command.Parameters.AddWithValue("$id", saleId);
        command.Parameters.AddWithValue("$shopId", shopId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? MapSale(reader) : null;
    }

    private static SaleRecord MapSale(SqliteDataReader reader) => new(
        reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
        reader.GetInt64(4), reader.GetInt64(5), reader.GetInt64(6), reader.GetInt64(7),
        reader.GetInt64(8), reader.GetInt64(9), reader.GetString(10),
        reader.IsDBNull(11) ? null : reader.GetString(11), reader.GetInt64(12),
        reader.GetString(13), reader.GetString(14));

    private static async Task<SaleCommitResult> ReadSaleCommitResultAsync(
        SqliteConnection connection, SqliteTransaction transaction,
        string saleId, string shopId, bool replayed, CancellationToken cancellationToken)
    {
        var sale = await ReadSaleHeaderAsync(connection, transaction, saleId, shopId, cancellationToken)
            ?? throw new InvalidOperationException("Committed sale could not be loaded.");

        var lines = new List<SaleLineRecord>();
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = transaction;
            command.CommandText = """
                SELECT id, saleId, shopId, productId, skuSnapshot, nameSnapshot, unit, currencyCode,
                       quantityMilli, unitPriceMinor, lineTotalMinor, priceType, createdAtMillis
                FROM sale_lines WHERE saleId = $sale AND shopId = $shop ORDER BY rowid;
                """;
            command.Parameters.AddWithValue("$sale", saleId);
            command.Parameters.AddWithValue("$shop", shopId);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                lines.Add(new SaleLineRecord(
                    reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                    reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetString(7),
                    reader.GetInt64(8), reader.GetInt64(9), reader.GetInt64(10),
                    reader.GetString(11), reader.GetInt64(12)));
        }

        var payments = new List<SalePaymentRecord>();
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = transaction;
            command.CommandText = """
                SELECT id, saleId, shopId, tenderType, amountMinor, reference, createdAtMillis, createdByUid
                FROM sale_payments WHERE saleId = $sale AND shopId = $shop ORDER BY rowid;
                """;
            command.Parameters.AddWithValue("$sale", saleId);
            command.Parameters.AddWithValue("$shop", shopId);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                payments.Add(new SalePaymentRecord(
                    reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                    reader.GetInt64(4), reader.GetString(5), reader.GetInt64(6), reader.GetString(7)));
        }

        var movements = new List<StockMovementRecord>();
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = transaction;
            command.CommandText = """
                SELECT id, shopId, productId, sourceType, sourceId, quantityDeltaMilli,
                       balanceAfterMilli, reason, createdAtMillis, createdByUid
                FROM stock_movements
                WHERE sourceType = 'SALE' AND sourceId = $sale AND shopId = $shop ORDER BY rowid;
                """;
            command.Parameters.AddWithValue("$sale", saleId);
            command.Parameters.AddWithValue("$shop", shopId);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
                movements.Add(new StockMovementRecord(
                    reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                    reader.GetString(4), reader.GetInt64(5), reader.GetInt64(6), reader.GetString(7),
                    reader.GetInt64(8), reader.GetString(9)));
        }

        CustomerLedgerRecord? ledger = null;
        await using (var command = connection.CreateCommand())
        {
            command.Transaction = transaction;
            command.CommandText = """
                SELECT id, shopId, customerId, sourceType, sourceId, entryType, currencyCode,
                       debitMinor, creditMinor, createdAtMillis, createdByUid
                FROM customer_ledger
                WHERE sourceType = 'SALE' AND sourceId = $sale AND shopId = $shop
                LIMIT 1;
                """;
            command.Parameters.AddWithValue("$sale", saleId);
            command.Parameters.AddWithValue("$shop", shopId);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
                ledger = new CustomerLedgerRecord(
                    reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                    reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetInt64(7),
                    reader.GetInt64(8), reader.GetInt64(9), reader.GetString(10));
        }

        return new SaleCommitResult(sale, lines, payments, movements, ledger, replayed);
    }
}
