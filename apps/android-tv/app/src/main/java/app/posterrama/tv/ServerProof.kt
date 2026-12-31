package app.posterrama.tv

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Anything in the house can say that it knows this TV. Only the server that gave this TV its secret
 * can answer a question that nobody asked before, and it does so without the secret going over the
 * network.
 */
data class ServerProof(val id: String, val key: String) {

    fun isRight(question: String, answer: String): Boolean {
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key.toByteArray(), "HmacSHA256")) }
        return MessageDigest.isEqual(hex(mac.doFinal(question.toByteArray())).toByteArray(), answer.toByteArray())
    }

    companion object {
        /** The key is the same one that the server keeps of the secret */
        fun of(id: String, secret: String) =
            ServerProof(id, "sha256:" + hex(MessageDigest.getInstance("SHA-256").digest(secret.toByteArray())))

        fun question() = hex(ByteArray(32).also(SecureRandom()::nextBytes))

        private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    }
}
