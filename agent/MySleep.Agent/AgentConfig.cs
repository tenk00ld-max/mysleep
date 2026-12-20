using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MySleep.Agent;

/// <summary>
/// Réglages de l'agent : %APPDATA%\MySleep\agent.json.
/// Le jeton secret du PC est chiffré avec DPAPI : seul ce compte Windows, sur ce PC, peut le relire.
/// </summary>
internal sealed class AgentConfig
{
    public string ServerUrl { get; set; } = "";

    /// <summary>Site proposé par défaut dans la fenêtre de liaison (modifiable).</summary>
    public const string DefaultServer = "https://mysleep.onrender.com";
    public string? AgentId { get; set; }
    public string? ProtectedToken { get; set; }
    public string? Account { get; set; }
    public string MachineName { get; set; } = Environment.MachineName;

    private static readonly string Folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MySleep");

    private static readonly string FilePath = Path.Combine(Folder, "agent.json");

    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("MySleep.Agent.v1");

    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true };

    public bool IsPaired => !string.IsNullOrEmpty(AgentId) && !string.IsNullOrEmpty(ProtectedToken);

    public static AgentConfig Load()
    {
        try
        {
            if (File.Exists(FilePath))
            {
                return JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(FilePath)) ?? new AgentConfig();
            }
        }
        catch (Exception ex)
        {
            Log.Error("Réglages illisibles, on repart de zéro", ex);
        }
        return new AgentConfig();
    }

    public void Save()
    {
        Directory.CreateDirectory(Folder);
        var tmp = FilePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, Json));
        File.Move(tmp, FilePath, overwrite: true);
    }

    public string? GetToken()
    {
        if (string.IsNullOrEmpty(ProtectedToken)) return null;
        try
        {
            var bytes = ProtectedData.Unprotect(Convert.FromBase64String(ProtectedToken), Entropy, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(bytes);
        }
        catch (Exception ex)
        {
            Log.Error("Jeton illisible (compte Windows différent ?)", ex);
            return null;
        }
    }

    public void SetToken(string token)
    {
        var bytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(token), Entropy, DataProtectionScope.CurrentUser);
        ProtectedToken = Convert.ToBase64String(bytes);
    }

    public void Forget()
    {
        AgentId = null;
        ProtectedToken = null;
        Account = null;
        Save();
    }

    /// <summary>HTTPS obligatoire, sauf http://localhost pour les essais sur le PC lui-même.</summary>
    public static bool TryNormalizeServer(string input, out string url, out string error)
    {
        url = "";
        error = "";
        var text = input.Trim().TrimEnd('/');
        if (!text.Contains("://")) text = "https://" + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || string.IsNullOrEmpty(uri.Host))
        {
            error = "Adresse du site invalide. Exemple : https://mysleep.onrender.com";
            return false;
        }
        var local = uri.IsLoopback;
        if (uri.Scheme != Uri.UriSchemeHttps && !(local && uri.Scheme == Uri.UriSchemeHttp))
        {
            error = "L'adresse doit commencer par https:// (connexion chiffrée).";
            return false;
        }
        url = uri.GetLeftPart(UriPartial.Authority);
        return true;
    }
}
