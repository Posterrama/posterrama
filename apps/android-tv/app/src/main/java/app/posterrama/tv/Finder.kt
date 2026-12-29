package app.posterrama.tv

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Finds Posterrama in the house in two ways at once: it listens for servers that say where they are
 * (lib/announce.js), and it knocks on the usual port of every address nearby. The second way also
 * finds a server in Docker, or an older one.
 */
class Finder(context: Context) {

    class Found(val address: ServerAddress, val name: String?)

    private val nsd = context.applicationContext.getSystemService(NsdManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var running: Search? = null

    /** Both are called on the main thread; [onDone] once, when there is no more to come */
    fun start(onFound: (Found) -> Unit, onDone: () -> Unit) {
        stop()
        running = Search(onFound, onDone).also { it.begin() }
    }

    fun stop() {
        running?.end()
        running = null
    }

    private inner class Search(private val onFound: (Found) -> Unit, private val onDone: () -> Unit) {
        private val workers = Executors.newFixedThreadPool(48) { task ->
            Thread(task, "finder").apply { isDaemon = true }
        }
        private val seen = mutableSetOf<ServerAddress>()
        private val toResolve = ArrayDeque<NsdServiceInfo>()
        private var resolving = false
        private var over = false
        private var listener: NsdManager.DiscoveryListener? = null

        fun begin() {
            listen()
            val hosts = Neighbours.of(ownAddresses())
            for (host in hosts) workers.execute { knock(host) }
            main.postDelayed(::finish, SEARCH_TIME)
        }

        private fun finish() {
            if (over) return
            end()
            onDone()
        }

        fun end() {
            if (over) return
            over = true
            listener?.let { runCatching { nsd?.stopServiceDiscovery(it) } }
            workers.shutdownNow()
        }

        private fun knock(host: String) {
            val address = ServerAddress("http", host, ServerAddress.POSTERRAMA_PORT)
            val open = runCatching {
                Socket().use { it.connect(InetSocketAddress(host, address.port), 700) }
            }.isSuccess
            if (open) check(address, null)
        }

        private fun check(address: ServerAddress, name: String?) {
            if (Prober.ask(address, 3_000) != Prober.Answer.POSTERRAMA) return
            main.post { if (!over && seen.add(address)) onFound(Found(address, name)) }
        }

        private fun listen() {
            val mine = object : NsdManager.DiscoveryListener {
                override fun onServiceFound(info: NsdServiceInfo) {
                    main.post {
                        toResolve.add(info)
                        resolveNext()
                    }
                }

                override fun onServiceLost(info: NsdServiceInfo) = Unit
                override fun onDiscoveryStarted(type: String) = Unit
                override fun onDiscoveryStopped(type: String) = Unit
                override fun onStartDiscoveryFailed(type: String, code: Int) = Unit
                override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
            }
            // Some TVs leave this out or forbid it; the knocking goes on
            runCatching { nsd?.discoverServices(SERVICE, NsdManager.PROTOCOL_DNS_SD, mine) }
                .onSuccess { listener = mine }
        }

        /** Android answers one such question at a time */
        @Suppress("DEPRECATION") // What replaces it does not exist before Android 14
        private fun resolveNext() {
            if (over || resolving) return
            val info = toResolve.removeFirstOrNull() ?: return
            resolving = true
            val next = {
                resolving = false
                resolveNext()
            }
            val answer = object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
                    main.post(next)
                }

                override fun onServiceResolved(info: NsdServiceInfo) {
                    val host = (info.host as? Inet4Address)?.hostAddress
                    if (host != null) runCatching {
                        workers.execute { check(ServerAddress("http", host, info.port), info.serviceName) }
                    }
                    main.post(next)
                }
            }
            runCatching { nsd?.resolveService(info, answer) }.onFailure { next() }
        }
    }

    companion object {
        const val SERVICE = "_posterrama._tcp"
        private val SEARCH_TIME = TimeUnit.SECONDS.toMillis(7)

        /** The addresses of this TV, and how many bits of them the network shares */
        fun ownAddresses(): List<Pair<String, Int>> = runCatching {
            NetworkInterface.getNetworkInterfaces().toList()
                .filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
                .flatMap { it.interfaceAddresses }
                .filter { it.address is Inet4Address }
                .map { it.address.hostAddress.orEmpty() to it.networkPrefixLength.toInt() }
        }.getOrDefault(emptyList())
    }
}

/** The addresses next to this TV, at most 254 for each network: nobody waits for more */
object Neighbours {
    fun of(own: List<Pair<String, Int>>): List<String> {
        val mine = own.map { it.first }.toSet()
        return own.flatMap { (address, bits) -> around(address, bits) }.distinct().filter { it !in mine }
    }

    private fun around(address: String, bits: Int): List<String> {
        val parts = address.split('.').mapNotNull(String::toIntOrNull)
        if (parts.size != 4) return emptyList()
        val size = 1 shl (32 - bits.coerceIn(24, 32))
        val first = parts[3] / size * size
        val start = parts.take(3).joinToString(".")
        return (first + 1 until first + size - 1).map { "$start.$it" }
    }
}
