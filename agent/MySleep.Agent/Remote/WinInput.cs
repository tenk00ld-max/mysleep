using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Security.Principal;
using MySleep.Core;

namespace MySleep.Agent.Remote;

/// <summary>
/// Souris et clavier simulés avec SendInput, comme un vrai périphérique.
/// Les touches sont envoyées par « code de position » (scancode) : la disposition AZERTY du PC
/// s'applique, et les jeux qui lisent les scancodes (DirectInput, Raw Input) les reçoivent.
/// Tout passe par un seul fil dédié, qui suit le bureau actif quand l'agent tourne en service.
/// </summary>
internal sealed class WinInput : IInputSink, IDisposable
{
    private readonly BlockingCollection<Action> _queue = new(4096);
    private readonly Thread _thread;
    private readonly bool _followDesktop;
    private readonly HashSet<string> _down = new();
    private readonly HashSet<int> _buttons = new();
    private readonly int _ownIntegrity;
    private long _applied, _refused;
    private volatile string? _problem;
    private long _lastCheck;

    public WinInput(bool followDesktop)
    {
        _followDesktop = followDesktop;
        _ownIntegrity = Native.IntegrityOf(Native.GetCurrentProcess()) ?? 0x2000;
        CoreLog.Info($"Saisie : niveau d'intégrité 0x{_ownIntegrity:X} ({(_ownIntegrity >= 0x4000 ? "système" : _ownIntegrity >= 0x3000 ? "administrateur" : "normal")})");
        _thread = new Thread(Run) { IsBackground = true, Name = "MySleep saisie" };
        _thread.Start();
    }

    private void Run()
    {
        foreach (var action in _queue.GetConsumingEnumerable())
        {
            try
            {
                if (_followDesktop && !Native.FollowInputDesktop())
                    SetProblem("le service MySleep n'arrive pas à atteindre le bureau affiché");
                action();
            }
            catch (Exception ex)
            {
                CoreLog.Warn($"Saisie : {ex.Message}");
            }
        }
    }

    private void Post(Action action)
    {
        if (!_queue.IsAddingCompleted) _queue.TryAdd(action);
    }

    public InputHealth Health => new(Interlocked.Read(ref _applied), Interlocked.Read(ref _refused), _problem);

    private void SetProblem(string? problem)
    {
        if (_problem == problem) return;
        _problem = problem;
        if (problem != null) CoreLog.Warn($"Saisie : {problem}");
        else CoreLog.Info("Saisie : de nouveau acceptée par Windows");
    }

    /// <summary>
    /// Vérifie (au plus 2 fois par seconde, ou à chaque clic / touche) si Windows va jeter nos commandes :
    /// une fenêtre lancée « en administrateur » au premier plan bloque un programme normal (UIPI).
    /// </summary>
    private void CheckForeground(bool force)
    {
        if (_ownIntegrity >= 0x4000) return; // service MySleep (système) : rien ne lui est fermé
        var now = Environment.TickCount64;
        if (!force && now - _lastCheck < 500) return;
        _lastCheck = now;
        SetProblem(Native.ForegroundIsHigher(_ownIntegrity)
            ? "une fenêtre lancée en administrateur est au premier plan sur le PC : Windows bloque la souris et le clavier venant de MySleep. Active le service MySleep (fenêtre MySleep → Réglages) pour pouvoir la piloter."
            : null);
    }

    private void Send(params Native.INPUT[] inputs)
    {
        var sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Native.INPUT>());
        if (sent == inputs.Length && _problem != null && _ownIntegrity >= 0x4000) SetProblem(null);
        if (sent == inputs.Length && _problem == null) { Interlocked.Increment(ref _applied); return; }
        Interlocked.Increment(ref _refused);
        if (sent != inputs.Length)
        {
            var err = Marshal.GetLastWin32Error();
            SetProblem(err == 5
                ? "Windows refuse la saisie simulée (écran sécurisé ou fenêtre protégée au premier plan)"
                : $"Windows a refusé la saisie (erreur {err})");
        }
    }

    private static Native.INPUT Mouse(uint flags, int dx = 0, int dy = 0, uint data = 0) => new()
    {
        type = Native.INPUT_MOUSE,
        u = new Native.INPUTUNION { mi = new Native.MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags } },
    };

    // ---------- Souris ----------

    public void MouseMove(double x, double y) => Post(() =>
    {
        // Coordonnées absolues 0..65535 sur l'écran principal (celui qui est capturé).
        var ax = (int)Math.Round(Math.Clamp(x, 0, 1) * 65535);
        var ay = (int)Math.Round(Math.Clamp(y, 0, 1) * 65535);
        CheckForeground(false);
        Send(Mouse(Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE, ax, ay));
    });

    public void MouseMoveRelative(int dx, int dy) => Post(() =>
        Send(Mouse(Native.MOUSEEVENTF_MOVE, Math.Clamp(dx, -2000, 2000), Math.Clamp(dy, -2000, 2000))));

    public void MouseButton(int button, bool down) => Post(() =>
    {
        if (down) _buttons.Add(button); else _buttons.Remove(button);
        CheckForeground(down);
        var (flags, data) = button switch
        {
            0 => (down ? Native.MOUSEEVENTF_LEFTDOWN : Native.MOUSEEVENTF_LEFTUP, 0u),
            1 => (down ? Native.MOUSEEVENTF_MIDDLEDOWN : Native.MOUSEEVENTF_MIDDLEUP, 0u),
            2 => (down ? Native.MOUSEEVENTF_RIGHTDOWN : Native.MOUSEEVENTF_RIGHTUP, 0u),
            3 => (down ? Native.MOUSEEVENTF_XDOWN : Native.MOUSEEVENTF_XUP, 1u), // XBUTTON1 : précédent
            4 => (down ? Native.MOUSEEVENTF_XDOWN : Native.MOUSEEVENTF_XUP, 2u), // XBUTTON2 : suivant
            _ => (0u, 0u),
        };
        if (flags != 0) Send(Mouse(flags, data: data));
    });

    public void Wheel(int dx, int dy) => Post(() =>
    {
        // Le navigateur compte en pixels ; Windows en crans de 120. On garde la finesse des pavés tactiles.
        if (dy != 0) Send(Mouse(Native.MOUSEEVENTF_WHEEL, data: unchecked((uint)Math.Clamp(dy, -1200, 1200))));
        if (dx != 0) Send(Mouse(Native.MOUSEEVENTF_HWHEEL, data: unchecked((uint)Math.Clamp(dx, -1200, 1200))));
    });

    // ---------- Clavier ----------

    public void Key(string code, bool down) => Post(() =>
    {
        if (!KeyMap.TryGet(code, out var scan, out var extended)) return;
        if (down) _down.Add(code); else if (!_down.Remove(code)) return;
        CheckForeground(down);
        SendKey(scan, extended, down);
    });

    private void SendKey(ushort scan, bool extended, bool down)
    {
        var flags = Native.KEYEVENTF_SCANCODE | (extended ? Native.KEYEVENTF_EXTENDEDKEY : 0) | (down ? 0 : Native.KEYEVENTF_KEYUP);
        Send(new Native.INPUT
        {
            type = Native.INPUT_KEYBOARD,
            u = new Native.INPUTUNION { ki = new Native.KEYBDINPUT { wScan = scan, dwFlags = flags } },
        });
    }

    public void ReleaseAll() => Post(() =>
    {
        foreach (var code in _down.ToArray())
            if (KeyMap.TryGet(code, out var scan, out var ext)) SendKey(scan, ext, false);
        _down.Clear();
        foreach (var b in _buttons.ToArray())
        {
            _buttons.Remove(b);
            var flags = b switch { 0 => Native.MOUSEEVENTF_LEFTUP, 1 => Native.MOUSEEVENTF_MIDDLEUP, 2 => Native.MOUSEEVENTF_RIGHTUP, _ => Native.MOUSEEVENTF_XUP };
            Send(Mouse(flags, data: b == 3 ? 1u : b == 4 ? 2u : 0u));
        }
    });

    // ---------- Presse-papiers (texte uniquement) ----------

    public void SetClipboardText(string text) => OnSta(() =>
    {
        if (string.IsNullOrEmpty(text)) Clipboard.Clear(); else Clipboard.SetText(text);
        return true;
    });

    public string? GetClipboardText() => OnSta(() => Clipboard.ContainsText() ? Clipboard.GetText() : "");

    private T? OnSta<T>(Func<T> fn)
    {
        T? result = default;
        var t = new Thread(() =>
        {
            if (_followDesktop) Native.FollowInputDesktop();
            for (var i = 0; i < 5; i++) // le presse-papiers peut être occupé par un autre programme
            {
                try { result = fn(); return; }
                catch (ExternalException) { Thread.Sleep(50); }
            }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        t.Join(2000);
        return result;
    }

    // ---------- Ctrl + Alt + Suppr ----------

    public bool SecureAttention()
    {
        // Windows n'accepte cette combinaison simulée que d'un service système (sécurité de Windows).
        if (!WindowsIdentity.GetCurrent().IsSystem) return false;
        try
        {
            Native.SendSAS(false);
            return true;
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Ctrl+Alt+Suppr refusé : {ex.Message}");
            return false;
        }
    }

    public void Dispose()
    {
        ReleaseAll();
        _queue.CompleteAdding();
        _thread.Join(500);
    }
}

/// <summary>KeyboardEvent.code (navigateur) → scancode Windows (jeu 1).</summary>
internal static class KeyMap
{
    // Bit 0x100 = touche « étendue » (préfixe E0).
    private static readonly Dictionary<string, int> Codes = new()
    {
        ["Escape"] = 0x01, ["Digit1"] = 0x02, ["Digit2"] = 0x03, ["Digit3"] = 0x04, ["Digit4"] = 0x05,
        ["Digit5"] = 0x06, ["Digit6"] = 0x07, ["Digit7"] = 0x08, ["Digit8"] = 0x09, ["Digit9"] = 0x0A,
        ["Digit0"] = 0x0B, ["Minus"] = 0x0C, ["Equal"] = 0x0D, ["Backspace"] = 0x0E, ["Tab"] = 0x0F,
        ["KeyQ"] = 0x10, ["KeyW"] = 0x11, ["KeyE"] = 0x12, ["KeyR"] = 0x13, ["KeyT"] = 0x14, ["KeyY"] = 0x15,
        ["KeyU"] = 0x16, ["KeyI"] = 0x17, ["KeyO"] = 0x18, ["KeyP"] = 0x19, ["BracketLeft"] = 0x1A,
        ["BracketRight"] = 0x1B, ["Enter"] = 0x1C, ["ControlLeft"] = 0x1D, ["KeyA"] = 0x1E, ["KeyS"] = 0x1F,
        ["KeyD"] = 0x20, ["KeyF"] = 0x21, ["KeyG"] = 0x22, ["KeyH"] = 0x23, ["KeyJ"] = 0x24, ["KeyK"] = 0x25,
        ["KeyL"] = 0x26, ["Semicolon"] = 0x27, ["Quote"] = 0x28, ["Backquote"] = 0x29, ["ShiftLeft"] = 0x2A,
        ["Backslash"] = 0x2B, ["KeyZ"] = 0x2C, ["KeyX"] = 0x2D, ["KeyC"] = 0x2E, ["KeyV"] = 0x2F,
        ["KeyB"] = 0x30, ["KeyN"] = 0x31, ["KeyM"] = 0x32, ["Comma"] = 0x33, ["Period"] = 0x34,
        ["Slash"] = 0x35, ["ShiftRight"] = 0x36, ["NumpadMultiply"] = 0x37, ["AltLeft"] = 0x38,
        ["Space"] = 0x39, ["CapsLock"] = 0x3A, ["F1"] = 0x3B, ["F2"] = 0x3C, ["F3"] = 0x3D, ["F4"] = 0x3E,
        ["F5"] = 0x3F, ["F6"] = 0x40, ["F7"] = 0x41, ["F8"] = 0x42, ["F9"] = 0x43, ["F10"] = 0x44,
        ["NumLock"] = 0x145, ["ScrollLock"] = 0x46, ["Numpad7"] = 0x47, ["Numpad8"] = 0x48, ["Numpad9"] = 0x49,
        ["NumpadSubtract"] = 0x4A, ["Numpad4"] = 0x4B, ["Numpad5"] = 0x4C, ["Numpad6"] = 0x4D,
        ["NumpadAdd"] = 0x4E, ["Numpad1"] = 0x4F, ["Numpad2"] = 0x50, ["Numpad3"] = 0x51, ["Numpad0"] = 0x52,
        ["NumpadDecimal"] = 0x53, ["IntlBackslash"] = 0x56, ["F11"] = 0x57, ["F12"] = 0x58,
        ["F13"] = 0x64, ["F14"] = 0x65, ["F15"] = 0x66, ["F16"] = 0x67, ["F17"] = 0x68, ["F18"] = 0x69,
        ["F19"] = 0x6A, ["F20"] = 0x6B, ["F21"] = 0x6C, ["F22"] = 0x6D, ["F23"] = 0x6E, ["F24"] = 0x76,
        ["IntlRo"] = 0x73, ["IntlYen"] = 0x7D, ["KanaMode"] = 0x70, ["Convert"] = 0x79, ["NonConvert"] = 0x7B,
        ["NumpadEnter"] = 0x11C, ["ControlRight"] = 0x11D, ["NumpadDivide"] = 0x135, ["PrintScreen"] = 0x137,
        ["AltRight"] = 0x138, ["Home"] = 0x147, ["ArrowUp"] = 0x148, ["PageUp"] = 0x149, ["ArrowLeft"] = 0x14B,
        ["ArrowRight"] = 0x14D, ["End"] = 0x14F, ["ArrowDown"] = 0x150, ["PageDown"] = 0x151,
        ["Insert"] = 0x152, ["Delete"] = 0x153, ["MetaLeft"] = 0x15B, ["MetaRight"] = 0x15C,
        ["OSLeft"] = 0x15B, ["OSRight"] = 0x15C, ["ContextMenu"] = 0x15D, ["Pause"] = 0x45,
        ["AudioVolumeMute"] = 0x120, ["AudioVolumeDown"] = 0x12E, ["AudioVolumeUp"] = 0x130,
        ["MediaTrackNext"] = 0x119, ["MediaTrackPrevious"] = 0x110, ["MediaStop"] = 0x124, ["MediaPlayPause"] = 0x122,
        ["BrowserBack"] = 0x16A, ["BrowserForward"] = 0x169, ["BrowserRefresh"] = 0x167, ["BrowserHome"] = 0x132,
        ["NumpadEqual"] = 0x59,
    };

    public static bool TryGet(string code, out ushort scan, out bool extended)
    {
        scan = 0;
        extended = false;
        if (!Codes.TryGetValue(code, out var v)) return false;
        scan = (ushort)(v & 0xFF);
        extended = (v & 0x100) != 0;
        return true;
    }

    public static int Count => Codes.Count;
}
