using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace MySleep.Agent;

/// <summary>La lune en pixels du site, dessinée à la volée pour l'icône près de l'horloge.</summary>
internal static class PixelIcon
{
    private static readonly string[] Moon =
    [
        "....####....",
        "..#####.....",
        ".####+......",
        ".###+.......",
        "####+.......",
        "####+.......",
        "####+.......",
        "####+.......",
        ".###+.......",
        ".####+......",
        "..#####.....",
        "....####....",
    ];

    public static readonly Color Lune = ColorTranslator.FromHtml("#f2e7a6");
    public static readonly Color LuneOmbre = ColorTranslator.FromHtml("#c9b86a");
    public static readonly Color Menthe = ColorTranslator.FromHtml("#8fe3b0");
    public static readonly Color Gris = ColorTranslator.FromHtml("#7c83b8");
    public static readonly Color Rose = ColorTranslator.FromHtml("#ff7a8a");
    public static readonly Color Or = ColorTranslator.FromHtml("#ffc94a");
    public static readonly Color Nuit = ColorTranslator.FromHtml("#0d0e1a");

    /// <summary>Icône 32 × 32 : la lune, avec un point d'état en bas à droite.</summary>
    public static Icon Create(Color? dot = null)
    {
        using var bmp = Draw(32, dot);
        var handle = bmp.GetHicon();
        try
        {
            return (Icon)Icon.FromHandle(handle).Clone();
        }
        finally
        {
            DestroyIcon(handle);
        }
    }

    public static Bitmap Draw(int size, Color? dot = null)
    {
        var bmp = new Bitmap(size, size);
        using var g = Graphics.FromImage(bmp);
        g.InterpolationMode = InterpolationMode.NearestNeighbor;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.Clear(Color.Transparent);
        var cell = size / 14f;
        var offset = cell;
        using var main = new SolidBrush(Lune);
        using var shade = new SolidBrush(LuneOmbre);
        for (var y = 0; y < Moon.Length; y++)
        {
            for (var x = 0; x < Moon[y].Length; x++)
            {
                var brush = Moon[y][x] switch { '#' => main, '+' => shade, _ => null };
                if (brush != null) g.FillRectangle(brush, offset + x * cell, offset + y * cell, cell, cell);
            }
        }
        if (dot is { } c)
        {
            var d = size * 0.36f;
            using var edge = new SolidBrush(Nuit);
            using var fill = new SolidBrush(c);
            g.FillRectangle(edge, size - d - 1, size - d - 1, d + 1, d + 1);
            g.FillRectangle(fill, size - d, size - d, d - 1, d - 1);
        }
        return bmp;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr handle);
}
