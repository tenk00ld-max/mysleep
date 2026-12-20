using System.Diagnostics;
using System.Management;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security;
using System.Text.Json;
using Microsoft.Win32;

namespace MySleep.Agent.Wake;

/// <summary>
/// Réveil à distance (phase 8), sans rien promettre :
/// - diagnostic réel du matériel (veille possible ? minuteries de réveil ? carte réseau armée ? clé USB ?) ;
/// - réveil programmé : tâche Windows « réveiller l'ordinateur pour exécuter cette tâche » ;
/// - Wake-on-LAN : CE PC peut servir de relais et envoyer le « paquet magique » à un autre PC du même réseau ;
/// - test : le PC se met en veille et on vérifie qu'il revient vraiment.
/// Un PC complètement éteint (arrêt, pas veille) ne peut pas être réveillé par MySleep.
/// </summary>
internal static class WakeAgent
{
    public const string TaskFolder = "MySleep";

    // ---------- Diagnostic ----------

    public static object Diagnose()
    {
        var caps = new SYSTEM_POWER_CAPABILITIES();
        var capsOk = GetPwrCapabilities(ref caps);
        var adapter = PrimaryAdapter();
        var usb = adapter != null && IsUsbAdapter(adapter.Description);
        var armed = WakeArmedDevices();
        return new
        {
            sleepS3 = capsOk && caps.SystemS3,
            modernStandby = capsOk && caps.AoAc,
            hibernate = capsOk && caps.SystemS4 && caps.HiberFilePresent,
            rtcWake = capsOk && caps.RtcWake >= 1, // capable de se réveiller à l'heure (minuterie)
            wakeTimers = WakeTimersSetting(),       // 0 désactivées, 1 activées, 2 importantes seulement, null inconnu
            fastStartup = FastStartupEnabled(),
            adapter = adapter == null ? null : new
            {
                name = adapter.Description,
                kind = adapter.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 ? "wifi" : adapter.NetworkInterfaceType == NetworkInterfaceType.Ethernet ? "ethernet" : "autre",
                usb,
                mac = FormatMac(adapter.GetPhysicalAddress()),
                armed = armed?.Any(d => d.Equals(adapter.Description, StringComparison.OrdinalIgnoreCase)),
            },
            armedDevices = armed?.Take(8).ToArray(),
        };
    }

    private static NetworkInterface? PrimaryAdapter() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork))
            .FirstOrDefault();

    private static string FormatMac(PhysicalAddress a) => string.Join(":", a.GetAddressBytes().Select(b => b.ToString("X2")));

    private static bool IsUsbAdapter(string description)
    {
        try
        {
            using var search = new ManagementObjectSearcher("SELECT PNPDeviceID, Description FROM Win32_NetworkAdapter WHERE PhysicalAdapter = TRUE");
            foreach (var o in search.Get())
            {
                if (!string.Equals(o["Description"] as string, description, StringComparison.OrdinalIgnoreCase)) continue;
                return (o["PNPDeviceID"] as string ?? "").StartsWith("USB\\", StringComparison.OrdinalIgnoreCase);
            }
        }
        catch (Exception ex) { Log.Warn($"WMI réseau : {ex.Message}"); }
        return false;
    }

    /// <summary>Appareils autorisés à réveiller le PC (powercfg /devicequery wake_armed).</summary>
    private static List<string>? WakeArmedDevices()
    {
        try
        {
            var psi = new ProcessStartInfo("powercfg", "/devicequery wake_armed")
            {
                RedirectStandardOutput = true, UseShellExecute = false, CreateNoWindow = true,
            };
            using var p = Process.Start(psi)!;
            var text = p.StandardOutput.ReadToEnd();
            p.WaitForExit(5000);
            return text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
        }
        catch (Exception ex)
        {
            Log.Warn($"powercfg : {ex.Message}");
            return null;
        }
    }

    private static readonly Guid SubSleep = new("238c9fa8-0aad-41ed-83f4-97be242c8f20");
    private static readonly Guid AllowWakeTimers = new("bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d");

    private static int? WakeTimersSetting()
    {
        try
        {
            if (PowerGetActiveScheme(0, out var scheme) != 0) return null;
            try
            {
                var sub = SubSleep;
                var setting = AllowWakeTimers;
                return PowerReadACValueIndex(0, scheme, ref sub, ref setting, out var value) == 0 ? (int)value : null;
            }
            finally { LocalFree(scheme); }
        }
        catch { return null; }
    }

    private static bool? FastStartupEnabled()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager\Power");
            return key?.GetValue("HiberbootEnabled") is int v ? v == 1 : null;
        }
        catch { return null; }
    }

    // ---------- Relais Wake-on-LAN ----------

    /// <summary>Envoie le paquet magique sur le réseau local de CE PC (diffusion UDP, ports 7 et 9).</summary>
    public static int SendMagicPacket(string mac)
    {
        var bytes = mac.Split(':', '-').Select(h => Convert.ToByte(h, 16)).ToArray();
        if (bytes.Length != 6) throw new ArgumentException("Adresse MAC invalide.");
        var packet = new byte[102];
        for (var i = 0; i < 6; i++) packet[i] = 0xFF;
        for (var r = 1; r <= 16; r++) Buffer.BlockCopy(bytes, 0, packet, r * 6, 6);

        var targets = new HashSet<IPAddress> { IPAddress.Broadcast };
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up))
        {
            foreach (var u in n.GetIPProperties().UnicastAddresses.Where(u => u.Address.AddressFamily == AddressFamily.InterNetwork))
            {
                var ip = u.Address.GetAddressBytes();
                var mask = u.IPv4Mask.GetAddressBytes();
                targets.Add(new IPAddress(ip.Select((b, i) => (byte)(b | ~mask[i])).ToArray()));
            }
        }
        var sent = 0;
        using var udp = new UdpClient { EnableBroadcast = true };
        foreach (var t in targets)
        {
            foreach (var port in new[] { 9, 7 })
            {
                try { udp.Send(packet, packet.Length, new IPEndPoint(t, port)); sent++; }
                catch (SocketException) { /* interface sans diffusion */ }
            }
        }
        Log.Info($"Paquet magique envoyé ({sent} envois) pour un autre PC du réseau");
        return sent;
    }

    // ---------- Réveil programmé (tâche Windows) ----------

    public static void Schedule(string id, DateTimeOffset at, bool system = false)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-zA-Z0-9-]{1,40}$")) throw new ArgumentException("Identifiant invalide.");
        var local = at.ToLocalTime().DateTime;
        var exe = Environment.ProcessPath ?? "MySleepAgent.exe";
        // Service : tâche du compte SYSTEM (marche même sans session ouverte).
        var principal = system
            ? "<UserId>S-1-5-18</UserId><RunLevel>LeastPrivilege</RunLevel>"
            : "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>";
        var xml = $"""
            <?xml version="1.0" encoding="UTF-16"?>
            <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
              <RegistrationInfo><Description>Réveil programmé par MySleep</Description></RegistrationInfo>
              <Triggers>
                <TimeTrigger>
                  <StartBoundary>{local:yyyy-MM-ddTHH:mm:ss}</StartBoundary>
                  <EndBoundary>{local.AddHours(1):yyyy-MM-ddTHH:mm:ss}</EndBoundary>
                  <Enabled>true</Enabled>
                </TimeTrigger>
              </Triggers>
              <Principals><Principal id="Author">{principal}</Principal></Principals>
              <Settings>
                <WakeToRun>true</WakeToRun>
                <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
                <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
                <StartWhenAvailable>false</StartWhenAvailable>
                <DeleteExpiredTaskAfter>PT1H</DeleteExpiredTaskAfter>
                <ExecutionTimeLimit>PT1M</ExecutionTimeLimit>
                <Enabled>true</Enabled>
              </Settings>
              <Actions Context="Author"><Exec><Command>{SecurityElement.Escape(exe)}</Command><Arguments>--woken</Arguments></Exec></Actions>
            </Task>
            """;
        var file = Path.Combine(Path.GetTempPath(), $"mysleep-wake-{id}.xml");
        File.WriteAllText(file, xml, System.Text.Encoding.Unicode);
        try
        {
            RunSchtasks($"/Create /F /TN \"{TaskFolder}\\Reveil-{id}\" /XML \"{file}\"");
        }
        finally
        {
            File.Delete(file);
        }
        Log.Info($"Réveil programmé le {local:dd/MM/yyyy HH:mm}");
    }

    public static void Unschedule(string id)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-zA-Z0-9-]{1,40}$")) return;
        try { RunSchtasks($"/Delete /F /TN \"{TaskFolder}\\Reveil-{id}\""); } catch (Exception ex) { Log.Warn(ex.Message); }
    }

    private static void RunSchtasks(string args)
    {
        var psi = new ProcessStartInfo("schtasks", args)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true,
        };
        using var p = Process.Start(psi)!;
        var err = p.StandardError.ReadToEnd();
        p.WaitForExit(10000);
        if (p.ExitCode != 0) throw new InvalidOperationException($"Planificateur de tâches : {err.Trim()}");
    }

    /// <summary>Met le PC en veille (pour le test de réveil demandé depuis le site).</summary>
    public static bool SleepNow() => Application.SetSuspendState(PowerState.Suspend, false, false);

    // ---------- Windows ----------

    [StructLayout(LayoutKind.Sequential)]
    private struct SYSTEM_POWER_CAPABILITIES
    {
        [MarshalAs(UnmanagedType.U1)] public bool PowerButtonPresent, SleepButtonPresent, LidPresent, SystemS1, SystemS2, SystemS3, SystemS4, SystemS5,
            HiberFilePresent, FullWake, VideoDimPresent, ApmPresent, UpsPresent, ThermalControl, ProcessorThrottle;
        public byte ProcessorMinThrottle, ProcessorMaxThrottle;
        [MarshalAs(UnmanagedType.U1)] public bool FastSystemS4, Hiberboot, WakeAlarmPresent, AoAc, DiskSpinDown;
        public byte HiberFileType;
        [MarshalAs(UnmanagedType.U1)] public bool AoAcConnectivitySupported;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public byte[] spare3;
        [MarshalAs(UnmanagedType.U1)] public bool SystemBatteriesPresent, BatteriesAreShortTerm;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 9)] public int[] BatteryScale;
        public int AcOnLineWake, SoftLidWake, RtcWake, MinDeviceWakeState, DefaultLowLatencyWake;
    }

    [DllImport("powrprof.dll")] private static extern bool GetPwrCapabilities(ref SYSTEM_POWER_CAPABILITIES caps);
    [DllImport("powrprof.dll")] private static extern uint PowerGetActiveScheme(nint root, out nint scheme);
    [DllImport("powrprof.dll")] private static extern uint PowerReadACValueIndex(nint root, nint scheme, ref Guid sub, ref Guid setting, out uint value);
    [DllImport("kernel32.dll")] private static extern nint LocalFree(nint mem);
}

/// <summary>Messages de réveil reçus du site (liste fermée, voir LiveChannel.WakeMessages).</summary>
internal sealed class WakeHandler(Func<object, Task> send, Action<Action> onUi, bool systemTask = false)
{
    public async Task HandleAsync(string type, JsonElement msg)
    {
        var id = msg.TryGetProperty("id", out var i) ? i.GetString() ?? "" : "";
        try
        {
            switch (type)
            {
                case "wake-diagnose":
                    await send(new { type = "wake-report", id, report = await Task.Run(WakeAgent.Diagnose) });
                    break;
                case "wake-send":
                    var sent = WakeAgent.SendMagicPacket(msg.GetProperty("mac").GetString() ?? "");
                    await send(new { type = "wake-sent", id, ok = sent > 0 });
                    break;
                case "wake-schedule":
                    if (msg.TryGetProperty("cancel", out var c) && c.ValueKind == JsonValueKind.True)
                    {
                        WakeAgent.Unschedule(id);
                        await send(new { type = "wake-scheduled", id, ok = true, cancelled = true });
                    }
                    else
                    {
                        WakeAgent.Schedule(id, DateTimeOffset.FromUnixTimeMilliseconds(msg.GetProperty("at").GetInt64()), systemTask);
                        await send(new { type = "wake-scheduled", id, ok = true });
                    }
                    break;
                case "wake-test":
                    // Minuterie : on programme un réveil dans « delay » secondes, puis veille.
                    // Réseau : simple veille, le relais enverra le paquet magique.
                    var mode = msg.GetProperty("mode").GetString();
                    if (mode == "timer")
                        WakeAgent.Schedule(id, DateTimeOffset.UtcNow.AddSeconds(Math.Clamp(msg.GetProperty("delay").GetInt32(), 60, 600)), systemTask);
                    await send(new { type = "wake-test-started", id, ok = true });
                    await Task.Delay(4000); // le temps que le site reçoive la réponse
                    onUi(() =>
                    {
                        Log.Info($"Test de réveil ({mode}) : mise en veille demandée depuis le site");
                        if (!WakeAgent.SleepNow()) Log.Warn("Windows a refusé la mise en veille");
                    });
                    break;
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"Réveil ({type}) : {ex.Message}");
            await send(new { type = type switch { "wake-diagnose" => "wake-report", "wake-send" => "wake-sent", "wake-schedule" => "wake-scheduled", _ => "wake-test-started" }, id, ok = false, error = ex.Message });
        }
    }
}
