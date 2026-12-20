namespace MySleep.Core;

/// <summary>Plafonds fixés par le serveur selon l'offre (Gratuit ou Premium).</summary>
public sealed record SessionLimits(int MaxHeight, int MaxFps, bool FileTransfer);

/// <summary>Profils proposés dans la page de bureau à distance.</summary>
public sealed record QualityProfile(string Id, string Label, int Height, int Fps, int Kbps)
{
    public static readonly QualityProfile[] All =
    [
        new("eco", "Économie", 720, 30, 2500),
        new("equilibre", "Équilibré", 1080, 30, 6000),
        new("fluide", "Fluide", 1080, 60, 10000),
        new("max", "Maximum", 2160, 120, 25000),
    ];

    public static QualityProfile Find(string? id) => All.FirstOrDefault(p => p.Id == id) ?? All[1];
}

/// <summary>Réglages réellement appliqués : profil, plafonds de l'offre et limites de l'écran.</summary>
public sealed record EffectiveQuality(string ProfileId, int Width, int Height, int Fps, int Kbps)
{
    public static EffectiveQuality Resolve(QualityProfile p, SessionLimits limits, int screenW, int screenH, int screenHz)
    {
        var height = Math.Min(Math.Min(p.Height, limits.MaxHeight), screenH);
        // Même rapport largeur/hauteur que l'écran, dimensions paires (exigé par l'encodeur).
        var width = (int)Math.Round(screenW * (height / (double)screenH));
        width -= width % 2;
        height -= height % 2;
        var fps = Math.Min(p.Fps, limits.MaxFps);
        if (screenHz > 0) fps = Math.Min(fps, screenHz);
        fps = Math.Max(fps, 5);
        // Débit proportionnel au nombre de pixels par seconde, plafonné par le profil.
        var reference = 1920.0 * 1080 * 30;
        var kbps = (int)Math.Min(p.Kbps, Math.Max(1500, p.Kbps * (width * height * (double)fps) / reference));
        return new EffectiveQuality(p.Id, width, height, fps, kbps);
    }
}
