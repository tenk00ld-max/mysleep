using System.Runtime.InteropServices;
using vpxmd;

namespace MySleep.Core;

/// <summary>
/// Encodeur VP8 réglé pour le bureau à distance (latence avant tout), directement sur libvpx.
/// L'encodeur fourni par SIPSorcery ne convient pas au jeu : son débit cible est écrasé par la
/// configuration par défaut (≈ 256 kb/s quel que soit le profil), il encode au réglage le plus lent
/// (cpu-used 0) et il faut le recréer — donc renvoyer une image complète — à chaque changement de débit.
///
/// Ici : débit constant (CBR) avec une petite réserve (≈ 0,5 s) pour que le réseau ne fasse jamais la queue,
/// aucune image en avance (lag 0), plusieurs cœurs, partitions pour décoder en parallèle,
/// vitesse d'encodage ajustable en direct et débit modifiable sans repartir de zéro.
/// </summary>
public sealed unsafe class Vp8Encoder : IVideoEncoder
{
    private const int AbiVersion = 23;          // VPX_ENCODER_ABI_VERSION de la libvpx livrée
    private const uint RealtimeDeadline = 1;    // VPX_DL_REALTIME
    private const int ForceKeyFrameFlag = 1;    // VPX_EFLAG_FORCE_KF

    // Réglages libvpx (vp8cx.h)
    private const int CpuUsed = 13, NoiseSensitivity = 15, StaticThreshold = 17, TokenPartitions = 18, MaxIntraBitratePct = 26;

    [DllImport("vpxmd", EntryPoint = "vpx_codec_control_", CallingConvention = CallingConvention.Cdecl)]
    private static extern int CodecControl(IntPtr ctx, int id, int value);

    private readonly VpxCodecCtx _ctx = new();
    private readonly VpxCodecEncCfg _cfg = new();
    private readonly VpxImage _img = new();
    private bool _disposed;

    public string Codec => "VP8";
    public string Description => $"VP8 sur le processeur (vitesse {-Speed})";
    public int Width { get; }
    public int Height { get; }
    public int TargetKbps { get; private set; }
    /// <summary>Vitesse libvpx en temps réel : de -4 (plus beau, plus lent) à -16 (plus rapide).</summary>
    public int Speed { get; private set; }

    public Vp8Encoder(int width, int height, int kbps, int fps)
    {
        Width = width;
        Height = height;
        Check(vpx_encoder.VpxCodecEncConfigDefault(vp8cx.VpxCodecVp8Cx(), _cfg, 0), "configuration par défaut");
        // Tout se règle APRÈS les valeurs par défaut (c'est l'erreur de l'encodeur d'origine).
        _cfg.GW = (uint)width;
        _cfg.GH = (uint)height;
        _cfg.GTimebase = new VpxRational { Num = 1, Den = 1000 }; // horodatage en millisecondes
        _cfg.GThreads = (uint)Math.Clamp(Environment.ProcessorCount - 1, 1, 8);
        _cfg.GLagInFrames = 0;                 // jamais d'image retenue « pour mieux compresser »
        _cfg.GErrorResilient = 1;              // une perte ne contamine pas tout jusqu'à la prochaine image complète
        _cfg.GPass = VpxEncPass.VPX_RC_ONE_PASS;
        _cfg.RcEndUsage = VpxRcMode.VPX_CBR;   // débit constant : pas de pics qui remplissent la box
        _cfg.RcTargetBitrate = (uint)kbps;
        _cfg.RcMinQuantizer = 4;
        _cfg.RcMaxQuantizer = 56;
        _cfg.RcUndershootPct = 100;
        _cfg.RcOvershootPct = 15;
        _cfg.RcBufInitialSz = 300;             // réserves en ms (défaut libvpx : 4 à 6 s, beaucoup trop)
        _cfg.RcBufOptimalSz = 400;
        _cfg.RcBufSz = 600;
        _cfg.RcDropframeThresh = 25;           // si le réseau ne suit pas, on saute une image plutôt que d'accumuler du retard
        _cfg.RcResizeAllowed = 0;
        _cfg.KfMode = VpxKfMode.VPX_KF_AUTO;
        _cfg.KfMaxDist = (uint)Math.Max(60, fps * 20); // image complète de sécurité toutes les ~20 s (les pertes en demandent une tout de suite)
        Check(vpx_encoder.VpxCodecEncInitVer(_ctx, vp8cx.VpxCodecVp8Cx(), _cfg, 0, AbiVersion), "démarrage");

        var cores = Environment.ProcessorCount;
        Speed = width * height >= 1920 * 1080 ? (cores >= 8 ? -8 : -10) : -6;
        Control(CpuUsed, Speed);
        Control(NoiseSensitivity, 0);
        Control(StaticThreshold, 100);         // zones immobiles du bureau : presque gratuites
        Control(TokenPartitions, 2);           // 4 partitions : décodage multi-cœurs côté navigateur
        // Une image complète ne doit pas dépasser ~3 images normales : sinon elle bouche la liaison.
        Control(MaxIntraBitratePct, 300);
        TargetKbps = kbps;
    }

    /// <summary>Change le débit à chaud, sans image complète.</summary>
    public void SetBitrate(int kbps)
    {
        if (kbps == TargetKbps) return;
        _cfg.RcTargetBitrate = (uint)kbps;
        Check(vpx_encoder.VpxCodecEncConfigSet(_ctx, _cfg), "changement de débit");
        TargetKbps = kbps;
    }

    /// <summary>Accélère (valeur plus négative) ou affine l'encodage selon le temps mesuré.</summary>
    public void SetSpeed(int speed)
    {
        speed = Math.Clamp(speed, -16, -4);
        if (speed == Speed) return;
        Control(CpuUsed, speed);
        Speed = speed;
    }

    /// <summary>Encode une image I420. Renvoie null si l'encodeur a choisi de la sauter (réseau saturé).</summary>
    public byte[]? Encode(byte[] i420, long timestampMs, int durationMs, bool keyFrame, out bool isKey)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        isKey = false;
        byte[]? result = null;
        fixed (byte* data = i420)
        {
            VpxImage.VpxImgWrap(_img, VpxImgFmt.VPX_IMG_FMT_I420, (uint)Width, (uint)Height, 1, data);
            Check(vpx_encoder.VpxCodecEncode(_ctx, _img, timestampMs, (uint)Math.Max(1, durationMs), keyFrame ? ForceKeyFrameFlag : 0, RealtimeDeadline), "encodage");
            var iter = IntPtr.Zero;
            for (var pkt = vpx_encoder.VpxCodecGetCxData(_ctx, (void**)&iter); pkt != null; pkt = vpx_encoder.VpxCodecGetCxData(_ctx, (void**)&iter))
            {
                if (pkt.Kind != VpxCodecCxPktKind.VPX_CODEC_CX_FRAME_PKT) continue;
                var raw = pkt.data.frame;
                result = new byte[raw.Sz];
                Marshal.Copy(raw.Buf, result, 0, result.Length);
                isKey = (raw.Flags & 1) != 0; // VPX_FRAME_IS_KEY
            }
        }
        return result;
    }

    private void Control(int id, int value)
    {
        var err = CodecControl(_ctx.__Instance, id, value);
        if (err != 0) CoreLog.Warn($"Réglage VP8 {id}={value} refusé (code {err})");
    }

    private static void Check(VpxCodecErrT err, string what)
    {
        if (err != VpxCodecErrT.VPX_CODEC_OK)
            throw new InvalidOperationException($"Encodeur VP8 ({what}) : {vpx_codec.VpxCodecErrToString(err)}");
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        vpx_codec.VpxCodecDestroy(_ctx);
    }
}
