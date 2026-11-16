using System.Text.Json;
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
            Whisper = 1.5,
            Effort = -3,
            TuneScale = 9,
            TuneKey = 6.5,
            HarmonyInterval = -6.5,
            LowCut = 5,
            HighCut = 96000,
            EchoFeedback = 0.99,
            EchoTime = double.NaN,
            Width = double.NegativeInfinity,
        }.Sanitize();

        Assert.Equal(12, settings.Pitch);
        Assert.Equal(0, settings.Formant);
        Assert.Equal(0.5, settings.Speed);
        Assert.Equal(0, settings.Intonation);
        Assert.Equal(100, settings.Vibrato);
        Assert.Equal([12, -12, 3, 0, 0, 0, 0, 0, 0, 0], settings.Eq);
        Assert.Equal(0, settings.Output);
        Assert.Equal(1, settings.Whisper);
        Assert.Equal(-1, settings.Effort);
        Assert.Equal(5, settings.TuneScale);
        Assert.Equal(7, settings.TuneKey);          // halves round up, as in the browser
        Assert.Equal(-6, settings.HarmonyInterval);
        Assert.Equal(20, settings.LowCut);
        Assert.Equal(20000, settings.HighCut);
        Assert.Equal(0.75, settings.EchoFeedback);
        Assert.Equal(280, settings.EchoTime);
        Assert.Equal(0.7, settings.Width);
    }

    [Fact]
    public void Settings_saved_before_the_overhaul_load_with_the_new_controls_at_neutral()
    {
        const string old = """
            { "pitch": 3, "formant": -1.5, "speed": 1.1, "intonation": 1.4, "vibrato": 12, "breath": 0.2,
              "eq": [0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0], "drive": 0.1, "compress": 0.45, "reverb": 0.08, "room": 0.3, "output": -2 }
            """;

        var settings = JsonSerializer.Deserialize<TuningSettings>(old, JsonDefaults.Files)!;

        var expected = new TuningSettings
        {
            Pitch = 3, Formant = -1.5, Speed = 1.1, Intonation = 1.4, Vibrato = 12, Breath = 0.2,
            Eq = [0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0], Drive = 0.1, Compress = 0.45, Reverb = 0.08, Room = 0.3, Output = -2,
        };
        Assert.Equal(JsonSerializer.Serialize(expected), JsonSerializer.Serialize(settings));
        Assert.Equal(JsonSerializer.Serialize(expected), JsonSerializer.Serialize(settings.Sanitize()));
        Assert.Equal((0, 1, 1, 20, 20000, 60, -12), (settings.Whisper, settings.Pauses, settings.Emphasis, settings.LowCut, settings.HighCut, settings.RobotFreq, settings.HarmonyInterval));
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

    [Fact]
    public async Task New_settings_are_stored_sanitised()
    {
        var voice = await _library.CreateAsync(new CreateVoiceCommand("V", "quick-hello", true, Recording(5)));
        Assert.Equal(JsonSerializer.Serialize(new TuningSettings()), JsonSerializer.Serialize(voice.Settings));

        await _library.UpdateAsync(voice.Id, new UpdateVoiceCommand(null, new TuningSettings { Whisper = 0.5, TuneScale = 9, LowCut = 5, Double = 0.4, Echo = 0.3, EchoTime = 5000 }));
        var stored = (await _library.GetAsync(voice.Id)).Settings;

        Assert.Equal((0.5, 5, 20, 0.4, 0.3, 1000), (stored.Whisper, stored.TuneScale, stored.LowCut, stored.Double, stored.Echo, stored.EchoTime));
        Assert.Equal(1, stored.Speed);
    }

    [Fact]
    public async Task A_profile_saved_before_the_overhaul_still_loads_and_can_be_tuned()
    {
        // profile.json exactly as the previous version wrote it: twelve settings and nothing else.
        string id = VoiceStore.NewId();
        Directory.CreateDirectory(Path.Combine(_store.VoicesDirectory, id));
        await File.WriteAllTextAsync(Path.Combine(_store.VoicesDirectory, id, "profile.json"), OldProfileJson(id));

        var loaded = await _library.GetAsync(id);

        Assert.Equal("My Narrator", loaded.Name);
        Assert.Equal(210.5, loaded.Summary.Pitch.MedianHz);
        Assert.Equal((-2, 0.95, 0.45, 0.3), (loaded.Settings.Pitch, loaded.Settings.Speed, loaded.Settings.Compress, loaded.Settings.Room));
        Assert.Equal([0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0], loaded.Settings.Eq);
        var expected = new TuningSettings { Pitch = -2, Formant = -1, Speed = 0.95, Eq = [0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0], Compress = 0.45, Reverb = 0.08, Room = 0.3 };
        Assert.Equal(JsonSerializer.Serialize(expected), JsonSerializer.Serialize(loaded.Settings));
        Assert.Equal(id, Assert.Single(await _library.ListAsync()).Id);

        var tuned = await _library.UpdateAsync(id, new UpdateVoiceCommand(null, loaded.Settings with { Whisper = 0.5 }));
        Assert.Equal(JsonSerializer.Serialize(expected with { Whisper = 0.5 }), JsonSerializer.Serialize(tuned.Settings));
        Assert.Contains("\"whisper\": 0.5", await File.ReadAllTextAsync(Path.Combine(_store.VoicesDirectory, id, "profile.json")));
    }

    internal static string OldProfileJson(string id) => $$"""
        {
          "id": "{{id}}",
          "name": "My Narrator",
          "scriptId": "valley-village",
          "createdAt": "2026-10-30T01:32:45.2866332+00:00",
          "updatedAt": "2026-10-30T01:40:03.6108954+00:00",
          "consentConfirmed": true,
          "consentAt": "2026-10-30T01:32:45.2866332+00:00",
          "color": "#34d399",
          "settings": {
            "pitch": -2,
            "formant": -1,
            "speed": 0.95,
            "intonation": 1,
            "vibrato": 0,
            "breath": 0,
            "eq": [0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0],
            "drive": 0,
            "compress": 0.45,
            "reverb": 0.08,
            "room": 0.3,
            "output": 0
          },
          "summary": {
            "durationSeconds": 70.18,
            "sampleRate": 48000,
            "pitch": { "medianHz": 210.5, "meanHz": 211.6, "lowHz": 162.3, "highHz": 249.4, "rangeSemitones": 7.4, "voicedPercent": 59.3, "register": "Mid-high", "note": "G#3" },
            "levels": { "peakDb": -1.4, "speechLevelDb": -14.5, "noiseFloorDb": -60.7, "snrDb": 46.1, "clippingPercent": 0 },
            "wordsPerMinute": 168,
            "spectralCentroidHz": 926,
            "bandLevelsDb": [-28.6, -28.7, -12.7, -3.8, -3.5, -10, -17, -19.8, -34.4, -97.7],
            "normalizationGainDb": -1.5,
            "trimmedSeconds": 0.01,
            "checks": [{ "id": "length", "label": "Length", "status": "good", "message": "70 s of speech captured." }],
            "overallQuality": "good"
          },
          "engineVoiceIds": {}
        }
        """;

    [Fact]
    public async Task Borrowing_suggests_the_pitch_change_toward_the_other_voice()
    {
        var low = await _library.CreateAsync(new CreateVoiceCommand("Low", "quick-hello", true, Recording(6, f0: 120)));
        var high = await _library.CreateAsync(new CreateVoiceCommand("High", "quick-hello", true, Recording(6, f0: 180)));

        var up = await _library.MatchAsync(low.Id, new MatchVoiceCommand(high.Id));
        var down = await _library.MatchAsync(high.Id, new MatchVoiceCommand(low.Id));

        // 12 * log2(180 / 120) = 7.02 semitones.
        Assert.InRange(up.Pitch, 6.8, 7.2);
        Assert.Equal(-up.Pitch, down.Pitch);
        Assert.Equal((high.Id, "High"), (up.TargetVoiceId, up.TargetName));
        Assert.Equal((low.Id, "Low"), (down.TargetVoiceId, down.TargetName));
        Assert.Equal(1, up.Speed);  // same script, same length
        Assert.Equal(EqBands.Count, up.Eq.Length);
        Assert.All(up.Eq, g => Assert.InRange(g, -VoiceMatcher.BorrowEqLimitDb, VoiceMatcher.BorrowEqLimitDb));

        // Asking changes nothing.
        Assert.Equal(low.UpdatedAt, (await _library.GetAsync(low.Id)).UpdatedAt);
    }

    [Fact]
    public async Task Borrowing_needs_two_different_existing_voices()
    {
        var voice = await _library.CreateAsync(new CreateVoiceCommand("V", "quick-hello", true, Recording(5)));

        var same = await Assert.ThrowsAsync<VariaSynthException>(() => _library.MatchAsync(voice.Id, new MatchVoiceCommand(voice.Id)));
        Assert.Equal(400, same.StatusCode);
        var missing = await Assert.ThrowsAsync<VariaSynthException>(() => _library.MatchAsync(voice.Id, new MatchVoiceCommand(null)));
        Assert.Equal(400, missing.StatusCode);
        Assert.Equal(400, (await Assert.ThrowsAsync<VariaSynthException>(() => _library.MatchAsync(voice.Id, new MatchVoiceCommand("  ")))).StatusCode);

        await Assert.ThrowsAsync<NotFoundException>(() => _library.MatchAsync(voice.Id, new MatchVoiceCommand(VoiceStore.NewId())));
        await Assert.ThrowsAsync<NotFoundException>(() => _library.MatchAsync(voice.Id, new MatchVoiceCommand("../../etc/passwd")));
        await Assert.ThrowsAsync<NotFoundException>(() => _library.MatchAsync(VoiceStore.NewId(), new MatchVoiceCommand(voice.Id)));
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
        var saved = await store.CreateAsync("Mine", null, new TuningSettings { Pitch = 99, Whisper = 0.4, TuneScale = 2.6 });

        var all = await new PresetStore(_dir.Path).ListAsync();
        Assert.Equal(FactoryPresets.All.Count + 1, all.Count);
        Assert.Equal("Mine", all[^1].Name);
        Assert.Equal(12, all[^1].Settings.Pitch);
        Assert.Equal(0.4, all[^1].Settings.Whisper);
        Assert.Equal(3, all[^1].Settings.TuneScale);
        Assert.False(all[^1].IsFactory);
        Assert.Null(all[^1].Scope);  // a saved preset is always the whole voice

        Assert.True(await store.DeleteAsync(saved.Id));
        Assert.False(await store.DeleteAsync(saved.Id));
        await Assert.ThrowsAsync<VariaSynthException>(() => store.DeleteAsync("natural"));
        await Assert.ThrowsAsync<VariaSynthException>(() => store.DeleteAsync("soft-whisper"));
        await Assert.ThrowsAsync<VariaSynthException>(() => store.CreateAsync(" ", null, new TuningSettings()));
    }

    [Fact]
    public async Task User_presets_saved_before_the_overhaul_still_load()
    {
        // presets.json as the previous version wrote it: no scope, twelve settings.
        await File.WriteAllTextAsync(Path.Combine(_dir.Path, "presets.json"), """
            [
              {
                "id": "0123456789abcdef0123456789abcdef",
                "name": "Old favourite",
                "description": "Custom preset",
                "category": "Custom",
                "isFactory": false,
                "settings": { "pitch": 2, "formant": 0, "speed": 1, "intonation": 1, "vibrato": 0, "breath": 0.3, "eq": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "drive": 0, "compress": 0, "reverb": 0.2, "room": 0.4, "output": 0 }
              }
            ]
            """);

        var old = (await new PresetStore(_dir.Path).ListAsync())[^1];

        Assert.Equal("Old favourite", old.Name);
        Assert.Null(old.Scope);
        Assert.Equal(JsonSerializer.Serialize(new TuningSettings { Pitch = 2, Breath = 0.3, Reverb = 0.2 }), JsonSerializer.Serialize(old.Settings));
    }
}
