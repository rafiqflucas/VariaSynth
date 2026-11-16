using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Audio;
using VariaSynth.Core.Voices;

namespace VariaSynth.Core.Speech;

public sealed record EngineInfo(
    string Id,
    string Name,
    string Description,
    bool ClonesVoice,
    bool Available,
    string StatusMessage,
    IReadOnlyList<EngineOption> Options);

public sealed record SpeakCommand(string Text, string? Engine, Dictionary<string, double>? Options, bool MatchVoice = true);

/// <summary>Runs speech engines for a voice and stores the results as playable, analysed clips.</summary>
public sealed class SpeechService(
    IEnumerable<ISpeechEngine> engines,
    VoiceLibrary voices,
    VoiceStore store,
    IOptions<VariaSynthOptions> options,
    ILogger<SpeechService>? logger = null)
{
    public const int MaxTextLength = 2000;

    private readonly IReadOnlyList<ISpeechEngine> _engines = engines.ToList();
    private readonly ILogger _logger = logger ?? NullLogger<SpeechService>.Instance;

    public async Task<IReadOnlyList<EngineInfo>> GetEnginesAsync(CancellationToken ct = default)
    {
        var infos = new List<EngineInfo>();
        foreach (var engine in _engines)
        {
            var status = await engine.CheckAvailabilityAsync(ct);
            infos.Add(new EngineInfo(engine.Id, engine.Name, engine.Description, engine.ClonesVoice, status.Available, status.Message, engine.Options));
        }

        return infos;
    }

    public async Task<SpeechClip> SpeakAsync(string voiceId, SpeakCommand command, CancellationToken ct = default)
    {
        var voice = await voices.GetAsync(voiceId, ct);
        string text = (command.Text ?? "").Trim();
        if (text.Length == 0)
        {
            throw new VariaSynthException("Type something for the voice to say.");
        }

        if (text.Length > MaxTextLength)
        {
            throw new VariaSynthException($"Text is limited to {MaxTextLength} characters per clip.");
        }

        var engine = await ResolveEngineAsync(command.Engine, ct);
        var request = new SynthesisRequest(
            voice,
            text,
            voices.GetAudioPath(voiceId, VoiceAudio.Processed),
            command.Options ?? new Dictionary<string, double>());

        var result = await engine.SynthesizeAsync(request, ct);
        if (result.EngineVoiceId is { } remoteId)
        {
            await store.UpdateAsync(voiceId, p => p with { EngineVoiceIds = new(p.EngineVoiceIds) { [engine.Id] = remoteId } }, ct);
        }

        var processed = await Task.Run(
            () => VoiceAnalyzer.Process(result.Wav, new ProcessingOptions
            {
                MinDurationSeconds = 0.05,
                IncludeRecordingChecks = false,
                Normalize = true,
                TrimSilence = true,
            }),
            ct);

        var clip = new SpeechClip
        {
            Id = VoiceStore.NewId(),
            VoiceId = voiceId,
            Text = text,
            EngineId = engine.Id,
            CreatedAt = DateTimeOffset.UtcNow,
            DurationSeconds = processed.Analysis.DurationSeconds,
            Match = !engine.ClonesVoice && command.MatchVoice ? ComputeMatch(voice.Summary, processed.Analysis.Summary) : null,
        };

        await store.SaveClipAsync(clip, WavCodec.EncodePcm16(processed.Clip), processed.Analysis, ct);
        await store.PruneClipsAsync(voiceId, Math.Max(1, options.Value.MaxClipsPerVoice), ct);
        _logger.LogInformation("Voice {VoiceId} spoke {Chars} characters with {Engine}", voiceId, text.Length, engine.Id);
        return clip;
    }

    public async Task OnVoiceDeletedAsync(VoiceProfile voice, CancellationToken ct = default)
    {
        foreach (var engine in _engines)
        {
            await engine.OnVoiceDeletedAsync(voice, ct);
        }
    }

    /// <summary>
    /// Offsets that move a generic voice toward the custom one: the median-pitch difference, plus a softened
    /// difference of long-term band levels (tilt removed) so the EQ nudges the timbre rather than the loudness.
    /// </summary>
    public static VoiceMatch ComputeMatch(VoiceSummary target, VoiceSummary clip) =>
        new(Math.Round(VoiceMatcher.PitchSemitones(target, clip), 2), VoiceMatcher.Eq(target, clip, limitDb: 9));

    private async Task<ISpeechEngine> ResolveEngineAsync(string? engineId, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(engineId))
        {
            var engine = _engines.FirstOrDefault(e => string.Equals(e.Id, engineId, StringComparison.OrdinalIgnoreCase))
                ?? throw new VariaSynthException($"Unknown speech engine '{engineId}'.");
            var status = await engine.CheckAvailabilityAsync(ct);
            if (!status.Available)
            {
                throw new SpeechEngineException($"{engine.Name} is not available: {status.Message}", 503);
            }

            return engine;
        }

        // Prefer a cloning engine when one is configured.
        foreach (var engine in _engines.OrderByDescending(e => e.ClonesVoice))
        {
            if ((await engine.CheckAvailabilityAsync(ct)).Available)
            {
                return engine;
            }
        }

        throw new SpeechEngineException("No speech engine is available. Install eSpeak NG or configure an ElevenLabs API key.", 503);
    }
}
