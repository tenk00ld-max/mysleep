using System.Runtime.InteropServices;

namespace MySleep.Agent.Remote;

/// <summary>Appels Windows utilisés par le bureau à distance.</summary>
internal static class Native
{
    // ---------- GDI ----------
    public const int SRCCOPY = 0x00CC0020;
    public const int CAPTUREBLT = 0x40000000;

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO
    {
        public int biSize, biWidth, biHeight;
        public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
        public int bmiColors;
    }

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct CURSORINFO { public int cbSize, flags; public nint hCursor; public POINT ptScreenPos; }

    [StructLayout(LayoutKind.Sequential)]
    public struct ICONINFO { public bool fIcon; public int xHotspot, yHotspot; public nint hbmMask, hbmColor; }

    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] public static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32.dll")] public static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] public static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll")] public static extern nint CreateDIBSection(nint dc, ref BITMAPINFO bmi, uint usage, out nint bits, nint section, uint offset);
    [DllImport("gdi32.dll")] public static extern nint SelectObject(nint dc, nint obj);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(nint obj);
    [DllImport("gdi32.dll")] public static extern bool BitBlt(nint dst, int x, int y, int w, int h, nint src, int sx, int sy, int rop);
    [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO info);
    [DllImport("user32.dll")] public static extern bool GetIconInfo(nint icon, out ICONINFO info);
    [DllImport("user32.dll")] public static extern bool DrawIconEx(nint dc, int x, int y, nint icon, int w, int h, int step, nint brush, int flags);

    // ---------- Saisie ----------
    public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004,
        MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_MIDDLEDOWN = 0x0020,
        MOUSEEVENTF_MIDDLEUP = 0x0040, MOUSEEVENTF_XDOWN = 0x0080, MOUSEEVENTF_XUP = 0x0100,
        MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000, MOUSEEVENTF_VIRTUALDESK = 0x4000,
        MOUSEEVENTF_ABSOLUTE = 0x8000;
    public const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_SCANCODE = 0x0008;

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public nint dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public nint dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint count, INPUT[] inputs, int size);

    // ---------- Niveau d'intégrité (fenêtres « administrateur ») ----------
    [DllImport("user32.dll")] public static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern nint OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] public static extern nint GetCurrentProcess();
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(nint handle);
    [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(nint process, uint access, out nint token);
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetTokenInformation(nint token, int infoClass, nint info, int length, out int returned);
    [DllImport("advapi32.dll")] public static extern nint GetSidSubAuthorityCount(nint sid);
    [DllImport("advapi32.dll")] public static extern nint GetSidSubAuthority(nint sid, uint index);
    public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x0008;
    private const int TokenIntegrityLevel = 25;

    /// <summary>
    /// Niveau d'intégrité d'un processus (0x2000 normal, 0x3000 administrateur, 0x4000 système).
    /// null : processus inaccessible ; -1 : jeton illisible faute de droits (processus plus élevé que nous).
    /// </summary>
    public static int? IntegrityOf(nint process)
    {
        if (!OpenProcessToken(process, TOKEN_QUERY, out var token)) return Marshal.GetLastWin32Error() == 5 ? -1 : null;
        try
        {
            GetTokenInformation(token, TokenIntegrityLevel, 0, 0, out var size);
            if (size <= 0) return null;
            var buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, size, out _)) return null;
                var sid = Marshal.ReadIntPtr(buffer); // TOKEN_MANDATORY_LABEL.Label.Sid
                var count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                return count == 0 ? null : Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
        finally { CloseHandle(token); }
    }

    /// <summary>
    /// La fenêtre au premier plan appartient-elle à un programme plus élevé que nous ?
    /// Si oui, Windows (UIPI) jette la souris et le clavier simulés sans le dire.
    /// </summary>
    public static bool ForegroundIsHigher(int ownIntegrity)
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == 0) return false;
        GetWindowThreadProcessId(hwnd, out var pid);
        if (pid == 0) return false;
        var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (process == 0) return Marshal.GetLastWin32Error() == 5; // refus : processus protégé ou plus élevé
        try
        {
            var level = IntegrityOf(process);
            return level == -1 || (level is int l && l > ownIntegrity);
        }
        finally { CloseHandle(process); }
    }

    // ---------- Bureaux (écran de connexion, UAC) ----------
    public const uint DESKTOP_ALL = 0x01FF;
    public const uint GENERIC_ALL = 0x10000000;

    [DllImport("user32.dll", SetLastError = true)]
    public static extern nint OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetThreadDesktop(nint desktop);
    [DllImport("user32.dll")] public static extern nint GetThreadDesktop(uint threadId);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseDesktop(nint desktop);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool GetUserObjectInformation(nint obj, int index, char[] info, int length, out int needed);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

    /// <summary>Nom du bureau qui reçoit le clavier en ce moment (« Default », « Winlogon »…).</summary>
    public static string? InputDesktopName()
    {
        var desk = OpenInputDesktop(0, false, 0x0001);
        if (desk == 0) return null;
        try { return DesktopName(desk); }
        finally { CloseDesktop(desk); }
    }

    public static string? DesktopName(nint desk)
    {
        var buffer = new char[256];
        return GetUserObjectInformation(desk, 2 /* UOI_NAME */, buffer, buffer.Length * 2, out _)
            ? new string(buffer).TrimEnd('\0') : null;
    }

    /// <summary>
    /// Place le fil courant sur le bureau actif. Nécessaire pour voir et piloter l'écran de
    /// connexion ou une fenêtre UAC : possible seulement depuis le service MySleep (compte SYSTEM).
    /// </summary>
    public static bool FollowInputDesktop()
    {
        var input = OpenInputDesktop(0, false, GENERIC_ALL);
        if (input == 0) return false;
        var current = DesktopName(GetThreadDesktop(GetCurrentThreadId()));
        if (current == DesktopName(input)) { CloseDesktop(input); return true; }
        var ok = SetThreadDesktop(input);
        if (!ok) CloseDesktop(input);
        return ok;
    }

    // ---------- Ctrl + Alt + Suppr ----------
    [DllImport("sas.dll")] public static extern void SendSAS(bool asUser);

    // ---------- Fenêtres ----------
    [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(nint hwnd, uint affinity);
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x11;
}
