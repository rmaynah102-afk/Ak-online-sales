package com.aksale.nativeapp

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.pdf.PdfDocument
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** Exports a single receipt as a one-page PDF using the same Unicode raster. */
object ReceiptPdfExporter {
    @Throws(IOException::class)
    fun export(
        context: Context,
        data: ReceiptData,
        width: ReceiptWidth = ReceiptWidth.MM_58,
        fileName: String = "receipt-${safeFilePart(data.receiptNumber)}.pdf"
    ): File {
        require(fileName.endsWith(".pdf", ignoreCase = true)) { "PDF file name must end in .pdf." }
        require(fileName == File(fileName).name && fileName != "." && fileName != "..") {
            "PDF file name must not contain a directory path."
        }
        val bitmap = ReceiptBitmapRenderer.render(data, width)
        val document = PdfDocument()
        try {
            val pageInfo = PdfDocument.PageInfo.Builder(bitmap.width, bitmap.height, 1).create()
            val page = document.startPage(pageInfo)
            page.canvas.drawBitmap(bitmap, null, Rect(0, 0, bitmap.width, bitmap.height), null)
            document.finishPage(page)

            val directory = File(context.cacheDir, "ak-sale/receipts")
            if (!directory.exists() && !directory.mkdirs()) {
                throw IOException("Unable to create receipt export directory.")
            }
            val output = File(directory, fileName)
            FileOutputStream(output).use { stream -> document.writeTo(stream) }
            if (!output.isFile || output.length() == 0L) {
                output.delete()
                throw IOException("PDF receipt export produced an empty file.")
            }
            return output
        } catch (error: Exception) {
            throw error
        } finally {
            document.close()
            bitmap.recycle()
        }
    }

    private fun safeFilePart(value: String): String =
        value.replace(Regex("[^A-Za-z0-9._-]"), "_").take(64).ifBlank { "receipt" }
}
