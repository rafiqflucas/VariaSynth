namespace VariaSynth.Core.Voices;

/// <summary>Factory presets plus user presets persisted in <c>{data}/presets.json</c>.</summary>
public sealed class PresetStore
{
    private const int MaxUserPresets = 200;
    private readonly string _path;
    private readonly SemaphoreSlim _lock = new(1, 1);

    public PresetStore(string dataDirectory)
    {
        var root = Path.GetFullPath(dataDirectory);
        Directory.CreateDirectory(root);
        _path = Path.Combine(root, "presets.json");
    }

    public async Task<IReadOnlyList<TuningPreset>> ListAsync(CancellationToken ct = default)
    {
        var user = await ReadUserPresetsAsync(ct);
        return [.. FactoryPresets.All, .. user.OrderBy(p => p.Name, StringComparer.OrdinalIgnoreCase)];
    }

    public async Task<TuningPreset> CreateAsync(string name, string? description, TuningSettings settings, CancellationToken ct = default)
    {
        name = name?.Trim() ?? "";
        if (name.Length is 0 or > 40)
        {
            throw new VariaSynthException("Preset names must be between 1 and 40 characters.");
        }

        var preset = new TuningPreset
        {
            Id = VoiceStore.NewId(),
            Name = name,
            Description = (description ?? "").Trim() is { Length: > 0 } d ? d[..Math.Min(d.Length, 160)] : "Custom preset",
            Category = "Custom",
            IsFactory = false,
            Settings = (settings ?? new TuningSettings()).Sanitize(),
        };

        await _lock.WaitAsync(ct);
        try
        {
            var presets = await ReadUserPresetsAsync(ct);
            if (presets.Count >= MaxUserPresets)
            {
                throw new VariaSynthException($"You can save up to {MaxUserPresets} presets. Delete some first.");
            }

            presets.Add(preset);
            await VoiceStore.WriteJsonAsync(_path, presets, JsonDefaults.Files, ct);
            return preset;
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<bool> DeleteAsync(string id, CancellationToken ct = default)
    {
        if (FactoryPresets.All.Any(p => p.Id == id))
        {
            throw new VariaSynthException("Built-in presets cannot be deleted.");
        }

        await _lock.WaitAsync(ct);
        try
        {
            var presets = await ReadUserPresetsAsync(ct);
            int removed = presets.RemoveAll(p => p.Id == id);
            if (removed > 0)
            {
                await VoiceStore.WriteJsonAsync(_path, presets, JsonDefaults.Files, ct);
            }

            return removed > 0;
        }
        finally
        {
            _lock.Release();
        }
    }

    private async Task<List<TuningPreset>> ReadUserPresetsAsync(CancellationToken ct) =>
        await VoiceStore.ReadJsonAsync<List<TuningPreset>>(_path, ct) ?? [];
}
