using System.Runtime.InteropServices;
using MySleep.Core;
using SharpGen.Runtime;
using Vortice.MediaFoundation;

namespace MySleep.Agent.Remote;

/// <summary>
/// Encodeur H.264 de la carte graphique (NVIDIA NVENC, AMD AMF, Intel Quick Sync), via Media Foundation,
/// la brique vidéo intégrée à Windows. C'est ce que font Parsec et Moonlight : l'encodage ne coûte
/// presque rien au processeur et prend quelques millisecondes, même en 1080p 60.
///
/// Fonctionnement (« MFT asynchrone » matériel) : l'encodeur signale quand il veut une image
/// (NeedInput) et quand une image compressée est prête (HaveOutput). Un fil dédié écoute ces signaux ;
/// Encode() donne l'image puis attend la sortie au plus une durée d'image.
///
/// Réglages : débit constant (CBR), mode faible latence, aucune image B, image complète à la demande.
/// Si quoi que ce soit échoue, RemoteSession repasse en VP8 sur le processeur (jamais d'écran noir).
/// </summary>
internal sealed unsafe class MfH264Encoder : IVideoEncoder
{
    // ---------- Constantes Windows (codecapi.h, mfapi.h, mferror.h ; vérifiées dans les en-têtes) ----------
    private static readonly Guid IID_ICodecAPI = new("901db4c7-31ce-41a2-85dc-8fa0bf41b8da");
    private static readonly Guid AVEncCommonRateControlMode = new("1c0608e9-370c-4710-8a58-cb6181c42423");
    private static readonly Guid AVEncCommonMeanBitRate = new("f7222374-2144-4815-b550-a37f8e12ee52");
    private static readonly Guid AVLowLatencyMode = new("9c27891a-ed7a-40e1-88e8-b22727a024ee"); // = MF_LOW_LATENCY
    private static readonly Guid AVEncMPVGOPSize = new("95f31b26-95a4-41aa-9303-246a7fc6eef1");
    private static readonly Guid AVEncMPVDefaultBPictureCount = new("8d390aac-dc5c-4200-b57f-814d04babab2");
    private static readonly Guid AVEncVideoForceKeyFrame = new("398c1b98-8353-475a-9ef2-8f265d260345");
    private static readonly Guid AVEncCommonQualityVsSpeed = new("98332df8-03cd-476b-89fa-3f9e442dec9f");
    private static readonly Guid MpegSequenceHeader = new("3c036de7-3ad0-4c9e-9216-ee6d6ac21cb3"); // MF_MT_MPEG_SEQUENCE_HEADER
    private const uint RateControlCbr = 0;
    private const uint ProfileBaseline = 66;            // eAVEncH264VProfile_Base
    private const uint EnumHardware = 0x4, EnumSortAndFilter = 0x40;
    private const int OutputProvidesSamples = 0x100;     // MFT_OUTPUT_STREAM_PROVIDES_SAMPLES
    private const int StreamChange = unchecked((int)0xC00D6D61);  // MF_E_TRANSFORM_STREAM_CHANGE
    private const int NeedMoreInput = unchecked((int)0xC00D6D72); // MF_E_TRANSFORM_NEED_MORE_INPUT
    private const ushort VT_UI4 = 19, VT_BOOL = 11;

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Variant
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public uint ui4;
        [FieldOffset(8)] public short boolVal;
    }

    // ---------- Détection (une fois par lancement) ----------

    private static readonly object StartLock = new();
    private static bool _started;
    private static readonly Lazy<string?> Probed = new(Probe);

    /// <summary>Nom de l'encodeur H.264 matériel du PC, ou null (pas de carte compatible, Windows « N », etc.).</summary>
    public static string? HardwareName => Probed.Value;

    private static void EnsureStarted()
    {
        lock (StartLock)
        {
            if (_started) return;
            MediaFactory.MFStartup(true).CheckError();
            _started = true;
        }
    }

    private static IEnumerable<IMFActivate> Enumerate()
    {
        EnsureStarted();
        var input = new RegisterTypeInfo { GuidMajorType = MediaTypeGuids.Video, GuidSubtype = VideoFormatGuids.NV12 };
        var output = new RegisterTypeInfo { GuidMajorType = MediaTypeGuids.Video, GuidSubtype = VideoFormatGuids.H264 };
        // Pas de « using » sur la collection : la libérer libérerait aussi chaque encodeur qu'elle contient.
        // On prend chaque IMFActivate à notre charge (libéré un par un par l'appelant).
        var found = MediaFactory.MFTEnumEx(TransformCategoryGuids.VideoEncoder, EnumHardware | EnumSortAndFilter, input, output);
        return found.ToList();
    }

    private static string NameOf(IMFActivate a)
    {
        try { return a.GetAllocatedString(TransformAttributeKeys.MftFriendlyNameAttribute) ?? "encodeur matériel"; }
        catch { return "encodeur matériel"; }
    }

    // ---------- Garde-fou : un pilote qui fait planter l'agent n'a droit qu'à un essai ----------
    // Un plantage dans le pilote de la carte graphique tue le processus sans passer par nos « catch ».
    // On pose un témoin pendant qu'un encodeur matériel tourne, retiré à l'arrêt normal. S'il est encore
    // là au lancement suivant, l'agent s'est arrêté net en plein H.264 : on reste en VP8 pour cette version.
    private static readonly string Folder = Path.GetDirectoryName(Log.Folder)!;
    private static readonly string RunningMark = Path.Combine(Folder, "h264-en-cours.txt");
    private static readonly string BlockedMark = Path.Combine(Folder, "h264-bloque.txt");
    private static int _liveEncoders;

    private static bool BlockedAfterCrash()
    {
        try
        {
            if (File.Exists(RunningMark))
            {
                File.WriteAllText(BlockedMark, AgentInfo.Version);
                File.Delete(RunningMark);
            }
            if (!File.Exists(BlockedMark)) return false;
            if (File.ReadAllText(BlockedMark).Trim() == AgentInfo.Version) return true;
            File.Delete(BlockedMark); // nouvelle version de l'agent : on retente
            return false;
        }
        catch { return false; }
    }

    private static void MarkRunning(bool running)
    {
        try
        {
            if (running) { Directory.CreateDirectory(Folder); File.WriteAllText(RunningMark, AgentInfo.Version); }
            else if (File.Exists(RunningMark)) File.Delete(RunningMark);
        }
        catch { /* sans importance */ }
    }

    private static string? Probe()
    {
        if (BlockedAfterCrash())
        {
            CoreLog.Warn("Encodeur de la carte graphique désactivé : l'agent s'est arrêté brutalement pendant une session en H.264. VP8 sur le processeur (on retentera à la prochaine version).");
            return null;
        }
        // Arrêt normal du programme (fermeture, arrêt du service) : ce n'est pas un plantage.
        AppDomain.CurrentDomain.ProcessExit += (_, _) => MarkRunning(false);
        try
        {
            var all = Enumerate().ToList();
            var name = all.Count > 0 ? NameOf(all[0]) : null;
            foreach (var a in all) a.Dispose();
            CoreLog.Info(name != null ? $"Encodeur H.264 de la carte graphique trouvé : {name}" : "Pas d'encodeur H.264 sur la carte graphique : VP8 sur le processeur");
            return name;
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Media Foundation indisponible ({ex.Message}) : VP8 sur le processeur");
            return null;
        }
    }

    // ---------- Instance ----------

    private readonly IMFActivate _activate;
    private readonly IMFTransform _mft;
    private readonly IMFMediaEventGenerator _events;
    private readonly nint _codecApi;
    private readonly bool _providesSamples;
    private readonly int _outputSize;
    private readonly SemaphoreSlim _needInput = new(0, int.MaxValue);
    private readonly AutoResetEvent _haveOutput = new(false);
    private readonly Queue<byte[]> _outputs = new();
    private readonly Thread _pump;
    private readonly byte[] _nv12;
    private volatile bool _running = true;
    private volatile Exception? _failure;
    private bool _disposed;

    public string Codec => "H264";
    public string Description { get; }
    public int Width { get; }
    public int Height { get; }

    public MfH264Encoder(int width, int height, int kbps, int fps)
    {
        Width = width;
        Height = height;
        _nv12 = new byte[width * height * 3 / 2];
        var candidates = Enumerate().ToList();
        if (candidates.Count == 0) throw new InvalidOperationException("aucun encodeur H.264 matériel");
        Exception? last = null;
        foreach (var a in candidates)
        {
            if (_mft != null) { a.Dispose(); continue; }
            try
            {
                var mft = a.ActivateObject<IMFTransform>();
                try
                {
                    Configure(mft, width, height, kbps, fps);
                    _activate = a;
                    _mft = mft;
                    Description = $"H.264 sur la carte graphique ({NameOf(a)})";
                }
                catch
                {
                    mft.Dispose();
                    a.ShutdownObject();
                    throw;
                }
            }
            catch (Exception ex)
            {
                last = ex;
                CoreLog.Warn($"Encodeur {NameOf(a)} refusé : {ex.Message}");
                a.Dispose();
            }
        }
        if (_mft == null || _activate == null) throw new InvalidOperationException($"aucun encodeur matériel n'accepte {width}×{height} ({last?.Message})");
        Description ??= "H.264 sur la carte graphique";

        _codecApi = QueryCodecApi(_mft);
        SetCodec(AVEncCommonRateControlMode, RateControlCbr);
        SetCodec(AVEncCommonMeanBitRate, (uint)kbps * 1000);
        SetCodecBool(AVLowLatencyMode, true);
        SetCodec(AVEncMPVDefaultBPictureCount, 0);
        SetCodec(AVEncMPVGOPSize, (uint)Math.Max(fps * 20, 60)); // images complètes surtout à la demande
        SetCodec(AVEncCommonQualityVsSpeed, 30);                 // plutôt vite que beau : la latence d'abord

        var info = _mft.GetOutputStreamInfo(0);
        _providesSamples = (info.Flags & OutputProvidesSamples) != 0;
        _outputSize = Math.Max(info.Size, width * height);

        _events = _mft.QueryInterface<IMFMediaEventGenerator>();
        _mft.ProcessMessage(TMessageType.MessageCommandFlush, 0);
        _mft.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, 0);
        _mft.ProcessMessage(TMessageType.MessageNotifyStartOfStream, 0);

        _pump = new Thread(Pump) { IsBackground = true, Name = "MySleep H.264", Priority = ThreadPriority.AboveNormal };
        _pump.Start();
        if (Interlocked.Increment(ref _liveEncoders) == 1) MarkRunning(true);
    }

    private static void Configure(IMFTransform mft, int width, int height, int kbps, int fps)
    {
        // Encodeur asynchrone : il faut le « déverrouiller » explicitement avant usage.
        using (var attrs = mft.Attributes)
        {
            if (attrs.GetUInt32(TransformAttributeKeys.TransformAsync) != 1)
                throw new InvalidOperationException("encodeur synchrone inattendu");
            attrs.Set(TransformAttributeKeys.TransformAsyncUnlock, 1u);
            attrs.Set(AVLowLatencyMode, 1u); // MF_LOW_LATENCY
        }
        var size = ((ulong)(uint)width << 32) | (uint)height;
        var rate = ((ulong)(uint)fps << 32) | 1u;
        var aspect = (1UL << 32) | 1u;

        // Sortie d'abord (règle des encodeurs Media Foundation), puis entrée.
        using (var outType = MediaFactory.MFCreateMediaType())
        {
            outType.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video);
            outType.Set(MediaTypeAttributeKeys.Subtype, VideoFormatGuids.H264);
            outType.Set(MediaTypeAttributeKeys.AvgBitrate, (uint)kbps * 1000);
            outType.Set(MediaTypeAttributeKeys.FrameSize, size);
            outType.Set(MediaTypeAttributeKeys.FrameRate, rate);
            outType.Set(MediaTypeAttributeKeys.PixelAspectRatio, aspect);
            outType.Set(MediaTypeAttributeKeys.InterlaceMode, (uint)VideoInterlaceMode.Progressive);
            outType.Set(MediaTypeAttributeKeys.Mpeg2Profile, ProfileBaseline);
            mft.SetOutputType(0, outType, 0);
        }
        using (var inType = MediaFactory.MFCreateMediaType())
        {
            inType.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video);
            inType.Set(MediaTypeAttributeKeys.Subtype, VideoFormatGuids.NV12);
            inType.Set(MediaTypeAttributeKeys.FrameSize, size);
            inType.Set(MediaTypeAttributeKeys.FrameRate, rate);
            inType.Set(MediaTypeAttributeKeys.PixelAspectRatio, aspect);
            inType.Set(MediaTypeAttributeKeys.InterlaceMode, (uint)VideoInterlaceMode.Progressive);
            inType.Set(MediaTypeAttributeKeys.DefaultStride, (uint)width);
            mft.SetInputType(0, inType, 0);
        }
    }

    private static nint QueryCodecApi(IMFTransform mft)
    {
        var iid = IID_ICodecAPI;
        return Marshal.QueryInterface(mft.NativePointer, in iid, out var ptr) == 0 ? ptr : 0;
    }

    private void SetCodec(Guid api, uint value) => SetVariant(api, new Variant { vt = VT_UI4, ui4 = value });
    private void SetCodecBool(Guid api, bool value) => SetVariant(api, new Variant { vt = VT_BOOL, boolVal = (short)(value ? -1 : 0) });

    private void SetVariant(Guid api, Variant v)
    {
        if (_codecApi == 0) return;
        // ICodecAPI::SetValue : 10e entrée de la table (3 d'IUnknown + IsSupported … GetValue).
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, Variant*, int>)(*(nint**)_codecApi)[9];
        var hr = fn(_codecApi, &api, &v);
        if (hr < 0) CoreLog.Warn($"Réglage H.264 {api} refusé par l'encodeur (0x{hr:X8})");
    }

    // ---------- Boucle d'événements de l'encodeur ----------

    private void Pump()
    {
        try
        {
            while (_running)
            {
                using var ev = _events.GetEvent(0); // bloquant
                if (!_running) break;
                switch (ev.EventType)
                {
                    case MediaEventTypes.TransformNeedInput:
                        _needInput.Release();
                        break;
                    case MediaEventTypes.TransformHaveOutput:
                        var data = PullOutput();
                        if (data != null)
                        {
                            lock (_outputs) _outputs.Enqueue(data);
                            _haveOutput.Set();
                        }
                        break;
                }
            }
        }
        catch (Exception ex)
        {
            if (_running) { _failure = ex; _haveOutput.Set(); _needInput.Release(); }
        }
    }

    private byte[]? PullOutput()
    {
        IMFSample? own = null;
        if (!_providesSamples)
        {
            own = MediaFactory.MFCreateSample();
            using var b = MediaFactory.MFCreateMemoryBuffer(_outputSize);
            own.AddBuffer(b);
        }
        var db = new OutputDataBuffer { StreamID = 0, Sample = own! };
        var hr = _mft.ProcessOutput(ProcessOutputFlags.None, 1, ref db, out _);
        try
        {
            if (hr.Code == StreamChange)
            {
                // Le pilote précise son format de sortie : on reprend le premier proposé, puis on continue.
                using var t = _mft.GetOutputAvailableType(0, 0);
                _mft.SetOutputType(0, t, 0);
                return null;
            }
            if (hr.Code == NeedMoreInput) return null;
            hr.CheckError();
            if (db.Sample is null) return null;
            using var buffer = db.Sample.ConvertToContiguousBuffer();
            buffer.Lock(out var ptr, out _, out var length);
            try
            {
                var bytes = new byte[length];
                Marshal.Copy(ptr, bytes, 0, length);
                return bytes;
            }
            finally { buffer.Unlock(); }
        }
        finally
        {
            db.Events?.Dispose();
            // Vortice enveloppe le pointeur rendu dans un NOUVEL objet sans prendre de référence :
            // si l'image est la nôtre, on ne libère que la nôtre (sinon double libération).
            if (own != null) own.Dispose();
            else db.Sample?.Dispose();
        }
    }

    // ---------- API de session ----------

    public void SetBitrate(int kbps) => SetCodec(AVEncCommonMeanBitRate, (uint)kbps * 1000);

    public byte[]? Encode(byte[] i420, long timestampMs, int durationMs, bool keyFrame, out bool isKey)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        isKey = false;
        if (_failure is { } f) throw new InvalidOperationException(f.Message, f);

        // L'encodeur n'a pas encore demandé d'image : on attend un peu, sinon on saute celle-ci.
        if (!_needInput.Wait(Math.Max(20, durationMs * 2))) return TakeOutput(out isKey);
        if (keyFrame) SetCodec(AVEncVideoForceKeyFrame, 1);

        ToNv12(i420, _nv12, Width, Height);
        using (var sample = MediaFactory.MFCreateSample())
        using (var buffer = MediaFactory.MFCreateMemoryBuffer(_nv12.Length))
        {
            buffer.Lock(out var ptr, out _, out _);
            try { Marshal.Copy(_nv12, 0, ptr, _nv12.Length); }
            finally { buffer.Unlock(); }
            buffer.CurrentLength = _nv12.Length;
            sample.AddBuffer(buffer);
            sample.SampleTime = timestampMs * 10_000;          // unités de 100 ns
            sample.SampleDuration = Math.Max(1, durationMs) * 10_000L;
            _mft.ProcessInput(0, sample, 0);
        }

        // Sortie attendue au plus une durée d'image (souvent 2 à 6 ms sur une carte récente).
        _haveOutput.WaitOne(Math.Max(4, durationMs));
        if (_failure is { } f2) throw new InvalidOperationException(f2.Message, f2);
        return TakeOutput(out isKey);
    }

    private byte[]? TakeOutput(out bool isKey)
    {
        byte[]? data = null;
        lock (_outputs)
        {
            if (_outputs.Count == 0) { isKey = false; return null; }
            if (_outputs.Count == 1) data = _outputs.Dequeue();
            else
            {
                // Plusieurs images en retard : on les colle (même horodatage) plutôt que d'en perdre.
                var all = _outputs.ToArray();
                _outputs.Clear();
                data = all.SelectMany(x => x).ToArray();
            }
        }
        isKey = H264.IsKeyFrame(data);
        // Certains pilotes ne mettent les paramètres SPS/PPS que dans le format de sortie, pas dans le flux :
        // sans eux, le navigateur ne peut rien décoder. On les ajoute devant chaque image complète.
        if (isKey && !H264.SplitAnnexB(data).Exists(n => n.Length > 0 && (n.Span[0] & 0x1F) == 7))
        {
            var header = SequenceHeader();
            if (header != null) data = [.. header, .. data];
        }
        return data;
    }

    private byte[]? _sequenceHeader;

    private byte[]? SequenceHeader()
    {
        if (_sequenceHeader != null) return _sequenceHeader;
        try
        {
            using var t = _mft.GetOutputCurrentType(0);
            var blob = t.GetBlob(MpegSequenceHeader);
            if (blob is { Length: > 0 } && H264.SplitAnnexB(blob).Count > 0) _sequenceHeader = blob;
        }
        catch { /* pas d'en-tête publié : le flux le contient sûrement */ }
        return _sequenceHeader;
    }

    /// <summary>I420 (Y, U, V séparés) → NV12 (Y, puis U et V entrelacés), le format des encodeurs matériels.</summary>
    private static void ToNv12(byte[] i420, byte[] nv12, int w, int h)
    {
        var ySize = w * h;
        var cSize = ySize / 4;
        Buffer.BlockCopy(i420, 0, nv12, 0, ySize);
        fixed (byte* src = i420, dst = nv12)
        {
            var u = src + ySize;
            var v = u + cSize;
            var o = dst + ySize;
            for (var i = 0; i < cSize; i++)
            {
                o[2 * i] = u[i];
                o[2 * i + 1] = v[i];
            }
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _running = false;
        try { _mft.ProcessMessage(TMessageType.MessageNotifyEndOfStream, 0); } catch { }
        try { _mft.ProcessMessage(TMessageType.MessageNotifyEndStreaming, 0); } catch { }
        // Un encodeur asynchrone s'arrête par IMFShutdown : GetEvent (bloqué dans la boucle) rend alors
        // MF_E_SHUTDOWN et le fil se termine. L'événement vide n'est qu'un second moyen de le réveiller.
        try
        {
            using var shutdown = _mft.QueryInterfaceOrNull<IMFShutdown>();
            shutdown?.Shutdown();
        }
        catch { }
        try { _events.QueueEvent((int)MediaEventTypes.Unknown, Guid.Empty, Result.Ok, null); } catch { }

        if (!_pump.Join(2000))
        {
            // Le fil est encore dans le pilote : libérer l'encodeur sous ses pieds ferait planter tout l'agent.
            // On préfère le laisser (quelques Mo) jusqu'à la fin du programme.
            CoreLog.Warn("Encodeur de la carte graphique bloqué à l'arrêt : laissé de côté jusqu'à la fermeture de l'agent");
            return;
        }
        if (_codecApi != 0) Marshal.Release(_codecApi);
        _events.Dispose();
        _mft.Dispose();
        try { _activate.ShutdownObject(); } catch { }
        _activate.Dispose();
        _needInput.Dispose();
        _haveOutput.Dispose();
        if (Interlocked.Decrement(ref _liveEncoders) == 0) MarkRunning(false);
    }
}
