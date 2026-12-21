package app.mysleep.android

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.mutableIntStateOf

class MainActivity : ComponentActivity() {
    /** Incrémenté à chaque retour dans l'app : les états lus dans les réglages d'Android sont relus. */
    val resumeTick = mutableIntStateOf(0)

    private val projection = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val data = res.data
        if (res.resultCode == Activity.RESULT_OK && data != null) {
            LiveService.start(this, Intent(LiveService.ACTION_SHARE).putExtra(LiveService.EXTRA_DATA, data))
        }
    }
    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { resumeTick.intValue++ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Hub.refreshFromStore()
        LiveService.start(this)
        setContent { MySleepScreen(this) }
    }

    override fun onResume() {
        super.onResume()
        resumeTick.intValue++
    }

    fun askScreenShare() {
        val mpm = getSystemService(MediaProjectionManager::class.java)
        // Android 14+ : on demande directement « tout l'écran » (une seule appli ne servirait à rien ici).
        val intent = if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        else mpm.createScreenCaptureIntent()
        try { projection.launch(intent) } catch (_: Exception) {
            Toast.makeText(this, "Ce téléphone refuse le partage d'écran.", Toast.LENGTH_LONG).show()
        }
    }

    /** Ouvre un écran des réglages d'Android ; certains téléphones n'en ont pas : on le dit au lieu de planter. */
    private fun openSettings(vararg intents: Intent) {
        for (i in intents) {
            try { startActivity(i); return } catch (_: Exception) { }
        }
        Toast.makeText(this, "Ce téléphone n'a pas cet écran de réglages. Cherche « MySleep » dans les Réglages.", Toast.LENGTH_LONG).show()
    }

    fun openAccessibility() = openSettings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS), Intent(Settings.ACTION_SETTINGS))

    fun openAppDetails() = openSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

    val batteryFree: Boolean get() = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)

    @android.annotation.SuppressLint("BatteryLife")
    fun askBattery() = openSettings(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
    )

    val notificationsAllowed: Boolean
        get() = Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun askNotifications() {
        if (Build.VERSION.SDK_INT >= 33) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
