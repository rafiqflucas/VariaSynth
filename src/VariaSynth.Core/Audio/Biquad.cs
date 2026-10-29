namespace VariaSynth.Core.Audio;

/// <summary>Second-order IIR filter (RBJ cookbook coefficients, transposed direct form II).</summary>
public sealed class Biquad
{
    private readonly double _b0, _b1, _b2, _a1, _a2;

    private Biquad(double b0, double b1, double b2, double a0, double a1, double a2)
    {
        _b0 = b0 / a0;
        _b1 = b1 / a0;
        _b2 = b2 / a0;
        _a1 = a1 / a0;
        _a2 = a2 / a0;
    }

    public static Biquad LowPass(double sampleRate, double cutoffHz, double q = 0.7071)
    {
        double w0 = 2 * Math.PI * Math.Min(cutoffHz, sampleRate * 0.49) / sampleRate;
        double alpha = Math.Sin(w0) / (2 * q);
        double cos = Math.Cos(w0);
        return new Biquad((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
    }

    public static Biquad HighPass(double sampleRate, double cutoffHz, double q = 0.7071)
    {
        double w0 = 2 * Math.PI * Math.Min(cutoffHz, sampleRate * 0.49) / sampleRate;
        double alpha = Math.Sin(w0) / (2 * q);
        double cos = Math.Cos(w0);
        return new Biquad((1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
    }

    public void Process(Span<float> samples)
    {
        double z1 = 0, z2 = 0;
        for (int i = 0; i < samples.Length; i++)
        {
            double x = samples[i];
            double y = _b0 * x + z1;
            z1 = _b1 * x - _a1 * y + z2;
            z2 = _b2 * x - _a2 * y;
            samples[i] = (float)y;
        }
    }

    /// <summary>Zero-phase filtering: runs the filter forwards, then backwards.</summary>
    public float[] FiltFilt(ReadOnlySpan<float> input)
    {
        var buffer = input.ToArray();
        Process(buffer);
        Array.Reverse(buffer);
        Process(buffer);
        Array.Reverse(buffer);
        return buffer;
    }
}
