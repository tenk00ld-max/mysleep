namespace MySleep.Core;

/// <summary>Journal partagé : l'application branche ici son propre journal.</summary>
public static class CoreLog
{
    public static Action<string, string> Sink { get; set; } = (level, msg) => Console.WriteLine($"[{level}] {msg}");
    public static void Info(string msg) => Sink("INFO", msg);
    public static void Warn(string msg) => Sink("ATTENTION", msg);
    public static void Error(string msg, Exception? ex = null) => Sink("ERREUR", ex is null ? msg : $"{msg} : {ex.GetType().Name} {ex.Message}");
}

/// <summary>Une image de l'écran au format BGRA (4 octets par pixel).</summary>
public sealed class ScreenFrame
{
    public required byte[] Data { get; init; }
    public required int Width { get; init; }
    public required int Height { get; init; }
    public required int Stride { get; init; }
}

/// <summary>Capture de l'écran (Windows : DXGI ou GDI).</summary>
public interface IScreenSource : IDisposable
{
    /// <summary>Fréquence de l'écran en Hz (0 si inconnue).</summary>
    int RefreshRate { get; }
    int Width { get; }
    int Height { get; }

    /// <summary>
    /// Attend une nouvelle image au plus <paramref name="timeoutMs"/> millisecondes.
    /// Renvoie null si l'écran n'a pas changé (rien à encoder).
    /// </summary>
    ScreenFrame? Capture(int timeoutMs);
}

/// <summary>Souris et clavier simulés sur le PC.</summary>
public interface IInputSink
{
    /// <summary>Position absolue, de 0 à 1 sur la largeur et la hauteur de l'écran capturé.</summary>
    void MouseMove(double x, double y);
    void MouseMoveRelative(int dx, int dy);
    /// <param name="button">0 gauche, 1 milieu, 2 droit, 3 précédent, 4 suivant (comme le navigateur).</param>
    void MouseButton(int button, bool down);
    void Wheel(int dx, int dy);
    /// <param name="code">KeyboardEvent.code du navigateur (ex. « KeyA », « Enter »).</param>
    void Key(string code, bool down);
    /// <summary>Relâche toutes les touches et boutons (fin de session, perte de focus).</summary>
    void ReleaseAll();
    void SetClipboardText(string text);
    string? GetClipboardText();
    /// <summary>Ctrl + Alt + Suppr : possible seulement avec le service MySleep installé.</summary>
    bool SecureAttention();
}

/// <summary>Son du PC (ce que l'utilisateur entendrait) : PCM 16 bits, 48 kHz, stéréo entrelacé.</summary>
public interface IAudioSource : IDisposable
{
    event Action<short[]>? Samples;
    void Start();
    void Stop();
}

/// <summary>Ce que l'application Windows fournit aux sessions.</summary>
public interface ISessionServices
{
    IScreenSource OpenScreen();
    IInputSink Input { get; }
    IAudioSource? OpenAudio();
    /// <summary>Dossier où ranger les fichiers reçus (Premium).</summary>
    string FilesFolder { get; }
    /// <summary>Prévient la personne devant le PC qu'une session commence ou se termine.</summary>
    void NotifyLocal(string message);
}
