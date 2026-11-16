using System.Reflection;
using VariaSynth.Core;
using VariaSynth.Core.Scripts;
using VariaSynth.Core.Speech;
using VariaSynth.Core.Voices;

namespace VariaSynth.Api.Endpoints;

public sealed record CreatePresetRequest(string Name, string? Description, TuningSettings Settings);

public static class ApiEndpoints
{
    private const string WavContentType = "audio/wav";

    public static IEndpointRouteBuilder MapVariaSynthApi(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api");

        api.MapGet("/health", () => new
        {
            status = "ok",
            version = typeof(ApiEndpoints).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "1.0.0",
        });

        MapScripts(api);
        MapPresets(api);
        MapVoices(api);
        MapSpeech(api);
        return app;
    }

    private static void MapScripts(RouteGroupBuilder api)
    {
        api.MapGet("/scripts", (ScriptLibrary scripts) => scripts.All);
        api.MapGet("/scripts/{id}", (string id, ScriptLibrary scripts) =>
            scripts.Find(id) ?? throw new NotFoundException("Script not found."));
    }

    private static void MapPresets(RouteGroupBuilder api)
    {
        api.MapGet("/presets", (PresetStore presets, CancellationToken ct) => presets.ListAsync(ct));

        api.MapPost("/presets", async (CreatePresetRequest body, PresetStore presets, CancellationToken ct) =>
        {
            var preset = await presets.CreateAsync(body.Name, body.Description, body.Settings, ct);
            return TypedResults.Created($"/api/presets/{preset.Id}", preset);
        });

        api.MapDelete("/presets/{id}", async (string id, PresetStore presets, CancellationToken ct) =>
            await presets.DeleteAsync(id, ct) ? Results.NoContent() : throw new NotFoundException("Preset not found."));
    }

    private static void MapVoices(RouteGroupBuilder api)
    {
        var voices = api.MapGroup("/voices");

        voices.MapGet("/", (VoiceLibrary library, CancellationToken ct) => library.ListAsync(ct));

        // multipart/form-data: name, scriptId, consent ("true"), audio (WAV file).
        voices.MapPost("/", async (HttpRequest request, VoiceLibrary library, CancellationToken ct) =>
        {
            if (!request.HasFormContentType)
            {
                throw new VariaSynthException("Send the recording as multipart/form-data with fields name, scriptId, consent and audio.");
            }

            var form = await request.ReadFormAsync(ct);
            var file = form.Files.GetFile("audio") ?? throw new InvalidAudioException("Attach the recording in the 'audio' field.");
            using var buffer = new MemoryStream((int)Math.Min(file.Length, int.MaxValue));
            await file.CopyToAsync(buffer, ct);

            var consent = form["consent"].ToString();
            var profile = await library.CreateAsync(
                new CreateVoiceCommand(
                    form["name"].ToString(),
                    form["scriptId"].ToString(),
                    consent.Equals("true", StringComparison.OrdinalIgnoreCase) || consent is "on" or "1",
                    buffer.ToArray()),
                ct);
            return TypedResults.Created($"/api/voices/{profile.Id}", profile);
        });

        voices.MapGet("/{id}", (string id, VoiceLibrary library, CancellationToken ct) => library.GetAsync(id, ct));

        voices.MapPatch("/{id}", (string id, UpdateVoiceCommand body, VoiceLibrary library, CancellationToken ct) =>
            library.UpdateAsync(id, body, ct));

        voices.MapDelete("/{id}", async (string id, VoiceLibrary library, SpeechService speech, CancellationToken ct) =>
        {
            var deleted = await library.DeleteAsync(id, ct);
            await speech.OnVoiceDeletedAsync(deleted, ct);
            return Results.NoContent();
        });

        voices.MapGet("/{id}/audio", (string id, string? variant, VoiceLibrary library) =>
        {
            var which = string.Equals(variant, "original", StringComparison.OrdinalIgnoreCase) ? VoiceAudio.Original : VoiceAudio.Processed;
            return Results.File(library.GetAudioPath(id, which), WavContentType, enableRangeProcessing: true);
        });

        voices.MapGet("/{id}/analysis", (string id, VoiceLibrary library, CancellationToken ct) => library.GetAnalysisAsync(id, ct));

        // Borrow from another voice: pitch, speed and EQ that move this voice toward { targetVoiceId }.
        voices.MapPost("/{id}/match", (string id, MatchVoiceCommand body, VoiceLibrary library, CancellationToken ct) =>
            library.MatchAsync(id, body, ct));
    }

    private static void MapSpeech(RouteGroupBuilder api)
    {
        api.MapGet("/engines", (SpeechService speech, CancellationToken ct) => speech.GetEnginesAsync(ct));

        api.MapPost("/voices/{id}/speak", async (string id, SpeakCommand body, SpeechService speech, CancellationToken ct) =>
        {
            var clip = await speech.SpeakAsync(id, body, ct);
            return TypedResults.Created($"/api/voices/{id}/clips/{clip.Id}", clip);
        });

        var clips = api.MapGroup("/voices/{id}/clips");

        clips.MapGet("/", async (string id, VoiceLibrary library, VoiceStore store, CancellationToken ct) =>
        {
            await library.GetAsync(id, ct);
            return await store.ListClipsAsync(id, ct);
        });

        clips.MapGet("/{clipId}", async (string id, string clipId, VoiceStore store, CancellationToken ct) =>
            await store.GetClipAsync(id, clipId, ct) ?? throw new NotFoundException("Clip not found."));

        clips.MapGet("/{clipId}/audio", (string id, string clipId, VoiceStore store) =>
            Results.File(store.GetClipAudioPath(id, clipId) ?? throw new NotFoundException("Clip not found."), WavContentType, enableRangeProcessing: true));

        clips.MapGet("/{clipId}/analysis", async (string id, string clipId, VoiceStore store, CancellationToken ct) =>
            await store.GetClipAnalysisAsync(id, clipId, ct) ?? throw new NotFoundException("Clip not found."));

        clips.MapDelete("/{clipId}", (string id, string clipId, VoiceStore store) =>
            store.DeleteClip(id, clipId) ? Results.NoContent() : throw new NotFoundException("Clip not found."));
    }
}
