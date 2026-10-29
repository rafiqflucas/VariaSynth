using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using VariaSynth.Core.Audio;
using VariaSynth.Core.Voices;

namespace VariaSynth.Core.Speech;

/// <summary>
/// Real voice cloning through the ElevenLabs API ("instant voice cloning"). The reference recording is
/// uploaded once to create a remote voice; its id is stored on the profile and reused for every request.
/// </summary>
public sealed class ElevenLabsEngine(HttpClient http, IOptions<VariaSynthOptions> options, ILogger<ElevenLabsEngine>? logger = null)
    : ISpeechEngine
{
    public const string EngineId = "elevenlabs";

    private readonly ElevenLabsOptions _options = options.Value.ElevenLabs;
    private readonly ILogger _logger = logger ?? NullLogger<ElevenLabsEngine>.Instance;

    public string Id => EngineId;

    public string Name => "ElevenLabs voice clone";

    public string Description =>
        "Cloud voice cloning. Your reference recording is uploaded to ElevenLabs to create a private cloned voice that can say anything. Requires an API key.";

    public bool ClonesVoice => true;

    public IReadOnlyList<EngineOption> Options { get; } =
    [
        new("stability", "Stability", "range", 0, 1, 0.05, 0.5, "Lower is more expressive, higher is more consistent."),
        new("similarity", "Similarity", "range", 0, 1, 0.05, 0.75, "How closely to stick to the reference recording."),
        new("style", "Style", "range", 0, 1, 0.05, 0, "Exaggerates the speaking style of the recording."),
        new("speed", "Speed", "range", 0.7, 1.2, 0.01, 1, "Engine-side speaking rate.", "×"),
    ];

    private string? ApiKey =>
        !string.IsNullOrWhiteSpace(_options.ApiKey) ? _options.ApiKey : Environment.GetEnvironmentVariable("ELEVENLABS_API_KEY");

    public Task<EngineAvailability> CheckAvailabilityAsync(CancellationToken ct) => Task.FromResult(
        string.IsNullOrWhiteSpace(ApiKey)
            ? new EngineAvailability(false, "Add an API key (VariaSynth:ElevenLabs:ApiKey or the ELEVENLABS_API_KEY environment variable) to enable cloning.")
            : new EngineAvailability(true, $"Ready (model {_options.ModelId})."));

    public async Task<SynthesisResult> SynthesizeAsync(SynthesisRequest request, CancellationToken ct)
    {
        string key = ApiKey ?? throw new SpeechEngineException("ElevenLabs is not configured. Set VariaSynth:ElevenLabs:ApiKey or ELEVENLABS_API_KEY.", 503);

        string? created = null;
        if (!request.Voice.EngineVoiceIds.TryGetValue(Id, out var voiceId))
        {
            voiceId = created = await CreateCloneAsync(request, key, ct);
        }

        var pcm = await TextToSpeechAsync(voiceId, request, key, ct);
        if (pcm is null && created is null)
        {
            // The remote voice was deleted (404): clone again from the stored recording.
            _logger.LogInformation("ElevenLabs voice {RemoteId} no longer exists; re-cloning", voiceId);
            voiceId = created = await CreateCloneAsync(request, key, ct);
            pcm = await TextToSpeechAsync(voiceId, request, key, ct);
        }

        if (pcm is null)
        {
            throw new SpeechEngineException("ElevenLabs could not find the cloned voice.");
        }

        return new SynthesisResult(WavCodec.WrapPcm16(pcm, _options.OutputSampleRate), created);
    }

    public async Task OnVoiceDeletedAsync(VoiceProfile voice, CancellationToken ct)
    {
        if (!voice.EngineVoiceIds.TryGetValue(Id, out var voiceId) || ApiKey is not { } key)
        {
            return;
        }

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Delete, Url($"/v1/voices/{Uri.EscapeDataString(voiceId)}"));
            req.Headers.Add("xi-api-key", key);
            using var res = await http.SendAsync(req, ct);
            _logger.LogInformation("Deleted ElevenLabs voice {RemoteId}: {Status}", voiceId, (int)res.StatusCode);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            _logger.LogWarning(ex, "Could not delete ElevenLabs voice {RemoteId}", voiceId);
        }
    }

    private async Task<string> CreateCloneAsync(SynthesisRequest request, string key, CancellationToken ct)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent($"VariaSynth - {request.Voice.Name}"), "name");
        form.Add(new StringContent("Created by VariaSynth from a scripted reference recording."), "description");
        form.Add(new StringContent(_options.RemoveBackgroundNoise ? "true" : "false"), "remove_background_noise");
        var audio = new ByteArrayContent(await File.ReadAllBytesAsync(request.ReferenceAudioPath, ct));
        audio.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        form.Add(audio, "files", "reference.wav");

        using var req = new HttpRequestMessage(HttpMethod.Post, Url("/v1/voices/add")) { Content = form };
        req.Headers.Add("xi-api-key", key);
        using var res = await SendAsync(req, ct);
        await EnsureSuccessAsync(res, "create the voice clone", ct);

        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
        if (!doc.RootElement.TryGetProperty("voice_id", out var id) || id.GetString() is not { Length: > 0 } voiceId)
        {
            throw new SpeechEngineException("ElevenLabs did not return a voice id.");
        }

        _logger.LogInformation("Created ElevenLabs voice {RemoteId} for {VoiceId}", voiceId, request.Voice.Id);
        return voiceId;
    }

    // Returns raw 16-bit PCM, or null if the remote voice does not exist.
    private async Task<byte[]?> TextToSpeechAsync(string voiceId, SynthesisRequest request, string key, CancellationToken ct)
    {
        var body = new
        {
            text = request.Text,
            model_id = _options.ModelId,
            voice_settings = new
            {
                stability = Math.Clamp(request.Option("stability", 0.5), 0, 1),
                similarity_boost = Math.Clamp(request.Option("similarity", 0.75), 0, 1),
                style = Math.Clamp(request.Option("style", 0), 0, 1),
                use_speaker_boost = true,
                speed = Math.Clamp(request.Option("speed", 1), 0.7, 1.2),
            },
        };

        var url = Url($"/v1/text-to-speech/{Uri.EscapeDataString(voiceId)}?output_format=pcm_{_options.OutputSampleRate}");
        using var req = new HttpRequestMessage(HttpMethod.Post, url) { Content = JsonContent.Create(body) };
        req.Headers.Add("xi-api-key", key);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("audio/*"));
        using var res = await SendAsync(req, ct);
        if (res.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        await EnsureSuccessAsync(res, "generate speech", ct);
        return await res.Content.ReadAsByteArrayAsync(ct);
    }

    private async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        try
        {
            return await http.SendAsync(req, ct);
        }
        catch (HttpRequestException ex)
        {
            throw new SpeechEngineException($"Could not reach ElevenLabs: {ex.Message}", 502, ex);
        }
    }

    private static async Task EnsureSuccessAsync(HttpResponseMessage res, string action, CancellationToken ct)
    {
        if (res.IsSuccessStatusCode)
        {
            return;
        }

        string detail = await res.Content.ReadAsStringAsync(ct);
        try
        {
            using var doc = JsonDocument.Parse(detail);
            if (doc.RootElement.TryGetProperty("detail", out var d))
            {
                detail = d.ValueKind switch
                {
                    JsonValueKind.String => d.GetString() ?? detail,
                    JsonValueKind.Object when d.TryGetProperty("message", out var m) => m.GetString() ?? detail,
                    _ => d.ToString(),
                };
            }
        }
        catch (JsonException)
        {
            // Not JSON; use the raw body.
        }

        int status = res.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden ? 401 : 502;
        throw new SpeechEngineException($"ElevenLabs could not {action} ({(int)res.StatusCode}): {Truncate(detail, 300)}", status);
    }

    private string Url(string path) => _options.BaseUrl.TrimEnd('/') + path;

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max] + "…";
}
