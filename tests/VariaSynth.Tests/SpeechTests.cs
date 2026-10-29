using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using VariaSynth.Core;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Audio;
using VariaSynth.Core.Scripts;
using VariaSynth.Core.Speech;
using VariaSynth.Core.Voices;

namespace VariaSynth.Tests;

/// <summary>A configurable in-memory engine that speaks a synthetic tone at a fixed pitch.</summary>
internal sealed class FakeEngine(string id, bool clones, double pitchHz = 200, bool available = true) : ISpeechEngine
{
    public string Id => id;

    public string Name => $"Fake {id}";

    public string Description => "Test engine";

    public bool ClonesVoice => clones;

    public IReadOnlyList<EngineOption> Options { get; } = [new("level", "Level", "range", 0, 1, 0.1, 0.5)];

    public List<SynthesisRequest> Requests { get; } = [];

    public List<string> Deleted { get; } = [];

    public Task<EngineAvailability> CheckAvailabilityAsync(CancellationToken ct) =>
        Task.FromResult(new EngineAvailability(available, available ? "ready" : "offline"));

    public Task<SynthesisResult> SynthesizeAsync(SynthesisRequest request, CancellationToken ct)
    {
        Requests.Add(request);
        var wav = TestSignals.Wav(TestSignals.Voice(16000, 1.5, pitchHz), 16000);
        return Task.FromResult(new SynthesisResult(wav, clones && !request.Voice.EngineVoiceIds.ContainsKey(id) ? "remote-123" : null));
    }

    public Task OnVoiceDeletedAsync(VoiceProfile voice, CancellationToken ct)
    {
        Deleted.Add(voice.Id);
        return Task.CompletedTask;
    }
}

public class SpeechServiceTests : IDisposable
{
    private readonly TempDirectory _dir = new();
    private readonly VoiceStore _store;
    private readonly VoiceLibrary _library;

    public SpeechServiceTests()
    {
        _store = new VoiceStore(_dir.Path);
        _library = new VoiceLibrary(_store, new ScriptLibrary());
    }

    public void Dispose() => _dir.Dispose();

    private SpeechService Service(params ISpeechEngine[] engines) =>
        new(engines, _library, _store, Options.Create(new VariaSynthOptions { MaxClipsPerVoice = 2 }));

    private Task<VoiceProfile> NewVoice(double f0 = 120) =>
        _library.CreateAsync(new CreateVoiceCommand("Speaker", "quick-hello", true, VoiceLibraryTests.Recording(8, f0)));

    [Fact]
    public async Task Generic_engine_output_gets_a_pitch_match_toward_the_voice()
    {
        var voice = await NewVoice(f0: 120);
        var engine = new FakeEngine("generic", clones: false, pitchHz: 240);

        var clip = await Service(engine).SpeakAsync(voice.Id, new SpeakCommand("  Hello world  ", "generic", new() { ["level"] = 0.2 }));

        Assert.Equal("Hello world", clip.Text);
        Assert.Equal("generic", clip.EngineId);
        Assert.NotNull(clip.Match);
        Assert.InRange(clip.Match!.PitchSemitones, -12.5, -11.5);
        Assert.Equal(EqBands.Count, clip.Match.Eq.Length);
        Assert.Equal(0.2, engine.Requests.Single().Option("level", 0));
        Assert.NotNull(_store.GetClipAudioPath(voice.Id, clip.Id));
        Assert.NotEmpty((await _store.GetClipAnalysisAsync(voice.Id, clip.Id))!.Marks.Positions);
    }

    [Fact]
    public async Task Match_can_be_turned_off()
    {
        var voice = await NewVoice();
        var clip = await Service(new FakeEngine("generic", false)).SpeakAsync(voice.Id, new SpeakCommand("Hi", "generic", null, MatchVoice: false));

        Assert.Null(clip.Match);
    }

    [Fact]
    public async Task Cloning_engine_stores_its_remote_voice_id_once()
    {
        var voice = await NewVoice();
        var engine = new FakeEngine("cloner", clones: true);
        var service = Service(engine);

        var first = await service.SpeakAsync(voice.Id, new SpeakCommand("One", null, null));
        await service.SpeakAsync(voice.Id, new SpeakCommand("Two", null, null));
        await service.SpeakAsync(voice.Id, new SpeakCommand("Three", null, null));

        Assert.Null(first.Match);
        Assert.Equal("remote-123", (await _library.GetAsync(voice.Id)).EngineVoiceIds["cloner"]);
        Assert.Equal("remote-123", engine.Requests[^1].Voice.EngineVoiceIds["cloner"]);
        Assert.Equal(2, (await _store.ListClipsAsync(voice.Id)).Count); // pruned to MaxClipsPerVoice
    }

    [Fact]
    public async Task Default_engine_prefers_an_available_cloning_engine()
    {
        var voice = await NewVoice();
        var generic = new FakeEngine("generic", clones: false);
        var offlineCloner = new FakeEngine("offline", clones: true, available: false);
        var cloner = new FakeEngine("cloner", clones: true);

        var clip = await Service(generic, offlineCloner, cloner).SpeakAsync(voice.Id, new SpeakCommand("Hi", null, null));
        Assert.Equal("cloner", clip.EngineId);

        var fallback = await Service(generic, offlineCloner).SpeakAsync(voice.Id, new SpeakCommand("Hi", null, null));
        Assert.Equal("generic", fallback.EngineId);
    }

    [Fact]
    public async Task Rejects_bad_requests()
    {
        var voice = await NewVoice();
        var service = Service(new FakeEngine("generic", false), new FakeEngine("offline", false, available: false));

        await Assert.ThrowsAsync<VariaSynthException>(() => service.SpeakAsync(voice.Id, new SpeakCommand("   ", null, null)));
        await Assert.ThrowsAsync<VariaSynthException>(() => service.SpeakAsync(voice.Id, new SpeakCommand(new string('a', 2001), null, null)));
        await Assert.ThrowsAsync<VariaSynthException>(() => service.SpeakAsync(voice.Id, new SpeakCommand("Hi", "missing", null)));
        var offline = await Assert.ThrowsAsync<SpeechEngineException>(() => service.SpeakAsync(voice.Id, new SpeakCommand("Hi", "offline", null)));
        Assert.Equal(503, offline.StatusCode);
        await Assert.ThrowsAsync<NotFoundException>(() => service.SpeakAsync(VoiceStore.NewId(), new SpeakCommand("Hi", null, null)));
    }

    [Fact]
    public void Match_removes_overall_level_difference_and_skips_unusable_bands()
    {
        var target = new VoiceSummary
        {
            SampleRate = 48000,
            Pitch = new PitchStats { MedianHz = 110 },
            BandLevelsDb = [-30, -20, -10, -5, -5, -10, -15, -20, -30, -40],
        };
        var clip = new VoiceSummary
        {
            SampleRate = 22050,
            Pitch = new PitchStats { MedianHz = 220 },
            BandLevelsDb = [-40, -30, -20, -15, -15, -20, -15, -30, -100, -100],
        };

        var match = SpeechService.ComputeMatch(target, clip);

        Assert.Equal(-12, match.PitchSemitones);
        Assert.Equal(0, match.Eq[0]);  // below 60 Hz: ignored
        Assert.Equal(0, match.Eq[8]);  // above the clip's Nyquist: ignored
        Assert.Equal(0, match.Eq[9]);
        Assert.True(match.Eq[6] < 0);  // clip is relatively louder at 2 kHz
        Assert.Equal(match.Eq[2], match.Eq[3]);
    }
}

public class ElevenLabsEngineTests
{
    private sealed class FakeHandler(Func<HttpRequestMessage, string, HttpResponseMessage> respond) : HttpMessageHandler
    {
        public List<(HttpRequestMessage Request, string Body)> Calls { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            string body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
            Calls.Add((request, body));
            return respond(request, body);
        }
    }

    private static readonly byte[] Pcm = new byte[24000 * 2];

    private static (ElevenLabsEngine Engine, FakeHandler Handler) Create(Func<HttpRequestMessage, string, HttpResponseMessage> respond, string? key = "test-key")
    {
        var handler = new FakeHandler(respond);
        var options = Options.Create(new VariaSynthOptions { ElevenLabs = new ElevenLabsOptions { ApiKey = key, BaseUrl = "https://example.test" } });
        return (new ElevenLabsEngine(new HttpClient(handler), options), handler);
    }

    private static SynthesisRequest Request(TempDirectory dir, Dictionary<string, string>? ids = null)
    {
        var path = Path.Combine(dir.Path, "ref.wav");
        File.WriteAllBytes(path, TestSignals.Wav(TestSignals.Voice(16000, 1, 150), 16000));
        var voice = new VoiceProfile { Id = VoiceStore.NewId(), Name = "Sam", EngineVoiceIds = ids ?? [] };
        return new SynthesisRequest(voice, "Hello there", path, new Dictionary<string, double> { ["stability"] = 0.3, ["speed"] = 5 });
    }

    private static HttpResponseMessage Json(string json, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };

    [Fact]
    public async Task Clones_on_first_use_then_synthesises()
    {
        using var dir = new TempDirectory();
        var (engine, handler) = Create((req, _) => req.RequestUri!.AbsolutePath == "/v1/voices/add"
            ? Json("""{"voice_id":"abc123","requires_verification":false}""")
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Pcm) });

        var result = await engine.SynthesizeAsync(Request(dir), CancellationToken.None);

        Assert.Equal("abc123", result.EngineVoiceId);
        var clip = WavCodec.ReadMono(result.Wav);
        Assert.Equal(24000, clip.SampleRate);
        Assert.Equal(1.0, clip.DurationSeconds, 3);

        Assert.Equal(2, handler.Calls.Count);
        var (clone, cloneBody) = handler.Calls[0];
        Assert.Equal(HttpMethod.Post, clone.Method);
        Assert.Equal("test-key", clone.Headers.GetValues("xi-api-key").Single());
        Assert.Contains("name=files", cloneBody);
        Assert.Contains("VariaSynth - Sam", cloneBody);

        var (tts, ttsBody) = handler.Calls[1];
        Assert.Equal("/v1/text-to-speech/abc123", tts.RequestUri!.AbsolutePath);
        Assert.Equal("?output_format=pcm_24000", tts.RequestUri.Query);
        using var json = JsonDocument.Parse(ttsBody);
        Assert.Equal("Hello there", json.RootElement.GetProperty("text").GetString());
        Assert.Equal(0.3, json.RootElement.GetProperty("voice_settings").GetProperty("stability").GetDouble());
        Assert.Equal(1.2, json.RootElement.GetProperty("voice_settings").GetProperty("speed").GetDouble());
    }

    [Fact]
    public async Task Reuses_an_existing_clone_and_re_clones_when_it_was_deleted()
    {
        using var dir = new TempDirectory();
        int ttsCalls = 0;
        var (engine, handler) = Create((req, _) =>
        {
            if (req.RequestUri!.AbsolutePath == "/v1/voices/add")
            {
                return Json("""{"voice_id":"fresh"}""");
            }

            return ++ttsCalls == 1 ? Json("""{"detail":{"message":"voice not found"}}""", HttpStatusCode.NotFound) : new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Pcm) };
        });

        var result = await engine.SynthesizeAsync(Request(dir, new() { ["elevenlabs"] = "stale" }), CancellationToken.None);

        Assert.Equal("fresh", result.EngineVoiceId);
        Assert.Equal(["/v1/text-to-speech/stale", "/v1/voices/add", "/v1/text-to-speech/fresh"], handler.Calls.Select(c => c.Request.RequestUri!.AbsolutePath));
    }

    [Fact]
    public async Task Reports_api_errors_with_their_message()
    {
        using var dir = new TempDirectory();
        var (engine, _) = Create((_, _) => Json("""{"detail":{"status":"invalid_api_key","message":"Invalid API key"}}""", HttpStatusCode.Unauthorized));

        var ex = await Assert.ThrowsAsync<SpeechEngineException>(() => engine.SynthesizeAsync(Request(dir), CancellationToken.None));

        Assert.Equal(401, ex.StatusCode);
        Assert.Contains("Invalid API key", ex.Message);
    }

    [Fact]
    public async Task Is_unavailable_without_an_api_key()
    {
        var previous = Environment.GetEnvironmentVariable("ELEVENLABS_API_KEY");
        Environment.SetEnvironmentVariable("ELEVENLABS_API_KEY", null);
        try
        {
            var (engine, handler) = Create((_, _) => throw new InvalidOperationException("no network expected"), key: null);
            Assert.False((await engine.CheckAvailabilityAsync(CancellationToken.None)).Available);
            Assert.Empty(handler.Calls);
        }
        finally
        {
            Environment.SetEnvironmentVariable("ELEVENLABS_API_KEY", previous);
        }
    }

    [Fact]
    public async Task Deletes_the_remote_voice_with_the_profile()
    {
        var (engine, handler) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.OK));
        await engine.OnVoiceDeletedAsync(new VoiceProfile { EngineVoiceIds = new() { ["elevenlabs"] = "abc" } }, CancellationToken.None);

        Assert.Equal(HttpMethod.Delete, handler.Calls.Single().Request.Method);
        Assert.Equal("/v1/voices/abc", handler.Calls.Single().Request.RequestUri!.AbsolutePath);
    }
}

public class ESpeakEngineTests
{
    [Fact]
    public async Task Synthesises_wav_when_espeak_is_installed()
    {
        var engine = new ESpeakEngine(Options.Create(new VariaSynthOptions()));
        if (!(await engine.CheckAvailabilityAsync(CancellationToken.None)).Available)
        {
            return; // eSpeak NG is optional; nothing to test on machines without it.
        }

        var voice = new VoiceProfile
        {
            Summary = new VoiceSummary { WordsPerMinute = 150, Pitch = new PitchStats { MedianHz = 210 } },
        };
        var result = await engine.SynthesizeAsync(
            new SynthesisRequest(voice, "Testing one two three.", "", new Dictionary<string, double>()),
            CancellationToken.None);

        var clip = WavCodec.ReadMono(result.Wav);
        Assert.True(clip.DurationSeconds > 0.5);
        Assert.Null(result.EngineVoiceId);
    }

    [Fact]
    public async Task Reports_a_missing_executable_as_unavailable()
    {
        var options = new VariaSynthOptions { ESpeak = new ESpeakOptions { ExecutablePath = "definitely-not-espeak-xyz" } };
        var status = await new ESpeakEngine(Options.Create(options)).CheckAvailabilityAsync(CancellationToken.None);

        Assert.False(status.Available);
        Assert.Contains("not found", status.Message);
    }
}
