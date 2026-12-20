using System.Runtime.InteropServices;
using MySleep.Core;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;

namespace MySleep.Agent.Remote;

/// <summary>
/// Capture de l'écran principal par la carte graphique (Desktop Duplication, Windows 8 et plus).
/// Rapide et peu gourmande : Windows ne donne une image que quand l'écran a changé.
/// Le curseur n'est pas dans l'image : le navigateur affiche le sien.
/// </summary>
internal sealed class DxgiScreen : IScreenSource
{
    private const int WaitTimeout = unchecked((int)0x887A0027);
    private const int AccessLost = unchecked((int)0x887A0026);

    private ID3D11Device? _device;
    private ID3D11DeviceContext? _context;
    private IDXGIOutputDuplication? _duplication;
    private ID3D11Texture2D? _staging;
    private byte[]? _buffer;
    private DateTime _retryAt = DateTime.MinValue;

    public int Width { get; private set; }
    public int Height { get; private set; }
    public int RefreshRate { get; private set; }

    public DxgiScreen()
    {
        Open();
    }

    private void Open()
    {
        Close();
        using var factory = DXGI.CreateDXGIFactory1<IDXGIFactory1>();
        for (uint a = 0; factory.EnumAdapters1(a, out var adapter).Success; a++)
        {
            using (adapter)
            {
                for (uint o = 0; adapter.EnumOutputs(o, out var output).Success; o++)
                {
                    using (output)
                    {
                        var desc = output.Description;
                        // Écran principal = celui qui commence en (0, 0) sur le bureau Windows.
                        if (!desc.AttachedToDesktop || desc.DesktopCoordinates.Left != 0 || desc.DesktopCoordinates.Top != 0) continue;

                        D3D11.D3D11CreateDevice(adapter, DriverType.Unknown, DeviceCreationFlags.BgraSupport,
                            [FeatureLevel.Level_11_1, FeatureLevel.Level_11_0, FeatureLevel.Level_10_1], out ID3D11Device device, out ID3D11DeviceContext context).CheckError();
                        _device = device;
                        _context = context;
                        using var output1 = output.QueryInterface<IDXGIOutput1>();
                        _duplication = output1.DuplicateOutput(_device);
                        var dd = _duplication.Description;
                        Width = (int)dd.ModeDescription.Width;
                        Height = (int)dd.ModeDescription.Height;
                        var rate = dd.ModeDescription.RefreshRate;
                        RefreshRate = rate.Denominator == 0 ? 60 : (int)Math.Round((double)rate.Numerator / rate.Denominator);
                        _staging = _device.CreateTexture2D(new Texture2DDescription
                        {
                            Width = (uint)Width,
                            Height = (uint)Height,
                            MipLevels = 1,
                            ArraySize = 1,
                            Format = Format.B8G8R8A8_UNorm,
                            SampleDescription = new SampleDescription(1, 0),
                            Usage = ResourceUsage.Staging,
                            CPUAccessFlags = CpuAccessFlags.Read,
                            BindFlags = BindFlags.None,
                        });
                        CoreLog.Info($"Capture DXGI : {Width}×{Height} à {RefreshRate} Hz");
                        return;
                    }
                }
            }
        }
        throw new InvalidOperationException("Aucun écran principal trouvé pour la capture DXGI.");
    }

    public ScreenFrame? Capture(int timeoutMs)
    {
        if (_duplication is null)
        {
            // Écran perdu (changement de bureau, verrouillage, résolution) : on réessaie un peu plus tard.
            if (DateTime.UtcNow < _retryAt) { Thread.Sleep(Math.Min(timeoutMs, 50)); return null; }
            try { Open(); }
            catch (Exception ex)
            {
                _retryAt = DateTime.UtcNow.AddSeconds(1);
                CoreLog.Warn($"Capture indisponible : {ex.Message}");
                return null;
            }
        }

        var result = _duplication!.AcquireNextFrame((uint)Math.Max(0, timeoutMs), out var info, out var resource);
        if (result.Code == WaitTimeout) return null;
        if (result.Code == AccessLost || result.Failure)
        {
            if (result.Code != AccessLost) CoreLog.Warn($"Capture : erreur 0x{result.Code:X8}");
            Close();
            return null;
        }

        try
        {
            // Seule la souris a bougé : pas de nouvelle image.
            if (info.LastPresentTime == 0) return null;
            using var texture = resource.QueryInterface<ID3D11Texture2D>();
            _context!.CopyResource(_staging!, texture);
        }
        finally
        {
            resource.Dispose();
            _duplication.ReleaseFrame();
        }

        var map = _context.Map(_staging!, 0, MapMode.Read);
        try
        {
            var stride = Width * 4;
            _buffer ??= new byte[stride * Height];
            if (_buffer.Length != stride * Height) _buffer = new byte[stride * Height];
            for (var y = 0; y < Height; y++)
                Marshal.Copy(map.DataPointer + (nint)(y * (long)map.RowPitch), _buffer, y * stride, stride);
            // Copie : l'encodeur peut encore lire l'image précédente pendant la capture suivante.
            return new ScreenFrame { Data = (byte[])_buffer.Clone(), Width = Width, Height = Height, Stride = stride };
        }
        finally
        {
            _context.Unmap(_staging!, 0);
        }
    }

    private void Close()
    {
        _staging?.Dispose(); _staging = null;
        _duplication?.Dispose(); _duplication = null;
        _context?.Dispose(); _context = null;
        _device?.Dispose(); _device = null;
        _retryAt = DateTime.UtcNow.AddMilliseconds(300);
    }

    public void Dispose() => Close();
}
