package app.posterrama.tv

/**
 * Decides what the screen shows while the server comes and goes. It knows nothing of Android, so the
 * tests can walk through a whole night in a moment.
 */
class Connection(private val now: () -> Long) {

    enum class Look { STARTING, LOADING, POSTERS, AWAY }
    enum class Step { NOTHING, LOAD, SHOW_AWAY }

    var look = Look.STARTING
        private set
    private var misses = 0
    private var attempt = 0
    private var since = now()
    private var lastSearch = NEVER

    private fun turn(next: Look) {
        look = next
        since = now()
    }

    private fun away(): Step {
        // Only a page that stayed for a while was really there. One that breaks every time has to
        // wait longer and longer.
        if (look == Look.POSTERS && now() - since >= STEADY) attempt = 0 else attempt++
        misses = 0
        turn(Look.AWAY)
        return Step.SHOW_AWAY
    }

    /** The server was asked whether it is there */
    fun answered(ok: Boolean): Step = when {
        ok && (look == Look.STARTING || look == Look.AWAY) -> {
            misses = 0
            turn(Look.LOADING)
            Step.LOAD
        }
        ok -> {
            misses = 0
            Step.NOTHING
        }
        // The posters go on without a server for a while, so a restart of it goes unnoticed
        look == Look.POSTERS || look == Look.LOADING -> if (++misses >= MISSES) away() else Step.NOTHING
        look == Look.STARTING -> away()
        else -> {
            attempt++
            Step.NOTHING
        }
    }

    fun pageReady() {
        if (look == Look.LOADING) turn(Look.POSTERS)
    }

    fun pageFailed(): Step = if (look == Look.AWAY) Step.NOTHING else away()

    /** Called every time the clock of [nextLookIn] runs out: a page may never finish loading */
    fun isStuck() = look == Look.LOADING && now() - since >= STUCK

    /** When to ask the server again */
    fun nextLookIn(): Long = when (look) {
        Look.POSTERS -> 30_000
        Look.LOADING -> 5_000
        else -> WAITS[attempt.coerceIn(0, WAITS.lastIndex)]
    }

    /** A TV is often faster than its wifi, so say only after a while that something is wrong */
    fun isWorthTelling() = look == Look.AWAY && now() - since >= 8_000

    /** Away for a while: the server may have another address now */
    fun shouldSearch(): Boolean {
        if (look != Look.AWAY || now() - since < 45_000) return false
        if (lastSearch != NEVER && now() - lastSearch < 180_000) return false
        lastSearch = now()
        return true
    }

    private companion object {
        const val NEVER = -1L
        const val MISSES = 3
        const val STEADY = 60_000L
        const val STUCK = 45_000L
        val WAITS = longArrayOf(2_000, 3_000, 5_000, 10_000, 15_000)
    }
}
