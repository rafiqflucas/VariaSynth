using VariaSynth.Core;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Scripts;
using VariaSynth.Core.Voices;

namespace VariaSynth.Tests;

public class TuningSettingsTests
{
    [Fact]
    public void Sanitize_clamps_ranges_and_repairs_invalid_values()
    {
        var settings = new TuningSettings
        {
            Pitch = 40,
            Formant = double.NaN,
            Speed = 0.1,
            Intonation = -1,
            Vibrato = 500,
            Eq = [20, -20, 3],
            Output = double.PositiveInfinity,
        }.Sanitize();

        Assert.Equal(12, settings.Pitch);
        Assert.Equal(0, settings.Formant);
        Assert.Equal(0.5, settings.Speed);
        Assert.Equal(0, settings.Intonation);
        Assert.Equal(100, settings.Vibrato);
        Assert.Equal([12, -12, 3, 0, 0, 0, 0, 0, 0, 0], settings.Eq);
        Assert.Equal(0, settings.Output);
    }

    [Fact]
    public void Factory_presets_are_unique_and_within_range()
    {
        var presets = FactoryPresets.All;

        Assert.Equal(presets.Count, presets.Select(p => p.Id).Distinct().Count());
        Assert.Contains(presets, p => p.Id == "natural");
        foreach (var preset in presets)
        {
            Assert.True(preset.IsFactory);
            Assert.Equal(EqBands.Count, preset.Settings.Eq.Length);
            Assert.Equal(preset.Settings with { Eq = preset.Settings.Eq }, preset.Settings.Sanitize() with { Eq = preset.Settings.Eq });
        }
    }
}

public class ScriptLibraryTests
{
    [Fact]
    public void Scripts_have_content_and_reading_estimates()
    {
        var library = new ScriptLibrary();

        Assert.True(library.All.Count >= 4);
        Assert.All(library.All, s =>
        {
            Assert.NotEmpty(s.Paragraphs);
            Assert.True(s.WordCount > 50);
            Assert.True(s.EstimatedSeconds > 20);
        });
        Assert.Equal("valley-village", library.Find("VALLEY-VILLAGE")?.Id);
        Assert.Null(library.Find("missing"));
    }

    [Fact]
    public void Cues_are_not_counted_as_words()
    {
        var script = new VoiceScript { Paragraphs = [new("Hello there friend.", "Cheerful")] };
        Assert.Equal(3, script.WordCount);
    }
}

public class VoiceLibraryTests : IDisposable
{
    private readonly TempDirectory _dir = new();
    private readonly VoiceStore _store;
    private readonly VoiceLibrary _library;

    public VoiceLibraryTests()
    {
        _store = new VoiceStore(_dir.Path);
        _library = new VoiceLibrary(_store, new ScriptLibrary());
    }

    public void Dispose() => _dir.Dispose();

    internal static byte[] Recording(double seconds = 12, double f0 = 150) =>
        TestSignals.Wav(TestSignals.Voice(24000, seconds, f0, pauseEvery: 2), 24000);

    [Fact]
    public async Task Creates_lists_updates_and_deletes_a_voice()
    {
        var created = await _library.CreateAsync(new CreateVoiceCommand("  My Voice ", "quick-hello", true, Recording()));

        Assert.Equal("My Voice", created.Name);
        Assert.True(VoiceStore.IsValidId(created.Id));
        Assert.True(created.ConsentConfirmed);
        Assert.InRange(created.Summary.Pitch.MedianHz, 145, 155);
        Assert.NotNull(_store.GetAudioPath(created.Id, VoiceAudio.Processed));
        Assert.NotNull(_store.GetAudioPath(created.Id, VoiceAudio.Original));
        Assert.NotEmpty((await _library.GetAnalysisAsync(created.Id)).Marks.Positions);

        var updated = await _library.UpdateAsync(created.Id, new UpdateVoiceCommand(null, new TuningSettings { Pitch = 3, Speed = 9 }));
        Assert.Equal("My Voice", updated.Name);
        Assert.Equal(3, updated.Settings.Pitch);
        Assert.Equal(2, updated.Settings.Speed);
        Assert.True(updated.UpdatedAt >= created.UpdatedAt);

        var renamed = await _library.UpdateAsync(created.Id, new UpdateVoiceCommand("Renamed", null));
        Assert.Equal("Renamed", renamed.Name);
        Assert.Equal(3, renamed.Settings.Pitch);

        Assert.Single(await _library.ListAsync());
        await _library.DeleteAsync(created.Id);
        Assert.Empty(await _library.ListAsync());
        await Assert.ThrowsAsync<NotFoundException>(() => _library.GetAsync(created.Id));
    }

    [Theory]
    [InlineData("", "quick-hello", true, "names")]
    [InlineData("Voice", "nope", true, "preset scripts")]
    [InlineData("Voice", "quick-hello", false, "permission")]
    public async Task Validates_new_voices(string name, string script, bool consent, string expected)
    {
        var ex = await Assert.ThrowsAsync<VariaSynthException>(() => _library.CreateAsync(new CreateVoiceCommand(name, script, consent, Recording(5))));
        Assert.Contains(expected, ex.Message);
        Assert.Empty(await _library.ListAsync());
    }

    [Fact]
    public async Task Concurrent_updates_are_not_lost()
    {
        var voice = await _library.CreateAsync(new CreateVoiceCommand("V", "quick-hello", true, Recording(5)));

        await Task.WhenAll(Enumerable.Range(0, 20).Select(i => _store.UpdateAsync(
            voice.Id,
            p => p with { EngineVoiceIds = new(p.EngineVoiceIds) { [$"engine{i}"] = $"remote{i}" } })));

        Assert.Equal(20, (await _library.GetAsync(voice.Id)).EngineVoiceIds.Count);
    }

    [Theory]
    [InlineData("../../etc/passwd")]
    [InlineData("ABCDEF")]
    [InlineData("")]
    public async Task Invalid_ids_never_touch_the_file_system(string id)
    {
        Assert.Null(await _store.GetAsync(id));
        Assert.Null(_store.GetAudioPath(id, VoiceAudio.Processed));
        Assert.False(await _store.DeleteAsync(id));
        await Assert.ThrowsAsync<NotFoundException>(() => _library.GetAsync(id));
    }

    [Fact]
    public async Task Clips_are_stored_listed_and_pruned()
    {
        var voice = await _library.CreateAsync(new CreateVoiceCommand("V", "quick-hello", true, Recording(5)));
        var analysis = await _library.GetAnalysisAsync(voice.Id);
        for (int i = 0; i < 5; i++)
        {
            var clip = new SpeechClip { Id = VoiceStore.NewId(), VoiceId = voice.Id, Text = $"clip {i}", CreatedAt = DateTimeOffset.UtcNow.AddMinutes(i) };
            await _store.SaveClipAsync(clip, Recording(1), analysis);
        }

        await _store.PruneClipsAsync(voice.Id, keep: 3);
        var clips = await _store.ListClipsAsync(voice.Id);

        Assert.Equal(["clip 4", "clip 3", "clip 2"], clips.Select(c => c.Text));
        Assert.NotNull(_store.GetClipAudioPath(voice.Id, clips[0].Id));
        Assert.NotNull(await _store.GetClipAnalysisAsync(voice.Id, clips[0].Id));
        Assert.True(_store.DeleteClip(voice.Id, clips[0].Id));
        Assert.Null(await _store.GetClipAsync(voice.Id, clips[0].Id));
    }
}

public class PresetStoreTests : IDisposable
{
    private readonly TempDirectory _dir = new();

    public void Dispose() => _dir.Dispose();

    [Fact]
    public async Task Saves_and_deletes_user_presets_after_the_factory_ones()
    {
        var store = new PresetStore(_dir.Path);
        var saved = await store.CreateAsync("Mine", null, new TuningSettings { Pitch = 99 });

        var all = await new PresetStore(_dir.Path).ListAsync();
        Assert.Equal(FactoryPresets.All.Count + 1, all.Count);
        Assert.Equal("Mine", all[^1].Name);
        Assert.Equal(12, all[^1].Settings.Pitch);
        Assert.False(all[^1].IsFactory);

        Assert.True(await store.DeleteAsync(saved.Id));
        Assert.False(await store.DeleteAsync(saved.Id));
        await Assert.ThrowsAsync<VariaSynthException>(() => store.DeleteAsync("natural"));
        await Assert.ThrowsAsync<VariaSynthException>(() => store.CreateAsync(" ", null, new TuningSettings()));
    }
}
