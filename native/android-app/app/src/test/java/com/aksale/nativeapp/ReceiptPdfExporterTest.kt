package com.aksale.nativeapp

import org.junit.Test
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.junit.runner.RunWith

/**
 * PdfDocument's native implementation is not faithfully emulated by Robolectric.
 * File generation and PDF header verification must run on an Android device;
 * these unit tests cover the filename safety contract only.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ReceiptPdfExporterTest {
    private fun sample() = ReceiptData(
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

    @Test(expected = IllegalArgumentException::class)
    fun rejectsPdfPathTraversal() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        ReceiptPdfExporter.export(app, sample(), fileName = "../outside.pdf")
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsNonPdfFileName() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        ReceiptPdfExporter.export(app, sample(), fileName = "receipt.txt")
    }
}
