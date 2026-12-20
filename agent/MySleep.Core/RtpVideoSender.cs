using SIPSorcery.Net;

namespace MySleep.Core;

/// <summary>
/// Découpe les images VP8 ou H.264 en paquets RTP et garde les dernières en mémoire pour pouvoir les renvoyer.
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
    private readonly (ushort seq, byte[] data, uint ts, int marker, long at, int resent, int pt)[] _cache = new (ushort, byte[], uint, int, long, int, int)[CacheSize];
    private byte[]? _sps, _pps;
    private readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();
    private ushort _seq = (ushort)Random.Shared.Next(0, 30000);
    private ushort _pictureId = (ushort)Random.Shared.Next(0, 0x7FFF);

    public int Resent { get; private set; }
    public int TooOld { get; private set; }

    public RtpVideoSender(RTCPeerConnection pc)
    {
        _pc = pc;
    }

    private void Emit(byte[] payload, uint ts, int marker, int pt, long now)
    {
        var seq = _seq++;
        lock (_cache) _cache[seq % CacheSize] = (seq, payload, ts, marker, now, 0, pt);
        _pc.SendRtpRaw(SDPMediaTypesEnum.video, payload, ts, marker, pt, seq);
    }

    /// <summary>Envoie une image VP8 (horloge RTP à 90 kHz).</summary>
    public void SendVp8(byte[] frame, uint rtpTimestamp, int payloadType)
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
            Emit(p, rtpTimestamp, last ? 1 : 0, payloadType, now);
        }
    }

    /// <summary>
    /// Envoie une image H.264 au format « Annex B » (RFC 6184, mode de paquetage 1) :
    /// une unité NAL par paquet si elle tient, sinon découpée en fragments FU-A.
    /// Avant chaque image complète (IDR), les paramètres SPS/PPS sont renvoyés s'ils manquent.
    /// </summary>
    public void SendH264(byte[] annexB, uint rtpTimestamp, int payloadType)
    {
        var nals = H264.SplitAnnexB(annexB);
        if (nals.Count == 0) return;
        var hasIdr = nals.Exists(n => (n.Span[0] & 0x1F) == 5);
        var hasSps = nals.Exists(n => (n.Span[0] & 0x1F) == 7);
        var hasPps = nals.Exists(n => (n.Span[0] & 0x1F) == 8);
        foreach (var n in nals)
        {
            var type = n.Span[0] & 0x1F;
            if (type == 7) _sps = n.ToArray();
            if (type == 8) _pps = n.ToArray();
        }
        if (hasIdr && !hasSps && _sps != null) nals.Insert(0, _sps);
        if (hasIdr && !hasPps && _pps != null) nals.Insert(nals.FindIndex(n => (n.Span[0] & 0x1F) == 7) + 1, _pps); // juste après le SPS
        // Les délimiteurs d'image (type 9) et les messages SEI ne servent à rien au navigateur.
        nals.RemoveAll(n => (n.Span[0] & 0x1F) is 9 or 6);
        if (nals.Count == 0) return;

        var now = _clock.ElapsedMilliseconds;
        for (var i = 0; i < nals.Count; i++)
        {
            var nal = nals[i].Span;
            var lastNal = i == nals.Count - 1;
            if (nal.Length <= MaxPayload)
            {
                Emit(nal.ToArray(), rtpTimestamp, lastNal ? 1 : 0, payloadType, now);
                continue;
            }
            // FU-A : en-tête = NRI d'origine + type 28, puis S/E + type d'origine.
            var indicator = (byte)((nal[0] & 0xE0) | 28);
            var type = (byte)(nal[0] & 0x1F);
            for (var off = 1; off < nal.Length; off += MaxPayload - 2)
            {
                var len = Math.Min(MaxPayload - 2, nal.Length - off);
                var start = off == 1;
                var end = off + len >= nal.Length;
                var p = new byte[2 + len];
                p[0] = indicator;
                p[1] = (byte)((start ? 0x80 : 0) | (end ? 0x40 : 0) | type);
                nal.Slice(off, len).CopyTo(p.AsSpan(2));
                Emit(p, rtpTimestamp, lastNal && end ? 1 : 0, payloadType, now);
            }
        }
    }

    /// <summary>Renvoie les paquets demandés. Renvoie false si l'un d'eux n'est plus disponible.</summary>
    public bool Resend(IEnumerable<ushort> lost)
    {
        var allFound = true;
        var now = _clock.ElapsedMilliseconds;
        foreach (var seq in lost)
        {
            (ushort seq, byte[] data, uint ts, int marker, long at, int resent, int pt) e;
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
            _pc.SendRtpRaw(SDPMediaTypesEnum.video, e.data, e.ts, e.marker, e.pt, seq);
            Resent++;
        }
        return allFound;
    }
}

/// <summary>Outils H.264 (flux « Annex B »).</summary>
public static class H264
{
    /// <summary>Découpe un flux Annex B en unités NAL (sans les codes de début 00 00 01 / 00 00 00 01).</summary>
    public static List<ReadOnlyMemory<byte>> SplitAnnexB(byte[] data)
    {
        var result = new List<ReadOnlyMemory<byte>>();
        var i = 0;
        var start = -1;
        while (i + 2 < data.Length)
        {
            if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1)
            {
                if (start >= 0) result.Add(Trim(data, start, i));
                i += 3;
                start = i;
                continue;
            }
            i++;
        }
        if (start >= 0 && start < data.Length) result.Add(Trim(data, start, data.Length));
        return result;
    }

    // Retire les zéros de fin (le « 00 » d'un code de début sur 4 octets appartient au suivant).
    private static ReadOnlyMemory<byte> Trim(byte[] data, int start, int end)
    {
        while (end > start && data[end - 1] == 0) end--;
        return new ReadOnlyMemory<byte>(data, start, end - start);
    }

    public static bool IsKeyFrame(byte[] annexB) => SplitAnnexB(annexB).Exists(n => n.Length > 0 && (n.Span[0] & 0x1F) == 5);
}
