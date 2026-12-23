package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import kotlin.math.ceil
import kotlin.math.min

/**
 * Rasterizes receipt rows with Android's Unicode text engine. This is the
 * printer-safe path for Myanmar glyphs; do not encode Myanmar text as ESC/POS
 * legacy code-page bytes.
 */
object ReceiptBitmapRenderer {
    fun render(
        data: ReceiptData,
        width: ReceiptWidth = ReceiptWidth.MM_58,
        dotsPerLine: Int = defaultDots(width),
        marginDots: Int = 12,
        textSizePx: Float = 20f
    ): Bitmap {
        require(dotsPerLine > 0) { "Printer dot width must be positive." }
        require(marginDots >= 0 && marginDots * 2 < dotsPerLine) { "Receipt margins are invalid." }
        require(textSizePx > 0f) { "Receipt text size must be positive." }

        val rows = ReceiptLayout.render(data, width)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            color = Color.BLACK
            textSize = textSizePx
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
            style = Paint.Style.FILL
        }
        val lineHeight = ceil(textSizePx * 1.5f).toInt().coerceAtLeast(1)
        val bitmapHeight = (rows.size * lineHeight + marginDots * 2).coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(dotsPerLine, bitmapHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)

        val availableWidth = (dotsPerLine - marginDots * 2).toFloat()
        var baseline = marginDots.toFloat() - paint.fontMetrics.ascent
        rows.forEach { row ->
            val text = row.trimEnd()
            if (text.isNotEmpty()) {
                val measured = paint.measureText(text)
                val scaleX = if (measured > availableWidth && measured > 0f) {
                    min(1f, availableWidth / measured)
                } else 1f
                canvas.save()
                canvas.translate(marginDots.toFloat(), 0f)
                canvas.scale(scaleX, 1f, 0f, baseline)
                canvas.drawText(text, 0f, baseline, paint)
                canvas.restore()
            }
            baseline += lineHeight
        }
        return bitmap
    }

    fun defaultDots(width: ReceiptWidth): Int = when (width) {
        ReceiptWidth.MM_58 -> 384
        ReceiptWidth.MM_80 -> 576
        ReceiptWidth.CUSTOM_42 -> 336
        ReceiptWidth.CUSTOM_56 -> 448
    }
}
