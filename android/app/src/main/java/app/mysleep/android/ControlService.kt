package app.mysleep.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.PointF
import android.os.Build
import android.os.Bundle
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Contrôle à distance par l'accessibilité d'Android : la seule façon officielle, pour une application,
 * de toucher l'écran à la place de l'utilisateur. L'utilisateur l'active lui-même dans les réglages.
 * N'agit que sur ordre d'une session en cours (RemoteSession), jamais tout seul.
 */
class ControlService : AccessibilityService() {

    override fun onServiceConnected() {
        instance = this
        Hub.update { it.copy(control = true) }
        LiveService.instance?.controlChanged()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        Hub.update { it.copy(control = false) }
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    /** Taille réelle de l'écran (barres comprises), comme l'image envoyée au navigateur. */
    fun screenSize(): PointF {
        val wm = getSystemService(WindowManager::class.java)
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.currentWindowMetrics.bounds
            PointF(b.width().toFloat(), b.height().toFloat())
        } else {
            val m = DisplayMetrics()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(m)
            PointF(m.widthPixels.toFloat(), m.heightPixels.toFloat())
        }
    }

    /** Un doigt : posé, déplacé le long des points, levé. Un clic simple = un seul point, durée courte. */
    fun stroke(points: List<PointF>, durationMs: Long): Boolean {
        if (points.isEmpty()) return false
        val size = screenSize()
        val path = Path()
        points.forEachIndexed { i, p ->
            val x = (p.x * size.x).coerceIn(0f, size.x - 1)
            val y = (p.y * size.y).coerceIn(0f, size.y - 1)
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(1, 10_000)))
            .build()
        return dispatchGesture(gesture, null, null)
    }

    /** Molette : un glissé vertical (ou horizontal) au point visé. */
    fun scroll(at: PointF, dx: Int, dy: Int): Boolean {
        val stepY = (-dy / 100f * 0.18f).coerceIn(-0.45f, 0.45f)
        val stepX = (-dx / 100f * 0.18f).coerceIn(-0.45f, 0.45f)
        if (stepX == 0f && stepY == 0f) return false
        val from = PointF(at.x.coerceIn(0.1f, 0.9f), at.y.coerceIn(0.15f, 0.85f))
        val to = PointF((from.x + stepX).coerceIn(0.02f, 0.98f), (from.y + stepY).coerceIn(0.05f, 0.95f))
        return stroke(listOf(from, to), 180)
    }

    fun global(action: String): Boolean {
        val code = when (action) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            else -> return false
        }
        return performGlobalAction(code)
    }

    private fun focusedField(): AccessibilityNodeInfo? {
        val node = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return null
        return if (node.isEditable) node else null
    }

    private fun currentText(node: AccessibilityNodeInfo): String =
        if (Build.VERSION.SDK_INT >= 26 && node.isShowingHintText) "" else node.text?.toString() ?: ""

    private fun setText(node: AccessibilityNodeInfo, text: String, cursor: Int): Boolean {
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        val sel = Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor)
        }
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)
        return ok
    }

    /** Écrit du texte à l'endroit du curseur, dans le champ sélectionné. */
    fun type(s: String): Boolean {
        val node = focusedField() ?: return false
        val text = currentText(node)
        var start = node.textSelectionStart
        var end = node.textSelectionEnd
        if (start < 0 || start > text.length) start = text.length
        if (end < start || end > text.length) end = start
        return setText(node, text.substring(0, start) + s + text.substring(end), start + s.length)
    }

    fun backspace(): Boolean {
        val node = focusedField() ?: return false
        val text = currentText(node)
        var start = node.textSelectionStart
        var end = node.textSelectionEnd
        if (start < 0 || start > text.length) start = text.length
        if (end < start || end > text.length) end = start
        if (start == end) {
            if (start == 0) return true
            start -= Character.charCount(text.codePointBefore(start))
        }
        return setText(node, text.substring(0, start) + text.substring(end), start)
    }

    fun enter(): Boolean {
        val node = focusedField() ?: return false
        if (Build.VERSION.SDK_INT >= 30 &&
            node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) return true
        return if (node.isMultiLine) type("\n") else false
    }

    fun clipboardAction(action: Int): Boolean = focusedField()?.performAction(action) ?: false

    companion object {
        @Volatile var instance: ControlService? = null
    }
}
