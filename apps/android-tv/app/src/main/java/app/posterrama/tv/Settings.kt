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
