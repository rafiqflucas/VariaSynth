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
    public async Task Presets_can_be_created_and_deleted()
    {
        var created = await _client.PostAsJsonAsync("/api/presets", new { name = "Api preset", settings = new { pitch = 2 } });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        string id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;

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
