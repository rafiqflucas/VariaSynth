# VariaSynth

Build custom voices. Record yourself reading a preset script (or upload a recording), then shape the voice on a mixing desk: faders, knobs, an XY pad and a drawable EQ, all heard in real time. Finally, type text and hear it spoken with your tuning applied.

- **Backend:** ASP.NET Core 8 minimal API in C#: audio decoding, voice analysis, storage, speech engines.
- **Frontend:** React + TypeScript (Vite), Web Audio API with AudioWorklets for real-time processing.

## Features

**Create a voice**
- Four preset scripts, all original and written to cover English phonemes, questions, exclamations and numbers. They run from a 40-second "Quick Hello" to a story of just over two minutes.
- Record in the browser with a teleprompter, level meter and microphone picker. Browser voice processing is turned off and the PCM is captured losslessly. You can also drop in a WAV, MP3, M4A, OGG, WebM or FLAC file instead.
- A consent check is required before a voice is created: you must be the speaker or have the speaker's permission.
- The server trims silence, normalises level and analyses the recording: pitch (YIN), pitch range and register, reading pace, long-term spectrum, noise floor, signal-to-noise ratio and clipping. Each quality check comes back as good, warning or problem with a suggestion.

**Tune it** (all controls respond to drag, scroll wheel and arrow keys; double-click resets; Shift gives fine control)
| Control | What it does |
| --- | --- |
| Voice shape XY pad | Pitch and timbre together: drag the dot |
| Pitch | ±12 semitones, duration unchanged |
| Timbre | Formant shift: larger/darker ↔ smaller/brighter vocal tract, pitch unchanged |
| Speed | 0.5×–2× speaking rate, pitch unchanged |
| Melody | Scales intonation: 0% monotone (robot), 100% natural, 200% very expressive |
| Vibrato, Breath | Pitch wobble; airy aspiration noise that follows the voice |
| 10-band EQ | Faders plus a curve you can draw on, drawn over your voice's own spectrum |
| Drive, Compress, Reverb, Room, Output | Saturation, dynamics, synthetic room, volume (with a safety limiter) |

- 16 factory presets (Warm Narrator, Radio Host, Telephone, Robot, Giant, Chipmunk, Cathedral, …), your own saved presets, undo/redo, "surprise me", and an A/B switch to compare with the original.
- Settings autosave to the voice. Export the tuned recording as a WAV file (rendered offline, faster than real time).

**Make it speak**
- **eSpeak NG (offline, free):** a generic synthesiser. VariaSynth picks a base voice in your register, speaks at your measured reading pace, and adds a *voice match* (pitch and EQ offsets computed from your recording) before your tuning.
- **ElevenLabs voice clone (optional):** real cloning. Your reference recording is uploaded once to create a private cloned voice. This needs an API key.
- Generated clips are stored per voice. You can replay them through your current tuning and export them as WAV.

## Getting started

Prerequisites:
- [.NET SDK](https://dotnet.microsoft.com/download) 8 or newer. The app targets .NET 8 and runs on a newer runtime (9, 10, …) when 8 isn't installed.
- [Node.js 18+](https://nodejs.org/)
- Optional: [eSpeak NG](https://github.com/espeak-ng/espeak-ng/releases) for offline speech (`sudo apt install espeak-ng`, `brew install espeak-ng`, or the Windows `.msi`)

```bash
dotnet run --project src/VariaSynth.Api
```

Open http://localhost:5080. The first build installs the web dependencies and builds the UI into `src/VariaSynth.Api/wwwroot` automatically. To do that step yourself, run `npm install && npm run build` in `web/`.

Microphone recording needs a secure context, so use `http://localhost` (not a LAN IP) or put the app behind HTTPS.

If `dotnet run` says *"You must install or update .NET to run this application"*, run `dotnet --list-runtimes`. You need some version of `Microsoft.AspNetCore.App` 8.0 or newer. An SDK-only install normally includes it; if it is missing, install the matching ASP.NET Core Runtime from https://dotnet.microsoft.com/download.

### Development with hot reload

```bash
# terminal 1: API on :5080
dotnet watch --project src/VariaSynth.Api

# terminal 2: UI on :5173, proxying /api to :5080
cd web
npm run dev
```

### Tests

```bash
dotnet test -p:SkipWebBuild=true   # C#: codec, DSP, analysis, storage, engines, HTTP API
cd web && npm test                 # TypeScript: the real-time PSOLA voice shifter
```

## Configuration

Settings live in `src/VariaSynth.Api/appsettings.json` under `VariaSynth`. Any of them can be overridden with environment variables such as `VariaSynth__DataDirectory=/srv/voices`.

| Setting | Default | Notes |
| --- | --- | --- |
| `DataDirectory` | `data` | Voices, recordings, clips and presets (relative to the API project) |
| `MaxUploadMegabytes` | `200` | |
| `MaxClipsPerVoice` | `30` | Older generated clips are pruned |
| `ESpeak:ExecutablePath` | `espeak-ng` | On Windows, e.g. `C:\Program Files\eSpeak NG\espeak-ng.exe` |
| `ESpeak:Voice` | `en-us` | Any eSpeak language, e.g. `en-gb` |
| `ElevenLabs:ApiKey` | (empty) | Or set `ELEVENLABS_API_KEY` |
| `ElevenLabs:ModelId` | `eleven_multilingual_v2` | |

Keep API keys out of source control:

```bash
cd src/VariaSynth.Api
dotnet user-secrets set "VariaSynth:ElevenLabs:ApiKey" "<your key>"
```

The ElevenLabs integration follows their documented REST API (`/v1/voices/add`, `/v1/text-to-speech/{id}`). It is covered by tests against a fake HTTP handler but has not been run against a live account.

## How it works

```
Browser                                              ASP.NET Core API (C#)
───────                                              ─────────────────────
record / decode any format → 16-bit WAV ──upload──▶  decode → resample ≤48 kHz → trim → normalise
                                                     YIN pitch track → PSOLA pitch marks
                                                     long-term spectrum, levels, quality checks
                        ◀──── source.wav + analysis ─┘ (file store: data/voices/{id}/…)

AudioWorklet: TD-PSOLA shifter (pitch, formant, speed, melody, vibrato, breath)
  → 10 × peaking EQ → drive → compressor → reverb → output → limiter → speakers / offline WAV export
```

- **Pitch marks** are computed once on the server. Voiced marks sit on glottal pulses and unvoiced marks are evenly spaced. The browser's shifter overlap-adds Hann-windowed two-period grains at a new spacing (pitch), resamples each grain (formant), and advances its read position at its own rate (speed). Because the marks are precomputed, every control can move continuously while audio plays.
- The live player and the WAV export use the same worklet and effects chain (`web/src/audio/chain.ts`), so the export matches what you heard.
- **Voice match** (`SpeechService.ComputeMatch`) compares the median pitch and octave-band spectrum of a generated clip with your recording. It turns the difference into pitch and EQ offsets that are layered under your tuning.

### Adding a speech engine

Implement `ISpeechEngine` in `src/VariaSynth.Core/Speech` and register it in `ServiceCollectionExtensions`. Engine options you declare (`EngineOption`) appear in the UI as knobs or switches automatically. Set `ClonesVoice = true` if the engine learns from `SynthesisRequest.ReferenceAudioPath`. Return a `SynthesisResult.EngineVoiceId` to have a remote voice id stored on the profile.

## Project layout

```
src/VariaSynth.Core/        Audio (WAV, resampler, FFT, biquad), Analysis (YIN, pitch marks, spectrum,
                            quality), Voices (profiles, tuning, presets, file store), Scripts, Speech engines
src/VariaSynth.Api/         Minimal API endpoints, problem-details errors, SPA hosting
tests/VariaSynth.Tests/     xUnit unit + integration tests (WebApplicationFactory)
web/src/audio/              PSOLA engine, AudioWorklets, effects chain, recorder, offline render, WAV encoder
web/src/components/         Fader, Knob, XY pad, EQ curve, waveform, transport
web/src/views/              Create-voice wizard, Studio, Speak, Details
```

## API

| Method | Path | |
| --- | --- | --- |
| GET | `/api/scripts`, `/api/scripts/{id}` | Preset reading scripts |
| GET / POST / DELETE | `/api/presets[/{id}]` | Factory + user tuning presets |
| GET | `/api/engines` | Speech engines and whether they are ready |
| GET / POST | `/api/voices` | List; create from `multipart/form-data` (`name`, `scriptId`, `consent`, `audio` WAV) |
| GET / PATCH / DELETE | `/api/voices/{id}` | Profile; update `name` / `settings` |
| GET | `/api/voices/{id}/audio[?variant=original]` | Cleaned or original recording |
| GET | `/api/voices/{id}/analysis` | Pitch contour, spectrum and PSOLA marks |
| POST | `/api/voices/{id}/speak` | `{ text, engine?, options?, matchVoice? }` → clip |
| GET / DELETE | `/api/voices/{id}/clips[/{clipId}[/audio\|/analysis]]` | Generated clips |

Errors use RFC 7807 problem details with a human-readable `detail`.

## Notes and limits

- VariaSynth has no authentication and is meant to run locally, for one person. Put it behind a reverse proxy with authentication before exposing it on a network.
- The built-in tuning is signal processing (PSOLA plus effects), not a neural voice model. Big pitch and timbre moves (beyond about ±7 semitones) start to sound processed. Without a cloning engine, eSpeak output stays recognisably synthetic even after matching.
- Only create voices of people who have agreed to it.
