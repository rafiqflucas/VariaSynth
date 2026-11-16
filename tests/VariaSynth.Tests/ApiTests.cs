using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using VariaSynth.Core.Speech;

namespace VariaSynth.Tests;

public sealed class ApiFactory : WebApplicationFactory<Program>
{
    private readonly TempDirectory _data = new();

    internal FakeEngine Engine { get; } = new("fake", clones: false, pitchHz: 180);

    internal string DataDirectory => _data.Path;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("VariaSynth:DataDirectory", _data.Path);
        builder.UseSetting("VariaSynth:ESpeak:Enabled", "false");
        builder.ConfigureTestServices(services => services.AddSingleton<ISpeechEngine>(Engine));
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        _data.Dispose();
    }
}

public class ApiTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly HttpClient _client = factory.CreateClient();

    private static MultipartFormDataContent VoiceForm(byte[] wav, string name = "API Voice", string consent = "true", string script = "valley-village")
    {
        var form = new MultipartFormDataContent
        {
            { new StringContent(name), "name" },
            { new StringContent(script), "scriptId" },
            { new StringContent(consent), "consent" },
        };
        var audio = new ByteArrayContent(wav);
        audio.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        form.Add(audio, "audio", "take.wav");
        return form;
    }

    [Fact]
    public async Task Serves_health_scripts_presets_and_engines()
    {
        Assert.Equal("ok", (await _client.GetFromJsonAsync<JsonElement>("/api/health")).GetProperty("status").GetString());

        var scripts = await _client.GetFromJsonAsync<JsonElement>("/api/scripts");
        Assert.True(scripts.GetArrayLength() >= 4);
        Assert.True(scripts[0].GetProperty("wordCount").GetInt32() > 0);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync("/api/scripts/missing")).StatusCode);

        var presets = await _client.GetFromJsonAsync<JsonElement>("/api/presets");
        Assert.Contains(presets.EnumerateArray(), p => p.GetProperty("id").GetString() == "natural");
        Assert.True(presets.GetArrayLength() >= 42);

        var engines = await _client.GetFromJsonAsync<JsonElement>("/api/engines");
        var espeak = engines.EnumerateArray().Single(e => e.GetProperty("id").GetString() == "espeak");
        Assert.False(espeak.GetProperty("available").GetBoolean());
        Assert.Contains(engines.EnumerateArray(), e => e.GetProperty("id").GetString() == "fake" && e.GetProperty("available").GetBoolean());
    }

    [Fact]
    public async Task Full_voice_lifecycle()
    {
        var wav = TestSignals.Wav(TestSignals.Voice(32000, 15, 165, pauseEvery: 3), 32000);
        var created = await _client.PostAsync("/api/voices", VoiceForm(wav));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var voice = await created.Content.ReadFromJsonAsync<JsonElement>();
        string id = voice.GetProperty("id").GetString()!;
        Assert.Equal($"/api/voices/{id}", created.Headers.Location!.OriginalString);
        Assert.InRange(voice.GetProperty("summary").GetProperty("pitch").GetProperty("medianHz").GetDouble(), 160, 170);

        var analysis = await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{id}/analysis");
        Assert.True(analysis.GetProperty("marks").GetProperty("positions").GetArrayLength() > 100);
        Assert.Equal(32000, analysis.GetProperty("sampleRate").GetInt32());

        var audio = await _client.GetAsync($"/api/voices/{id}/audio");
        Assert.Equal("audio/wav", audio.Content.Headers.ContentType!.MediaType);
        Assert.Equal("RIFF"u8.ToArray(), (await audio.Content.ReadAsByteArrayAsync())[..4]);
        var original = await _client.GetByteArrayAsync($"/api/voices/{id}/audio?variant=original");
        Assert.Equal(wav, original);

        var patched = await _client.PatchAsJsonAsync($"/api/voices/{id}", new { name = "Renamed", settings = new { pitch = 4.5, eq = new[] { 1, 2, 3 } } });
        patched.EnsureSuccessStatusCode();
        var updated = await patched.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Renamed", updated.GetProperty("name").GetString());
        Assert.Equal(4.5, updated.GetProperty("settings").GetProperty("pitch").GetDouble());
        Assert.Equal(10, updated.GetProperty("settings").GetProperty("eq").GetArrayLength());

        var list = await _client.GetFromJsonAsync<JsonElement>("/api/voices");
        Assert.Contains(list.EnumerateArray(), v => v.GetProperty("id").GetString() == id);

        var spoke = await _client.PostAsJsonAsync($"/api/voices/{id}/speak", new { text = "Hello from the API", engine = "fake", options = new { level = 0.4 } });
        Assert.Equal(HttpStatusCode.Created, spoke.StatusCode);
        var clip = await spoke.Content.ReadFromJsonAsync<JsonElement>();
        string clipId = clip.GetProperty("id").GetString()!;
        // Voice median 165 Hz vs. the fake engine's 180 Hz: 12 * log2(165 / 180) = -1.5 semitones.
        Assert.InRange(clip.GetProperty("match").GetProperty("pitchSemitones").GetDouble(), -1.8, -1.2);

        var clips = await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{id}/clips");
        Assert.Equal(clipId, clips[0].GetProperty("id").GetString());
        Assert.Equal(HttpStatusCode.OK, (await _client.GetAsync($"/api/voices/{id}/clips/{clipId}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _client.GetAsync($"/api/voices/{id}/clips/{clipId}/analysis")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{id}/clips/{clipId}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync($"/api/voices/{id}/clips/{clipId}")).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{id}")).StatusCode);
        Assert.Contains(id, factory.Engine.Deleted);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync($"/api/voices/{id}")).StatusCode);
    }

    [Fact]
    public async Task New_settings_round_trip_sanitised()
    {
        var created = await _client.PostAsync("/api/voices", VoiceForm(TestSignals.Wav(TestSignals.Voice(16000, 6, 140, pauseEvery: 2), 16000)));
        string id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;

        var patched = await _client.PatchAsJsonAsync($"/api/voices/{id}", new
        {
            settings = new { whisper = 0.5, tuneScale = 9, lowCut = 5, tuneKey = 6.5, harmonyInterval = 7, echoFeedback = 2, vowels = 1.25, @double = 0.4, eq = new[] { 30.0, -1.5 } },
        });
        patched.EnsureSuccessStatusCode();
        var settings = (await patched.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("settings");

        Assert.Equal(0.5, settings.GetProperty("whisper").GetDouble());
        Assert.Equal(5, settings.GetProperty("tuneScale").GetDouble());      // only scales 0..5 exist
        Assert.Equal(20, settings.GetProperty("lowCut").GetDouble());
        Assert.Equal(7, settings.GetProperty("tuneKey").GetDouble());
        Assert.Equal(7, settings.GetProperty("harmonyInterval").GetDouble());
        Assert.Equal(0.75, settings.GetProperty("echoFeedback").GetDouble());
        Assert.Equal(1.25, settings.GetProperty("vowels").GetDouble());
        Assert.Equal(0.4, settings.GetProperty("double").GetDouble());
        Assert.Equal([12, -1.5, 0, 0, 0, 0, 0, 0, 0, 0], settings.GetProperty("eq").EnumerateArray().Select(g => g.GetDouble()));

        // Left out of the request: neutral, not dropped.
        Assert.Equal(1, settings.GetProperty("pauses").GetDouble());
        Assert.Equal(20000, settings.GetProperty("highCut").GetDouble());
        Assert.Equal(280, settings.GetProperty("echoTime").GetDouble());
        Assert.Equal(42, settings.EnumerateObject().Count());

        // What was stored is what a later read returns, and saving it again changes nothing: the studio
        // compares the two to decide whether it still has unsaved changes.
        var read = (await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{id}")).GetProperty("settings");
        Assert.Equal(settings.GetRawText(), read.GetRawText());
        var again = await _client.PatchAsJsonAsync($"/api/voices/{id}", new { settings = read });
        Assert.Equal(settings.GetRawText(), (await again.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("settings").GetRawText());

        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{id}")).StatusCode);
    }

    [Fact]
    public async Task A_voice_saved_before_the_overhaul_is_served_with_the_new_settings_at_neutral()
    {
        string id = Guid.NewGuid().ToString("N");
        var dir = Path.Combine(factory.DataDirectory, "voices", id);
        Directory.CreateDirectory(dir);
        await File.WriteAllTextAsync(Path.Combine(dir, "profile.json"), VoiceLibraryTests.OldProfileJson(id));

        var voice = await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{id}");
        var settings = voice.GetProperty("settings");

        Assert.Equal("My Narrator", voice.GetProperty("name").GetString());
        Assert.Equal(-2, settings.GetProperty("pitch").GetDouble());
        Assert.Equal(0.45, settings.GetProperty("compress").GetDouble());
        Assert.Equal(3, settings.GetProperty("eq")[2].GetDouble());
        Assert.Equal(42, settings.EnumerateObject().Count());
        Assert.Equal(0, settings.GetProperty("whisper").GetDouble());
        Assert.Equal(1, settings.GetProperty("pauses").GetDouble());
        Assert.Equal(5.5, settings.GetProperty("vibratoRate").GetDouble());
        Assert.Equal(-12, settings.GetProperty("harmonyInterval").GetDouble());
        Assert.Equal(20000, settings.GetProperty("highCut").GetDouble());
        Assert.Contains((await _client.GetFromJsonAsync<JsonElement>("/api/voices")).EnumerateArray(), v => v.GetProperty("id").GetString() == id);

        // Saving exactly what was served is a no-op for the tuning, so the studio does not keep re-saving it.
        var saved = await _client.PatchAsJsonAsync($"/api/voices/{id}", new { settings });
        saved.EnsureSuccessStatusCode();
        Assert.Equal(settings.GetRawText(), (await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("settings").GetRawText());

        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{id}")).StatusCode);
    }

    [Fact]
    public async Task Borrows_pitch_pace_and_tone_from_another_voice()
    {
        // Two readings of the same script: 120 Hz over 8 s, and 180 Hz over 6.4 s (so 1.25x the pace).
        async Task<JsonElement> Upload(string name, double seconds, double f0)
        {
            var response = await _client.PostAsync("/api/voices", VoiceForm(TestSignals.Wav(TestSignals.Voice(24000, seconds, f0), 24000), name));
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        var low = await Upload("Low and slow", 8, 120);
        var high = await Upload("High and quick", 6.4, 180);
        string lowId = low.GetProperty("id").GetString()!, highId = high.GetProperty("id").GetString()!;
        Assert.InRange(low.GetProperty("summary").GetProperty("pitch").GetProperty("medianHz").GetDouble(), 118, 122);
        Assert.InRange(high.GetProperty("summary").GetProperty("pitch").GetProperty("medianHz").GetDouble(), 177, 183);

        var response = await _client.PostAsJsonAsync($"/api/voices/{lowId}/match", new { targetVoiceId = highId });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var up = await response.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(["targetVoiceId", "targetName", "pitch", "speed", "eq"], up.EnumerateObject().Select(p => p.Name));
        Assert.Equal(highId, up.GetProperty("targetVoiceId").GetString());
        Assert.Equal("High and quick", up.GetProperty("targetName").GetString());
        // 12 * log2(180 / 120) = +7.02 semitones.
        Assert.InRange(up.GetProperty("pitch").GetDouble(), 6.8, 7.2);
        Assert.InRange(up.GetProperty("speed").GetDouble(), 1.2, 1.3);
        Assert.Equal(10, up.GetProperty("eq").GetArrayLength());
        Assert.All(up.GetProperty("eq").EnumerateArray(), g => Assert.InRange(g.GetDouble(), -6, 6));

        var down = await (await _client.PostAsJsonAsync($"/api/voices/{highId}/match", new { targetVoiceId = lowId })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Low and slow", down.GetProperty("targetName").GetString());
        Assert.Equal(-up.GetProperty("pitch").GetDouble(), down.GetProperty("pitch").GetDouble());
        Assert.InRange(down.GetProperty("speed").GetDouble(), 0.77, 0.83);
        Assert.Equal(up.GetProperty("eq").EnumerateArray().Select(g => -g.GetDouble()), down.GetProperty("eq").EnumerateArray().Select(g => g.GetDouble()));

        // It is only a suggestion: neither voice was changed.
        Assert.Equal(low.GetProperty("settings").GetRawText(), (await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{lowId}")).GetProperty("settings").GetRawText());
        Assert.Equal(low.GetProperty("updatedAt").GetString(), (await _client.GetFromJsonAsync<JsonElement>($"/api/voices/{lowId}")).GetProperty("updatedAt").GetString());

        var same = await _client.PostAsJsonAsync($"/api/voices/{lowId}/match", new { targetVoiceId = lowId });
        Assert.Equal(HttpStatusCode.BadRequest, same.StatusCode);
        Assert.Equal("application/problem+json", same.Content.Headers.ContentType!.MediaType);
        Assert.Contains("different voice", (await same.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString());

        Assert.Equal(HttpStatusCode.BadRequest, (await _client.PostAsJsonAsync($"/api/voices/{lowId}/match", new { })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _client.PostAsJsonAsync($"/api/voices/{lowId}/match", new { targetVoiceId = "" })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.PostAsJsonAsync($"/api/voices/{lowId}/match", new { targetVoiceId = Guid.NewGuid().ToString("N") })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.PostAsJsonAsync($"/api/voices/{Guid.NewGuid():N}/match", new { targetVoiceId = highId })).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.PostAsJsonAsync($"/api/voices/{Guid.NewGuid():N}/match", new { })).StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{lowId}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/voices/{highId}")).StatusCode);
    }

    [Fact]
    public async Task Rejects_bad_uploads_with_problem_details()
    {
        var notWav = await _client.PostAsync("/api/voices", VoiceForm("not audio"u8.ToArray()));
        Assert.Equal(HttpStatusCode.BadRequest, notWav.StatusCode);
        Assert.Equal("application/problem+json", notWav.Content.Headers.ContentType!.MediaType);
        Assert.Contains("not a WAV", (await notWav.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString());

        var wav = TestSignals.Wav(TestSignals.Voice(16000, 5, 150), 16000);
        var noConsent = await _client.PostAsync("/api/voices", VoiceForm(wav, consent: "false"));
        Assert.Equal(HttpStatusCode.BadRequest, noConsent.StatusCode);

        var json = await _client.PostAsJsonAsync("/api/voices", new { name = "x" });
        Assert.Equal(HttpStatusCode.BadRequest, json.StatusCode);
    }

    [Fact]
    public async Task A_body_that_cannot_be_read_is_answered_with_problem_details_in_production_too()
    {
        // Outside Development the framework answers an unreadable body with a bare 400 unless told to throw.
        using var production = factory.WithWebHostBuilder(b => b.UseEnvironment("Production"));
        using var client = production.CreateClient();
        string id = Guid.NewGuid().ToString("N");

        foreach (var (method, path, body) in new[]
        {
            (HttpMethod.Post, $"/api/voices/{id}/match", "null"),
            (HttpMethod.Post, $"/api/voices/{id}/match", "{\"targetVoiceId\":5}"),
            (HttpMethod.Post, $"/api/voices/{id}/match", "{not json"),
            (HttpMethod.Patch, $"/api/voices/{id}", "{\"settings\":{\"pitch\":\"abc\"}}"),
            (HttpMethod.Patch, $"/api/voices/{id}", "{\"settings\":{\"eq\":[null,1]}}"),
            (HttpMethod.Post, "/api/presets", "{\"name\":\"x\",\"settings\":{\"pitch\":\"abc\"}}"),
        })
        {
            using var request = new HttpRequestMessage(method, path) { Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json") };
            var response = await client.SendAsync(request);
            Assert.True(response.StatusCode == HttpStatusCode.BadRequest, $"{method} {path} {body}: {(int)response.StatusCode}");
            Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
            var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(400, problem.GetProperty("status").GetInt32());
            Assert.False(string.IsNullOrWhiteSpace(problem.GetProperty("detail").GetString()));
        }
    }

    [Fact]
    public async Task Presets_say_which_sections_they_set()
    {
        var presets = (await _client.GetFromJsonAsync<JsonElement>("/api/presets")).EnumerateArray().ToList();
        JsonElement Preset(string id) => presets.Single(p => p.GetProperty("id").GetString() == id);

        // A whole-voice preset: scope is present and null.
        var narrator = Preset("warm-narrator");
        Assert.Equal(JsonValueKind.Null, narrator.GetProperty("scope").ValueKind);
        Assert.True(narrator.GetProperty("isFactory").GetBoolean());
        Assert.Equal(-0.2, narrator.GetProperty("settings").GetProperty("effort").GetDouble());

        // Section presets list their sections and carry complete settings (42 values), neutral outside the scope.
        var whisper = Preset("soft-whisper");
        Assert.Equal(["texture"], whisper.GetProperty("scope").EnumerateArray().Select(s => s.GetString()));
        Assert.Equal("Texture", whisper.GetProperty("category").GetString());
        Assert.Equal(0.9, whisper.GetProperty("settings").GetProperty("whisper").GetDouble());
        Assert.Equal(0, whisper.GetProperty("settings").GetProperty("pitch").GetDouble());
        Assert.Equal(42, whisper.GetProperty("settings").EnumerateObject().Count());
        Assert.Equal(["tone", "colour"], Preset("telephone").GetProperty("scope").EnumerateArray().Select(s => s.GetString()));
        Assert.Equal(3400, Preset("telephone").GetProperty("settings").GetProperty("highCut").GetDouble());

        Assert.Equal(["Natural", "Broadcast", "Character", "Texture", "Effects", "Space"],
            presets.Where(p => p.GetProperty("isFactory").GetBoolean()).Select(p => p.GetProperty("category").GetString()).Distinct());
    }

    [Fact]
    public async Task Presets_can_be_created_and_deleted()
    {
        var created = await _client.PostAsJsonAsync("/api/presets", new { name = "Api preset", scope = new[] { "space" }, settings = new { pitch = 2, growl = 0.3, tuneKey = 40 } });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var preset = await created.Content.ReadFromJsonAsync<JsonElement>();
        string id = preset.GetProperty("id").GetString()!;
        Assert.Equal(JsonValueKind.Null, preset.GetProperty("scope").ValueKind);  // saved presets are always the whole voice
        Assert.Equal(0.3, preset.GetProperty("settings").GetProperty("growl").GetDouble());
        Assert.Equal(11, preset.GetProperty("settings").GetProperty("tuneKey").GetDouble());
        Assert.Equal(20000, preset.GetProperty("settings").GetProperty("highCut").GetDouble());

        var listed = (await _client.GetFromJsonAsync<JsonElement>("/api/presets")).EnumerateArray().Single(p => p.GetProperty("id").GetString() == id);
        Assert.Equal(preset.GetRawText(), listed.GetRawText());

        Assert.Equal(HttpStatusCode.NoContent, (await _client.DeleteAsync($"/api/presets/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _client.DeleteAsync("/api/presets/natural")).StatusCode);
    }

    [Fact]
    public async Task Unknown_routes_return_404_for_api_and_the_app_shell_otherwise()
    {
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync("/api/does-not-exist")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync($"/api/voices/{Guid.NewGuid():N}")).StatusCode);

        var page = await _client.GetAsync("/voice/abc");
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Equal("text/html", page.Content.Headers.ContentType!.MediaType);
    }
}
