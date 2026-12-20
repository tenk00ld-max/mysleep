using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace MySleep.Agent.Service;

/// <summary>
/// Réglages du mode service : %ProgramData%\MySleep\machine.json.
/// Le dossier n'est lisible que par SYSTEM et les administrateurs, et le jeton est en plus
/// chiffré avec DPAPI « machine » : un autre compte standard du PC ne peut pas le lire.
/// </summary>
internal sealed class MachineConfig
{
    public string ServerUrl { get; set; } = "";
    public string? AgentId { get; set; }
    public string? ProtectedToken { get; set; }
    public string? Account { get; set; }
    public string MachineName { get; set; } = Environment.MachineName;

    public static readonly string Folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MySleep");

    private static readonly string FilePath = Path.Combine(Folder, "machine.json");
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MySleep.Service.v1");

    public bool IsPaired => !string.IsNullOrEmpty(AgentId) && !string.IsNullOrEmpty(ProtectedToken);

    /// <summary>Le fichier existe-t-il ? (lisible même sans droits : on ne lit pas son contenu)</summary>
    public static bool Exists => File.Exists(FilePath);

    public static MachineConfig? Load()
    {
        try
        {
            return File.Exists(FilePath) ? JsonSerializer.Deserialize<MachineConfig>(File.ReadAllText(FilePath)) : null;
        }
        catch (Exception ex)
        {
            Log.Error("Réglages du service illisibles", ex);
            return null;
        }
    }

    public void Save()
    {
        var dir = Directory.CreateDirectory(Folder);
        // Seuls SYSTEM et les administrateurs ont accès au dossier.
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
        {
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        }
        dir.SetAccessControl(security);
        var tmp = FilePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
        File.Move(tmp, FilePath, overwrite: true);
    }

    public string? GetToken()
    {
        if (string.IsNullOrEmpty(ProtectedToken)) return null;
        try
        {
            return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(ProtectedToken), Entropy, DataProtectionScope.LocalMachine));
        }
        catch (Exception ex)
        {
            Log.Error("Jeton du service illisible", ex);
            return null;
        }
    }

    public void SetToken(string token) =>
        ProtectedToken = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(token), Entropy, DataProtectionScope.LocalMachine));

    public static void Delete()
    {
        try { File.Delete(FilePath); } catch (Exception ex) { Log.Warn($"Suppression des réglages du service : {ex.Message}"); }
    }
}
