using SIPSorcery.Net;

namespace MySleep.Core;

/// <summary>
/// Découpe les images VP8 en paquets RTP et garde les dernières en mémoire pour pouvoir les renvoyer.
///
/// Pourquoi : SIPSorcery ne répond pas aux demandes de renvoi du navigateur (NACK). Sur un Wi-Fi qui perd
/// quelques paquets, une image incomplète bloque toutes les suivantes jusqu'à la prochaine image complète :
/// l'écran semble figé, puis « saute ». Ici, un paquet perdu est renvoyé tel quel (même numéro), en
/// quelques dizaines de millisecondes, ce que Chrome sait recoller. Si le paquet est trop ancien, on renvoie
/// une image complète (voir RemoteSession).
/// </summary>
public sealed class RtpVideoSender
{
    private const int MaxPayload = 1188;      // reste sous ~1 200 octets avec en-têtes : pas de fragmentation IP
    private const int CacheSize = 2048;        // ≈ 1 à 2 s de vidéo à haut débit
    private const long MaxResendAgeMs = 1000;  // au-delà, mieux vaut une image complète

    private readonly RTCPeerConnection _pc;
    private readonly int _payloadType;
    private readonly (ushort seq, byte[] data, uint ts, int marker, long at, int resent)[] _cache = new (ushort, byte[], uint, int, long, int)[CacheSize];
    private readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();
    private ushort _seq = (ushort)Random.Shared.Next(0, 30000);
    private ushort _pictureId = (ushort)Random.Shared.Next(0, 0x7FFF);

    public int Resent { get; private set; }
    public int TooOld { get; private set; }

    public RtpVideoSender(RTCPeerConnection pc, int payloadType)
    {
        _pc = pc;
        _payloadType = payloadType;
    }

    /// <summary>Envoie une image VP8 (horloge RTP à 90 kHz).</summary>
    public void Send(byte[] frame, uint rtpTimestamp)
    {
        var pid = _pictureId;
        _pictureId = (ushort)((_pictureId + 1) & 0x7FFF);
        var now = _clock.ElapsedMilliseconds;
        for (var off = 0; off < frame.Length; off += MaxPayload)
        {
            var len = Math.Min(MaxPayload, frame.Length - off);
            var first = off == 0;
            var last = off + len >= frame.Length;
            // Descripteur VP8 (RFC 7741) avec numéro d'image sur 15 bits : le navigateur sait ainsi
            // quelle image manque et la redemande au lieu de tout jeter.
            var p = new byte[4 + len];
            p[0] = (byte)(0x80 | (first ? 0x10 : 0)); // X=1, S=début d'image, partition 0
            p[1] = 0x80;                              // I=1 : PictureID présent
            p[2] = (byte)(0x80 | (pid >> 8));         // M=1 : PictureID sur 15 bits
            p[3] = (byte)(pid & 0xFF);
            Buffer.BlockCopy(frame, off, p, 4, len);
            var seq = _seq++;
            var marker = last ? 1 : 0;
            lock (_cache) _cache[seq % CacheSize] = (seq, p, rtpTimestamp, marker, now, 0);
            _pc.SendRtpRaw(SDPMediaTypesEnum.video, p, rtpTimestamp, marker, _payloadType, seq);
        }
    }

    /// <summary>Renvoie les paquets demandés. Renvoie false si l'un d'eux n'est plus disponible.</summary>
    public bool Resend(IEnumerable<ushort> lost)
    {
        var allFound = true;
        var now = _clock.ElapsedMilliseconds;
        foreach (var seq in lost)
        {
            (ushort seq, byte[] data, uint ts, int marker, long at, int resent) e;
            lock (_cache)
            {
                e = _cache[seq % CacheSize];
                if (e.data is null || e.seq != seq || now - e.at > MaxResendAgeMs || e.resent >= 3)
                {
                    allFound = false;
                    TooOld++;
                    continue;
                }
                _cache[seq % CacheSize].resent++;
            }
            _pc.SendRtpRaw(SDPMediaTypesEnum.video, e.data, e.ts, e.marker, _payloadType, seq);
            Resent++;
        }
        return allFound;
    }
}
