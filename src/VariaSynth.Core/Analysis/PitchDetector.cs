using VariaSynth.Core.Audio;

namespace VariaSynth.Core.Analysis;

/// <summary>Frame-by-frame fundamental frequency estimate. <c>F0[i] == 0</c> means unvoiced.</summary>
public sealed record PitchTrack(double HopSeconds, float[] F0, float[] Periodicity, float[] LevelDb)
{
    public int FrameCount => F0.Length;

    public IEnumerable<float> VoicedF0 => F0.Where(f => f > 0);
}

public sealed record PitchDetectorOptions
{
    public double MinF0 { get; init; } = 60;

    public double MaxF0 { get; init; } = 500;

    public double HopSeconds { get; init; } = 0.01;

    /// <summary>YIN absolute threshold on the cumulative mean normalised difference.</summary>
    public double Threshold { get; init; } = 0.15;

    /// <summary>Frames quieter than the loud speech level minus this many dB are treated as unvoiced.</summary>
    public double VoicingRangeDb { get; init; } = 30;
}

/// <summary>
/// YIN pitch detector (de Cheveigné &amp; Kawahara, 2002). The difference function is computed
/// from an FFT cross-correlation, and the track is cleaned up for octave jumps and blips.
/// </summary>
public static class PitchDetector
{
    private const int AnalysisRate = 16000;

    public static PitchTrack Detect(float[] samples, int sampleRate, PitchDetectorOptions? options = null)
    {
        options ??= new PitchDetectorOptions();
        float[] x = sampleRate > AnalysisRate ? Resampler.Resample(samples, sampleRate, AnalysisRate) : samples;
        int rate = Math.Min(sampleRate, AnalysisRate);

        int hop = Math.Max(1, (int)Math.Round(options.HopSeconds * rate));
        int maxLag = (int)Math.Ceiling(rate / options.MinF0);
        int minLag = Math.Max(2, (int)Math.Floor(rate / options.MaxF0));
        int window = Math.Max(maxLag, (int)Math.Round(0.025 * rate));
        int span = window + maxLag;
        int fftSize = Fft.NextPowerOfTwo(span);
        int frames = x.Length / hop + 1;

        var f0 = new float[frames];
        var periodicity = new float[frames];
        var level = new float[frames];

        var re = new double[fftSize];
        var im = new double[fftSize];
        var cRe = new double[fftSize];
        var cIm = new double[fftSize];
        var frame = new double[span];
        var prefix = new double[span + 1];
        var cmnd = new double[maxLag + 1];

        for (int i = 0; i < frames; i++)
        {
            int start = i * hop - span / 2;
            for (int j = 0; j < span; j++)
            {
                int k = start + j;
                frame[j] = k >= 0 && k < x.Length ? x[k] : 0;
            }

            prefix[0] = 0;
            for (int j = 0; j < span; j++)
            {
                prefix[j + 1] = prefix[j] + frame[j] * frame[j];
            }

            double energy = prefix[window];
            level[i] = (float)Dsp.PowerToDb(energy / window);
            if (energy < 1e-10)
            {
                continue;
            }

            CrossCorrelate(frame, window, re, im, cRe, cIm);

            // Difference function d(tau) = e(0) + e(tau) - 2 r(tau), normalised cumulatively (YIN step 3).
            cmnd[0] = 1;
            double running = 0;
            for (int tau = 1; tau <= maxLag; tau++)
            {
                double eTau = prefix[tau + window] - prefix[tau];
                double d = Math.Max(0, energy + eTau - 2 * cRe[tau]);
                running += d;
                cmnd[tau] = running > 0 ? d * tau / running : 1;
            }

            int best = -1;
            for (int tau = minLag; tau <= maxLag; tau++)
            {
                if (cmnd[tau] < options.Threshold)
                {
                    while (tau + 1 <= maxLag && cmnd[tau + 1] < cmnd[tau])
                    {
                        tau++;
                    }

                    best = tau;
                    break;
                }
            }

            if (best < 0)
            {
                // No dip below the threshold: accept the global minimum only if it is reasonably periodic.
                int argMin = minLag;
                for (int tau = minLag + 1; tau <= maxLag; tau++)
                {
                    if (cmnd[tau] < cmnd[argMin])
                    {
                        argMin = tau;
                    }
                }

                if (cmnd[argMin] < options.Threshold * 1.8)
                {
                    best = argMin;
                }
                else
                {
                    periodicity[i] = (float)Math.Clamp(1 - cmnd[argMin], 0, 1);
                    continue;
                }
            }

            double refined = best;
            if (best > minLag && best < maxLag)
            {
                double a = cmnd[best - 1], b = cmnd[best], c = cmnd[best + 1];
                double denom = a - 2 * b + c;
                if (Math.Abs(denom) > 1e-12)
                {
                    refined = best + Math.Clamp(0.5 * (a - c) / denom, -1, 1);
                }
            }

            f0[i] = (float)(rate / refined);
            periodicity[i] = (float)Math.Clamp(1 - cmnd[best], 0, 1);
        }

        ApplyVoicingGate(f0, level, options.VoicingRangeDb);
        FixOctaveErrors(f0);
        MedianSmooth(f0);
        RemoveShortRuns(f0, minFrames: 3);
        return new PitchTrack(hop / (double)rate, f0, periodicity, level);
    }

    // Computes r(tau) = sum_{j<window} frame[j] * frame[j + tau] using one packed complex FFT.
    private static void CrossCorrelate(double[] frame, int window, double[] re, double[] im, double[] cRe, double[] cIm)
    {
        int n = re.Length;
        Array.Clear(re);
        Array.Clear(im);
        for (int j = 0; j < frame.Length; j++)
        {
            im[j] = frame[j]; // b: the full span
            if (j < window)
            {
                re[j] = frame[j]; // a: the integration window
            }
        }

        Fft.Forward(re, im);

        // Unpack A = FFT(a) and B = FFT(b) from Z = FFT(a + i b), then form conj(A) * B.
        for (int k = 0; k < n; k++)
        {
            int m = (n - k) & (n - 1);
            double aRe = 0.5 * (re[k] + re[m]);
            double aIm = 0.5 * (im[k] - im[m]);
            double bRe = 0.5 * (im[k] + im[m]);
            double bIm = -0.5 * (re[k] - re[m]);
            cRe[k] = aRe * bRe + aIm * bIm;
            cIm[k] = aRe * bIm - aIm * bRe;
        }

        Fft.Inverse(cRe, cIm);
    }

    private static void ApplyVoicingGate(float[] f0, float[] level, double rangeDb)
    {
        var loud = Dsp.Percentile(level.Where(l => l > -119).Select(l => (double)l), 0.95);
        double gate = Math.Max(-55, loud - rangeDb);
        for (int i = 0; i < f0.Length; i++)
        {
            if (level[i] < gate)
            {
                f0[i] = 0;
            }
        }
    }

    // Halve or double frames that jump about an octave away from their voiced neighbourhood.
    private static void FixOctaveErrors(float[] f0)
    {
        const int radius = 15;
        var corrected = (float[])f0.Clone();
        var neighbours = new List<double>(2 * radius + 1);
        for (int i = 0; i < f0.Length; i++)
        {
            if (f0[i] <= 0)
            {
                continue;
            }

            neighbours.Clear();
            for (int j = Math.Max(0, i - radius); j <= Math.Min(f0.Length - 1, i + radius); j++)
            {
                if (f0[j] > 0)
                {
                    neighbours.Add(f0[j]);
                }
            }

            if (neighbours.Count < 5)
            {
                continue;
            }

            double median = Dsp.Percentile(neighbours, 0.5);
            double ratio = f0[i] / median;
            if (ratio > 1.75)
            {
                corrected[i] = f0[i] / 2;
            }
            else if (ratio < 0.58)
            {
                corrected[i] = f0[i] * 2;
            }
        }

        corrected.CopyTo(f0, 0);
    }

    private static void MedianSmooth(float[] f0)
    {
        var smoothed = (float[])f0.Clone();
        Span<float> window = stackalloc float[5];
        for (int i = 0; i < f0.Length; i++)
        {
            if (f0[i] <= 0)
            {
                continue;
            }

            int count = 0;
            for (int j = i - 2; j <= i + 2; j++)
            {
                if (j >= 0 && j < f0.Length && f0[j] > 0)
                {
                    window[count++] = f0[j];
                }
            }

            var used = window[..count];
            used.Sort();
            smoothed[i] = used[count / 2];
        }

        smoothed.CopyTo(f0, 0);
    }

    private static void RemoveShortRuns(float[] f0, int minFrames)
    {
        int i = 0;
        while (i < f0.Length)
        {
            if (f0[i] <= 0)
            {
                i++;
                continue;
            }

            int start = i;
            while (i < f0.Length && f0[i] > 0)
            {
                i++;
            }

            if (i - start < minFrames)
            {
                Array.Clear(f0, start, i - start);
            }
        }
    }
}
