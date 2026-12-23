package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Color
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel

/** Creates a high-contrast QR bitmap for a receipt reference or verification URL. */
object ReceiptQrRenderer {
    fun render(payload: String, sizeDots: Int = 160): Bitmap {
        require(payload.isNotBlank()) { "QR payload is required." }
        require(payload.length <= 2048) { "QR payload is too long." }
        require(sizeDots in 64..1024) { "QR size must be between 64 and 1024 dots." }

        val matrix = QRCodeWriter().encode(
            payload,
            BarcodeFormat.QR_CODE,
            sizeDots,
            sizeDots,
            mapOf(
                EncodeHintType.MARGIN to 1,
                EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M
            )
        )
        return Bitmap.createBitmap(sizeDots, sizeDots, Bitmap.Config.ARGB_8888).also { bitmap ->
            for (y in 0 until sizeDots) {
                for (x in 0 until sizeDots) {
                    bitmap.setPixel(x, y, if (matrix[x, y]) Color.BLACK else Color.WHITE)
                }
            }
        }
    }
}
