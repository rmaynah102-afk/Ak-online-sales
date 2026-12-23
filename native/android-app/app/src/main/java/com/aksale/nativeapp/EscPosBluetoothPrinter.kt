package com.aksale.nativeapp

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.UUID

/** Direct Bluetooth Classic SPP transport for paired ESC/POS printers. */
object EscPosBluetoothPrinter {
    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

    @Throws(IOException::class, SecurityException::class)
    @SuppressLint("MissingPermission")
    suspend fun print(
        context: Context,
        macAddress: String,
        bitmap: Bitmap,
        connectTimeoutMs: Int = 10000,
        cutAfter: Boolean = false,
        feedLines: Int = 3
    ): Int {
        require(macAddress.matches(Regex("(?i)^[0-9a-f]{2}(:[0-9a-f]{2}){5}$"))) {
            "Bluetooth printer MAC address is invalid."
        }
        require(connectTimeoutMs in 1..60000) { "Connection timeout is invalid." }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
        ) {
            throw SecurityException("Bluetooth connect permission has not been granted.")
        }

        val payload = EscPosRasterEncoder.encode(bitmap, cutAfter, feedLines)
        return withContext(Dispatchers.IO) {
            val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
                ?: throw IOException("Bluetooth service is unavailable.")
            val adapter = manager.adapter ?: throw IOException("This device does not support Bluetooth.")
            if (!adapter.isEnabled) throw IOException("Bluetooth is turned off.")
            val device = adapter.getRemoteDevice(macAddress.uppercase())
            val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
            try {
                socket.connect()
                socket.outputStream.use { output ->
                    output.write(payload)
                    output.flush()
                }
            } finally {
                try { socket.close() } catch (_: IOException) { }
            }
            payload.size
        }
    }
}
