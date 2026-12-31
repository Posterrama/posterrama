package app.posterrama.tv

import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI

/** Where a Posterrama is, such as http://192.168.1.20:4000 */
data class ServerAddress(val scheme: String, val host: String, val port: Int) {

    private val usualPort get() = if (scheme == "https") 443 else 80
    private val writtenHost get() = if (host.contains(':')) "[$host]" else host

    val origin get() = "$scheme://$writtenHost" + if (port == usualPort) "" else ":$port"

    /** As people read it: without what they do not need */
    val short get() = writtenHost + if (port == usualPort || port == POSTERRAMA_PORT) "" else ":$port"

    /** Whether a page is of this server. A proxy may move http to https on the same name. */
    fun owns(url: String): Boolean {
        val other = fromUrl(url) ?: return false
        return other == this || (other.host == host && scheme == "http" && other.scheme == "https")
    }

    companion object {
        const val POSTERRAMA_PORT = 4000
        private val HOST = Regex("[a-z0-9]([a-z0-9_-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9_-]*[a-z0-9])?)*")
        private val NAME_AND_PORT = Regex("([A-Za-z0-9._-]+)(?::(\\d{1,5}))?")
        private val HOME_ENDINGS = listOf(".local", ".lan", ".home", ".internal", ".home.arpa", ".localdomain")

        fun fromUrl(url: String): ServerAddress? {
            val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "http" && scheme != "https") return null
            // Java knows no name with an underscore, and many a machine at home has one
            val named = NAME_AND_PORT.matchEntire(uri.rawAuthority.orEmpty())?.groupValues
            val host = (uri.host ?: named?.get(1))?.lowercase()?.removeSurrounding("[", "]") ?: return null
            val given = if (uri.host != null) uri.port else named?.get(2)?.ifEmpty { "-1" }?.toIntOrNull() ?: return null
            val port = if (given == -1) (if (scheme == "https") 443 else 80) else given
            if (port !in 1..65535) return null
            return ServerAddress(scheme, host, port)
        }

        /**
         * What somebody can mean with what was typed, the most likely one first. People leave out
         * the port or http://, and a remote control makes typing slow.
         */
        fun guesses(typed: String): List<ServerAddress> {
            val text = typed.trim().trimEnd('.', ',')
            val hasScheme = Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(text)
            if (!hasScheme && text.contains("://")) return emptyList()
            // Only the server counts: people copy the address of a page
            val bare = text.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')
            if ('@' in bare) return emptyList()
            val url = fromUrl((if (hasScheme) text.substringBefore("://") else "http") + "://" + bare)
                ?: return emptyList()
            if (!url.host.contains(':') && !HOST.matches(url.host)) return emptyList()
            if (looksLikeNumbers(url.host) && !isIpv4(url.host)) return emptyList()

            val portTyped = Regex(":\\d+$").containsMatchIn(bare)
            val http = { port: Int -> ServerAddress("http", url.host, port) }
            val https = { port: Int -> ServerAddress("https", url.host, port) }
            return when {
                hasScheme && (portTyped || url.scheme == "https") -> listOf(url)
                hasScheme -> listOf(http(POSTERRAMA_PORT), http(80))
                portTyped -> listOf(http(url.port), https(url.port))
                isAtHome(url.host) -> listOf(http(POSTERRAMA_PORT), http(80), https(443))
                else -> listOf(https(443), http(POSTERRAMA_PORT), http(80))
            }
        }

        private fun looksLikeNumbers(host: String) = Regex("[0-9.]+").matches(host)

        private fun isIpv4(host: String): Boolean {
            val parts = host.split('.')
            return parts.size == 4 && parts.all { it.length in 1..3 && it.toInt() <= 255 }
        }

        /** A name or number that can only be in the house */
        private fun isAtHome(host: String): Boolean {
            if (isIpv4(host) || host.contains(':')) return isAtHome(InetAddress.getByName(host))
            return !host.contains('.') || HOME_ENDINGS.any(host::endsWith)
        }

        /** Without https only addresses in the house are safe enough, or a VPN to it */
        fun isAtHome(address: InetAddress): Boolean {
            if (address.isLoopbackAddress || address.isSiteLocalAddress || address.isLinkLocalAddress) return true
            val first = address.address[0].toInt() and 0xff
            val second = address.address[1].toInt() and 0xff
            return when (address) {
                // Tailscale and the like
                is Inet4Address -> first == 100 && second in 64..127
                is Inet6Address -> first and 0xfe == 0xfc
                else -> false
            }
        }
    }
}
