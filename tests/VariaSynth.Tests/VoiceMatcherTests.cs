using System.Text.Json;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Speech;
using VariaSynth.Core.Voices;

namespace VariaSynth.Tests;

public class VoiceMatcherTests
{
    private static readonly double[] Even = [-30, -20, -10, -5, -5, -10, -15, -20, -30, -40];

    private static VoiceProfile Voice(double medianHz = 150, double? wordsPerMinute = 150, double[]? bands = null, int sampleRate = 48000, string name = "Voice") => new()
    {
        Id = VoiceStore.NewId(),
        Name = name,
        Summary = new VoiceSummary
        {
            SampleRate = sampleRate,
            Pitch = new PitchStats { MedianHz = medianHz },
            WordsPerMinute = wordsPerMinute,
            BandLevelsDb = bands ?? Even,
        },
    };

    [Theory]
    [InlineData(110, 220, 12)]     // an octave up
    [InlineData(220, 110, -12)]
    [InlineData(165, 180, 1.5)]    // 12 * log2(180 / 165) = 1.506
    [InlineData(200, 150, -5)]     // -4.980
    [InlineData(120, 127, 1)]      // 0.982
    [InlineData(100, 500, 12)]     // 27.9 semitones: limited to an octave
    [InlineData(500, 100, -12)]
    [InlineData(150, 150, 0)]
    [InlineData(0, 200, 0)]        // no pitch was measured
    [InlineData(200, 0, 0)]
    public void Pitch_is_the_interval_to_the_target_median_in_tenths_within_an_octave(double own, double target, double expected)
    {
        var suggestion = VoiceMatcher.Suggest(Voice(medianHz: own), Voice(medianHz: target));

        Assert.Equal(expected, suggestion.Pitch);
    }

    [Theory]
    [InlineData(150.0, 180.0, 1.2)]
    [InlineData(150.0, 160.0, 1.07)]  // 1.0667
    [InlineData(168.0, 141.0, 0.84)]  // 0.8393
    [InlineData(100.0, 400.0, 2)]     // limited to the speed control's range
    [InlineData(200.0, 50.0, 0.5)]
    [InlineData(150.0, 150.0, 1)]
    [InlineData(null, 150.0, 1)]      // pace unknown
    [InlineData(150.0, null, 1)]
    [InlineData(0.0, 150.0, 1)]
    [InlineData(150.0, 0.0, 1)]
    public void Speed_is_the_ratio_of_reading_paces_in_hundredths_within_the_speed_range(double? own, double? target, double expected)
    {
        var suggestion = VoiceMatcher.Suggest(Voice(wordsPerMinute: own), Voice(wordsPerMinute: target));

        Assert.Equal(expected, suggestion.Speed);
    }

    [Fact]
    public void Names_the_target_and_always_fits_the_studio_ranges()
    {
        var target = Voice(medianHz: 2000, wordsPerMinute: 900, bands: [0, 0, 0, 0, -60, -60, -60, 0, 0, 0], name: "Target");
        var suggestion = VoiceMatcher.Suggest(Voice(medianHz: 80, wordsPerMinute: 60), target);

        Assert.Equal(target.Id, suggestion.TargetVoiceId);
        Assert.Equal("Target", suggestion.TargetName);

        // Applying the suggestion must not be altered by Sanitize: that is what the studio does with it.
        var applied = new TuningSettings { Pitch = suggestion.Pitch, Speed = suggestion.Speed, Eq = suggestion.Eq };
        var sanitized = applied.Sanitize();
        Assert.Equal((applied.Pitch, applied.Speed), (sanitized.Pitch, sanitized.Speed));
        Assert.Equal(applied.Eq, sanitized.Eq);
    }

    [Fact]
    public void Eq_moves_the_band_balance_toward_the_target()
    {
        // Same shape, but the target has 5 dB more at 2-4 kHz and 5 dB less at 125-250 Hz, and is 20 dB quieter overall.
        var brighter = Even.Select((level, i) => level - 20 + (i is 6 or 7 ? 5 : i is 2 or 3 ? -5 : 0)).ToArray();

        var eq = VoiceMatcher.Suggest(Voice(), Voice(bands: brighter)).Eq;

        // Mean difference over the 9 usable bands is 0, so each band gets 0.6 x its own difference.
        Assert.Equal([0, 0, -3, -3, 0, 0, 3, 3, 0, 0], eq);
        Assert.Equal(eq.Select(g => -g), VoiceMatcher.Suggest(Voice(bands: brighter), Voice()).Eq);
        Assert.Equal(new double[10], VoiceMatcher.Suggest(Voice(), Voice()).Eq);
    }

    [Fact]
    public void Eq_is_the_speech_match_comparison_limited_to_6_dB()
    {
        var own = Voice(bands: [-30, -20, -10, -5, -5, -10, -15, -20, -30, -40]);
        var target = Voice(bands: [-10, -45, -30, -9, -5, -8, -2, -6, -20, -100], sampleRate: 22050);

        var borrow = VoiceMatcher.Suggest(own, target).Eq;
        var speech = SpeechService.ComputeMatch(target.Summary, own.Summary).Eq;

        Assert.Equal(speech.Select(g => Math.Clamp(g, -6, 6)), borrow);
        Assert.Contains(speech, g => Math.Abs(g) > 6);
        Assert.Equal(6, borrow.Max());
        Assert.Equal(-6, borrow.Min());
        Assert.Equal(0, borrow[0]);  // below 60 Hz: ignored
        Assert.Equal(0, borrow[8]);  // above the target's Nyquist: ignored
        Assert.Equal(0, borrow[9]);
        Assert.All(borrow, g => Assert.Equal(g, Math.Round(g * 2) / 2));
    }

    [Fact]
    public void Voices_without_comparable_spectra_get_a_flat_eq()
    {
        Assert.Equal(new double[10], VoiceMatcher.Suggest(Voice(bands: []), Voice()).Eq);
        Assert.Equal(new double[10], VoiceMatcher.Suggest(Voice(), Voice(bands: Enumerable.Repeat(-100.0, 10).ToArray())).Eq);
    }

    [Fact]
    public void Tiny_differences_are_reported_as_plain_zero()
    {
        var almost = Even.Select((level, i) => level - (i % 2) * 0.3).ToArray();

        var suggestion = VoiceMatcher.Suggest(Voice(medianHz: 150), Voice(medianHz: 149.9, bands: almost));

        Assert.Equal(0, suggestion.Pitch);
        Assert.Equal(new double[10], suggestion.Eq);
        Assert.DoesNotContain("-0", JsonSerializer.Serialize(suggestion, JsonDefaults.Compact));
    }
}
