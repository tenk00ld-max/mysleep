using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace MySleep.Agent;

/// <summary>
/// Connexion permanente vers le site (WebSocket sécurisé, ouverte par l'agent : rien à ouvrir sur la box).
/// L'agent n'accepte qu'une liste FERMÉE de messages. Tout le reste est ignoré et noté au journal.
/// Aujourd'hui : « ping » (test de connexion depuis le site), « welcome » et « bye ».
/// </summary>
internal sealed class LiveChannel(Func<AgentConfig> config, Action<string, string?> onStatus, Action onUnpaired)
{
    public bool Connected { get; private set; }

    private ClientWebSocket? _ws;
    private readonly SemaphoreSlim _sendLock = new(1, 1);

    public async Task RunAsync(CancellationToken stop)
    {
        var failures = 0;
        while (!stop.IsCancellationRequested)
        {
            var cfg = config();
            var token = cfg.IsPaired ? cfg.GetToken() : null;
            if (token is null)
            {
                await Delay(TimeSpan.FromSeconds(5), stop);
                continue;
            }
            try
            {
                await ConnectAndListenAsync(cfg.ServerUrl, token, stop);
                failures = 0;
            }
            catch (Exception ex) when (!stop.IsCancellationRequested)
            {
                failures++;
                if (failures == 1 || failures % 20 == 0) Log.Warn($"Canal temps réel indisponible : {ex.Message}");
            }
            finally
            {
                Connected = false;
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
        ws.Options.SetRequestHeader("User-Agent", $"MySleepAgent/{AgentInfo.Version}");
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
            onUnpaired();
            return;
        }
        Connected = true;
        Log.Info("Canal temps réel ouvert");
        await SendAsync(new { type = "hello", version = AgentInfo.Version, info = SystemInfo.Collect() }, stop);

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
                    Log.Info($"Canal fermé par le site ({result.CloseStatusDescription})");
                    if (result.CloseStatusDescription == "unpaired") onUnpaired();
                    return;
                }
                message.Write(buffer, 0, result.Count);
                if (message.Length > 64 * 1024) throw new InvalidDataException("Message trop long");
            } while (!result.EndOfMessage);

            await HandleAsync(Encoding.UTF8.GetString(message.ToArray()), stop);
        }
    }

    private async Task HandleAsync(string json, CancellationToken stop)
    {
        string? type;
        JsonElement root;
        try
        {
            root = JsonDocument.Parse(json).RootElement;
            type = root.TryGetProperty("type", out var t) ? t.GetString() : null;
        }
        catch (JsonException)
        {
            Log.Warn("Message illisible ignoré");
            return;
        }

        switch (type)
        {
            case "welcome":
                var account = root.TryGetProperty("account", out var a) ? a.GetString() : null;
                var locked = root.TryGetProperty("locked", out var l) && l.ValueKind == JsonValueKind.True;
                onStatus(locked ? "locked" : "online", account);
                break;
            case "ping":
                var id = root.TryGetProperty("id", out var i) ? i.GetString() : null;
                if (id is { Length: <= 64 }) await SendAsync(new { type = "pong", id }, stop);
                break;
            case "bye":
                onUnpaired();
                break;
            default:
                // Liste fermée : un message inconnu n'est jamais exécuté.
                Log.Warn($"Message inconnu ignoré : {type}");
                break;
        }
    }

    public async Task SendStateAsync(string state, CancellationToken ct) =>
        await SendAsync(new { type = "state", state }, ct);

    private async Task SendAsync(object payload, CancellationToken ct)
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
