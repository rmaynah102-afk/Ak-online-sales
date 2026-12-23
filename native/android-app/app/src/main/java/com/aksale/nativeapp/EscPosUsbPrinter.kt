package com.aksale.nativeapp

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.SystemClock
import java.io.IOException

/**
 * USB host transport for ESC/POS printers exposing a USB bulk OUT endpoint.
 * Call requestPermission() from a user action, then print() after Android grants it.
 */
object EscPosUsbPrinter {
    const val ACTION_USB_PERMISSION = "com.aksale.nativeapp.USB_PRINTER_PERMISSION"

    fun pairedPrinters(context: Context): List<UsbDevice> {
        val manager = usbManager(context)
        return manager.deviceList.values
            .filter { findBulkOut(it) != null }
            .sortedWith(compareBy({ it.vendorId }, { it.productId }))
    }

    fun hasPermission(context: Context, device: UsbDevice): Boolean =
        usbManager(context).hasPermission(device)

    fun requestPermission(context: Context, device: UsbDevice) {
        val manager = usbManager(context)
        require(manager.deviceList[device.deviceName]?.deviceId == device.deviceId) {
            "USB printer is no longer connected."
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val permissionIntent = PendingIntent.getBroadcast(
            context,
            device.deviceId,
            Intent(ACTION_USB_PERMISSION).setPackage(context.packageName),
            flags
        )
        manager.requestPermission(device, permissionIntent)
    }

    @Throws(IOException::class, SecurityException::class)
    fun print(
        context: Context,
        device: UsbDevice,
        bitmap: android.graphics.Bitmap,
        cutAfter: Boolean = false,
        feedLines: Int = 3,
        timeoutMs: Int = 5000
    ): Int {
        require(timeoutMs in 1..60000) { "USB transfer timeout is invalid." }
        val manager = usbManager(context)
        if (!manager.hasPermission(device)) {
            throw SecurityException("USB printer permission has not been granted.")
        }
        val target = manager.deviceList[device.deviceName]
            ?: throw IOException("USB printer is disconnected.")
        if (target.deviceId != device.deviceId) throw IOException("USB printer identity changed.")
        val selected = findBulkOut(target) ?: throw IOException("No USB bulk OUT endpoint was found.")
        val payload = EscPosRasterEncoder.encode(bitmap, cutAfter, feedLines)

        val connection = manager.openDevice(target)
            ?: throw IOException("Unable to open USB printer.")
        connection.useConnection { conn ->
            if (!conn.claimInterface(selected.first, true)) {
                throw IOException("Unable to claim USB printer interface.")
            }
            try {
                var offset = 0
                while (offset < payload.size) {
                    val count = minOf(16 * 1024, payload.size - offset)
                    val chunk = payload.copyOfRange(offset, offset + count)
                    val written = conn.bulkTransfer(selected.second, chunk, chunk.size, timeoutMs)
                    if (written <= 0) throw IOException("USB printer stopped accepting data at byte $offset.")
                    offset += written
                }
            } finally {
                conn.releaseInterface(selected.first)
            }
        }
        return payload.size
    }

    private fun findBulkOut(device: UsbDevice): Pair<UsbInterface, UsbEndpoint>? {
        for (interfaceIndex in 0 until device.interfaceCount) {
            val usbInterface = device.getInterface(interfaceIndex)
            for (endpointIndex in 0 until usbInterface.endpointCount) {
                val endpoint = usbInterface.getEndpoint(endpointIndex)
                if (endpoint.type == UsbConstants.USB_ENDPOINT_XFER_BULK &&
                    endpoint.direction == UsbConstants.USB_DIR_OUT
                ) return usbInterface to endpoint
            }
        }
        return null
    }

    private fun usbManager(context: Context): UsbManager =
        context.getSystemService(Context.USB_SERVICE) as? UsbManager
            ?: throw IllegalStateException("Android USB host service is unavailable.")

    private inline fun UsbDeviceConnection.useConnection(block: (UsbDeviceConnection) -> Unit) {
        try { block(this) } finally { close() }
    }
}
