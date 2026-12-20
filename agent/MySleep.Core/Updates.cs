using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MySleep.Core;

/// <summary>Une version plus récente de l'agent, publiée sur GitHub.</summary>
public sealed record AgentUpdate(Version Version, string SetupUrl, string Sha256, long Size);

/// <summary>
/// Mises à jour de l'agent.
///
/// Sécurité : l'adresse vient d'ici, jamais du site MySleep ni d'un message reçu. On ne lit que la
/// dernière version publiée du dépôt GitHub officiel (en HTTPS), on n'accepte que des fichiers servis
/// depuis ses « releases », et l'installateur téléchargé doit avoir exactement l'empreinte SHA-256 et la
/// taille annoncées par latest.json (fichier produit par la compilation automatique, voir agent.yml).
/// </summary>
public sealed class UpdateChecker(HttpClient http, Version current, string repository = UpdateChecker.OfficialRepository,
    string apiBase = "https://api.github.com")
{
    public const string OfficialRepository = "tenk00ld-max/mysleep";
    public const string SetupName = "MySleepSetup.exe";
    private const long MaxSetupBytes = 200L * 1024 * 1024;

    private string DownloadPrefix => apiBase == "https://api.github.com"
        ? $"https://github.com/{repository}/releases/download/"
        : $"{apiBase}/{repository}/releases/download/"; // serveur de test local uniquement (tests)

    private sealed record Asset([property: JsonPropertyName("name")] string Name,
        [property: JsonPropertyName("browser_download_url")] string Url,
        [property: JsonPropertyName("size")] long Size);

    private sealed record Release([property: JsonPropertyName("assets")] Asset[]? Assets,
        [property: JsonPropertyName("draft")] bool Draft,
        [property: JsonPropertyName("prerelease")] bool Prerelease);

    private sealed record Latest([property: JsonPropertyName("version")] string? Version,
        [property: JsonPropertyName("setup")] string? Setup,
        [property: JsonPropertyName("sha256")] string? Sha256);

    /// <summary>La mise à jour disponible, ou null si l'agent est à jour.</summary>
    public async Task<AgentUpdate?> CheckAsync(CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{apiBase}/repos/{repository}/releases/latest");
        req.Headers.Accept.ParseAdd("application/vnd.github+json");
        using var res = await http.SendAsync(req, ct);
        if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return null; // aucune version publiée
        res.EnsureSuccessStatusCode();
        var release = await res.Content.ReadFromJsonAsync<Release>(ct) ?? throw new InvalidDataException("réponse vide");
        if (release.Draft || release.Prerelease || release.Assets is null) return null;

        var latestAsset = release.Assets.FirstOrDefault(a => a.Name == "latest.json");
        var setupAsset = release.Assets.FirstOrDefault(a => a.Name == SetupName);
        if (latestAsset is null || setupAsset is null) return null; // version publiée avant les mises à jour automatiques
        CheckOrigin(latestAsset.Url);
        CheckOrigin(setupAsset.Url);

        var latestJson = await http.GetStringAsync(latestAsset.Url, ct);
        if (latestJson.Length > 4096) throw new InvalidDataException("latest.json trop long");
        var latest = JsonSerializer.Deserialize<Latest>(latestJson) ?? throw new InvalidDataException("latest.json vide");
        if (!System.Version.TryParse(latest.Version, out var version)) throw new InvalidDataException("version illisible");
        if (latest.Setup != SetupName) throw new InvalidDataException("installateur inattendu");
        if (latest.Sha256 is not { Length: 64 } sha || !sha.All(Uri.IsHexDigit)) throw new InvalidDataException("empreinte illisible");
        if (setupAsset.Size <= 0 || setupAsset.Size > MaxSetupBytes) throw new InvalidDataException("taille inattendue");

        return Normalize(version) > Normalize(current) ? new AgentUpdate(version, setupAsset.Url, sha.ToLowerInvariant(), setupAsset.Size) : null;
    }

    private void CheckOrigin(string url)
    {
        if (!url.StartsWith(DownloadPrefix, StringComparison.Ordinal))
            throw new InvalidDataException($"adresse de téléchargement refusée : {url}");
    }

    private static Version Normalize(Version v) => new(v.Major, v.Minor, Math.Max(0, v.Build));

    /// <summary>
    /// Télécharge l'installateur dans <paramref name="folder"/> et vérifie son empreinte. Le fichier est rendu
    /// OUVERT en lecture seule partagée : tant que ce flux vit, personne ne peut le remplacer avant son lancement.
    /// </summary>
    public async Task<FileStream> DownloadAsync(AgentUpdate update, string folder, IProgress<int>? progress, CancellationToken ct)
    {
        CheckOrigin(update.SetupUrl);
        Directory.CreateDirectory(folder);
        foreach (var old in Directory.EnumerateFiles(folder, "MySleepSetup-*.exe"))
        {
            try { File.Delete(old); } catch { /* encore utilisé : sans importance */ }
        }
        var path = Path.Combine(folder, $"MySleepSetup-{update.Version}.exe");
        using (var res = await http.GetAsync(update.SetupUrl, HttpCompletionOption.ResponseHeadersRead, ct))
        {
            res.EnsureSuccessStatusCode();
            await using var src = await res.Content.ReadAsStreamAsync(ct);
            await using var dst = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None);
            var buffer = new byte[81920];
            long total = 0;
            int read, lastPercent = -1;
            while ((read = await src.ReadAsync(buffer, ct)) > 0)
            {
                total += read;
                if (total > update.Size) throw new InvalidDataException("fichier plus gros qu'annoncé");
                await dst.WriteAsync(buffer.AsMemory(0, read), ct);
                var percent = (int)(total * 100 / update.Size);
                if (percent != lastPercent) progress?.Report(lastPercent = percent);
            }
            if (total != update.Size) throw new InvalidDataException("téléchargement incomplet");
        }

        var locked = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            var hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(locked, ct));
            if (hash != update.Sha256) throw new InvalidDataException("empreinte SHA-256 différente : fichier refusé");
            locked.Position = 0;
            return locked;
        }
        catch
        {
            locked.Dispose();
            try { File.Delete(path); } catch { /* rien */ }
            throw;
        }
    }
}
