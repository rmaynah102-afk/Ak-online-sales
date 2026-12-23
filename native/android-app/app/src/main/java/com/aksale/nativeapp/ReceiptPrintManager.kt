package com.aksale.nativeapp

import android.content.Context
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.PageRange
import android.print.PrintJob
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException

/**
 * Uses Android's installed print services as a printer-independent fallback.
 * Bluetooth/Wi-Fi ESC-POS direct transport remains a separate implementation.
 */
object ReceiptPrintManager {
    fun print(
        context: Context,
        data: ReceiptData,
        width: ReceiptWidth = ReceiptWidth.MM_58
    ): PrintJob {
        val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager
            ?: throw IllegalStateException("Android print service is unavailable.")
        val pdf = ReceiptPdfExporter.export(context, data, width)
        val adapter = ReceiptPdfPrintAdapter(pdf, data.receiptNumber)
        val attributes = PrintAttributes.Builder()
            .setMediaSize(PrintAttributes.MediaSize.UNKNOWN_PORTRAIT)
            .setResolution(PrintAttributes.Resolution("ak-sale", "AK Sale", 203, 203))
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .build()
        return try {
            manager.print("AK Sale ${data.receiptNumber}", adapter, attributes)
        } catch (error: Exception) {
            pdf.delete()
            throw error
        }
    }
}

private class ReceiptPdfPrintAdapter(
    private val pdf: File,
    private val receiptNumber: String
) : PrintDocumentAdapter() {
    override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes,
        cancellationSignal: CancellationSignal,
        callback: LayoutResultCallback,
        extras: Bundle?
    ) {
        if (cancellationSignal.isCanceled) {
            callback.onLayoutCancelled()
            return
        }
        callback.onLayoutFinished(
            PrintDocumentInfo.Builder("AK-Sale-$receiptNumber.pdf")
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(1)
                .build(),
            oldAttributes != newAttributes
        )
    }

    override fun onWrite(
        pages: Array<out PageRange>,
        destination: ParcelFileDescriptor,
        cancellationSignal: CancellationSignal,
        callback: WriteResultCallback
    ) {
        if (cancellationSignal.isCanceled) {
            callback.onWriteCancelled()
            return
        }
        try {
            FileInputStream(pdf).use { input ->
                FileOutputStream(destination.fileDescriptor).use { output ->
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    while (true) {
                        if (cancellationSignal.isCanceled) {
                            callback.onWriteCancelled()
                            return
                        }
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                    output.flush()
                }
            }
            callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
        } catch (error: IOException) {
            callback.onWriteFailed(error.message ?: "Unable to write receipt PDF.")
        } finally {
            try { destination.close() } catch (_: IOException) { }
            pdf.delete()
        }
    }

    override fun onFinish() {
        pdf.delete()
        super.onFinish()
    }
}
