package com.aksale.nativeapp

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ProductDaoTest {
    private lateinit var database: AkSaleDatabase
    private lateinit var dao: ProductDao

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        database = Room.inMemoryDatabaseBuilder(context, AkSaleDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        dao = database.products()
    }

    @After
    fun tearDown() {
        if (::database.isInitialized) database.close()
    }

    @Test
    fun skuMustBeUniqueInsideOneShopButCanRepeatInAnotherShop() = runBlocking {
        dao.insert(product(shop = "shop-a", sku = "AK-001", name = "Cable"))
        var duplicateRejected = false
        try {
            dao.insert(product(shop = "shop-a", sku = "AK-001", name = "Duplicate"))
        } catch (_: Exception) {
            duplicateRejected = true
        }
        assertTrue("Duplicate SKU in the same shop must be rejected", duplicateRejected)

        dao.insert(product(shop = "shop-b", sku = "AK-001", name = "Cable"))
        assertEquals(1, dao.observeActiveCount("shop-a").first())
        assertEquals(1, dao.observeActiveCount("shop-b").first())
    }

    @Test
    fun searchMustBeScopedToShopAndSearchNameSkuBarcodeAndCategory() = runBlocking {
        dao.insert(product(shop = "shop-a", sku = "WIRE-1", name = "Copper Wire").copy(barcode = "899001"))
        dao.insert(product(shop = "shop-a", sku = "LAMP-1", name = "LED Lamp").copy(category = "Lighting"))
        dao.insert(product(shop = "shop-b", sku = "WIRE-1", name = "Other Shop Cable").copy(barcode = "899002"))

        assertEquals("Copper Wire", dao.observeSearch("shop-a", "Copper", false).first().single().name)
        assertEquals("Copper Wire", dao.observeSearch("shop-a", "899001", false).first().single().name)
        assertEquals("LED Lamp", dao.observeSearch("shop-a", "Lighting", false).first().single().name)
        assertTrue(dao.observeSearch("shop-a", "Other Shop", false).first().isEmpty())
    }

    @Test
    fun archiveAndRestoreMustNotDeleteProduct() = runBlocking {
        val item = product(shop = "shop-a", sku = "AK-002", name = "Switch")
        dao.insert(item)

        assertEquals(1, dao.setArchived(item.id, "shop-a", true, 100L))
        assertTrue(dao.observeSearch("shop-a", "", false).first().isEmpty())
        assertEquals("Switch", dao.observeSearch("shop-a", "", true).first().single().name)

        assertEquals(1, dao.setArchived(item.id, "shop-a", false, 200L))
        assertEquals("Switch", dao.observeSearch("shop-a", "", false).first().single().name)
    }

    @Test
    fun migrationFromVersion1PreservesProductAndConvertsNumbersExactly() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val databaseName = "ak-sale-v1-fixture-" + UUID.randomUUID().toString() + ".db"
        val legacyHelper = object : SQLiteOpenHelper(context, databaseName, null, 1) {
            override fun onCreate(db: SQLiteDatabase) {
                db.execSQL("""
                    CREATE TABLE products (
                        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        name TEXT NOT NULL,
                        sku TEXT NOT NULL,
                        barcode TEXT NOT NULL,
                        category TEXT NOT NULL,
                        stock REAL NOT NULL,
                        retail REAL NOT NULL,
                        wholesale REAL NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE UNIQUE INDEX index_products_sku ON products(sku)")
                db.execSQL("CREATE INDEX index_products_barcode ON products(barcode)")
            }

            override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
                error("The test fixture must be created at schema version 1.")
            }
        }

        legacyHelper.writableDatabase.use { oldDb ->
            val values = ContentValues().apply {
                put("name", "Copper Cable")
                put("sku", "AK-CABLE-001")
                put("barcode", "8991234567890")
                put("category", "Electrical")
                put("stock", 2.5)
                put("retail", 150000.0)
                put("wholesale", 135000.0)
            }
            oldDb.insertOrThrow("products", null, values)
        }
        legacyHelper.close()

        val upgraded = Room.databaseBuilder(context, AkSaleDatabase::class.java, databaseName)
            .addMigrations(AkSaleDatabase.MIGRATION_1_2, AkSaleDatabase.MIGRATION_2_3, AkSaleDatabase.MIGRATION_3_4, AkSaleDatabase.MIGRATION_4_5)
            .build()

        try {
            val migrated = upgraded.products()
                .observeSearch("LOCAL_PREVIEW_ONLY", "", false)
                .first()
                .single()

            assertEquals("Copper Cable", migrated.name)
            assertEquals("AK-CABLE-001", migrated.sku)
            assertEquals("8991234567890", migrated.barcode)
            assertEquals("Electrical", migrated.category)
            assertEquals(2500L, migrated.stockMilli)
            assertEquals(150000L, migrated.retailPriceMinor)
            assertEquals(135000L, migrated.wholesalePriceMinor)
            assertEquals(0L, migrated.costPriceMinor)
            assertEquals(0L, migrated.alertMilli)
            assertEquals("MMK", migrated.currencyCode)
            assertEquals("", migrated.imageUrl)
            assertEquals("", migrated.imagePath)
            assertTrue(upgraded.syncOutbox().pendingBatch("LOCAL_PREVIEW_ONLY", 10).isEmpty())
            assertTrue(upgraded.sales().recentSales("LOCAL_PREVIEW_ONLY", 10).isEmpty())
            assertTrue(upgraded.sales().customerLedger("LOCAL_PREVIEW_ONLY", "none").isEmpty())
        } finally {
            upgraded.close()
            context.deleteDatabase(databaseName)
        }
    }

    @Test
    fun searchMustReturnAtMost200Rows() = runBlocking {
        repeat(205) { index ->
            dao.insert(product(shop = "shop-a", sku = "SKU-" + index, name = "Product " + index))
        }
        assertEquals(200, dao.observeSearch("shop-a", "", false).first().size)
        assertEquals(205, dao.observeActiveCount("shop-a").first())
    }

    private fun product(shop: String, sku: String, name: String) = ProductEntity(
        shopId = shop,
        name = name,
        sku = sku
    )
}

class ProductNumberParsingTest {
    @Test
    fun mmkParserAcceptsWholeNumbersAndGroupingSeparators() {
        assertEquals(150000L, parseMmk("150000"))
        assertEquals(150000L, parseMmk("150,000"))
        assertNull(parseMmk("-100"))
        assertNull(parseMmk("150.50"))
        assertNull(parseMmk("1,5"))
        assertNull(parseMmk("12,34"))
        assertNull(parseMmk("abc"))
    }

    @Test
    fun currencyParserStoresMMKAndCNYInExactMinorUnits() {
        assertEquals(150000L, parseMoneyMinor("150,000", "MMK"))
        assertEquals(12345L, parseMoneyMinor("123.45", "CNY"))
        assertEquals("123.45", formatMoneyMinor(12345L, "CNY"))
        assertEquals("150000", formatMoneyMinor(150000L, "MMK"))
        assertNull(parseMoneyMinor("123.456", "CNY"))
        assertNull(parseMoneyMinor("1,5", "CNY"))
        assertNull(parseMoneyMinor("12.50", "MMK"))
        assertNull(parseMoneyMinor("123", "USD"))
    }

    @Test
    fun quantityParserStoresThousandthsWithoutFloatingPoint() {
        assertEquals(12345L, parseMilli("12.345"))
        assertEquals(1000L, parseMilli("1"))
        assertEquals(1L, parseMilli("0.001"))
        assertEquals(12345600L, parseMilli("12,345.600"))
        assertNull(parseMilli("1,5"))
        assertNull(parseMilli("12."))
        assertNull(parseMilli("."))
        assertEquals("12.345", formatMilli(12345L))
        assertEquals("1", formatMilli(1000L))
    }

    @Test
    fun quantityParserRejectsNegativeInvalidAndExcessPrecision() {
        assertNull(parseMilli("-1"))
        assertNull(parseMilli("1.0001"))
        assertNull(parseMilli("1..2"))
        assertNull(parseMilli("one"))
        assertNull(parseMilli("999999999999999999999999"))
    }
}


@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ProductRepositoryTest {
    private lateinit var database: AkSaleDatabase
    private lateinit var repository: ProductRepository

    @Before
    fun setUpRepository() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        database = Room.inMemoryDatabaseBuilder(context, AkSaleDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        repository = ProductRepository(database)
    }

    @After
    fun closeRepositoryDatabase() {
        if (::database.isInitialized) database.close()
    }

    @Test
    fun productSaveAndEditEnqueueUpsertOperationsAtomically() = runBlocking {
        val product = ProductEntity(
            shopId = "shop-a",
            name = "Copper Cable",
            sku = "AK-CABLE-1",
            stockMilli = 2500,
            retailPriceMinor = 150000,
            updatedAtMillis = 100L
        )

        repository.saveProduct(product, isNew = true)
        val updated = product.copy(name = "Copper Cable 2", updatedAtMillis = 200L)
        repository.saveProduct(updated, isNew = false)

        val pending = database.syncOutbox().pendingBatch("shop-a", 20)
        assertEquals(2, pending.size)
        assertTrue(pending.all { it.status == "PENDING" && it.entityType == "product" })
        assertEquals("UPSERT", pending[0].operationType)
        assertEquals("UPSERT", pending[1].operationType)
        assertEquals(product.id, pending[0].entityId)
        assertEquals(updated.id, pending[1].entityId)
        val initialPayload = org.json.JSONObject(pending[0].payloadJson)
        assertEquals(2.5, initialPayload.getDouble("stock"), 0.000001)
        val payload = org.json.JSONObject(pending[1].payloadJson)
        assertEquals("Copper Cable 2", payload.getString("name"))
        assertEquals(product.id, payload.getString("id"))
        assertEquals("shop-a", payload.getString("shopId"))
        // Editing an existing product must not upload a possibly stale stock value;
        // stock changes are synchronized as version-checked stock adjustments.
        assertFalse(payload.has("stock"))
        assertEquals("MMK", payload.getString("currencyCode"))
        assertFalse(payload.has("imagePath"))
        assertFalse(payload.has("cost"))
        assertFalse(payload.has("costPrice"))
        assertFalse(payload.has("costPriceMinor"))
        assertEquals(2, repository.observePendingCount("shop-a").first())
    }

    @Test
    fun cnyProductPayloadUsesDecimalMoneyAndKeepsCostOutOfProductDocument() = runBlocking {
        val product = ProductEntity(
            shopId = "shop-cny",
            name = "LED Strip",
            sku = "CNY-001",
            barcode = "6900001",
            category = "Lighting",
            unit = "m",
            stockMilli = 2500,
            alertMilli = 1500,
            currencyCode = "CNY",
            retailPriceMinor = 12345,
            wholesalePriceMinor = 11000,
            costPriceMinor = 9000,
            imageUrl = "data:image/jpeg;base64,AA==",
            imagePath = ""
        )

        repository.saveProduct(product, isNew = true)
        val payload = org.json.JSONObject(
            database.syncOutbox().pendingBatch("shop-cny", 10).single().payloadJson
        )

        assertEquals(2.5, payload.getDouble("stock"), 0.000001)
        assertEquals(1.5, payload.getDouble("alert"), 0.000001)
        assertEquals("CNY", payload.getString("currencyCode"))
        assertEquals(123.45, payload.getDouble("retail"), 0.000001)
        assertEquals(110.0, payload.getDouble("wholesale"), 0.000001)
        assertEquals("data:image/jpeg;base64,AA==", payload.getString("imageUrl"))
        assertEquals(product.id, payload.getString("id"))
        assertEquals("shop-cny", payload.getString("shopId"))
        assertFalse(payload.has("imagePath"))
        assertFalse(payload.has("cost"))
        assertFalse(payload.has("costPrice"))
        assertFalse(payload.has("costPriceMinor"))
    }

    @Test
    fun managerProductCostIsQueuedSeparatelyFromPublicProductRecord() = runBlocking {
        val product = ProductEntity(
            shopId = "shop-cny",
            name = "LED Strip",
            sku = "CNY-COST-001",
            currencyCode = "CNY",
            retailPriceMinor = 12345,
            wholesalePriceMinor = 11000,
            costPriceMinor = 9000
        )

        repository.saveProduct(product, isNew = true, syncCost = true)

        val pending = database.syncOutbox().pendingBatch("shop-cny", 10)
        assertEquals(listOf("product", "productCost"), pending.map { it.entityType })
        val productPayload = org.json.JSONObject(pending[0].payloadJson)
        val costPayload = org.json.JSONObject(pending[1].payloadJson)
        assertFalse(productPayload.has("cost"))
        assertFalse(productPayload.has("costPriceMinor"))
        assertEquals(product.id, costPayload.getString("id"))
        assertEquals("shop-cny", costPayload.getString("shopId"))
        assertEquals("CNY", costPayload.getString("currencyCode"))
        assertEquals(90.0, costPayload.getDouble("cost"), 0.000001)
        assertEquals(2, repository.observePendingCount("shop-cny").first())
    }

    @Test
    fun costIsNotQueuedWhenTheEditorDoesNotHaveCostPermission() = runBlocking {
        val product = ProductEntity(
            shopId = "shop-a",
            name = "Switch",
            sku = "NO-COST-PERMISSION",
            costPriceMinor = 5000
        )

        repository.saveProduct(product, isNew = true, syncCost = false)

        val pending = database.syncOutbox().pendingBatch("shop-a", 10)
        assertEquals(1, pending.size)
        assertEquals("product", pending.single().entityType)
        assertFalse(org.json.JSONObject(pending.single().payloadJson).has("cost"))
    }

    @Test
    fun duplicateSkuFailureRollsBackOutboxInsert() = runBlocking {
        val first = ProductEntity(shopId = "shop-a", name = "Switch", sku = "AK-SW-1")
        repository.saveProduct(first, isNew = true)

        val duplicate = ProductEntity(shopId = "shop-a", name = "Duplicate Switch", sku = "AK-SW-1")
        val failure = runCatching { repository.saveProduct(duplicate, isNew = true) }

        assertTrue(failure.isFailure)
        assertEquals(1, repository.observePendingCount("shop-a").first())
        assertEquals(1, database.products().observeActiveCount("shop-a").first())
        assertEquals(1, database.syncOutbox().pendingBatch("shop-a", 20).size)
    }

    @Test
    fun archiveAndRestoreAreQueuedWithTheLocalProductChange() = runBlocking {
        val product = ProductEntity(shopId = "shop-a", name = "Socket", sku = "AK-SOCKET-1")
        repository.saveProduct(product, isNew = true)

        repository.setArchived(product.id, "shop-a", archived = true, updatedAtMillis = 200L)
        repository.setArchived(product.id, "shop-a", archived = false, updatedAtMillis = 300L)

        val pending = database.syncOutbox().pendingBatch("shop-a", 20)
        assertEquals(listOf("UPSERT", "ARCHIVE", "RESTORE"), pending.map { it.operationType })
        val archivePayload = org.json.JSONObject(pending[1].payloadJson)
        val restorePayload = org.json.JSONObject(pending[2].payloadJson)
        assertTrue(archivePayload.getBoolean("archived"))
        assertFalse(restorePayload.getBoolean("archived"))
        assertEquals(product.id, archivePayload.getString("id"))
        assertEquals("shop-a", restorePayload.getString("shopId"))
        assertEquals(1, database.products().observeActiveCount("shop-a").first())
        assertEquals(false, database.products().observeSearch("shop-a", "", false).first().single().archived)
    }

    @Test
    fun missingProductArchiveDoesNotCreateAnOutboxOperation() = runBlocking {
        val failure = runCatching {
            repository.setArchived("missing-id", "shop-a", archived = true)
        }

        assertTrue(failure.isFailure)
        assertTrue(database.syncOutbox().pendingBatch("shop-a", 20).isEmpty())
        assertEquals(0, repository.observePendingCount("shop-a").first())
    }

    @Test
    fun invalidProductValuesAreRejectedBeforeAnyLocalOrOutboxWrite() = runBlocking {
        val invalidStock = ProductEntity(
            shopId = "shop-a",
            name = "Invalid Stock",
            sku = "BAD-STOCK",
            stockMilli = -1
        )
        val invalidPrice = ProductEntity(
            shopId = "shop-a",
            name = "Invalid Price",
            sku = "BAD-PRICE",
            retailPriceMinor = -1
        )

        assertTrue(runCatching { repository.saveProduct(invalidStock, isNew = true) }.isFailure)
        assertTrue(runCatching { repository.saveProduct(invalidPrice, isNew = true) }.isFailure)
        assertEquals(0, database.products().observeActiveCount("shop-a").first())
        assertTrue(database.syncOutbox().pendingBatch("shop-a", 20).isEmpty())
    }
}
class NativeShopAccessPolicyTest {
    private val now = 1_800_000_000_000L

    @Test
    fun platformOwnerRequiresExactVerifiedGoogleIdentityAndOwnUidPath() {
        val allowed = NativeAccessSnapshot(
            uid = "platform-owner-uid",
            email = NativeShopAccessPolicy.PLATFORM_OWNER_EMAIL,
            emailVerified = true,
            providerId = "google.com",
            shopId = "platform-owner-uid",
            role = "owner",
            licenseActive = false,
            nowEpochMillis = now
        )
        assertEquals(NativeShopRole.PLATFORM_OWNER, NativeShopAccessPolicy.resolve(allowed)?.role)
        assertNull(NativeShopAccessPolicy.resolve(allowed.copy(providerId = "password")))
        assertNull(NativeShopAccessPolicy.resolve(allowed.copy(emailVerified = false)))
        assertNull(NativeShopAccessPolicy.resolve(allowed.copy(shopId = "another-shop")))
    }

    @Test
    fun primaryShopOwnerNeedsVerifiedGoogleAndActiveServerLicense() {
        val owner = NativeAccessSnapshot(
            uid = "shop-a",
            email = "owner@example.com",
            emailVerified = true,
            providerId = "google.com",
            shopId = "shop-a",
            role = "owner",
            licenseActive = true,
            nowEpochMillis = now
        )
        assertEquals(NativeShopRole.OWNER, NativeShopAccessPolicy.resolve(owner)?.role)
        assertNull(NativeShopAccessPolicy.resolve(owner.copy(licenseActive = false)))
        assertNull(NativeShopAccessPolicy.resolve(owner.copy(providerId = "password")))
    }

    @Test
    fun secondaryOwnerAndStaffRequireExactActiveMembershipAndLicense() {
        val manager = NativeAccessSnapshot(
            uid = "manager-uid",
            email = "manager@example.com",
            emailVerified = true,
            providerId = "google.com",
            shopId = "shop-a",
            role = "manager",
            membershipUid = "manager-uid",
            membershipShopId = "shop-a",
            membershipRole = "manager",
            membershipStatus = "active",
            licenseActive = true,
            nowEpochMillis = now
        )
        assertEquals(NativeShopRole.MANAGER, NativeShopAccessPolicy.resolve(manager)?.role)
        assertNull(NativeShopAccessPolicy.resolve(manager.copy(membershipShopId = "shop-b")))
        assertNull(NativeShopAccessPolicy.resolve(manager.copy(membershipStatus = "suspended")))
        assertNull(NativeShopAccessPolicy.resolve(manager.copy(membershipRole = "cashier")))
        assertNull(NativeShopAccessPolicy.resolve(manager.copy(licenseActive = false)))
        assertNull(NativeShopAccessPolicy.resolve(manager.copy(emailVerified = false)))
    }

    @Test
    fun merchantCodeStaffCannotEnterThroughGenericGoogleMemberPath() {
        val code = "A1B2C3D4E5F6"
        val merchant = NativeAccessSnapshot(
            uid = "merchant-uid",
            email = NativeShopAccessPolicy.merchantEmailForCode(code)!!,
            emailVerified = true,
            providerId = "password",
            shopId = "shop-a",
            role = "cashier",
            membershipUid = "merchant-uid",
            membershipShopId = "shop-a",
            membershipRole = "cashier",
            membershipStatus = "active",
            licenseActive = true,
            merchantStaff = true,
            merchantCodeAuthenticated = false,
            merchantCode = code,
            merchantCodeHash = NativeShopAccessPolicy.merchantCodeHash(code),
            nowEpochMillis = now
        )

        assertNull(NativeShopAccessPolicy.resolve(merchant))
        assertEquals(NativeShopRole.CASHIER,
            NativeShopAccessPolicy.resolve(merchant.copy(merchantCodeAuthenticated = true))?.role)
        assertNull(NativeShopAccessPolicy.resolve(merchant.copy(
            merchantCodeAuthenticated = true,
            membershipStatus = "suspended"
        )))
        assertNull(NativeShopAccessPolicy.resolve(merchant.copy(
            merchantCodeAuthenticated = true,
            merchantCodeHash = "wrong-hash"
        )))
        assertNull(NativeShopAccessPolicy.resolve(merchant.copy(
            merchantCodeAuthenticated = true,
            providerId = "google.com"
        )))
    }

    @Test
    fun merchantCodeMapsToTheWorkerAccountAndSha256Hash() {
        val code = "A1B2C3D4E5F6"
        assertEquals("staff.a1b2c3d4e5f6@akstaff.app", NativeShopAccessPolicy.merchantEmailForCode(code))
        assertEquals(
            "8ec2ba71a9cf0e2f802779698e4a2deaa81686e4462da41befe2d6bc8fae3123",
            NativeShopAccessPolicy.merchantCodeHash("A1B2C3D4E5F6")
        )
        assertTrue(NativeShopAccessPolicy.verifyMerchantCode(
            code,
            "staff.a1b2c3d4e5f6@akstaff.app",
            NativeShopAccessPolicy.merchantCodeHash(code)!!
        ))
        assertFalse(NativeShopAccessPolicy.verifyMerchantCode(
            code,
            "staff.other@akstaff.app",
            NativeShopAccessPolicy.merchantCodeHash(code)!!
        ))
        assertNull(NativeShopAccessPolicy.merchantEmailForCode("BAD"))
        assertNull(NativeShopAccessPolicy.merchantCodeHash("BAD"))
    }

    @Test
    fun directPosPermissionMatrixMatchesSensitiveCostAndCashierLimits() {
        assertTrue(NativeShopAccessPolicy.canRead(NativeShopRole.CASHIER, "productCosts").not())
        assertTrue(NativeShopAccessPolicy.canRead(NativeShopRole.EMPLOYEE, "productCosts").not())
        assertTrue(NativeShopAccessPolicy.canRead(NativeShopRole.MANAGER, "productCosts"))
        assertTrue(NativeShopAccessPolicy.canCreate(NativeShopRole.CASHIER, "sales"))
        assertTrue(NativeShopAccessPolicy.canCreate(NativeShopRole.EMPLOYEE, "sales"))
        assertFalse(NativeShopAccessPolicy.canCreate(NativeShopRole.CASHIER, "payments"))
        assertTrue(NativeShopAccessPolicy.canRead(NativeShopRole.CASHIER, "payments"))
        assertFalse(NativeShopAccessPolicy.canUpdate(NativeShopRole.CASHIER, "products", setOf("retail")))
        assertTrue(NativeShopAccessPolicy.canUpdate(NativeShopRole.CASHIER, "products", setOf("stock")))
        assertTrue(NativeShopAccessPolicy.canUpdate(NativeShopRole.MANAGER, "products", setOf("retail", "stock")))
        assertFalse(NativeShopAccessPolicy.canApplySaleDiscount(NativeShopRole.CASHIER, 100.0))
        assertTrue(NativeShopAccessPolicy.canApplySaleDiscount(NativeShopRole.CASHIER, 0.0))
        assertFalse(NativeShopAccessPolicy.canCreateStockMovement(NativeShopRole.EMPLOYEE, "ADJUSTMENT", 1.0))
        assertTrue(NativeShopAccessPolicy.canCreateStockMovement(NativeShopRole.EMPLOYEE, "SALE_OUT", -1.0))
    }

    @Test
    fun versionedWorkspaceAndDirectPosRulesRemainSeparate() {
        assertFalse(NativeShopAccessPolicy.canWriteVersionedWorkspace(NativeShopRole.MANAGER, "products"))
        assertTrue(NativeShopAccessPolicy.canWriteVersionedWorkspace(NativeShopRole.CASHIER, "products"))
        assertFalse(NativeShopAccessPolicy.canWriteVersionedWorkspace(NativeShopRole.EMPLOYEE, "people"))
        assertTrue(NativeShopAccessPolicy.canWriteWorkspaceMeta(NativeShopRole.CASHIER))
    }
}

class NativeFirebaseBuildConfigTest {
    @Test
    fun registeredFirebaseConfigurationIsIncludedInTheNativeApk() {
        assertEquals("com.ak.hardware.sales", BuildConfig.APPLICATION_ID)
        assertFalse(BuildConfig.AK_FIREBASE_API_KEY.isBlank())
        assertEquals("1:1046694954841:android:f1c9d2daeaa9358c33ae48", BuildConfig.AK_FIREBASE_APP_ID)
        assertEquals("ak-onlin-sales", BuildConfig.AK_FIREBASE_PROJECT_ID)
        assertEquals("1046694954841", BuildConfig.AK_FIREBASE_SENDER_ID)
        assertTrue(BuildConfig.AK_GOOGLE_WEB_CLIENT_ID.endsWith(".apps.googleusercontent.com"))
    }
}

