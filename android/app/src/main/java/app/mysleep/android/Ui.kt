package app.mysleep.android

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.random.Random

// Couleurs du site (thème nuit).
private val Nuit = Color(0xFF0B0C18)
private val Surface = Color(0xD9262B4C)
private val Line = Color(0x249AA6FF)
private val LineStrong = Color(0x529AA6FF)
private val Texte = Color(0xFFE8EAF7)
private val Muted = Color(0xFFA2A8C9)
private val Lune = Color(0xFFF2E7A6)
private val LuneBord = Color(0xFFC9B86A)
private val SurLune = Color(0xFF12142A)
private val Reve = Color(0xFF9AA6FF)
private val Ok = Color(0xFF8FE3B0)
private val Danger = Color(0xFFFF7A8A)
private val Etoile = Color(0xFF3A3F6B)

private val Pixel = FontFamily(Font(R.font.pixelify))
private val Lecture = FontFamily(Font(R.font.atkinson), Font(R.font.atkinson_bold, FontWeight.Bold))

@Composable
fun MySleepScreen(activity: MainActivity) {
    val state by Hub.state.collectAsStateWithLifecycle()
    MaterialTheme(
        colorScheme = darkColorScheme(primary = Lune, onPrimary = SurLune, background = Nuit, surface = Nuit, onSurface = Texte),
        typography = MaterialTheme.typography.copy(bodyLarge = TextStyle(fontFamily = Lecture, fontSize = 16.sp, color = Texte)),
    ) {
        Box(Modifier.fillMaxSize().background(Nuit)) {
            Stars()
            Column(
                Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                if (state.paired) Home(activity, state) else PairScreen(activity, state)
            }
        }
    }
}

@Composable
private fun Stars() {
    // Ciel fixe : une appli qui reste ouverte ne doit pas redessiner l'écran en permanence (batterie).
    val stars = remember { List(70) { Triple(Random.nextFloat(), Random.nextFloat(), Random.nextFloat()) } }
    Canvas(Modifier.fillMaxSize()) {
        stars.forEachIndexed { i, (x, y, s) ->
            val px = (2 + s * 3).dp.toPx()
            drawRect(if (i % 9 == 0) Lune.copy(alpha = 0.6f) else Etoile.copy(alpha = if (i % 2 == 0) 0.6f else 1f),
                topLeft = Offset(x * size.width, y * size.height), size = androidx.compose.ui.geometry.Size(px, px))
        }
    }
}

@Composable
private fun Title(text: String, size: Int = 30) =
    Text(text, fontFamily = Pixel, fontSize = size.sp, color = Texte)

@Composable
private fun Body(text: String, color: Color = Muted, size: Int = 15) =
    Text(text, fontFamily = Lecture, fontSize = size.sp, color = color, lineHeight = (size * 1.45).sp)

@Composable
private fun Card(gold: Boolean = false, content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxWidth()
            .background(if (gold) Color(0x26F2E7A6) else Surface, RoundedCornerShape(22.dp))
            .border(1.dp, if (gold) LuneBord else Line, RoundedCornerShape(22.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) { content() }
}

@Composable
private fun MainButton(text: String, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    Button(
        onClick = onClick, enabled = enabled,
        modifier = Modifier.fillMaxWidth().height(52.dp),
        shape = RoundedCornerShape(16.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (danger) Danger else Lune, contentColor = if (danger) Color.White else SurLune,
            disabledContainerColor = LineStrong, disabledContentColor = Muted,
        ),
    ) { Text(text, fontFamily = Lecture, fontWeight = FontWeight.Bold, fontSize = 16.sp) }
}

@Composable
private fun GhostButton(text: String, color: Color = Texte, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.fillMaxWidth().border(1.dp, LineStrong, RoundedCornerShape(16.dp))) {
        Text(text, fontFamily = Lecture, fontWeight = FontWeight.Bold, color = color, fontSize = 15.sp)
    }
}

@Composable
private fun Field(value: String, onChange: (String) -> Unit, label: String, code: Boolean = false, keyboard: KeyboardType = KeyboardType.Text) {
    OutlinedTextField(
        value = value, onValueChange = onChange, singleLine = true,
        label = { Text(label, fontFamily = Lecture) },
        textStyle = TextStyle(fontFamily = if (code) Pixel else Lecture, fontSize = if (code) 26.sp else 16.sp, color = Texte,
            letterSpacing = if (code) 4.sp else 0.sp, textAlign = if (code) TextAlign.Center else TextAlign.Start),
        keyboardOptions = KeyboardOptions(capitalization = if (code) KeyboardCapitalization.Characters else KeyboardCapitalization.Sentences,
            keyboardType = keyboard, autoCorrectEnabled = false),
        shape = RoundedCornerShape(16.dp),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Lune, unfocusedBorderColor = LineStrong,
            focusedLabelColor = Lune, unfocusedLabelColor = Muted, cursorColor = Lune),
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
private fun CodeField(value: TextFieldValue, onChange: (TextFieldValue) -> Unit) {
    OutlinedTextField(
        value = value, onValueChange = onChange, singleLine = true,
        label = { Text("Code", fontFamily = Lecture) },
        textStyle = TextStyle(fontFamily = Pixel, fontSize = 26.sp, color = Texte, letterSpacing = 4.sp, textAlign = TextAlign.Center),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false),
        shape = RoundedCornerShape(16.dp),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Lune, unfocusedBorderColor = LineStrong,
            focusedLabelColor = Lune, unfocusedLabelColor = Muted, cursorColor = Lune),
        modifier = Modifier.fillMaxWidth(),
    )
}

// ---------- Appairage ----------

@Composable
private fun PairScreen(activity: MainActivity, state: UiState) {
    // TextFieldValue : on remet le curseur à la fin après l'ajout automatique du tiret.
    var code by remember { mutableStateOf(TextFieldValue("")) }
    var name by remember { mutableStateOf(Store.name) }
    var server by remember { mutableStateOf(Store.server) }
    var advanced by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    Spacer(Modifier.height(12.dp))
    Moon(96)
    Title("MySleep", 38)
    Body("Contrôle ce téléphone depuis ton ordinateur, dans Chrome, sans rien installer sur l'ordinateur.", Texte, 17)
    if (state.link == Link.Unpaired) Card { Body("Ce téléphone a été retiré de ton compte. Relie-le de nouveau avec un nouveau code.", Danger) }
    Card {
        Title("Relier ce téléphone", 20)
        Body("1. Sur le site, ouvre le tableau de bord et appuie sur « Relier un appareil ».\n2. Tape ici le code à 8 caractères (valable 10 minutes).")
        CodeField(code) { v ->
            val f = formatCode(v.text)
            code = TextFieldValue(f, TextRange(f.length))
            error = null
        }
        Field(name, { name = it.take(40) }, "Nom de ce téléphone")
        AnimatedVisibility(advanced) { Field(server, { server = it }, "Adresse du site", keyboard = KeyboardType.Uri) }
        if (!advanced) Text("Autre serveur MySleep…", fontFamily = Lecture, color = Reve, fontSize = 14.sp,
            modifier = Modifier.clickable { advanced = true })
        error?.let { Body(it, Danger) }
        MainButton(if (busy) "Connexion…" else "Relier", enabled = !busy && code.text.count { it.isLetterOrDigit() } == 8) {
            busy = true
            error = null
            scope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        val url = Api.normalizeServer(server)
                        url to Api.pair(url, code.text, name.trim().ifEmpty { Store.defaultName() })
                    }
                }
                busy = false
                result.onSuccess { (url, p) ->
                    Store.server = url
                    Store.name = name.trim().ifEmpty { Store.defaultName() }
                    Store.agentId = p.agentId
                    Store.account = p.account
                    Store.token = p.token
                    Hub.refreshFromStore()
                    Hub.update { it.copy(link = Link.Connecting) }
                    LiveService.start(activity)
                    if (!activity.notificationsAllowed) activity.askNotifications()
                }.onFailure { e ->
                    android.util.Log.w("MySleep", "Appairage impossible", e)
                    error = when (e) {
                        is ApiException -> e.message
                        else -> "Impossible de joindre le site. Vérifie ta connexion Internet."
                    }
                }
            }
        }
    }
    Body("Le téléphone se connecte au site en sortie (comme une appli de messagerie) : aucun port n'est ouvert, et rien ne se passe sans que tu le voies.", Muted, 13)
}

private fun formatCode(v: String): String {
    val clean = v.uppercase().filter { it.isLetterOrDigit() }.take(8)
    return if (clean.length > 4) clean.substring(0, 4) + "-" + clean.substring(4) else clean
}

@Composable
private fun Moon(size: Int) {
    Image(painterResource(R.drawable.ic_launcher_foreground), contentDescription = null, modifier = Modifier.size(size.dp))
}

// ---------- Accueil ----------

@Composable
private fun Home(activity: MainActivity, state: UiState) {
    val tick = activity.resumeTick.intValue
    var confirmUnpair by remember { mutableStateOf(false) }
    var unpairing by remember { mutableStateOf(false) }
    var unpairWarning by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    // L'horloge ne tourne que s'il y a une durée à afficher (session en cours ou blocage).
    LaunchedEffect(state.viewer, state.blockedUntil) {
        now = System.currentTimeMillis()
        while (state.viewer != null || state.blockedUntil > now) { delay(1000); now = System.currentTimeMillis() }
    }

    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Moon(64)
        Column(Modifier.weight(1f)) {
            Title(state.name, 22)
            state.account?.let { Body("Compte : $it", Muted, 14) }
        }
    }
    Status(state)

    // Quelqu'un est connecté : c'est la première chose à voir.
    state.viewer?.let { viewer ->
        Card(gold = true) {
            Title("Connecté", 20)
            Body("$viewer voit ton écran depuis ${duration(now - state.viewerSince)}.", Texte)
            Toggle("Autoriser les touchers (souris)", state.mouse) { LiveService.instance?.setPermissions(it, state.keyboard) }
            Toggle("Autoriser le clavier", state.keyboard) { LiveService.instance?.setPermissions(state.mouse, it) }
            MainButton("Terminer la session") { LiveService.instance?.endSession() }
            GhostButton("Expulser (bloque 10 minutes)", Danger) { LiveService.instance?.kick() }
        }
    }
    if (state.blockedUntil > now) Card {
        Body("Connexions bloquées jusqu'à ${SimpleDateFormat("HH:mm", Locale.FRANCE).format(Date(state.blockedUntil))}.", Danger)
        GhostButton("Débloquer maintenant") { LiveService.instance?.unblock() ?: run { Store.blockedUntil = 0; Hub.refreshFromStore() } }
    }
    if (state.waitingShare && !state.sharing) Card(gold = true) {
        Body("Quelqu'un vient d'essayer de se connecter : autorise le partage d'écran ci-dessous, puis il pourra réessayer.", Texte)
    }

    Card {
        Title("Pour être joignable", 20)
        Step(
            done = state.sharing, title = "Partage d'écran",
            text = if (state.sharing) "Autorisé. Android affiche une icône de partage tant qu'il est actif."
            else "Android demande ton accord : choisis « Tout l'écran ». À refaire après chaque redémarrage du téléphone.",
            action = if (state.sharing) "Arrêter" else "Autoriser",
        ) {
            if (state.sharing) LiveService.start(activity, android.content.Intent(LiveService.ACTION_STOP_SHARE)) else activity.askScreenShare()
        }
        Step(
            done = state.control, title = "Contrôle à distance",
            text = if (state.control) "Activé : tes clics deviennent des touchers sur le téléphone."
            else "Réglages › Accessibilité › MySleep › activer. Sans ça, l'écran est visible mais pas contrôlable.",
            action = if (state.control) null else "Ouvrir les réglages",
        ) { activity.openAccessibility() }
        if (!state.control) Body("Android 13 et plus affiche « Paramètre restreint » pour une appli installée hors Play Store : ouvre Infos sur l'appli › ⋮ (en haut à droite) › « Autoriser les paramètres restreints », puis reviens activer MySleep.", Muted, 13)
        if (!state.control) Text("Ouvrir Infos sur l'appli", fontFamily = Lecture, color = Reve, fontSize = 14.sp,
            modifier = Modifier.clickable { activity.openAppDetails() })
        val battery = remember(tick) { activity.batteryFree }
        Step(
            done = battery, title = "Batterie",
            text = if (battery) "MySleep n'est pas endormi par Android." else "Sinon Android coupe MySleep au bout d'un moment et le téléphone n'est plus joignable.",
            action = if (battery) null else "Ne pas limiter",
        ) { activity.askBattery() }
        val notifs = remember(tick) { activity.notificationsAllowed }
        if (!notifs) Step(done = false, title = "Notifications",
            text = "Pour savoir tout de suite quand quelqu'un se connecte.", action = "Autoriser") { activity.askNotifications() }
    }

    Card {
        Toggle("Accepter les connexions", state.accept) {
            Store.accept = it
            Hub.refreshFromStore()
        }
        Body(if (state.accept) "Depuis le tableau de bord du site, ouvre ce téléphone comme un PC." else "Toute tentative est refusée, même avec ton compte.", Muted, 13)
    }

    GhostButton(if (unpairing) "Retrait…" else "Délier ce téléphone", Danger) { if (!unpairing) confirmUnpair = true }
    Body("MySleep Android ${BuildConfig.VERSION_NAME} · ${Store.server.removePrefix("https://")}", Muted, 12)

    if (confirmUnpair) AlertDialog(
        onDismissRequest = { confirmUnpair = false },
        containerColor = Color(0xFF1A1D36),
        title = { Text("Délier ce téléphone ?", fontFamily = Pixel, color = Texte) },
        text = { Body("Il disparaît de ton compte et plus personne ne peut s'y connecter. Il faudra un nouveau code pour le relier.") },
        confirmButton = {
            TextButton(onClick = {
                confirmUnpair = false
                unpairing = true
                scope.launch {
                    val token = Store.token
                    val ok = withContext(Dispatchers.IO) { runCatching { if (token != null) Api.unpair(Store.server, token) }.isSuccess }
                    activity.stopService(android.content.Intent(activity, LiveService::class.java))
                    Store.forget()
                    Hub.refreshFromStore()
                    Hub.update { it.copy(link = Link.Off, viewer = null) }
                    unpairing = false
                    unpairWarning = !ok
                }
            }) { Text("Délier", color = Danger, fontFamily = Lecture, fontWeight = FontWeight.Bold) }
        },
        dismissButton = { TextButton(onClick = { confirmUnpair = false }) { Text("Annuler", color = Texte, fontFamily = Lecture) } },
    )
    if (unpairWarning) AlertDialog(
        onDismissRequest = { unpairWarning = false },
        containerColor = Color(0xFF1A1D36),
        title = { Text("Site injoignable", fontFamily = Pixel, color = Texte) },
        text = { Body("Le téléphone a oublié son accès, mais le site n'a pas pu être prévenu. Retire-le aussi depuis le tableau de bord.") },
        confirmButton = { TextButton(onClick = { unpairWarning = false }) { Text("Compris", color = Lune, fontFamily = Lecture) } },
    )
}

@Composable
private fun Status(state: UiState) {
    val (color, text) = when {
        state.link == Link.Online && state.sharing && state.accept -> Ok to "Prêt : joignable depuis le site"
        state.link == Link.Online && !state.accept -> Muted to "En ligne, connexions refusées"
        state.link == Link.Online -> Lune to "En ligne : autorise le partage d'écran"
        state.link == Link.Connecting -> Reve to "Connexion au site…"
        else -> Muted to "Hors ligne"
    }
    Row(
        Modifier.fillMaxWidth().background(Surface, RoundedCornerShape(50)).border(1.dp, Line, RoundedCornerShape(50)).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (state.link == Link.Connecting) Pulse(color) else Box(Modifier.size(10.dp).background(color, CircleShape))
        Body(text, Texte, 15)
    }
}

/** Point qui clignote : n'existe (donc ne coûte) que pendant la connexion au site. */
@Composable
private fun Pulse(color: Color) {
    val pulse = rememberInfiniteTransition(label = "statut")
    val a by pulse.animateFloat(0.4f, 1f, infiniteRepeatable(tween(1100), RepeatMode.Reverse), label = "pouls")
    Box(Modifier.size(10.dp).graphicsLayer { alpha = a }.background(color, CircleShape))
}

@Composable
private fun Step(done: Boolean, title: String, text: String, action: String?, onClick: () -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        Box(
            Modifier.padding(top = 2.dp).size(24.dp).background(if (done) Ok else Color.Transparent, CircleShape)
                .border(2.dp, if (done) Ok else LineStrong, CircleShape),
            contentAlignment = Alignment.Center,
        ) { if (done) Text("✓", color = SurLune, fontSize = 14.sp, fontWeight = FontWeight.Bold) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, fontFamily = Lecture, fontWeight = FontWeight.Bold, color = Texte, fontSize = 16.sp)
            Body(text, Muted, 14)
            if (action != null) {
                Button(onClick = onClick, shape = RoundedCornerShape(12.dp),
                    colors = if (done) ButtonDefaults.buttonColors(containerColor = LineStrong, contentColor = Texte)
                    else ButtonDefaults.buttonColors(containerColor = Lune, contentColor = SurLune)) {
                    Text(action, fontFamily = Lecture, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
    Spacer(Modifier.width(1.dp))
}

@Composable
private fun Toggle(label: String, value: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontFamily = Lecture, color = Texte, fontSize = 15.sp, modifier = Modifier.weight(1f))
        Switch(value, onChange, colors = SwitchDefaults.colors(checkedThumbColor = SurLune, checkedTrackColor = Lune,
            uncheckedThumbColor = Muted, uncheckedTrackColor = Color(0xFF1A1D36), uncheckedBorderColor = LineStrong))
    }
}

private fun duration(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0)
    return if (s < 60) "$s s" else if (s < 3600) "${s / 60} min" else "${s / 3600} h ${(s % 3600) / 60} min"
}
