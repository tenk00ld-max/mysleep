using System.Drawing;

namespace MySleep.Agent;

/// <summary>Fenêtre « Relier ce PC » : adresse du site + code affiché sur la page Mes PC.</summary>
internal sealed class PairForm : Form
{
    private readonly TextBox _server = new() { Width = 320 };
    private readonly TextBox _code = new() { Width = 160, CharacterCasing = CharacterCasing.Upper, MaxLength = 9 };
    private readonly TextBox _name = new() { Width = 320, MaxLength = 40 };
    private readonly Label _error = new() { AutoSize = true, MaximumSize = new Size(340, 0), Visible = false };
    private readonly Button _ok = new() { Text = "Relier ce PC", AutoSize = true, Padding = new Padding(8, 2, 8, 2) };
    private readonly Func<string, string, string, Task<string?>> _pair;

    public PairForm(AgentConfig config, Func<string, string, string, Task<string?>> pair)
    {
        _pair = pair;
        Text = "Relier ce PC à MySleep";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoSize = true;
        AutoSizeMode = AutoSizeMode.GrowAndShrink;
        Padding = new Padding(18);
        BackColor = ColorTranslator.FromHtml("#151838");
        ForeColor = ColorTranslator.FromHtml("#e8eaf7");
        Font = new Font("Segoe UI", 10f);
        Icon = PixelIcon.Create();

        _server.Text = string.IsNullOrEmpty(config.ServerUrl) ? "https://" : config.ServerUrl;
        _name.Text = config.MachineName;
        _error.ForeColor = PixelIcon.Rose;

        var layout = new FlowLayoutPanel
        {
            FlowDirection = FlowDirection.TopDown,
            AutoSize = true,
            WrapContents = false,
        };
        var title = new Label
        {
            Text = "Relier ce PC",
            AutoSize = true,
            Font = new Font("Segoe UI Semibold", 15f),
            ForeColor = PixelIcon.Lune,
            Margin = new Padding(0, 0, 0, 4),
        };
        var help = new Label
        {
            Text = "Sur le site MySleep, ouvre « Mes PC » puis clique sur « Relier un PC ». Recopie ici l'adresse du site et le code affiché.",
            AutoSize = true,
            MaximumSize = new Size(340, 0),
            ForeColor = ColorTranslator.FromHtml("#a2a8c9"),
            Margin = new Padding(0, 0, 0, 12),
        };
        layout.Controls.Add(title);
        layout.Controls.Add(help);
        layout.Controls.Add(FieldLabel("Adresse du site"));
        layout.Controls.Add(_server);
        layout.Controls.Add(FieldLabel("Code de liaison (ex. ABCD-2345)"));
        layout.Controls.Add(_code);
        layout.Controls.Add(FieldLabel("Nom de ce PC sur le site"));
        layout.Controls.Add(_name);
        layout.Controls.Add(_error);

        _ok.BackColor = PixelIcon.Lune;
        _ok.ForeColor = ColorTranslator.FromHtml("#12142a");
        _ok.FlatStyle = FlatStyle.Flat;
        _ok.FlatAppearance.BorderSize = 0;
        _ok.Margin = new Padding(0, 14, 0, 0);
        _ok.Click += async (_, _) => await SubmitAsync();
        layout.Controls.Add(_ok);

        Controls.Add(layout);
        AcceptButton = _ok;
        Shown += (_, _) => (_server.Text.Length > 8 ? _code : _server).Focus();
    }

    private static Label FieldLabel(string text) => new()
    {
        Text = text,
        AutoSize = true,
        Margin = new Padding(0, 8, 0, 2),
        ForeColor = ColorTranslator.FromHtml("#c7cdf5"),
    };

    private async Task SubmitAsync()
    {
        _error.Visible = false;
        if (!AgentConfig.TryNormalizeServer(_server.Text, out var server, out var problem))
        {
            ShowError(problem);
            return;
        }
        var code = new string(_code.Text.Where(char.IsLetterOrDigit).ToArray());
        if (code.Length != 8)
        {
            ShowError("Le code fait 8 caractères, par exemple ABCD-2345.");
            return;
        }
        var name = string.IsNullOrWhiteSpace(_name.Text) ? Environment.MachineName : _name.Text.Trim();

        _ok.Enabled = false;
        _ok.Text = "Liaison…";
        UseWaitCursor = true;
        try
        {
            var error = await _pair(server, code, name);
            if (error is null)
            {
                DialogResult = DialogResult.OK;
                Close();
                return;
            }
            ShowError(error);
        }
        finally
        {
            _ok.Enabled = true;
            _ok.Text = "Relier ce PC";
            UseWaitCursor = false;
        }
    }

    private void ShowError(string message)
    {
        _error.Text = message;
        _error.Visible = true;
    }
}
