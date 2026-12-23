package com.aksale.nativeapp

import android.graphics.Bitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket

/**
 * Sends ESC/POS raster data to a network printer (commonly TCP port 9100).
 * Caller must obtain the printer's IP address from the shop's printer settings.
 */
object EscPosNetworkPrinter {
    @Throws(IOException::class)
    suspend fun print(
        host: String,
        bitmap: Bitmap,
        port: Int = 9100,
        connectTimeoutMs: Int = 5000,
        readTimeoutMs: Int = 5000,
        cutAfter: Boolean = false,
        feedLines: Int = 3
    ): Int {
        require(host.isNotBlank()) { "Printer IP address or host is required." }
        require(port in 1..65535) { "Printer port is invalid." }
        require(connectTimeoutMs in 1..60000) { "Connection timeout is invalid." }
        require(readTimeoutMs in 1..60000) { "Socket timeout is invalid." }

        val payload = EscPosRasterEncoder.encode(bitmap, cutAfter, feedLines)
        return withContext(Dispatchers.IO) {
            Socket().use { socket ->
                socket.tcpNoDelay = true
                socket.soTimeout = readTimeoutMs
                socket.connect(InetSocketAddress(host.trim(), port), connectTimeoutMs)
                socket.getOutputStream().use { output ->
                    output.write(payload)
                    output.flush()
                }
            }
            payload.size
        }
    }
}
