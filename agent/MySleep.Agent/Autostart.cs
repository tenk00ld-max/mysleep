using Microsoft.Win32;

namespace MySleep.Agent;

/// <summary>Lancement au démarrage de Windows, pour l'utilisateur courant seulement (pas besoin d'être administrateur).</summary>
internal static class Autostart
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "MySleepAgent";

    private static string Command => $"\"{Environment.ProcessPath}\" --startup";

    public static bool IsEnabled
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(ValueName) is string value && value == Command;
        }
    }

    public static void Set(bool enabled)
    {
        using var key = Registry.CurrentUser.CreateSubKey(RunKey);
        if (enabled) key.SetValue(ValueName, Command);
        else key.DeleteValue(ValueName, throwOnMissingValue: false);
        Log.Info(enabled ? "Lancement au démarrage activé" : "Lancement au démarrage désactivé");
    }
}
