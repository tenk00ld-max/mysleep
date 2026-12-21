package app.mysleep.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Redémarrage du téléphone ou mise à jour de l'app : on se relie au site tout seul. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            LiveService.start(ctx)
        }
    }
}

/** Boutons des notifications (Terminer, Expulser, Arrêter le partage). */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val action = intent.action ?: return
        val live = LiveService.instance ?: return
        when (action) {
            LiveService.ACTION_END -> live.endSession()
            LiveService.ACTION_KICK -> live.kick()
            LiveService.ACTION_STOP_SHARE -> LiveService.start(ctx, Intent(action))
        }
    }
}
