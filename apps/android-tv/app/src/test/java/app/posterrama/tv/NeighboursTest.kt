package app.posterrama.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class NeighboursTest {

    @Test
    fun `everybody on the network, but not this TV`() {
        val all = Neighbours.of(listOf("192.168.1.50" to 24))
        assertEquals(253, all.size)
        assertEquals("192.168.1.1", all.first())
        assertEquals("192.168.1.254", all.last())
        assertFalse("192.168.1.50" in all)
    }

    @Test
    fun `a large network gives only the part nearby`() {
        assertEquals(253, Neighbours.of(listOf("10.20.30.40" to 8)).size)
    }

    @Test
    fun `a small network stays small`() {
        assertEquals(listOf("192.168.1.65", "192.168.1.66", "192.168.1.68"), Neighbours.of(listOf("192.168.1.67" to 29)).take(3))
        assertEquals(emptyList<String>(), Neighbours.of(listOf("10.0.0.1" to 32)))
        assertEquals(emptyList<String>(), Neighbours.of(emptyList()))
    }
}
