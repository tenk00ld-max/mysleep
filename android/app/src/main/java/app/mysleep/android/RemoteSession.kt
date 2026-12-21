package app.mysleep.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.PointF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Une session de bureau à distance vers ce téléphone : l'écran part en vidéo WebRTC (directe quand c'est
 * possible), et les clics / touches du navigateur reviennent par un canal de données chiffré (DTLS).
 * Le serveur ne fait que l'échange initial ; il ne voit ni l'image ni les entrées.
 */
class RemoteSession(
    private val ctx: Context,
    val id: String,
    val viewer: String,
    private var profile: String,
    limits: JSONObject?,
    iceServers: JSONArray?,
    private val signal: (JSONObject) -> Unit,
    private val onEnded: (RemoteSession, String) -> Unit,
) {
    private val tag = "MySleep"
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val maxHeight = limits?.optInt("maxHeight", 1080)?.takeIf { it > 0 } ?: 1080
    private val maxFps = limits?.optInt("maxFps", 30)?.takeIf { it > 0 } ?: 30
    private var pc: PeerConnection? = null
    private var reliable: DataChannel? = null
    private var fast: DataChannel? = null
    private var track: VideoTrack? = null
    @Volatile private var ended = false
    @Volatile private var connected = false
    val startedAt = System.currentTimeMillis()

    // Entrées : la personne devant le téléphone peut couper la souris ou le clavier à tout moment.
    @Volatile var mouseAllowed = true
    @Volatile var keyboardAllowed = true
    private var received = 0
    private var applied = 0
    private var refused = 0

    // Doigt virtuel : on enregistre le trajet entre « bouton enfoncé » et « bouton relâché ».
    private var pointer = PointF(0.5f, 0.5f)
    private var down: MutableList<PointF>? = null
    private var downAt = 0L
    private var ctrl = false
    private var warned: String? = null

    // Statistiques envoyées au navigateur (panneau « Statistiques »).
    private var lastBytes = 0L
    private var lastFrames = 0L
    private var lastEncode = 0.0
    private var lastStatsAt = 0L
    private var statsCount = 0

    fun start(iceServers: JSONArray?) = worker.execute {
        try {
            open(iceServers)
        } catch (e: Exception) {
            Log.e(tag, "Session impossible", e)
            end("erreur-agent", tell = true)
        }
    }

    private fun open(iceServers: JSONArray?) {
        val servers = mutableListOf<PeerConnection.IceServer>()
        if (iceServers != null) for (i in 0 until iceServers.length()) {
            val s = iceServers.optJSONObject(i) ?: continue
            val urls = when (val u = s.opt("urls")) {
                is JSONArray -> (0 until u.length()).map { u.optString(it) }
                is String -> listOf(u)
                else -> emptyList()
            }.filter { it.isNotEmpty() }
            if (urls.isEmpty()) continue
            val b = PeerConnection.IceServer.builder(urls)
            if (s.has("username")) b.setUsername(s.optString("username"))
            if (s.has("credential")) b.setPassword(s.optString("credential"))
            servers += b.createIceServer()
        }
        val config = PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
        }
        val peer = Screen.factory.createPeerConnection(config, observer)
            ?: throw IllegalStateException("PeerConnection refusée")
        pc = peer

        reliable = peer.createDataChannel("mysleep", DataChannel.Init().apply { ordered = true })
        fast = peer.createDataChannel("mysleep-fast", DataChannel.Init().apply { ordered = false; maxRetransmits = 0 })
        reliable?.registerObserver(ChannelObserver(reliable!!))
        fast?.registerObserver(ChannelObserver(fast!!))

        val t = Screen.newTrack("ecran-$id") ?: throw IllegalStateException("Partage d'écran non autorisé")
        track = t
        val sender = peer.addTrack(t, listOf("mysleep"))
        // Écran de téléphone = texte fin : on garde la netteté plutôt que les images par seconde.
        sender.parameters?.let { p ->
            p.degradationPreference = org.webrtc.RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            sender.parameters = p
        }
        applyProfile(profile)

        peer.createOffer(object : Sdp() {
            override fun onCreateSuccess(desc: SessionDescription) {
                peer.setLocalDescription(object : Sdp() {
                    override fun onSetSuccess() {
                        signal(JSONObject().put("type", "rtc-offer").put("sessionId", id).put("sdp", desc.description))
                    }
                }, desc)
            }
        }, MediaConstraints())

        // Sans liaison au bout de 40 s, on abandonne proprement (le site attend 45 s).
        worker.schedule({ if (!connected) end("connexion-impossible", tell = true) }, 40, TimeUnit.SECONDS)
        worker.scheduleWithFixedDelay({ sendStats() }, 1, 1, TimeUnit.SECONDS)
    }

    fun onAnswer(sdp: String) = worker.execute {
        pc?.setRemoteDescription(Sdp(), SessionDescription(SessionDescription.Type.ANSWER, sdp))
    }

    fun onIce(c: JSONObject) = worker.execute {
        val cand = c.optString("candidate")
        if (cand.isEmpty()) return@execute
        pc?.addIceCandidate(IceCandidate(c.optString("sdpMid", "0"), c.optInt("sdpMLineIndex", 0), cand))
    }

    /** Profils du site : éco 720p/30, équilibré 1080p/30, fluide 1080p/60, max 2160p (Premium). */
    private fun applyProfile(p: String) {
        profile = p
        val (h, fps, kbps) = when (p) {
            "eco" -> Triple(720, 30, 2500)
            "fluide" -> Triple(1080, 60, 10000)
            "max" -> Triple(2160, 60, 20000)
            else -> Triple(1080, 30, 6000)
        }
        targetFps = minOf(fps, maxFps)
        targetKbps = kbps
        Screen.setQuality(ctx, minOf(h, maxHeight), targetFps)
        pc?.senders?.firstOrNull { it.track()?.kind() == "video" }?.let { s ->
            val params = s.parameters
            params.encodings.forEach {
                it.maxBitrateBps = kbps * 1000
                it.maxFramerate = targetFps
            }
            s.parameters = params
        }
    }

    private var targetFps = 30
    private var targetKbps = 6000

    // ---------- Canal de données ----------

    private inner class ChannelObserver(private val ch: DataChannel) : DataChannel.Observer {
        override fun onBufferedAmountChange(previousAmount: Long) = Unit
        override fun onStateChange() {
            if (ch.state() == DataChannel.State.OPEN && ch.label() == "mysleep") sendPerm()
        }
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
            val m = try { JSONObject(String(bytes, Charsets.UTF_8)) } catch (e: Exception) { return }
            if (m.optString("t") == "ping") {
                send(ch, JSONObject().put("t", "pong").put("id", m.opt("id")))
                return
            }
            main.post { handle(m) }
        }
    }

    private fun send(ch: DataChannel?, msg: JSONObject) {
        if (ch == null || ch.state() != DataChannel.State.OPEN) return
        val data = msg.toString().toByteArray(Charsets.UTF_8)
        try { ch.send(DataChannel.Buffer(ByteBuffer.wrap(data), false)) } catch (_: Exception) { }
    }

    private fun handle(m: JSONObject) {
        if (ended) return
        if (BuildConfig.DEBUG && m.optString("t") != "mm") Log.d(tag, "Reçu : $m")
        when (m.optString("t")) {
            "mm" -> if (mouseAllowed) {
                pointer = PointF(m.optDouble("x", 0.5).toFloat().coerceIn(0f, 1f), m.optDouble("y", 0.5).toFloat().coerceIn(0f, 1f))
                down?.let { if (it.size < 400) it += pointer }
            }
            "md" -> if (mouse()) {
                if (m.optInt("b") == 0) { down = mutableListOf(pointer); downAt = SystemClock.uptimeMillis() }
            }
            "mu" -> if (mouse()) when (m.optInt("b")) {
                0 -> down?.let { pts ->
                    down = null
                    val held = SystemClock.uptimeMillis() - downAt
                    // Un appui maintenu reste un appui long ; un glissé garde sa vitesse (sans dépasser 3 s).
                    report(control { it.stroke(simplify(pts), held.coerceIn(40, 3000)) })
                }
                2 -> report(control { it.global("back") })   // clic droit = retour
                1 -> report(control { it.global("home") })   // clic molette = accueil
            }
            "wh" -> if (mouse()) report(control { it.scroll(pointer, m.optInt("dx"), m.optInt("dy")) })
            "nav" -> if (mouse()) report(control { it.global(m.optString("a")) })
            "kd" -> if (keyboard()) key(m.optString("c"), m.optString("k"), true)
            "ku" -> if (keyboardAllowed) key(m.optString("c"), "", false)
            "rel" -> { down = null; ctrl = false }
            "q" -> worker.execute { applyProfile(m.optString("p", profile)) }
            "kf", "vp8" -> Unit // l'encodeur du téléphone envoie ses images complètes tout seul
            "clip-set" -> if (keyboardAllowed) setClipboard(m.optString("text"))
            "clip-get" -> send(reliable, JSONObject().put("t", "clip").put("text", clipboardText()))
            "cad" -> send(reliable, JSONObject().put("t", "cad").put("ok", false))
            "net" -> Unit
            "file-start", "file-chunk", "file-end" -> Unit // pas d'envoi de fichiers vers un téléphone
        }
    }

    private fun mouse(): Boolean { if (!mouseAllowed) return false; received++; return true }
    private fun keyboard(): Boolean { if (!keyboardAllowed) return false; received++; return true }

    private fun key(code: String, k: String, pressed: Boolean) {
        if (code.startsWith("Control")) { ctrl = pressed; return }
        if (!pressed) return
        val ok = when {
            ctrl && code == "KeyC" -> control { it.clipboardAction(AccessibilityNodeInfo.ACTION_COPY) }
            ctrl && code == "KeyX" -> control { it.clipboardAction(AccessibilityNodeInfo.ACTION_CUT) }
            ctrl && code == "KeyV" -> control { it.clipboardAction(AccessibilityNodeInfo.ACTION_PASTE) }
            ctrl -> null
            code == "Backspace" -> control { it.backspace() }
            code == "Enter" || code == "NumpadEnter" -> control { it.enter() }
            code == "Escape" -> control { it.global("back") }
            code == "MetaLeft" || code == "MetaRight" || code == "Home" -> control { it.global("home") }
            code == "Tab" -> control { it.type("\t") }
            k.length in 1..2 && k.codePointCount(0, k.length) == 1 -> control { it.type(k) }
            else -> null
        }
        if (ok != null) report(ok)
    }

    private inline fun control(f: (ControlService) -> Boolean): Boolean? {
        val svc = ControlService.instance ?: return null.also { warnNoControl() }
        return f(svc)
    }

    private fun report(ok: Boolean?) {
        if (BuildConfig.DEBUG) Log.d(tag, "Entrée appliquée : $ok (ControlService ${if (ControlService.instance == null) "absent" else "présent"})")
        when (ok) {
            true -> applied++
            else -> refused++
        }
    }

    private fun warnNoControl() {
        val text = "le contrôle à distance n'est pas activé sur le téléphone (Réglages › Accessibilité › MySleep)."
        if (warned == text) return
        warned = text
        send(reliable, JSONObject().put("t", "input-warn").put("text", text))
    }

    fun controlReady() {
        if (warned == null) return
        warned = null
        send(reliable, JSONObject().put("t", "input-warn").put("text", ""))
    }

    /** Garde au plus ~60 points pour un geste : Android refuse les tracés trop longs. */
    private fun simplify(pts: List<PointF>): List<PointF> {
        if (pts.size <= 60) return pts
        val step = pts.size / 59.0
        return (0 until 59).map { pts[(it * step).toInt()] } + pts.last()
    }

    private fun setClipboard(text: String) {
        val cm = ctx.getSystemService(ClipboardManager::class.java)
        cm.setPrimaryClip(ClipData.newPlainText("MySleep", text.take(100_000)))
    }

    /** Android 10+ ne laisse lire le presse-papiers qu'à l'application au premier plan : on le dit franchement. */
    private fun clipboardText(): String = try {
        ctx.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.coerceToText(ctx)?.toString() ?: ""
    } catch (_: Exception) { "" }

    fun setPermissions(mouse: Boolean, keyboard: Boolean) {
        mouseAllowed = mouse
        keyboardAllowed = keyboard
        if (!mouse) down = null
        sendPerm()
    }

    private fun sendPerm() = send(reliable, JSONObject().put("t", "perm").put("mouse", mouseAllowed).put("keyboard", keyboardAllowed).put("gamepad", false))

    // ---------- Statistiques ----------

    private fun sendStats() {
        val peer = pc ?: return
        if (ended) return
        peer.getStats { report ->
            var bytes = 0L
            var frames = 0L
            var encode = 0.0
            var fps = 0.0
            var w = 0
            var h = 0
            var codecId: String? = null
            var nacks = 0L
            var keyFrames = 0L
            for (s in report.statsMap.values) {
                if (s.type != "outbound-rtp" || s.members["kind"] != "video") continue
                bytes += (s.members["bytesSent"] as? java.math.BigInteger)?.toLong() ?: 0
                frames += (s.members["framesEncoded"] as? Long) ?: 0
                encode += (s.members["totalEncodeTime"] as? Double) ?: 0.0
                fps = (s.members["framesPerSecond"] as? Double) ?: fps
                w = (s.members["frameWidth"] as? Long)?.toInt() ?: w
                h = (s.members["frameHeight"] as? Long)?.toInt() ?: h
                nacks += (s.members["nackCount"] as? Long) ?: 0
                keyFrames += (s.members["keyFramesEncoded"] as? Long) ?: 0
                codecId = s.members["codecId"] as? String ?: codecId
            }
            val codec = codecId?.let { report.statsMap[it]?.members?.get("mimeType") as? String }?.removePrefix("video/")
            val now = SystemClock.elapsedRealtime()
            val dt = if (lastStatsAt > 0) (now - lastStatsAt) / 1000.0 else 0.0
            val kbps = if (dt > 0) ((bytes - lastBytes) * 8 / dt / 1000).toInt() else 0
            val df = frames - lastFrames
            val encodeMs = if (df > 0) ((encode - lastEncode) * 1000 / df) else null
            lastBytes = bytes; lastFrames = frames; lastEncode = encode; lastStatsAt = now
            val msg = JSONObject()
                .put("t", "stats")
                .put("fps", Math.round(fps))
                .put("kbps", kbps)
                .put("width", w)
                .put("height", h)
                .put("targetFps", targetFps)
                .put("targetKbps", targetKbps)
                .put("codec", "${codec ?: "vidéo"} (téléphone)")
                .put("nacks", nacks)
                .put("keyFrames", keyFrames)
                .put("profile", profile)
                .put("input", JSONObject().put("received", received).put("applied", applied).put("refused", refused))
            if (encodeMs != null) msg.put("encodeMs", Math.round(encodeMs * 10) / 10.0)
            if (++statsCount % 5 == 1) Log.i(tag, "Session $id : ${w}×$h, $frames images encodées, ${Screen.capturedFrames} capturées, $kbps kb/s, ${codec ?: "?"}")
            send(reliable, msg)
        }
    }

    // ---------- Fin ----------

    fun end(reason: String, tell: Boolean) {
        if (ended) return
        ended = true
        if (tell) signal(JSONObject().put("type", "session-ended").put("sessionId", id).put("reason", reason))
        worker.execute {
            try {
                reliable?.unregisterObserver(); fast?.unregisterObserver()
                reliable?.close(); fast?.close()
                pc?.close()
                reliable?.dispose(); fast?.dispose()
                pc?.dispose()
                track?.dispose()
            } catch (e: Exception) {
                Log.w(tag, "Fermeture : ${e.message}")
            }
            pc = null
            Screen.repeatFrames(false)
            Screen.idle(ctx)
            worker.shutdown()
        }
        main.post { onEnded(this, reason) }
    }

    private val observer = object : PeerConnection.Observer {
        override fun onIceCandidate(c: IceCandidate) {
            signal(JSONObject().put("type", "rtc-ice").put("sessionId", id).put("candidate",
                JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)))
        }
        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> if (!connected) {
                    connected = true
                    Screen.repeatFrames(true)
                    signal(JSONObject().put("type", "session-connected").put("sessionId", id))
                }
                PeerConnection.PeerConnectionState.FAILED -> end("canal-coupé", tell = true)
                PeerConnection.PeerConnectionState.DISCONNECTED ->
                    // Une coupure de quelques secondes (changement Wi-Fi ↔ 4G) se répare souvent seule.
                    worker.schedule({
                        if (pc?.connectionState() == PeerConnection.PeerConnectionState.DISCONNECTED) end("canal-coupé", tell = true)
                    }, 10, TimeUnit.SECONDS)
                else -> Unit
            }
        }
        override fun onSignalingChange(s: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) = Unit
        override fun onIceConnectionReceivingChange(b: Boolean) = Unit
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) = Unit
        override fun onAddStream(s: MediaStream) = Unit
        override fun onRemoveStream(s: MediaStream) = Unit
        override fun onDataChannel(d: DataChannel) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) = Unit
        override fun onTrack(t: RtpTransceiver) = Unit
    }

    private open class Sdp : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) { Log.w("MySleep", "SDP : $error") }
        override fun onSetFailure(error: String?) { Log.w("MySleep", "SDP : $error") }
    }
}
