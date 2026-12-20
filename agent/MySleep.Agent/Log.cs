using System.Text;

namespace MySleep.Agent;

/// <summary>
/// Journal texte simple : %LOCALAPPDATA%\MySleep\logs\agent-AAAAMMJJ.log (7 jours gardés).
/// En mode service (compte SYSTEM) : %ProgramData%\MySleep\logs (lisible par les administrateurs).
/// </summary>
internal static class Log
{
    private static readonly object Gate = new();

    public static string Folder { get; } = Path.Combine(
        Environment.GetFolderPath(System.Security.Principal.WindowsIdentity.GetCurrent().IsSystem
            ? Environment.SpecialFolder.CommonApplicationData
            : Environment.SpecialFolder.LocalApplicationData), "MySleep", "logs");

    public static string CurrentFile => Path.Combine(Folder, $"agent-{DateTime.Now:yyyyMMdd}.log");

    public static void Info(string message) => Write("INFO", message);
    public static void Warn(string message) => Write("ATTENTION", message);

    public static void Error(string message, Exception? ex = null) =>
        Write("ERREUR", ex is null ? message : $"{message} : {ex.GetType().Name} {ex.Message}");

    private static void Write(string level, string message)
    {
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(Folder);
                File.AppendAllText(CurrentFile, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {message}{Environment.NewLine}", Encoding.UTF8);
            }
        }
        catch
        {
            // Le journal ne doit jamais faire planter l'agent.
        }
    }

    public static void Cleanup()
    {
        try
        {
            foreach (var file in Directory.EnumerateFiles(Folder, "agent-*.log"))
            {
                if (File.GetLastWriteTime(file) < DateTime.Now.AddDays(-7)) File.Delete(file);
            }
        }
        catch
        {
            // sans importance
        }
    }
}
