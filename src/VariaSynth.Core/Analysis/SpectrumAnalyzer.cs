using VariaSynth.Core.Audio;

namespace VariaSynth.Core.Analysis;

/// <summary>Centre frequencies of the studio's 10-band graphic equaliser (octave spaced).</summary>
public static class EqBands
{
    public static readonly IReadOnlyList<double> Frequencies = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

    public static int Count => Frequencies.Count;
}

/// <summary>Long-term average spectrum (LTAS) summarised on a 1/6-octave grid.</summary>
public sealed record SpectrumProfile(float[] FrequenciesHz, float[] LevelsDb, double[] BandLevelsDb, double CentroidHz);

public static class SpectrumAnalyzer
{
    private const int FftSize = 4096;
    private const double MinFrequency = 40;
    private const double MaxFrequency = 16000;

    /// <summary>
    /// Averages the power spectrum of frames louder than <paramref name="gateDb"/> and returns it relative
    /// to its own peak (0 dB). Band levels use the same reference so they can be compared across recordings.
    /// </summary>
    public static SpectrumProfile Analyze(float[] samples, int sampleRate, double gateDb)
    {
        int hop = FftSize / 2;
        int bins = FftSize / 2 + 1;
        var power = new double[bins];
        var re = new double[FftSize];
        var im = new double[FftSize];
        var window = new double[FftSize];
        for (int i = 0; i < FftSize; i++)
        {
            window[i] = 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / (FftSize - 1));
        }

        int used = 0;
        for (int start = 0; start + FftSize <= samples.Length; start += hop)
        {
            var frame = samples.AsSpan(start, FftSize);
            if (Dsp.PowerToDb(Dsp.MeanSquare(frame)) < gateDb)
            {
                continue;
            }

            for (int i = 0; i < FftSize; i++)
            {
                re[i] = frame[i] * window[i];
                im[i] = 0;
            }

            Fft.Forward(re, im);
            for (int k = 0; k < bins; k++)
            {
                power[k] += re[k] * re[k] + im[k] * im[k];
            }

            used++;
        }

        if (used == 0)
        {
            // Too short (or too quiet) for full frames: analyse whatever is there as one zero-padded frame.
            Array.Clear(re);
            Array.Clear(im);
            int count = Math.Min(samples.Length, FftSize);
            for (int i = 0; i < count; i++)
            {
                re[i] = samples[i] * window[i];
            }

            Fft.Forward(re, im);
            for (int k = 0; k < bins; k++)
            {
                power[k] = re[k] * re[k] + im[k] * im[k];
            }

            used = 1;
        }

        double binHz = (double)sampleRate / FftSize;
        double nyquist = sampleRate / 2.0;

        var freqs = new List<float>();
        var levels = new List<double>();
        for (double f = MinFrequency; f <= Math.Min(MaxFrequency, nyquist * 0.98); f *= Math.Pow(2, 1.0 / 6))
        {
            freqs.Add((float)f);
            levels.Add(BandPower(power, binHz, f * Math.Pow(2, -1.0 / 12), f * Math.Pow(2, 1.0 / 12)));
        }

        var bandPowers = EqBands.Frequencies
            .Select(f => f * Math.Sqrt(2) < nyquist ? BandPower(power, binHz, f / Math.Sqrt(2), f * Math.Sqrt(2)) : 0)
            .ToArray();

        double reference = Math.Max(1e-20, levels.Count > 0 ? levels.Max() : 1);
        var levelsDb = levels.Select(p => (float)Dsp.Round(Math.Max(-100, Dsp.PowerToDb(p / reference)))).ToArray();
        var bandDb = bandPowers.Select(p => Dsp.Round(Math.Max(-100, Dsp.PowerToDb(p / reference)))).ToArray();

        double weighted = 0, total = 0;
        for (int k = 1; k < bins; k++)
        {
            double f = k * binHz;
            if (f < 50 || f > 8000)
            {
                continue;
            }

            weighted += f * power[k];
            total += power[k];
        }

        return new SpectrumProfile([.. freqs], levelsDb, bandDb, total > 0 ? Math.Round(weighted / total) : 0);
    }

    // Mean power of the bins inside [lo, hi]; falls back to the nearest bin for bands narrower than a bin.
    private static double BandPower(double[] power, double binHz, double lo, double hi)
    {
        int first = (int)Math.Ceiling(lo / binHz);
        int last = Math.Min(power.Length - 1, (int)Math.Floor(hi / binHz));
        if (last < first)
        {
            int nearest = Math.Clamp((int)Math.Round((lo + hi) / 2 / binHz), 0, power.Length - 1);
            return power[nearest];
        }

        double sum = 0;
        for (int k = first; k <= last; k++)
        {
            sum += power[k];
        }

        return sum / (last - first + 1);
    }
}
