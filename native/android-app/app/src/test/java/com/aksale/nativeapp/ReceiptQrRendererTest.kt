package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ReceiptQrRendererTest {
    @Test fun generatedQrCanBeDecodedBackToReceiptReference() {
        val payload = "AKSALE:SHOP-001:RECEIPT-20261223-0001"
        val bitmap = ReceiptQrRenderer.render(payload, 240)
        try {
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            val source = RGBLuminanceSource(bitmap.width, bitmap.height, pixels)
            val decoded = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)))
            assertEquals(payload, decoded.text)
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun embedsQrAtBottomOfReceiptBitmap() {
        val base = ReceiptData(
            shopName = "AK Hardware",
            receiptNumber = "QR-01",
            dateText = "2026-12-23",
            currencyCode = "MMK",
            lines = listOf(ReceiptLine("Item", 1000, 1000, 1000)),
            subtotalMinor = 1000,
            discountMinor = 0,
            totalMinor = 1000,
            payments = listOf(ReceiptPayment("CASH", 1000))
        )
        val withoutQr = ReceiptBitmapRenderer.render(base)
        val withQr = ReceiptBitmapRenderer.render(base.copy(qrPayload = "AKSALE:QR-01"))
        try {
            assertTrue(withQr.height > withoutQr.height)
            assertEquals(withoutQr.width, withQr.width)
            assertTrue(hasDarkPixelInBottomBlock(withQr, withoutQr.height))
        } finally {
            withoutQr.recycle()
            withQr.recycle()
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsEmptyQrPayload() {
        ReceiptQrRenderer.render(" ")
    }

    private fun hasDarkPixelInBottomBlock(bitmap: Bitmap, startY: Int): Boolean {
        for (y in startY until bitmap.height) {
            for (x in 0 until bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                if (Color.red(pixel) < 240) return true
            }
        }
        return false
    }
}
