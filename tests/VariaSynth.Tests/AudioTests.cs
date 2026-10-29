using System.Buffers.Binary;
using VariaSynth.Core;
using VariaSynth.Core.Audio;

namespace VariaSynth.Tests;

public class WavCodecTests
{
    [Fact]
    public void Pcm16_round_trips_within_quantisation_error()
    {
        var samples = TestSignals.Sine(22050, 0.5, 440, 0.8);
        var clip = WavCodec.ReadMono(WavCodec.EncodePcm16(samples, 22050));

        Assert.Equal(22050, clip.SampleRate);
        Assert.Equal(samples.Length, clip.Samples.Length);
        Assert.All(samples.Zip(clip.Samples), p => Assert.True(Math.Abs(p.First - p.Second) < 1.0 / 16000));
    }

    [Fact]
    public void Stereo_float32_is_averaged_to_mono()
    {
        var data = new byte[8 * 100];
        for (int i = 0; i < 100; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(data.AsSpan(i * 8), 0.5f);
            BinaryPrimitives.WriteSingleLittleEndian(data.AsSpan(i * 8 + 4), 0.25f);
        }

        var wav = WavCodec.Read(TestSignals.RawWav(3, 2, 48000, 32, data));
        var mono = WavCodec.ToMono(wav);

        Assert.Equal(2, wav.ChannelCount);
        Assert.Equal(100, mono.Samples.Length);
        Assert.All(mono.Samples, s => Assert.Equal(0.375f, s, 5));
    }

    [Fact]
    public void Reads_24_bit_pcm()
    {
        // 0x400000 = +0.5, 0xC00000 = -0.5
        byte[] data = [0x00, 0x00, 0x40, 0x00, 0x00, 0xC0];
        var clip = WavCodec.ReadMono(TestSignals.RawWav(1, 1, 16000, 24, data));

        Assert.Equal([0.5f, -0.5f], clip.Samples);
    }

    [Fact]
    public void Streaming_header_with_unknown_size_reads_to_end_of_file()
    {
        var pcm = new byte[2000];
        var wav = TestSignals.RawWav(1, 1, 22050, 16, pcm, dataSizeOverride: 0x7FFFF000);

        Assert.Equal(1000, WavCodec.ReadMono(wav).Samples.Length);
    }

    [Fact]
    public void Wraps_raw_pcm_from_tts_apis()
    {
        var pcm = new byte[4801]; // odd length: trailing byte is dropped
        var clip = WavCodec.ReadMono(WavCodec.WrapPcm16(pcm, 24000));

        Assert.Equal(24000, clip.SampleRate);
        Assert.Equal(2400, clip.Samples.Length);
    }

    [Theory]
    [InlineData(new byte[] { 1, 2, 3 })]
    [InlineData(new byte[] { (byte)'I', (byte)'D', (byte)'3', 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 })]
    public void Rejects_files_that_are_not_wav(byte[] bytes)
    {
        var ex = Assert.Throws<InvalidAudioException>(() => WavCodec.Read(bytes));
        Assert.Contains("not a WAV", ex.Message);
    }

    [Fact]
    public void Rejects_unsupported_encodings()
    {
        Assert.Throws<InvalidAudioException>(() => WavCodec.Read(TestSignals.RawWav(6, 1, 8000, 8, new byte[100])));
    }
}

public class ResamplerTests
{
    [Theory]
    [InlineData(48000, 16000, 1000)]
    [InlineData(44100, 16000, 300)]
    [InlineData(16000, 44100, 440)]
    public void Preserves_frequency_and_level(int from, int to, double frequency)
    {
        var input = TestSignals.Sine(from, 1.0, frequency, 0.5);
        var output = Resampler.Resample(input, from, to);

        Assert.InRange(output.Length, to - 1, to + 1);

        // Skip the edges where the kernel runs off the signal.
        var middle = output.AsSpan(to / 10, to * 8 / 10);
        double rms = Math.Sqrt(middle.ToArray().Average(s => (double)s * s));
        Assert.InRange(rms, 0.5 / Math.Sqrt(2) * 0.98, 0.5 / Math.Sqrt(2) * 1.02);

        int crossings = 0;
        for (int i = 1; i < middle.Length; i++)
        {
            if (middle[i - 1] < 0 && middle[i] >= 0)
            {
                crossings++;
            }
        }

        double measured = crossings / (middle.Length / (double)to);
        Assert.InRange(measured, frequency * 0.99, frequency * 1.01);
    }

    [Fact]
    public void Removes_content_above_the_new_nyquist()
    {
        var input = TestSignals.Sine(48000, 0.5, 12000, 0.5);
        var output = Resampler.Resample(input, 48000, 16000);
        double rms = Math.Sqrt(output.Skip(800).Take(6400).Average(s => (double)s * s));

        Assert.True(rms < 0.01, $"aliasing too strong: rms {rms}");
    }
}

public class FftTests
{
    [Fact]
    public void Forward_then_inverse_is_identity()
    {
        var rng = new Random(1);
        var re = Enumerable.Range(0, 256).Select(_ => rng.NextDouble()).ToArray();
        var im = new double[256];
        var original = (double[])re.Clone();

        Fft.Forward(re, im);
        Fft.Inverse(re, im);

        for (int i = 0; i < re.Length; i++)
        {
            Assert.Equal(original[i], re[i], 9);
            Assert.Equal(0, im[i], 9);
        }
    }

    [Fact]
    public void Sine_lands_in_its_bin()
    {
        const int n = 1024;
        var re = Enumerable.Range(0, n).Select(i => Math.Cos(2 * Math.PI * 64 * i / n)).ToArray();
        var im = new double[n];
        Fft.Forward(re, im);

        int peak = Enumerable.Range(0, n / 2).MaxBy(k => re[k] * re[k] + im[k] * im[k]);
        Assert.Equal(64, peak);
    }

    [Fact]
    public void Rejects_non_power_of_two_lengths()
    {
        Assert.Throws<ArgumentException>(() => Fft.Forward(new double[100], new double[100]));
    }
}
