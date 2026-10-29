namespace VariaSynth.Core.Voices;

public sealed record TuningPreset
{
    public string Id { get; init; } = "";

    public string Name { get; init; } = "";

    public string Description { get; init; } = "";

    /// <summary>"Natural", "Character", "Broadcast", "Space" or "Custom".</summary>
    public string Category { get; init; } = "Custom";

    public bool IsFactory { get; init; }

    public TuningSettings Settings { get; init; } = new();
}

/// <summary>Built-in starting points. EQ arrays follow the 31 Hz .. 16 kHz band order.</summary>
public static class FactoryPresets
{
    public static IReadOnlyList<TuningPreset> All { get; } =
    [
        Preset("natural", "Natural", "Your voice exactly as recorded.", "Natural", new()),
        Preset("warm-narrator", "Warm Narrator", "Slightly deeper and fuller, with gentle compression. Great for audiobooks.", "Natural", new()
        {
            Pitch = -2, Formant = -1, Speed = 0.95,
            Eq = [0, 1.5, 3, 2, 0, -0.5, 0, 1.5, 1, 0],
            Compress = 0.45, Reverb = 0.08, Room = 0.3,
        }),
        Preset("bright-podcast", "Bright Podcast", "Clear and present, cuts through on small speakers.", "Broadcast", new()
        {
            Formant = 0.5,
            Eq = [-6, -3, -1, -1.5, 0, 0.5, 2.5, 3.5, 2.5, 1.5],
            Compress = 0.6,
        }),
        Preset("radio-host", "Radio Host", "Big low end, forward presence and heavy compression.", "Broadcast", new()
        {
            Pitch = -1, Formant = -0.5,
            Eq = [0, 4, 4.5, 1, -1.5, 0, 2.5, 3.5, 1.5, 0],
            Drive = 0.12, Compress = 0.85, Output = -1,
        }),
        Preset("telephone", "Telephone", "Narrow-band, slightly crunchy phone line.", "Broadcast", new()
        {
            Eq = [-12, -12, -12, -6, 2, 5, 5, 0, -12, -12],
            Drive = 0.35, Compress = 0.6, Output = -2,
        }),
        Preset("youthful", "Youthful", "Higher, lighter and a touch quicker.", "Character", new()
        {
            Pitch = 3, Formant = 1.5, Speed = 1.05, Intonation = 1.2,
            Eq = [0, 0, -1, -1, 0, 0, 1, 1.5, 1, 0],
        }),
        Preset("lighter", "Lighter Voice", "Raises pitch and shrinks the vocal tract for a much lighter voice.", "Character", new()
        {
            Pitch = 5, Formant = 2.5,
            Eq = [0, -2, -2, -1, 0, 0, 1, 1.5, 1, 0.5],
        }),
        Preset("heavier", "Heavier Voice", "Lowers pitch and enlarges the vocal tract for a much heavier voice.", "Character", new()
        {
            Pitch = -5, Formant = -2.5,
            Eq = [0, 1, 2, 1.5, 0, 0, -0.5, -1, 0, 0],
        }),
        Preset("storyteller", "Storyteller", "Expressive intonation with a slow, deliberate pace.", "Character", new()
        {
            Pitch = -1, Speed = 0.88, Intonation = 1.5, Vibrato = 8,
            Eq = [0, 1, 2, 1, 0, 0, 0.5, 1, 0.5, 0],
            Compress = 0.3, Reverb = 0.12, Room = 0.35,
        }),
        Preset("robot", "Robot", "Flat, monotone delivery with a metallic edge.", "Character", new()
        {
            Intonation = 0, Formant = 0.5,
            Eq = [-6, -3, 0, 0, 2, 3, 2, 0, -2, -4],
            Drive = 0.3, Compress = 0.5, Reverb = 0.1, Room = 0.2,
        }),
        Preset("chipmunk", "Chipmunk", "Tiny, fast and very high.", "Character", new()
        {
            Pitch = 9, Formant = 4, Speed = 1.2, Intonation = 1.3,
        }),
        Preset("giant", "Giant", "Huge, slow and booming, in a large space.", "Character", new()
        {
            Pitch = -9, Formant = -4, Speed = 0.85,
            Eq = [2, 3, 3, 1, 0, 0, -1, -2, -3, -3],
            Reverb = 0.3, Room = 0.8,
        }),
        Preset("singer", "Theatrical", "Exaggerated melody with vibrato.", "Character", new()
        {
            Intonation = 1.8, Vibrato = 35,
            Reverb = 0.2, Room = 0.5, Compress = 0.3,
        }),
        Preset("airy", "Airy Whisper", "Soft and breathy with extra air on top.", "Character", new()
        {
            Breath = 0.65, Pitch = 0.5,
            Eq = [-6, -4, -2, -1, 0, 0, 1, 3, 4.5, 4],
            Compress = 0.4,
        }),
        Preset("cathedral", "Cathedral", "Your voice in a vast stone hall.", "Space", new()
        {
            Reverb = 0.55, Room = 1,
            Eq = [0, 0, 0, 0, 0, 0, 0, -1, -2, -3],
        }),
        Preset("small-room", "Small Room", "A short, natural room ambience.", "Space", new()
        {
            Reverb = 0.2, Room = 0.15,
        }),
    ];

    private static TuningPreset Preset(string id, string name, string description, string category, TuningSettings settings) => new()
    {
        Id = id,
        Name = name,
        Description = description,
        Category = category,
        IsFactory = true,
        Settings = settings.Sanitize(),
    };
}
