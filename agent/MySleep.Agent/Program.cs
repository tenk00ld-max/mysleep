namespace MySleep.Agent;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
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
