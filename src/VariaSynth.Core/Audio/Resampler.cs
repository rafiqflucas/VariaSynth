namespace VariaSynth.Core.Audio;

/// <summary>
/// Band-limited sample-rate conversion using a Blackman-windowed sinc kernel.
/// The kernel is tabulated once per call so the inner loop is a table lookup.
/// </summary>
public static class Resampler
{
    private const int ZeroCrossings = 16;
    private const int TableResolution = 512;

    public static float[] Resample(ReadOnlySpan<float> input, int fromRate, int toRate)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(fromRate);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(toRate);
        if (fromRate == toRate)
        {
            return input.ToArray();
        }

        double ratio = (double)toRate / fromRate;
        int outLength = (int)Math.Floor(input.Length * ratio);
        var output = new float[outLength];

        // Cut off slightly below the lower Nyquist frequency to leave room for the transition band.
        double cutoff = Math.Min(1.0, ratio) * 0.95;
        double halfWidth = ZeroCrossings / cutoff;
        var table = BuildKernel(cutoff, halfWidth, out double tableStep);

        for (int n = 0; n < outLength; n++)
        {
            double t = n / ratio;
            int first = Math.Max(0, (int)Math.Ceiling(t - halfWidth));
            int last = Math.Min(input.Length - 1, (int)Math.Floor(t + halfWidth));
            double acc = 0;
            for (int k = first; k <= last; k++)
            {
                double pos = Math.Abs(t - k) * tableStep;
                int i = (int)pos;
                double frac = pos - i;
                double h = table[i] + (table[i + 1] - table[i]) * frac;
                acc += input[k] * h;
            }

            output[n] = (float)acc;
        }

        return output;
    }

    public static AudioClip Resample(AudioClip clip, int toRate) =>
        clip.SampleRate == toRate ? clip : new AudioClip(Resample(clip.Samples, clip.SampleRate, toRate), toRate);

    private static double[] BuildKernel(double cutoff, double halfWidth, out double step)
    {
        int size = (int)Math.Ceiling(halfWidth * TableResolution) + 2;
        step = TableResolution;
        var table = new double[size];
        for (int i = 0; i < size; i++)
        {
            double x = i / step;
            if (x >= halfWidth)
            {
                table[i] = 0;
                continue;
            }

            double sinc = x == 0 ? 1 : Math.Sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
            double w = Blackman(x / halfWidth);
            table[i] = cutoff * sinc * w;
        }

        return table;
    }

    // Blackman window evaluated on |u| in [0, 1], where 0 is the centre of the kernel.
    private static double Blackman(double u) =>
        0.42 + 0.5 * Math.Cos(Math.PI * u) + 0.08 * Math.Cos(2 * Math.PI * u);
}
