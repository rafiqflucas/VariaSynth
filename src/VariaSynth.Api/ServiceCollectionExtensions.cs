using Microsoft.Extensions.Options;
using VariaSynth.Core;
using VariaSynth.Core.Scripts;
using VariaSynth.Core.Speech;
using VariaSynth.Core.Voices;

namespace VariaSynth.Api;

public static class ServiceCollectionExtensions
{
    public static IServiceCollection AddVariaSynth(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<VariaSynthOptions>(configuration.GetSection(VariaSynthOptions.SectionName));

        services.AddSingleton(sp => new VoiceStore(ResolveDataDirectory(sp)));
        services.AddSingleton(sp => new PresetStore(ResolveDataDirectory(sp)));
        services.AddSingleton<ScriptLibrary>();
        services.AddSingleton<VoiceLibrary>();

        // Speech engines. Add new engines by implementing ISpeechEngine and registering them here.
        services.AddSingleton<ESpeakEngine>();
        services.AddTransient<ISpeechEngine>(sp => sp.GetRequiredService<ESpeakEngine>());
        services.AddHttpClient<ElevenLabsEngine>(client => client.Timeout = TimeSpan.FromMinutes(2));
        services.AddTransient<ISpeechEngine>(sp => sp.GetRequiredService<ElevenLabsEngine>());
        services.AddScoped<SpeechService>();

        return services;
    }

    private static string ResolveDataDirectory(IServiceProvider sp)
    {
        var options = sp.GetRequiredService<IOptions<VariaSynthOptions>>().Value;
        var env = sp.GetRequiredService<IWebHostEnvironment>();
        return Path.IsPathRooted(options.DataDirectory)
            ? options.DataDirectory
            : Path.Combine(env.ContentRootPath, options.DataDirectory);
    }
}
