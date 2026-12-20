using System.Diagnostics;
using System.Text;
using System.Text.Json;
using SIPSorcery.Media;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;
using SIPSorceryMedia.Encoders;

namespace MySleep.Core;

/// <summary>
/// Une session de bureau à distance avec un navigateur :
/// - vidéo de l'écran (VP8) et son du PC (Opus) envoyés en WebRTC, chiffrés de bout en bout (DTLS-SRTP) ;
/// - souris, clavier, presse-papiers et fichiers reçus par un canal de données chiffré.
/// La session n'existe que parce que le serveur l'a demandée pour un compte authentifié
/// propriétaire de ce PC (voir SessionHost).
/// </summary>
public sealed class RemoteSession : IDisposable
{
    public string Id { get; }
    public string Viewer { get; }

    private readonly ISessionServices _services;
    private readonly SessionLimits _limits;
    private readonly Action<object> _signal;
    private readonly Action<RemoteSession, string> _ended;
    private readonly RTCPeerConnection _pc;
    private readonly AudioEncoder _audioEncoder = new(includeLinearFormats: false, includeOpus: true);
    private readonly AudioFormat _opus;
    private RTCDataChannel? _channel;
    private RTCDataChannel? _fast; // souris : sans renvoi ni ordre, la position la plus récente suffit
    private RtpVideoSender? _videoSender;
    private readonly HostControls _controls;
    private int _lastMoveSeq = -1;
    // Codecs vidéo : H.264 (carte graphique) si possible, sinon VP8 (processeur).
    private const int Vp8PayloadType = 96, H264PayloadType = 102;
    // Profil « constrained baseline » + mode de paquetage 1 : ce que tous les Chrome décodent (souvent sur la carte graphique).
    private const string H264Fmtp = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f";
    private readonly string? _hardwareName;
    private bool _h264Negotiated, _hardwareFailed;
    private volatile bool _forceVp8;
    private volatile string _codecDescription = "VP8";
    private long _inputReceived;
    private string? _inputProblemSent;
    private IScreenSource? _screen;
    private IAudioSource? _audio;
    private Thread? _videoThread;
    private volatile bool _running;
    private volatile bool _keyFrame = true;
    private volatile QualityProfile _profile;
    private volatile bool _profileChanged = true;
    private int _netKbps; // débit conseillé par le navigateur (0 = celui du profil)
    private FileReceiver? _file;
    private string _endReason = "fin";
    private readonly Stopwatch _clock = Stopwatch.StartNew();

    public RemoteSession(string id, string viewer, string profile, SessionLimits limits, List<RTCIceServer> iceServers,
        ISessionServices services, Action<object> signal, Action<RemoteSession, string> ended, HostControls? controls = null)
    {
        _controls = controls ?? new HostControls();
        _controls.Changed += OnControlsChanged;
        Id = id;
        Viewer = viewer;
        _services = services;
        _limits = limits;
        _signal = signal;
        _ended = ended;
        _profile = QualityProfile.Find(profile);

        _pc = new RTCPeerConnection(new RTCConfiguration { iceServers = iceServers });

        // Format VP8 déclaré ici : la liste fournie par VpxVideoEncoder vient d'une ancienne version
        // de SIPSorceryMedia.Abstractions dont l'énumération des codecs a changé (elle annoncerait H263).
        // + extension « playout-delay » à 0 : Chrome affiche chaque image sans la retenir (voir PlayoutDelayExtension).
        // Si le PC a un encodeur H.264 sur la carte graphique, on le propose EN PREMIER ; VP8 reste toujours
        // proposé : c'est le repli si le navigateur refuse H.264 ou si l'encodeur matériel ne démarre pas.
        var formats = new List<SDPAudioVideoMediaFormat>();
        _hardwareName = services.HardwareEncoderName;
        if (_hardwareName != null)
            formats.Add(new(new VideoFormat(VideoCodecsEnum.H264, H264PayloadType, 90000, H264Fmtp)));
        formats.Add(new(new VideoFormat(VideoCodecsEnum.VP8, Vp8PayloadType)));
        _pc.addTrack(new MediaStreamTrack(SDPMediaTypesEnum.video, false,
            formats, MediaStreamStatusEnum.SendOnly,
            headerExtensions: new Dictionary<int, RTPHeaderExtension> { [6] = new PlayoutDelayExtension(6) }));

        _opus = _audioEncoder.SupportedFormats.First(f => f.Codec == AudioCodecsEnum.OPUS);
        _pc.addTrack(new MediaStreamTrack(new List<AudioFormat> { _opus }, MediaStreamStatusEnum.SendOnly));

        _pc.OnReceiveReport += OnRtcpReport;

        _pc.onicecandidate += c =>
        {
            if (c is null) return;
            _signal(new { type = "rtc-ice", sessionId = Id, candidate = JsonSerializer.Deserialize<JsonElement>(c.toJSON()) });
        };
        _pc.onconnectionstatechange += state =>
        {
            CoreLog.Info($"Session {Short}: connexion {state}");
            if (state == RTCPeerConnectionState.connected) StartMedia();
            else if (state is RTCPeerConnectionState.failed or RTCPeerConnectionState.closed)
                Stop(state == RTCPeerConnectionState.failed ? "connexion-impossible" : "fermée");
        };
    }

    private string Short => Id[..Math.Min(8, Id.Length)];

    /// <summary>Crée l'offre WebRTC et l'envoie au navigateur (via le serveur).</summary>
    public async Task StartAsync()
    {
        _channel = await _pc.createDataChannel("mysleep", null);
        _channel.onmessage += OnChannelMessage;
        _channel.onopen += () => { SendStats(); SendPermissions(); };
        // Second canal pour les mouvements de souris et la mesure du délai : un paquet perdu n'y bloque
        // jamais les suivants (sur le canal fiable, une seule perte retient tout pendant le renvoi).
        _fast = await _pc.createDataChannel("mysleep-fast", new RTCDataChannelInit { ordered = false, maxRetransmits = 0 });
        _fast.onmessage += OnChannelMessage;
        var offer = _pc.createOffer(null);
        await _pc.setLocalDescription(offer);
        _signal(new { type = "rtc-offer", sessionId = Id, sdp = offer.sdp });

        // Si la connexion n'aboutit pas en 30 s (réseau qui bloque), on abandonne proprement.
        _ = Task.Delay(30_000).ContinueWith(_ =>
        {
            if (_pc.connectionState != RTCPeerConnectionState.connected && !_running) Stop("connexion-impossible");
        });
    }

    public void OnAnswer(string sdp)
    {
        var result = _pc.setRemoteDescription(new RTCSessionDescriptionInit { type = RTCSdpType.answer, sdp = sdp });
        if (result != SetDescriptionResultEnum.OK)
        {
            CoreLog.Warn($"Session {Short}: réponse refusée ({result})");
            Stop("réponse-invalide");
        }
    }

    public void OnRemoteCandidate(JsonElement c)
    {
        try
        {
            var init = new RTCIceCandidateInit
            {
                candidate = c.GetProperty("candidate").GetString() ?? "",
                sdpMid = c.TryGetProperty("sdpMid", out var mid) ? mid.GetString() : null,
                sdpMLineIndex = c.TryGetProperty("sdpMLineIndex", out var idx) && idx.ValueKind == JsonValueKind.Number ? (ushort)idx.GetInt32() : (ushort)0,
            };
            if (!string.IsNullOrEmpty(init.candidate)) _pc.addIceCandidate(init);
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Session {Short}: candidat ICE ignoré ({ex.Message})");
        }
    }

    // ---------- Média ----------

    private void StartMedia()
    {
        if (_running) return;
        _running = true;
        _signal(new { type = "session-connected", sessionId = Id });
        _services.NotifyLocal($"{Viewer} est connecté à ce PC.");
        try
        {
            _screen = _services.OpenScreen();
        }
        catch (Exception ex)
        {
            CoreLog.Error("Capture d'écran impossible", ex);
            Stop("capture-impossible");
            return;
        }
        // Débit de départ prudent : on ne connaît pas encore la liaison. Il monte en quelques secondes
        // tant que le délai reste bas (démarrer trop haut sature la box et tout se met à ramer).
        var start = EffectiveQuality.Resolve(_profile, _limits, 1920, 1080, 60).Kbps;
        _netKbps = Math.Min(start, StartKbps) < start ? StartKbps : 0;
        // Le navigateur a-t-il accepté H.264 (mode de paquetage 1) ? Sinon : VP8.
        var accepted = _pc.VideoStream?.RemoteTrack?.Capabilities ?? new List<SDPAudioVideoMediaFormat>();
        _h264Negotiated = _hardwareName != null && accepted.Any(f =>
            f.ID == H264PayloadType && f.ToVideoFormat().Codec == VideoCodecsEnum.H264);
        if (_hardwareName != null)
            CoreLog.Info($"Session {Short}: encodeur matériel {_hardwareName} ; H.264 {(_h264Negotiated ? "accepté" : "refusé")} par le navigateur");
        _videoSender = new RtpVideoSender(_pc);
        _videoThread = new Thread(VideoLoop) { IsBackground = true, Name = "MySleep vidéo", Priority = ThreadPriority.AboveNormal };
        _videoThread.Start();

        try
        {
            _audio = _services.OpenAudio();
            if (_audio != null)
            {
                _audio.Samples += OnAudioSamples;
                _audio.Start();
            }
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Son indisponible : {ex.Message}");
        }
    }

    // Statistiques mesurées, envoyées au navigateur chaque seconde
    private int _framesThisSecond, _bytesThisSecond;
    private double _encodeMsThisSecond;
    private long _lastStatsAt;
    private EffectiveQuality? _quality;

    private void VideoLoop()
    {
        IVideoEncoder? encoder = null;
        var emptyStreak = 0;
        byte[]? i420 = null;
        ScreenFrame? last = null;
        long lastSentAt = 0;
        var nextFrameAt = 0.0;
        var fpsCap = 0; // baisse des images/s en dernier recours, si le PC n'arrive pas à suivre même au plus rapide
        var slowSeconds = 0;
        var encAvg = 0.0;
        long lastSpeedCheck = 0;
        long lastTs = -1;
        var screen = _screen!;
        var sender = _videoSender!;

        while (_running)
        {
            try
            {
                if (_profileChanged || encoder is null)
                {
                    _profileChanged = false;
                    var q = EffectiveQuality.Resolve(_profile, _limits, screen.Width, screen.Height, screen.RefreshRate);
                    if (fpsCap > 0) q = q with { Fps = Math.Min(q.Fps, fpsCap) };
                    if (_netKbps > 0) q = q with { Kbps = Math.Min(q.Kbps, _netKbps) };
                    // Liaison faible : mieux vaut une image 720p fluide qu'une 1080p qui saute des images.
                    if (q.Height > 720)
                    {
                        if (q.Kbps < 1500) _lowRes = true;
                        else if (q.Kbps > 2300) _lowRes = false;
                        if (_lowRes) q = q with { Width = (int)(q.Width * 720L / q.Height) & ~1, Height = 720 };
                    }
                    _quality = q;
                    if (encoder is null || encoder.Width != q.Width || encoder.Height != q.Height)
                    {
                        encoder?.Dispose();
                        encoder = CreateEncoder(q);
                        _codecDescription = encoder.Description;
                        _keyFrame = true;
                        emptyStreak = 0;
                        CoreLog.Info($"Session {Short}: {q.Width}×{q.Height} à {q.Fps} i/s, {q.Kbps} kb/s ({encoder.Description}, {Environment.ProcessorCount} cœurs)");
                    }
                    else
                    {
                        // Même taille d'image : on change juste le débit, sans image complète ni coupure.
                        encoder.SetBitrate(q.Kbps);
                    }
                }
                if (_forceVp8 && encoder.Codec == "H264")
                {
                    _forceVp8 = false;
                    FallBackToVp8("le navigateur n'arrive pas à décoder ce H.264");
                    encoder.Dispose();
                    encoder = null;
                    continue;
                }
                var quality = _quality!;
                var interval = 1000.0 / quality.Fps;

                var now = _clock.Elapsed.TotalMilliseconds;
                if (now < nextFrameAt) Thread.Sleep(Math.Max(0, (int)(nextFrameAt - now)));
                nextFrameAt = Math.Max(nextFrameAt + interval, _clock.Elapsed.TotalMilliseconds);

                var frame = screen.Capture(Math.Max(1, (int)interval / 2));
                // Écran immobile : on renvoie quand même une image par seconde (rattrape les pertes).
                if (frame is null)
                {
                    if (last is null || (_clock.ElapsedMilliseconds - lastSentAt < 1000 && !_keyFrame)) { TickStats(); continue; }
                    frame = last;
                }
                last = frame;

                var t0 = _clock.Elapsed.TotalMilliseconds;
                i420 = Scaler.ToI420(frame, quality.Width, quality.Height, i420);
                var wantKey = _keyFrame;
                _keyFrame = false;
                var ts = _clock.ElapsedMilliseconds;
                if (ts <= lastTs) ts = lastTs + 1;
                byte[]? encoded;
                bool isKey;
                try
                {
                    encoded = encoder.Encode(i420, ts, (int)Math.Round(interval), wantKey, out isKey);
                }
                catch (Exception ex) when (encoder.Codec == "H264")
                {
                    // L'encodeur de la carte graphique a lâché : on continue en VP8, sans couper la session.
                    FallBackToVp8($"erreur d'encodage : {ex.Message}");
                    encoder.Dispose();
                    encoder = null;
                    continue;
                }
                // Encodeur matériel qui ne rend plus rien pendant 3 s : même repli.
                emptyStreak = encoded is { Length: > 0 } ? 0 : emptyStreak + 1;
                if (encoder.Codec == "H264" && emptyStreak > quality.Fps * 3)
                {
                    FallBackToVp8("aucune image produite depuis 3 s");
                    encoder.Dispose();
                    encoder = null;
                    continue;
                }
                lastTs = ts;
                var spent = _clock.Elapsed.TotalMilliseconds - t0;
                encAvg = encAvg == 0 ? spent : encAvg * 0.85 + spent * 0.15;

                if (encoded is { Length: > 0 })
                {
                    // horloge RTP vidéo : 90 000 par seconde
                    if (encoder.Codec == "H264") sender.SendH264(encoded, (uint)(ts * 90), H264PayloadType);
                    else sender.SendVp8(encoded, (uint)(ts * 90), Vp8PayloadType);
                    lastSentAt = _clock.ElapsedMilliseconds;
                    _framesThisSecond++;
                    _bytesThisSecond += encoded.Length;
                    _encodeMsThisSecond += spent;
                    if (isKey) _keyFramesThisSecond++;
                }
                // Image sautée par le contrôle de débit : on redemande (VP8). En H.264 la sortie a un temps de
                // retard : l'image complète arrive à l'appel suivant, la redemander en ferait deux.
                else if (wantKey && encoder.Codec != "H264") _keyFrame = true;

                // Vitesse d'encodage : on garde de la marge pour ne jamais prendre de retard.
                if (encoder is Vp8Encoder vp && _clock.ElapsedMilliseconds - lastSpeedCheck >= 500)
                {
                    lastSpeedCheck = _clock.ElapsedMilliseconds;
                    if (encAvg > interval * 0.6) vp.SetSpeed(vp.Speed - 2);
                    else if (encAvg < interval * 0.25 && vp.Speed < -6) vp.SetSpeed(vp.Speed + 1);
                }

                // Même au plus rapide le PC ne suit pas : on baisse les images par seconde (honnête et mesuré).
                if (_clock.ElapsedMilliseconds - _lastStatsAt >= 1000)
                {
                    slowSeconds = encAvg > interval * 0.9 && (encoder is not Vp8Encoder v || v.Speed <= -16) ? slowSeconds + 1 : 0;
                    if (slowSeconds >= 3 && quality.Fps > 15)
                    {
                        fpsCap = Math.Max(15, (int)(quality.Fps * 0.75));
                        slowSeconds = 0;
                        _profileChanged = true;
                        CoreLog.Warn($"Session {Short}: encodage trop lent ({encAvg:F0} ms), passage à {fpsCap} i/s");
                    }
                    _encoderSpeed = encoder is Vp8Encoder v2 ? v2.Speed : 0;
                    _codecDescription = encoder.Description;
                }
                TickStats();
            }
            catch (Exception ex)
            {
                CoreLog.Error("Erreur vidéo", ex);
                Thread.Sleep(200);
            }
        }
        encoder?.Dispose();
    }

    private IVideoEncoder CreateEncoder(EffectiveQuality q)
    {
        if (_h264Negotiated && !_hardwareFailed)
        {
            try
            {
                var hw = _services.CreateHardwareEncoder(q.Width, q.Height, q.Kbps, q.Fps);
                if (hw != null) return hw;
            }
            catch (Exception ex)
            {
                FallBackToVp8($"démarrage impossible : {ex.Message}");
            }
        }
        return new Vp8Encoder(q.Width, q.Height, q.Kbps, q.Fps);
    }

    private void FallBackToVp8(string why)
    {
        _hardwareFailed = true;
        _keyFrame = true;
        CoreLog.Warn($"Session {Short}: encodeur de la carte graphique abandonné ({why}) : passage en VP8 sur le processeur");
    }

    // ---------- Pertes de paquets : renvoi, sinon image complète ----------

    private long _lastKeyRequestAt = -10_000;
    private int _nacksThisSecond, _keyFramesThisSecond, _encoderSpeed;

    private void OnRtcpReport(System.Net.IPEndPoint from, SDPMediaTypesEnum media, RTCPCompoundPacket report)
    {
        if (media != SDPMediaTypesEnum.video || !_running) return;
        var list = report.FeedbackMessages;
        if (list is null) return;
        foreach (var fb in list)
        {
            var h = fb.Header;
            if (h is null) continue;
            if (h.PacketType == RTCPReportTypesEnum.RTPFB && h.FeedbackMessageType == RTCPFeedbackTypesEnum.NACK)
            {
                Interlocked.Add(ref _nacksThisSecond, fb.LostSequenceNumbers.Count);
                // Paquet trop ancien ou déjà renvoyé 3 fois : une image complète repart de zéro.
                if (_videoSender is { } s && !s.Resend(fb.LostSequenceNumbers)) RequestKeyFrame();
            }
            else if (h.PacketType == RTCPReportTypesEnum.PSFB &&
                     h.PayloadFeedbackMessageType is PSFBFeedbackTypesEnum.PLI or PSFBFeedbackTypesEnum.FIR)
            {
                RequestKeyFrame();
            }
        }
    }

    private void RequestKeyFrame()
    {
        // Au plus une image complète tous les 300 ms : elles coûtent cher en débit.
        var now = _clock.ElapsedMilliseconds;
        if (now - Interlocked.Read(ref _lastKeyRequestAt) < 300) return;
        Interlocked.Exchange(ref _lastKeyRequestAt, now);
        _keyFrame = true;
    }

    private object InputStats()
    {
        var h = _services.Input.Health;
        // Un nouveau problème de saisie : on prévient le navigateur une fois, en clair.
        if (h.Problem != _inputProblemSent)
        {
            _inputProblemSent = h.Problem;
            if (h.Problem != null) CoreLog.Warn($"Session {Short}: saisie bloquée : {h.Problem}");
            Send(new { t = "input-warn", text = h.Problem });
        }
        return new { received = Interlocked.Read(ref _inputReceived), applied = h.Applied, refused = h.Refused, problem = h.Problem };
    }

    private void TickStats()
    {
        if (_clock.ElapsedMilliseconds - _lastStatsAt < 1000) return;
        SendStats();
    }

    private void SendStats()
    {
        var seconds = Math.Max(0.001, (_clock.ElapsedMilliseconds - _lastStatsAt) / 1000.0);
        var q = _quality;
        Send(new
        {
            t = "stats",
            fps = Math.Round(_framesThisSecond / seconds, 1),
            kbps = (int)(_bytesThisSecond * 8 / 1000 / seconds),
            encodeMs = _framesThisSecond > 0 ? Math.Round(_encodeMsThisSecond / _framesThisSecond, 1) : 0,
            width = q?.Width ?? 0,
            height = q?.Height ?? 0,
            targetFps = q?.Fps ?? 0,
            targetKbps = q?.Kbps ?? 0,
            speed = _encoderSpeed,
            codec = _codecDescription,
            nacks = Interlocked.Exchange(ref _nacksThisSecond, 0),
            resent = _videoSender?.Resent ?? 0,
            keyFrames = _keyFramesThisSecond,
            profile = _profile.Id,
            limits = new { _limits.MaxHeight, _limits.MaxFps, _limits.FileTransfer },
            input = InputStats(),
        });
        _framesThisSecond = 0;
        _bytesThisSecond = 0;
        _encodeMsThisSecond = 0;
        _keyFramesThisSecond = 0;
        _lastStatsAt = _clock.ElapsedMilliseconds;
    }

    // Son : découpé en paquets de 20 ms (960 échantillons par canal à 48 kHz)
    private readonly List<short> _audioBuffer = new(4096);
    private const int FrameSamples = 960;

    private void OnAudioSamples(short[] interleavedStereo)
    {
        if (!_running) return;
        lock (_audioBuffer)
        {
            _audioBuffer.AddRange(interleavedStereo);
            var frameLen = FrameSamples * _opus.ChannelCount;
            while (_audioBuffer.Count >= FrameSamples * 2)
            {
                var stereo = _audioBuffer.GetRange(0, FrameSamples * 2).ToArray();
                _audioBuffer.RemoveRange(0, FrameSamples * 2);
                var pcm = _opus.ChannelCount == 2 ? stereo : Downmix(stereo);
                if (pcm.Length != frameLen) continue;
                try
                {
                    var encoded = _audioEncoder.EncodeAudio(pcm, _opus);
                    if (encoded is { Length: > 0 }) _pc.SendAudio(FrameSamples, encoded);
                }
                catch (Exception ex)
                {
                    CoreLog.Warn($"Encodage du son : {ex.Message}");
                }
            }
            // Ne jamais accumuler de retard : au-delà de 200 ms en attente, on jette.
            if (_audioBuffer.Count > 48_000 * 2 / 5) _audioBuffer.Clear();
        }
    }

    private static short[] Downmix(short[] stereo)
    {
        var mono = new short[stereo.Length / 2];
        for (var i = 0; i < mono.Length; i++) mono[i] = (short)((stereo[2 * i] + stereo[2 * i + 1]) / 2);
        return mono;
    }

    // ---------- Canal de données : souris, clavier, réglages, fichiers ----------

    private void OnChannelMessage(RTCDataChannel dc, DataChannelPayloadProtocols protocol, byte[] data)
    {
        try
        {
            if (protocol is DataChannelPayloadProtocols.WebRTC_Binary or DataChannelPayloadProtocols.WebRTC_Binary_Empty)
            {
                _file?.Write(data);
                return;
            }
            using var doc = JsonDocument.Parse(data);
            var m = doc.RootElement;
            var t = m.GetProperty("t").GetString();
            var input = _services.Input;
            // La personne devant le PC a coupé la souris ou le clavier : on ignore ces commandes.
            if (t is "mm" or "mr" or "md" or "mu" or "wh" or "kd" or "ku") Interlocked.Increment(ref _inputReceived);
            if (!_controls.Mouse && t is "mm" or "mr" or "md" or "mu" or "wh") return;
            if (!_controls.Keyboard && t is "kd" or "ku" or "cad") return;
            if (dc == _fast)
            {
                // Canal rapide : uniquement souris et mesure du délai. Les messages peuvent arriver dans le
                // désordre : un mouvement plus ancien que le dernier appliqué est ignoré.
                if (t is not ("mm" or "mr" or "ping")) return;
            }
            if (t == "mm" && m.TryGetProperty("n", out var nEl))
            {
                var n = nEl.GetInt32();
                if (n <= _lastMoveSeq && _lastMoveSeq - n < 500_000_000) return;
                _lastMoveSeq = n;
            }
            switch (t)
            {
                case "mm": input.MouseMove(m.GetProperty("x").GetDouble(), m.GetProperty("y").GetDouble()); break;
                case "mr": input.MouseMoveRelative(m.GetProperty("dx").GetInt32(), m.GetProperty("dy").GetInt32()); break;
                case "md": input.MouseButton(m.GetProperty("b").GetInt32(), true); break;
                case "mu": input.MouseButton(m.GetProperty("b").GetInt32(), false); break;
                case "wh": input.Wheel(m.GetProperty("dx").GetInt32(), m.GetProperty("dy").GetInt32()); break;
                case "kd": input.Key(m.GetProperty("c").GetString() ?? "", true); break;
                case "ku": input.Key(m.GetProperty("c").GetString() ?? "", false); break;
                case "rel": input.ReleaseAll(); break;
                case "kf": RequestKeyFrame(); break;
                case "vp8":
                    // Le navigateur reçoit du H.264 mais n'arrive à en décoder aucune image : retour à VP8.
                    if (!_hardwareFailed) { _forceVp8 = true; CoreLog.Warn($"Session {Short}: le navigateur ne décode pas le H.264 de ce PC"); }
                    break;
                case "ping":
                    // Réponse immédiate, sur le même canal : le navigateur mesure le délai réel (file d'attente comprise).
                    try { dc.send(JsonSerializer.Serialize(new { t = "pong", id = m.GetProperty("id").GetInt32() })); } catch { }
                    break;
                case "q":
                    _profile = QualityProfile.Find(m.GetProperty("p").GetString());
                    // On garde l'estimation de la liaison : changer de profil ne doit pas la saturer.
                    if (_netKbps == 0 && _quality is { } prevQ) _netKbps = prevQ.Kbps;
                    _profileChanged = true;
                    break;
                case "net":
                    AdaptToNetwork(m);
                    break;
                case "clip-set":
                    var text = m.GetProperty("text").GetString() ?? "";
                    if (text.Length <= 100_000) input.SetClipboardText(text);
                    break;
                case "clip-get":
                    var clip = input.GetClipboardText() ?? "";
                    Send(new { t = "clip", text = clip.Length > 100_000 ? clip[..100_000] : clip });
                    break;
                case "cad":
                    Send(new { t = "cad", ok = input.SecureAttention() });
                    break;
                case "file-start":
                    StartFile(m);
                    break;
                case "file-end":
                    var saved = _file?.Finish();
                    _file = null;
                    Send(new { t = "file-saved", name = saved is null ? null : Path.GetFileName(saved), ok = saved is not null });
                    if (saved is not null) _services.NotifyLocal($"Fichier reçu : {Path.GetFileName(saved)}");
                    break;
                default:
                    CoreLog.Warn($"Session {Short}: message inconnu ignoré ({t})");
                    break;
            }
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Session {Short}: message illisible ({ex.Message})");
        }
    }

    private void StartFile(JsonElement m)
    {
        _file?.Abort();
        _file = null;
        if (!_limits.FileTransfer)
        {
            Send(new { t = "file-saved", ok = false, error = "Le transfert de fichiers est réservé à Premium." });
            return;
        }
        var name = m.GetProperty("name").GetString() ?? "fichier";
        var size = m.GetProperty("size").GetInt64();
        try
        {
            _file = new FileReceiver(_services.FilesFolder, name, size);
        }
        catch (Exception ex)
        {
            Send(new { t = "file-saved", ok = false, error = ex.Message });
        }
    }

    /// <summary>
    /// Le navigateur mesure le délai réel (ping sur le canal rapide) et les pertes. Une box qui sature fait
    /// d'abord monter le délai (sa file d'attente se remplit) bien avant de perdre des paquets : on baisse le
    /// débit dès que le délai dépasse le minimum observé, on le remonte doucement quand tout est fluide.
    /// </summary>
    private const int StartKbps = 2000;
    private bool _lowRes;
    private int _saturatedKbps; // débit auquel la liaison a saturé la dernière fois (0 = inconnu)
    private long _lastAdaptAt, _lastDecreaseAt;
    private double _baseRtt = double.MaxValue;

    private void AdaptToNetwork(JsonElement m)
    {
        var loss = m.TryGetProperty("loss", out var l) && l.ValueKind == JsonValueKind.Number ? l.GetDouble() : 0;
        var rtt = m.TryGetProperty("rtt", out var r) && r.ValueKind == JsonValueKind.Number ? r.GetDouble() : -1;
        var q = _quality;
        var now = _clock.ElapsedMilliseconds;
        if (q is null || now - _lastAdaptAt < 900) return;
        _lastAdaptAt = now;

        // Délai de base : le plus petit aller-retour vu, qui remonte lentement (changement de route).
        if (rtt > 0) _baseRtt = Math.Min(_baseRtt == double.MaxValue ? rtt : _baseRtt + 0.5, rtt);
        var queue = rtt > 0 ? rtt - _baseRtt : 0;

        var current = q.Kbps;
        var target = current;
        // Quelques pertes isolées (Wi-Fi) sont réparées par le renvoi : seul un délai qui monte ou des pertes
        // massives signalent une liaison saturée. On vise une file d'attente quasi vide (latence minimale).
        if (loss > 0.15) target = (int)(current * 0.6);
        else if (queue > 60 || loss > 0.08) target = (int)(current * 0.75);
        else if (queue > 20) target = (int)(current * 0.88);
        else if (queue < 8 && loss < 0.04 && now - _lastDecreaseAt > 3000)
        {
            if (_saturatedKbps == 0) target = (int)(current * 1.15) + 50; // limite inconnue : montée rapide
            else
            {
                // Limite connue : on reste juste en dessous, et on ne la sonde que très doucement.
                var ceiling = _saturatedKbps * Math.Min(1.25, 0.85 + (now - _lastDecreaseAt) / 1000.0 * 0.005);
                target = Math.Max(current, Math.Min((int)(current * 1.04) + 30, (int)ceiling));
            }
        }
        if (target < current && (queue > 20 || loss > 0.08)) _saturatedKbps = current;
        var max = EffectiveQuality.Resolve(_profile, _limits, _screen?.Width ?? q.Width, _screen?.Height ?? q.Height, 0).Kbps;
        target = Math.Clamp(target, 500, max);
        if (target == current) return;
        if (target < current) _lastDecreaseAt = now;
        _netKbps = target >= max ? 0 : target;
        _profileChanged = true; // l'encodeur garde sa taille : seul le débit change, sans image complète
        if (target < current || Math.Abs(target - current) > current * 0.2)
            CoreLog.Info($"Session {Short}: débit {current} → {target} kb/s (délai +{queue:F0} ms, pertes {loss:P1})");
    }

    private void OnControlsChanged()
    {
        if (!_running) return;
        // Tout ce qui était appuyé est relâché, pour ne rien laisser coincé sur le PC.
        try { _services.Input.ReleaseAll(); } catch { /* rien */ }
        SendPermissions();
        CoreLog.Info($"Session {Short}: souris {(_controls.Mouse ? "autorisée" : "coupée")}, clavier {(_controls.Keyboard ? "autorisé" : "coupé")}");
    }

    private void SendPermissions() =>
        Send(new { t = "perm", mouse = _controls.Mouse, keyboard = _controls.Keyboard, gamepad = false });

    private void Send(object message)
    {
        var dc = _channel;
        if (dc is null || dc.readyState != RTCDataChannelState.open) return;
        try { dc.send(JsonSerializer.Serialize(message)); }
        catch (Exception ex) { CoreLog.Warn($"Envoi sur le canal impossible : {ex.Message}"); }
    }

    // ---------- Fin ----------

    public void Stop(string reason)
    {
        lock (this)
        {
            if (_endReason == "terminée") return;
            _endReason = "terminée";
        }
        var wasRunning = _running;
        _running = false;
        _controls.Changed -= OnControlsChanged;
        try { _services.Input.ReleaseAll(); } catch { /* rien */ }
        try
        {
            if (_audio != null) { _audio.Samples -= OnAudioSamples; _audio.Stop(); _audio.Dispose(); }
        }
        catch { /* rien */ }
        _videoThread?.Join(1500);
        try { _screen?.Dispose(); } catch { /* rien */ }
        _file?.Abort();
        try { _pc.close(); } catch { /* rien */ }
        if (wasRunning) _services.NotifyLocal($"{Viewer} s'est déconnecté.");
        CoreLog.Info($"Session {Short} terminée ({reason})");
        _ended(this, reason);
    }

    public void Dispose()
    {
        Stop("fermeture");
        _audioEncoder.Dispose();
    }
}
