using System.Buffers.Binary;
using System.Text;
using VariaSynth.Core.Audio;

namespace VariaSynth.Tests;

/// <summary>Deterministic synthetic audio for tests.</summary>
internal static class TestSignals
{
    /// <summary>
    /// A crude but realistic vowel-like voice: an impulse train at <paramref name="f0"/> through three
    /// formant resonators, with syllable-rate amplitude modulation and optional pauses.
    /// </summary>
    public static float[] Voice(int sampleRate, double seconds, Func<double, double> f0, double pauseEvery = 0, double amplitude = 0.5, int seed = 7)
    {
        int n = (int)(seconds * sampleRate);
        var x = new double[n];
        double phase = 0;
        for (int i = 0; i < n; i++)
        {
            phase += f0((double)i / sampleRate) / sampleRate;
            if (phase >= 1)
            {
                phase -= 1;
                x[i] = 1;
            }
        }

        foreach (var (freq, bandwidth) in new[] { (700.0, 90.0), (1220.0, 110.0), (2600.0, 160.0) })
        {
            Resonate(x, sampleRate, freq, bandwidth);
        }

        var rng = new Random(seed);
        double peak = 0;
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / sampleRate;
            double env = 0.65 + 0.35 * Math.Sin(2 * Math.PI * 3.5 * t);
            if (pauseEvery > 0 && t % pauseEvery > pauseEvery - 0.35)
            {
                env = 0;
            }

            x[i] *= env;
            peak = Math.Max(peak, Math.Abs(x[i]));
        }

        var result = new float[n];
        for (int i = 0; i < n; i++)
        {
            result[i] = (float)(x[i] / peak * amplitude + (rng.NextDouble() - 0.5) * 0.0004);
        }

        return result;
    }

    public static float[] Voice(int sampleRate, double seconds, double f0, double pauseEvery = 0, double amplitude = 0.5) =>
        Voice(sampleRate, seconds, _ => f0, pauseEvery, amplitude);

    public static float[] Sine(int sampleRate, double seconds, double frequency, double amplitude = 0.5)
    {
        var x = new float[(int)(seconds * sampleRate)];
        for (int i = 0; i < x.Length; i++)
        {
            x[i] = (float)(amplitude * Math.Sin(2 * Math.PI * frequency * i / sampleRate));
        }

        return x;
    }

    public static float[] Noise(int sampleRate, double seconds, double amplitude, int seed = 3)
    {
        var rng = new Random(seed);
        var x = new float[(int)(seconds * sampleRate)];
        for (int i = 0; i < x.Length; i++)
        {
            x[i] = (float)((rng.NextDouble() * 2 - 1) * amplitude);
        }

        return x;
    }

    public static float[] Concat(params float[][] parts) => parts.SelectMany(p => p).ToArray();

    public static float[] Silence(int sampleRate, double seconds) => new float[(int)(seconds * sampleRate)];

    public static byte[] Wav(float[] samples, int sampleRate) => WavCodec.EncodePcm16(samples, sampleRate);

    /// <summary>Builds a WAV file with an arbitrary format tag / bit depth around raw sample bytes.</summary>
    public static byte[] RawWav(ushort format, int channels, int sampleRate, int bits, byte[] data, uint? dataSizeOverride = null)
    {
        var buffer = new byte[44 + data.Length];
        Encoding.ASCII.GetBytes("RIFF").CopyTo(buffer, 0);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(4), (uint)(36 + data.Length));
        Encoding.ASCII.GetBytes("WAVEfmt ").CopyTo(buffer, 8);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(16), 16);
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(20), format);
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(22), (ushort)channels);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(24), (uint)sampleRate);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(28), (uint)(sampleRate * channels * bits / 8));
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(32), (ushort)(channels * bits / 8));
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(34), (ushort)bits);
        Encoding.ASCII.GetBytes("data").CopyTo(buffer, 36);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(40), dataSizeOverride ?? (uint)data.Length);
        data.CopyTo(buffer, 44);
        return buffer;
    }

    private static void Resonate(double[] x, int sampleRate, double frequency, double bandwidth)
    {
        double r = Math.Exp(-Math.PI * bandwidth / sampleRate);
        double c1 = 2 * r * Math.Cos(2 * Math.PI * frequency / sampleRate);
        double c2 = -r * r;
        double y1 = 0, y2 = 0;
        for (int i = 0; i < x.Length; i++)
        {
            double y = x[i] + c1 * y1 + c2 * y2;
            y2 = y1;
            y1 = y;
            x[i] = y;
        }
    }
}

/// <summary>Files the tests share with the web project, located from the repository root.</summary>
internal static class RepoFiles
{
    public static string Find(string relativePath)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "VariaSynth.sln")))
            {
                return Path.Combine(dir.FullName, relativePath);
            }
        }

        throw new FileNotFoundException($"Could not find the repository root above '{AppContext.BaseDirectory}'.");
    }
}

/// <summary>A temporary directory deleted on dispose.</summary>
internal sealed class TempDirectory : IDisposable
{
    public TempDirectory()
    {
        Path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "variasynth-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path);
    }

    public string Path { get; }

    public void Dispose()
    {
        try
        {
            Directory.Delete(Path, recursive: true);
        }
        catch (IOException)
        {
            // Best effort.
        }
    }
}
