namespace VariaSynth.Core.Analysis;

public static class QualityStatus
{
    public const string Good = "good";
    public const string Warning = "warning";
    public const string Problem = "problem";
}

public sealed record QualityCheck(string Id, string Label, string Status, string Message);

public sealed record PitchStats
{
    public double MedianHz { get; init; }

    public double MeanHz { get; init; }

    /// <summary>5th percentile of voiced F0.</summary>
    public double LowHz { get; init; }

    /// <summary>95th percentile of voiced F0.</summary>
    public double HighHz { get; init; }

    public double RangeSemitones { get; init; }

    public double VoicedPercent { get; init; }

    /// <summary>Plain-language register, e.g. "Low-mid".</summary>
    public string Register { get; init; } = "";

    /// <summary>Nearest musical note to the median pitch, e.g. "A2".</summary>
    public string Note { get; init; } = "";
}

/// <summary>Levels of the recording as it was captured (before any normalisation).</summary>
public sealed record LevelStats
{
    public double PeakDb { get; init; }

    /// <summary>Loud-speech level: 95th percentile of 20 ms frame RMS.</summary>
    public double SpeechLevelDb { get; init; }

    /// <summary>Background level: 10th percentile of 20 ms frame RMS.</summary>
    public double NoiseFloorDb { get; init; }

    public double SnrDb { get; init; }

    public double ClippingPercent { get; init; }
}

/// <summary>The compact part of an analysis that travels with every voice profile.</summary>
public sealed record VoiceSummary
{
    public double DurationSeconds { get; init; }

    public int SampleRate { get; init; }

    public PitchStats Pitch { get; init; } = new();

    public LevelStats Levels { get; init; } = new();

    public double? WordsPerMinute { get; init; }

    public double SpectralCentroidHz { get; init; }

    /// <summary>Long-term level of each EQ band (see <see cref="EqBands"/>), relative to the spectrum peak.</summary>
    public double[] BandLevelsDb { get; init; } = [];

    public double NormalizationGainDb { get; init; }

    public double TrimmedSeconds { get; init; }

    public IReadOnlyList<QualityCheck> Checks { get; init; } = [];

    /// <summary>"good", "fair" or "poor".</summary>
    public string OverallQuality { get; init; } = "good";
}

public sealed record PitchContour(double HopSeconds, float[] F0);

public sealed record SpectrumData(float[] FrequenciesHz, float[] LevelsDb);

/// <summary>Everything the studio needs to re-synthesise a recording: summary, F0 contour, spectrum and PSOLA marks.</summary>
public sealed record VoiceAnalysis
{
    public int SampleRate { get; init; }

    public double DurationSeconds { get; init; }

    public VoiceSummary Summary { get; init; } = new();

    public PitchContour Contour { get; init; } = new(0.01, []);

    public SpectrumData Spectrum { get; init; } = new([], []);

    public PitchMarks Marks { get; init; } = new([], [], []);
}
