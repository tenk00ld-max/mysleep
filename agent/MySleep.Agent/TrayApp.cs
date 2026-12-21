using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using Microsoft.Win32;
using MySleep.Agent.Remote;
using MySleep.Agent.Wake;
using MySleep.Core;

namespace MySleep.Agent;

/// <summary>
/// L'agent vit près de l'horloge. Une fois relié, il garde une connexion temps réel avec le site
/// (ou, à défaut, envoie un « battement de cœur » toutes les 30 secondes), prévient quand le PC
/// part en veille ou s'éteint, et accepte les sessions de bureau à distance ouvertes par le site
/// pour le compte propriétaire. Il n'exécute aucune commande Windows reçue de l'extérieur :
/// seuls les messages d'une liste fermée sont acceptés (voir MySleep.Core.LiveChannel).
/// </summary>
internal sealed class TrayApp : ApplicationContext, ILiveHandler
{
    private readonly AgentConfig _config = AgentConfig.Load();
    private readonly ServerClient _client = new();
    private readonly NotifyIcon _tray = new();
    private readonly ContextMenuStrip _menu = new();
    private readonly ToolStripMenuItem _status = new() { Enabled = false };
    private readonly ToolStripMenuItem _window = new("Ouvrir MySleep Agent") { Font = new Font(SystemFonts.MenuFont ?? Control.DefaultFont, FontStyle.Bold) };
    private readonly ToolStripMenuItem _open = new("Ouvrir le site MySleep");
    private readonly ToolStripMenuItem _pair = new("Relier ce PC…");
    private readonly ToolStripMenuItem _unpair = new("Délier ce PC");
    private readonly ToolStripMenuItem _accept = new("Accepter les connexions à distance") { CheckOnClick = true, Checked = true };
    private readonly ToolStripMenuItem _disconnect = new("Terminer la session à distance") { Visible = false };
    private readonly ToolStripMenuItem _kick = new("Expulser (bloque 10 minutes)") { Visible = false };
    private readonly ToolStripMenuItem _serviceMode = new("Écran de connexion et Ctrl+Alt+Suppr…") { Visible = false };
    private readonly ToolStripMenuItem _autostart = new("Lancer au démarrage de Windows") { CheckOnClick = true };
    private readonly ToolStripMenuItem _log = new("Ouvrir le journal");
    private readonly ToolStripMenuItem _update = new("Installer la mise à jour") { Visible = false };
    private readonly ToolStripMenuItem _quit = new("Quitter");
    private readonly CancellationTokenSource _stop = new();
    private readonly SynchronizationContext _ui;

    private readonly LiveChannel _live;
    private readonly SessionHost _sessions;
    private readonly WinServices _services;
    private readonly WakeHandler _wakeHandler;
    private SessionPanel? _banner;
    private AgentWindow? _agentWindow;
    private string? _viewer;
    private DateTime _sessionSince;
    private string _statusText = "";
    private string _statusLevel = "off";
    private CancellationTokenSource _wake = new();
    private bool _infoSent;
    private TimeSpan _interval = TimeSpan.FromSeconds(30);
    private bool _suspended;
    private Icon? _currentIcon;
    private readonly Updater _updater;
    private Version? _notifiedUpdate;
    private Action? _balloonAction;

    public TrayApp(bool startedByWindows)
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        Log.Cleanup();
        CoreLog.Sink = (level, msg) =>
        {
            if (level == "ERREUR") Log.Error(msg); else if (level == "ATTENTION") Log.Warn(msg); else Log.Info(msg);
        };
        _live = new LiveChannel(this, $"MySleepAgent/{AgentInfo.Version}");
        _services = new WinServices(systemMode: false, notify: msg => OnUi(() => Balloon(5000, "MySleep", msg, ToolTipIcon.Info)));
        _sessions = new SessionHost(_services, msg => _live.SendAsync(msg))
        {
            BlockFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MySleep", "blocage.txt"),
        };
        _sessions.ActiveChanged += viewer => OnUi(() => ShowSession(viewer));
        _sessions.Controls.Changed += () => OnUi(PushState);
        _live.Sessions = _sessions;
        _wakeHandler = new WakeHandler(msg => _live.SendAsync(msg), OnUi);

        _menu.Items.AddRange([
            _status,
            new ToolStripSeparator(),
            _window, _open, _pair, _unpair,
            new ToolStripSeparator(),
            _disconnect, _kick, _accept, _serviceMode,
            new ToolStripSeparator(),
            _update, _autostart, _log,
            new ToolStripSeparator(),
            _quit,
        ]);
        _window.Click += (_, _) => ShowMainWindow();
        _open.Click += (_, _) => OpenSite();
        _pair.Click += (_, _) => ShowPairForm();
        _unpair.Click += (_, _) => Unpair();
        _autostart.CheckedChanged += (_, _) => SafeAutostart(_autostart.Checked);
        _accept.CheckedChanged += (_, _) =>
        {
            _sessions.AcceptConnections = _accept.Checked;
            if (!_accept.Checked) _sessions.StopAll("refusée-sur-le-pc");
            Log.Info(_accept.Checked ? "Connexions à distance autorisées" : "Connexions à distance refusées depuis le menu");
            PushState();
        };
        _disconnect.Click += (_, _) => _sessions.StopAll("coupée-sur-le-pc");
        _kick.Click += (_, _) => _sessions.Kick();
        _serviceMode.Click += (_, _) => ToggleServiceMode();
        _log.Click += (_, _) => OpenPath(File.Exists(Log.CurrentFile) ? Log.CurrentFile : Log.Folder);
        _quit.Click += (_, _) => ExitThread();
        _menu.Opening += (_, _) => _autostart.Checked = Autostart.IsEnabled;

        _tray.ContextMenuStrip = _menu;
        _tray.Visible = true;
        _tray.MouseClick += (_, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            ShowMainWindow();
        };
        _tray.BalloonTipClicked += (_, _) =>
        {
            var action = _balloonAction;
            _balloonAction = null;
            if (action != null) action();
            else if (!_config.IsPaired) ShowPairForm();
        };
        _tray.BalloonTipClosed += (_, _) => _balloonAction = null;
        _update.Click += (_, _) => InstallUpdate();

        // Mises à jour : avec le service, il les installe tout seul ; sinon on prévient ici.
        _updater = new Updater(automatic: false, busy: () => _viewer != null);
        _updater.Changed += () => OnUi(OnUpdateChanged);

        SystemEvents.PowerModeChanged += OnPowerModeChanged;
        SystemEvents.SessionEnding += OnSessionEnding;

        RefreshMenu();
        AnnounceUpdated();
        if (_config.IsPaired)
        {
            SetStatus("Connexion au site…", PixelIcon.Gris);
        }
        else
        {
            SetStatus("Ce PC n'est pas encore relié", PixelIcon.Rose);
            if (startedByWindows)
                Balloon(8000, "MySleep", "Clique ici pour relier ce PC à ton compte.", ToolTipIcon.Info);
            else
                _ui.Post(_ => ShowPairForm(), null);
        }

        _ = Task.Run(() => HeartbeatLoopAsync(_stop.Token));
        _ = Task.Run(() => _live.RunAsync(_stop.Token));
    }

    // ---------- Battement de cœur ----------

    private async Task HeartbeatLoopAsync(CancellationToken stop)
    {
        var failures = 0;
        while (!stop.IsCancellationRequested)
        {
            var delay = _interval;
            // Le canal temps réel remplace les battements HTTP quand il est ouvert.
            if (Service.MySleepService.Manages())
            {
                // Le service MySleep a la connexion : l'agent ne fait qu'afficher l'état.
                if (_live.Connected) _live.Disconnect();
                OnUi(() => { RefreshMenu(); SetStatus("Géré par le service MySleep (écran de connexion inclus)", PixelIcon.Menthe); });
            }
            else if (_config.IsPaired && !_suspended && !_live.Connected)
            {
                try
                {
                    var r = await SendStateAsync("online", stop);
                    failures = 0;
                    _interval = TimeSpan.FromSeconds(Math.Clamp(r.HeartbeatSeconds, 10, 300));
                    delay = _interval;
                    OnUi(() =>
                    {
                        _config.Account = r.Account;
                        if (r.Locked)
                            SetStatus($"En pause : l'offre de {r.Account} permet moins de PC", PixelIcon.LuneOmbre);
                        else
                            SetStatus($"En ligne · relié à {r.Account}", PixelIcon.Menthe);
                    });
                }
                catch (ServerException ex) when (ex.Unpaired)
                {
                    OnUi(HandleUnpaired);
                }
                catch (Exception ex) when (!stop.IsCancellationRequested)
                {
                    failures++;
                    if (failures == 1 || failures % 20 == 0) Log.Warn($"Site injoignable : {ex.Message}");
                    OnUi(() => SetStatus("Site injoignable, nouvel essai bientôt", PixelIcon.Gris));
                    delay = TimeSpan.FromSeconds(Math.Min(15 * failures, 120));
                }
            }

            try
            {
                using var linked = CancellationTokenSource.CreateLinkedTokenSource(stop, _wake.Token);
                await Task.Delay(delay, linked.Token);
            }
            catch (OperationCanceledException)
            {
                if (_wake.IsCancellationRequested) _wake = new CancellationTokenSource();
            }
        }
    }

    private async Task<HeartbeatResult> SendStateAsync(string state, CancellationToken ct)
    {
        var token = _config.GetToken() ?? throw new InvalidOperationException("Jeton absent.");
        var info = _infoSent ? null : SystemInfo.Collect();
        var r = await _client.HeartbeatAsync(_config.ServerUrl, token, state, _config.MachineName, info, ct);
        _infoSent = true;
        return r;
    }

    // ---------- Canal temps réel (ILiveHandler) ----------

    (string Server, string Token)? ILiveHandler.Credentials()
    {
        if (!_config.IsPaired || _suspended || Service.MySleepService.Manages()) return null;
        var token = _config.GetToken();
        return token is null ? null : (_config.ServerUrl, token);
    }

    object ILiveHandler.HelloInfo() => SystemInfo.Collect();

    void ILiveHandler.OnWelcome(string? account, bool locked) => OnUi(() =>
    {
        if (account is not null) _config.Account = account;
        if (locked)
            SetStatus($"En pause : l'offre de {account} permet moins de PC", PixelIcon.LuneOmbre);
        else
            SetStatus($"En ligne (temps réel) · relié à {account}", PixelIcon.Menthe);
    });

    void ILiveHandler.OnUnpaired() => OnUi(HandleUnpaired);

    Task ILiveHandler.OnWakeMessageAsync(string type, JsonElement msg) => _wakeHandler.HandleAsync(type, msg);

    /// <summary>Bandeau visible sur le PC pendant toute la session à distance.</summary>
    private void ShowSession(string? viewer)
    {
        _banner?.Close();
        _banner = null;
        _disconnect.Visible = viewer is not null;
        _kick.Visible = viewer is not null;
        _viewer = viewer;
        _sessionSince = DateTime.UtcNow;
        if (viewer is null)
        {
            SetStatus($"En ligne (temps réel) · relié à {_config.Account}", PixelIcon.Menthe);
            return;
        }
        SetStatus($"Session à distance : {viewer}", PixelIcon.Or);
        // Panneau sur l'écran : couper souris/clavier, expulser, terminer (voir SessionPanel).
        _banner = new SessionPanel(viewer, _sessions.Controls, () => _sessions.Kick(), () => _sessions.StopAll("coupée-sur-le-pc"));
        _banner.Show();
        // Toujours prévenir la personne devant le PC (ex. le PC d'un ami) : son + notification Windows.
        System.Media.SystemSounds.Exclamation.Play();
        Balloon(10000, "Quelqu'un est connecté à ce PC",
            $"{viewer} vient d'ouvrir une session à distance. Le panneau MySleep permet de couper la souris, le clavier ou de l'expulser.",
            ToolTipIcon.Warning, ShowMainWindow);
        Log.Info($"Session à distance ouverte par {viewer}");
    }

    /// <summary>Le site ne reconnaît plus ce PC (oublié depuis la page Mes PC).</summary>
    private void HandleUnpaired()
    {
        if (!_config.IsPaired) return;
        Log.Warn("Le site ne reconnaît plus ce PC : il a été oublié depuis le site.");
        _config.Forget();
        RefreshMenu();
        SetStatus("Ce PC a été oublié depuis le site", PixelIcon.Rose);
        Balloon(8000, "MySleep", "Ce PC a été retiré de ton compte. Clique ici pour le relier à nouveau.", ToolTipIcon.Warning);
    }

    /// <summary>Annonce rapide (veille, extinction) : on n'attend pas plus de 3 secondes.</summary>
    private void SendFinalState(string state)
    {
        if (!_config.IsPaired) return;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            if (_live.Connected) _live.SendStateAsync(state, cts.Token).GetAwaiter().GetResult();
            else SendStateAsync(state, cts.Token).GetAwaiter().GetResult();
            Log.Info($"État envoyé au site : {state}");
        }
        catch (Exception ex)
        {
            Log.Warn($"Impossible d'annoncer « {state} » : {ex.Message}");
        }
    }

    private void WakeLoop() => _wake.Cancel();

    private void OnPowerModeChanged(object? sender, PowerModeChangedEventArgs e)
    {
        if (e.Mode == PowerModes.Suspend)
        {
            _suspended = true;
            Log.Info("Le PC part en veille");
            _sessions.StopAll("pc-en-veille");
            SendFinalState("sleeping");
        }
        else if (e.Mode == PowerModes.Resume)
        {
            _suspended = false;
            Log.Info("Le PC sort de veille");
            WakeLoop(); // le réseau Wi-Fi peut mettre quelques secondes : la boucle réessaie toute seule
        }
    }

    private void OnSessionEnding(object? sender, SessionEndingEventArgs e)
    {
        // Seulement à l'arrêt de Windows : une simple déconnexion de session n'éteint pas le PC.
        if (e.Reason != SessionEndReasons.SystemShutdown) return;
        Log.Info("Windows s'arrête");
        _suspended = true;
        SendFinalState("offline");
    }

    // ---------- Liaison ----------

    private PairForm? _pairForm;

    private void ShowPairForm()
    {
        if (AgentWindow.IsAvailable()) { ShowMainWindow(); return; }
        if (_pairForm is { IsDisposed: false })
        {
            _pairForm.Activate();
            return;
        }
        _pairForm = new PairForm(_config, PairAsync);
        _pairForm.FormClosed += (_, _) => _pairForm = null;
        _pairForm.Show();
        _pairForm.Activate();
    }

    /// <summary>Renvoie null si la liaison a réussi, sinon un message d'erreur à afficher.</summary>
    private async Task<string?> PairAsync(string server, string code, string name)
    {
        try
        {
            var r = await _client.PairAsync(server, code, name);
            _config.ServerUrl = server;
            _config.MachineName = name;
            _config.AgentId = r.AgentId;
            _config.SetToken(r.Token);
            _config.Account = r.Account;
            _config.Save();
            Log.Info($"PC relié au compte {r.Account} sur {server}");
            if (!Autostart.IsEnabled) SafeAutostart(true);
            // Service installé (option de l'installateur) : on lui confie la liaison (une fenêtre UAC s'affiche).
            if (Service.MySleepService.IsInstalled()) RunElevated("--use-service");
            RefreshMenu();
            SetStatus($"Relié à {r.Account}", PixelIcon.Menthe);
            Balloon(6000, "MySleep", $"Ce PC est relié au compte {r.Account}. Il apparaît maintenant sur le site.", ToolTipIcon.Info);
            WakeLoop();
            return null;
        }
        catch (ServerException ex)
        {
            Log.Warn($"Liaison refusée : {ex.Message}");
            return ex.Message;
        }
        catch (HttpRequestException ex)
        {
            Log.Warn($"Liaison impossible : {ex.Message}");
            return "Impossible de joindre le site. Vérifie l'adresse et ta connexion Internet.";
        }
        catch (TaskCanceledException)
        {
            return "Le site met trop de temps à répondre. S'il est hébergé gratuitement, il se réveille peut-être : réessaie dans 30 secondes.";
        }
    }

    private async void Unpair()
    {
        var answer = MessageBox.Show(
            "Délier ce PC ? Il sera retiré de ton compte : plus personne ne pourra s'y connecter tant qu'il n'est pas relié à nouveau.",
            "MySleep Agent", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
        if (answer != DialogResult.Yes) return;

        // 1. Plus aucune session, tout de suite.
        _sessions.StopAll("pc-oublié");
        // 2. Le site révoque le jeton (le PC disparaît du compte) : même un ancien jeton recopié ne sert plus à rien.
        var server = _config.ServerUrl;
        var token = _config.GetToken();
        var revoked = false;
        if (!string.IsNullOrEmpty(server) && token != null)
        {
            try
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                await _client.UnpairAsync(server, token, timeout.Token);
                revoked = true;
            }
            catch (Exception ex) { Log.Warn($"Le site n'a pas pu être prévenu du déliement : {ex.Message}"); }
        }
        // 3. On oublie la liaison ici et on coupe la connexion temps réel déjà ouverte.
        if (Service.MySleepService.Manages()) RunElevated("--leave-service");
        _config.Forget();
        _live.Disconnect();
        Log.Info(revoked ? "PC délié (jeton révoqué par le site)" : "PC délié localement (site injoignable)");
        RefreshMenu();
        SetStatus("Ce PC n'est pas relié", PixelIcon.Rose);
        PushState();
        if (!revoked)
            MessageBox.Show(
                "Ce PC ne se connecte plus au site, mais le site n'a pas pu être prévenu (pas d'Internet ?).\n\n" +
                "Pour être sûr, retire-le aussi depuis la page « Mes PC » du site.",
                "MySleep Agent", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    // ---------- Affichage ----------

    private void RefreshMenu()
    {
        _pair.Visible = !_config.IsPaired;
        _unpair.Visible = _config.IsPaired;
        _open.Enabled = !string.IsNullOrEmpty(_config.ServerUrl);
        _autostart.Checked = Autostart.IsEnabled;
        var installed = Service.MySleepService.IsInstalled();
        _serviceMode.Visible = installed && _config.IsPaired;
        _serviceMode.Text = Service.MySleepService.Manages()
            ? "Revenir au mode simple (sans écran de connexion)…"
            : "Activer l'écran de connexion et Ctrl+Alt+Suppr…";
    }

    private void ToggleServiceMode()
    {
        if (Service.MySleepService.Manages()) RunElevated("--leave-service");
        else RunElevated("--use-service");
        RefreshMenu();
        WakeLoop();
    }

    /// <summary>Relance l'agent avec les droits administrateur (Windows affiche sa fenêtre UAC).</summary>
    private static bool RunElevated(string argument)
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo(Environment.ProcessPath!, argument) { UseShellExecute = true, Verb = "runas" });
            p?.WaitForExit(60_000);
            return p?.ExitCode == 0;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            Log.Info("Droits administrateur refusés");
            return false;
        }
    }

    private void SetStatus(string text, Color dot)
    {
        _status.Text = text;
        _statusText = text.Split(" · ")[0];
        _statusLevel = dot == PixelIcon.Menthe ? "ok" : dot == PixelIcon.Or ? "busy" : dot == PixelIcon.Rose ? "warn" : "off";
        PushState();
        // L'infobulle Windows est limitée à 63 caractères.
        var tip = $"MySleep · {text}";
        _tray.Text = tip.Length > 63 ? tip[..62] + "…" : tip;
        var icon = PixelIcon.Create(dot);
        _tray.Icon = icon;
        _currentIcon?.Dispose();
        _currentIcon = icon;
    }

    private void OnUi(Action action) => _ui.Post(_ => action(), null);

    /// <summary>Notification près de l'horloge ; <paramref name="onClick"/> s'exécute si on clique dessus.</summary>
    private void Balloon(int ms, string title, string text, ToolTipIcon icon, Action? onClick = null)
    {
        _balloonAction = onClick;
        _tray.ShowBalloonTip(ms, title, text, icon);
    }

    // ---------- Mises à jour ----------

    private void OnUpdateChanged()
    {
        var update = _updater.Available;
        var auto = Service.MySleepService.Manages();
        _update.Visible = update != null && !auto;
        if (update != null) _update.Text = $"Installer la mise à jour {update.Version.ToString(3)}";
        if (update != null && !auto && _notifiedUpdate != update.Version)
        {
            _notifiedUpdate = update.Version;
            Balloon(15000, "Mise à jour de MySleep disponible",
                $"La version {update.Version.ToString(3)} est prête. Clique ici pour l'installer : tout se fait tout seul.",
                ToolTipIcon.Info, InstallUpdate);
        }
        PushState();
    }

    private void InstallUpdate()
    {
        if (_updater.Available is null) return;
        if (_viewer != null && MessageBox.Show(
                $"{_viewer} est connecté à ce PC. La mise à jour va couper la session (environ une minute).\n\nInstaller maintenant ?",
                "MySleep Agent", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
            return;
        _ = _updater.InstallAsync();
    }

    /// <summary>Premier lancement après une mise à jour : on le dit, simplement.</summary>
    private void AnnounceUpdated()
    {
        try
        {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MySleep", "version.txt");
            var previous = File.Exists(file) ? File.ReadAllText(file).Trim() : null;
            if (previous != AgentInfo.Version)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                File.WriteAllText(file, AgentInfo.Version);
                if (previous != null) Balloon(6000, "MySleep est à jour", $"Version {AgentInfo.Version} installée.", ToolTipIcon.Info);
            }
        }
        catch (Exception ex) { Log.Warn($"Version précédente illisible : {ex.Message}"); }
    }

    // ---------- Fenêtre de l'agent (WebView2) ----------

    private void ShowMainWindow()
    {
        if (!AgentWindow.IsAvailable())
        {
            // Moteur WebView2 absent : ancienne fenêtre de liaison, ou le site.
            Log.Warn("WebView2 absent : fenêtre simple");
            if (_config.IsPaired) OpenSite(); else ShowLegacyPairForm();
            return;
        }
        if (_agentWindow is { IsDisposed: false })
        {
            if (_agentWindow.WindowState == FormWindowState.Minimized) _agentWindow.WindowState = FormWindowState.Normal;
            _agentWindow.Activate();
            return;
        }
        _agentWindow = new AgentWindow(msg => OnUi(() => OnUiCommand(msg)));
        _agentWindow.FormClosed += (_, _) => _agentWindow = null;
        _agentWindow.Show();
        _agentWindow.Activate();
    }

    private void ShowLegacyPairForm()
    {
        if (_pairForm is { IsDisposed: false }) { _pairForm.Activate(); return; }
        _pairForm = new PairForm(_config, PairAsync);
        _pairForm.FormClosed += (_, _) => _pairForm = null;
        _pairForm.Show();
        _pairForm.Activate();
    }

    /// <summary>État affiché par la fenêtre. Ne contient aucun secret (pas de jeton).</summary>
    private object BuildState()
    {
        var blocked = _sessions.BlockedUntil;
        return new
        {
            version = AgentInfo.Version,
            paired = _config.IsPaired,
            account = _config.Account,
            server = string.IsNullOrEmpty(_config.ServerUrl) ? AgentConfig.DefaultServer : _config.ServerUrl,
            machineName = _config.MachineName,
            os = AgentInfo.OsDescription,
            statusText = _statusText,
            statusLevel = _statusLevel,
            live = _live.Connected,
            accept = _accept.Checked,
            autostart = Autostart.IsEnabled,
            serviceInstalled = Service.MySleepService.IsInstalled() && _config.IsPaired,
            serviceActive = Service.MySleepService.Manages(),
            autoUpdates = Service.MySleepService.Manages(),
            update = _updater?.Available is { } up ? new
            {
                version = up.Version.ToString(3),
                status = _updater!.Status,
                auto = Service.MySleepService.Manages(),
            } : null,
            blockedUntil = blocked is { } b ? new DateTimeOffset(b).ToUnixTimeMilliseconds() : (long?)null,
            session = _viewer is null ? null : new
            {
                viewer = _viewer,
                since = new DateTimeOffset(_sessionSince).ToUnixTimeMilliseconds(),
                mouse = _sessions.Controls.Mouse,
                keyboard = _sessions.Controls.Keyboard,
            },
        };
    }

    private void PushState()
    {
        if (_agentWindow is { IsDisposed: false } w) w.Post(new { type = "state", state = BuildState() });
    }

    /// <summary>Commandes de la fenêtre : liste fermée, tout le reste est ignoré.</summary>
    private async void OnUiCommand(JsonElement m)
    {
        var cmd = m.TryGetProperty("cmd", out var c) ? c.GetString() : null;
        bool Flag(string name) => m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
        bool Has(string name) => m.TryGetProperty(name, out var v) && v.ValueKind is JsonValueKind.True or JsonValueKind.False;
        string Str(string name) => m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        switch (cmd)
        {
            case "ready": PushState(); break;
            case "pair":
            {
                var serverInput = Str("server");
                if (string.IsNullOrWhiteSpace(serverInput) || serverInput.Trim() == "https://") serverInput = AgentConfig.DefaultServer;
                string? error = null;
                if (!AgentConfig.TryNormalizeServer(serverInput, out var server, out var problem)) error = problem;
                var code = new string(Str("code").Where(char.IsLetterOrDigit).ToArray());
                if (error is null && code.Length != 8) error = "Le code fait 8 caractères, par exemple ABCD-2345.";
                if (error is null)
                {
                    var name = Str("name").Trim();
                    if (name.Length == 0) name = Environment.MachineName;
                    if (name.Length > 40) name = name[..40];
                    error = await PairAsync(server, code, name);
                }
                _agentWindow?.Post(new { type = "pair-result", error });
                PushState();
                break;
            }
            case "open-site": OpenSite(); break;
            case "open-log": OpenPath(File.Exists(Log.CurrentFile) ? Log.CurrentFile : Log.Folder); break;
            case "unpair": Unpair(); break;
            case "set-accept": if (Has("value")) _accept.Checked = Flag("value"); break;
            case "set-autostart": if (Has("value")) { SafeAutostart(Flag("value")); PushState(); } break;
            case "set-service":
                if (Has("value") && Flag("value") != Service.MySleepService.Manages()) ToggleServiceMode();
                PushState();
                break;
            case "perm":
                if (_viewer is null) break;
                if (Has("mouse")) _sessions.Controls.Mouse = Flag("mouse");
                if (Has("keyboard")) _sessions.Controls.Keyboard = Flag("keyboard");
                break;
            case "kick": _sessions.Kick(); PushState(); break;
            case "end-session": _sessions.StopAll("coupée-sur-le-pc"); break;
            case "unblock": _sessions.Unblock(); PushState(); break;
            case "install-update": InstallUpdate(); break;
        }
    }

    private void OpenSite()
    {
        if (string.IsNullOrEmpty(_config.ServerUrl)) { ShowPairForm(); return; }
        OpenPath($"{_config.ServerUrl}/app/dashboard.html");
    }

    private static void OpenPath(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception ex) { Log.Error($"Ouverture impossible : {target}", ex); }
    }

    private static void SafeAutostart(bool enabled)
    {
        try { if (enabled != Autostart.IsEnabled) Autostart.Set(enabled); }
        catch (Exception ex) { Log.Error("Réglage du démarrage automatique impossible", ex); }
    }

    protected override void ExitThreadCore()
    {
        SystemEvents.PowerModeChanged -= OnPowerModeChanged;
        SystemEvents.SessionEnding -= OnSessionEnding;
        _sessions.StopAll("agent-fermé");
        _stop.Cancel();
        _updater.Dispose();
        _services.Dispose();
        _tray.Visible = false;
        _tray.Dispose();
        _menu.Dispose();
        _client.Dispose();
        _currentIcon?.Dispose();
        base.ExitThreadCore();
    }
}
