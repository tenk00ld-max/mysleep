namespace MySleep.Agent;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        // Lancé par une tâche « réveil programmé » : le PC est réveillé, l'agent déjà en route se reconnecte seul.
        if (args.Contains("--woken")) return;

        // Mode service et commandes d'administration (installateur, ou agent via l'UAC).
        try
        {
            switch (args.FirstOrDefault())
            {
                case "--service":
                    System.ServiceProcess.ServiceBase.Run(new Service.MySleepService());
                    return;
                case "--system-helper" when args.Length > 1:
                    Service.SystemHelper.Run(args[1]);
                    return;
                case "--install-service": Environment.ExitCode = Service.MySleepService.Install(); return;
                case "--uninstall-service": Environment.ExitCode = Service.MySleepService.Uninstall(); return;
                case "--use-service": Environment.ExitCode = Service.MySleepService.AdoptUserPairing(); return;
                case "--leave-service": Environment.ExitCode = Service.MySleepService.Release(); return;
                // Après une mise à jour installée par le service (compte SYSTEM) : relance l'agent chez l'utilisateur.
                case "--start-tray":
                    Environment.ExitCode = Service.WinProcess.StartUserProcessInActiveSession("--startup") ? 0 : 1;
                    return;
            }
        }
        catch (Exception ex)
        {
            Log.Error($"Commande {args.FirstOrDefault()} impossible", ex);
            Environment.ExitCode = 1;
            return;
        }

        // Un seul agent à la fois par session Windows.
        using var mutex = new Mutex(true, @"Local\MySleepAgent", out var first);
        if (!first)
        {
            MessageBox.Show(
                "MySleep Agent est déjà lancé.\nCherche la lune près de l'horloge, en bas à droite.",
                "MySleep Agent", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        Log.Info($"Démarrage de MySleep Agent {AgentInfo.Version} ({Environment.OSVersion})");
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, e) => Log.Error("Erreur inattendue", e.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Error("Erreur fatale", e.ExceptionObject as Exception);

        ApplicationConfiguration.Initialize();
        var startedByWindows = args.Contains("--startup");
        Application.Run(new TrayApp(startedByWindows));
        Log.Info("Arrêt de MySleep Agent");
    }
}

internal static class AgentInfo
{
    public static string Version =>
        typeof(AgentInfo).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";

    public static string OsDescription =>
        $"{System.Runtime.InteropServices.RuntimeInformation.OSDescription.Trim()} {(Environment.Is64BitOperatingSystem ? "64 bits" : "32 bits")}";
}
