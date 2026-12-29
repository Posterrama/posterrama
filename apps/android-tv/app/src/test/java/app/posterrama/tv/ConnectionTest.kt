package app.posterrama.tv

import app.posterrama.tv.Connection.Look
import app.posterrama.tv.Connection.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionTest {

    private var time = 1_000L
    private val connection = Connection { time }

    private fun showPosters() {
        assertEquals(Step.LOAD, connection.answered(true))
        connection.pageReady()
        assertEquals(Look.POSTERS, connection.look)
    }

    /** Lets the time pass while the server gives the same answer */
    private fun wait(seconds: Int, ok: Boolean): List<Step> {
        val until = time + seconds * 1_000
        val steps = mutableListOf<Step>()
        while (time + connection.nextLookIn() <= until) {
            time += connection.nextLookIn()
            steps += connection.answered(ok)
        }
        time = until
        return steps.filter { it != Step.NOTHING }
    }

    @Test
    fun `an ordinary evening`() {
        showPosters()
        assertEquals(emptyList<Step>(), wait(6 * 3600, ok = true))
    }

    @Test
    fun `a restart of the server goes unnoticed`() {
        showPosters()
        assertEquals(emptyList<Step>(), wait(70, ok = false))
        assertEquals(emptyList<Step>(), wait(600, ok = true))
        assertEquals(Look.POSTERS, connection.look)
    }

    @Test
    fun `away for a night, and back within a quarter of a minute`() {
        showPosters()
        assertEquals(listOf(Step.SHOW_AWAY), wait(8 * 3600, ok = false))
        assertTrue(connection.isWorthTelling())
        assertEquals(listOf(Step.LOAD), wait(16, ok = true))
        connection.pageReady()
        assertFalse(connection.isWorthTelling())
    }

    @Test
    fun `a TV that is faster than its wifi says nothing at first`() {
        assertEquals(Step.SHOW_AWAY, connection.answered(false))
        assertFalse(connection.isWorthTelling())
        time += 5_000
        assertEquals(Step.LOAD, connection.answered(true))
    }

    @Test
    fun `a page that never finishes gets another chance`() {
        connection.answered(true)
        time += 44_000
        assertFalse(connection.isStuck())
        time += 1_000
        assertTrue(connection.isStuck())
        assertEquals(Step.SHOW_AWAY, connection.pageFailed())
        assertEquals(Step.LOAD, connection.answered(true))
    }

    @Test
    fun `a server that stops while the page loads is noticed soon`() {
        connection.answered(true)
        assertEquals(listOf(Step.SHOW_AWAY), wait(16, ok = false))
    }

    @Test
    fun `a page that crashes every time is not loaded all the time`() {
        var loads = 0
        val until = time + 600_000
        while (time < until) {
            if (connection.answered(true) == Step.LOAD) loads++
            connection.pageReady()
            time += 500
            connection.pageFailed()
            time += connection.nextLookIn()
        }
        assertTrue("$loads times in ten minutes", loads in 10..50)
    }

    @Test
    fun `after a good evening a crash is repaired at once`() {
        showPosters()
        wait(3600, ok = true)
        assertEquals(Step.SHOW_AWAY, connection.pageFailed())
        assertEquals(2_000, connection.nextLookIn())
    }

    @Test
    fun `it looks for the server elsewhere now and then`() {
        assertFalse(connection.shouldSearch())
        connection.answered(false)
        time += 44_000
        assertFalse(connection.shouldSearch())
        time += 1_000
        assertTrue(connection.shouldSearch())
        assertFalse(connection.shouldSearch())
        time += 180_000
        assertTrue(connection.shouldSearch())
    }
}
