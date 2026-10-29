using VariaSynth.Core.Analysis;

namespace VariaSynth.Core.Voices;

/// <summary>
/// How a voice is shaped in the studio. The browser applies these in real time; the server only stores
/// and validates them. Ranges here must match <c>web/src/audio/settings.ts</c>.
/// </summary>
public sealed record TuningSettings
{
    /// <summary>Pitch shift in semitones (-12..12).</summary>
    public double Pitch { get; init; }

    /// <summary>Formant (timbre / vocal-tract size) shift in semitones (-6..6).</summary>
    public double Formant { get; init; }

    /// <summary>Speaking-rate multiplier without changing pitch (0.5..2).</summary>
    public double Speed { get; init; } = 1;

    /// <summary>Scales pitch movement around the median: 0 = monotone, 1 = natural, 2 = exaggerated.</summary>
    public double Intonation { get; init; } = 1;

    /// <summary>Vibrato depth in cents (0..100).</summary>
    public double Vibrato { get; init; }

    /// <summary>Breathy noise added under the voice (0..1).</summary>
    public double Breath { get; init; }

    /// <summary>Gain of each band in <see cref="EqBands"/> in dB (-12..12).</summary>
    public double[] Eq { get; init; } = new double[EqBands.Count];

    /// <summary>Saturation amount (0..1).</summary>
    public double Drive { get; init; }

    /// <summary>Compression amount (0..1).</summary>
    public double Compress { get; init; }

    /// <summary>Reverb wet mix (0..1).</summary>
    public double Reverb { get; init; }

    /// <summary>Reverb room size (0..1).</summary>
    public double Room { get; init; } = 0.4;

    /// <summary>Output gain in dB (-24..12).</summary>
    public double Output { get; init; }

    public static TuningSettings Default { get; } = new();

    /// <summary>Returns a copy with every value finite and inside its documented range.</summary>
    public TuningSettings Sanitize() => this with
    {
        Pitch = Clamp(Pitch, -12, 12, 0),
        Formant = Clamp(Formant, -6, 6, 0),
        Speed = Clamp(Speed, 0.5, 2, 1),
        Intonation = Clamp(Intonation, 0, 2, 1),
        Vibrato = Clamp(Vibrato, 0, 100, 0),
        Breath = Clamp(Breath, 0, 1, 0),
        Eq = Enumerable.Range(0, EqBands.Count)
            .Select(i => Eq is not null && i < Eq.Length ? Clamp(Eq[i], -12, 12, 0) : 0)
            .ToArray(),
        Drive = Clamp(Drive, 0, 1, 0),
        Compress = Clamp(Compress, 0, 1, 0),
        Reverb = Clamp(Reverb, 0, 1, 0),
        Room = Clamp(Room, 0, 1, 0.4),
        Output = Clamp(Output, -24, 12, 0),
    };

    private static double Clamp(double value, double min, double max, double fallback) =>
        double.IsFinite(value) ? Math.Round(Math.Clamp(value, min, max), 3) : fallback;
}
