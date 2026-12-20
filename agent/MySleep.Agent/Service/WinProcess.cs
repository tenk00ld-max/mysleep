using System.ComponentModel;
using System.Runtime.InteropServices;

namespace MySleep.Agent.Service;

/// <summary>Lancement de l'assistant SYSTEM dans la session de l'utilisateur (depuis le service).</summary>
internal static class WinProcess
{
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)] public static extern bool WTSQueryUserToken(uint sessionId, out nint token);
    [DllImport("kernel32.dll")] private static extern nint GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(nint h);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(nint process, uint access, out nint token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool DuplicateTokenEx(nint token, uint access, nint attributes, int impersonation, int type, out nint newToken);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(nint token, int infoClass, ref uint info, int length);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string? lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public nint lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION { public nint hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(nint token, string? app, string cmd, nint pa, nint ta, bool inherit,
        uint flags, nint env, string? dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

    [DllImport("userenv.dll", SetLastError = true)] private static extern bool CreateEnvironmentBlock(out nint env, nint token, bool inherit);
    [DllImport("userenv.dll", SetLastError = true)] private static extern bool DestroyEnvironmentBlock(nint env);

    private const uint TOKEN_ALL_ACCESS = 0xF01FF;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint MAXIMUM_ALLOWED = 0x02000000;
    private const int TokenSessionId = 12;
    private const uint CREATE_NO_WINDOW = 0x08000000;

    /// <summary>
    /// Démarre ce même programme, sous le compte SYSTEM, dans la session affichée à l'écran
    /// (bureau « winsta0\default »). Renvoie l'identifiant du processus.
    /// </summary>
    public static int StartSystemProcessInSession(uint sessionId, string arguments)
    {
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, out var own)) throw new Win32Exception();
        nint dup = 0;
        try
        {
            if (!DuplicateTokenEx(own, MAXIMUM_ALLOWED, 0, 2 /* Impersonation */, 1 /* Primary */, out dup)) throw new Win32Exception();
            if (!SetTokenInformation(dup, TokenSessionId, ref sessionId, sizeof(uint))) throw new Win32Exception();
            var exe = Environment.ProcessPath ?? throw new InvalidOperationException("Chemin du programme inconnu.");
            var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default" };
            if (!CreateProcessAsUser(dup, exe, $"\"{exe}\" {arguments}", 0, 0, false, CREATE_NO_WINDOW, 0,
                    Path.GetDirectoryName(exe), ref si, out var pi))
                throw new Win32Exception();
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return pi.dwProcessId;
        }
        finally
        {
            if (dup != 0) CloseHandle(dup);
            CloseHandle(own);
        }
    }

    /// <summary>
    /// Démarre ce programme sous le compte de l'utilisateur connecté à l'écran (après une mise à jour lancée
    /// par le service, pour remettre l'agent près de l'horloge). Ne fait rien si personne n'est connecté.
    /// </summary>
    public static bool StartUserProcessInActiveSession(string arguments)
    {
        var session = WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF || !WTSQueryUserToken(session, out var token)) return false;
        nint env = 0;
        try
        {
            CreateEnvironmentBlock(out env, token, false); // %LOCALAPPDATA% de l'utilisateur, pas celui de SYSTEM
            var exe = Environment.ProcessPath ?? throw new InvalidOperationException("Chemin du programme inconnu.");
            var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default" };
            if (!CreateProcessAsUser(token, exe, $"\"{exe}\" {arguments}", 0, 0, false, env != 0 ? CREATE_UNICODE_ENVIRONMENT : 0, env,
                    Path.GetDirectoryName(exe), ref si, out var pi))
                throw new Win32Exception();
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return true;
        }
        finally
        {
            if (env != 0) DestroyEnvironmentBlock(env);
            CloseHandle(token);
        }
    }
}
