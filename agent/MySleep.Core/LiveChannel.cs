using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace MySleep.Core;

/// <summary>Ce que l'application fournit au canal temps réel.</summary>
public interface ILiveHandler
{
    /// <summary>Adresse du site et jeton du PC, ou null si le PC n'est pas relié.</summary>
    (string Server, string Token)? Credentials();
    /// <summary>Description du matériel envoyée à la connexion.</summary>
    object HelloInfo();
    void OnWelcome(string? account, bool locked);
    void OnUnpaired();
    /// <summary>Messages du réveil à distance (phase 8), déjà filtrés par la liste fermée.</summary>
    Task OnWakeMessageAsync(string type, JsonElement msg);
}

/// <summary>
/// Connexion permanente vers le site (WebSocket sécurisé, ouverte par l'agent : rien à ouvrir sur la box).
/// L'agent n'accepte qu'une liste FERMÉE de messages ; tout le reste est ignoré et noté au journal.
/// Aucun message ne permet de lancer un programme ou une commande Windows.
/// </summary>
public sealed class LiveChannel(ILiveHandler handler, string userAgent)
{
    public static readonly IReadOnlySet<string> SessionMessages = new HashSet<string> { "session-start", "rtc-answer", "rtc-ice", "session-end" };
    public static readonly IReadOnlySet<string> WakeMessages = new HashSet<string> { "wake-diagnose", "wake-send", "wake-schedule", "wake-test" };

    public bool Connected { get; private set; }
    public ISessionRouter? Sessions { get; set; }

    private ClientWebSocket? _ws;
    private readonly SemaphoreSlim _sendLock = new(1, 1);

    public async Task RunAsync(CancellationToken stop)
    {
        var failures = 0;
        while (!stop.IsCancellationRequested)
        {
            var creds = handler.Credentials();
            if (creds is null)
            {
                await Delay(TimeSpan.FromSeconds(5), stop);
                continue;
            }
            try
            {
                await ConnectAndListenAsync(creds.Value.Server, creds.Value.Token, stop);
                failures = 0;
            }
            catch (Exception ex) when (!stop.IsCancellationRequested)
            {
                failures++;
                if (failures == 1 || failures % 20 == 0) CoreLog.Warn($"Canal temps réel indisponible : {ex.Message}");
            }
            finally
            {
                Connected = false;
                Sessions?.StopAll("canal-coupé");
                _ws?.Dispose();
                _ws = null;
            }
            // Reconnexion progressive : 3 s, 6 s, 12 s… jusqu'à 60 s.
            await Delay(TimeSpan.FromSeconds(Math.Min(3 * Math.Pow(2, Math.Min(failures, 5)), 60)), stop);
        }
    }

    private async Task ConnectAndListenAsync(string server, string token, CancellationToken stop)
    {
        var uri = new Uri(server.Replace("https://", "wss://").Replace("http://", "ws://") + "/api/agent/ws");
        var ws = new ClientWebSocket();
        ws.Options.SetRequestHeader("Authorization", $"Bearer {token}");
        ws.Options.SetRequestHeader("User-Agent", userAgent);
        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        _ws = ws;

        using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        connectTimeout.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            await ws.ConnectAsync(uri, connectTimeout.Token);
        }
        catch (WebSocketException ex) when (ex.Message.Contains("401"))
        {
            handler.OnUnpaired();
            return;
        }
        Connected = true;
        CoreLog.Info("Canal temps réel ouvert");
        await SendAsync(new { type = "hello", version = userAgent.Split('/').Last(), info = handler.HelloInfo() }, stop);

        // Petit message toutes les 4 minutes : certains hébergeurs gratuits (Render) mettent le site
        // en pause après 15 min sans message reçu, ce qui couperait ce canal.
        using var keepAliveStop = CancellationTokenSource.CreateLinkedTokenSource(stop);
        _ = KeepAliveAsync(ws, keepAliveStop.Token);
        try { await ListenAsync(ws, stop); }
        finally { keepAliveStop.Cancel(); }
    }

    /// <summary>Intervalle du message d'entretien (modifiable pour les tests).</summary>
    public static TimeSpan KeepAliveInterval { get; set; } = TimeSpan.FromMinutes(4);

    private async Task KeepAliveAsync(ClientWebSocket ws, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            await Delay(KeepAliveInterval, ct);
            if (ct.IsCancellationRequested || ws.State != WebSocketState.Open) return;
            try { await SendAsync(new { type = "keepalive" }, ct); }
            catch { return; } // canal coupé : la boucle principale reconnecte
        }
    }

    private async Task ListenAsync(ClientWebSocket ws, CancellationToken stop)
    {
        var buffer = new byte[16 * 1024];
        while (ws.State == WebSocketState.Open && !stop.IsCancellationRequested)
        {
            using var message = new MemoryStream();
            WebSocketReceiveResult result;
            do
            {
                result = await ws.ReceiveAsync(buffer, stop);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    CoreLog.Info($"Canal fermé par le site ({result.CloseStatusDescription})");
                    if (result.CloseStatusDescription == "unpaired") handler.OnUnpaired();
                    return;
                }
                message.Write(buffer, 0, result.Count);
                if (message.Length > 256 * 1024) throw new InvalidDataException("Message trop long");
            } while (!result.EndOfMessage);

            await HandleAsync(Encoding.UTF8.GetString(message.ToArray()), stop);
        }
    }

    private async Task HandleAsync(string json, CancellationToken stop)
    {
        JsonElement root;
        string? type;
        try
        {
            root = JsonDocument.Parse(json).RootElement;
            type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
        }
        catch (JsonException)
        {
            CoreLog.Warn("Message illisible ignoré");
            return;
        }

        try
        {
            switch (type)
            {
                case "welcome":
                    handler.OnWelcome(root.TryGetProperty("account", out var a) ? a.GetString() : null,
                        root.TryGetProperty("locked", out var l) && l.ValueKind == JsonValueKind.True);
                    break;
                case "ping":
                    var id = root.TryGetProperty("id", out var i) ? i.GetString() : null;
                    if (id is { Length: <= 64 }) await SendAsync(new { type = "pong", id }, stop);
                    break;
                case "bye":
                    handler.OnUnpaired();
                    break;
                case not null when SessionMessages.Contains(type):
                    if (Sessions is null) await SendAsync(new { type = "session-ended", sessionId = root.GetProperty("sessionId").GetString(), reason = "non-disponible" }, stop);
                    else await Sessions.HandleAsync(type, root);
                    break;
                case not null when WakeMessages.Contains(type):
                    await handler.OnWakeMessageAsync(type, root);
                    break;
                default:
                    // Liste fermée : un message inconnu n'est jamais exécuté.
                    CoreLog.Warn($"Message inconnu ignoré : {type}");
                    break;
            }
        }
        catch (Exception ex)
        {
            CoreLog.Error($"Traitement de « {type} » impossible", ex);
        }
    }

    /// <summary>Coupe la connexion actuelle (elle sera rouverte si Credentials() le permet).</summary>
    public void Disconnect()
    {
        try { _ws?.Abort(); } catch { /* déjà fermée */ }
    }

    public Task SendStateAsync(string state, CancellationToken ct) => SendAsync(new { type = "state", state }, ct);

    public async Task SendAsync(object payload, CancellationToken ct = default)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) throw new InvalidOperationException("Canal fermé");
        var bytes = JsonSerializer.SerializeToUtf8Bytes(payload);
        await _sendLock.WaitAsync(ct);
        try { await ws.SendAsync(bytes, WebSocketMessageType.Text, true, ct); }
        finally { _sendLock.Release(); }
    }

    private static async Task Delay(TimeSpan delay, CancellationToken ct)
    {
        try { await Task.Delay(delay, ct); } catch (OperationCanceledException) { }
    }
}
