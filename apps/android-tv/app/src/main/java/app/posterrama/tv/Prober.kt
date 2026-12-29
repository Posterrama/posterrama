package app.posterrama.tv

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import javax.net.ssl.SSLException
import org.json.JSONException
import org.json.JSONObject

/** Asks an address whether Posterrama is there. Everything in here waits, so never on the main thread. */
object Prober {

    enum class Answer { POSTERRAMA, SOMETHING_ELSE, NOT_SAFE, BAD_CERTIFICATE, NOTHING }

    fun ask(address: ServerAddress, timeout: Int = 5_000): Answer {
        val reply = try {
            if (!isSafe(address)) return Answer.NOT_SAFE
            request(address, "/health", timeout)
        } catch (_: SSLException) {
            return Answer.BAD_CERTIFICATE
        } catch (_: Exception) {
            return Answer.NOTHING
        }
        // A proxy in front of a server that is starting
        if (reply.code in 502..504) return Answer.NOTHING
        return if (isPosterrama(reply.text)) Answer.POSTERRAMA else Answer.SOMETHING_ELSE
    }

    /** Whether this server knows this screen, so that a server on a new address is the right one */
    fun knows(address: ServerAddress, screenId: String): Boolean =
        check(address, JSONObject(), screenId)?.optBoolean("isRegistered") ?: false

    /** The name that this screen has in the admin. Empty for a server that does not tell yet. */
    fun nameOf(address: ServerAddress, id: String, secret: String): String? {
        val answer = check(address, JSONObject().put("deviceId", id).put("secret", secret)) ?: return ""
        return if (answer.optBoolean("isRegistered")) answer.optString("name") else null
    }

    private fun check(address: ServerAddress, question: JSONObject, screenId: String? = null) = try {
        val reply = request(address, "/api/devices/check", 5_000, question.toString(), screenId)
        if (reply.code == 200) JSONObject(reply.text) else null
    } catch (_: Exception) {
        null
    }

    fun isPosterrama(health: String) = try {
        JSONObject(health).optString("service") == "posterrama"
    } catch (_: JSONException) {
        false
    }

    private fun isSafe(address: ServerAddress) = address.scheme == "https" ||
        InetAddress.getAllByName(address.host).all(ServerAddress::isAtHome)

    private class Reply(val code: Int, val text: String)

    private fun request(
        address: ServerAddress,
        path: String,
        timeout: Int,
        body: String? = null,
        screenId: String? = null,
    ): Reply {
        val connection = URL(address.origin + path).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = timeout
            connection.readTimeout = timeout
            connection.useCaches = false
            // A page of somebody else may send us anywhere
            connection.instanceFollowRedirects = false
            if (screenId != null) connection.setRequestProperty("X-Install-Id", screenId)
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toByteArray()) }
            }
            val code = connection.responseCode
            val stream = if (code >= 400) connection.errorStream else connection.inputStream
            return Reply(code, stream?.use(::readStart).orEmpty())
        } finally {
            connection.disconnect()
        }
    }

    /** The answer is short; whatever sends more is no Posterrama */
    private fun readStart(stream: java.io.InputStream): String {
        val bytes = ByteArray(16 * 1024)
        var size = 0
        while (size < bytes.size) {
            val more = stream.read(bytes, size, bytes.size - size)
            if (more < 0) break
            size += more
        }
        return String(bytes, 0, size, Charsets.UTF_8)
    }
}
