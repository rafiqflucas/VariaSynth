namespace VariaSynth.Core;

/// <summary>
/// An error that should be reported to the caller rather than treated as a server fault.
/// <see cref="StatusCode"/> follows HTTP semantics so the API layer can map it directly.
/// </summary>
public class VariaSynthException(string message, int statusCode = 400, Exception? inner = null)
    : Exception(message, inner)
{
    public int StatusCode { get; } = statusCode;
}

public sealed class NotFoundException(string message) : VariaSynthException(message, 404);

/// <summary>The uploaded or generated audio could not be decoded or is unusable.</summary>
public sealed class InvalidAudioException(string message) : VariaSynthException(message, 400);

/// <summary>A speech engine failed or is not configured.</summary>
public sealed class SpeechEngineException(string message, int statusCode = 502, Exception? inner = null)
    : VariaSynthException(message, statusCode, inner);
