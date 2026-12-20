namespace MySleep.Core;

/// <summary>
/// Convertit une image BGRA en I420 (le format de l'encodeur VP8) en la réduisant si besoin.
/// Réduction par moyenne de blocs 2×2 aux points échantillonnés : rapide et sans scintillement du texte.
/// </summary>
public static unsafe class Scaler
{
    public static byte[] ToI420(ScreenFrame src, int dw, int dh, byte[]? reuse = null)
    {
        var size = dw * dh * 3 / 2;
        var dst = reuse is { Length: var l } && l == size ? reuse : new byte[size];
        var sw = src.Width;
        var sh = src.Height;
        var stride = src.Stride;
        var same = sw == dw && sh == dh;

        // Correspondance colonne/ligne de destination → source (calculée une fois)
        var xs = new int[dw];
        var ys = new int[dh];
        for (var x = 0; x < dw; x++) xs[x] = Math.Min(sw - 1, (int)((x + 0.5) * sw / dw));
        for (var y = 0; y < dh; y++) ys[y] = Math.Min(sh - 1, (int)((y + 0.5) * sh / dh));

        fixed (byte* sp = src.Data)
        fixed (byte* dp = dst)
        {
            // Plusieurs cœurs : l'image est coupée en bandes horizontales indépendantes.
            var sAddr = (nint)sp;
            var dAddr = (nint)dp;
            var bands = Math.Clamp(Environment.ProcessorCount, 1, 8);
            var rowsPerBand = (dh / 2 + bands - 1) / bands * 2; // nombre pair : la couleur va par 2 lignes
            Parallel.For(0, bands, band =>
            {
                var y0 = band * rowsPerBand;
                var y1 = Math.Min(dh, y0 + rowsPerBand);
                if (y0 < y1) ConvertRows((byte*)sAddr, (byte*)dAddr, y0, y1, xs, ys, sw, sh, stride, dw, dh, same);
            });
        }
        return dst;
    }

    private static void ConvertRows(byte* s, byte* d, int yStart, int yEnd, int[] xs, int[] ys, int sw, int sh, int stride, int dw, int dh, bool same)
    {
        var yPlane = d;
        var uPlane = d + dw * dh;
        var vPlane = uPlane + dw * dh / 4;

        for (var y = yStart; y < yEnd; y++)
        {
            var row = s + ys[y] * stride;
            var row2 = s + Math.Min(sh - 1, ys[y] + (same ? 0 : 1)) * stride;
            var outY = yPlane + y * dw;
            for (var x = 0; x < dw; x++)
            {
                var o = xs[x] * 4;
                int b, g, r;
                if (same)
                {
                    b = row[o]; g = row[o + 1]; r = row[o + 2];
                }
                else
                {
                    var o2 = Math.Min(sw - 1, xs[x] + 1) * 4;
                    b = (row[o] + row[o2] + row2[o] + row2[o2]) >> 2;
                    g = (row[o + 1] + row[o2 + 1] + row2[o + 1] + row2[o2 + 1]) >> 2;
                    r = (row[o + 2] + row[o2 + 2] + row2[o + 2] + row2[o2 + 2]) >> 2;
                }
                outY[x] = (byte)(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
            }
        }

        // Couleur : un échantillon pour 2×2 pixels (moyenne)
        for (var y = yStart / 2; y < Math.Min(dh / 2, (yEnd + 1) / 2); y++)
        {
            var r0 = s + ys[y * 2] * stride;
            var r1 = s + ys[Math.Min(dh - 1, y * 2 + 1)] * stride;
            for (var x = 0; x < dw / 2; x++)
            {
                var a = xs[x * 2] * 4;
                var c = xs[Math.Min(dw - 1, x * 2 + 1)] * 4;
                var b = (r0[a] + r0[c] + r1[a] + r1[c]) >> 2;
                var g = (r0[a + 1] + r0[c + 1] + r1[a + 1] + r1[c + 1]) >> 2;
                var r = (r0[a + 2] + r0[c + 2] + r1[a + 2] + r1[c + 2]) >> 2;
                var i = y * (dw / 2) + x;
                uPlane[i] = (byte)(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
                vPlane[i] = (byte)(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
            }
        }
    }
}
