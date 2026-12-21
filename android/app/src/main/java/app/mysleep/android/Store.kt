package app.mysleep.android

import android.content.Context
import android.content.SharedPreferences
import android.os.Build

/**
 * Réglages du téléphone. Le jeton reste dans le stockage privé de l'application (inaccessible aux autres
 * applications, exclu des sauvegardes) : c'est lui qui prouve au site que ce téléphone a été relié.
 */
object Store {
    const val DEFAULT_SERVER = "https://mysleep.onrender.com"
    private lateinit var prefs: SharedPreferences

    fun init(ctx: Context) {
        prefs = ctx.getSharedPreferences("mysleep", Context.MODE_PRIVATE)
    }

    var server: String
        get() = prefs.getString("server", DEFAULT_SERVER) ?: DEFAULT_SERVER
        set(v) = prefs.edit().putString("server", v).apply()
    var token: String?
        get() = prefs.getString("token", null)
        set(v) = prefs.edit().putString("token", v).apply()
    var agentId: String?
        get() = prefs.getString("agentId", null)
        set(v) = prefs.edit().putString("agentId", v).apply()
    var account: String?
        get() = prefs.getString("account", null)
        set(v) = prefs.edit().putString("account", v).apply()
    var name: String
        get() = prefs.getString("name", null) ?: defaultName()
        set(v) = prefs.edit().putString("name", v).apply()
    var accept: Boolean
        get() = prefs.getBoolean("accept", true)
        set(v) = prefs.edit().putBoolean("accept", v).apply()
    var blockedUntil: Long
        get() = prefs.getLong("blockedUntil", 0)
        set(v) = prefs.edit().putLong("blockedUntil", v).apply()

    val paired get() = !token.isNullOrEmpty()

    fun forget() {
        prefs.edit().remove("token").remove("agentId").remove("account").apply()
    }

    fun defaultName(): String {
        val model = Build.MODEL ?: "Android"
        val brand = Build.MANUFACTURER?.replaceFirstChar { it.uppercase() } ?: ""
        return (if (model.startsWith(brand, ignoreCase = true)) model else "$brand $model").trim().take(40)
    }

    val osDescription get() = "Android ${Build.VERSION.RELEASE} · ${defaultName()}"
}
