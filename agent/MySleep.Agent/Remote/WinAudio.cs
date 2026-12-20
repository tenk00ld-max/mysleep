using MySleep.Core;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace MySleep.Agent.Remote;

/// <summary>
/// Son du PC : ce qui sort des haut-parleurs par défaut, capturé en boucle (WASAPI loopback).
/// Converti en 48 kHz stéréo 16 bits pour l'encodeur Opus. Le micro n'est jamais ouvert.
/// </summary>
internal sealed class WinAudio : IAudioSource
{
    public event Action<short[]>? Samples;

    private WasapiLoopbackCapture? _capture;
    private WaveFormat? _format;
    private double _position; // position fractionnaire pour le rééchantillonnage
    private float _lastL, _lastR;

    public void Start()
    {
        _capture = new WasapiLoopbackCapture();
        _format = _capture.WaveFormat;
        CoreLog.Info($"Son : {_format.SampleRate} Hz, {_format.Channels} canaux, {_format.BitsPerSample} bits ({_format.Encoding})");
        _capture.DataAvailable += OnData;
        _capture.RecordingStopped += (_, e) => { if (e.Exception != null) CoreLog.Warn($"Son arrêté : {e.Exception.Message}"); };
        _capture.StartRecording();
    }

    private void OnData(object? sender, WaveInEventArgs e)
    {
        var f = _format!;
        if (e.BytesRecorded == 0) return;
        var bytesPerSample = f.BitsPerSample / 8;
        var frameBytes = bytesPerSample * f.Channels;
        var frames = e.BytesRecorded / frameBytes;
        var isFloat = f.Encoding == WaveFormatEncoding.IeeeFloat
            || (f.Encoding == WaveFormatEncoding.Extensible && f.BitsPerSample == 32);

        float Read(int frame, int channel)
        {
            var o = frame * frameBytes + Math.Min(channel, f.Channels - 1) * bytesPerSample;
            return f.BitsPerSample switch
            {
                32 when isFloat => BitConverter.ToSingle(e.Buffer, o),
                32 => BitConverter.ToInt32(e.Buffer, o) / 2147483648f,
                24 => ((e.Buffer[o] << 8 | e.Buffer[o + 1] << 16 | e.Buffer[o + 2] << 24) >> 8) / 8388608f,
                16 => BitConverter.ToInt16(e.Buffer, o) / 32768f,
                _ => 0,
            };
        }

        // Rééchantillonnage linéaire vers 48 kHz (souvent inutile : Windows mixe déjà en 48 kHz).
        var step = f.SampleRate / 48000.0;
        var output = new List<short>((int)(frames / step * 2) + 4);
        while (_position < frames)
        {
            var i = (int)_position;
            var frac = (float)(_position - i);
            var l0 = i == 0 ? _lastL : Read(i - 1, 0);
            var r0 = i == 0 ? _lastR : Read(i - 1, 1);
            var l1 = Read(i, 0);
            var r1 = Read(i, 1);
            output.Add(ToShort(l0 + (l1 - l0) * frac));
            output.Add(ToShort(r0 + (r1 - r0) * frac));
            _position += step;
        }
        _position -= frames;
        _lastL = Read(frames - 1, 0);
        _lastR = Read(frames - 1, 1);
        Samples?.Invoke(output.ToArray());
    }

    private static short ToShort(float v) => (short)Math.Clamp(v * 32767f, -32768f, 32767f);

    public void Stop()
    {
        try { _capture?.StopRecording(); } catch { /* déjà arrêté */ }
    }

    public void Dispose()
    {
        Stop();
        _capture?.Dispose();
        _capture = null;
    }
}
