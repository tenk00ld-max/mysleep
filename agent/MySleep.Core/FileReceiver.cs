namespace MySleep.Core;

/// <summary>
/// Réception d'un fichier envoyé depuis le navigateur (Premium).
/// Nom nettoyé, taille annoncée respectée, jamais d'écrasement : « photo (2).png ».
/// Le fichier est écrit sous un nom temporaire et n'apparaît qu'une fois complet.
/// </summary>
public sealed class FileReceiver
{
    public const long MaxBytes = 2L * 1024 * 1024 * 1024; // 2 Go

    private readonly string _finalPath;
    private readonly string _tempPath;
    private readonly long _expected;
    private readonly FileStream _stream;
    private long _received;

    public FileReceiver(string folder, string name, long size)
    {
        if (size <= 0 || size > MaxBytes) throw new InvalidOperationException("Taille de fichier refusée (2 Go au maximum).");
        Directory.CreateDirectory(folder);
        var clean = Clean(name);
        _finalPath = Unique(Path.Combine(folder, clean));
        _tempPath = _finalPath + ".mysleep-part";
        _expected = size;
        _stream = new FileStream(_tempPath, FileMode.Create, FileAccess.Write, FileShare.None);
    }

    public static string Clean(string name)
    {
        var baseName = Path.GetFileName(name.Replace('\\', '/'));
        var invalid = Path.GetInvalidFileNameChars().Concat(new[] { ':', '*', '?', '"', '<', '>', '|' }).ToHashSet();
        var cleaned = new string(baseName.Where(c => !invalid.Contains(c) && !char.IsControl(c)).ToArray()).Trim(' ', '.');
        if (cleaned.Length == 0) cleaned = "fichier";
        if (cleaned.Length > 120) cleaned = cleaned[..80] + Path.GetExtension(cleaned);
        // Noms réservés de Windows
        var stem = Path.GetFileNameWithoutExtension(cleaned).ToUpperInvariant();
        if (stem is "CON" or "PRN" or "AUX" or "NUL" || (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) && char.IsDigit(stem[3])))
            cleaned = "_" + cleaned;
        return cleaned;
    }

    private static string Unique(string path)
    {
        if (!File.Exists(path)) return path;
        var dir = Path.GetDirectoryName(path)!;
        var stem = Path.GetFileNameWithoutExtension(path);
        var ext = Path.GetExtension(path);
        for (var i = 2; ; i++)
        {
            var candidate = Path.Combine(dir, $"{stem} ({i}){ext}");
            if (!File.Exists(candidate)) return candidate;
        }
    }

    public void Write(byte[] chunk)
    {
        if (_received + chunk.Length > _expected) throw new InvalidOperationException("Fichier plus gros qu'annoncé.");
        _stream.Write(chunk);
        _received += chunk.Length;
    }

    /// <summary>Renvoie le chemin final, ou null si le fichier est incomplet.</summary>
    public string? Finish()
    {
        _stream.Dispose();
        if (_received != _expected)
        {
            File.Delete(_tempPath);
            return null;
        }
        File.Move(_tempPath, _finalPath);
        CoreLog.Info($"Fichier reçu : {_finalPath} ({_received} octets)");
        return _finalPath;
    }

    public void Abort()
    {
        try { _stream.Dispose(); File.Delete(_tempPath); } catch { /* rien */ }
    }
}
