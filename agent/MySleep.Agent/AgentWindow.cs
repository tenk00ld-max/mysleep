using System.Drawing;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MySleep.Agent;

/// <summary>
/// Fenêtre principale de l'agent : une page locale (dossier « ui », aux couleurs du site) affichée par
/// WebView2, le moteur d'Edge présent sur Windows 10 et 11. La page ne peut rien charger d'Internet ni
/// naviguer ailleurs ; elle ne parle qu'à l'agent, par une liste fermée de commandes (voir TrayApp.OnUiCommand).
/// Si WebView2 manque, l'agent garde l'ancienne fenêtre de liaison (PairForm).
/// </summary>
internal sealed class AgentWindow : Form
{
    private const string Host = "agent.mysleep.local";
    private const string Start = $"https://{Host}/index.html";

    private readonly WebView2 _web = new();
    private readonly Action<JsonElement> _onCommand;
    private bool _ready;

    public AgentWindow(Action<JsonElement> onCommand)
    {
        _onCommand = onCommand;
        Text = "MySleep Agent";
        Icon = PixelIcon.Create();
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96f, 96f);
        ClientSize = new Size(440, 690);
        BackColor = ColorTranslator.FromHtml("#0b0c18");
        _web.DefaultBackgroundColor = BackColor;
        _web.Dock = DockStyle.Fill;
        Controls.Add(_web);
    }

    /// <summary>Vrai si le moteur WebView2 est installé sur ce PC.</summary>
    public static bool IsAvailable()
    {
        try { return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()); }
        catch { return false; }
    }

    /// <summary>
    /// Extrait la page (rangée dans l'exe) dans %LOCALAPPDATA%\MySleep\ui\version, une fois par version.
    /// </summary>
    public static string PrepareUi()
    {
        var asm = typeof(AgentWindow).Assembly;
        var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MySleep", "ui", AgentInfo.Version);
        foreach (var name in asm.GetManifestResourceNames())
        {
            var rel = name.Replace('\\', '/');
            if (!rel.StartsWith("ui/", StringComparison.Ordinal) || rel.Contains("..")) continue;
            var target = Path.Combine(dir, rel[3..].Replace('/', Path.DirectorySeparatorChar));
            using var src = asm.GetManifestResourceStream(name)!;
            if (File.Exists(target) && new FileInfo(target).Length == src.Length) continue;
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            using var dst = File.Create(target);
            src.CopyTo(dst);
        }
        return dir;
    }

    /// <summary>Police embarquée (pour les fenêtres dessinées sans WebView2), ou null.</summary>
    public static Stream? FontStream(string file)
    {
        // Selon la machine qui compile, le nom interne utilise « / » ou « \ ».
        var asm = typeof(AgentWindow).Assembly;
        var name = asm.GetManifestResourceNames().FirstOrDefault(n => n.Replace('\\', '/') == $"ui/fonts/{file}");
        return name is null ? null : asm.GetManifestResourceStream(name);
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        try
        {
            var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MySleep", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, data);
            await _web.EnsureCoreWebView2Async(env);
            var core = _web.CoreWebView2;
            var s = core.Settings;
            s.AreDevToolsEnabled = false;
            s.AreDefaultContextMenusEnabled = false;
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Host, PrepareUi(), CoreWebView2HostResourceAccessKind.Deny);
            // La page ne va nulle part ailleurs, et n'ouvre aucune fenêtre.
            core.NavigationStarting += (_, ev) => { if (!ev.Uri.StartsWith($"https://{Host}/", StringComparison.OrdinalIgnoreCase)) ev.Cancel = true; };
            core.NewWindowRequested += (_, ev) => ev.Handled = true;
            core.WebMessageReceived += OnWebMessage;
            core.Navigate(Start);
        }
        catch (Exception ex)
        {
            Log.Error("Fenêtre de l'agent impossible (WebView2)", ex);
            Close();
        }
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith($"https://{Host}/", StringComparison.OrdinalIgnoreCase)) return;
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var msg = doc.RootElement.Clone();
            if (msg.ValueKind != JsonValueKind.Object) return;
            if (msg.TryGetProperty("cmd", out var c) && c.GetString() == "ready") _ready = true;
            _onCommand(msg);
        }
        catch (Exception ex)
        {
            Log.Warn($"Message de la fenêtre ignoré : {ex.Message}");
        }
    }

    /// <summary>Envoie un message à la page (état, résultat de liaison…).</summary>
    public void Post(object message)
    {
        if (!_ready || IsDisposed || _web.CoreWebView2 is null) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message)); }
        catch (Exception ex) { Log.Warn($"Envoi à la fenêtre impossible : {ex.Message}"); }
    }

    // Barre de titre sombre (Windows 10 2004 et plus ; ignoré ailleurs)
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int value, int size);

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        var on = 1;
        if (DwmSetWindowAttribute(Handle, 20, ref on, sizeof(int)) != 0)
            DwmSetWindowAttribute(Handle, 19, ref on, sizeof(int));
    }
}
