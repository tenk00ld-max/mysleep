using System.Drawing;
using MySleep.Agent.Remote;

namespace MySleep.Agent;

/// <summary>
/// Bandeau toujours visible sur le PC pendant une session à distance : la personne devant
/// l'écran sait qui est connecté et peut couper d'un clic. Il n'apparaît pas dans l'image
/// envoyée (Windows 10 version 2004 et plus).
/// </summary>
internal sealed class SessionBanner : Form
{
    private readonly Label _text = new();
    private readonly Button _stop = new();

    public SessionBanner(string viewer, Action onStop)
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(18, 20, 42);
        ForeColor = Color.FromArgb(242, 231, 166);
        Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
        Padding = new Padding(12, 6, 6, 6);
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;

        var row = new FlowLayoutPanel { AutoSize = true, WrapContents = false, BackColor = Color.Transparent };
        _text.AutoSize = true;
        _text.Margin = new Padding(0, 6, 10, 0);
        _text.Text = $"🌙 {viewer} est connecté à ce PC";
        _stop.Text = "Déconnecter";
        _stop.AutoSize = true;
        _stop.FlatStyle = FlatStyle.Flat;
        _stop.ForeColor = Color.White;
        _stop.BackColor = Color.FromArgb(120, 40, 55);
        _stop.FlatAppearance.BorderSize = 0;
        _stop.Click += (_, _) => onStop();
        row.Controls.Add(_text);
        row.Controls.Add(_stop);
        Controls.Add(row);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x08000000 | 0x80; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW : ne vole pas le clavier
            return cp;
        }
    }

    protected override bool ShowWithoutActivation => true;

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        var area = Screen.PrimaryScreen!.WorkingArea;
        Location = new Point(area.Right - Width - 16, area.Top + 16);
        try { Native.SetWindowDisplayAffinity(Handle, Native.WDA_EXCLUDEFROMCAPTURE); } catch { /* Windows trop ancien */ }
    }
}
