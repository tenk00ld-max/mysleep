package app.mysleep.android

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

class ApiException(message: String) : Exception(message)

/** Appels sortants vers le site (HTTPS). Le téléphone n'ouvre aucun port et n'accepte aucune connexion entrante. */
object Api {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()
    private val JSON = "application/json; charset=utf-8".toMediaType()
    private val userAgent = "MySleepAndroid/${BuildConfig.VERSION_NAME}"

    data class Paired(val agentId: String, val token: String, val account: String)

    /** Adresse du site : https obligatoire (http seulement pour un serveur de test sur ce réseau local). */
    fun normalizeServer(input: String): String {
        var text = input.trim().trimEnd('/')
        if (text.isEmpty() || text == "https:") return Store.DEFAULT_SERVER
        if (!text.contains("://")) text = "https://$text"
        val uri = try { URI(text) } catch (e: Exception) { throw ApiException("Adresse du site invalide. Exemple : ${Store.DEFAULT_SERVER}") }
        val host = uri.host ?: throw ApiException("Adresse du site invalide. Exemple : ${Store.DEFAULT_SERVER}")
        val local = host == "localhost" || host.startsWith("127.") || host.startsWith("192.168.") || host.startsWith("10.")
        // http n'est accepté que par la version de test, pour un serveur local : la vraie app exige https.
        if (uri.scheme != "https" && !(BuildConfig.DEBUG && local && uri.scheme == "http")) throw ApiException("L'adresse doit commencer par https:// (connexion chiffrée).")
        return "${uri.scheme}://$host${if (uri.port > 0) ":${uri.port}" else ""}"
    }

    fun pair(server: String, code: String, name: String): Paired {
        val body = JSONObject()
            .put("code", code)
            .put("name", name)
            .put("os", Store.osDescription)
            .put("version", BuildConfig.VERSION_NAME)
        val req = Request.Builder().url("$server/api/agent/pair").header("User-Agent", userAgent)
            .post(body.toString().toRequestBody(JSON)).build()
        http.newCall(req).execute().use { res ->
            val json = try { JSONObject(res.body?.string() ?: "{}") } catch (e: Exception) { JSONObject() }
            if (!res.isSuccessful) throw ApiException(json.optString("error").ifEmpty { "Erreur ${res.code}" })
            val token = json.optString("token")
            val agentId = json.optString("agentId")
            if (token.isEmpty() || agentId.isEmpty()) throw ApiException("Réponse du site incomplète.")
            return Paired(agentId, token, json.optString("account"))
        }
    }

    /** Délier : le site révoque le jeton tout de suite (le téléphone disparaît du compte). */
    fun unpair(server: String, token: String) {
        val req = Request.Builder().url("$server/api/agent/unpair").header("User-Agent", userAgent)
            .header("Authorization", "Bearer $token").post("{}".toRequestBody(JSON)).build()
        http.newCall(req).execute().use { res -> if (!res.isSuccessful) throw ApiException("Erreur ${res.code}") }
    }

    fun liveRequest(server: String, token: String): Request {
        val ws = server.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")
        return Request.Builder().url("$ws/api/agent/ws")
            .header("Authorization", "Bearer $token")
            .header("User-Agent", userAgent)
            .build()
    }
}
