using System.Text.Json;
using SIPSorcery.Net;

namespace MySleep.Core;

/// <summary>Ce qui reçoit les messages de session du canal temps réel.</summary>
public interface ISessionRouter
{
    Task HandleAsync(string type, JsonElement msg);
    void StopAll(string reason);
}

/// <summary>
/// Reçoit du serveur les demandes de session (déjà vérifiées : compte connecté, propriétaire du PC,
/// offre respectée) et fait vivre au plus une session à la fois.
/// </summary>
public sealed class SessionHost(ISessionServices services, Func<object, Task> send) : ISessionRouter
{
    private RemoteSession? _current;
    private readonly object _gate = new();

    /// <summary>Interrupteur local (menu de l'agent) : refuser toute nouvelle connexion.</summary>
    public bool AcceptConnections { get; set; } = true;

    public bool Busy => _current is not null;

    /// <summary>Souris et clavier autorisés par la personne devant le PC (bandeau de session).</summary>
    public HostControls Controls { get; } = new();

    private DateTime _kickedUntil = DateTime.MinValue;

    /// <summary>
    /// Fichier où garder la fin du blocage après une expulsion, pour qu'il survive à un redémarrage de
    /// l'agent ou de l'assistant du service (null = en mémoire seulement).
    /// </summary>
    public string? BlockFile { get; init; }

    private DateTime KickedUntil
    {
        get
        {
            if (_kickedUntil == DateTime.MinValue && BlockFile is not null && File.Exists(BlockFile))
            {
                try
                {
                    if (long.TryParse(File.ReadAllText(BlockFile).Trim(), out var ticks)) _kickedUntil = new DateTime(ticks, DateTimeKind.Utc);
                }
                catch { /* illisible : pas de blocage */ }
            }
            return _kickedUntil;
        }
        set
        {
            _kickedUntil = value;
            if (BlockFile is null) return;
            try
            {
                if (value <= DateTime.UtcNow) File.Delete(BlockFile);
                else { Directory.CreateDirectory(Path.GetDirectoryName(BlockFile)!); File.WriteAllText(BlockFile, value.Ticks.ToString()); }
            }
            catch (Exception ex) { CoreLog.Warn($"Blocage non enregistré : {ex.Message}"); }
        }
    }

    /// <summary>
    /// Expulse la personne connectée et refuse toute nouvelle connexion pendant <paramref name="minutes"/> minutes
    /// (sinon elle pourrait revenir aussitôt). Le menu de l'agent permet de lever le blocage.
    /// </summary>
    public void Kick(int minutes = 10)
    {
        KickedUntil = DateTime.UtcNow.AddMinutes(minutes);
        CoreLog.Info($"Personne expulsée : connexions bloquées {minutes} min");
        StopAll("expulsée");
    }

    public DateTime? BlockedUntil => DateTime.UtcNow < KickedUntil ? KickedUntil : null;
    public void Unblock() => KickedUntil = DateTime.MinValue.AddTicks(1);
    /// <summary>Nom de la personne connectée quand une session commence, null quand elle se termine.</summary>
    public event Action<string?>? ActiveChanged;

    public async Task HandleAsync(string type, JsonElement msg)
    {
        var sessionId = msg.TryGetProperty("sessionId", out var s) ? s.GetString() ?? "" : "";
        switch (type)
        {
            case "session-start":
                await StartAsync(sessionId, msg);
                break;
            case "rtc-answer":
                Find(sessionId)?.OnAnswer(msg.GetProperty("sdp").GetString() ?? "");
                break;
            case "rtc-ice":
                if (msg.TryGetProperty("candidate", out var c) && c.ValueKind == JsonValueKind.Object) Find(sessionId)?.OnRemoteCandidate(c);
                break;
            case "session-end":
                Find(sessionId)?.Stop(msg.TryGetProperty("reason", out var r) ? r.GetString() ?? "fin" : "fin");
                break;
        }
    }

    private RemoteSession? Find(string id)
    {
        lock (_gate) return _current?.Id == id ? _current : null;
    }

    private async Task StartAsync(string id, JsonElement msg)
    {
        if (!AcceptConnections)
        {
            await send(new { type = "session-ended", sessionId = id, reason = "refusée-sur-le-pc" });
            return;
        }
        if (DateTime.UtcNow < KickedUntil)
        {
            await send(new { type = "session-ended", sessionId = id, reason = "expulsée" });
            return;
        }
        RemoteSession? previous;
        lock (_gate) previous = _current;
        previous?.Stop("remplacée");

        var l = msg.GetProperty("limits");
        var limits = new SessionLimits(
            l.GetProperty("maxHeight").GetInt32(),
            l.GetProperty("maxFps").GetInt32(),
            l.TryGetProperty("fileTransfer", out var ft) && ft.ValueKind == JsonValueKind.True);
        var viewer = msg.TryGetProperty("viewer", out var v) ? v.GetString() ?? "Quelqu'un" : "Quelqu'un";
        var profile = msg.TryGetProperty("profile", out var p) ? p.GetString() : null;

        Controls.Reset();
        var session = new RemoteSession(id, viewer, profile ?? "equilibre", limits, ParseIceServers(msg), services,
            signal => _ = send(signal), OnEnded, Controls);
        lock (_gate) _current = session;
        ActiveChanged?.Invoke(viewer);
        CoreLog.Info($"Nouvelle session demandée par {viewer}");
        try
        {
            await session.StartAsync();
        }
        catch (Exception ex)
        {
            CoreLog.Error("Démarrage de session impossible", ex);
            session.Stop("erreur-agent");
        }
    }

    private void OnEnded(RemoteSession session, string reason)
    {
        lock (_gate)
        {
            if (_current != session) return;
            _current = null;
        }
        ActiveChanged?.Invoke(null);
        _ = send(new { type = "session-ended", sessionId = session.Id, reason });
    }

    public void StopAll(string reason)
    {
        RemoteSession? s;
        lock (_gate) s = _current;
        s?.Stop(reason);
    }

    /// <summary>Serveurs STUN/TURN fournis par le serveur MySleep (identifiants TURN temporaires).</summary>
    public static List<RTCIceServer> ParseIceServers(JsonElement msg)
    {
        var list = new List<RTCIceServer>();
        if (!msg.TryGetProperty("iceServers", out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        foreach (var server in arr.EnumerateArray())
        {
            var urls = server.GetProperty("urls");
            var all = urls.ValueKind == JsonValueKind.Array ? urls.EnumerateArray().Select(u => u.GetString()) : new[] { urls.GetString() };
            foreach (var url in all)
            {
                // SIPSorcery gère stun: et turn: (UDP/TCP) ; turns: (TLS) est laissé au navigateur.
                if (url is null || !(url.StartsWith("stun:") || url.StartsWith("turn:"))) continue;
                list.Add(new RTCIceServer
                {
                    urls = url,
                    username = server.TryGetProperty("username", out var u) ? u.GetString() : null,
                    credential = server.TryGetProperty("credential", out var cr) ? cr.GetString() : null,
                    credentialType = RTCIceCredentialType.password,
                });
            }
        }
        return list;
    }
}
