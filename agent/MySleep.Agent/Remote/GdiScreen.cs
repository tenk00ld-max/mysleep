using System.Runtime.InteropServices;
using MySleep.Core;

namespace MySleep.Agent.Remote;

/// <summary>
/// Capture de secours (GDI) quand DXGI n'est pas disponible : bureau à distance Windows,
/// pilote graphique basique, écran de connexion sur certains PC. Plus lente, mais universelle.
/// Ici le curseur est dessiné dans l'image.
/// </summary>
internal sealed class GdiScreen : IScreenSource
{
    public int Width { get; }
    public int Height { get; }
    public int RefreshRate { get; } = 60;

    private readonly nint _memDc;
    private readonly nint _bitmap;
    private readonly nint _bits;
    private readonly nint _old;
    private long _lastAt;

    public GdiScreen()
    {
        Width = Native.GetSystemMetrics(0);   // SM_CXSCREEN : écran principal
        Height = Native.GetSystemMetrics(1);  // SM_CYSCREEN
        var screen = Native.GetDC(0);
        _memDc = Native.CreateCompatibleDC(screen);
        var bmi = new Native.BITMAPINFO
        {
            biSize = Marshal.SizeOf<Native.BITMAPINFO>(),
            biWidth = Width,
            biHeight = -Height, // de haut en bas
            biPlanes = 1,
            biBitCount = 32,
        };
        _bitmap = Native.CreateDIBSection(screen, ref bmi, 0, out _bits, 0, 0);
        Native.ReleaseDC(0, screen);
        if (_bitmap == 0) throw new InvalidOperationException("Capture GDI impossible.");
        _old = Native.SelectObject(_memDc, _bitmap);
        CoreLog.Info($"Capture GDI : {Width}×{Height}");
    }

    public ScreenFrame? Capture(int timeoutMs)
    {
        // GDI ne sait pas si l'écran a changé : on limite simplement la cadence demandée.
        var wait = timeoutMs - (int)(Environment.TickCount64 - _lastAt);
        if (wait > 0) Thread.Sleep(Math.Min(wait, timeoutMs));
        _lastAt = Environment.TickCount64;

        var screen = Native.GetDC(0);
        try
        {
            if (!Native.BitBlt(_memDc, 0, 0, Width, Height, screen, 0, 0, Native.SRCCOPY | Native.CAPTUREBLT)) return null;
        }
        finally
        {
            Native.ReleaseDC(0, screen);
        }
        DrawCursor();
        var data = new byte[Width * Height * 4];
        Marshal.Copy(_bits, data, 0, data.Length);
        return new ScreenFrame { Data = data, Width = Width, Height = Height, Stride = Width * 4 };
    }

    private void DrawCursor()
    {
        var ci = new Native.CURSORINFO { cbSize = Marshal.SizeOf<Native.CURSORINFO>() };
        if (!Native.GetCursorInfo(ref ci) || (ci.flags & 1) == 0) return;
        if (!Native.GetIconInfo(ci.hCursor, out var ii)) return;
        Native.DrawIconEx(_memDc, ci.ptScreenPos.X - ii.xHotspot, ci.ptScreenPos.Y - ii.yHotspot, ci.hCursor, 0, 0, 0, 0, 3);
        if (ii.hbmColor != 0) Native.DeleteObject(ii.hbmColor);
        if (ii.hbmMask != 0) Native.DeleteObject(ii.hbmMask);
    }

    public void Dispose()
    {
        Native.SelectObject(_memDc, _old);
        Native.DeleteObject(_bitmap);
        Native.DeleteDC(_memDc);
    }
}

/// <summary>Ouvre la meilleure capture disponible.</summary>
internal static class ScreenFactory
{
    public static IScreenSource Open()
    {
        try
        {
            return new DxgiScreen();
        }
        catch (Exception ex)
        {
            CoreLog.Warn($"DXGI indisponible ({ex.Message}), capture GDI à la place");
            return new GdiScreen();
        }
    }
}
