using VariaSynth.Core.Audio;

namespace VariaSynth.Core.Analysis;

public sealed record ProcessingOptions
{
    public bool TrimSilence { get; init; } = true;

    public bool Normalize { get; init; } = true;

    /// <summary>Adds microphone-oriented checks (length, noise, clipping, reading pace).</summary>
    public bool IncludeRecordingChecks { get; init; } = true;

    /// <summary>Word count of the script that was read; enables the reading-pace estimate.</summary>
    public int? ScriptWordCount { get; init; }

    public double MinDurationSeconds { get; init; } = 3;

    public double MaxDurationSeconds { get; init; } = 15 * 60;

    /// <summary>Recordings above this rate are resampled down; voice content lives well below 24 kHz.</summary>
    public int MaxSampleRate { get; init; } = 48000;
}

/// <summary>The cleaned-up audio that the studio plays, plus its analysis.</summary>
public sealed record ProcessedAudio(AudioClip Clip, VoiceAnalysis Analysis);

/// <summary>Turns a raw recording into a studio-ready clip: trim, normalise, then measure pitch, spectrum and quality.</summary>
public static class VoiceAnalyzer
{
    private const double TargetSpeechLevelDb = -16;
    private const double PeakCeilingDb = -1;
    private const double TrimPaddingSeconds = 0.25;

    public static ProcessedAudio Process(ReadOnlySpan<byte> wavBytes, ProcessingOptions? options = null) =>
        Process(WavCodec.ReadMono(wavBytes), options);

    public static ProcessedAudio Process(AudioClip input, ProcessingOptions? options = null)
    {
        options ??= new ProcessingOptions();
        if (input.DurationSeconds < options.MinDurationSeconds)
        {
            throw new InvalidAudioException($"The recording is only {input.DurationSeconds:0.0} s long. Please provide at least {options.MinDurationSeconds:0} seconds of speech.");
        }

        if (input.DurationSeconds > options.MaxDurationSeconds)
        {
            throw new InvalidAudioException($"The recording is {input.DurationSeconds / 60:0.0} minutes long; the limit is {options.MaxDurationSeconds / 60:0} minutes.");
        }

        var clip = input.SampleRate > options.MaxSampleRate ? Resampler.Resample(input, options.MaxSampleRate) : input;
        var samples = clip.Samples;
        int sr = clip.SampleRate;

        var levels = MeasureLevels(samples, sr);
        if (levels.PeakDb < -70)
        {
            throw new InvalidAudioException("The recording is silent. Check that the right microphone was selected and try again.");
        }

        double trimmed = 0;
        if (options.TrimSilence)
        {
            var (start, end) = FindSpeechBounds(samples, sr, levels, TrimPaddingSeconds);
            if (end - start >= sr && (start > 0 || end < samples.Length))
            {
                trimmed = (samples.Length - (end - start)) / (double)sr;
                samples = samples[start..end];
            }
        }

        double gainDb = 0;
        if (options.Normalize)
        {
            double peakDb = Dsp.AmplitudeToDb(Peak(samples));
            double speechDb = Dsp.Percentile(Dsp.FrameLevelsDb(samples, sr / 50, sr / 100), 0.95);
            gainDb = Math.Clamp(Math.Min(TargetSpeechLevelDb - speechDb, PeakCeilingDb - peakDb), -24, 30);
            if (Math.Abs(gainDb) >= 0.1)
            {
                float g = (float)Dsp.DbToAmplitude(gainDb);
                samples = samples.Select(s => s * g).ToArray();
            }
            else
            {
                gainDb = 0;
            }
        }

        var processed = new AudioClip(samples, sr);
        var analysis = Analyze(processed, levels, options, gainDb, trimmed);
        return new ProcessedAudio(processed, analysis);
    }

    public static LevelStats MeasureLevels(float[] samples, int sampleRate)
    {
        var frames = Dsp.FrameLevelsDb(samples, Math.Max(1, sampleRate / 50), Math.Max(1, sampleRate / 100));
        double speech = Dsp.Percentile(frames, 0.95);
        double noise = Dsp.Percentile(frames, 0.10);
        int clipped = samples.Count(s => Math.Abs(s) >= 0.999f);
        return new LevelStats
        {
            PeakDb = Dsp.Round(Dsp.AmplitudeToDb(Peak(samples))),
            SpeechLevelDb = Dsp.Round(speech),
            NoiseFloorDb = Dsp.Round(noise),
            SnrDb = Dsp.Round(Math.Max(0, speech - noise)),
            ClippingPercent = Math.Round(100.0 * clipped / Math.Max(1, samples.Length), 3),
        };
    }

    /// <summary>First and last sample of detected speech, with padding. Returns the full range when nothing stands out.</summary>
    public static (int Start, int End) FindSpeechBounds(float[] samples, int sampleRate, LevelStats levels, double paddingSeconds)
    {
        int hop = Math.Max(1, sampleRate / 100);
        var frames = Dsp.FrameLevelsDb(samples, Math.Max(1, sampleRate / 50), hop);
        double threshold = Math.Max(levels.NoiseFloorDb + 8, levels.SpeechLevelDb - 40);
        int first = Array.FindIndex(frames, l => l > threshold);
        int last = Array.FindLastIndex(frames, l => l > threshold);
        if (first < 0)
        {
            return (0, samples.Length);
        }

        int pad = (int)(paddingSeconds * sampleRate);
        int start = Math.Max(0, first * hop - pad);
        int end = Math.Min(samples.Length, last * hop + sampleRate / 50 + pad);
        return (start, end);
    }

    private static VoiceAnalysis Analyze(AudioClip clip, LevelStats levels, ProcessingOptions options, double gainDb, double trimmed)
    {
        var samples = clip.Samples;
        int sr = clip.SampleRate;

        var track = PitchDetector.Detect(samples, sr);
        var marks = PitchMarker.Compute(samples, sr, track);
        double loud = Dsp.Percentile(Dsp.FrameLevelsDb(samples, sr / 50, sr / 100), 0.95);
        var spectrum = SpectrumAnalyzer.Analyze(samples, sr, gateDb: loud - 30);

        var pitch = SummarisePitch(track);
        double? wpm = options.ScriptWordCount is > 0 && clip.DurationSeconds > 0
            ? Math.Round(options.ScriptWordCount.Value / (clip.DurationSeconds / 60))
            : null;

        var checks = options.IncludeRecordingChecks ? BuildChecks(clip.DurationSeconds, levels, pitch, wpm) : [];
        string overall = checks.Any(c => c.Status == QualityStatus.Problem) ? "poor"
            : checks.Any(c => c.Status == QualityStatus.Warning) ? "fair"
            : "good";

        var summary = new VoiceSummary
        {
            DurationSeconds = Math.Round(clip.DurationSeconds, 2),
            SampleRate = sr,
            Pitch = pitch,
            Levels = levels,
            WordsPerMinute = wpm,
            SpectralCentroidHz = spectrum.CentroidHz,
            BandLevelsDb = spectrum.BandLevelsDb,
            NormalizationGainDb = Dsp.Round(gainDb),
            TrimmedSeconds = Math.Round(trimmed, 2),
            Checks = checks,
            OverallQuality = overall,
        };

        return new VoiceAnalysis
        {
            SampleRate = sr,
            DurationSeconds = summary.DurationSeconds,
            Summary = summary,
            Contour = new PitchContour(track.HopSeconds, track.F0.Select(f => (float)Math.Round(f, 1)).ToArray()),
            Spectrum = new SpectrumData(spectrum.FrequenciesHz, spectrum.LevelsDb),
            Marks = marks,
        };
    }

    private static PitchStats SummarisePitch(PitchTrack track)
    {
        var voiced = track.VoicedF0.Select(f => (double)f).ToArray();
        if (voiced.Length == 0)
        {
            return new PitchStats { Register = "Unknown", Note = "-" };
        }

        double median = Dsp.Percentile(voiced, 0.5);
        double low = Dsp.Percentile(voiced, 0.05);
        double high = Dsp.Percentile(voiced, 0.95);
        return new PitchStats
        {
            MedianHz = Dsp.Round(median),
            MeanHz = Dsp.Round(voiced.Average()),
            LowHz = Dsp.Round(low),
            HighHz = Dsp.Round(high),
            RangeSemitones = Dsp.Round(12 * Math.Log2(high / low)),
            VoicedPercent = Dsp.Round(100.0 * voiced.Length / track.FrameCount),
            Register = DescribeRegister(median),
            Note = NoteName(median),
        };
    }

    public static string DescribeRegister(double medianHz) => medianHz switch
    {
        <= 0 => "Unknown",
        < 100 => "Very low",
        < 130 => "Low",
        < 165 => "Low-mid",
        < 200 => "Mid",
        < 250 => "Mid-high",
        _ => "High",
    };

    public static string NoteName(double hz)
    {
        if (hz <= 0)
        {
            return "-";
        }

        string[] names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
        int midi = (int)Math.Round(69 + 12 * Math.Log2(hz / 440));
        return $"{names[((midi % 12) + 12) % 12]}{midi / 12 - 1}";
    }

    private static List<QualityCheck> BuildChecks(double duration, LevelStats levels, PitchStats pitch, double? wpm)
    {
        var checks = new List<QualityCheck>();

        checks.Add(duration switch
        {
            < 10 => new("length", "Length", QualityStatus.Problem, $"Only {duration:0} s of audio. Read the full script; 30 seconds or more gives the best results."),
            < 25 => new("length", "Length", QualityStatus.Warning, $"{duration:0} s of audio. Longer recordings (30 s+) capture more of your voice."),
            _ => new("length", "Length", QualityStatus.Good, $"{duration:0} s of speech captured."),
        });

        checks.Add(levels.ClippingPercent switch
        {
            > 1 => new("clipping", "Clipping", QualityStatus.Problem, "The recording is distorted (clipping). Move back from the mic or lower the input gain."),
            > 0.05 => new("clipping", "Clipping", QualityStatus.Warning, "A few peaks clipped. Consider lowering the input gain slightly."),
            _ => new("clipping", "Clipping", QualityStatus.Good, "No distortion detected."),
        });

        checks.Add(levels.SpeechLevelDb switch
        {
            < -40 => new("level", "Loudness", QualityStatus.Problem, "Very quiet. Move closer to the microphone or raise the input gain."),
            < -30 => new("level", "Loudness", QualityStatus.Warning, "A little quiet. It was boosted automatically, which also boosts background noise."),
            _ => new("level", "Loudness", QualityStatus.Good, "Healthy recording level."),
        });

        checks.Add(levels.SnrDb switch
        {
            < 15 => new("noise", "Background noise", QualityStatus.Problem, $"Noisy recording ({levels.SnrDb:0} dB signal-to-noise). Find a quieter room or turn off fans."),
            < 25 => new("noise", "Background noise", QualityStatus.Warning, $"Some background noise ({levels.SnrDb:0} dB signal-to-noise)."),
            _ => new("noise", "Background noise", QualityStatus.Good, $"Clean background ({levels.SnrDb:0} dB signal-to-noise)."),
        });

        checks.Add(pitch.VoicedPercent switch
        {
            < 10 => new("speech", "Speech detected", QualityStatus.Problem, "Very little voiced speech was found. Make sure the recording contains you reading the script."),
            < 25 => new("speech", "Speech detected", QualityStatus.Warning, "Less speech than expected; long pauses or noise may be present."),
            _ => new("speech", "Speech detected", QualityStatus.Good, $"Voice detected, median pitch {pitch.MedianHz:0} Hz ({pitch.Register.ToLowerInvariant()} register)."),
        });

        if (wpm is { } pace)
        {
            checks.Add(pace switch
            {
                < 80 => new("pace", "Reading pace", QualityStatus.Warning, $"About {pace:0} words per minute. That is slow for this script; long pauses will be part of the voice."),
                > 230 => new("pace", "Reading pace", QualityStatus.Warning, $"About {pace:0} words per minute. That is fast for this script; was all of it read?"),
                _ => new("pace", "Reading pace", QualityStatus.Good, $"About {pace:0} words per minute, a natural pace."),
            });
        }

        return checks;
    }

    private static float Peak(ReadOnlySpan<float> samples)
    {
        float peak = 0;
        foreach (var s in samples)
        {
            float a = Math.Abs(s);
            if (a > peak)
            {
                peak = a;
            }
        }

        return peak;
    }
}
