using System.Diagnostics;
using System.Drawing;
using Microsoft.Win32;

namespace MySleep.Agent;

/// <summary>
/// L'agent vit près de l'horloge. Une fois relié, il envoie toutes les 30 secondes un
/// « battement de cœur » au site pour dire que le PC est allumé, et prévient quand le
/// PC part en veille ou s'éteint. Il n'exécute aucune commande reçue de l'extérieur.
/// </summary>
internal sealed class TrayApp : ApplicationContext
{
    private readonly AgentConfig _config = AgentConfig.Load();
    private readonly ServerClient _client = new();
    private readonly NotifyIcon _tray = new();
    private readonly ContextMenuStrip _menu = new();
    private readonly ToolStripMenuItem _status = new() { Enabled = false };
    private readonly ToolStripMenuItem _open = new("Ouvrir MySleep");
    private readonly ToolStripMenuItem _pair = new("Relier ce PC…");
    private readonly ToolStripMenuItem _unpair = new("Délier ce PC");
    private readonly ToolStripMenuItem _autostart = new("Lancer au démarrage de Windows") { CheckOnClick = true };
    private readonly ToolStripMenuItem _log = new("Ouvrir le journal");
    private readonly ToolStripMenuItem _quit = new("Quitter");
    private readonly CancellationTokenSource _stop = new();
    private readonly SynchronizationContext _ui;

    private readonly LiveChannel _live;
    private CancellationTokenSource _wake = new();
    private bool _infoSent;
    private TimeSpan _interval = TimeSpan.FromSeconds(30);
    private bool _suspended;
    private Icon? _currentIcon;

    public TrayApp(bool startedByWindows)
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        Log.Cleanup();
        _live = new LiveChannel(() => _config, OnLiveStatus, () => OnUi(HandleUnpaired));

        _menu.Items.AddRange([
            _status,
            new ToolStripSeparator(),
            _open, _pair, _unpair,
            new ToolStripSeparator(),
            _autostart, _log,
            new ToolStripSeparator(),
            _quit,
        ]);
        _open.Click += (_, _) => OpenSite();
        _pair.Click += (_, _) => ShowPairForm();
        _unpair.Click += (_, _) => Unpair();
        _autostart.CheckedChanged += (_, _) => SafeAutostart(_autostart.Checked);
        _log.Click += (_, _) => OpenPath(File.Exists(Log.CurrentFile) ? Log.CurrentFile : Log.Folder);
        _quit.Click += (_, _) => ExitThread();
        _menu.Opening += (_, _) => _autostart.Checked = Autostart.IsEnabled;

        _tray.ContextMenuStrip = _menu;
        _tray.Visible = true;
        _tray.MouseClick += (_, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            if (_config.IsPaired) OpenSite(); else ShowPairForm();
        };
        _tray.BalloonTipClicked += (_, _) => { if (!_config.IsPaired) ShowPairForm(); };

        SystemEvents.PowerModeChanged += OnPowerModeChanged;
        SystemEvents.SessionEnding += OnSessionEnding;

        RefreshMenu();
        if (_config.IsPaired)
        {
            SetStatus("Connexion au site…", PixelIcon.Gris);
        }
        else
        {
            SetStatus("Ce PC n'est pas encore relié", PixelIcon.Rose);
            if (startedByWindows)
                _tray.ShowBalloonTip(8000, "MySleep", "Clique ici pour relier ce PC à ton compte.", ToolTipIcon.Info);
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
            if (_config.IsPaired && !_suspended && !_live.Connected)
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

    private void OnLiveStatus(string status, string? account) => OnUi(() =>
    {
        if (account is not null) _config.Account = account;
        if (status == "locked")
            SetStatus($"En pause : l'offre de {account} permet moins de PC", PixelIcon.LuneOmbre);
        else
            SetStatus($"En ligne (temps réel) · relié à {account}", PixelIcon.Menthe);
    });

    /// <summary>Le site ne reconnaît plus ce PC (oublié depuis la page Mes PC).</summary>
    private void HandleUnpaired()
    {
        if (!_config.IsPaired) return;
        Log.Warn("Le site ne reconnaît plus ce PC : il a été oublié depuis le site.");
        _config.Forget();
        RefreshMenu();
        SetStatus("Ce PC a été oublié depuis le site", PixelIcon.Rose);
        _tray.ShowBalloonTip(8000, "MySleep", "Ce PC a été retiré de ton compte. Clique ici pour le relier à nouveau.", ToolTipIcon.Warning);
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
            RefreshMenu();
            SetStatus($"Relié à {r.Account}", PixelIcon.Menthe);
            _tray.ShowBalloonTip(6000, "MySleep", $"Ce PC est relié au compte {r.Account}. Il apparaît maintenant sur le site.", ToolTipIcon.Info);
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

    private void Unpair()
    {
        var answer = MessageBox.Show(
            "Délier ce PC ? Il n'enverra plus son état au site. Pense aussi à l'oublier depuis la page Mes PC.",
            "MySleep Agent", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
        if (answer != DialogResult.Yes) return;
        _config.Forget();
        Log.Info("PC délié localement");
        RefreshMenu();
        SetStatus("Ce PC n'est pas relié", PixelIcon.Rose);
    }

    // ---------- Affichage ----------

    private void RefreshMenu()
    {
        _pair.Visible = !_config.IsPaired;
        _unpair.Visible = _config.IsPaired;
        _open.Enabled = !string.IsNullOrEmpty(_config.ServerUrl);
        _autostart.Checked = Autostart.IsEnabled;
    }

    private void SetStatus(string text, Color dot)
    {
        _status.Text = text;
        // L'infobulle Windows est limitée à 63 caractères.
        var tip = $"MySleep · {text}";
        _tray.Text = tip.Length > 63 ? tip[..62] + "…" : tip;
        var icon = PixelIcon.Create(dot);
        _tray.Icon = icon;
        _currentIcon?.Dispose();
        _currentIcon = icon;
    }

    private void OnUi(Action action) => _ui.Post(_ => action(), null);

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
        _stop.Cancel();
        _tray.Visible = false;
        _tray.Dispose();
        _menu.Dispose();
        _client.Dispose();
        _currentIcon?.Dispose();
        base.ExitThreadCore();
    }
}
