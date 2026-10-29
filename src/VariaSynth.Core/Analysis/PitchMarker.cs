using VariaSynth.Core.Audio;

namespace VariaSynth.Core.Analysis;

/// <summary>
/// Analysis epochs for pitch-synchronous overlap-add (PSOLA). Each mark is the centre of a grain
/// of ±<see cref="Periods"/> samples. Voiced marks sit on glottal pulses; unvoiced marks are evenly spaced.
/// </summary>
public sealed record PitchMarks(int[] Positions, float[] Periods, int[] Voiced)
{
    public int Count => Positions.Length;
}

public static class PitchMarker
{
    private const double UnvoicedHopSeconds = 0.005;

    public static PitchMarks Compute(float[] samples, int sampleRate, PitchTrack track)
    {
        var positions = new List<int>(samples.Length / 100);
        var periods = new List<float>(samples.Length / 100);
        var voiced = new List<int>(samples.Length / 100);
        if (samples.Length == 0)
        {
            return new PitchMarks([], [], []);
        }

        // Peaks of the low-passed signal are a stable, once-per-period landmark for voiced speech.
        var smooth = Biquad.LowPass(sampleRate, 900).FiltFilt(samples);
        double hopSamples = track.HopSeconds * sampleRate;
        int unvoicedHop = Math.Max(16, (int)Math.Round(UnvoicedHopSeconds * sampleRate));
        int n = samples.Length;

        int pos = unvoicedHop / 2;
        while (pos < n)
        {
            double period = PeriodAt(track, pos, hopSamples, sampleRate);
            if (period <= 0)
            {
                positions.Add(pos);
                periods.Add(unvoicedHop);
                voiced.Add(0);
                pos += unvoicedHop;
                continue;
            }

            int regionEnd = VoicedRegionEnd(track, pos, hopSamples, n);
            int polarity = DominantPolarity(smooth, pos, regionEnd);
            int searchEnd = Math.Min(regionEnd, pos + (int)period);
            int mark = ArgMax(smooth, pos, Math.Max(pos + 1, searchEnd), polarity);
            if (positions.Count > 0 && mark - positions[^1] < period * 0.5)
            {
                mark = Math.Min(n - 1, positions[^1] + (int)Math.Round(period * 0.5));
            }

            while (true)
            {
                double p = Math.Max(16, PeriodAt(track, mark, hopSamples, sampleRate, fallback: period));
                positions.Add(mark);
                periods.Add((float)Math.Round(p, 2));
                voiced.Add(1);
                period = p;

                double expected = mark + p;
                if (expected >= regionEnd)
                {
                    break;
                }

                int lo = (int)Math.Max(mark + 0.6 * p, expected - 0.25 * p);
                int hi = (int)Math.Min(n - 1, expected + 0.25 * p);
                if (hi <= lo)
                {
                    break;
                }

                mark = ArgMax(smooth, lo, hi + 1, polarity);
            }

            pos = positions[^1] + (int)Math.Round(period);
        }

        return new PitchMarks([.. positions], [.. periods], [.. voiced]);
    }

    private static double PeriodAt(PitchTrack track, int sample, double hopSamples, int sampleRate, double fallback = 0)
    {
        double frame = sample / hopSamples;
        int i = (int)Math.Floor(frame);
        if (i < 0 || i >= track.FrameCount)
        {
            return fallback;
        }

        float a = track.F0[i];
        float b = i + 1 < track.FrameCount ? track.F0[i + 1] : 0;
        double f;
        if (a > 0 && b > 0)
        {
            f = a + (b - a) * (frame - i);
        }
        else
        {
            // Nearest frame decides voicing at region edges.
            f = frame - i < 0.5 ? a : b;
            if (f <= 0 && fallback > 0)
            {
                f = a > 0 ? a : b;
            }
        }

        return f > 0 ? sampleRate / f : fallback;
    }

    private static int VoicedRegionEnd(PitchTrack track, int sample, double hopSamples, int length)
    {
        int i = (int)Math.Round(sample / hopSamples);
        while (i < track.FrameCount && track.F0[i] > 0)
        {
            i++;
        }

        return (int)Math.Min(length, Math.Round(i * hopSamples));
    }

    private static int DominantPolarity(float[] x, int start, int end)
    {
        double pos = 0, neg = 0;
        for (int i = Math.Max(0, start); i < Math.Min(x.Length, end); i++)
        {
            if (x[i] > pos)
            {
                pos = x[i];
            }
            else if (-x[i] > neg)
            {
                neg = -x[i];
            }
        }

        return neg > pos ? -1 : 1;
    }

    private static int ArgMax(float[] x, int start, int end, int polarity)
    {
        start = Math.Clamp(start, 0, x.Length - 1);
        end = Math.Clamp(end, start + 1, x.Length);
        int best = start;
        float bestValue = float.NegativeInfinity;
        for (int i = start; i < end; i++)
        {
            float v = x[i] * polarity;
            if (v > bestValue)
            {
                bestValue = v;
                best = i;
            }
        }

        return best;
    }
}
