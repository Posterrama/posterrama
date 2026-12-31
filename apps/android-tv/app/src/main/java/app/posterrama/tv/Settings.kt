package app.posterrama.tv

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/** What the app remembers: the server, which screen this is, and whether to start with the TV */
class Settings(context: Context) {
    private val store = context.applicationContext.getSharedPreferences("posterrama", Context.MODE_PRIVATE)

    /** Written at once, because people pull the plug of a TV */
    private fun save(change: SharedPreferences.Editor.() -> Unit) {
        store.edit().apply(change).commit()
    }

    var server: ServerAddress?
        get() = store.getString("server", null)?.let(ServerAddress::fromUrl)
        set(value) = save { putString("server", value?.origin) }

    /** How often this TV went to another server, or to the same one at another address */
    var moves: Int
        get() = store.getInt("moves", 0)
        set(value) = save { putInt("moves", value) }

    /** The display that this TV showed last, so that it does not start with another one */
    var display: String
        get() = store.getString("display", null) ?: "/screensaver"
        set(value) = save { putString("display", value) }

    /** How far the server turns the picture to the right, in quarters, for a TV that hangs on its side */
    var quarters: Int
        get() = store.getInt("quarters", 0)
        set(value) = save { putInt("quarters", value) }

    /**
     * How the server can show that it is the one that knows this TV: the number of the screen there,
     * and what is left of its secret. The secret itself is not kept here.
     */
    var proof: ServerProof?
        get() {
            val id = store.getString("proofId", null) ?: return null
            return ServerProof(id, store.getString("proofKey", null) ?: return null)
        }
        set(value) = save {
            putString("proofId", value?.id)
            putString("proofKey", value?.key)
        }

    var startsWithTv: Boolean
        get() = store.getBoolean("startsWithTv", false)
        set(value) = save { putBoolean("startsWithTv", value) }

    var knowsMenu: Boolean
        get() = store.getBoolean("knowsMenu", false)
        set(value) = save { putBoolean("knowsMenu", value) }

    /**
     * The number by which Posterrama recognises this TV. A web page keeps such a number for each
     * address; this one stays the same when the server gets another address.
     */
    val screenId: String
        get() = store.getString("screenId", null) ?: "tv-${UUID.randomUUID()}".also {
            save { putString("screenId", it) }
        }
}
