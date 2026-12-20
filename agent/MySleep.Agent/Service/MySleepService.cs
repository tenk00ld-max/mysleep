using System.Diagnostics;
using System.ServiceProcess;
using System.Text.Json;
using MySleep.Agent.Wake;
using MySleep.Core;

namespace MySleep.Agent.Service;

/// <summary>
/// Service Windows « MySleep » (optionnel, installé par l'installateur) : démarre avant toute
/// session, garde la connexion temps réel même sur l'écran de connexion, et confie les sessions
/// à distance à l'assistant SYSTEM. Mêmes règles que l'agent : liste fermée de messages.
/// </summary>
internal sealed class MySleepService : ServiceBase, ILiveHandler
{
    public const string Name = "MySleepAgent";

    private readonly CancellationTokenSource _stop = new();
    private LiveChannel? _live;
    private HelperBridge? _bridge;
    private WakeHandler? _wake;
    private MachineConfig? _config;
    private volatile bool _suspended;
    private Updater? _updater;

    public MySleepService()
    {
        ServiceName = Name;
        CanHandlePowerEvent = true;
        CanShutdown = true;
    }

    protected override void OnStart(string[] args)
    {
        Log.Info($"Service MySleep {AgentInfo.Version} démarré");
        CoreLog.Sink = (level, msg) => { if (level == "ERREUR") Log.Error(msg); else if (level == "ATTENTION") Log.Warn(msg); else Log.Info(msg); };
        _live = new LiveChannel(this, $"MySleepAgent/{AgentInfo.Version}");
        _bridge = new HelperBridge(msg => _live.SendAsync(msg));
        _live.Sessions = _bridge;
        _wake = new WakeHandler(msg => _live.SendAsync(msg), action => Task.Run(action), systemTask: true);
        _ = Task.Run(() => _live.RunAsync(_stop.Token));
        // Mises à jour automatiques et silencieuses, quand le service gère les sessions (sinon c'est l'agent
        // de la barre des tâches qui propose la mise à jour à l'utilisateur).
        if (Manages()) _updater = new Updater(automatic: true, busy: () => _bridge?.Busy == true);
    }

    (string Server, string Token)? ILiveHandler.Credentials()
    {
        if (_suspended) return null;
        _config = MachineConfig.Load(); // relu à chaque connexion : la liaison peut arriver après le démarrage
        if (_config is not { IsPaired: true }) return null;
        var token = _config.GetToken();
        return token is null ? null : (_config.ServerUrl, token);
    }

    object ILiveHandler.HelloInfo() => SystemInfo.Collect();

    void ILiveHandler.OnWelcome(string? account, bool locked) =>
        Log.Info($"Service relié à {account}{(locked ? " (en pause : offre dépassée)" : "")}");

    void ILiveHandler.OnUnpaired()
    {
        Log.Warn("Le site ne reconnaît plus ce PC : liaison du service effacée");
        MachineConfig.Delete();
    }

    Task ILiveHandler.OnWakeMessageAsync(string type, JsonElement msg) => _wake!.HandleAsync(type, msg);

    protected override bool OnPowerEvent(PowerBroadcastStatus status)
    {
        if (status == PowerBroadcastStatus.Suspend)
        {
            _bridge?.StopAll("pc-en-veille");
            SendFinal("sleeping");
            _suspended = true;
        }
        else if (status is PowerBroadcastStatus.ResumeAutomatic or PowerBroadcastStatus.ResumeSuspend)
        {
            _suspended = false;
        }
        return true;
    }

    protected override void OnShutdown()
    {
        _bridge?.StopAll("pc-éteint");
        SendFinal("offline");
        _stop.Cancel();
    }

    protected override void OnStop()
    {
        _updater?.Dispose();
        _bridge?.Dispose();
        _stop.Cancel();
        Log.Info("Service MySleep arrêté");
    }

    private void SendFinal(string state)
    {
        try
        {
            if (_live is { Connected: true }) _live.SendStateAsync(state, new CancellationTokenSource(3000).Token).GetAwaiter().GetResult();
        }
        catch (Exception ex) { Log.Warn($"Impossible d'annoncer « {state} » : {ex.Message}"); }
    }

    // ---------- Commandes d'administration (lancées par l'installateur ou par l'agent avec l'UAC) ----------

    public static bool IsInstalled()
    {
        try { return ServiceController.GetServices().Any(s => s.ServiceName == Name); }
        catch { return false; }
    }

    /// <summary>Le service est installé ET relié : l'agent de la barre des tâches lui laisse la connexion.</summary>
    public static bool Manages() => IsInstalled() && MachineConfig.Exists;

    public static void Restart()
    {
        using var sc = new ServiceController(Name);
        if (sc.Status != ServiceControllerStatus.Stopped)
        {
            sc.Stop();
            sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(15));
        }
        sc.Start();
    }

    /// <summary>--install-service : enregistre le service (démarrage automatique, redémarre s'il plante).</summary>
    public static int Install()
    {
        var exe = Environment.ProcessPath!;
        Sc($"create {Name} binPath= \"\\\"{exe}\\\" --service\" start= auto DisplayName= \"MySleep\"");
        Sc($"description {Name} \"MySleep : bureau à distance et réveil. Permet l'écran de connexion, l'UAC et Ctrl+Alt+Suppr.\"");
        Sc($"failure {Name} reset= 86400 actions= restart/5000/restart/30000/restart/60000");
        Sc($"start {Name}", ignoreErrors: true);
        return 0;
    }

    /// <summary>--uninstall-service</summary>
    public static int Uninstall()
    {
        Sc($"stop {Name}", ignoreErrors: true);
        Sc($"delete {Name}", ignoreErrors: true);
        return 0;
    }

    private static void Sc(string args, bool ignoreErrors = false)
    {
        var psi = new ProcessStartInfo("sc.exe", args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        using var p = Process.Start(psi)!;
        var output = p.StandardOutput.ReadToEnd();
        p.WaitForExit(15000);
        if (p.ExitCode != 0 && !ignoreErrors) throw new InvalidOperationException($"sc {args.Split(' ')[0]} : {output.Trim()}");
    }

    /// <summary>
    /// --use-service (avec les droits administrateur) : confie la liaison de CE compte Windows au service.
    /// Le jeton est relu ici (même utilisateur), puis rechiffré pour la machine dans %ProgramData%.
    /// </summary>
    public static int AdoptUserPairing()
    {
        var user = AgentConfig.Load();
        var token = user.GetToken();
        if (!user.IsPaired || token is null)
        {
            MessageBox.Show("Relie d'abord ce PC à ton compte depuis l'agent MySleep.", "MySleep", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 2;
        }
        var config = new MachineConfig
        {
            ServerUrl = user.ServerUrl, AgentId = user.AgentId, Account = user.Account, MachineName = user.MachineName,
        };
        config.SetToken(token);
        config.Save();
        Restart();
        Log.Info("Liaison confiée au service MySleep");
        return 0;
    }

    /// <summary>--leave-service : le service oublie la liaison (l'agent de la barre des tâches reprend la main).</summary>
    public static int Release()
    {
        MachineConfig.Delete();
        try { Restart(); } catch (Exception ex) { Log.Warn(ex.Message); }
        return 0;
    }
}
