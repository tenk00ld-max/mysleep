using System.Diagnostics;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using MySleep.Core;

namespace MySleep.Agent.Service;

/// <summary>
/// Côté service : chaque session à distance est confiée à un « assistant » (ce même programme,
/// lancé avec --system-helper sous le compte SYSTEM dans la session affichée à l'écran).
/// Seul l'assistant peut voir l'écran de connexion et les fenêtres UAC.
/// Les deux processus se parlent par un tube nommé accessible uniquement à SYSTEM.
/// </summary>
internal sealed class HelperBridge(Func<object, Task> send) : ISessionRouter
{
    // Messages que l'assistant a le droit de faire remonter vers le site (liste fermée).
    private static readonly HashSet<string> Upstream = ["rtc-offer", "rtc-ice", "session-ended", "session-connected"];

    private NamedPipeServerStream? _pipe;
    private StreamWriter? _writer;
    private Process? _helper;
    private string? _sessionId;

    /// <summary>Une session à distance est en cours (les mises à jour attendent qu'elle finisse).</summary>
    public bool Busy => _sessionId != null;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public async Task HandleAsync(string type, JsonElement msg)
    {
        await _gate.WaitAsync();
        try
        {
            if (type == "session-start")
            {
                _sessionId = msg.GetProperty("sessionId").GetString();
                if (!await EnsureHelperAsync())
                {
                    await send(new { type = "session-ended", sessionId = _sessionId, reason = "erreur-agent" });
                    return;
                }
            }
            if (_writer is null) return;
            await _writer.WriteLineAsync(msg.GetRawText());
            await _writer.FlushAsync();
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Assistant : {ex.Message}");
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<bool> EnsureHelperAsync()
    {
        if (_helper is { HasExited: false } && _pipe is { IsConnected: true }) return true;
        Close();
        var session = WinProcess.WTSGetActiveConsoleSessionId();
        if (session == 0xFFFFFFFF)
        {
            CoreLog.Warn("Aucune session affichée à l'écran (écran en transition)");
            return false;
        }
        var name = $"MySleep-{Guid.NewGuid():N}";
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        _pipe = NamedPipeServerStreamAcl.Create(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, security);
        var pid = WinProcess.StartSystemProcessInSession(session, $"--system-helper {name}");
        _helper = Process.GetProcessById(pid);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await _pipe.WaitForConnectionAsync(timeout.Token);
        _writer = new StreamWriter(_pipe, new UTF8Encoding(false)) { AutoFlush = false };
        var reader = new StreamReader(_pipe, Encoding.UTF8);
        _ = Task.Run(() => ReadLoopAsync(reader, _helper));
        CoreLog.Info($"Assistant lancé dans la session {session}");
        return true;
    }

    private async Task ReadLoopAsync(StreamReader reader, Process helper)
    {
        try
        {
            string? line;
            while ((line = await reader.ReadLineAsync()) != null)
            {
                if (line.Length > 64 * 1024) continue;
                using var doc = JsonDocument.Parse(line);
                var type = doc.RootElement.TryGetProperty("type", out var t) ? t.GetString() : null;
                if (type is null || !Upstream.Contains(type)) continue;
                if (type == "session-ended") _sessionId = null;
                await send(doc.RootElement.Clone());
            }
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"Tube de l'assistant : {ex.Message}");
        }
        // L'assistant s'est arrêté : la session en cours ne peut pas continuer.
        if (_helper == helper && _sessionId != null)
        {
            await send(new { type = "session-ended", sessionId = _sessionId, reason = "erreur-agent" });
            _sessionId = null;
        }
    }

    public void StopAll(string reason)
    {
        var id = _sessionId;
        if (id != null && _writer != null)
        {
            try
            {
                _writer.WriteLine(JsonSerializer.Serialize(new { type = "session-end", sessionId = id, reason }));
                _writer.Flush();
            }
            catch { /* assistant déjà parti */ }
        }
    }

    private void Close()
    {
        try { _writer?.Dispose(); } catch { /* rien */ }
        try { _pipe?.Dispose(); } catch { /* rien */ }
        try { if (_helper is { HasExited: false }) _helper.Kill(); } catch { /* rien */ }
        _writer = null;
        _pipe = null;
        _helper = null;
    }

    public void Dispose()
    {
        StopAll("agent-fermé");
        Close();
    }
}
