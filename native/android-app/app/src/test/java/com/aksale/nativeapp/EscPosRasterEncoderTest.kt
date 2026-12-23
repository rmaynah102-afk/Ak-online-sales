package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EscPosRasterEncoderTest {
    @Test fun encodesRasterHeaderAndMonochromeBits() {
        val bitmap = Bitmap.createBitmap(9, 1, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        bitmap.setPixel(0, 0, Color.BLACK)
        bitmap.setPixel(8, 0, Color.BLACK)
        val bytes = EscPosRasterEncoder.encode(bitmap, feedLines = 0)
        assertEquals(12, bytes.size)
        assertEquals(0x1B.toByte(), bytes[0])
        assertEquals(0x40.toByte(), bytes[1])
        assertEquals(0x1D.toByte(), bytes[2])
        assertEquals(0x76.toByte(), bytes[3])
        assertEquals(2.toByte(), bytes[6])
        assertEquals(1.toByte(), bytes[8])
        assertEquals(0x80.toByte(), bytes[10])
        assertEquals(0x80.toByte(), bytes[11])
    }

    @Test fun appendsFeedAndOptionalCutCommands() {
        val bitmap = Bitmap.createBitmap(8, 1, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        val bytes = EscPosRasterEncoder.encode(bitmap, cutAfter = true, feedLines = 2)
        assertTrue(bytes.takeLast(6).toByteArray().contentEquals(
            byteArrayOf(0x1B, 0x64, 0x02, 0x1D, 0x56, 0x00)
        ))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsInvalidFeedCount() {
        val bitmap = Bitmap.createBitmap(8, 1, Bitmap.Config.ARGB_8888)
        EscPosRasterEncoder.encode(bitmap, feedLines = 256)
    }
}
