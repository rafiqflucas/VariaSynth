using System.Buffers.Binary;
using System.Text;

namespace VariaSynth.Core.Audio;

/// <summary>Decoded WAV contents with one array per channel.</summary>
public sealed record WavFile(float[][] Channels, int SampleRate)
{
    public int ChannelCount => Channels.Length;

    public int FrameCount => Channels.Length == 0 ? 0 : Channels[0].Length;
}

/// <summary>
/// Minimal RIFF/WAVE reader and writer. Reads integer PCM (8/16/24/32-bit), IEEE float (32/64-bit)
/// and WAVE_FORMAT_EXTENSIBLE files; writes 16-bit PCM.
/// </summary>
public static class WavCodec
{
    private const ushort FormatPcm = 1;
    private const ushort FormatIeeeFloat = 3;
    private const ushort FormatExtensible = 0xFFFE;
    private const int HeaderSize = 44;

    public static WavFile Read(ReadOnlySpan<byte> data)
    {
        if (data.Length < 12 || !Matches(data, 0, "RIFF") || !Matches(data, 8, "WAVE"))
        {
            throw new InvalidAudioException("The file is not a WAV (RIFF/WAVE) file. Upload a .wav file, or use the web UI which converts other formats automatically.");
        }

        ushort format = 0, channels = 0, bits = 0, blockAlign = 0;
        int sampleRate = 0;
        bool haveFormat = false, haveData = false;
        int dataOffset = 0, dataLength = 0;

        int offset = 12;
        while (offset + 8 <= data.Length)
        {
            long size = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(offset + 4, 4));
            int body = offset + 8;
            long remaining = data.Length - body;

            if (Matches(data, offset, "fmt "))
            {
                if (size < 16 || size > remaining)
                {
                    throw new InvalidAudioException("The WAV format chunk is malformed.");
                }

                var fmt = data.Slice(body, (int)size);
                format = BinaryPrimitives.ReadUInt16LittleEndian(fmt);
                channels = BinaryPrimitives.ReadUInt16LittleEndian(fmt[2..]);
                sampleRate = (int)BinaryPrimitives.ReadUInt32LittleEndian(fmt[4..]);
                blockAlign = BinaryPrimitives.ReadUInt16LittleEndian(fmt[12..]);
                bits = BinaryPrimitives.ReadUInt16LittleEndian(fmt[14..]);
                if (format == FormatExtensible && size >= 40)
                {
                    // The first two bytes of the sub-format GUID hold the real format tag.
                    format = BinaryPrimitives.ReadUInt16LittleEndian(fmt[24..]);
                }

                haveFormat = true;
            }
            else if (Matches(data, offset, "data") && !haveData)
            {
                // Streaming writers (e.g. `espeak-ng --stdout`) leave the size as 0 or 0xFFFFFFFF.
                if (size == 0 || size > remaining)
                {
                    size = remaining;
                }

                dataOffset = body;
                dataLength = (int)size;
                haveData = true;
            }

            offset = (int)Math.Min(data.Length, body + size + (size & 1));
        }

        if (!haveFormat || !haveData)
        {
            throw new InvalidAudioException("The WAV file is missing its format or data section.");
        }

        if (channels is 0 or > 32)
        {
            throw new InvalidAudioException($"Unsupported channel count: {channels}.");
        }

        if (sampleRate is < 4000 or > 384000)
        {
            throw new InvalidAudioException($"Unsupported sample rate: {sampleRate} Hz.");
        }

        int bytesPerSample = bits / 8;
        bool supported = (format, bits) switch
        {
            (FormatPcm, 8 or 16 or 24 or 32) => true,
            (FormatIeeeFloat, 32 or 64) => true,
            _ => false,
        };
        if (!supported)
        {
            throw new InvalidAudioException($"Unsupported WAV encoding (format {format}, {bits}-bit). Use 16-bit PCM, 24-bit PCM or 32-bit float.");
        }

        int frameSize = Math.Max(blockAlign, channels * bytesPerSample);
        int frames = dataLength / frameSize;
        var pcm = data.Slice(dataOffset, frames * frameSize);
        var result = new float[channels][];
        for (int c = 0; c < channels; c++)
        {
            result[c] = new float[frames];
        }

        for (int f = 0; f < frames; f++)
        {
            int frameStart = f * frameSize;
            for (int c = 0; c < channels; c++)
            {
                var s = pcm.Slice(frameStart + c * bytesPerSample, bytesPerSample);
                result[c][f] = (format, bits) switch
                {
                    (FormatPcm, 8) => (s[0] - 128) / 128f,
                    (FormatPcm, 16) => BinaryPrimitives.ReadInt16LittleEndian(s) / 32768f,
                    (FormatPcm, 24) => (s[0] | (s[1] << 8) | ((sbyte)s[2] << 16)) / 8388608f,
                    (FormatPcm, 32) => (float)(BinaryPrimitives.ReadInt32LittleEndian(s) / 2147483648.0),
                    (FormatIeeeFloat, 32) => SanitizeFloat(BinaryPrimitives.ReadSingleLittleEndian(s)),
                    _ => SanitizeFloat((float)BinaryPrimitives.ReadDoubleLittleEndian(s)),
                };
            }
        }

        return new WavFile(result, sampleRate);
    }

    /// <summary>Decodes a WAV file and averages all channels into one.</summary>
    public static AudioClip ReadMono(ReadOnlySpan<byte> data) => ToMono(Read(data));

    public static AudioClip ToMono(WavFile wav)
    {
        if (wav.ChannelCount == 1)
        {
            return new AudioClip(wav.Channels[0], wav.SampleRate);
        }

        var mono = new float[wav.FrameCount];
        float scale = 1f / wav.ChannelCount;
        foreach (var channel in wav.Channels)
        {
            for (int i = 0; i < mono.Length; i++)
            {
                mono[i] += channel[i] * scale;
            }
        }

        return new AudioClip(mono, wav.SampleRate);
    }

    /// <summary>Encodes mono samples as a 16-bit PCM WAV file. Samples are clamped to [-1, 1].</summary>
    public static byte[] EncodePcm16(ReadOnlySpan<float> samples, int sampleRate)
    {
        var buffer = new byte[HeaderSize + samples.Length * 2];
        WriteHeader(buffer, sampleRate, channels: 1, samples.Length * 2);
        var body = buffer.AsSpan(HeaderSize);
        for (int i = 0; i < samples.Length; i++)
        {
            float s = Math.Clamp(samples[i], -1f, 1f);
            short v = (short)Math.Round(s * 32767f);
            BinaryPrimitives.WriteInt16LittleEndian(body.Slice(i * 2, 2), v);
        }

        return buffer;
    }

    public static byte[] EncodePcm16(AudioClip clip) => EncodePcm16(clip.Samples, clip.SampleRate);

    /// <summary>Wraps raw little-endian 16-bit PCM (as returned by many TTS APIs) in a WAV header.</summary>
    public static byte[] WrapPcm16(ReadOnlySpan<byte> pcm, int sampleRate, int channels = 1)
    {
        int length = pcm.Length - (pcm.Length % (2 * channels));
        var buffer = new byte[HeaderSize + length];
        WriteHeader(buffer, sampleRate, channels, length);
        pcm[..length].CopyTo(buffer.AsSpan(HeaderSize));
        return buffer;
    }

    private static void WriteHeader(Span<byte> buffer, int sampleRate, int channels, int dataBytes)
    {
        const int bits = 16;
        Encoding.ASCII.GetBytes("RIFF").CopyTo(buffer);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer[4..], (uint)(36 + dataBytes));
        Encoding.ASCII.GetBytes("WAVEfmt ").CopyTo(buffer[8..]);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer[16..], 16);
        BinaryPrimitives.WriteUInt16LittleEndian(buffer[20..], FormatPcm);
        BinaryPrimitives.WriteUInt16LittleEndian(buffer[22..], (ushort)channels);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer[24..], (uint)sampleRate);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer[28..], (uint)(sampleRate * channels * bits / 8));
        BinaryPrimitives.WriteUInt16LittleEndian(buffer[32..], (ushort)(channels * bits / 8));
        BinaryPrimitives.WriteUInt16LittleEndian(buffer[34..], bits);
        Encoding.ASCII.GetBytes("data").CopyTo(buffer[36..]);
        BinaryPrimitives.WriteUInt32LittleEndian(buffer[40..], (uint)dataBytes);
    }

    private static bool Matches(ReadOnlySpan<byte> data, int offset, string tag) =>
        data.Length >= offset + 4
        && data[offset] == tag[0] && data[offset + 1] == tag[1]
        && data[offset + 2] == tag[2] && data[offset + 3] == tag[3];

    private static float SanitizeFloat(float v) => float.IsFinite(v) ? Math.Clamp(v, -4f, 4f) : 0f;
}
