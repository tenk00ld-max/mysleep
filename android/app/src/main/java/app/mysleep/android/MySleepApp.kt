package app.mysleep.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager

class MySleepApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.init(this)
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_SERVICE, "MySleep prêt", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Indique que le téléphone est relié au site et joignable."
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_SESSION, "Connexions à ce téléphone", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Prévient dès que quelqu'un se connecte à ce téléphone."
            },
        )
    }

    companion object {
        const val CHANNEL_SERVICE = "service"
        const val CHANNEL_SESSION = "session"
    }
}
