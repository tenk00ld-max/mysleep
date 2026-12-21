package app.mysleep.android

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/** État affiché par l'écran de l'application (aucun secret dedans). */
data class UiState(
    val paired: Boolean = Store.paired,
    val account: String? = Store.account,
    val name: String = Store.name,
    val server: String = Store.server,
    val link: Link = Link.Off,
    val sharing: Boolean = false,
    val control: Boolean = false,
    val accept: Boolean = Store.accept,
    val viewer: String? = null,
    val viewerSince: Long = 0,
    val mouse: Boolean = true,
    val keyboard: Boolean = true,
    val blockedUntil: Long = Store.blockedUntil,
    val waitingShare: Boolean = false,
)

enum class Link { Off, Connecting, Online, Unpaired }

object Hub {
    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state

    fun update(f: (UiState) -> UiState) = _state.update(f)
    fun refreshFromStore() = update {
        it.copy(paired = Store.paired, account = Store.account, name = Store.name, server = Store.server,
            accept = Store.accept, blockedUntil = Store.blockedUntil)
    }
}
