using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using MySleep.Core;

namespace MySleep.Agent.Remote;

/// <summary>
/// Panneau toujours visible sur le PC pendant une session à distance (remplace l'ancien bandeau).
/// La personne devant l'écran voit qui est connecté et depuis quand, peut couper la souris ou le clavier
/// (la personne à distance ne fait plus que regarder), expulser (maintenir 1 s : bloque 10 min) ou terminer.
/// Il se replie en petite pastille. Dessiné à la main aux couleurs de MySleep, il marche aussi sur l'écran
/// de connexion (mode service) et n'apparaît pas dans l'image envoyée (Windows 10 version 2004 et plus).
/// </summary>
internal sealed class SessionPanel : Form
{
    // Couleurs du site
    private static readonly Color Nuit = ColorTranslator.FromHtml("#12142a");
    private static readonly Color Bord = Color.FromArgb(82, 154, 166, 255);
    private static readonly Color Ligne = Color.FromArgb(36, 154, 166, 255);
    private static readonly Color Creux = ColorTranslator.FromHtml("#0a0b16");
    private static readonly Color Texte = ColorTranslator.FromHtml("#e8eaf7");
    private static readonly Color Gris = ColorTranslator.FromHtml("#a2a8c9");
    private static readonly Color Lune = ColorTranslator.FromHtml("#f2e7a6");
    private static readonly Color LuneBord = ColorTranslator.FromHtml("#c9b86a");
    private static readonly Color Or = ColorTranslator.FromHtml("#ffc94a");
    private static readonly Color Rose = ColorTranslator.FromHtml("#ff7a8a");
    private static readonly Color RoseBord = ColorTranslator.FromHtml("#b8505e");
    private static readonly Color Surface = ColorTranslator.FromHtml("#262b4c");

    private readonly string _viewer;
    private readonly HostControls _controls;
    private readonly Action _kick;
    private readonly Action _end;
    private readonly DateTime _since = DateTime.Now;
    private readonly System.Windows.Forms.Timer _tick = new() { Interval = 16 };
    private readonly Font _pixel;
    private readonly Font _pixelSmall;
    private readonly Font _text;

    private bool _collapsed;
    private string? _hover;
    private DateTime? _holdStart;
    private float _holdFill;
    private DateTime _lastSecond;

    // Interrupteurs : bord gauche et bord droit du rond, animés à des vitesses différentes
    // (l'avant part en premier, l'arrière rattrape, comme sur le site).
    private sealed class Knob { public float L, R; public bool On; }
    private readonly Knob _mouseKnob = new(), _keysKnob = new(), _padKnob = new();

    private readonly Dictionary<string, RectangleF> _hit = new();

    public SessionPanel(string viewer, HostControls controls, Action kick, Action end)
    {
        _viewer = viewer;
        _controls = controls;
        _kick = kick;
        _end = end;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        DoubleBuffered = true;
        BackColor = Nuit;
        AutoScaleMode = AutoScaleMode.None;
        Text = "MySleep";

        _pixel = Fonts.Pixel(10.5f);
        _pixelSmall = Fonts.Pixel(8.5f);
        _text = Fonts.Text(8.5f);

        _mouseKnob.On = controls.Mouse;
        _keysKnob.On = controls.Keyboard;
        foreach (var k in new[] { _mouseKnob, _keysKnob, _padKnob }) SetKnobInstant(k);

        controls.Changed += OnControlsChanged;
        _tick.Tick += (_, _) => Animate();
        _tick.Start();
        Resize(false);
    }

    private float S(float v) => v * DeviceDpi / 96f;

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
        Place();
        try { Native.SetWindowDisplayAffinity(Handle, Native.WDA_EXCLUDEFROMCAPTURE); } catch { /* Windows trop ancien */ }
    }

    private void Place()
    {
        var area = Screen.PrimaryScreen!.WorkingArea;
        Location = new Point(area.Right - Width - (int)S(16), area.Top + (int)S(16));
    }

    private new void Resize(bool place)
    {
        Size = _collapsed ? new Size((int)S(132), (int)S(40)) : new Size((int)S(304), (int)S(214));
        using var path = Rounded(new RectangleF(0, 0, Width, Height), _collapsed ? Height / 2f : S(18));
        Region = new Region(path);
        if (place) Place();
        Invalidate();
    }

    private void OnControlsChanged()
    {
        if (IsDisposed) return;
        BeginInvoke(() =>
        {
            _mouseKnob.On = _controls.Mouse;
            _keysKnob.On = _controls.Keyboard;
            Invalidate();
        });
    }

    // ---------- Animation ----------

    private void SetKnobInstant(Knob k)
    {
        (k.L, k.R) = k.On ? (1f, 1f) : (0f, 0f);
    }

    private void Animate()
    {
        var dirty = false;
        foreach (var k in new[] { _mouseKnob, _keysKnob, _padKnob })
        {
            var target = k.On ? 1f : 0f;
            // Le bord qui « mène » va vite, l'autre suit plus lentement (effet élastique).
            var leading = k.On ? k.R : k.L;
            var trailing = k.On ? k.L : k.R;
            leading += (target - leading) * 0.34f;
            trailing += (target - trailing) * 0.16f;
            if (Math.Abs(target - leading) < 0.002f) leading = target;
            if (Math.Abs(target - trailing) < 0.002f) trailing = target;
            var (l, r) = k.On ? (trailing, leading) : (leading, trailing);
            if (l != k.L || r != k.R) { k.L = l; k.R = r; dirty = true; }
        }
        if (_holdStart is { } start)
        {
            _holdFill = Math.Min(1f, (float)(DateTime.Now - start).TotalMilliseconds / 1000f);
            dirty = true;
            if (_holdFill >= 1f)
            {
                _holdStart = null;
                _holdFill = 0;
                _kick();
            }
        }
        else if (_holdFill > 0)
        {
            _holdFill = Math.Max(0, _holdFill - 0.08f);
            dirty = true;
        }
        if ((DateTime.Now - _lastSecond).TotalSeconds >= 1) { _lastSecond = DateTime.Now; dirty = true; }
        if (dirty) Invalidate();
    }

    // ---------- Dessin ----------

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        _hit.Clear();
        using (var bg = new LinearGradientBrush(ClientRectangle, ColorTranslator.FromHtml("#1b1f40"), Nuit, 90f))
            g.FillRectangle(bg, ClientRectangle);
        using (var edge = new Pen(Bord, S(1)))
        using (var path = Rounded(new RectangleF(S(0.5f), S(0.5f), Width - S(1), Height - S(1)), _collapsed ? Height / 2f : S(18)))
            g.DrawPath(edge, path);

        if (_collapsed) { PaintCollapsed(g); return; }

        var pad = S(14);
        // En-tête : lune, nom, durée, bouton replier
        DrawMoon(g, pad, S(13), S(20));
        var elapsed = DateTime.Now - _since;
        var time = elapsed.TotalHours >= 1 ? $"{(int)elapsed.TotalHours} h {elapsed.Minutes:00}" : $"{elapsed.Minutes}:{elapsed.Seconds:00}";
        using (var t = new SolidBrush(Texte))
        using (var m = new SolidBrush(Gris))
        {
            var nameRect = new RectangleF(pad + S(28), S(10), Width - pad * 2 - S(28) - S(30), S(18));
            using var fmt = new StringFormat { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap };
            g.DrawString(_viewer, _pixel, t, nameRect, fmt);
            g.DrawString($"connecté depuis {time}", _text, m, new RectangleF(pad + S(28), S(28), nameRect.Width, S(16)), fmt);
        }
        var fold = new RectangleF(Width - pad - S(24), S(12), S(24), S(24));
        Chip(g, fold, _hover == "fold" ? Surface : Creux, S(8));
        using (var p = new Pen(Gris, S(2))) g.DrawLine(p, fold.X + S(7), fold.Y + S(12), fold.Right - S(7), fold.Y + S(12));
        _hit["fold"] = fold;
        using (var live = new SolidBrush(Or)) g.FillRectangle(live, pad + S(22), S(12), S(5), S(5));

        // Interrupteurs
        var y = S(54);
        var w = (Width - pad * 2 - S(12)) / 3f;
        Toggle(g, "mouse", "Souris", new RectangleF(pad, y, w, S(68)), _mouseKnob, true);
        Toggle(g, "keys", "Clavier", new RectangleF(pad + w + S(6), y, w, S(68)), _keysKnob, true);
        Toggle(g, "pad", "Manette", new RectangleF(pad + (w + S(6)) * 2, y, w, S(68)), _padKnob, false);

        // Boutons
        var by = S(134);
        var bw = (Width - pad * 2 - S(8)) / 2f;
        Button(g, "kick", new RectangleF(pad, by, bw, S(38)), "Expulser", "maintenir", Rose, RoseBord, Color.White, _holdFill);
        Button(g, "end", new RectangleF(pad + bw + S(8), by, bw, S(38)), "Terminer", null, Surface, Color.FromArgb(120, 0, 0, 0), Texte, 0);

        using var hint = new SolidBrush(Gris);
        var tip = _hover switch
        {
            "mouse" => _controls.Mouse ? "Couper la souris de la personne à distance" : "Rendre la souris",
            "keys" => _controls.Keyboard ? "Couper le clavier de la personne à distance" : "Rendre le clavier",
            "pad" => "La manette n'est pas encore transmise par MySleep",
            "kick" => "Maintenir 1 s : coupe et bloque 10 minutes",
            "end" => "Termine la session (elle peut revenir)",
            "fold" => "Replier en pastille",
            _ => "Invisible pour la personne à distance",
        };
        using var center = new StringFormat { Alignment = StringAlignment.Center };
        g.DrawString(tip, _text, hint, new RectangleF(pad, S(184), Width - pad * 2, S(18)), center);
    }

    private void PaintCollapsed(Graphics g)
    {
        DrawMoon(g, S(12), S(10), S(20));
        using var t = new SolidBrush(Texte);
        var name = _viewer.Split(' ')[0];
        if (name.Length > 9) name = name[..8] + "…";
        g.DrawString(name, _pixelSmall, t, S(38), S(12));
        using var live = new SolidBrush(Or);
        g.FillRectangle(live, Width - S(20), Height / 2f - S(3), S(6), S(6));
        if (!_controls.Mouse || !_controls.Keyboard)
        {
            using var r = new SolidBrush(Rose);
            g.FillRectangle(r, Width - S(30), Height / 2f - S(3), S(6), S(6));
        }
        _hit["expand"] = new RectangleF(0, 0, Width, Height);
    }

    private void Toggle(Graphics g, string id, string label, RectangleF box, Knob k, bool enabled)
    {
        _hit[id] = box;
        Chip(g, box, _hover == id && enabled ? Surface : Creux, S(14));
        using (var edge = new Pen(Ligne, S(1))) using (var path = Rounded(box, S(14))) g.DrawPath(edge, path);
        var alpha = enabled ? 255 : 110;
        using (var t = new SolidBrush(Color.FromArgb(alpha, Texte)))
        using (var c = new StringFormat { Alignment = StringAlignment.Center })
        {
            g.DrawString(label, _pixelSmall, t, new RectangleF(box.X, box.Y + S(9), box.Width, S(16)), c);
            var state = !enabled ? "bientôt" : k.On ? "autorisé" : "coupé";
            using var m = new SolidBrush(Color.FromArgb(alpha, enabled && !k.On ? Rose : Gris));
            g.DrawString(state, _text, m, new RectangleF(box.X, box.Bottom - S(20), box.Width, S(16)), c);
        }
        // Interrupteur au centre
        var sw = new RectangleF(box.X + box.Width / 2 - S(21), box.Y + S(28), S(42), S(18));
        using (var track = new SolidBrush(k.On ? Color.FromArgb(alpha, 92, 86, 58) : Color.FromArgb(alpha, Creux)))
        using (var path = Rounded(sw, sw.Height / 2)) g.FillPath(track, path);
        using (var edge = new Pen(Color.FromArgb(alpha, Bord), S(1))) using (var path = Rounded(sw, sw.Height / 2)) g.DrawPath(edge, path);
        var inner = S(3);
        var knob = sw.Height - inner * 2;
        var travel = sw.Width - inner * 2 - knob;
        var left = sw.X + inner + travel * k.L;
        var right = sw.X + inner + knob + travel * k.R;
        using (var kb = new SolidBrush(Color.FromArgb(alpha, k.On ? Lune : Gris)))
        using (var path = Rounded(new RectangleF(left, sw.Y + inner, right - left, knob), knob / 2)) g.FillPath(kb, path);
    }

    private void Button(Graphics g, string id, RectangleF box, string label, string? small, Color fill, Color edge, Color ink, float progress)
    {
        _hit[id] = box;
        var pressed = id == "kick" && _holdStart is not null;
        var face = pressed ? box with { Y = box.Y + S(2) } : box;
        using (var e = new SolidBrush(edge)) using (var path = Rounded(box with { Y = box.Y + S(3) }, S(12))) g.FillPath(e, path);
        var f = _hover == id ? ControlPaint.Light(fill, 0.08f) : fill;
        using (var b = new SolidBrush(f)) using (var path = Rounded(face, S(12))) g.FillPath(b, path);
        if (progress > 0)
        {
            var clip = face with { Width = face.Width * progress };
            using var shade = new SolidBrush(Color.FromArgb(80, 0, 0, 0));
            using var path = Rounded(face, S(12));
            var old = g.Clip;
            g.SetClip(path);
            g.FillRectangle(shade, clip);
            g.Clip = old;
        }
        using var t = new SolidBrush(ink);
        using var c = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
        if (small is null) g.DrawString(label, _pixelSmall, t, face, c);
        else
        {
            g.DrawString(label, _pixelSmall, t, face with { Height = face.Height * 0.62f, Y = face.Y + S(2) }, c);
            using var st = new SolidBrush(Color.FromArgb(200, ink));
            g.DrawString(small, _text, st, face with { Y = face.Y + face.Height * 0.48f, Height = face.Height * 0.5f }, c);
        }
    }

    private static void Chip(Graphics g, RectangleF r, Color c, float radius)
    {
        using var b = new SolidBrush(c);
        using var path = Rounded(r, radius);
        g.FillPath(b, path);
    }

    private static GraphicsPath Rounded(RectangleF r, float radius)
    {
        var d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
        var p = new GraphicsPath();
        if (d <= 0) { p.AddRectangle(r); return p; }
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    private static void DrawMoon(Graphics g, float x, float y, float size)
    {
        using var bmp = PixelIcon.Draw(64);
        var old = g.InterpolationMode;
        g.InterpolationMode = InterpolationMode.NearestNeighbor;
        g.DrawImage(bmp, x, y, size, size);
        g.InterpolationMode = old;
    }

    // ---------- Souris ----------

    private string? HitTest(Point p)
    {
        foreach (var (id, r) in _hit) if (r.Contains(p)) return id;
        return null;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        var h = HitTest(e.Location);
        if (h != _hover) { _hover = h; Cursor = h is null or "pad" ? Cursors.Default : Cursors.Hand; Invalidate(); }
        if (h != "kick" && _holdStart is not null) _holdStart = null;
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        _hover = null;
        _holdStart = null;
        Invalidate();
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Left && HitTest(e.Location) == "kick") _holdStart = DateTime.Now;
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (e.Button != MouseButtons.Left) return;
        var h = HitTest(e.Location);
        _holdStart = null;
        switch (h)
        {
            case "mouse": _mouseKnob.On = !_controls.Mouse; _controls.Mouse = _mouseKnob.On; break;
            case "keys": _keysKnob.On = !_controls.Keyboard; _controls.Keyboard = _keysKnob.On; break;
            case "end": _end(); break;
            case "fold": _collapsed = true; Resize(true); break;
            case "expand": _collapsed = false; Resize(true); break;
        }
        Invalidate();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _controls.Changed -= OnControlsChanged;
            _tick.Dispose();
            _pixel.Dispose();
            _pixelSmall.Dispose();
            _text.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>Polices du site (Pixelify Sans, Atkinson Hyperlegible, licence libre OFL) rangées dans l'exe.</summary>
internal static class Fonts
{
    private static readonly PrivateFontCollection Collection = new();
    private static readonly List<nint> Memory = new();
    private static FontFamily? _pixel, _text;
    private static bool _loaded;

    private static void Load()
    {
        if (_loaded) return;
        _loaded = true;
        foreach (var file in new[] { "pixelify-600.ttf", "atkinson-700.ttf" })
        {
            try
            {
                using var s = AgentWindow.FontStream(file);
                if (s is null) continue;
                var bytes = new byte[s.Length];
                s.ReadExactly(bytes);
                var mem = Marshal.AllocCoTaskMem(bytes.Length); // gardée toute la vie du programme (exigé par GDI+)
                Marshal.Copy(bytes, 0, mem, bytes.Length);
                Collection.AddMemoryFont(mem, bytes.Length);
                Memory.Add(mem);
            }
            catch (Exception ex) { Log.Warn($"Police {file} indisponible : {ex.Message}"); }
        }
        foreach (var f in Collection.Families)
        {
            if (f.Name.Contains("Pixelify", StringComparison.OrdinalIgnoreCase)) _pixel = f;
            else if (f.Name.Contains("Atkinson", StringComparison.OrdinalIgnoreCase)) _text = f;
        }
    }

    public static Font Pixel(float pt)
    {
        Load();
        if (_pixel is null) return new Font("Segoe UI", pt, FontStyle.Bold);
        return new Font(_pixel, pt, _pixel.IsStyleAvailable(FontStyle.Regular) ? FontStyle.Regular : FontStyle.Bold);
    }

    public static Font Text(float pt)
    {
        Load();
        if (_text is not null && _text.IsStyleAvailable(FontStyle.Bold)) return new Font(_text, pt, FontStyle.Bold);
        return new Font("Segoe UI", pt);
    }
}
