package com.aksale.nativeapp

import android.content.Context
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
