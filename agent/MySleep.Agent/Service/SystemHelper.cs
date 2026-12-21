using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using MySleep.Agent.Remote;
using MySleep.Core;

namespace MySleep.Agent.Service;

/// <summary>
/// Assistant lancé par le service (--system-helper) : compte SYSTEM, dans la session affichée.
/// Il fait tourner la session WebRTC (capture, son, souris, clavier) et suit le bureau actif :
/// écran de connexion, écran verrouillé, fenêtres UAC. Il ne parle qu'au service, par le tube.
/// </summary>
internal static class SystemHelper
{
    public static void Run(string pipeName)
    {
        Log.Info("Assistant SYSTEM démarré");
        CoreLog.Sink = (level, msg) => { if (level == "ERREUR") Log.Error(msg); else if (level == "ATTENTION") Log.Warn(msg); else Log.Info(msg); };
        using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
        pipe.Connect(10_000);
        var writer = new StreamWriter(pipe, new UTF8Encoding(false));
        var writeLock = new SemaphoreSlim(1, 1);
        async Task Send(object msg)
        {
            await writeLock.WaitAsync();
            try { await writer.WriteLineAsync(JsonSerializer.Serialize(msg)); await writer.FlushAsync(); }
            finally { writeLock.Release(); }
        }

        // Le dossier Téléchargements est celui de la personne connectée (s'il y en a une).
        WinProcess.WTSQueryUserToken(WinProcess.WTSGetActiveConsoleSessionId(), out var userToken);

        var ui = new WindowsFormsSynchronizationContext();
        SessionPanel? banner = null;
        SessionHost? host = null;
        var services = new WinServices(systemMode: true, notify: msg => Log.Info(msg), userToken);
        host = new SessionHost(services, Send)
        {
            // Le blocage après une expulsion survit à l'arrêt de l'assistant (relancé à chaque session).
            BlockFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MySleep", "blocage.txt"),
        };
        host.ActiveChanged += viewer => ui.Post(_ =>
        {
            banner?.Close();
            banner = null;
            if (viewer is null)
            {
                // Plus de session : l'assistant s'arrête (sauf si une nouvelle vient d'arriver).
                _ = Task.Delay(3000).ContinueWith(_ => ui.Post(__ => { if (!host!.Busy) Application.ExitThread(); }, null));
                return;
            }
            try
            {
                banner = new SessionPanel(viewer, host.Controls, () => host.Kick(), () => host.StopAll("coupée-sur-le-pc"));
                banner.Show();
                // Prévenir la personne devant le PC : son + notification Windows (en plus du panneau).
                System.Media.SystemSounds.Exclamation.Play();
                var note = new NotifyIcon { Icon = SystemIcons.Information, Visible = true, Text = "MySleep" };
                note.ShowBalloonTip(10000, "Quelqu'un est connecté à ce PC",
                    $"{viewer} vient d'ouvrir une session à distance. Le panneau MySleep permet de couper la souris, le clavier ou de l'expulser.",
                    ToolTipIcon.Warning);
                _ = Task.Delay(15000).ContinueWith(_ => ui.Post(__ => { note.Visible = false; note.Dispose(); }, null));
                Log.Info($"Session à distance ouverte par {viewer}");
            }
            catch (Exception ex) { Log.Warn($"Bandeau impossible : {ex.Message}"); }
        }, null);

        _ = Task.Run(async () =>
        {
            var reader = new StreamReader(pipe, Encoding.UTF8);
            try
            {
                string? line;
                while ((line = await reader.ReadLineAsync()) != null)
                {
                    using var doc = JsonDocument.Parse(line);
                    var type = doc.RootElement.GetProperty("type").GetString() ?? "";
                    if (LiveChannel.SessionMessages.Contains(type)) await host.HandleAsync(type, doc.RootElement.Clone());
                }
            }
            catch (Exception ex) { Log.Warn($"Assistant : {ex.Message}"); }
            host.StopAll("canal-coupé");
            ui.Post(_ => Application.ExitThread(), null);
        });

        SynchronizationContext.SetSynchronizationContext(ui);
        Application.Run();
        services.Dispose();
        if (userToken != 0) WinProcess.CloseHandle(userToken);
        Log.Info("Assistant SYSTEM arrêté");
    }
}
