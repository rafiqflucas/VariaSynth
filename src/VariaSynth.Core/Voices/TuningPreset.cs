using System.Text.Json;

namespace VariaSynth.Core.Voices;

public sealed record TuningPreset
{
    public string Id { get; init; } = "";

    public string Name { get; init; } = "";

    public string Description { get; init; } = "";

    /// <summary>"Natural", "Broadcast", "Character", "Texture", "Effects", "Space" or "Custom".</summary>
    public string Category { get; init; } = "Custom";

    public bool IsFactory { get; init; }

    /// <summary>
    /// The studio sections this preset sets: "shape", "melody", "delivery", "texture", "layers", "tone",
    /// "colour", "space" or "output". Applying it changes only those and leaves the rest of the voice alone.
    /// Null replaces the whole voice.
    /// </summary>
    public string[]? Scope { get; init; }

    public TuningSettings Settings { get; init; } = new();
}

/// <summary>
/// Built-in starting points. They are data, not code: <c>factory-presets.json</c> is embedded here and also
/// read by the web tests, which render every preset. Each entry lists only the settings that differ from
/// the natural voice; EQ arrays follow the 31 Hz .. 16 kHz band order.
/// </summary>
public static class FactoryPresets
{
    internal const string ResourceName = "VariaSynth.Core.Voices.factory-presets.json";

    public static IReadOnlyList<TuningPreset> All { get; } = Load();

    private static TuningPreset[] Load()
    {
        using var stream = typeof(FactoryPresets).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"Embedded resource '{ResourceName}' is missing.");
        var presets = JsonSerializer.Deserialize<TuningPreset[]>(stream, JsonDefaults.Files) ?? [];
        return [.. presets.Select(p => p with { IsFactory = true, Settings = p.Settings.Sanitize() })];
    }
}
