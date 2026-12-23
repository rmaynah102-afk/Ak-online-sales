package com.aksale.nativeapp

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlinx.coroutines.runBlocking

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SalesRepositoryTest {
    private lateinit var database: AkSaleDatabase
    private lateinit var repository: SaleRepository

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        database = Room.inMemoryDatabaseBuilder(context, AkSaleDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        repository = SaleRepository(database)
    }

    @After
    fun tearDown() {
        if (::database.isInitialized) database.close()
    }

    @Test
    fun paidSaleAtomicallyRecordsSaleLinesPaymentStockMovementAndOutbox() = runBlocking {
        database.products().insert(product("shop-a", "SKU-1", stock = 10_000L, price = 100L))
        val result = repository.commitSale(
            shopId = "shop-a",
            createdByUid = "owner-uid",
            role = NativeShopRole.OWNER,
            currencyCode = "MMK",
            cartLines = listOf(SaleCartLineInput("product-1", 1_500L, 100L)),
            paymentInputs = listOf(SalePaymentInput("CASH", 150L)),
            saleId = "sale-atomic-1",
            createdAtMillis = 1000L
        )

        assertEquals("PAID", result.sale.status)
        assertEquals(150L, result.sale.subtotalMinor)
        assertEquals(150L, result.sale.totalMinor)
        assertEquals(150L, result.sale.tenderedMinor)
        assertEquals(0L, result.sale.changeMinor)
        assertEquals(0L, result.sale.balanceDueMinor)
        assertEquals("Copper Cable", result.lines.single().nameSnapshot)
        assertEquals(150L, result.lines.single().lineTotalMinor)
        assertEquals(-1_500L, result.stockMovements.single().quantityDeltaMilli)
        assertEquals(8_500L, result.stockMovements.single().balanceAfterMilli)
        assertEquals(8_500L, database.products().findById("product-1", "shop-a")!!.stockMilli)
        assertEquals(1, result.payments.size)
        assertEquals(4, database.syncOutbox().pendingBatch("shop-a", 20).size)
        assertTrue(database.syncOutbox().pendingBatchForTypes("shop-a", listOf("product", "productCost"), 20).isEmpty())
        assertFalse(result.replayed)
    }

    @Test
    fun insufficientStockRollsBackSalePaymentMovementAndOutbox() = runBlocking {
        database.products().insert(product("shop-a", "SKU-2", stock = 1_000L, price = 100L))
        try {
            repository.commitSale(
                shopId = "shop-a",
                createdByUid = "owner-uid",
                role = NativeShopRole.OWNER,
                currencyCode = "MMK",
                cartLines = listOf(SaleCartLineInput("product-1", 2_000L, 100L)),
                paymentInputs = listOf(SalePaymentInput("CASH", 200L)),
                saleId = "sale-no-stock"
            )
            fail("Checkout should reject a quantity above available stock.")
        } catch (_: IllegalStateException) {
            // Expected: Room transaction must roll back the entire checkout.
        }

        assertNull(database.sales().findSale("sale-no-stock", "shop-a"))
        assertEquals(1_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
        assertTrue(database.syncOutbox().pendingBatch("shop-a", 20).isEmpty())
    }

    @Test
    fun identicalSaleReplayDoesNotDeductStockTwice() = runBlocking {
        database.products().insert(product("shop-a", "SKU-3", stock = 5_000L, price = 100L))
        val lines = listOf(SaleCartLineInput("product-1", 1_000L, 100L))
        val tenders = listOf(SalePaymentInput("CASH", 100L))
        repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            lines, tenders, saleId = "sale-idempotent"
        )
        val replay = repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            lines, tenders, saleId = "sale-idempotent"
        )

        assertTrue(replay.replayed)
        assertEquals(4_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
        assertEquals(1, database.sales().recentSales("shop-a", 20).size)
        assertTrue(database.syncOutbox().pendingBatchForTypes("shop-a", listOf("product", "productCost"), 20).isEmpty())
        assertEquals(4, database.syncOutbox().pendingBatch("shop-a", 20).size)
    }

    @Test
    fun reusingSaleIdForDifferentCheckoutDataIsRejected() = runBlocking {
        database.products().insert(product("shop-a", "SKU-4", stock = 5_000L, price = 100L))
        repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
            listOf(SalePaymentInput("CASH", 100L)),
            saleId = "sale-conflict"
        )
        try {
            repository.commitSale(
                "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
                listOf(SaleCartLineInput("product-1", 2_000L, 100L)),
                listOf(SalePaymentInput("CASH", 200L)),
                saleId = "sale-conflict"
            )
            fail("The same sale ID must not accept a different payload.")
        } catch (_: IllegalArgumentException) {
            // Expected idempotency conflict.
        }
        assertEquals(4_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
    }

    @Test
    fun partialPaymentCreatesCustomerDebitLedgerEntryAtomically() = runBlocking {
        database.products().insert(product("shop-a", "SKU-5", stock = 4_000L, price = 100L))
        val result = repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
            listOf(SalePaymentInput("CASH", 40L)),
            customerId = "customer-7",
            saleId = "sale-credit"
        )

        assertEquals("PARTIAL", result.sale.status)
        assertEquals(60L, result.sale.balanceDueMinor)
        val ledger = result.customerLedgerEntry!!
        assertEquals("customer-7", ledger.customerId)
        assertEquals("DEBIT", ledger.entryType)
        assertEquals(60L, ledger.debitMinor)
        assertEquals(0L, ledger.creditMinor)
        assertEquals(1, database.sales().customerLedger("shop-a", "customer-7").size)
        assertEquals("customerLedger", database.syncOutbox().pendingBatch("shop-a", 20).last().entityType)
        val replay = repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
            listOf(SalePaymentInput("CASH", 40L)),
            customerId = "customer-7",
            saleId = "sale-credit"
        )
        assertTrue(replay.replayed)
        assertEquals(60L, replay.customerLedgerEntry!!.debitMinor)
        assertEquals(3_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
    }

    @Test
    fun partialPaymentWithoutCustomerIsRejectedBeforeStockChanges() = runBlocking {
        database.products().insert(product("shop-a", "SKU-6", stock = 3_000L, price = 100L))
        try {
            repository.commitSale(
                "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
                listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
                listOf(SalePaymentInput("CASH", 20L)),
                saleId = "sale-no-customer"
            )
            fail("An unpaid balance requires a customer account.")
        } catch (_: IllegalArgumentException) {
            // Expected.
        }
        assertEquals(3_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
        assertTrue(database.sales().recentSales("shop-a", 20).isEmpty())
    }

    @Test
    fun cashierCannotApplyDiscountOrCustomPrice() = runBlocking {
        database.products().insert(product("shop-a", "SKU-7", stock = 3_000L, price = 100L))
        try {
            repository.commitSale(
                "shop-a", "cashier-uid", NativeShopRole.CASHIER, "MMK",
                listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
                listOf(SalePaymentInput("CASH", 90L)),
                discountMinor = 10L,
                saleId = "sale-no-discount"
            )
            fail("Cashier discount must be rejected.")
        } catch (_: IllegalArgumentException) {
            // Expected.
        }
        try {
            repository.commitSale(
                "shop-a", "cashier-uid", NativeShopRole.CASHIER, "MMK",
                listOf(SaleCartLineInput("product-1", 1_000L, 80L, "CUSTOM")),
                listOf(SalePaymentInput("CASH", 80L)),
                saleId = "sale-no-custom-price"
            )
            fail("Cashier custom price must be rejected.")
        } catch (_: IllegalArgumentException) {
            // Expected.
        }
        assertEquals(3_000L, database.products().findById("product-1", "shop-a")!!.stockMilli)
    }

    @Test
    fun splitTenderAndCashChangeAreCalculatedCorrectly() = runBlocking {
        database.products().insert(product("shop-a", "SKU-8", stock = 3_000L, price = 100L))
        val result = repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
            listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
            listOf(
                SalePaymentInput("CASH", 120L),
                SalePaymentInput("BANK_TRANSFER", 30L)
            ),
            saleId = "sale-split"
        )
        assertEquals(150L, result.sale.tenderedMinor)
        assertEquals(50L, result.sale.changeMinor)
        assertEquals(0L, result.sale.balanceDueMinor)
        assertEquals(2, result.payments.size)
    }

    @Test
    fun fractionalCnyQuantityRoundsToTheNearestMinorUnit() = runBlocking {
        database.products().insert(product("shop-a", "CNY-1", stock = 1_000L, price = 12_345L, currency = "CNY"))
        val result = repository.commitSale(
            "shop-a", "owner-uid", NativeShopRole.OWNER, "CNY",
            listOf(SaleCartLineInput("product-1", 250L, 12_345L)),
            listOf(SalePaymentInput("CASH", 3_086L)),
            saleId = "sale-cny"
        )
        assertEquals(3_086L, result.sale.totalMinor)
        assertEquals(3_086L, result.lines.single().lineTotalMinor)
    }

    @Test
    fun productFromAnotherShopCannotBeSold() = runBlocking {
        database.products().insert(product("shop-b", "SKU-9", stock = 5_000L, price = 100L))
        try {
            repository.commitSale(
                "shop-a", "owner-uid", NativeShopRole.OWNER, "MMK",
                listOf(SaleCartLineInput("product-1", 1_000L, 100L)),
                listOf(SalePaymentInput("CASH", 100L)),
                saleId = "sale-cross-shop"
            )
            fail("A product from another shop must not be sold.")
        } catch (_: IllegalArgumentException) {
            // Expected.
        }
        assertTrue(database.sales().recentSales("shop-a", 20).isEmpty())
        assertEquals(5_000L, database.products().findById("product-1", "shop-b")!!.stockMilli)
    }

    private fun product(
        shop: String,
        sku: String,
        stock: Long,
        price: Long,
        currency: String = "MMK"
    ) = ProductEntity(
        id = "product-1",
        shopId = shop,
        name = "Copper Cable",
        sku = sku,
        unit = "m",
        stockMilli = stock,
        currencyCode = currency,
        retailPriceMinor = price,
        wholesalePriceMinor = price
    )
}
