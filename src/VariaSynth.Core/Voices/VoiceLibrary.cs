using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Audio;
using VariaSynth.Core.Scripts;

namespace VariaSynth.Core.Voices;

public sealed record CreateVoiceCommand(string Name, string ScriptId, bool ConsentConfirmed, byte[] AudioWav);

public sealed record UpdateVoiceCommand(string? Name, TuningSettings? Settings);

public sealed record MatchVoiceCommand(string? TargetVoiceId);

/// <summary>Application logic for creating, tuning and removing custom voices.</summary>
public sealed class VoiceLibrary(VoiceStore store, ScriptLibrary scripts, ILogger<VoiceLibrary>? logger = null)
{
    private static readonly string[] Palette = ["#7c5cff", "#22d3ee", "#f472b6", "#34d399", "#fbbf24", "#60a5fa", "#fb7185", "#a3e635", "#c084fc", "#2dd4bf"];
    private readonly ILogger _logger = logger ?? NullLogger<VoiceLibrary>.Instance;

    public Task<IReadOnlyList<VoiceProfile>> ListAsync(CancellationToken ct = default) => store.ListAsync(ct);

    public async Task<VoiceProfile> GetAsync(string id, CancellationToken ct = default) =>
        await store.GetAsync(id, ct) ?? throw new NotFoundException("Voice not found.");

    public async Task<VoiceAnalysis> GetAnalysisAsync(string id, CancellationToken ct = default) =>
        await store.GetAnalysisAsync(id, ct) ?? throw new NotFoundException("Voice analysis not found.");

    public string GetAudioPath(string id, VoiceAudio variant) =>
        store.GetAudioPath(id, variant) ?? throw new NotFoundException("Voice recording not found.");

    public async Task<VoiceProfile> CreateAsync(CreateVoiceCommand command, CancellationToken ct = default)
    {
        string name = ValidateName(command.Name);
        var script = scripts.Find(command.ScriptId) ?? throw new VariaSynthException("Choose one of the preset scripts.");
        if (!command.ConsentConfirmed)
        {
            throw new VariaSynthException("Please confirm that this is your voice, or that you have the speaker's permission to use it.");
        }

        if (command.AudioWav is not { Length: > 0 })
        {
            throw new InvalidAudioException("No audio was uploaded.");
        }

        var started = DateTimeOffset.UtcNow;
        var processed = await Task.Run(
            () => VoiceAnalyzer.Process(command.AudioWav, new ProcessingOptions { ScriptWordCount = script.WordCount }), ct);

        string id = VoiceStore.NewId();
        var now = DateTimeOffset.UtcNow;
        var profile = new VoiceProfile
        {
            Id = id,
            Name = name,
            ScriptId = script.Id,
            CreatedAt = now,
            UpdatedAt = now,
            ConsentConfirmed = true,
            ConsentAt = now,
            Color = Palette[Math.Abs(StableHash(id)) % Palette.Length],
            Settings = new TuningSettings().Sanitize(),
            Summary = processed.Analysis.Summary,
        };

        await store.CreateAsync(profile, command.AudioWav, WavCodec.EncodePcm16(processed.Clip), processed.Analysis, ct);
        _logger.LogInformation(
            "Created voice {VoiceId} ({Seconds:0.0}s, median {Pitch} Hz) in {Elapsed} ms",
            id, processed.Analysis.DurationSeconds, processed.Analysis.Summary.Pitch.MedianHz, (DateTimeOffset.UtcNow - started).TotalMilliseconds);
        return profile;
    }

    public async Task<VoiceProfile> UpdateAsync(string id, UpdateVoiceCommand command, CancellationToken ct = default)
    {
        string? name = command.Name is null ? null : ValidateName(command.Name);
        var settings = command.Settings?.Sanitize();
        var updated = await store.UpdateAsync(
            id,
            p => p with { Name = name ?? p.Name, Settings = settings ?? p.Settings },
            ct);
        return updated ?? throw new NotFoundException("Voice not found.");
    }

    /// <summary>Suggests settings that move a voice toward another voice in the library.</summary>
    public async Task<VoiceMatchSuggestion> MatchAsync(string id, MatchVoiceCommand command, CancellationToken ct = default)
    {
        var voice = await GetAsync(id, ct);
        if (string.IsNullOrWhiteSpace(command.TargetVoiceId))
        {
            throw new VariaSynthException("Choose the voice to borrow from.");
        }

        if (command.TargetVoiceId == voice.Id)
        {
            throw new VariaSynthException("A voice cannot borrow from itself. Choose a different voice.");
        }

        var target = await store.GetAsync(command.TargetVoiceId, ct) ?? throw new NotFoundException("The voice to borrow from was not found.");
        return VoiceMatcher.Suggest(voice, target);
    }

    public async Task<VoiceProfile> DeleteAsync(string id, CancellationToken ct = default)
    {
        var profile = await GetAsync(id, ct);
        await store.DeleteAsync(id, ct);
        return profile;
    }

    private static string ValidateName(string? name)
    {
        name = name?.Trim() ?? "";
        if (name.Length is 0 or > 60)
        {
            throw new VariaSynthException("Voice names must be between 1 and 60 characters.");
        }

        return name;
    }

    private static int StableHash(string value)
    {
        unchecked
        {
            int hash = 17;
            foreach (char c in value)
            {
                hash = hash * 31 + c;
            }

            return hash == int.MinValue ? 0 : hash;
        }
    }
}
