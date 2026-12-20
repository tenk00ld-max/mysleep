using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using MySleep.Core;

namespace MySleep.Agent;

/// <summary>
/// Mises à jour de l'agent (voir MySleep.Core.UpdateChecker pour les vérifications de sécurité).
///
/// • Service Windows (compte SYSTEM) : installation automatique et silencieuse, jamais pendant une session.
/// • Agent seul dans la barre des tâches : il prévient (notification + fenêtre) ; un clic sur « Installer »
///   suffit. Windows demande alors une seule fois l'accord administrateur (UAC), puis tout se fait seul et
///   l'agent se relance.
/// </summary>
internal sealed class Updater : IDisposable
{
    private static readonly TimeSpan FirstCheck = TimeSpan.FromSeconds(90);
    private static readonly TimeSpan Every = TimeSpan.FromHours(6);
    private static readonly TimeSpan RetryWhenBusy = TimeSpan.FromMinutes(5);

    private readonly bool _automatic;
    private readonly Func<bool> _busy;
    private readonly HttpClient _http;
    private readonly UpdateChecker _checker;
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _installing = new(1, 1);
    private FileStream? _lockedSetup;

    /// <summary>Mise à jour trouvée (null : à jour ou pas encore vérifié).</summary>
    public AgentUpdate? Available { get; private set; }

    /// <summary>Où en est l'installation, en clair (null : rien en cours).</summary>
    public string? Status { get; private set; }

    /// <summary>Appelé à chaque changement (depuis un fil quelconque).</summary>
    public event Action? Changed;

    public Updater(bool automatic, Func<bool> busy)
    {
        _automatic = automatic;
        _busy = busy;
        _http = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"MySleepAgent/{AgentInfo.Version}");
        _checker = new UpdateChecker(_http, Version.Parse(AgentInfo.Version));
        _ = Task.Run(LoopAsync);
    }

    private async Task LoopAsync()
    {
        var wait = FirstCheck;
        while (!_stop.IsCancellationRequested)
        {
            try { await Task.Delay(wait, _stop.Token); } catch (OperationCanceledException) { return; }
            wait = Every;
            try
            {
                var found = await _checker.CheckAsync(_stop.Token);
                if (found?.Version != Available?.Version)
                {
                    Available = found;
                    if (found != null) Log.Info($"Mise à jour de l'agent disponible : {found.Version}");
                    Changed?.Invoke();
                }
                if (found != null && _automatic)
                {
                    if (_busy()) { wait = RetryWhenBusy; continue; } // jamais pendant une session
                    await InstallAsync();
                }
            }
            catch (OperationCanceledException) { return; }
            catch (Exception ex)
            {
                // Pas d'Internet, GitHub indisponible… on retentera plus tard, sans déranger.
                Log.Warn($"Vérification des mises à jour impossible : {ex.Message}");
                wait = TimeSpan.FromMinutes(30);
            }
        }
    }

    /// <summary>Télécharge, vérifie et lance l'installateur. L'installateur ferme puis relance l'agent.</summary>
    public async Task InstallAsync()
    {
        var update = Available;
        if (update is null || !await _installing.WaitAsync(0)) return;
        try
        {
            SetStatus("Téléchargement de la mise à jour…");
            var progress = new Progress<int>(p => SetStatus($"Téléchargement de la mise à jour… {p} %"));
            _lockedSetup?.Dispose();
            _lockedSetup = await _checker.DownloadAsync(update, PrepareFolder(), progress, _stop.Token);
            var path = _lockedSetup.Name;
            Log.Info($"Mise à jour {update.Version} téléchargée et vérifiée (SHA-256) : installation");
            SetStatus("Installation de la mise à jour…");

            // /VERYSILENT : aucune fenêtre d'installation. /RELAUNCH : l'installateur relance l'agent à la fin.
            var args = $"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /RELAUNCH={(_automatic ? "service" : "user")}";
            using var setup = Process.Start(new ProcessStartInfo(path, args)
            {
                // Agent seul : l'installateur demande lui-même l'accord administrateur (UAC) et garde en
                // mémoire l'utilisateur d'origine pour relancer l'agent sous son compte.
                UseShellExecute = !_automatic,
                WorkingDirectory = Path.GetDirectoryName(path)!,
            }) ?? throw new InvalidOperationException("installateur non lancé");

            // En cas de succès, l'installateur ferme cet agent avant d'avoir fini. S'il se termine et que
            // nous sommes toujours là, l'installation a été annulée (UAC refusé) ou a échoué.
            await setup.WaitForExitAsync(_stop.Token);
            var code = setup.ExitCode;
            Log.Warn($"Mise à jour {update.Version} non installée (code {code})");
            SetStatus(code is 2 or 5 or 1223 || !_automatic
                ? "Mise à jour annulée. Tu peux réessayer quand tu veux."
                : $"La mise à jour a échoué (code {code}). Nouvel essai plus tard.");
        }
        catch (OperationCanceledException) { }
        catch (System.ComponentModel.Win32Exception ex) when (ex.NativeErrorCode == 1223)
        {
            SetStatus("Mise à jour annulée. Tu peux réessayer quand tu veux.");
        }
        catch (Exception ex)
        {
            Log.Error("Mise à jour impossible", ex);
            SetStatus($"Mise à jour impossible : {ex.Message}");
        }
        finally
        {
            _lockedSetup?.Dispose();
            _lockedSetup = null;
            _installing.Release();
        }
    }

    private void SetStatus(string? text)
    {
        Status = text;
        Changed?.Invoke();
    }

    /// <summary>
    /// Dossier du téléchargement. En SYSTEM : %ProgramData%\MySleep\updates, réservé à SYSTEM et aux
    /// administrateurs (un utilisateur ordinaire ne doit pas pouvoir y glisser un autre programme).
    /// </summary>
    private string PrepareFolder()
    {
        if (!_automatic)
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MySleep", "updates");

        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MySleep", "updates");
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
        {
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        }
        var dir = new DirectoryInfo(folder);
        if (!dir.Exists) dir.Create(security);
        else dir.SetAccessControl(security);
        return folder;
    }

    public void Dispose()
    {
        _stop.Cancel();
        _http.Dispose();
    }
}
