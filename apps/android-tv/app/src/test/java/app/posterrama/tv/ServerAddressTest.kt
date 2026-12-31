package app.posterrama.tv

import java.net.InetAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerAddressTest {

    private fun guesses(typed: String) = ServerAddress.guesses(typed).map { it.origin }

    @Test
    fun `only the numbers are enough`() {
        assertEquals(
            listOf("http://192.168.1.20:4000", "http://192.168.1.20", "https://192.168.1.20"),
            guesses(" 192.168.1.20 "),
        )
    }

    @Test
    fun `what was typed counts more than a guess`() {
        assertEquals(listOf("http://192.168.1.20:4100", "https://192.168.1.20:4100"), guesses("192.168.1.20:4100"))
        assertEquals(listOf("https://posters.example.com"), guesses("https://posters.example.com"))
        assertEquals(listOf("http://nas:4000"), guesses("HTTP://NAS:4000/cinema?x=1#y"))
    }

    @Test
    fun `a name outside the house is tried with https first`() {
        assertEquals("https://posters.example.com", guesses("posters.example.com").first())
        assertEquals("http://nas.local:4000", guesses("nas.local").first())
        assertEquals("http://nas:4000", guesses("nas").first())
        assertEquals("http://[fe80::1]:4000", guesses("[fe80::1]").first())
    }

    @Test
    fun `nonsense gives nothing`() {
        for (typed in listOf("", " ", "192.168.1", "192.168.1.300", "ftp://nas", "javascript:alert(1)", "a b", "nas:99999", "file:///sdcard", "-nas", "me@nas:4000/x y"))
            assertEquals(typed, emptyList<String>(), guesses(typed))
    }

    @Test
    fun `it survives being remembered`() {
        for (origin in listOf("http://192.168.1.20:4000", "https://posters.example.com", "http://nas", "http://[fd00::5]:4000"))
            assertEquals(origin, ServerAddress.fromUrl(origin)?.origin)
        assertNull(ServerAddress.fromUrl("intent://x"))
        assertNull(ServerAddress.fromUrl("about:blank"))
    }

    @Test
    fun `only pages of the server itself are opened`() {
        val server = ServerAddress("http", "nas", 4000)
        assertTrue(server.owns("http://nas:4000/cinema?x=1"))
        assertTrue(server.owns("https://nas/cinema"))
        for (url in listOf("http://nas/", "http://nas:4001/", "http://nas.example.com:4000/", "http://nas:4000@example.com/", "https://example.com/", "about:blank", "javascript:1", "file:///x"))
            assertFalse(url, server.owns(url))
        assertFalse(ServerAddress("https", "nas", 443).owns("http://nas/"))
    }

    @Test
    fun `without https only addresses in the house count`() {
        val inside = listOf("192.168.1.2", "10.1.2.3", "172.20.0.1", "169.254.3.4", "127.0.0.1", "100.100.1.1", "fe80::1", "fd12::3", "::1")
        val outside = listOf("8.8.8.8", "172.32.0.1", "100.128.0.1", "193.168.1.1", "2001:db8::1")
        for (text in inside) assertTrue(text, ServerAddress.isAtHome(InetAddress.getByName(text)))
        for (text in outside) assertFalse(text, ServerAddress.isAtHome(InetAddress.getByName(text)))
    }

    @Test
    fun `people read a short address`() {
        assertEquals("192.168.1.20", ServerAddress("http", "192.168.1.20", 4000).short)
        assertEquals("192.168.1.20:4100", ServerAddress("http", "192.168.1.20", 4100).short)
        assertEquals("posters.example.com", ServerAddress("https", "posters.example.com", 443).short)
    }

    @Test
    fun `a name with an underscore is a name too`() {
        assertEquals(ServerAddress("http", "media_server", 4000), ServerAddress.fromUrl("http://Media_Server:4000/cinema"))
        assertEquals(ServerAddress("https", "my_nas.lan", 443), ServerAddress.fromUrl("https://my_nas.lan"))
        assertEquals("media_server", ServerAddress.guesses("media_server").first().host)
        assertNull(ServerAddress.fromUrl("http://somebody@media_server:4000"))
        assertNull(ServerAddress.fromUrl("http://media_server:99999"))
    }
}
