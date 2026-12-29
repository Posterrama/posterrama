package app.posterrama.tv

import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProberTest {

    private val socket = ServerSocket(0, 5, InetAddress.getLoopbackAddress())
    private val address = ServerAddress("http", "127.0.0.1", socket.localPort)
    private var asked = ""

    @After
    fun close() = socket.close()

    private fun answer(status: String, body: String, more: String = "") = thread(isDaemon = true) {
        socket.accept().use { client ->
            val reader = client.getInputStream().bufferedReader()
            val lines = generateSequence { reader.readLine()?.takeIf(String::isNotEmpty) }.toList()
            val length = lines.firstOrNull { it.startsWith("Content-Length:", true) }?.substringAfter(": ")?.toInt() ?: 0
            val text = CharArray(length).also { reader.read(it) }
            asked = lines.joinToString("\n") + "\n\n" + String(text)
            client.getOutputStream().write(
                "HTTP/1.1 $status\r\n${more}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray(),
            )
        }
    }

    @Test
    fun `recognises Posterrama`() {
        answer("200 OK", """{"status":"ok","service":"posterrama","version":"5.0.0"}""")
        assertEquals(Prober.Answer.POSTERRAMA, Prober.ask(address))
    }

    @Test
    fun `recognises that it is something else`() {
        answer("200 OK", "<html>A router</html>")
        assertEquals(Prober.Answer.SOMETHING_ELSE, Prober.ask(address))
    }

    @Test
    fun `is not sent to another site`() {
        answer("302 Found", "", "Location: http://example.com/health\r\n")
        assertEquals(Prober.Answer.SOMETHING_ELSE, Prober.ask(address))
    }

    @Test
    fun `a proxy without a server behind it is nothing`() {
        answer("502 Bad Gateway", "<html>Bad Gateway</html>")
        assertEquals(Prober.Answer.NOTHING, Prober.ask(address))
        socket.close()
        assertEquals(Prober.Answer.NOTHING, Prober.ask(address))
    }

    @Test
    fun `does not go outside the house without https`() {
        assertEquals(Prober.Answer.NOT_SAFE, Prober.ask(ServerAddress("http", "8.8.8.8", 80)))
    }

    @Test
    fun `asks whether a server knows this screen`() {
        answer("200 OK", """{"valid":false,"isRegistered":true,"reason":"secret_required"}""")
        assertTrue(Prober.knows(address, "tv-1"))
        assertTrue(asked, asked.contains("X-Install-Id: tv-1"))
        answer("200 OK", """{"valid":false,"isRegistered":false}""")
        assertFalse(Prober.knows(address, "tv-1"))
    }

    @Test
    fun `gives the name of this screen`() {
        answer("200 OK", """{"valid":true,"isRegistered":true,"name":"Den"}""")
        assertEquals("Den", Prober.nameOf(address, "id", "secret"))
        answer("200 OK", """{"valid":false,"isRegistered":false}""")
        assertNull(Prober.nameOf(address, "id", "secret"))
    }
}
