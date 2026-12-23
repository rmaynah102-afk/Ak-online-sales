package com.aksale.nativeapp

import android.graphics.Bitmap
import android.graphics.Color
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EscPosNetworkPrinterTest {
    @Test
    fun sendsEscPosRasterPayloadToTcpPrinter() {
        runBlocking {
            val server = ServerSocket(0)
            val received = ByteArrayOutputStream()
            val worker = thread {
                server.accept().use { client ->
                    client.getInputStream().copyTo(received)
                }
                server.close()
            }
            val bitmap = Bitmap.createBitmap(8, 1, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            bitmap.setPixel(0, 0, Color.BLACK)

            val sent = EscPosNetworkPrinter.print(
                host = "127.0.0.1",
                bitmap = bitmap,
                port = server.localPort,
                connectTimeoutMs = 2000,
                feedLines = 0
            )
            worker.join(2000)

            assertTrue(sent > 0)
            assertEquals(sent, received.size())
            assertEquals(0x1B.toByte(), received.toByteArray()[0])
            assertEquals(0x40.toByte(), received.toByteArray()[1])
            bitmap.recycle()
            server.close()
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsInvalidPrinterPort() {
        runBlocking {
            val bitmap = Bitmap.createBitmap(8, 1, Bitmap.Config.ARGB_8888)
            try {
                EscPosNetworkPrinter.print("127.0.0.1", bitmap, port = 70000)
            } finally {
                bitmap.recycle()
            }
        }
    }
}
