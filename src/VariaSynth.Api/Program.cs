using Microsoft.AspNetCore.Http.Features;
using VariaSynth.Api;
using VariaSynth.Api.Endpoints;
using VariaSynth.Core;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddVariaSynth(builder.Configuration);
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<ApiExceptionHandler>();
// A body that cannot be read (bad JSON, a string where a number belongs) throws, so that it is answered
// with problem details like every other error. Outside Development the default is a bare 400.
builder.Services.Configure<Microsoft.AspNetCore.Routing.RouteHandlerOptions>(o => o.ThrowOnBadRequest = true);
builder.Services.AddResponseCompression(o => o.EnableForHttps = true);

long maxUpload = (builder.Configuration.GetValue<int?>($"{VariaSynthOptions.SectionName}:MaxUploadMegabytes") ?? 200) * 1024L * 1024L;
builder.WebHost.ConfigureKestrel(kestrel => kestrel.Limits.MaxRequestBodySize = maxUpload);
builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = maxUpload);

var app = builder.Build();

app.UseExceptionHandler();
app.UseMiddleware<ProblemMappingMiddleware>();
app.UseResponseCompression();
app.UseDefaultFiles();
app.UseStaticFiles();

app.MapVariaSynthApi();

// Single-page app: unknown non-API routes serve index.html. Before the UI is built, explain how to build it.
app.MapFallback((HttpContext context, IWebHostEnvironment env) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Not found", detail: "No such API endpoint.");
    }

    var index = env.WebRootFileProvider.GetFileInfo("index.html");
    return index is { Exists: true, PhysicalPath: { } path }
        ? Results.File(path, "text/html; charset=utf-8")
        : Results.Content(SetupPage.Html, "text/html; charset=utf-8");
});

app.Run();

/// <summary>Exposed for integration tests (WebApplicationFactory).</summary>
public partial class Program;
