using VariaSynth.Core.Analysis;

namespace VariaSynth.Core.Voices;

/// <summary>Settings that move one voice toward another: its pitch, pace and tone, but not its timbre.</summary>
public sealed record VoiceMatchSuggestion(string TargetVoiceId, string TargetName, double Pitch, double Speed, double[] Eq);

/// <summary>
/// Compares the summaries of two analysed recordings. Used to pull a generic speech engine's output toward
/// a custom voice, and to let one voice borrow from another.
/// </summary>
public static class VoiceMatcher
{
    /// <summary>Largest EQ move suggested when one voice borrows from another, in dB.</summary>
    public const double BorrowEqLimitDb = 6;

    /// <summary>
    /// Pitch, speed and EQ that move <paramref name="voice"/> toward <paramref name="target"/>. Formant
    /// (vocal-tract size) is deliberately left out: the summaries hold nothing it could be checked against.
    /// </summary>
    public static VoiceMatchSuggestion Suggest(VoiceProfile voice, VoiceProfile target)
    {
        double pitch = PitchSemitones(target.Summary, voice.Summary);
        double speed = Usable(target.Summary.WordsPerMinute) && Usable(voice.Summary.WordsPerMinute)
            ? Math.Clamp(target.Summary.WordsPerMinute!.Value / voice.Summary.WordsPerMinute!.Value, 0.5, 2)
            : 1;

        return new VoiceMatchSuggestion(
            target.Id,
            target.Name,
            PlainZero(Math.Round(pitch, 1, MidpointRounding.AwayFromZero)),
            Math.Round(speed, 2, MidpointRounding.AwayFromZero),
            Eq(target.Summary, voice.Summary, BorrowEqLimitDb));
    }

    /// <summary>
    /// Semitones from the median pitch of <paramref name="source"/> to that of <paramref name="target"/>,
    /// within one octave either way; 0 when either recording has no measured pitch.
    /// </summary>
    public static double PitchSemitones(VoiceSummary target, VoiceSummary source) =>
        Usable(target.Pitch.MedianHz) && Usable(source.Pitch.MedianHz)
            ? Math.Clamp(12 * Math.Log2(target.Pitch.MedianHz / source.Pitch.MedianHz), -12, 12)
            : 0;

    /// <summary>
    /// EQ gains (in 0.5 dB steps, within ±<paramref name="limitDb"/>) that move the long-term band levels of
    /// <paramref name="source"/> toward those of <paramref name="target"/>. The difference is softened and
    /// its mean removed, so the EQ nudges the timbre rather than the loudness. Bands that either recording
    /// cannot represent (sub-bass, above Nyquist, silent) stay at 0.
    /// </summary>
    public static double[] Eq(VoiceSummary target, VoiceSummary source, double limitDb)
    {
        var eq = new double[EqBands.Count];
        if (target.BandLevelsDb.Length != EqBands.Count || source.BandLevelsDb.Length != EqBands.Count)
        {
            return eq;
        }

        double nyquist = Math.Min(target.SampleRate, source.SampleRate) / 2.0;
        var usable = Enumerable.Range(0, EqBands.Count)
            .Where(i => EqBands.Frequencies[i] >= 60 && EqBands.Frequencies[i] * 1.41 < nyquist)
            .Where(i => target.BandLevelsDb[i] > -70 && source.BandLevelsDb[i] > -70)
            .ToArray();
        if (usable.Length == 0)
        {
            return eq;
        }

        double mean = usable.Average(i => target.BandLevelsDb[i] - source.BandLevelsDb[i]);
        foreach (int i in usable)
        {
            double diff = (target.BandLevelsDb[i] - source.BandLevelsDb[i] - mean) * 0.6;
            eq[i] = PlainZero(Math.Round(Math.Clamp(diff, -limitDb, limitDb) * 2, MidpointRounding.AwayFromZero) / 2);
        }

        return eq;
    }

    private static bool Usable(double? value) => value is > 0 && double.IsFinite(value.Value);

    /// <summary>A small negative difference rounds to -0, which would reach the JSON as "-0".</summary>
    private static double PlainZero(double value) => value == 0 ? 0 : value;
}
