package com.aksale.nativeapp

import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReceiptPdfExporterTest {
    @Test fun exportsNonEmptyPdfWithValidHeader() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        val data = ReceiptData(
            shopName = "AK Hardware",
            receiptNumber = "PDF-TEST-01",
            dateText = "2026-12-23",
            currencyCode = "MMK",
            lines = listOf(ReceiptLine("မြန်မာပစ္စည်း", 1000, 1500, 1500)),
            subtotalMinor = 1500,
            discountMinor = 0,
            totalMinor = 1500,
            payments = listOf(ReceiptPayment("CASH", 1500))
        )
        val file = ReceiptPdfExporter.export(app, data, fileName = "receipt-pdf-test-01.pdf")
        try {
            assertTrue(file.isFile)
            assertTrue(file.length() > 100)
            val header = file.inputStream().use { input ->
                ByteArray(5).also { input.read(it) }.toString(Charsets.US_ASCII)
            }
            assertTrue(header.startsWith("%PDF-"))
        } finally {
            file.delete()
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsPdfPathTraversal() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        val data = ReceiptData(
            shopName = "AK",
            receiptNumber = "X",
            dateText = "2026-12-23",
            currencyCode = "MMK",
            lines = listOf(ReceiptLine("Item", 1000, 100, 100)),
            subtotalMinor = 100,
            discountMinor = 0,
            totalMinor = 100,
            payments = listOf(ReceiptPayment("CASH", 100))
        )
        ReceiptPdfExporter.export(app, data, fileName = "../outside.pdf")
    }
}
