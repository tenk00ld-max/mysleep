using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace MySleep.Agent;

/// <summary>
/// Description du matériel envoyée au site : écrans, processeur, carte graphique, mémoire, réseau.
/// Servira à choisir les profils de qualité (phases 5 et 7). Aucune donnée personnelle (pas de fichiers,
/// pas d'adresse MAC, pas de nom d'utilisateur).
/// </summary>
internal static class SystemInfo
{
    public static object Collect() => new
    {
        cpu = Safe(Cpu, ""),
        gpus = Safe(Gpus, []),
        ramGb = Safe(() => (int)Math.Round(GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / 1024d / 1024 / 1024), 0),
        screens = Safe(Screens, []),
        network = Safe(Network, null),
    };

    private static T Safe<T>(Func<T> read, T fallback)
    {
        try { return read(); }
        catch (Exception ex)
        {
            Log.Warn($"Info matériel illisible : {ex.Message}");
            return fallback;
        }
    }

    private static string Cpu()
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0");
        return (key?.GetValue("ProcessorNameString") as string)?.Trim() ?? "";
    }

    private static string[] Gpus()
    {
        using var searcher = new ManagementObjectSearcher("SELECT Name FROM Win32_VideoController");
        return searcher.Get().Cast<ManagementObject>()
            .Select(o => (o["Name"] as string)?.Trim() ?? "")
            .Where(n => n.Length > 0)
            .Distinct()
            .ToArray();
    }

    private static object[] Screens() =>
        Screen.AllScreens.Select(s =>
        {
            var mode = new DEVMODE { dmSize = (short)Marshal.SizeOf<DEVMODE>() };
            var ok = EnumDisplaySettings(s.DeviceName, EnumCurrentSettings, ref mode);
            return (object)new
            {
                width = ok ? mode.dmPelsWidth : s.Bounds.Width,
                height = ok ? mode.dmPelsHeight : s.Bounds.Height,
                hz = ok ? mode.dmDisplayFrequency : 0,
                primary = s.Primary,
            };
        }).ToArray();

    /// <summary>La carte réseau qui sert vraiment à sortir sur Internet (celle qui a une passerelle).</summary>
    private static object? Network()
    {
        var nic = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up
                        && n.NetworkInterfaceType is not (NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel))
            .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Count > 0)
            .FirstOrDefault();
        if (nic is null) return null;
        var kind = nic.NetworkInterfaceType switch
        {
            NetworkInterfaceType.Wireless80211 => "wifi",
            NetworkInterfaceType.Ethernet or NetworkInterfaceType.GigabitEthernet or NetworkInterfaceType.FastEthernetT => "ethernet",
            _ => "autre",
        };
        return new { kind, adapter = nic.Description, mbps = nic.Speed > 0 ? (int)Math.Min(nic.Speed / 1_000_000, 100_000) : 0 };
    }

    private const int EnumCurrentSettings = -1;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplaySettings(string deviceName, int modeNum, ref DEVMODE devMode);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DEVMODE
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public short dmSpecVersion;
        public short dmDriverVersion;
        public short dmSize;
        public short dmDriverExtra;
        public int dmFields;
        public int dmPositionX;
        public int dmPositionY;
        public int dmDisplayOrientation;
        public int dmDisplayFixedOutput;
        public short dmColor;
        public short dmDuplex;
        public short dmYResolution;
        public short dmTTOption;
        public short dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public short dmLogPixels;
        public int dmBitsPerPel;
        public int dmPelsWidth;
        public int dmPelsHeight;
        public int dmDisplayFlags;
        public int dmDisplayFrequency;
        public int dmICMMethod;
        public int dmICMIntent;
        public int dmMediaType;
        public int dmDitherType;
        public int dmReserved1;
        public int dmReserved2;
        public int dmPanningWidth;
        public int dmPanningHeight;
    }
}
