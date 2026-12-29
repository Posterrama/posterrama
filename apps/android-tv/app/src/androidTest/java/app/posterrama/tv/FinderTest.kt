package app.posterrama.tv

import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

/** Finds a server on an unusual port, because it says where it is */
@RunWith(AndroidJUnit4::class)
class FinderTest {

    @Test
    fun findsAServerThatSaysWhereItIs() {
        val health = """{"status":"ok","service":"posterrama"}"""
        val socket = ServerSocket(0)
        thread(isDaemon = true) {
            while (!socket.isClosed) runCatching {
                socket.accept().use { client ->
                    val lines = client.getInputStream().bufferedReader()
                    while (!lines.readLine().isNullOrEmpty()) Unit
                    client.getOutputStream().write(
                        "HTTP/1.1 200 OK\r\nContent-Length: ${health.length}\r\nConnection: close\r\n\r\n$health".toByteArray(),
                    )
                }
            }
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val nsd = context.getSystemService(NsdManager::class.java)
        val registration = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) = Unit
            override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) = Unit
            override fun onServiceUnregistered(info: NsdServiceInfo) = Unit
            override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) = Unit
        }
        nsd.registerService(
            NsdServiceInfo().apply {
                serviceName = "Posterrama on test"
                serviceType = Finder.SERVICE
                port = socket.localPort
            },
            NsdManager.PROTOCOL_DNS_SD,
            registration,
        )
        var found: Finder.Found? = null
        val done = CountDownLatch(1)
        val finder = Finder(context)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            finder.start(
                onFound = {
                    if (it.address.port == socket.localPort) {
                        found = it
                        done.countDown()
                    }
                },
                onDone = done::countDown,
            )
        }
        done.await(15, TimeUnit.SECONDS)
        finder.stop()
        nsd.unregisterService(registration)
        socket.close()
        assertNotNull(found)
        assertEquals("Posterrama on test", found?.name)
    }
}
