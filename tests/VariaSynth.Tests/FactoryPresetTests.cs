using System.Text.Json;
using VariaSynth.Core.Voices;

namespace VariaSynth.Tests;

public class FactoryPresetTests
{
    /// <summary>The studio's sections and the settings each one owns (MODULES in web/src/audio/settings.ts).</summary>
    private static readonly Dictionary<string, string[]> Sections = new()
    {
        ["shape"] = ["pitch", "formant"],
        ["melody"] = ["intonation", "ending", "vibrato", "vibratoRate", "tremor", "tune", "tuneGlide", "tuneKey", "tuneScale"],
        ["delivery"] = ["speed", "pauses", "vowels", "emphasis", "articulation"],
        ["texture"] = ["breath", "whisper", "rasp", "growl", "effort"],
        ["layers"] = ["double", "doubleDetune", "width", "harmony", "harmonyInterval"],
        ["tone"] = ["eq", "lowCut", "highCut", "deEss"],
        ["colour"] = ["clean", "compress", "drive", "crush", "robot", "robotFreq"],
        ["space"] = ["reverb", "room", "echo", "echoTime", "echoFeedback"],
        ["output"] = ["output"],
    };

    private static readonly JsonElement Defaults = JsonSerializer.SerializeToElement(new TuningSettings(), JsonDefaults.Files);

    /// <summary>The embedded file as written, before <see cref="FactoryPresets"/> fills in and sanitises it.</summary>
    private static JsonElement[] RawPresets()
    {
        using var stream = typeof(FactoryPresets).Assembly.GetManifestResourceStream(FactoryPresets.ResourceName)!;
        using var document = JsonDocument.Parse(stream);
        return document.RootElement.EnumerateArray().Select(p => p.Clone()).ToArray();
    }

    private static JsonElement Stored(TuningPreset preset) => JsonSerializer.SerializeToElement(preset.Settings, JsonDefaults.Files);

    private static bool Same(JsonElement a, JsonElement b) => a.ValueKind == JsonValueKind.Array
        ? b.ValueKind == JsonValueKind.Array && a.EnumerateArray().Select(v => v.GetDouble()).SequenceEqual(b.EnumerateArray().Select(v => v.GetDouble()))
        : a.GetDouble() == b.GetDouble();

    [Fact]
    public void Sections_cover_every_setting_exactly_once()
    {
        var owned = Sections.Values.SelectMany(keys => keys).ToArray();

        Assert.Equal(owned.Length, owned.Distinct().Count());
        Assert.Equal(Defaults.EnumerateObject().Select(p => p.Name).Order(), owned.Order());
    }

    [Theory]
    [InlineData("Natural", "natural warm-narrator confident upbeat calm")]
    [InlineData("Broadcast", "bright-podcast radio-host news-anchor")]
    [InlineData("Character", "youthful lighter heavier storyteller elder nervous drawl fast-talker gravel chipmunk giant monster robot sung one-note choir")]
    [InlineData("Texture", "soft-whisper breathy vocal-fry hoarse pressed")]
    [InlineData("Effects", "clean-up telephone walkie-talkie megaphone old-radio eight-bit sci-fi")]
    [InlineData("Space", "small-room hall cathedral slapback canyon stadium")]
    public void Each_category_has_its_presets(string category, string ids)
    {
        Assert.Equal(ids.Split(' '), FactoryPresets.All.Where(p => p.Category == category).Select(p => p.Id));
    }

    [Fact]
    public void Presets_are_unique_complete_and_grouped_in_display_order()
    {
        string[] categories = ["Natural", "Broadcast", "Character", "Texture", "Effects", "Space"];
        var presets = FactoryPresets.All;

        Assert.Same(presets, FactoryPresets.All);
        Assert.Equal(42, presets.Count);
        Assert.Equal(presets.Count, presets.Select(p => p.Id).Distinct().Count());
        Assert.Equal(presets.Count, presets.Select(p => p.Name).Distinct().Count());
        Assert.Equal(categories, presets.Select(p => p.Category).Distinct());
        Assert.All(presets, p =>
        {
            Assert.True(p.IsFactory);
            Assert.Matches("^[a-z0-9]+(-[a-z0-9]+)*$", p.Id);
            Assert.InRange(p.Name.Length, 1, 40);
            Assert.EndsWith(".", p.Description);
        });
    }

    [Fact]
    public void Natural_is_the_untouched_voice()
    {
        var natural = FactoryPresets.All.Single(p => p.Id == "natural");

        Assert.Null(natural.Scope);
        Assert.Equal(Defaults.GetRawText(), Stored(natural).GetRawText());
    }

    [Fact]
    public void Every_value_in_the_file_is_a_known_setting_inside_its_range()
    {
        string[] fields = ["id", "name", "description", "category", "scope", "settings"];
        var raw = RawPresets();
        Assert.Equal(FactoryPresets.All.Select(p => p.Id), raw.Select(p => p.GetProperty("id").GetString()));

        foreach (var (file, preset) in raw.Zip(FactoryPresets.All))
        {
            Assert.Equal(fields, file.EnumerateObject().Select(p => p.Name));
            var stored = Stored(preset);
            var written = file.GetProperty("settings");

            // A misspelt key would be dropped on load, and an out-of-range value changed by Sanitize.
            foreach (var setting in written.EnumerateObject())
            {
                Assert.True(stored.TryGetProperty(setting.Name, out var kept), $"{preset.Id}: '{setting.Name}' is not a setting.");
                Assert.True(Same(setting.Value, kept), $"{preset.Id}: {setting.Name} {setting.Value.GetRawText()} was stored as {kept.GetRawText()}.");
            }

            // The file lists exactly the settings that differ from the natural voice.
            foreach (var setting in stored.EnumerateObject())
            {
                bool neutral = Same(setting.Value, Defaults.GetProperty(setting.Name));
                Assert.True(neutral != written.TryGetProperty(setting.Name, out _), $"{preset.Id}: {setting.Name} is {(neutral ? "neutral but listed" : "not neutral")}.");
            }

            Assert.Equal(stored.GetRawText(), JsonSerializer.SerializeToElement(preset.Settings.Sanitize(), JsonDefaults.Files).GetRawText());
        }
    }

    [Fact]
    public void Scoped_presets_only_set_their_own_sections()
    {
        var raw = RawPresets().ToDictionary(p => p.GetProperty("id").GetString()!);
        var scoped = FactoryPresets.All.Where(p => p.Scope is not null).ToList();

        // Texture, effects and rooms are layered onto a voice; the rest are complete voices.
        Assert.Equal(["Texture", "Effects", "Space"], scoped.Select(p => p.Category).Distinct());
        Assert.All(FactoryPresets.All.Where(p => p.Scope is null), p => Assert.Contains(p.Category, new[] { "Natural", "Broadcast", "Character" }));

        foreach (var preset in scoped)
        {
            Assert.NotEmpty(preset.Scope!);
            Assert.Equal(preset.Scope!.Length, preset.Scope.Distinct().Count());
            Assert.All(preset.Scope, section => Assert.Contains(section, Sections.Keys));
            var allowed = preset.Scope.SelectMany(section => Sections[section]).ToHashSet();

            Assert.All(raw[preset.Id].GetProperty("settings").EnumerateObject(), s =>
                Assert.True(allowed.Contains(s.Name), $"{preset.Id} sets {s.Name}, outside its scope [{string.Join(", ", preset.Scope)}]."));
            Assert.All(Stored(preset).EnumerateObject().Where(s => !allowed.Contains(s.Name)), s =>
                Assert.True(Same(s.Value, Defaults.GetProperty(s.Name)), $"{preset.Id} changes {s.Name}, outside its scope."));

            // A section named in the scope is replaced when the preset is applied, so it must be there on purpose.
            Assert.All(preset.Scope, section =>
                Assert.Contains(Sections[section], key => raw[preset.Id].GetProperty("settings").TryGetProperty(key, out _)));
        }
    }

    [Theory]
    [InlineData("soft-whisper", "texture")]
    [InlineData("telephone", "tone colour")]
    [InlineData("sci-fi", "colour")]
    [InlineData("canyon", "space")]
    public void Section_presets_have_the_scope_they_were_designed_with(string id, string scope)
    {
        Assert.Equal(scope.Split(' '), FactoryPresets.All.Single(p => p.Id == id).Scope);
    }

    [Fact]
    public void Presets_keep_their_designed_values()
    {
        TuningSettings Preset(string id) => FactoryPresets.All.Single(p => p.Id == id).Settings;

        var telephone = Preset("telephone");
        Assert.Equal((300, 3400, 0.25, 0.6, 0.1), (telephone.LowCut, telephone.HighCut, telephone.Drive, telephone.Compress, telephone.Crush));
        Assert.Equal([0, 4, 4.5, 1, -1.5, 0, 2.5, 3.5, 1.5, 0], Preset("radio-host").Eq);
        Assert.Equal((0.5, 450, 0.55, 0.2, 0.7), (Preset("canyon").Echo, Preset("canyon").EchoTime, Preset("canyon").EchoFeedback, Preset("canyon").Reverb, Preset("canyon").Room));
        Assert.Equal((1, 30, 5, 9, 7), (Preset("one-note").Tune, Preset("one-note").TuneGlide, Preset("one-note").TuneScale, Preset("one-note").TuneKey, Preset("one-note").HarmonyInterval));

        // These designed values equal today's neutral ones, so the file leaves them out. Pinned here so that a
        // changed default cannot quietly change the preset: octave-down monster, auto-tune in C, stadium echo gap.
        Assert.Equal((0.7, -12), (Preset("monster").Harmony, Preset("monster").HarmonyInterval));
        Assert.Equal((1, 0, 1, 0, 0.15, 0.4), (Preset("sung").Tune, Preset("sung").TuneGlide, Preset("sung").TuneScale, Preset("sung").TuneKey, Preset("sung").Reverb, Preset("sung").Room));
        Assert.Equal((0.3, 280, 0.4), (Preset("stadium").Echo, Preset("stadium").EchoTime, Preset("stadium").EchoFeedback));
    }
}
