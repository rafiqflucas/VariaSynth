using System.ComponentModel;
using System.Diagnostics;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace VariaSynth.Core.Speech;

/// <summary>
/// Offline speech via the eSpeak NG command-line synthesiser. eSpeak cannot clone a voice, so VariaSynth
/// picks a matching base variant and pace here, and the speech service adds a pitch/EQ match on top.
/// </summary>
public sealed class ESpeakEngine(IOptions<VariaSynthOptions> options, ILogger<ESpeakEngine>? logger = null) : ISpeechEngine
{
    private readonly ESpeakOptions _options = options.Value.ESpeak;
    private readonly ILogger _logger = logger ?? NullLogger<ESpeakEngine>.Instance;
    private readonly SemaphoreSlim _probeLock = new(1, 1);
    private (DateTimeOffset At, EngineAvailability Result)? _probe;

    public string Id => "espeak";

    public string Name => "eSpeak NG (offline)";

    public string Description =>
        "Free, offline synthesiser. It is not a clone: VariaSynth matches its pitch, pace and tone to your recording, then applies your studio tuning.";

    public bool ClonesVoice => false;

    public IReadOnlyList<EngineOption> Options { get; } =
    [
        new("matchPace", "Match my pace", "toggle", 0, 1, 1, 1, "Speak at the pace measured from your recording."),
        new("rate", "Rate", "range", 80, 300, 5, 165, "Words per minute when 'Match my pace' is off.", "wpm"),
        new("wordGap", "Word gap", "range", 0, 20, 1, 0, "Extra pause between words.", "×10ms"),
    ];

    public async Task<EngineAvailability> CheckAvailabilityAsync(CancellationToken ct)
    {
        if (!_options.Enabled)
        {
            return new(false, "Disabled in configuration (VariaSynth:ESpeak:Enabled).");
        }

        if (_probe is { } cached && DateTimeOffset.UtcNow - cached.At < TimeSpan.FromMinutes(2))
        {
            return cached.Result;
        }

        await _probeLock.WaitAsync(ct);
        try
        {
            EngineAvailability result;
            try
            {
                var (exitCode, stdout, _) = await RunAsync(["--version"], ct);
                result = exitCode == 0
                    ? new(true, System.Text.Encoding.UTF8.GetString(stdout).Trim().Split('\n')[0])
                    : new(false, $"'{_options.ExecutablePath} --version' exited with code {exitCode}.");
            }
            catch (Exception ex) when (ex is Win32Exception or FileNotFoundException or InvalidOperationException)
            {
                result = new(false, $"eSpeak NG was not found ('{_options.ExecutablePath}'). Install it (e.g. 'sudo apt install espeak-ng', 'brew install espeak-ng', or the Windows installer from github.com/espeak-ng/espeak-ng/releases) and set VariaSynth:ESpeak:ExecutablePath if it is not on PATH.");
            }

            _probe = (DateTimeOffset.UtcNow, result);
            return result;
        }
        finally
        {
            _probeLock.Release();
        }
    }

    public async Task<SynthesisResult> SynthesizeAsync(SynthesisRequest request, CancellationToken ct)
    {
        var summary = request.Voice.Summary;
        bool matchPace = request.Option("matchPace", 1) >= 0.5;
        double rate = matchPace && summary.WordsPerMinute is > 0
            ? summary.WordsPerMinute.Value
            : request.Option("rate", 165);
        rate = Math.Clamp(rate, 80, 300);
        int gap = (int)Math.Clamp(request.Option("wordGap", 0), 0, 20);

        // A base variant in roughly the right register keeps the pitch correction (and its artefacts) small.
        string variant = summary.Pitch.MedianHz >= 165 ? "f3" : "m3";

        var textFile = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(textFile, request.Text, ct);
            var (exitCode, wav, stderr) = await RunAsync(
                ["-v", $"{_options.Voice}+{variant}", "-s", ((int)Math.Round(rate)).ToString(), "-g", gap.ToString(), "-f", textFile, "--stdout"],
                ct);
            if (exitCode != 0 || wav.Length < 64)
            {
                _logger.LogWarning("eSpeak failed with exit code {ExitCode}: {Error}", exitCode, stderr);
                throw new SpeechEngineException($"eSpeak NG failed (exit code {exitCode}). {stderr.Trim()}");
            }

            return new SynthesisResult(wav);
        }
        finally
        {
            File.Delete(textFile);
        }
    }

    private async Task<(int ExitCode, byte[] Stdout, string Stderr)> RunAsync(IReadOnlyList<string> args, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(_options.ExecutablePath)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in args)
        {
            psi.ArgumentList.Add(arg);
        }

        using var process = Process.Start(psi) ?? throw new InvalidOperationException("Could not start eSpeak NG.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(Math.Max(1, _options.TimeoutSeconds)));
        try
        {
            using var stdout = new MemoryStream();
            var copy = process.StandardOutput.BaseStream.CopyToAsync(stdout, timeout.Token);
            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            await Task.WhenAll(copy, stderr);
            await process.WaitForExitAsync(timeout.Token);
            return (process.ExitCode, stdout.ToArray(), await stderr);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            try
            {
                process.Kill(entireProcessTree: true);
            }
            catch (InvalidOperationException)
            {
                // Already exited.
            }

            throw new SpeechEngineException($"eSpeak NG did not finish within {_options.TimeoutSeconds} seconds.", 504);
        }
    }
}
