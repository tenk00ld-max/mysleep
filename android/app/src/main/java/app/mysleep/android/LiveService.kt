package app.mysleep.android

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.view.Display
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.min
import kotlin.math.pow

/**
 * Reste relié au site (connexion sortante WebSocket, comme l'agent Windows) pour qu'on puisse joindre
 * le téléphone depuis le tableau de bord. Aucun port n'est ouvert sur le téléphone.
 */
class LiveService : Service() {
    private val tag = "MySleep"
    private val main = Handler(Looper.getMainLooper())
    private var ws: WebSocket? = null
    private var failures = 0
    private var stopped = false
    private var session: RemoteSession? = null
    private var wake: PowerManager.WakeLock? = null
    private var sharingType = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        goForeground(withProjection = false)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Store.paired) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Chaque démarrage doit reconfirmer le premier plan (sinon Android arrête l'app au bout de 10 s).
        if (intent?.action != ACTION_SHARE) goForeground(sharingType && Screen.ready)
        when (intent?.action) {
            ACTION_SHARE -> {
                val data: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(EXTRA_DATA)
                if (data != null) startSharing(data)
            }
            ACTION_STOP_SHARE -> stopSharing()
            ACTION_END -> session?.end("coupée-sur-le-pc", tell = true)
            ACTION_KICK -> kick()
        }
        if (ws == null) connect()
        return START_STICKY
    }

    override fun onDestroy() {
        stopped = true
        session?.end("pc-déconnecté", tell = true)
        ws?.close(1000, "stop")
        ws = null
        Screen.stop()
        releaseWake()
        instance = null
        Hub.update { it.copy(link = if (Store.paired) Link.Off else Link.Unpaired) }
        super.onDestroy()
    }

    // ---------- Premier plan (obligatoire pour rester joignable) ----------

    private fun goForeground(withProjection: Boolean) {
        sharingType = withProjection
        val n = serviceNotification()
        if (Build.VERSION.SDK_INT >= 34) {
            val type = if (withProjection) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            else ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            startForeground(NOTIF_SERVICE, n, type)
        } else if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_SERVICE, n, if (withProjection) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
        } else {
            startForeground(NOTIF_SERVICE, n)
        }
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(this, 0,
        Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun action(act: String, code: Int): PendingIntent = PendingIntent.getBroadcast(this, code,
        Intent(this, ActionReceiver::class.java).setAction(act), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun serviceNotification(): Notification {
        val s = Hub.state.value
        val text = when {
            s.link != Link.Online -> "Connexion au site…"
            !s.sharing -> "Relié. Ouvre l'app pour autoriser le partage d'écran."
            !s.accept -> "Relié, connexions refusées."
            else -> "Prêt : tu peux te connecter depuis le site."
        }
        val b = Notification.Builder(this, MySleepApp.CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("MySleep")
            .setContentText(text)
            .setContentIntent(openApp())
            .setOngoing(true)
            .setShowWhen(false)
        if (s.sharing) b.addAction(Notification.Action.Builder(null, "Arrêter le partage", action(ACTION_STOP_SHARE, 1)).build())
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return b.build()
    }

    private fun refreshNotification() {
        getSystemService(NotificationManager::class.java).notify(NOTIF_SERVICE, serviceNotification())
    }

    // ---------- Partage d'écran ----------

    private fun startSharing(data: Intent) {
        try {
            goForeground(withProjection = true) // Android 14 : AVANT de créer la capture
        } catch (e: Exception) {
            Log.e(tag, "Premier plan « partage d'écran » refusé", e)
            return
        }
        // Le moteur vidéo (bibliothèques natives, OpenGL) se prépare hors du fil de l'interface.
        Thread({
            try {
                Screen.start(this, data) { main.post { onProjectionStopped() } }
                Hub.update { it.copy(waitingShare = false) }
            } catch (e: Exception) {
                Log.e(tag, "Partage d'écran impossible", e)
                Hub.update { it.copy(sharing = false) }
            }
            main.post { refreshNotification() }
        }, "MySleepPartage").start()
    }

    private fun onProjectionStopped() {
        session?.end("partage-requis", tell = true)
        Screen.stop()
        if (sharingType) goForeground(withProjection = false)
        refreshNotification()
    }

    private fun stopSharing() {
        session?.end("coupée-sur-le-pc", tell = true)
        Screen.stop()
        goForeground(withProjection = false)
        refreshNotification()
    }

    // ---------- Liaison avec le site ----------

    private fun connect() {
        val token = Store.token ?: return
        stopped = false
        Hub.update { it.copy(link = Link.Connecting) }
        ws = Api.http.newWebSocket(Api.liveRequest(Store.server, token), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                main.post {
                    if (ws !== webSocket) return@post
                    failures = 0
                    send(JSONObject().put("type", "hello").put("version", BuildConfig.VERSION_NAME).put("info", helloInfo()))
                    send(JSONObject().put("type", "state").put("state", "online"))
                    Hub.update { it.copy(link = Link.Online) }
                    refreshNotification()
                    scheduleKeepAlive(webSocket)
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = try { JSONObject(text) } catch (e: Exception) { return }
                main.post { if (ws === webSocket) onServer(msg) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main.post { if (ws === webSocket) onLost(webSocket, unpaired = code == 4001 || reason == "unpaired") }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                main.post { if (ws === webSocket) onLost(webSocket, unpaired = response?.code == 401) }
            }
        })
    }

    private fun onLost(webSocket: WebSocket, unpaired: Boolean) {
        if (ws !== webSocket) return
        ws = null
        session?.end("pc-déconnecté", tell = false)
        if (unpaired) return forgetHere()
        Hub.update { it.copy(link = Link.Connecting) }
        refreshNotification()
        if (stopped) return
        failures++
        val delay = min(3.0 * 2.0.pow(min(failures, 5)), 60.0)
        main.postDelayed({ if (!stopped && ws == null) connect() }, (delay * 1000).toLong())
    }

    private fun scheduleKeepAlive(webSocket: WebSocket) {
        main.postDelayed({
            if (ws === webSocket) {
                send(JSONObject().put("type", "keepalive"))
                scheduleKeepAlive(webSocket)
            }
        }, 4 * 60_000L)
    }

    /** Le site a oublié ce téléphone (délié depuis le tableau de bord) : on efface le jeton ici aussi. */
    private fun forgetHere() {
        Store.forget()
        Hub.refreshFromStore()
        Hub.update { it.copy(link = Link.Unpaired) }
        stopSelf()
    }

    fun send(msg: JSONObject) {
        ws?.send(msg.toString())
    }

    private fun onServer(msg: JSONObject) {
        when (msg.optString("type")) {
            "welcome" -> Unit
            "ping" -> send(JSONObject().put("type", "pong").put("id", msg.optString("id")))
            "bye" -> if (msg.optString("reason") == "unpaired") { ws?.close(1000, null); ws = null; forgetHere() }
            "session-start" -> onSessionStart(msg)
            "rtc-answer" -> session?.takeIf { it.id == msg.optString("sessionId") }?.onAnswer(msg.optString("sdp"))
            "rtc-ice" -> session?.takeIf { it.id == msg.optString("sessionId") }?.let { s -> msg.optJSONObject("candidate")?.let { s.onIce(it) } }
            "session-end" -> session?.takeIf { it.id == msg.optString("sessionId") }?.end(msg.optString("reason", "arrêtée"), tell = false)
            else -> Unit // réveil réseau : sans objet pour un téléphone (le site ne le propose pas)
        }
    }

    private fun onSessionStart(msg: JSONObject) {
        val id = msg.optString("sessionId")
        val refuse = { reason: String -> send(JSONObject().put("type", "session-ended").put("sessionId", id).put("reason", reason)) }
        if (!Store.accept) return refuse("refusée-sur-le-pc")
        if (System.currentTimeMillis() < Store.blockedUntil) return refuse("expulsée")
        if (!Screen.ready) {
            // Android exige un « oui » de la personne devant le téléphone avant tout partage d'écran.
            Hub.update { it.copy(waitingShare = true) }
            notifyShareNeeded(msg.optString("viewer"))
            return refuse("partage-requis")
        }
        session?.end("remplacée", tell = true)
        val viewer = msg.optString("viewer", "quelqu'un")
        val s = RemoteSession(this, id, viewer, msg.optString("profile", "equilibre"), msg.optJSONObject("limits"),
            msg.optJSONArray("iceServers"), ::send, ::onSessionEnded)
        val st = Hub.state.value
        s.mouseAllowed = st.mouse
        s.keyboardAllowed = st.keyboard
        session = s
        s.start(msg.optJSONArray("iceServers"))
        acquireWake()
        Hub.update { it.copy(viewer = viewer, viewerSince = System.currentTimeMillis()) }
        notifySession(viewer)
    }

    private fun onSessionEnded(s: RemoteSession, reason: String) {
        if (session !== s) return
        session = null
        releaseWake()
        Hub.update { it.copy(viewer = null, viewerSince = 0) }
        getSystemService(NotificationManager::class.java).cancel(NOTIF_SESSION)
        Log.i(tag, "Session terminée : $reason")
    }

    fun setPermissions(mouse: Boolean, keyboard: Boolean) {
        Hub.update { it.copy(mouse = mouse, keyboard = keyboard) }
        session?.setPermissions(mouse, keyboard)
    }

    fun endSession() = session?.end("coupée-sur-le-pc", tell = true)

    fun kick() {
        Store.blockedUntil = System.currentTimeMillis() + 10 * 60_000
        Hub.refreshFromStore()
        session?.end("expulsée", tell = true)
    }

    fun unblock() {
        Store.blockedUntil = 0
        Hub.refreshFromStore()
    }

    fun controlChanged() = session?.controlReady()

    private fun notifySession(viewer: String) {
        val n = Notification.Builder(this, MySleepApp.CHANNEL_SESSION)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("Quelqu'un est connecté à ce téléphone")
            .setContentText("$viewer voit ton écran. Si ce n'est pas toi, appuie sur Expulser.")
            .setStyle(Notification.BigTextStyle().bigText("$viewer voit ton écran. Si ce n'est pas toi, appuie sur Expulser (bloque 10 minutes), puis change ton mot de passe MySleep."))
            .setContentIntent(openApp())
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .addAction(Notification.Action.Builder(null, "Terminer", action(ACTION_END, 2)).build())
            .addAction(Notification.Action.Builder(null, "Expulser", action(ACTION_KICK, 3)).build())
            .build()
        getSystemService(NotificationManager::class.java).notify(NOTIF_SESSION, n)
    }

    private fun notifyShareNeeded(viewer: String) {
        val n = Notification.Builder(this, MySleepApp.CHANNEL_SESSION)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("Connexion demandée")
            .setContentText("$viewer veut voir ton écran : ouvre MySleep et autorise le partage.")
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .build()
        getSystemService(NotificationManager::class.java).notify(NOTIF_SHARE, n)
    }

    /** Allume l'écran pendant une session : un écran éteint ne donne qu'une image noire. */
    @Suppress("DEPRECATION")
    private fun acquireWake() {
        if (wake?.isHeld == true) return
        val pm = getSystemService(PowerManager::class.java)
        wake = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "MySleep:session").apply {
            setReferenceCounted(false)
            acquire(4 * 3600_000L)
        }
    }

    private fun releaseWake() {
        try { wake?.release() } catch (_: Exception) { }
        wake = null
    }

    private fun helloInfo(): JSONObject {
        val (w, h) = Screen.realSize(this)
        val display = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
        val mem = ActivityManager.MemoryInfo().also { getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val caps = getSystemService(ConnectivityManager::class.java).let { it.getNetworkCapabilities(it.activeNetwork) }
        val kind = when {
            caps == null -> "autre"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "autre"
        }
        val cpu = if (Build.VERSION.SDK_INT >= 31 && Build.SOC_MODEL != Build.UNKNOWN) "${Build.SOC_MANUFACTURER} ${Build.SOC_MODEL}" else Build.HARDWARE
        return JSONObject()
            .put("platform", "android")
            .put("model", Store.defaultName())
            .put("cpu", cpu)
            .put("gpus", JSONArray())
            .put("ramGb", Math.round(mem.totalMem / 1_073_741_824.0))
            .put("screens", JSONArray().put(JSONObject().put("width", w).put("height", h)
                .put("hz", Math.round(display?.refreshRate ?: 60f)).put("primary", true)))
            .put("network", JSONObject().put("kind", kind).put("adapter", if (kind == "wifi") "Wi-Fi" else if (kind == "autre") "Données mobiles" else "Ethernet"))
    }

    companion object {
        const val ACTION_SHARE = "app.mysleep.android.SHARE"
        const val ACTION_STOP_SHARE = "app.mysleep.android.STOP_SHARE"
        const val ACTION_END = "app.mysleep.android.END"
        const val ACTION_KICK = "app.mysleep.android.KICK"
        const val EXTRA_DATA = "data"
        private const val NOTIF_SERVICE = 1
        private const val NOTIF_SESSION = 2
        private const val NOTIF_SHARE = 3
        @Volatile var instance: LiveService? = null

        fun start(ctx: Context, intent: Intent = Intent(ctx, LiveService::class.java)) {
            if (!Store.paired) return
            ctx.startForegroundService(intent.setClass(ctx, LiveService::class.java))
        }
    }
}
