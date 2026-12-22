package com.aksale.nativeapp

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.withTransaction
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.security.MessageDigest
import java.util.UUID

@Entity(
    tableName = "sales",
    indices = [
        Index(value = ["shopId", "receiptNumber"], unique = true),
        Index(value = ["shopId", "createdAtMillis"]),
        Index(value = ["shopId", "customerId", "createdAtMillis"])
    ]
)
data class SaleEntity(
    @PrimaryKey val id: String,
    val shopId: String,
    val receiptNumber: String,
    val currencyCode: String,
    val subtotalMinor: Long,
    val discountMinor: Long,
    val totalMinor: Long,
    val tenderedMinor: Long,
    val changeMinor: Long,
    val balanceDueMinor: Long,
    val status: String,
    val customerId: String?,
    val createdAtMillis: Long,
    val createdByUid: String,
    val requestFingerprint: String
)

@Entity(
    tableName = "sale_lines",
    indices = [
        Index(value = ["shopId", "saleId"]),
        Index(value = ["shopId", "productId", "createdAtMillis"])
    ]
)
data class SaleLineEntity(
    @PrimaryKey val id: String,
    val saleId: String,
    val shopId: String,
    val productId: String,
    val skuSnapshot: String,
    val nameSnapshot: String,
    val unit: String,
    val currencyCode: String,
    val quantityMilli: Long,
    val unitPriceMinor: Long,
    val lineTotalMinor: Long,
    val priceType: String,
    val createdAtMillis: Long
)

@Entity(
    tableName = "sale_payments",
    indices = [
        Index(value = ["shopId", "saleId"]),
        Index(value = ["shopId", "createdAtMillis"])
    ]
)
data class SalePaymentEntity(
    @PrimaryKey val id: String,
    val saleId: String,
    val shopId: String,
    val tenderType: String,
    val amountMinor: Long,
    val reference: String,
    val createdAtMillis: Long,
    val createdByUid: String
)

@Entity(
    tableName = "stock_movements",
    indices = [
        Index(value = ["shopId", "productId", "createdAtMillis"]),
        Index(value = ["shopId", "sourceType", "sourceId"])
    ]
)
data class StockMovementEntity(
    @PrimaryKey val id: String,
    val shopId: String,
    val productId: String,
    val sourceType: String,
    val sourceId: String,
    val quantityDeltaMilli: Long,
    val balanceAfterMilli: Long,
    val reason: String,
    val createdAtMillis: Long,
    val createdByUid: String
)

@Entity(
    tableName = "customer_ledger",
    indices = [
        Index(value = ["shopId", "customerId", "createdAtMillis"]),
        Index(value = ["shopId", "sourceType", "sourceId"])
    ]
)
data class CustomerLedgerEntity(
    @PrimaryKey val id: String,
    val shopId: String,
    val customerId: String,
    val sourceType: String,
    val sourceId: String,
    val entryType: String,
    val currencyCode: String,
    val debitMinor: Long,
    val creditMinor: Long,
    val createdAtMillis: Long,
    val createdByUid: String
)

@Dao
interface SalesDao {
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertSale(sale: SaleEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertLines(lines: List<SaleLineEntity>)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPayments(payments: List<SalePaymentEntity>)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertStockMovements(movements: List<StockMovementEntity>)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertCustomerLedgerEntry(entry: CustomerLedgerEntity)

    @Query("SELECT * FROM customer_ledger WHERE shopId = :shopId AND customerId = :customerId ORDER BY createdAtMillis, rowid")
    suspend fun customerLedger(shopId: String, customerId: String): List<CustomerLedgerEntity>

    @Query("SELECT * FROM sales WHERE id = :saleId AND shopId = :shopId LIMIT 1")
    suspend fun findSale(saleId: String, shopId: String): SaleEntity?

    @Query("SELECT * FROM sale_lines WHERE saleId = :saleId AND shopId = :shopId ORDER BY rowid")
    suspend fun linesForSale(saleId: String, shopId: String): List<SaleLineEntity>

    @Query("SELECT * FROM sale_payments WHERE saleId = :saleId AND shopId = :shopId ORDER BY rowid")
    suspend fun paymentsForSale(saleId: String, shopId: String): List<SalePaymentEntity>

    @Query("SELECT * FROM stock_movements WHERE sourceType = 'SALE' AND sourceId = :saleId AND shopId = :shopId ORDER BY rowid")
    suspend fun movementsForSale(saleId: String, shopId: String): List<StockMovementEntity>

    @Query("SELECT * FROM customer_ledger WHERE sourceType = 'SALE' AND sourceId = :saleId AND shopId = :shopId LIMIT 1")
    suspend fun ledgerForSale(saleId: String, shopId: String): CustomerLedgerEntity?

    @Query("SELECT * FROM sales WHERE shopId = :shopId ORDER BY createdAtMillis DESC LIMIT :limit")
    suspend fun recentSales(shopId: String, limit: Int): List<SaleEntity>

    @Query("""
        UPDATE products
        SET stockMilli = stockMilli - :quantityMilli, updatedAtMillis = :updatedAtMillis
        WHERE id = :productId AND shopId = :shopId
          AND archived = 0 AND stockMilli >= :quantityMilli
    """)
    suspend fun deductStock(
        productId: String,
        shopId: String,
        quantityMilli: Long,
        updatedAtMillis: Long
    ): Int
}

data class SaleCartLineInput(
    val productId: String,
    val quantityMilli: Long,
    val unitPriceMinor: Long,
    val priceType: String = "RETAIL"
)

data class SalePaymentInput(
    val tenderType: String,
    val amountMinor: Long,
    val reference: String = ""
)

data class SaleCommitResult(
    val sale: SaleEntity,
    val lines: List<SaleLineEntity>,
    val payments: List<SalePaymentEntity>,
    val stockMovements: List<StockMovementEntity>,
    val customerLedgerEntry: CustomerLedgerEntity?,
    val replayed: Boolean
)

class SaleRepository(private val database: AkSaleDatabase) {
    suspend fun commitSale(
        shopId: String,
        createdByUid: String,
        role: NativeShopRole,
        currencyCode: String,
        cartLines: List<SaleCartLineInput>,
        paymentInputs: List<SalePaymentInput>,
        discountMinor: Long = 0L,
        customerId: String? = null,
        saleId: String = UUID.randomUUID().toString(),
        createdAtMillis: Long = System.currentTimeMillis()
    ): SaleCommitResult {
        val currency = currencyCode.trim().uppercase()
        require(shopId.isNotBlank() && createdByUid.isNotBlank()) { "Shop and user identity are required." }
        require(currency in setOf("MMK", "CNY")) { "Unsupported sale currency." }
        require(NativeShopAccessPolicy.canCreate(role, "sales")) { "This staff role cannot create sales." }
        require(cartLines.isNotEmpty()) { "Add at least one product to the cart." }
        require(cartLines.map { it.productId }.distinct().size == cartLines.size) {
            "The cart contains the same product more than once. Combine its quantity before checkout."
        }
        require(discountMinor >= 0L) { "Discount cannot be negative." }
        require(NativeShopAccessPolicy.canApplySaleDiscount(role, discountMinor.toDouble())) {
            "This staff role cannot apply a sale discount."
        }
        require(paymentInputs.all {
            it.tenderType.trim().uppercase() in setOf("CASH", "BANK_TRANSFER", "CARD", "MOBILE_WALLET", "OTHER") &&
                it.amountMinor > 0L
        }) { "Payment type or amount is invalid." }
        require(saleId.isNotBlank()) { "Sale operation ID is required." }

        val fingerprint = requestFingerprint(
            shopId, createdByUid, currency, cartLines, paymentInputs, discountMinor, customerId?.trim()?.takeIf { it.isNotBlank() }
        )
        val committedBeforeValidation = database.withTransaction {
            database.sales().findSale(saleId, shopId)
        }
        if (committedBeforeValidation != null) {
            require(committedBeforeValidation.requestFingerprint == fingerprint) {
                "This sale operation ID was already used for different checkout data."
            }
            return SaleCommitResult(
                sale = committedBeforeValidation,
                lines = database.sales().linesForSale(saleId, shopId),
                payments = database.sales().paymentsForSale(saleId, shopId),
                stockMovements = database.sales().movementsForSale(saleId, shopId),
                customerLedgerEntry = database.sales().ledgerForSale(saleId, shopId),
                replayed = true
            )
        }

        val productSnapshots = cartLines.map { line ->
            require(line.productId.isNotBlank()) { "Cart product ID is missing." }
            require(line.quantityMilli > 0L && line.unitPriceMinor >= 0L) {
                "Quantity must be positive and price cannot be negative."
            }
            val priceType = line.priceType.trim().uppercase()
            require(priceType in setOf("RETAIL", "WHOLESALE", "CUSTOM")) { "Unsupported price type." }
            require(priceType != "CUSTOM" || role in setOf(
                NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER
            )) { "Only an owner or manager can use a custom sale price." }
            require(priceType != "WHOLESALE" || role in setOf(
                NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER
            )) { "Only an owner or manager can authorize wholesale pricing." }
            val product = database.products().findById(line.productId, shopId)
                ?: throw IllegalArgumentException("A cart product does not belong to the active shop.")
            require(!product.archived) { "Archived products cannot be sold." }
            require(product.currencyCode == currency) { "Cart products must use the selected sale currency." }
            val expectedPrice = when (priceType) {
                "RETAIL" -> product.retailPriceMinor
                "WHOLESALE" -> product.wholesalePriceMinor
                else -> line.unitPriceMinor
            }
            if (priceType != "CUSTOM") {
                require(line.unitPriceMinor == expectedPrice) { "The selected price no longer matches the product price." }
            }
            val amount = lineTotalMinor(line.quantityMilli, line.unitPriceMinor)
            SaleLineEntity(
                id = UUID.randomUUID().toString(),
                saleId = saleId,
                shopId = shopId,
                productId = product.id,
                skuSnapshot = product.sku,
                nameSnapshot = product.name,
                unit = product.unit,
                currencyCode = currency,
                quantityMilli = line.quantityMilli,
                unitPriceMinor = line.unitPriceMinor,
                lineTotalMinor = amount,
                priceType = priceType,
                createdAtMillis = createdAtMillis
            ) to product
        }

        val subtotalMinor = productSnapshots.fold(0L) { total, item ->
            Math.addExact(total, item.first.lineTotalMinor)
        }
        require(discountMinor <= subtotalMinor) { "Discount cannot exceed the cart subtotal." }
        val totalMinor = Math.subtractExact(subtotalMinor, discountMinor)
        val tenderedMinor = paymentInputs.fold(0L) { total, payment ->
            Math.addExact(total, payment.amountMinor)
        }
        val changeMinor = (tenderedMinor - totalMinor).coerceAtLeast(0L)
        val balanceDueMinor = (totalMinor - tenderedMinor).coerceAtLeast(0L)
        val cashTendered = paymentInputs.filter { it.tenderType.trim().uppercase() == "CASH" }
            .fold(0L) { total, payment -> Math.addExact(total, payment.amountMinor) }
        require(changeMinor <= cashTendered) { "Change must be returned from the cash tender portion." }
        val normalizedCustomerId = customerId?.trim()?.takeIf { it.isNotBlank() }
        require(balanceDueMinor == 0L || normalizedCustomerId != null) {
            "A customer account is required when a sale has an unpaid balance."
        }

        return database.withTransaction {
            val existing = database.sales().findSale(saleId, shopId)
            if (existing != null) {
                require(existing.requestFingerprint == fingerprint) {
                    "This sale operation ID was already used for different checkout data."
                }
                return@withTransaction SaleCommitResult(
                    sale = existing,
                    lines = database.sales().linesForSale(saleId, shopId),
                    payments = database.sales().paymentsForSale(saleId, shopId),
                    stockMovements = database.sales().movementsForSale(saleId, shopId),
                    customerLedgerEntry = database.sales().ledgerForSale(saleId, shopId),
                    replayed = true
                )
            }

            productSnapshots.forEach { (_, snapshot) ->
                val current = database.products().findById(snapshot.id, shopId)
                check(current == snapshot) { "A cart product changed during checkout. Refresh the cart and retry." }
            }
            val receiptNumber = "AK-${createdAtMillis}-${saleId.take(8).uppercase()}"
            val status = when {
                balanceDueMinor == 0L -> "PAID"
                tenderedMinor == 0L -> "CREDIT"
                else -> "PARTIAL"
            }
            val sale = SaleEntity(
                id = saleId,
                shopId = shopId,
                receiptNumber = receiptNumber,
                currencyCode = currency,
                subtotalMinor = subtotalMinor,
                discountMinor = discountMinor,
                totalMinor = totalMinor,
                tenderedMinor = tenderedMinor,
                changeMinor = changeMinor,
                balanceDueMinor = balanceDueMinor,
                status = status,
                customerId = normalizedCustomerId,
                createdAtMillis = createdAtMillis,
                createdByUid = createdByUid,
                requestFingerprint = fingerprint
            )

            val lines = productSnapshots.map { it.first }
            val movements = productSnapshots.map { (line, product) ->
                val changed = database.sales().deductStock(
                    productId = product.id,
                    shopId = shopId,
                    quantityMilli = line.quantityMilli,
                    updatedAtMillis = createdAtMillis
                )
                check(changed == 1) {
                    "Insufficient stock or product became unavailable. Checkout was cancelled."
                }
                val updated = database.products().findById(product.id, shopId)
                    ?: error("Product disappeared during checkout.")
                StockMovementEntity(
                    id = UUID.randomUUID().toString(),
                    shopId = shopId,
                    productId = product.id,
                    sourceType = "SALE",
                    sourceId = saleId,
                    quantityDeltaMilli = Math.negateExact(line.quantityMilli),
                    balanceAfterMilli = updated.stockMilli,
                    reason = "Sale " + receiptNumber,
                    createdAtMillis = createdAtMillis,
                    createdByUid = createdByUid
                )
            }
            val payments = paymentInputs.map { payment ->
                SalePaymentEntity(
                    id = UUID.randomUUID().toString(),
                    saleId = saleId,
                    shopId = shopId,
                    tenderType = payment.tenderType.trim().uppercase(),
                    amountMinor = payment.amountMinor,
                    reference = payment.reference.trim().take(160),
                    createdAtMillis = createdAtMillis,
                    createdByUid = createdByUid
                )
            }

            database.sales().insertSale(sale)
            database.sales().insertLines(lines)
            if (payments.isNotEmpty()) database.sales().insertPayments(payments)
            database.sales().insertStockMovements(movements)
            val ledgerEntry = if (balanceDueMinor > 0L) {
                CustomerLedgerEntity(
                    id = UUID.randomUUID().toString(),
                    shopId = shopId,
                    customerId = normalizedCustomerId
                        ?: error("Customer identity is required for an outstanding sale."),
                    sourceType = "SALE",
                    sourceId = saleId,
                    entryType = "DEBIT",
                    currencyCode = currency,
                    debitMinor = balanceDueMinor,
                    creditMinor = 0L,
                    createdAtMillis = createdAtMillis,
                    createdByUid = createdByUid
                ).also { database.sales().insertCustomerLedgerEntry(it) }
            } else null

            val outbox = database.syncOutbox()
            outbox.enqueue(
                SyncOutboxEntity(
                    shopId = shopId,
                    entityType = "sale",
                    entityId = saleId,
                    operationType = "CREATE",
                    payloadJson = salePayload(sale),
                    createdAtMillis = createdAtMillis
                )
            )
            lines.forEach { line ->
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = shopId,
                        entityType = "saleLine",
                        entityId = line.id,
                        operationType = "CREATE",
                        payloadJson = linePayload(line),
                        createdAtMillis = createdAtMillis
                    )
                )
            }
            payments.forEach { payment ->
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = shopId,
                        entityType = "payment",
                        entityId = payment.id,
                        operationType = "CREATE",
                        payloadJson = paymentPayload(payment),
                        createdAtMillis = createdAtMillis
                    )
                )
            }
            movements.forEach { movement ->
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = shopId,
                        entityType = "stockMovement",
                        entityId = movement.id,
                        operationType = "CREATE",
                        payloadJson = movementPayload(movement),
                        createdAtMillis = createdAtMillis
                    )
                )
            }
            ledgerEntry?.let { entry ->
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = shopId,
                        entityType = "customerLedger",
                        entityId = entry.id,
                        operationType = "CREATE",
                        payloadJson = ledgerPayload(entry),
                        createdAtMillis = createdAtMillis
                    )
                )
            }

            SaleCommitResult(sale, lines, payments, movements, ledgerEntry, replayed = false)
        }
    }

    private fun lineTotalMinor(quantityMilli: Long, unitPriceMinor: Long): Long =
        BigDecimal.valueOf(quantityMilli)
            .multiply(BigDecimal.valueOf(unitPriceMinor))
            .divide(BigDecimal.valueOf(1000L), 0, RoundingMode.HALF_UP)
            .longValueExact()

    private fun requestFingerprint(
        shopId: String,
        userId: String,
        currency: String,
        lines: List<SaleCartLineInput>,
        payments: List<SalePaymentInput>,
        discount: Long,
        customerId: String?
    ): String {
        val json = JSONObject()
            .put("shopId", shopId)
            .put("userId", userId)
            .put("currency", currency)
            .put("discountMinor", discount)
            .put("customerId", customerId ?: JSONObject.NULL)
        val lineArray = org.json.JSONArray()
        lines.forEach { line ->
            lineArray.put(JSONObject()
                .put("productId", line.productId)
                .put("quantityMilli", line.quantityMilli)
                .put("unitPriceMinor", line.unitPriceMinor)
                .put("priceType", line.priceType.trim().uppercase()))
        }
        val paymentArray = org.json.JSONArray()
        payments.forEach { payment ->
            paymentArray.put(JSONObject()
                .put("tenderType", payment.tenderType.trim().uppercase())
                .put("amountMinor", payment.amountMinor)
                .put("reference", payment.reference.trim().take(160)))
        }
        json.put("lines", lineArray).put("payments", paymentArray)
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(json.toString().toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun salePayload(sale: SaleEntity): String = JSONObject()
        .put("id", sale.id)
        .put("shopId", sale.shopId)
        .put("receiptNumber", sale.receiptNumber)
        .put("currencyCode", sale.currencyCode)
        .put("subtotalMinor", sale.subtotalMinor)
        .put("discountMinor", sale.discountMinor)
        .put("totalMinor", sale.totalMinor)
        .put("tenderedMinor", sale.tenderedMinor)
        .put("changeMinor", sale.changeMinor)
        .put("balanceDueMinor", sale.balanceDueMinor)
        .put("status", sale.status)
        .put("customerId", sale.customerId ?: JSONObject.NULL)
        .put("createdAtMillis", sale.createdAtMillis)
        .put("createdByUid", sale.createdByUid)
        .put("requestFingerprint", sale.requestFingerprint)
        .toString()

    private fun linePayload(line: SaleLineEntity): String = JSONObject()
        .put("id", line.id)
        .put("saleId", line.saleId)
        .put("shopId", line.shopId)
        .put("productId", line.productId)
        .put("skuSnapshot", line.skuSnapshot)
        .put("nameSnapshot", line.nameSnapshot)
        .put("unit", line.unit)
        .put("currencyCode", line.currencyCode)
        .put("quantityMilli", line.quantityMilli)
        .put("unitPriceMinor", line.unitPriceMinor)
        .put("lineTotalMinor", line.lineTotalMinor)
        .put("priceType", line.priceType)
        .put("createdAtMillis", line.createdAtMillis)
        .toString()

    private fun paymentPayload(payment: SalePaymentEntity): String = JSONObject()
        .put("id", payment.id)
        .put("saleId", payment.saleId)
        .put("shopId", payment.shopId)
        .put("tenderType", payment.tenderType)
        .put("amountMinor", payment.amountMinor)
        .put("reference", payment.reference)
        .put("createdAtMillis", payment.createdAtMillis)
        .put("createdByUid", payment.createdByUid)
        .toString()

    private fun ledgerPayload(entry: CustomerLedgerEntity): String = JSONObject()
        .put("id", entry.id)
        .put("shopId", entry.shopId)
        .put("customerId", entry.customerId)
        .put("sourceType", entry.sourceType)
        .put("sourceId", entry.sourceId)
        .put("entryType", entry.entryType)
        .put("currencyCode", entry.currencyCode)
        .put("debitMinor", entry.debitMinor)
        .put("creditMinor", entry.creditMinor)
        .put("createdAtMillis", entry.createdAtMillis)
        .put("createdByUid", entry.createdByUid)
        .toString()

    private fun movementPayload(movement: StockMovementEntity): String = JSONObject()
        .put("id", movement.id)
        .put("shopId", movement.shopId)
        .put("productId", movement.productId)
        .put("sourceType", movement.sourceType)
        .put("sourceId", movement.sourceId)
        .put("quantityDeltaMilli", movement.quantityDeltaMilli)
        .put("balanceAfterMilli", movement.balanceAfterMilli)
        .put("reason", movement.reason)
        .put("createdAtMillis", movement.createdAtMillis)
        .put("createdByUid", movement.createdByUid)
        .toString()
}
