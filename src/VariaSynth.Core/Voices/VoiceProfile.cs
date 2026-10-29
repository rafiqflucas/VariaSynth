using VariaSynth.Core.Analysis;

namespace VariaSynth.Core.Voices;

/// <summary>A custom voice: the reference recording's summary plus the user's tuning.</summary>
public sealed record VoiceProfile
{
    public string Id { get; init; } = "";

    public string Name { get; init; } = "";

    public string ScriptId { get; init; } = "";

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }

    /// <summary>The uploader confirmed they are the speaker or have the speaker's permission.</summary>
    public bool ConsentConfirmed { get; init; }

    public DateTimeOffset? ConsentAt { get; init; }

    /// <summary>Avatar colour, as a CSS hex string.</summary>
    public string Color { get; init; } = "#7c5cff";

    public TuningSettings Settings { get; init; } = new();

    public VoiceSummary Summary { get; init; } = new();

    /// <summary>Remote voice ids created by cloning engines, keyed by engine id.</summary>
    public Dictionary<string, string> EngineVoiceIds { get; init; } = [];
}

/// <summary>A piece of text spoken with a custom voice.</summary>
public sealed record SpeechClip
{
    public string Id { get; init; } = "";

    public string VoiceId { get; init; } = "";

    public string Text { get; init; } = "";

    public string EngineId { get; init; } = "";

    public DateTimeOffset CreatedAt { get; init; }

    public double DurationSeconds { get; init; }

    /// <summary>Correction that moves a non-cloning engine's output toward the custom voice, if requested.</summary>
    public VoiceMatch? Match { get; init; }
}

/// <summary>Pitch and EQ offsets applied on top of the studio tuning when playing a clip.</summary>
public sealed record VoiceMatch(double PitchSemitones, double[] Eq);
