import type { TuningSettings, VoiceMatch } from '../api/types';
import { TUNE_SCALES, type ShifterParams } from './psola';

/** Centre frequencies of the 10-band graphic EQ. Must match EqBands in the C# core. */
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_Q = 1.41;
export const EQ_RANGE = 12;

export const LOW_CUT_OFF = 20;
export const HIGH_CUT_OFF = 20000;

export const TUNE_KEYS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;

/** Defaults are the untouched voice. Ranges must match TuningSettings.Sanitize in the C# core. */
export const DEFAULT_SETTINGS: TuningSettings = {
  pitch: 0,
  formant: 0,
  intonation: 1,
  ending: 0,
  vibrato: 0,
  vibratoRate: 5.5,
  tremor: 0,
  tune: 0,
  tuneGlide: 40,
  tuneKey: 0,
  tuneScale: 0,
  speed: 1,
  pauses: 1,
  vowels: 1,
  emphasis: 1,
  articulation: 0,
  breath: 0,
  whisper: 0,
  rasp: 0,
  growl: 0,
  effort: 0,
  double: 0,
  doubleDetune: 12,
  width: 0.7,
  harmony: 0,
  harmonyInterval: -12,
  eq: EQ_FREQUENCIES.map(() => 0),
  lowCut: LOW_CUT_OFF,
  highCut: HIGH_CUT_OFF,
  deEss: 0,
  clean: 0,
  compress: 0,
  drive: 0,
  crush: 0,
  robot: 0,
  robotFreq: 60,
  reverb: 0,
  room: 0.4,
  echo: 0,
  echoTime: 280,
  echoFeedback: 0.35,
  output: 0,
};

export type ScalarKey = Exclude<keyof TuningSettings, 'eq'>;

export type ModuleId = 'shape' | 'melody' | 'delivery' | 'texture' | 'layers' | 'tone' | 'colour' | 'space' | 'output';

export interface ParamSpec {
  key: ScalarKey;
  label: string;
  module: ModuleId;
  min: number;
  max: number;
  step: number;
  /** Values within this distance of the default snap to it while dragging. */
  snap?: number;
  bipolar?: boolean;
  /** Log travel for frequencies and times. */
  scale?: 'log';
  /** Whole-number choices shown with a stepper; `options` gives their labels. */
  options?: { value: number; label: string }[];
  /** Factor between the stored value and what a person types (100 for percentages). */
  editScale?: number;
  /** This control only matters while that amount is above zero (e.g. vibrato rate needs vibrato). */
  needs?: ScalarKey;
  hint: string;
  format: (v: number) => string;
}

const signed = (v: number, digits = 1) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
const percent = (v: number) => `${Math.round(v * 100)}%`;
const hz = (v: number) => (v >= 1000 ? `${Number((v / 1000).toFixed(v >= 10000 ? 1 : 2))} kHz` : `${Math.round(v)} Hz`);
const amount = { min: 0, max: 1, step: 0.01, editScale: 100, format: percent };

const INTERVAL_NAMES: Record<number, string> = {
  [-12]: 'Octave down',
  [-7]: 'Fifth down',
  [-5]: 'Fourth down',
  [-4]: 'Major 3rd down',
  [-3]: 'Minor 3rd down',
  3: 'Minor 3rd up',
  4: 'Major 3rd up',
  5: 'Fourth up',
  7: 'Fifth up',
  12: 'Octave up',
};

export const PARAMS: Record<ScalarKey, ParamSpec> = {
  // Shape
  pitch: { key: 'pitch', label: 'Pitch', module: 'shape', min: -12, max: 12, step: 0.1, snap: 0.25, bipolar: true, hint: 'Raise or lower the voice, in semitones.', format: (v) => `${signed(v)} st` },
  formant: { key: 'formant', label: 'Timbre', module: 'shape', min: -6, max: 6, step: 0.1, snap: 0.2, bipolar: true, hint: 'Vocal-tract size: lower is bigger and darker, higher is smaller and brighter.', format: (v) => signed(v) },

  // Melody
  intonation: { key: 'intonation', label: 'Melody', module: 'melody', min: 0, max: 2, step: 0.01, snap: 0.05, editScale: 100, hint: 'How much the pitch moves: 0% is a flat monotone, 100% natural, 200% very expressive.', format: percent },
  ending: { key: 'ending', label: 'Endings', module: 'melody', min: -6, max: 6, step: 0.1, snap: 0.25, bipolar: true, hint: 'Bends the end of each phrase: up sounds like a question, down sounds final and assured.', format: (v) => `${signed(v)} st` },
  vibrato: { key: 'vibrato', label: 'Vibrato', module: 'melody', min: 0, max: 100, step: 1, hint: 'Regular pitch wobble, in cents.', format: (v) => `${Math.round(v)}¢` },
  vibratoRate: { key: 'vibratoRate', needs: 'vibrato', label: 'Vib. rate', module: 'melody', min: 3, max: 9, step: 0.1, hint: 'How fast the vibrato wobbles.', format: (v) => `${v.toFixed(1)} Hz` },
  tremor: { key: 'tremor', label: 'Tremor', module: 'melody', ...amount, hint: 'Irregular shake in pitch and loudness: nervous, emotional or elderly.' },
  tune: { key: 'tune', label: 'Auto-tune', module: 'melody', ...amount, hint: 'Pulls the pitch onto the notes of the chosen key and scale.' },
  tuneGlide: { key: 'tuneGlide', needs: 'tune', label: 'Glide', module: 'melody', min: 0, max: 400, step: 5, hint: 'How quickly auto-tune moves between notes: 0 ms is the hard, robotic effect.', format: (v) => `${Math.round(v)} ms` },
  tuneKey: { key: 'tuneKey', needs: 'tune', label: 'Key', module: 'melody', min: 0, max: 11, step: 1, options: TUNE_KEYS.map((label, value) => ({ value, label })), hint: 'The home note of the auto-tune scale.', format: (v) => TUNE_KEYS[v] ?? '' },
  tuneScale: { key: 'tuneScale', needs: 'tune', label: 'Scale', module: 'melody', min: 0, max: TUNE_SCALES.length - 1, step: 1, options: TUNE_SCALES.map((s, value) => ({ value, label: s.name })), hint: 'Which notes auto-tune is allowed to land on.', format: (v) => TUNE_SCALES[v]?.name ?? '' },

  // Delivery
  speed: { key: 'speed', label: 'Speed', module: 'delivery', min: 0.5, max: 2, step: 0.01, snap: 0.03, hint: 'Speaking rate, without changing pitch.', format: (v) => `${v.toFixed(2)}×` },
  pauses: { key: 'pauses', label: 'Pauses', module: 'delivery', min: 0.25, max: 3, step: 0.05, snap: 0.08, editScale: 100, hint: 'Length of the gaps between phrases: shorter is punchier, longer is more deliberate.', format: percent },
  vowels: { key: 'vowels', label: 'Drawl', module: 'delivery', min: 0.6, max: 2, step: 0.01, snap: 0.04, editScale: 100, hint: 'Stretches or clips the vowels only, leaving consonants crisp: a slow drawl or a clipped, hurried delivery.', format: percent },
  emphasis: { key: 'emphasis', label: 'Emphasis', module: 'delivery', min: 0, max: 2, step: 0.01, snap: 0.05, editScale: 100, hint: 'How much louder the stressed words are: 0% evens everything out, 200% exaggerates the stress.', format: percent },
  articulation: { key: 'articulation', label: 'Diction', module: 'delivery', min: -8, max: 8, step: 0.5, snap: 0.5, bipolar: true, hint: 'Level of consonants (s, t, k, f…): up for crisp diction, down for a softer, mumbled delivery.', format: (v) => `${signed(v)} dB` },

  // Texture
  breath: { key: 'breath', label: 'Breath', module: 'texture', ...amount, hint: 'Adds airy noise under the voice.' },
  whisper: { key: 'whisper', label: 'Whisper', module: 'texture', ...amount, hint: 'Replaces the voiced buzz with noise shaped like your voice: 100% is a full whisper.' },
  rasp: { key: 'rasp', label: 'Rasp', module: 'texture', ...amount, hint: 'Roughens the voice with unsteady pitch pulses: hoarse or gravelly.' },
  growl: { key: 'growl', label: 'Growl', module: 'texture', ...amount, hint: 'Adds a low rattle an octave below the voice: vocal fry through to monster.' },
  effort: { key: 'effort', label: 'Effort', module: 'texture', min: -1, max: 1, step: 0.01, snap: 0.04, bipolar: true, editScale: 100, hint: 'Vocal effort: down is soft and relaxed, up is pressed and projected. Unlike an EQ it leaves "s" sounds alone.', format: (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%` },

  // Layers
  double: { key: 'double', label: 'Double', module: 'layers', ...amount, hint: 'Adds two slightly different copies of the voice for a thicker, wider sound.' },
  doubleDetune: { key: 'doubleDetune', needs: 'double', label: 'Detune', module: 'layers', min: 0, max: 50, step: 1, hint: 'How far the doubles are tuned away from the main voice, in cents.', format: (v) => `${Math.round(v)}¢` },
  width: { key: 'width', needs: 'double', label: 'Width', module: 'layers', ...amount, hint: 'How far left and right the doubles sit.' },
  harmony: { key: 'harmony', label: 'Harmony', module: 'layers', ...amount, hint: 'Adds a second voice at a fixed musical interval.' },
  harmonyInterval: {
    key: 'harmonyInterval',
    needs: 'harmony',
    label: 'Interval',
    module: 'layers',
    min: -12,
    max: 12,
    step: 1,
    options: Object.keys(INTERVAL_NAMES).map(Number).sort((a, b) => a - b).map((value) => ({ value, label: INTERVAL_NAMES[value] })),
    hint: 'The interval of the harmony voice.',
    format: (v) => INTERVAL_NAMES[v] ?? `${signed(v, 0)} st`,
  },

  // Tone
  lowCut: { key: 'lowCut', label: 'Low cut', module: 'tone', min: LOW_CUT_OFF, max: 1000, step: 1, scale: 'log', hint: 'Removes everything below this frequency: rumble, boom, or most of the body for a thin radio sound.', format: (v) => (v <= LOW_CUT_OFF ? 'Off' : hz(v)) },
  highCut: { key: 'highCut', label: 'High cut', module: 'tone', min: 1000, max: HIGH_CUT_OFF, step: 10, scale: 'log', hint: 'Removes everything above this frequency: hiss, or most of the clarity for a muffled sound.', format: (v) => (v >= HIGH_CUT_OFF ? 'Off' : hz(v)) },
  deEss: { key: 'deEss', label: 'De-ess', module: 'tone', min: 0, max: 12, step: 0.5, hint: 'Turns down the hiss of harsh "s" and "sh" sounds by up to this much, without dulling the rest.', format: (v) => (v > 0 ? `−${v.toFixed(1)} dB` : 'Off') },

  // Colour & dynamics
  clean: { key: 'clean', label: 'Clean', module: 'colour', ...amount, hint: 'Turns down room noise and hiss in the gaps between words, so compression and brightening do not drag it up.' },
  compress: { key: 'compress', label: 'Compress', module: 'colour', ...amount, hint: 'Evens out loud and soft parts for a broadcast sound.' },
  drive: { key: 'drive', label: 'Drive', module: 'colour', ...amount, hint: 'Warm saturation through to gritty distortion.' },
  crush: { key: 'crush', label: 'Lo-fi', module: 'colour', ...amount, hint: 'Crunchy digital degradation, like an old game console or a cheap toy.' },
  robot: { key: 'robot', label: 'Robot', module: 'colour', ...amount, hint: 'Metallic ring-modulation, the classic sci-fi robot voice.' },
  robotFreq: { key: 'robotFreq', needs: 'robot', label: 'Robot tone', module: 'colour', min: 20, max: 1000, step: 1, scale: 'log', hint: 'Low values buzz and flutter, high values clang.', format: hz },

  // Space
  reverb: { key: 'reverb', label: 'Reverb', module: 'space', ...amount, hint: 'How much room sound is mixed in.' },
  room: { key: 'room', needs: 'reverb', label: 'Room', module: 'space', ...amount, hint: 'Size of the reverb space, from a booth to a cathedral.' },
  echo: { key: 'echo', label: 'Echo', module: 'space', ...amount, hint: 'Level of the repeating echo.' },
  echoTime: { key: 'echoTime', needs: 'echo', label: 'Echo time', module: 'space', min: 50, max: 1000, step: 5, scale: 'log', hint: 'Gap between echoes: short for a slap, long for a canyon.', format: (v) => `${Math.round(v)} ms` },
  echoFeedback: { key: 'echoFeedback', needs: 'echo', label: 'Repeats', module: 'space', min: 0, max: 0.75, step: 0.01, editScale: 100, hint: 'How many times the echo repeats before it dies away.', format: percent },

  // Output
  output: { key: 'output', label: 'Output', module: 'output', min: -24, max: 12, step: 0.5, snap: 0.5, bipolar: true, hint: 'Final volume.', format: (v) => `${signed(v)} dB` },
};

export const SCALAR_KEYS = Object.keys(PARAMS) as ScalarKey[];

export interface ModuleSpec {
  id: ModuleId;
  title: string;
  subtitle: string;
  keys: ScalarKey[];
  /** The module also owns the 10 EQ band gains. */
  eq?: boolean;
}

export const MODULES: ModuleSpec[] = (
  [
    ['shape', 'Voice shape', 'How high and how big the voice sounds.'],
    ['melody', 'Melody', 'How the pitch moves while speaking.'],
    ['delivery', 'Delivery', 'Pace, pauses, stress and diction.'],
    ['texture', 'Texture', 'The grain of the voice itself.'],
    ['layers', 'Layers', 'Extra voices alongside the main one.'],
    ['tone', 'Tone', 'Equalizer and filters.'],
    ['colour', 'Colour & dynamics', 'Clean-up, punch and character effects.'],
    ['space', 'Space', 'Rooms and echoes.'],
    ['output', 'Output', 'Final level.'],
  ] as [ModuleId, string, string][]
).map(([id, title, subtitle]) => ({ id, title, subtitle, keys: SCALAR_KEYS.filter((k) => PARAMS[k].module === id), eq: id === 'tone' }));

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function sanitizeValue(spec: ParamSpec, v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  const clamped = clamp(v, spec.min, spec.max);
  return spec.options ? Math.round(clamped) : clamped;
}

export function sanitizeSettings(input: Partial<TuningSettings> | null | undefined): TuningSettings {
  const result = { ...DEFAULT_SETTINGS, eq: [...DEFAULT_SETTINGS.eq] };
  if (!input) return result;
  for (const key of SCALAR_KEYS) result[key] = sanitizeValue(PARAMS[key], input[key], DEFAULT_SETTINGS[key]);
  result.eq = EQ_FREQUENCIES.map((_, i) => {
    const v = input.eq?.[i];
    return typeof v === 'number' && Number.isFinite(v) ? clamp(v, -EQ_RANGE, EQ_RANGE) : 0;
  });
  return result;
}

export function settingsEqual(a: TuningSettings, b: TuningSettings): boolean {
  for (const key of SCALAR_KEYS) if (Math.abs(a[key] - (b[key] ?? DEFAULT_SETTINGS[key])) > 1e-6) return false;
  return a.eq.every((v, i) => Math.abs(v - (b.eq?.[i] ?? 0)) < 1e-6);
}

// ---------- Modules: changed / reset / bypass ----------

export function moduleChanged(settings: TuningSettings, module: ModuleSpec): boolean {
  return module.keys.some((k) => Math.abs(settings[k] - DEFAULT_SETTINGS[k]) > 1e-6) || (!!module.eq && settings.eq.some((g) => g !== 0));
}

export function resetModule(settings: TuningSettings, module: ModuleSpec): TuningSettings {
  const next = { ...settings };
  for (const key of module.keys) next[key] = DEFAULT_SETTINGS[key];
  if (module.eq) next.eq = [...DEFAULT_SETTINGS.eq];
  return next;
}

/** The settings as heard when some modules are switched off: their parameters fall back to neutral. */
export function maskSettings(settings: TuningSettings, disabled: ReadonlySet<ModuleId>): TuningSettings {
  if (disabled.size === 0) return settings;
  return MODULES.filter((m) => disabled.has(m.id)).reduce(resetModule, settings);
}

/** One entry per control that differs from the natural voice, in module order (EQ counts as one). */
export function changedParams(settings: TuningSettings): { key: ScalarKey | 'eq'; module: ModuleId; label: string; text: string }[] {
  const out: { key: ScalarKey | 'eq'; module: ModuleId; label: string; text: string }[] = [];
  for (const module of MODULES) {
    for (const key of module.keys) {
      const spec = PARAMS[key];
      if (Math.abs(settings[key] - DEFAULT_SETTINGS[key]) <= 1e-6) continue;
      // A dependent control (e.g. echo time) is not a change in itself while its amount is zero.
      if (spec.needs && settings[spec.needs] === DEFAULT_SETTINGS[spec.needs]) continue;
      out.push({ key, module: module.id, label: spec.label, text: spec.format(settings[key]) });
    }
    if (module.eq) {
      const bands = settings.eq.filter((g) => g !== 0).length;
      if (bands > 0) out.push({ key: 'eq', module: module.id, label: 'EQ', text: `${bands} band${bands > 1 ? 's' : ''}` });
    }
  }
  return out;
}

/** Applies a preset: only the sections in its scope if it has one, otherwise the whole voice. */
export function applyPreset(current: TuningSettings, preset: { settings: Partial<TuningSettings>; scope?: string[] | null }): TuningSettings {
  const wanted = sanitizeSettings(preset.settings);
  if (!preset.scope || preset.scope.length === 0) return wanted;
  const next = { ...current };
  for (const module of MODULES.filter((m) => preset.scope!.includes(m.id))) {
    for (const key of module.keys) next[key] = wanted[key];
    if (module.eq) next.eq = [...wanted.eq];
  }
  return next;
}

/** True if `current` already has everything the preset would set. */
export function presetActive(current: TuningSettings, preset: { settings: Partial<TuningSettings>; scope?: string[] | null }): boolean {
  return settingsEqual(current, applyPreset(current, preset));
}

// ---------- Morphing ----------

/**
 * Blend of two settings (t = 0 gives `a`, 1 gives `b`). Frequencies and times blend on a log scale;
 * discrete choices switch halfway.
 */
export function mixSettings(a: TuningSettings, b: TuningSettings, t: number): TuningSettings {
  t = clamp(t, 0, 1);
  // The ends are the two versions exactly, dependent controls included, so each reads as itself.
  if (t === 0) return { ...a, eq: [...a.eq] };
  if (t === 1) return { ...b, eq: [...b.eq] };
  const out = { ...a, eq: a.eq.map((g, i) => roundTo(g + (b.eq[i] - g) * t, 0.5)) };
  for (const key of SCALAR_KEYS) {
    const spec = PARAMS[key];
    // A dependent control (echo time, harmony interval…) means nothing on a side whose amount is zero:
    // take it from the side that uses it instead of sweeping it audibly.
    const aUses = !spec.needs || a[spec.needs] !== DEFAULT_SETTINGS[spec.needs];
    const bUses = !spec.needs || b[spec.needs] !== DEFAULT_SETTINGS[spec.needs];
    if (aUses !== bUses) out[key] = aUses ? a[key] : b[key];
    else if (spec.options) out[key] = t < 0.5 ? a[key] : b[key];
    else if (spec.scale === 'log') out[key] = roundTo(a[key] * Math.pow(b[key] / a[key], t), spec.step);
    else out[key] = roundTo(a[key] + (b[key] - a[key]) * t, spec.step);
    out[key] = clamp(out[key], spec.min, spec.max);
  }
  return out;
}

/**
 * Scales a whole tuning: 0 is the natural voice, 1 is `settings` as they are, and values above 1
 * exaggerate (each control stops at the end of its range). Discrete choices and dependent controls
 * are kept, except at 0, where nothing of them could be heard: that is the natural voice exactly.
 */
export function scaleSettings(settings: TuningSettings, amount: number): TuningSettings {
  amount = clamp(amount, 0, 2);
  if (amount === 0) return { ...DEFAULT_SETTINGS, eq: [...DEFAULT_SETTINGS.eq] };
  const out = { ...settings, eq: settings.eq.map((g) => clamp(roundTo(g * amount, 0.5), -EQ_RANGE, EQ_RANGE)) };
  for (const key of SCALAR_KEYS) {
    const spec = PARAMS[key];
    const base = DEFAULT_SETTINGS[key];
    if (spec.options || spec.needs) continue;
    const v = spec.scale === 'log' ? base * Math.pow(settings[key] / base, amount) : base + (settings[key] - base) * amount;
    out[key] = clamp(roundTo(v, spec.step), spec.min, spec.max);
  }
  return out;
}

const roundTo = (v: number, step: number) => Number((Math.round(v / step) * step).toFixed(6));

/** Applies a voice match (pitch + EQ correction from the server) on top of the user's tuning. */
export function withMatch(settings: TuningSettings, match: VoiceMatch | null | undefined, applyTuning = true): TuningSettings {
  const base = applyTuning ? settings : DEFAULT_SETTINGS;
  if (!match) return base;
  return {
    ...base,
    pitch: clamp(base.pitch + match.pitchSemitones, -18, 18),
    eq: base.eq.map((g, i) => clamp(g + (match.eq[i] ?? 0), -18, 18)),
  };
}

/** A tasteful random voice: moderate pitch/timbre moves, a gentle EQ shape and the odd special effect. */
export function randomSettings(random: () => number = Math.random): TuningSettings {
  const r = (min: number, max: number) => min + (max - min) * random();
  const maybe = (chance: number, min: number, max: number, step = 0.01) => (random() < chance ? roundTo(r(min, max), step) : 0);
  const pitch = roundTo(r(-7, 7), 0.5);
  return sanitizeSettings({
    pitch,
    formant: roundTo(clamp(pitch * 0.4 + r(-2, 2), -6, 6), 0.1),
    speed: roundTo(r(0.85, 1.2), 0.01),
    pauses: roundTo(r(0.6, 1.4), 0.05),
    emphasis: roundTo(r(0.6, 1.5), 0.05),
    effort: maybe(0.3, -0.6, 0.6),
    intonation: roundTo(r(0.5, 1.6), 0.05),
    vibrato: maybe(0.2, 5, 40, 1),
    tremor: maybe(0.15, 0.1, 0.5),
    breath: maybe(0.25, 0.1, 0.5),
    whisper: maybe(0.1, 0.2, 0.7),
    rasp: maybe(0.2, 0.1, 0.6),
    growl: maybe(0.12, 0.1, 0.5),
    double: maybe(0.2, 0.2, 0.7),
    harmony: maybe(0.08, 0.2, 0.5),
    eq: EQ_FREQUENCIES.map((_, i) => roundTo(r(-4, 4) * Math.sin(((i + 1) / 10) * Math.PI), 0.5)),
    drive: maybe(0.2, 0.05, 0.4),
    compress: roundTo(r(0, 0.6), 0.01),
    reverb: maybe(0.5, 0.05, 0.35),
    room: roundTo(r(0.1, 0.9), 0.01),
    echo: maybe(0.12, 0.1, 0.3),
  });
}

export const semitonesToRatio = (st: number) => Math.pow(2, st / 12);
export const dbToGain = (db: number) => Math.pow(10, db / 20);

/**
 * The part of the settings that the voice-shifter worklet (grain engine and post effects) implements,
 * in the engine's units. The rest is applied by the Web Audio chain.
 */
export function toShifterParams(s: TuningSettings): ShifterParams {
  return {
    pitch: semitonesToRatio(s.pitch),
    formant: semitonesToRatio(s.formant),
    speed: s.speed,
    intonation: s.intonation,
    vibratoCents: s.vibrato,
    vibratoRate: s.vibratoRate,
    breath: s.breath,
    tremor: s.tremor,
    tune: s.tune,
    tuneGlideMs: s.tuneGlide,
    tuneKey: s.tuneKey,
    tuneScale: s.tuneScale,
    pauses: s.pauses,
    vowels: s.vowels,
    emphasis: s.emphasis,
    endingSemitones: s.ending,
    articulationDb: s.articulation,
    effort: s.effort,
    whisper: s.whisper,
    rasp: s.rasp,
    growl: s.growl,
    double: s.double,
    doubleDetuneCents: s.doubleDetune,
    width: s.width,
    harmony: s.harmony,
    harmonyInterval: s.harmonyInterval,
    clean: s.clean,
    deEssDb: s.deEss,
    robot: s.robot,
    robotFreq: s.robotFreq,
    crush: s.crush,
  };
}


// ---------- Frequency response (matches the Web Audio biquads in chain.ts) ----------

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

function addResponseDb(out: Float32Array, c: Biquad, frequencies: ArrayLike<number>, sampleRate: number): void {
  for (let i = 0; i < frequencies.length; i++) {
    const w = (2 * Math.PI * Math.min(frequencies[i], sampleRate / 2)) / sampleRate;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = c.b0 + c.b1 * c1 + c.b2 * c2, ni = -(c.b1 * s1 + c.b2 * s2);
    const dr = c.a0 + c.a1 * c1 + c.a2 * c2, di = -(c.a1 * s1 + c.a2 * s2);
    out[i] += 10 * Math.log10(Math.max(1e-12, (nr * nr + ni * ni) / (dr * dr + di * di)));
  }
}

/**
 * The low and high cuts are 4th-order Butterworth filters (24 dB/octave): two cascaded biquads with
 * these Q values. Note that Web Audio's lowpass/highpass nodes take Q in dB: use `20 * log10(q)`.
 */
export const CUT_STAGE_Q = [0.5411961, 1.3065630] as const;

function cutBiquad(type: 'highpass' | 'lowpass', frequency: number, q: number, sampleRate: number): Biquad {
  const w0 = (2 * Math.PI * frequency) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const cos = Math.cos(w0);
  return type === 'highpass'
    ? { b0: (1 + cos) / 2, b1: -(1 + cos), b2: (1 + cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha }
    : { b0: (1 - cos) / 2, b1: 1 - cos, b2: (1 - cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
}

/** Highest frequency a filter may be tuned to at this sample rate. */
export const maxFilterFrequency = (sampleRate: number) => sampleRate * 0.45;

/**
 * Magnitude response (dB) of the tone section: the peaking EQ cascade plus the optional low and high
 * cut filters, using the same RBJ biquad formulas as Web Audio.
 */
export function eqResponseDb(gains: number[], frequencies: ArrayLike<number>, sampleRate = 48000, cuts?: { lowCut: number; highCut: number }): Float32Array {
  const out = new Float32Array(frequencies.length);
  EQ_FREQUENCIES.forEach((f0, band) => {
    const gain = gains[band] ?? 0;
    if (Math.abs(gain) < 1e-6) return;
    const A = Math.pow(10, gain / 40);
    const w0 = (2 * Math.PI * Math.min(f0, maxFilterFrequency(sampleRate))) / sampleRate;
    const alpha = Math.sin(w0) / (2 * EQ_Q);
    const cos = Math.cos(w0);
    addResponseDb(out, { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A }, frequencies, sampleRate);
  });
  // The cut filters stay in circuit at their end stops (20 Hz / 20 kHz), where they are inaudible,
  // so moving off "Off" never switches a filter in with a click.
  if (cuts) {
    const low = clamp(cuts.lowCut, LOW_CUT_OFF, maxFilterFrequency(sampleRate));
    const high = clamp(cuts.highCut, LOW_CUT_OFF, Math.min(HIGH_CUT_OFF, maxFilterFrequency(sampleRate)));
    for (const q of CUT_STAGE_Q) addResponseDb(out, cutBiquad('highpass', low, q, sampleRate), frequencies, sampleRate);
    for (const q of CUT_STAGE_Q) addResponseDb(out, cutBiquad('lowpass', high, q, sampleRate), frequencies, sampleRate);
  }
  return out;
}

// ---------- Readouts ----------

const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function noteName(hzValue: number): string {
  if (!(hzValue > 0)) return '–';
  const midi = Math.round(69 + 12 * Math.log2(hzValue / 440));
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}
