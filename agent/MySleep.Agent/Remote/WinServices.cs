using System.Runtime.InteropServices;
using MySleep.Core;

namespace MySleep.Agent.Remote;

/// <summary>Ce que Windows fournit aux sessions de bureau à distance.</summary>
internal sealed class WinServices : ISessionServices, IDisposable
{
    private readonly WinInput _input;
    private readonly Action<string> _notify;
    private readonly nint _userToken;

    /// <param name="systemMode">Vrai dans l'assistant lancé par le service (compte SYSTEM) : suit l'écran de connexion et l'UAC.</param>
    /// <param name="userToken">Jeton de l'utilisateur connecté (mode service), pour trouver son dossier Téléchargements.</param>
    public WinServices(bool systemMode, Action<string> notify, nint userToken = 0)
    {
        _input = new WinInput(followDesktop: systemMode);
        _notify = notify;
        _userToken = userToken;
        SystemMode = systemMode;
    }

    public bool SystemMode { get; }

    public IScreenSource OpenScreen()
    {
        if (SystemMode) Native.FollowInputDesktop();
        return SystemMode ? new DesktopFollowingScreen() : ScreenFactory.Open();
    }

    public IInputSink Input => _input;

    public IAudioSource? OpenAudio() => new WinAudio();

    public string FilesFolder => Path.Combine(DownloadsFolder(_userToken), "MySleep");

    public void NotifyLocal(string message) => _notify(message);

    // Encodage H.264 par la carte graphique (Media Foundation). MYSLEEP_NO_GPU=1 le désactive (VP8 seul).
    public string? HardwareEncoderName =>
        Environment.GetEnvironmentVariable("MYSLEEP_NO_GPU") == "1" ? null : MfH264Encoder.HardwareName;

    public IVideoEncoder? CreateHardwareEncoder(int width, int height, int kbps, int fps) =>
        new MfH264Encoder(width, height, kbps, fps);

    private static readonly Guid Downloads = new("374DE290-123F-4565-9164-39C4925E467B");

    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, nint token, out nint path);

    private static string DownloadsFolder(nint token)
    {
        if (SHGetKnownFolderPath(Downloads, 0, token, out var ptr) == 0)
        {
            try { return Marshal.PtrToStringUni(ptr)!; }
            finally { Marshal.FreeCoTaskMem(ptr); }
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    }

    public void Dispose() => _input.Dispose();
}

/// <summary>
/// En mode service : la capture suit le bureau actif (session ouverte, écran de connexion, UAC).
/// À chaque changement de bureau, la capture est recréée sur le nouveau.
/// </summary>
internal sealed class DesktopFollowingScreen : IScreenSource
{
    private IScreenSource _inner;
    private string? _desktop;
    private long _checkedAt;

    public DesktopFollowingScreen()
    {
        _desktop = Native.InputDesktopName();
        _inner = ScreenFactory.Open();
    }

    public int RefreshRate => _inner.RefreshRate;
    public int Width => _inner.Width;
    public int Height => _inner.Height;

    public ScreenFrame? Capture(int timeoutMs)
    {
        if (Environment.TickCount64 - _checkedAt > 250)
        {
            _checkedAt = Environment.TickCount64;
            var now = Native.InputDesktopName();
            if (now != null && now != _desktop)
            {
                CoreLog.Info($"Bureau actif : {now}");
                _desktop = now;
                _inner.Dispose();
                Native.FollowInputDesktop();
                _inner = ScreenFactory.Open();
            }
        }
        return _inner.Capture(timeoutMs);
    }

    public void Dispose() => _inner.Dispose();
}
