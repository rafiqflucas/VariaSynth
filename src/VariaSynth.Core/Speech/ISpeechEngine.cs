using VariaSynth.Core.Voices;

namespace VariaSynth.Core.Speech;

/// <summary>A numeric engine setting rendered as a knob ("range") or switch ("toggle", 0/1) in the UI.</summary>
public sealed record EngineOption(
    string Key,
    string Label,
    string Type,
    double Min,
    double Max,
    double Step,
    double DefaultValue,
    string? Description = null,
    string? Unit = null);

public sealed record EngineAvailability(bool Available, string Message);

public sealed record SynthesisRequest(
    VoiceProfile Voice,
    string Text,
    string ReferenceAudioPath,
    IReadOnlyDictionary<string, double> Options)
{
    public double Option(string key, double fallback) =>
        Options.TryGetValue(key, out var v) && double.IsFinite(v) ? v : fallback;
}

/// <param name="Wav">The synthesised speech as a WAV file.</param>
/// <param name="EngineVoiceId">A remote voice id the engine created and wants stored on the profile, if any.</param>
public sealed record SynthesisResult(byte[] Wav, string? EngineVoiceId = null);

/// <summary>Turns text into speech for a custom voice. Implementations must be thread-safe.</summary>
public interface ISpeechEngine
{
    string Id { get; }

    string Name { get; }

    string Description { get; }

    /// <summary>True if the engine learns the voice from the reference recording; false for generic voices that VariaSynth matches by tuning.</summary>
    bool ClonesVoice { get; }

    IReadOnlyList<EngineOption> Options { get; }

    Task<EngineAvailability> CheckAvailabilityAsync(CancellationToken ct);

    Task<SynthesisResult> SynthesizeAsync(SynthesisRequest request, CancellationToken ct);

    /// <summary>Releases remote resources (e.g. a cloned voice) when a profile is deleted.</summary>
    Task OnVoiceDeletedAsync(VoiceProfile voice, CancellationToken ct) => Task.CompletedTask;
}
