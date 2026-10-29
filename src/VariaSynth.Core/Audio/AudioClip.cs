namespace VariaSynth.Core.Audio;

/// <summary>Mono floating-point audio held in memory. Samples are nominally in [-1, 1].</summary>
public sealed class AudioClip
{
    public AudioClip(float[] samples, int sampleRate)
    {
        ArgumentNullException.ThrowIfNull(samples);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(sampleRate);
        Samples = samples;
        SampleRate = sampleRate;
    }

    public float[] Samples { get; }

    public int SampleRate { get; }

    public double DurationSeconds => (double)Samples.Length / SampleRate;
}
