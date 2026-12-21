using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MySleep.Agent;

/// <summary>
/// Parle au serveur MySleep. L'agent ne fait QUE des appels sortants en HTTPS :
/// aucun port n'est ouvert sur le PC et aucune commande n'est acceptée de l'extérieur.
/// </summary>
internal sealed class ServerClient : IDisposable
{
    private readonly HttpClient _http;

    public ServerClient()
    {
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"MySleepAgent/{AgentInfo.Version}");
    }

    public async Task<PairResult> PairAsync(string serverUrl, string code, string name, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync($"{serverUrl}/api/agent/pair", new
        {
            code,
            name,
            os = AgentInfo.OsDescription,
            version = AgentInfo.Version,
        }, ct);
        var body = await ReadAsync(res, ct);
        if (!res.IsSuccessStatusCode) throw new ServerException(body.Error ?? $"Erreur {(int)res.StatusCode}", res.StatusCode, body.Code);
        if (string.IsNullOrEmpty(body.AgentId) || string.IsNullOrEmpty(body.Token)) throw new ServerException("Réponse du serveur incomplète.", res.StatusCode, null);
        return new PairResult(body.AgentId, body.Token, body.Account ?? "", body.HeartbeatSeconds ?? 30);
    }

    public async Task<HeartbeatResult> HeartbeatAsync(string serverUrl, string token, string state, string name, object? info, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{serverUrl}/api/agent/heartbeat")
        {
            Content = JsonContent.Create(new { state, version = AgentInfo.Version, name, info }),
        };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var res = await _http.SendAsync(req, ct);
        var body = await ReadAsync(res, ct);
        if (!res.IsSuccessStatusCode) throw new ServerException(body.Error ?? $"Erreur {(int)res.StatusCode}", res.StatusCode, body.Code);
        return new HeartbeatResult(body.Account ?? "", body.Plan ?? "free", body.Locked ?? false, body.HeartbeatSeconds ?? 30);
    }

    /// <summary>Prévient le site que ce PC se délie : son jeton est révoqué tout de suite.</summary>
    public async Task UnpairAsync(string serverUrl, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{serverUrl}/api/agent/unpair") { Content = JsonContent.Create(new { }) };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var res = await _http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode) throw new ServerException($"Erreur {(int)res.StatusCode}", res.StatusCode, null);
    }

    private static async Task<ServerBody> ReadAsync(HttpResponseMessage res, CancellationToken ct)
    {
        try
        {
            return await res.Content.ReadFromJsonAsync<ServerBody>(JsonOptions, ct) ?? new ServerBody();
        }
        catch (JsonException)
        {
            return new ServerBody { Error = $"Réponse inattendue du serveur ({(int)res.StatusCode})." };
        }
    }

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public void Dispose() => _http.Dispose();

    private sealed class ServerBody
    {
        public string? Error { get; set; }
        public string? Code { get; set; }
        public string? AgentId { get; set; }
        public string? Token { get; set; }
        public string? Account { get; set; }
        public string? Plan { get; set; }
        public bool? Locked { get; set; }
        [JsonPropertyName("heartbeatSeconds")] public int? HeartbeatSeconds { get; set; }
    }
}

internal sealed record PairResult(string AgentId, string Token, string Account, int HeartbeatSeconds);

internal sealed record HeartbeatResult(string Account, string Plan, bool Locked, int HeartbeatSeconds);

internal sealed class ServerException(string message, HttpStatusCode status, string? code) : Exception(message)
{
    public HttpStatusCode Status { get; } = status;
    public string? Code { get; } = code;
    public bool Unpaired => Status == HttpStatusCode.Unauthorized;
}
