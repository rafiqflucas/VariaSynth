using VariaSynth.Core;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Audio;

namespace VariaSynth.Tests;

public class PitchDetectorTests
{
    [Theory]
    [InlineData(48000, 95)]
    [InlineData(48000, 150)]
    [InlineData(44100, 220)]
    [InlineData(22050, 320)]
    public void Finds_the_fundamental_of_a_steady_voice(int sampleRate, double f0)
    {
        var voice = TestSignals.Voice(sampleRate, 2.0, f0);
        var track = PitchDetector.Detect(voice, sampleRate);

        var voiced = track.VoicedF0.ToArray();
        Assert.True(voiced.Length > track.FrameCount * 0.8, $"only {voiced.Length}/{track.FrameCount} frames voiced");
        double median = voiced.OrderBy(v => v).ElementAt(voiced.Length / 2);
        Assert.InRange(median, f0 * 0.98, f0 * 1.02);
    }

    [Fact]
    public void Follows_a_pitch_glide()
    {
        var voice = TestSignals.Voice(48000, 2.0, t => 120 + 30 * t);
        var track = PitchDetector.Detect(voice, 48000);

        int frame = (int)(1.0 / track.HopSeconds);
        Assert.InRange(track.F0[frame], 150 * 0.96, 150 * 1.04);
        Assert.True(track.F0[frame + 50] > track.F0[frame - 50]);
    }

    [Fact]
    public void Treats_noise_and_silence_as_unvoiced()
    {
        var signal = TestSignals.Concat(TestSignals.Silence(16000, 0.5), TestSignals.Noise(16000, 1.5, 0.3));
        var track = PitchDetector.Detect(signal, 16000);

        Assert.True(track.VoicedF0.Count() < track.FrameCount * 0.1);
    }
}

public class PitchMarkerTests
{
    [Fact]
    public void Voiced_marks_are_one_period_apart()
    {
        const int sr = 48000;
        const double f0 = 130;
        var voice = TestSignals.Voice(sr, 2.0, f0);
        var marks = PitchMarker.Compute(voice, sr, PitchDetector.Detect(voice, sr));

        var spacings = new List<int>();
        for (int i = 1; i < marks.Count; i++)
        {
            if (marks.Voiced[i] == 1 && marks.Voiced[i - 1] == 1)
            {
                spacings.Add(marks.Positions[i] - marks.Positions[i - 1]);
            }
        }

        Assert.True(spacings.Count > 200);
        double median = spacings.OrderBy(s => s).ElementAt(spacings.Count / 2);
        Assert.InRange(median, sr / f0 * 0.98, sr / f0 * 1.02);
    }

    [Fact]
    public void Marks_cover_the_whole_signal_in_order()
    {
        const int sr = 22050;
        var signal = TestSignals.Concat(
            TestSignals.Silence(sr, 0.3),
            TestSignals.Voice(sr, 1.5, 110, pauseEvery: 0.6),
            TestSignals.Noise(sr, 0.4, 0.05),
            TestSignals.Voice(sr, 1.0, 210));
        var marks = PitchMarker.Compute(signal, sr, PitchDetector.Detect(signal, sr));

        Assert.True(marks.Positions[0] < sr * 0.02);
        Assert.True(marks.Positions[^1] > signal.Length - sr * 0.02);
        for (int i = 1; i < marks.Count; i++)
        {
            int gap = marks.Positions[i] - marks.Positions[i - 1];
            Assert.True(gap > 0, "marks must increase");
            Assert.True(gap <= sr / 60.0 * 1.3, $"gap of {gap} samples at mark {i}");
        }

        Assert.Contains(1, marks.Voiced);
        Assert.Contains(0, marks.Voiced);
        Assert.Equal(marks.Count, marks.Periods.Length);
    }
}

public class SpectrumAnalyzerTests
{
    [Fact]
    public void Sine_energy_lands_in_its_eq_band()
    {
        var sine = TestSignals.Sine(48000, 2, 1000);
        var profile = SpectrumAnalyzer.Analyze(sine, 48000, gateDb: -60);

        int loudest = Array.IndexOf(profile.BandLevelsDb, profile.BandLevelsDb.Max());
        Assert.Equal(1000, EqBands.Frequencies[loudest]);
        Assert.True(profile.BandLevelsDb[1] < -40, "62 Hz band should be far below the tone");
        Assert.InRange(profile.CentroidHz, 950, 1050);
        Assert.Equal(profile.FrequenciesHz.Length, profile.LevelsDb.Length);
        Assert.Equal(0, profile.LevelsDb.Max(), 1);
    }

    [Fact]
    public void Bands_above_nyquist_are_floored()
    {
        var voice = TestSignals.Voice(16000, 1, 150);
        var profile = SpectrumAnalyzer.Analyze(voice, 16000, gateDb: -60);

        Assert.Equal(-100, profile.BandLevelsDb[^1]);
        Assert.All(profile.LevelsDb, l => Assert.True(float.IsFinite(l)));
    }
}

public class VoiceAnalyzerTests
{
    private const int Sr = 48000;

    [Fact]
    public void Trims_silence_normalises_and_summarises()
    {
        var recording = TestSignals.Concat(
            TestSignals.Silence(Sr, 1.5),
            TestSignals.Voice(Sr, 30, 140, pauseEvery: 2.5, amplitude: 0.05),
            TestSignals.Silence(Sr, 1.5));

        var result = VoiceAnalyzer.Process(TestSignals.Wav(recording, Sr), new ProcessingOptions { ScriptWordCount = 75 });
        var summary = result.Analysis.Summary;

        Assert.InRange(summary.DurationSeconds, 30, 31);
        Assert.InRange(summary.TrimmedSeconds, 2, 3);
        Assert.True(summary.NormalizationGainDb > 10);
        Assert.True(result.Clip.Samples.Max(Math.Abs) <= Dsp.DbToAmplitude(-1) + 1e-3);
        Assert.InRange(summary.Pitch.MedianHz, 137, 143);
        Assert.Equal("Low-mid", summary.Pitch.Register);
        Assert.InRange(summary.WordsPerMinute!.Value, 144, 151); // 75 words over ~30.5 s (speech plus trim padding)
        Assert.Equal(Sr, result.Analysis.SampleRate);
        Assert.Equal(result.Analysis.Marks.Count, result.Analysis.Marks.Voiced.Length);
        Assert.Contains(summary.Checks, c => c.Id == "length" && c.Status == QualityStatus.Good);
        Assert.Contains(summary.Checks, c => c.Id == "level" && c.Status != QualityStatus.Good);
    }

    [Fact]
    public void Flags_clipping_and_noise()
    {
        var voice = TestSignals.Voice(Sr, 20, 200, pauseEvery: 2);
        var clipped = voice.Select(s => Math.Clamp(s * 8, -1f, 1f)).ToArray();
        var noise = TestSignals.Noise(Sr, 20, 0.2);
        var noisy = clipped.Zip(noise, (a, b) => Math.Clamp(a + b, -1f, 1f)).ToArray();

        var summary = VoiceAnalyzer.Process(new AudioClip(noisy, Sr)).Analysis.Summary;

        Assert.Equal(QualityStatus.Problem, summary.Checks.Single(c => c.Id == "clipping").Status);
        Assert.NotEqual(QualityStatus.Good, summary.Checks.Single(c => c.Id == "noise").Status);
        Assert.Equal("poor", summary.OverallQuality);
    }

    [Fact]
    public void Downsamples_high_rate_recordings()
    {
        var voice = TestSignals.Voice(96000, 4, 180);
        var result = VoiceAnalyzer.Process(new AudioClip(voice, 96000));

        Assert.Equal(48000, result.Clip.SampleRate);
        Assert.InRange(result.Analysis.Summary.Pitch.MedianHz, 176, 184);
    }

    [Fact]
    public void Rejects_short_and_silent_recordings()
    {
        Assert.Throws<InvalidAudioException>(() => VoiceAnalyzer.Process(new AudioClip(TestSignals.Voice(Sr, 1, 150), Sr)));
        Assert.Throws<InvalidAudioException>(() => VoiceAnalyzer.Process(new AudioClip(TestSignals.Silence(Sr, 5), Sr)));
    }

    [Theory]
    [InlineData(440, "A4")]
    [InlineData(110, "A2")]
    [InlineData(261.63, "C4")]
    [InlineData(0, "-")]
    public void Names_notes(double hz, string expected) => Assert.Equal(expected, VoiceAnalyzer.NoteName(hz));

    [Theory]
    [InlineData(90, "Very low")]
    [InlineData(120, "Low")]
    [InlineData(180, "Mid")]
    [InlineData(300, "High")]
    public void Describes_registers(double hz, string expected) => Assert.Equal(expected, VoiceAnalyzer.DescribeRegister(hz));
}
