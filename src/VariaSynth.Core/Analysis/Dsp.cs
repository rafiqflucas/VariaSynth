namespace VariaSynth.Core.Analysis;

/// <summary>Small numeric helpers shared by the analysers. All dB values are clamped to stay finite (JSON-safe).</summary>
internal static class Dsp
{
    public const double FloorDb = -120;

    public static double PowerToDb(double power) => power > 1e-12 ? Math.Max(FloorDb, 10 * Math.Log10(power)) : FloorDb;

    public static double AmplitudeToDb(double amplitude) => amplitude > 1e-6 ? Math.Max(FloorDb, 20 * Math.Log10(amplitude)) : FloorDb;

    public static double DbToAmplitude(double db) => Math.Pow(10, db / 20);

    /// <summary>Linear-interpolated percentile (<paramref name="p"/> in [0, 1]). Returns <see cref="FloorDb"/> for empty input.</summary>
    public static double Percentile(IEnumerable<double> values, double p)
    {
        var sorted = values.ToArray();
        if (sorted.Length == 0)
        {
            return FloorDb;
        }

        Array.Sort(sorted);
        double rank = Math.Clamp(p, 0, 1) * (sorted.Length - 1);
        int lo = (int)Math.Floor(rank);
        int hi = Math.Min(sorted.Length - 1, lo + 1);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
    }

    /// <summary>RMS level in dB of consecutive frames.</summary>
    public static double[] FrameLevelsDb(ReadOnlySpan<float> samples, int frameLength, int hop)
    {
        if (samples.Length < frameLength)
        {
            return [PowerToDb(MeanSquare(samples))];
        }

        int count = (samples.Length - frameLength) / hop + 1;
        var levels = new double[count];
        for (int i = 0; i < count; i++)
        {
            levels[i] = PowerToDb(MeanSquare(samples.Slice(i * hop, frameLength)));
        }

        return levels;
    }

    public static double MeanSquare(ReadOnlySpan<float> samples)
    {
        if (samples.IsEmpty)
        {
            return 0;
        }

        double sum = 0;
        foreach (var s in samples)
        {
            sum += s * s;
        }

        return sum / samples.Length;
    }

    public static double Round(double value, int digits = 1) => Math.Round(value, digits, MidpointRounding.AwayFromZero);
}
