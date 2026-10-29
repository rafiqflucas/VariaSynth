namespace VariaSynth.Core;

/// <summary>Bound from the <c>VariaSynth</c> configuration section.</summary>
public sealed class VariaSynthOptions
{
    public const string SectionName = "VariaSynth";

    /// <summary>Where voices, recordings and presets are stored. Relative paths resolve against the app's content root.</summary>
    public string DataDirectory { get; set; } = "data";

    public int MaxUploadMegabytes { get; set; } = 200;

    /// <summary>Generated speech clips kept per voice; older ones are pruned.</summary>
    public int MaxClipsPerVoice { get; set; } = 30;

    public ESpeakOptions ESpeak { get; set; } = new();

    public ElevenLabsOptions ElevenLabs { get; set; } = new();
}

public sealed class ESpeakOptions
{
    public bool Enabled { get; set; } = true;

    /// <summary>Executable name or full path. On Windows the installer uses <c>C:\Program Files\eSpeak NG\espeak-ng.exe</c>.</summary>
    public string ExecutablePath { get; set; } = "espeak-ng";

    /// <summary>eSpeak voice/language, e.g. <c>en-us</c> or <c>en-gb</c>.</summary>
    public string Voice { get; set; } = "en-us";

    public int TimeoutSeconds { get; set; } = 30;
}

public sealed class ElevenLabsOptions
{
    /// <summary>API key. Can also be supplied with the <c>ELEVENLABS_API_KEY</c> environment variable.</summary>
    public string? ApiKey { get; set; }

    public string BaseUrl { get; set; } = "https://api.elevenlabs.io";

    public string ModelId { get; set; } = "eleven_multilingual_v2";

    /// <summary>Raw PCM output rate requested from the API (pcm_16000, pcm_22050, pcm_24000 or pcm_44100).</summary>
    public int OutputSampleRate { get; set; } = 24000;

    /// <summary>Ask the API to remove background noise from the reference recording when cloning.</summary>
    public bool RemoveBackgroundNoise { get; set; }
}
