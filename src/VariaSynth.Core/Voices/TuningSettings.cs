using VariaSynth.Core.Analysis;

namespace VariaSynth.Core.Voices;

/// <summary>
/// How a voice is shaped in the studio. The browser applies these in real time; the server only stores
/// and validates them. Names, ranges and defaults must match <c>PARAMS</c> in <c>web/src/audio/settings.ts</c>:
/// both sides are tested against <c>web/src/audio/tuning-ranges.json</c>.
/// </summary>
/// <remarks>
/// Every value is a number, including the choices (key, scale, interval), so a fractional or out-of-range
/// value from a client is repaired by <see cref="Sanitize"/> instead of failing the request. A profile saved
/// before a setting existed loads with that setting's default.
/// </remarks>
public sealed record TuningSettings
{
    // ---------- Shape ----------

    /// <summary>Pitch shift in semitones (-12..12).</summary>
    public double Pitch { get; init; }

    /// <summary>Formant (timbre / vocal-tract size) shift in semitones (-6..6).</summary>
    public double Formant { get; init; }

    // ---------- Melody ----------

    /// <summary>Scales pitch movement around the median: 0 = monotone, 1 = natural, 2 = exaggerated.</summary>
    public double Intonation { get; init; } = 1;

    /// <summary>Pitch bend reached at the end of each phrase, in semitones (-6..6): up asks, down asserts.</summary>
    public double Ending { get; init; }

    /// <summary>Vibrato depth in cents (0..100).</summary>
    public double Vibrato { get; init; }

    /// <summary>Vibrato rate in Hz (3..9).</summary>
    public double VibratoRate { get; init; } = 5.5;

    /// <summary>Irregular shake in pitch and loudness (0..1).</summary>
    public double Tremor { get; init; }

    /// <summary>Auto-tune strength: how far the pitch is pulled onto the scale (0..1).</summary>
    public double Tune { get; init; }

    /// <summary>Auto-tune glide time between notes in milliseconds (0..400); 0 is the hard effect.</summary>
    public double TuneGlide { get; init; } = 40;

    /// <summary>Auto-tune key as a pitch class: 0 = C .. 11 = B.</summary>
    public double TuneKey { get; init; }

    /// <summary>Auto-tune scale: an index into the web's append-only <c>TUNE_SCALES</c> list (0..5).</summary>
    public double TuneScale { get; init; }

    // ---------- Delivery ----------

    /// <summary>Speaking-rate multiplier without changing pitch (0.5..2).</summary>
    public double Speed { get; init; } = 1;

    /// <summary>Length multiplier for the pauses between phrases (0.25..3).</summary>
    public double Pauses { get; init; } = 1;

    /// <summary>Length multiplier for vowels only; consonants keep their length (0.6..2).</summary>
    public double Vowels { get; init; } = 1;

    /// <summary>Scales the loudness contour: 0 = evened out, 1 = natural, 2 = exaggerated stress.</summary>
    public double Emphasis { get; init; } = 1;

    /// <summary>Consonant level in dB (-8..8).</summary>
    public double Articulation { get; init; }

    // ---------- Texture ----------

    /// <summary>Breathy noise added under the voice (0..1).</summary>
    public double Breath { get; init; }

    /// <summary>How much of the voiced buzz is replaced by voice-shaped noise (0..1); 1 is a full whisper.</summary>
    public double Whisper { get; init; }

    /// <summary>Roughness from unsteady pitch pulses (0..1).</summary>
    public double Rasp { get; init; }

    /// <summary>Low rattle an octave below the voice (0..1).</summary>
    public double Growl { get; init; }

    /// <summary>Vocal effort (-1..1): negative is soft and relaxed, positive is pressed and projected.</summary>
    public double Effort { get; init; }

    // ---------- Layers ----------

    /// <summary>Level of the two doubled copies of the voice (0..1).</summary>
    public double Double { get; init; }

    /// <summary>Detune of the doubles in cents (0..50).</summary>
    public double DoubleDetune { get; init; } = 12;

    /// <summary>Stereo spread of the doubles (0..1).</summary>
    public double Width { get; init; } = 0.7;

    /// <summary>Level of the harmony voice (0..1).</summary>
    public double Harmony { get; init; }

    /// <summary>Interval of the harmony voice in whole semitones (-12..12).</summary>
    public double HarmonyInterval { get; init; } = -12;

    // ---------- Tone ----------

    /// <summary>Gain of each band in <see cref="EqBands"/> in dB (-12..12).</summary>
    public double[] Eq { get; init; } = new double[EqBands.Count];

    /// <summary>Low-cut (high-pass) frequency in Hz (20..1000); 20 is off.</summary>
    public double LowCut { get; init; } = 20;

    /// <summary>High-cut (low-pass) frequency in Hz (1000..20000); 20000 is off.</summary>
    public double HighCut { get; init; } = 20000;

    /// <summary>De-esser reduction in dB (0..12).</summary>
    public double DeEss { get; init; }

    // ---------- Colour and dynamics ----------

    /// <summary>Noise reduction in the gaps between words (0..1).</summary>
    public double Clean { get; init; }

    /// <summary>Compression amount (0..1).</summary>
    public double Compress { get; init; }

    /// <summary>Saturation amount (0..1).</summary>
    public double Drive { get; init; }

    /// <summary>Lo-fi bit and sample-rate reduction (0..1).</summary>
    public double Crush { get; init; }

    /// <summary>Ring-modulation mix (0..1).</summary>
    public double Robot { get; init; }

    /// <summary>Ring-modulation frequency in Hz (20..1000).</summary>
    public double RobotFreq { get; init; } = 60;

    // ---------- Space ----------

    /// <summary>Reverb wet mix (0..1).</summary>
    public double Reverb { get; init; }

    /// <summary>Reverb room size (0..1).</summary>
    public double Room { get; init; } = 0.4;

    /// <summary>Echo level (0..1).</summary>
    public double Echo { get; init; }

    /// <summary>Gap between echoes in milliseconds (50..1000).</summary>
    public double EchoTime { get; init; } = 280;

    /// <summary>Echo feedback (0..0.75).</summary>
    public double EchoFeedback { get; init; } = 0.35;

    // ---------- Output ----------

    /// <summary>Output gain in dB (-24..12).</summary>
    public double Output { get; init; }

    public static TuningSettings Default { get; } = new();

    /// <summary>Returns a copy with every value finite and inside its documented range.</summary>
    public TuningSettings Sanitize() => this with
    {
        Pitch = Clamp(Pitch, -12, 12, 0),
        Formant = Clamp(Formant, -6, 6, 0),

        Intonation = Clamp(Intonation, 0, 2, 1),
        Ending = Clamp(Ending, -6, 6, 0),
        Vibrato = Clamp(Vibrato, 0, 100, 0),
        VibratoRate = Clamp(VibratoRate, 3, 9, 5.5),
        Tremor = Clamp(Tremor, 0, 1, 0),
        Tune = Clamp(Tune, 0, 1, 0),
        TuneGlide = Clamp(TuneGlide, 0, 400, 40),
        TuneKey = Choice(TuneKey, 0, 11, 0),
        TuneScale = Choice(TuneScale, 0, 5, 0),

        Speed = Clamp(Speed, 0.5, 2, 1),
        Pauses = Clamp(Pauses, 0.25, 3, 1),
        Vowels = Clamp(Vowels, 0.6, 2, 1),
        Emphasis = Clamp(Emphasis, 0, 2, 1),
        Articulation = Clamp(Articulation, -8, 8, 0),

        Breath = Clamp(Breath, 0, 1, 0),
        Whisper = Clamp(Whisper, 0, 1, 0),
        Rasp = Clamp(Rasp, 0, 1, 0),
        Growl = Clamp(Growl, 0, 1, 0),
        Effort = Clamp(Effort, -1, 1, 0),

        Double = Clamp(Double, 0, 1, 0),
        DoubleDetune = Clamp(DoubleDetune, 0, 50, 12),
        Width = Clamp(Width, 0, 1, 0.7),
        Harmony = Clamp(Harmony, 0, 1, 0),
        HarmonyInterval = Choice(HarmonyInterval, -12, 12, -12),

        Eq = Enumerable.Range(0, EqBands.Count)
            .Select(i => Eq is not null && i < Eq.Length ? Clamp(Eq[i], -12, 12, 0) : 0)
            .ToArray(),
        LowCut = Clamp(LowCut, 20, 1000, 20),
        HighCut = Clamp(HighCut, 1000, 20000, 20000),
        DeEss = Clamp(DeEss, 0, 12, 0),

        Clean = Clamp(Clean, 0, 1, 0),
        Compress = Clamp(Compress, 0, 1, 0),
        Drive = Clamp(Drive, 0, 1, 0),
        Crush = Clamp(Crush, 0, 1, 0),
        Robot = Clamp(Robot, 0, 1, 0),
        RobotFreq = Clamp(RobotFreq, 20, 1000, 60),

        Reverb = Clamp(Reverb, 0, 1, 0),
        Room = Clamp(Room, 0, 1, 0.4),
        Echo = Clamp(Echo, 0, 1, 0),
        EchoTime = Clamp(EchoTime, 50, 1000, 280),
        EchoFeedback = Clamp(EchoFeedback, 0, 0.75, 0.35),

        Output = Clamp(Output, -24, 12, 0),
    };

    // Rounding must stay finer than the 1e-6 tolerance the studio uses to decide whether its tuning differs
    // from the saved one; anything coarser could make it see its own save as a change and save again, forever.
    private static double Clamp(double value, double min, double max, double fallback) =>
        double.IsFinite(value) ? Math.Round(Math.Clamp(value, min, max), 6) : fallback;

    /// <summary>A whole-number choice. Halves round up, like the browser's <c>Math.round</c>.</summary>
    private static double Choice(double value, double min, double max, double fallback) =>
        double.IsFinite(value) ? Math.Floor(Math.Clamp(value, min, max) + 0.5) : fallback;
}
