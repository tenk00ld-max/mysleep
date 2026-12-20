namespace MySleep.Core;

/// <summary>
/// Un encodeur vidéo de session : VP8 sur le processeur (toujours disponible) ou H.264 sur la carte
/// graphique (si le PC en a un, voir ISessionServices.CreateHardwareEncoder).
/// </summary>
public interface IVideoEncoder : IDisposable
{
    /// <summary>« VP8 » ou « H264 » : décide du découpage en paquets RTP et du type annoncé au navigateur.</summary>
    string Codec { get; }
    /// <summary>Description lisible, affichée dans « Mesures » (ex. « H.264 carte graphique (NVIDIA) »).</summary>
    string Description { get; }
    int Width { get; }
    int Height { get; }
    void SetBitrate(int kbps);
    /// <summary>
    /// Encode une image I420 (Y plein, puis U et V au quart). Renvoie l'image compressée ou null
    /// (image sautée, ou pas encore sortie de l'encodeur). Pour H.264 : flux « Annex B » (00 00 00 01).
    /// </summary>
    byte[]? Encode(byte[] i420, long timestampMs, int durationMs, bool keyFrame, out bool isKey);
}
