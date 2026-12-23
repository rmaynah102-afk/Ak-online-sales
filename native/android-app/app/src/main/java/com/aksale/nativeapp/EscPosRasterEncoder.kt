package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Color
import java.io.ByteArrayOutputStream

/** Encodes a monochrome bitmap using the ESC/POS GS v 0 raster command. */
object EscPosRasterEncoder {
    fun encode(
        bitmap: Bitmap,
        cutAfter: Boolean = false,
        feedLines: Int = 3,
        threshold: Int = 160
    ): ByteArray {
        require(!bitmap.isRecycled) { "Receipt bitmap has already been recycled." }
        require(bitmap.width > 0 && bitmap.height > 0) { "Receipt bitmap dimensions are invalid." }
        require(bitmap.width <= 65535 && bitmap.height <= 65535) { "Receipt bitmap exceeds ESC/POS raster limits." }
        require(feedLines in 0..255) { "Feed line count must be between 0 and 255." }
        require(threshold in 0..255) { "Monochrome threshold must be between 0 and 255." }

        val widthBytes = (bitmap.width + 7) / 8
        val output = ByteArrayOutputStream()
        output.write(byteArrayOf(0x1B, 0x40)) // Initialize printer.
        output.write(byteArrayOf(
            0x1D, 0x76, 0x30, 0x00,
            (widthBytes and 0xFF).toByte(),
            ((widthBytes shr 8) and 0xFF).toByte(),
            (bitmap.height and 0xFF).toByte(),
            ((bitmap.height shr 8) and 0xFF).toByte()
        ))

        val row = ByteArray(widthBytes)
        for (y in 0 until bitmap.height) {
            row.fill(0)
            for (x in 0 until bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                val luminance = (Color.red(pixel) * 299 + Color.green(pixel) * 587 +
                    Color.blue(pixel) * 114) / 1000
                if (luminance < threshold) {
                    val index = x / 8
                    row[index] = (row[index].toInt() or (0x80 shr (x % 8))).toByte()
                }
            }
            output.write(row)
        }
        if (feedLines > 0) output.write(byteArrayOf(0x1B, 0x64, feedLines.toByte()))
        if (cutAfter) output.write(byteArrayOf(0x1D, 0x56, 0x00))
        return output.toByteArray()
    }
}
