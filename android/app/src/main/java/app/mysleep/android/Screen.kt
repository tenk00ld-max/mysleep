package app.mysleep.android

import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjection
import android.os.Build
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.WindowManager
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.CapturerObserver
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Partage d'écran. Android exige l'accord de l'utilisateur (fenêtre « Commencer ») et, depuis Android 14,
 * un seul écran virtuel par accord : on le garde donc ouvert tant que le partage est autorisé, en petite
 * taille quand personne n'est connecté, et on le redimensionne pendant une session.
 */
object Screen {
    private const val TAG = "MySleep"
    lateinit var egl: EglBase
        private set
    lateinit var factory: PeerConnectionFactory
        private set
    private var capturer: ScreenCapturerAndroid? = null
    private var source: VideoSource? = null
    private var helper: SurfaceTextureHelper? = null
    private var format = Triple(0, 0, 0)
    @Volatile var ready = false
        private set
    @Volatile private var lastFrameAt = 0L
    @Volatile private var repeating = false

    /**
     * Un écran Android immobile ne produit aucune image : sans ça, le navigateur attendrait la première
     * indéfiniment (et une image perdue ne serait jamais remplacée). Pendant une session, si rien n'a bougé
     * depuis 500 ms, on renvoie la dernière image.
     */
    @Synchronized
    fun repeatFrames(on: Boolean) {
        val h = helper ?: return
        if (on == repeating) return
        repeating = on
        if (!on) return
        h.handler.post(object : Runnable {
            override fun run() {
                val current = helper ?: return
                if (!repeating || current !== h) return
                if (SystemClock.elapsedRealtime() - lastFrameAt > 500) current.forceFrame()
                current.handler.postDelayed(this, 500)
            }
        })
    }

    private class FrameClock(private val inner: CapturerObserver) : CapturerObserver {
        override fun onCapturerStarted(success: Boolean) = inner.onCapturerStarted(success)
        override fun onCapturerStopped() = inner.onCapturerStopped()
        private var lastTimestampNs = 0L
        override fun onFrameCaptured(frame: VideoFrame) {
            lastFrameAt = SystemClock.elapsedRealtime()
            // Une image renvoyée par forceFrame() garde l'heure de l'originale : l'encodeur la jetterait
            // (« pas plus récente que la précédente »). On lui donne donc une heure neuve.
            if (frame.timestampNs > lastTimestampNs) {
                lastTimestampNs = frame.timestampNs
                inner.onFrameCaptured(frame)
            } else {
                lastTimestampNs = maxOf(System.nanoTime(), lastTimestampNs + 1_000_000)
                inner.onFrameCaptured(VideoFrame(frame.buffer, frame.rotation, lastTimestampNs))
            }
        }
    }

    @Synchronized
    fun ensureFactory(ctx: Context) {
        if (::factory.isInitialized) return
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(ctx.applicationContext).createInitializationOptions())
        egl = EglBase.create()
        factory = PeerConnectionFactory.builder()
            // Encodeur matériel du téléphone (H.264 / VP8), sinon VP8 logiciel.
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, false))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
    }

    /** À appeler APRÈS startForeground(type mediaProjection) : sinon Android 14 refuse la capture. */
    @Synchronized
    fun start(ctx: Context, permission: Intent, onStopped: () -> Unit) {
        stop()
        ensureFactory(ctx)
        val src = factory.createVideoSource(true)
        val h = SurfaceTextureHelper.create("MySleepCapture", egl.eglBaseContext)
        val cap = ScreenCapturerAndroid(permission, object : MediaProjection.Callback() {
            override fun onStop() {
                Log.i(TAG, "Partage d'écran arrêté par Android ou par l'utilisateur")
                ready = false
                Hub.update { it.copy(sharing = false) }
                onStopped()
            }
        })
        cap.initialize(h, ctx.applicationContext, FrameClock(src.capturerObserver))
        val (w, hgt) = scaled(ctx, 360)
        cap.startCapture(w, hgt, 5)
        format = Triple(w, hgt, 5)
        capturer = cap
        source = src
        helper = h
        ready = true
        Hub.update { it.copy(sharing = true) }
    }

    @Synchronized
    fun newTrack(id: String): VideoTrack? {
        val src = source ?: return null
        return factory.createVideoTrack(id, src)
    }

    /** Taille de l'image : le petit côté vaut au plus [shortSide] pixels, sans dépasser l'écran réel. */
    @Synchronized
    fun setQuality(ctx: Context, shortSide: Int, fps: Int) {
        val cap = capturer ?: return
        val (w, h) = scaled(ctx, shortSide)
        if (format == Triple(w, h, fps)) return
        try {
            cap.changeCaptureFormat(w, h, fps)
            source?.adaptOutputFormat(w, h, fps)
            format = Triple(w, h, fps)
        } catch (e: Exception) {
            Log.w(TAG, "Changement de format impossible : ${e.message}")
        }
    }

    fun idle(ctx: Context) = setQuality(ctx, 360, 5)

    val size get() = format.first to format.second
    val capturedFrames get() = capturer?.numCapturedFrames ?: -1

    @Synchronized
    fun stop() {
        ready = false
        repeating = false
        try { capturer?.stopCapture() } catch (_: Exception) { }
        capturer?.dispose()
        source?.dispose()
        helper?.dispose()
        capturer = null
        source = null
        helper = null
        format = Triple(0, 0, 0)
        Hub.update { it.copy(sharing = false) }
    }

    fun realSize(ctx: Context): Pair<Int, Int> {
        val wm = ctx.getSystemService(WindowManager::class.java)
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.currentWindowMetrics.bounds
            b.width() to b.height()
        } else {
            val m = DisplayMetrics()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(m)
            m.widthPixels to m.heightPixels
        }
    }

    private fun scaled(ctx: Context, shortSide: Int): Pair<Int, Int> {
        val (rw, rh) = realSize(ctx)
        val scale = min(1.0, shortSide.toDouble() / max(1, min(rw, rh)))
        // Dimensions paires (exigé par les encodeurs vidéo).
        return ((rw * scale).roundToInt() and 1.inv()) to ((rh * scale).roundToInt() and 1.inv())
    }
}
