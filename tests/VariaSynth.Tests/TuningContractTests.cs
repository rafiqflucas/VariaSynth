using System.Reflection;
using System.Text.Json;
using VariaSynth.Core.Analysis;
using VariaSynth.Core.Voices;

namespace VariaSynth.Tests;

/// <summary>
/// The cross-language contract for tuning settings. <c>web/src/audio/tuning-ranges.json</c> lists every
/// setting with its range and default. A vitest test checks it against the studio's PARAMS; here the same
/// file (copied into the test output by the project file) is checked against <see cref="TuningSettings"/>.
/// A name, range or default changed on one side only fails one of the two.
/// </summary>
public class TuningContractTests
{
    private sealed record Param(string Key, double Min, double Max, double Default, bool Integer);

    private sealed record Ranges(int EqBands, double EqRange, Param[] Params);

    private static readonly Ranges Contract = JsonSerializer.Deserialize<Ranges>(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "tuning-ranges.json")), JsonDefaults.Files)!;

    public static IEnumerable<object[]> Keys => Contract.Params.Select(p => new object[] { p.Key });

    /// <summary>Settings as a client would send them: only <paramref name="key"/> is given.</summary>
    private static TuningSettings With(string key, double value) =>
        JsonSerializer.Deserialize<TuningSettings>(JsonSerializer.Serialize(new Dictionary<string, double> { [key] = value }), JsonDefaults.Files)!;

    /// <summary>The value a client reads back. The lookup is case-sensitive, so it also pins the JSON name.</summary>
    private static double Read(TuningSettings settings, string key) =>
        JsonSerializer.SerializeToElement(settings, JsonDefaults.Files).GetProperty(key).GetDouble();

    private static PropertyInfo? Property(string key) =>
        typeof(TuningSettings).GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .SingleOrDefault(p => JsonNamingPolicy.CamelCase.ConvertName(p.Name) == key);

    [Fact]
    public void The_contract_lists_exactly_the_settings_the_server_stores()
    {
        var stored = typeof(TuningSettings).GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .Where(p => p.PropertyType == typeof(double))
            .Select(p => JsonNamingPolicy.CamelCase.ConvertName(p.Name));

        Assert.NotEmpty(Contract.Params);
        Assert.Equal(Contract.Params.Select(p => p.Key).Order(), stored.Order());
        Assert.Equal(Contract.Params.Length, Contract.Params.Select(p => p.Key).Distinct().Count());

        // Everything else on the record is the EQ, which the contract describes separately.
        var others = typeof(TuningSettings).GetProperties(BindingFlags.Public | BindingFlags.Instance).Where(p => p.PropertyType != typeof(double));
        Assert.Equal([nameof(TuningSettings.Eq)], others.Select(p => p.Name));
    }

    [Theory]
    [MemberData(nameof(Keys))]
    public void Each_setting_has_the_contract_default_and_is_clamped_rounded_and_repaired(string key)
    {
        var spec = Contract.Params.Single(p => p.Key == key);
        var property = Property(key);
        Assert.True(property is not null, $"TuningSettings has no property for '{key}'.");
        Assert.Equal(typeof(double), property.PropertyType);

        // Default: of a new record, of a profile saved before the setting existed, and after sanitising.
        Assert.InRange(spec.Default, spec.Min, spec.Max);
        Assert.Equal(spec.Default, Read(new TuningSettings(), key));
        Assert.Equal(spec.Default, Read(JsonSerializer.Deserialize<TuningSettings>("{}", JsonDefaults.Files)!, key));
        Assert.Equal(spec.Default, Read(new TuningSettings().Sanitize(), key));

        // Range.
        Assert.Equal(spec.Min, Read(With(key, spec.Min - 1000).Sanitize(), key));
        Assert.Equal(spec.Min, Read(With(key, spec.Min - 0.001).Sanitize(), key));
        Assert.Equal(spec.Max, Read(With(key, spec.Max + 0.001).Sanitize(), key));
        Assert.Equal(spec.Max, Read(With(key, spec.Max + 1e9).Sanitize(), key));
        Assert.Equal(spec.Min, Read(With(key, spec.Min).Sanitize(), key));
        Assert.Equal(spec.Max, Read(With(key, spec.Max).Sanitize(), key));

        if (spec.Integer)
        {
            // Whole numbers only; halves round up like Math.round in the browser, also below zero.
            Assert.True(spec.Max - spec.Min >= 1 && spec.Min == Math.Floor(spec.Min) && spec.Max == Math.Floor(spec.Max));
            Assert.Equal(spec.Min, Read(With(key, spec.Min + 0.4).Sanitize(), key));
            Assert.Equal(spec.Min + 1, Read(With(key, spec.Min + 0.5).Sanitize(), key));
            Assert.Equal(spec.Min + 1, Read(With(key, spec.Min + 0.6).Sanitize(), key));
            Assert.Equal(spec.Max, Read(With(key, spec.Max - 0.4).Sanitize(), key));
        }
        else
        {
            // Anything inside the range is kept as it is, to well within the studio's 1e-6 "unchanged" test.
            double inside = spec.Min + (spec.Max - spec.Min) * 0.3141592;
            Assert.Equal(inside, Read(With(key, inside).Sanitize(), key), 1e-6);
        }

        // Not a number: back to the default. JSON cannot carry these, so set them on the record itself.
        foreach (double bad in new[] { double.NaN, double.PositiveInfinity, double.NegativeInfinity })
        {
            var broken = new TuningSettings();
            property.SetValue(broken, bad);
            Assert.Equal(spec.Default, Read(broken.Sanitize(), key));
        }
    }

    [Fact]
    public void Eq_always_has_the_contract_band_count_within_the_contract_range()
    {
        Assert.Equal(Contract.EqBands, EqBands.Count);
        Assert.Equal(new double[Contract.EqBands], new TuningSettings().Eq);
        Assert.Equal(new double[Contract.EqBands], JsonSerializer.Deserialize<TuningSettings>("{}", JsonDefaults.Files)!.Eq);

        double over = Contract.EqRange + 8;
        var tooMany = new TuningSettings { Eq = Enumerable.Range(0, Contract.EqBands + 2).Select(i => i % 2 == 0 ? over : -over).ToArray() }.Sanitize();
        Assert.Equal(Enumerable.Range(0, Contract.EqBands).Select(i => i % 2 == 0 ? Contract.EqRange : -Contract.EqRange), tooMany.Eq);

        var tooFew = new TuningSettings { Eq = [1.5, double.NaN, -3] }.Sanitize();
        Assert.Equal(new double[] { 1.5, 0, -3 }.Concat(new double[Contract.EqBands - 3]), tooFew.Eq);

        Assert.Equal(new double[Contract.EqBands], JsonSerializer.Deserialize<TuningSettings>("""{"eq":null}""", JsonDefaults.Files)!.Sanitize().Eq);
    }

    [Fact]
    public void Sanitising_is_stable_so_a_saved_tuning_reads_back_as_it_was_sent()
    {
        // The studio saves again whenever the stored settings differ from its own: a second pass must change nothing.
        var sent = With("pitch", 3.3333333) with { Vowels = 1.2345678, RobotFreq = 123.456789, TuneScale = 2.6, Eq = [0.1234567, -11.9999999] };

        var stored = sent.Sanitize();
        string json = JsonSerializer.Serialize(stored, JsonDefaults.Files);
        var readBack = JsonSerializer.Deserialize<TuningSettings>(json, JsonDefaults.Files)!.Sanitize();

        Assert.Equal(json, JsonSerializer.Serialize(readBack, JsonDefaults.Files));
        Assert.Equal(sent.Pitch, stored.Pitch, 1e-6);
        Assert.Equal(sent.Vowels, stored.Vowels, 1e-6);
        Assert.Equal(sent.RobotFreq, stored.RobotFreq, 1e-6);
        Assert.Equal(sent.Eq[0], stored.Eq[0], 1e-6);
        Assert.Equal(sent.Eq[1], stored.Eq[1], 1e-6);
        Assert.Equal(3, stored.TuneScale);
    }
}
