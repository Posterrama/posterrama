package app.posterrama.tv

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings as SystemSettings

/** Opens the posters after the TV started, for who turned that on in the menu */
class StartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!Settings(context).startsWithTv || !mayStart(context)) return
        context.startActivity(
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    companion object {
        /** Since Android 10 an app needs the permission of the owner of the TV for this */
        fun mayStart(context: Context) =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || SystemSettings.canDrawOverlays(context)
    }
}
