using System.Text.Json;
using System.Text.RegularExpressions;
using VariaSynth.Core.Analysis;

namespace VariaSynth.Core.Voices;

public static class JsonDefaults
{
    /// <summary>Options for files on disk: camelCase like the HTTP API, indented for readability.</summary>
    public static JsonSerializerOptions Files { get; } = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    /// <summary>Compact options for large payloads (analysis files).</summary>
    public static JsonSerializerOptions Compact { get; } = new(JsonSerializerDefaults.Web);
}

public enum VoiceAudio
{
    /// <summary>The trimmed, normalised recording the studio plays.</summary>
    Processed,

    /// <summary>The file exactly as uploaded.</summary>
    Original,
}

/// <summary>
/// File-system storage for voices. Layout:
/// <code>
/// {data}/voices/{id}/profile.json | original.wav | source.wav | analysis.json
/// {data}/voices/{id}/clips/{clipId}.json | {clipId}.wav | {clipId}.analysis.json
/// </code>
/// </summary>
public sealed partial class VoiceStore
{
    private readonly SemaphoreSlim _lock = new(1, 1);

    public VoiceStore(string dataDirectory)
    {
        VoicesDirectory = Path.Combine(Path.GetFullPath(dataDirectory), "voices");
        Directory.CreateDirectory(VoicesDirectory);
    }

    public string VoicesDirectory { get; }

    public static string NewId() => Guid.NewGuid().ToString("N");

    public static bool IsValidId(string? id) => id is not null && IdPattern().IsMatch(id);

    public async Task<IReadOnlyList<VoiceProfile>> ListAsync(CancellationToken ct = default)
    {
        var profiles = new List<VoiceProfile>();
        foreach (var dir in Directory.EnumerateDirectories(VoicesDirectory))
        {
            var profile = await ReadJsonAsync<VoiceProfile>(Path.Combine(dir, "profile.json"), ct);
            if (profile is not null)
            {
                profiles.Add(profile);
            }
        }

        return profiles.OrderByDescending(p => p.CreatedAt).ToList();
    }

    public Task<VoiceProfile?> GetAsync(string id, CancellationToken ct = default) =>
        IsValidId(id) ? ReadJsonAsync<VoiceProfile>(ProfilePath(id), ct) : Task.FromResult<VoiceProfile?>(null);

    public async Task CreateAsync(VoiceProfile profile, byte[] originalWav, byte[] processedWav, VoiceAnalysis analysis, CancellationToken ct = default)
    {
        EnsureValid(profile.Id);
        var dir = VoiceDirectory(profile.Id);
        Directory.CreateDirectory(dir);
        await WriteBytesAsync(Path.Combine(dir, "original.wav"), originalWav, ct);
        await WriteBytesAsync(Path.Combine(dir, "source.wav"), processedWav, ct);
        await WriteJsonAsync(Path.Combine(dir, "analysis.json"), analysis, JsonDefaults.Compact, ct);
        await WriteJsonAsync(ProfilePath(profile.Id), profile, JsonDefaults.Files, ct);
    }

    /// <summary>Read-modify-write under a lock so concurrent updates (e.g. settings and engine ids) do not overwrite each other.</summary>
    public async Task<VoiceProfile?> UpdateAsync(string id, Func<VoiceProfile, VoiceProfile> update, CancellationToken ct = default)
    {
        if (!IsValidId(id))
        {
            return null;
        }

        await _lock.WaitAsync(ct);
        try
        {
            var current = await ReadJsonAsync<VoiceProfile>(ProfilePath(id), ct);
            if (current is null)
            {
                return null;
            }

            var updated = update(current) with { Id = current.Id, CreatedAt = current.CreatedAt, UpdatedAt = DateTimeOffset.UtcNow };
            await WriteJsonAsync(ProfilePath(id), updated, JsonDefaults.Files, ct);
            return updated;
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<bool> DeleteAsync(string id, CancellationToken ct = default)
    {
        if (!IsValidId(id) || !Directory.Exists(VoiceDirectory(id)))
        {
            return false;
        }

        await _lock.WaitAsync(ct);
        try
        {
            Directory.Delete(VoiceDirectory(id), recursive: true);
            return true;
        }
        finally
        {
            _lock.Release();
        }
    }

    public string? GetAudioPath(string id, VoiceAudio variant)
    {
        if (!IsValidId(id))
        {
            return null;
        }

        var path = Path.Combine(VoiceDirectory(id), variant == VoiceAudio.Original ? "original.wav" : "source.wav");
        return File.Exists(path) ? path : null;
    }

    public Task<VoiceAnalysis?> GetAnalysisAsync(string id, CancellationToken ct = default) =>
        IsValidId(id) ? ReadJsonAsync<VoiceAnalysis>(Path.Combine(VoiceDirectory(id), "analysis.json"), ct) : Task.FromResult<VoiceAnalysis?>(null);

    public async Task SaveClipAsync(SpeechClip clip, byte[] wav, VoiceAnalysis analysis, CancellationToken ct = default)
    {
        EnsureValid(clip.VoiceId);
        EnsureValid(clip.Id);
        var dir = ClipDirectory(clip.VoiceId);
        Directory.CreateDirectory(dir);
        await WriteBytesAsync(Path.Combine(dir, $"{clip.Id}.wav"), wav, ct);
        await WriteJsonAsync(Path.Combine(dir, $"{clip.Id}.analysis.json"), analysis, JsonDefaults.Compact, ct);
        await WriteJsonAsync(Path.Combine(dir, $"{clip.Id}.json"), clip, JsonDefaults.Files, ct);
    }

    public async Task<IReadOnlyList<SpeechClip>> ListClipsAsync(string voiceId, CancellationToken ct = default)
    {
        if (!IsValidId(voiceId) || !Directory.Exists(ClipDirectory(voiceId)))
        {
            return [];
        }

        var clips = new List<SpeechClip>();
        foreach (var file in Directory.EnumerateFiles(ClipDirectory(voiceId), "*.json"))
        {
            if (file.EndsWith(".analysis.json", StringComparison.Ordinal))
            {
                continue;
            }

            var clip = await ReadJsonAsync<SpeechClip>(file, ct);
            if (clip is not null)
            {
                clips.Add(clip);
            }
        }

        return clips.OrderByDescending(c => c.CreatedAt).ToList();
    }

    public Task<SpeechClip?> GetClipAsync(string voiceId, string clipId, CancellationToken ct = default) =>
        IsValidId(voiceId) && IsValidId(clipId)
            ? ReadJsonAsync<SpeechClip>(Path.Combine(ClipDirectory(voiceId), $"{clipId}.json"), ct)
            : Task.FromResult<SpeechClip?>(null);

    public string? GetClipAudioPath(string voiceId, string clipId)
    {
        if (!IsValidId(voiceId) || !IsValidId(clipId))
        {
            return null;
        }

        var path = Path.Combine(ClipDirectory(voiceId), $"{clipId}.wav");
        return File.Exists(path) ? path : null;
    }

    public Task<VoiceAnalysis?> GetClipAnalysisAsync(string voiceId, string clipId, CancellationToken ct = default) =>
        IsValidId(voiceId) && IsValidId(clipId)
            ? ReadJsonAsync<VoiceAnalysis>(Path.Combine(ClipDirectory(voiceId), $"{clipId}.analysis.json"), ct)
            : Task.FromResult<VoiceAnalysis?>(null);

    public bool DeleteClip(string voiceId, string clipId)
    {
        if (!IsValidId(voiceId) || !IsValidId(clipId))
        {
            return false;
        }

        bool found = false;
        foreach (var suffix in new[] { ".json", ".wav", ".analysis.json" })
        {
            var path = Path.Combine(ClipDirectory(voiceId), clipId + suffix);
            if (File.Exists(path))
            {
                File.Delete(path);
                found = true;
            }
        }

        return found;
    }

    /// <summary>Keeps only the newest <paramref name="keep"/> clips of a voice.</summary>
    public async Task PruneClipsAsync(string voiceId, int keep, CancellationToken ct = default)
    {
        var clips = await ListClipsAsync(voiceId, ct);
        foreach (var old in clips.Skip(keep))
        {
            DeleteClip(voiceId, old.Id);
        }
    }

    private string VoiceDirectory(string id) => Path.Combine(VoicesDirectory, id);

    private string ProfilePath(string id) => Path.Combine(VoiceDirectory(id), "profile.json");

    private string ClipDirectory(string voiceId) => Path.Combine(VoiceDirectory(voiceId), "clips");

    private static void EnsureValid(string id)
    {
        if (!IsValidId(id))
        {
            throw new ArgumentException($"Invalid id '{id}'.", nameof(id));
        }
    }

    internal static async Task<T?> ReadJsonAsync<T>(string path, CancellationToken ct)
        where T : class
    {
        if (!File.Exists(path))
        {
            return null;
        }

        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 4096, useAsync: true);
        return await JsonSerializer.DeserializeAsync<T>(stream, JsonDefaults.Files, ct);
    }

    internal static async Task WriteJsonAsync<T>(string path, T value, JsonSerializerOptions options, CancellationToken ct)
    {
        var temp = path + ".tmp";
        await using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 4096, useAsync: true))
        {
            await JsonSerializer.SerializeAsync(stream, value, options, ct);
        }

        File.Move(temp, path, overwrite: true);
    }

    private static async Task WriteBytesAsync(string path, byte[] bytes, CancellationToken ct)
    {
        var temp = path + ".tmp";
        await File.WriteAllBytesAsync(temp, bytes, ct);
        File.Move(temp, path, overwrite: true);
    }

    [GeneratedRegex("^[a-f0-9]{32}$")]
    private static partial Regex IdPattern();
}
