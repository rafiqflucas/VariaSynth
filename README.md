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

**Tune it**

Every control responds to drag, scroll wheel and arrow keys. Double-click resets it, Shift gives fine control, and clicking a value lets you type an exact number. The scroll wheel only adjusts a control after you move the pointer onto it, so scrolling the page never changes a setting by accident. A hint bar at the bottom of the window explains whichever control you are pointing at.

| Section | Controls | What they do |
| --- | --- | --- |
| Voice shape | Pitch, Timbre, XY pad | How high the voice sits (±12 semitones) and how big the vocal tract sounds (formant shift), independently |
| Melody | Melody, Endings, Vibrato, Tremor, Auto-tune | How much the pitch moves (0% monotone to 200%); phrase endings that rise like a question or fall firmly; regular wobble; nervous or elderly shake; pulling the pitch onto the notes of a key and scale |
| Delivery | Speed, Pauses, Drawl, Emphasis, Diction | Overall pace; length of the gaps between phrases only; length of the vowels only; how much louder the stressed words are; level of the consonants |
| Texture | Breath, Whisper, Rasp, Growl, Effort | Air on top of the voice; replacing the voiced buzz with noise shaped like your voice, up to a full whisper; hoarse roughness; a vocal-fry rattle below the voice; soft and relaxed versus pressed and projected |
| Layers | Double, Harmony | Two detuned copies spread left and right for a thicker sound; a second voice at a musical interval that follows the melody |
| Tone | EQ curve, Low cut, High cut, De-ess | A 10-band equalizer you draw on, over your voice's own spectrum; steep filters for phone and radio sounds, dragged from grips on the curve; taming harsh "s" sounds |
| Colour & dynamics | Clean, Compress, Drive, Lo-fi, Robot | Turning down room noise between words; evening out loud and soft; saturation; a lowered sample rate and word length, like an old game console; metallic ring modulation |
| Space | Reverb, Echo | A synthetic room from booth to cathedral; a repeating echo |

Secondary controls (vibrato rate, auto-tune key, scale and glide, detune and width of the doubles, robot tone, room size, echo time and repeats, individual EQ band faders) sit behind each section's **More**. The **Output** knob beside the level meter sets the final level (−24 to +12 dB).

Tools for working by ear:
- **Sections** can each be switched off to hear what they contribute (Alt-click to hear one alone), reset, or folded away. Nothing is lost when a section is off.
- **Original / Tuned** compares at equal loudness, so the choice is about character and not about which is louder.
- **Loop a phrase:** double-click a phrase in the waveform, or drag across any part of it, and it repeats while you adjust. Export then offers just that selection.
- **Presets:** whole voices (Warm Narrator, Confident, Elder, Monster, Sung, Robot…) replace everything. Presets marked **+** (Soft Whisper, Telephone, Walkie-Talkie, Cathedral, Canyon Echo…) replace only their own sections and leave the rest of the voice alone, so a whisper, a telephone line and a cathedral can be layered on any voice. Presets you save yourself are whole voices.
- **Versions:** keep two versions of the whole desk and blend every control between them with one slider. **Amount** turns the whole tuning down toward your natural voice or exaggerates it.
- **Changed** lists every control that differs from your natural voice; click one to jump to it, × to undo just that.
- **Borrow from another voice** proposes the pitch, pace and tone balance of another voice in your library and applies them only when you confirm.
- Undo/redo (a drag is one step; a preset, reset or random voice is always a step of its own), "surprise me", a level meter that shows when the safety limiter is working, and readouts of the resulting pitch and length.

Settings autosave to the voice. Export renders the tuned recording to a stereo WAV file offline, faster than real time, with the same code that plays it live.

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
cd web && npm test                 # TypeScript: grain engine, mark analysis, post effects, echo, settings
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

AudioWorklet (pure TypeScript, unit-tested):
  mark analysis → TD-PSOLA grain engine → de-ess → robot → lo-fi
Web Audio chain:
  → low cut → high cut → 10 × peaking EQ → drive → compressor → echo → reverb → output → limiter → ceiling
  → speakers / offline WAV export
```

- **Pitch marks** are computed once on the server. Voiced marks sit on glottal pulses and unvoiced marks are evenly spaced. The browser's grain engine overlap-adds Hann-windowed two-period grains at a new spacing (pitch), resamples each grain (formant), and reads the source through a time map (speed, pauses, drawl). Because the marks are precomputed, every control can move while audio plays.
- **What the engine knows about each mark** (`web/src/audio/marks.ts`): whether it is a pause, a consonant or a vowel, how loud it is, and where it sits in its phrase. Pauses, emphasis, endings, diction and noise clean-up are rules over that map, not edits on a timeline, so they also apply to anything the voice speaks later.
- **One clock.** Extra voices (doubles, harmony, the whisper/breath voice) read the main voice's position history, so they cannot drift apart. Modulation is a function of output time and per-mark tables, never of playback history, and all randomness is seeded: an export is repeatable and matches what was auditioned.
- **Whisper and breath** come from a noise voice built out of the speaker's own grains: one-period slices scattered at random times and polarities, with the low end filtered off. That removes the pitch but keeps the vocal-tract resonances, so it sounds like the same person whispering instead of white noise laid on top.
- **De-ess, Robot and Lo-fi** run in the worklet after the grain engine (`web/src/audio/post.ts`). De-ess splits the voice at 3.5 kHz and turns the upper band down only while it dominates the sound, so it acts on how hissy a moment is and not on how loud the recording is.
- The live player and the WAV export use the same worklet and effects chain (`web/src/audio/chain.ts`). The export starts with a short silent pre-roll (cut off afterwards) so the compressor has settled before the first word.
- **Level.** Compress and Drive are compensated so the voice keeps its own loudness as they rise, so presets can be compared without one winning by being louder. At the end a limiter turns down peaks that big boosts push toward full scale, and a ceiling behind it guarantees that nothing leaves above it: an export never clips.
- **Voice match** (`SpeechService.ComputeMatch`) compares the median pitch and octave-band spectrum of a generated clip with your recording. It turns the difference into pitch and EQ offsets that are layered under your tuning.
- **One contract for settings.** `web/src/audio/tuning-ranges.json` lists every setting with its range and default. A vitest test checks it against the UI's parameter table and an xUnit test checks it against the server's settings record, so the browser and the server cannot disagree about a name, range or default: change one side and a test tells you to change the file and the other side. Factory presets live in `src/VariaSynth.Core/Voices/factory-presets.json` and are rendered through the engine by a test.

### Adding a speech engine

Implement `ISpeechEngine` in `src/VariaSynth.Core/Speech` and register it in `ServiceCollectionExtensions`. Engine options you declare (`EngineOption`) appear in the UI as knobs or switches automatically. Set `ClonesVoice = true` if the engine learns from `SynthesisRequest.ReferenceAudioPath`. Return a `SynthesisResult.EngineVoiceId` to have a remote voice id stored on the profile.

## Project layout

```
src/VariaSynth.Core/        Audio (WAV, resampler, FFT, biquad), Analysis (YIN, pitch marks, spectrum,
                            quality), Voices (profiles, tuning, presets, file store), Scripts, Speech engines
src/VariaSynth.Api/         Minimal API endpoints, problem-details errors, SPA hosting
tests/VariaSynth.Tests/     xUnit unit + integration tests (WebApplicationFactory)
web/src/audio/              Settings table (settings.ts), mark analysis (marks.ts), PSOLA grain engine (psola*.ts),
                            post effects (post.ts), echo, AudioWorklets, Web Audio chain (chain.ts), recorder,
                            offline render, WAV encoder
web/src/components/         Fader, Knob, Stepper, XY pad, EQ curve, section panels, waveform, transport, hint bar
web/src/views/              Create-voice wizard, Studio, Speak, Details
```

## API

| Method | Path | |
| --- | --- | --- |
| GET | `/api/scripts`, `/api/scripts/{id}` | Preset reading scripts |
| GET / POST / DELETE | `/api/presets[/{id}]` | Factory + user tuning presets. A factory preset's `scope` lists the sections it sets (`null` = the whole voice); presets you create are always whole voices |
| GET | `/api/engines` | Speech engines and whether they are ready |
| GET / POST | `/api/voices` | List; create from `multipart/form-data` (`name`, `scriptId`, `consent`, `audio` WAV) |
| GET / PATCH / DELETE | `/api/voices/{id}` | Profile; update `name` / `settings` |
| GET | `/api/voices/{id}/audio[?variant=original]` | Cleaned or original recording |
| GET | `/api/voices/{id}/analysis` | Pitch contour, spectrum and PSOLA marks |
| POST | `/api/voices/{id}/match` | `{ targetVoiceId }` → pitch, speed and EQ that move this voice toward another |
| POST | `/api/voices/{id}/speak` | `{ text, engine?, options?, matchVoice? }` → clip |
| GET / DELETE | `/api/voices/{id}/clips[/{clipId}[/audio\|/analysis]]` | Generated clips |

Errors use RFC 7807 problem details with a human-readable `detail`.

## Notes and limits

- VariaSynth has no authentication and is meant to run locally, for one person. Put it behind a reverse proxy with authentication before exposing it on a network.
- The built-in tuning is signal processing (PSOLA plus effects), not a neural voice model. Big pitch and timbre moves (beyond about ±7 semitones) start to sound processed. Without a cloning engine, eSpeak output stays recognisably synthetic even after matching.
- Pauses, Drawl, Emphasis, Endings, Diction and Clean depend on finding the gaps between phrases. On a recording with a loud, steady background the gaps are not found and those controls do little; the waveform marks the pauses it detected.
- "Borrow from another voice" matches measurements (pitch, pace, tone balance). It does not make one speaker sound like another.
- The audio features are verified by measurement (pitch, spectra, levels, timing), not by ear.
- Only create voices of people who have agreed to it.
