namespace VariaSynth.Api;

/// <summary>Shown at "/" when the web UI has not been built into wwwroot yet.</summary>
internal static class SetupPage
{
    public const string Html = """
        <!doctype html>
        <html lang="en">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>VariaSynth setup</title>
          <style>
            body { font-family: system-ui, sans-serif; background: #0f1115; color: #e6e8ee; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px; }
            main { max-width: 560px; }
            code, pre { background: #1b1f28; border-radius: 6px; padding: 2px 6px; }
            pre { padding: 12px 16px; overflow-x: auto; }
            a { color: #a996ff; }
          </style>
        </head>
        <body>
          <main>
            <h1>VariaSynth API is running</h1>
            <p>The web UI has not been built yet. With Node.js 18+ installed, run:</p>
            <pre>cd web
        npm install
        npm run build</pre>
            <p>Then refresh this page. For development with hot reload, run <code>npm run dev</code> in <code>web/</code> and open
            <a href="http://localhost:5173">http://localhost:5173</a>.</p>
            <p>API health: <a href="/api/health">/api/health</a></p>
          </main>
        </body>
        </html>
        """;
}
