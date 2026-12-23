package com.aksale.nativeapp

import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReceiptBitmapRendererTest {
    private fun sample() = ReceiptData(
        shopName = "AK Hardware",
        receiptNumber = "R-002",
        dateText = "2026-12-23",
        currencyCode = "MMK",
        lines = listOf(ReceiptLine("မြန်မာပစ္စည်း", 1000, 2500, 2500)),
        subtotalMinor = 2500,
        discountMinor = 0,
        totalMinor = 2500,
        payments = listOf(ReceiptPayment("CASH", 2500))
    )

    @Test fun renders58MillimeterReceiptTo384DotBitmap() {
        val bitmap = ReceiptBitmapRenderer.render(sample())
        try {
            assertEquals(384, bitmap.width)
            assertTrue(bitmap.height > 0)
            assertEquals(Color.WHITE, bitmap.getPixel(0, 0))
            assertTrue(hasDarkPixel(bitmap))
        } finally {
            bitmap.recycle()
        }
    }

    @Test fun renders80MillimeterReceiptTo576DotBitmap() {
        val bitmap = ReceiptBitmapRenderer.render(sample(), ReceiptWidth.MM_80)
        try {
            assertEquals(576, bitmap.width)
            assertTrue(bitmap.height > 0)
            assertTrue(hasDarkPixel(bitmap))
        } finally {
            bitmap.recycle()
        }
    }

    private fun hasDarkPixel(bitmap: android.graphics.Bitmap): Boolean {
        for (y in 0 until bitmap.height) {
            for (x in 0 until bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                if (Color.red(pixel) < 240 || Color.green(pixel) < 240 || Color.blue(pixel) < 240) {
                    return true
                }
            }
        }
        return false
    }
}
