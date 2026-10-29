using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using VariaSynth.Core;

namespace VariaSynth.Api;

/// <summary>
/// Turns expected failures (validation, missing resources, engine errors) into RFC 7807 responses
/// without logging them as server errors. Anything else falls through to <see cref="ApiExceptionHandler"/>.
/// </summary>
internal sealed class ProblemMappingMiddleware(RequestDelegate next, IProblemDetailsService problemDetails)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (Exception ex) when (TryMap(ex, context, out var problem) && !context.Response.HasStarted)
        {
            context.Response.Clear();
            context.Response.StatusCode = problem.Status!.Value;
            await problemDetails.WriteAsync(new ProblemDetailsContext { HttpContext = context, ProblemDetails = problem, Exception = ex });
        }
    }

    private static bool TryMap(Exception exception, HttpContext context, out ProblemDetails problem)
    {
        (int Status, string Title)? mapped = exception switch
        {
            NotFoundException e => (e.StatusCode, "Not found"),
            InvalidAudioException e => (e.StatusCode, "Audio could not be used"),
            SpeechEngineException e => (e.StatusCode, "Speech engine error"),
            VariaSynthException e => (e.StatusCode, "Request could not be completed"),
            BadHttpRequestException e => (e.StatusCode, "Bad request"),
            OperationCanceledException when context.RequestAborted.IsCancellationRequested => (499, "Request cancelled"),
            _ => null,
        };

        problem = mapped is { } m ? new ProblemDetails { Status = m.Status, Title = m.Title, Detail = exception.Message } : new ProblemDetails();
        return mapped is not null;
    }
}

/// <summary>Last-resort handler: logs the exception and returns a generic 500 problem response.</summary>
internal sealed class ApiExceptionHandler(IProblemDetailsService problemDetails, ILogger<ApiExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception, CancellationToken cancellationToken)
    {
        logger.LogError(exception, "Request {Method} {Path} failed", context.Request.Method, context.Request.Path);
        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
        return await problemDetails.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = context,
            Exception = exception,
            ProblemDetails = new ProblemDetails
            {
                Status = StatusCodes.Status500InternalServerError,
                Title = "Unexpected error",
                Detail = "Something went wrong on the server. Check the server log for details.",
            },
        });
    }
}
