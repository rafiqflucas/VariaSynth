import type { TuningSettings, VoiceMatch } from '../api/types';

/** Centre frequencies of the 10-band graphic EQ. Must match EqBands in the C# core. */
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_Q = 1.41;
export const EQ_RANGE = 12;

export const DEFAULT_SETTINGS: TuningSettings = {
  pitch: 0,
  formant: 0,
  speed: 1,
  intonation: 1,
  vibrato: 0,
  breath: 0,
  eq: EQ_FREQUENCIES.map(() => 0),
  drive: 0,
  compress: 0,
  reverb: 0,
  room: 0.4,
  output: 0,
};

export type ScalarKey = Exclude<keyof TuningSettings, 'eq'>;

export interface ParamSpec {
  key: ScalarKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Values within this distance of the default snap to it while dragging. */
  snap?: number;
  bipolar?: boolean;
  hint: string;
  format: (v: number) => string;
}

const signed = (v: number, digits = 1) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;
const percent = (v: number) => `${Math.round(v * 100)}%`;

export const PARAMS: Record<ScalarKey, ParamSpec> = {
  pitch: { key: 'pitch', label: 'Pitch', min: -12, max: 12, step: 0.1, snap: 0.25, bipolar: true, hint: 'Raise or lower the voice, in semitones.', format: (v) => `${signed(v)} st` },
  formant: { key: 'formant', label: 'Timbre', min: -6, max: 6, step: 0.1, snap: 0.2, bipolar: true, hint: 'Vocal-tract size: lower is bigger and darker, higher is smaller and brighter.', format: (v) => signed(v) },
  speed: { key: 'speed', label: 'Speed', min: 0.5, max: 2, step: 0.01, snap: 0.03, hint: 'Speaking rate, without changing pitch.', format: (v) => `${v.toFixed(2)}×` },
  intonation: { key: 'intonation', label: 'Melody', min: 0, max: 2, step: 0.01, snap: 0.05, hint: 'How much the pitch moves: 0% is a flat monotone, 100% natural, 200% very expressive.', format: percent },
  vibrato: { key: 'vibrato', label: 'Vibrato', min: 0, max: 100, step: 1, hint: 'Pitch wobble depth, in cents.', format: (v) => `${Math.round(v)}¢` },
  breath: { key: 'breath', label: 'Breath', min: 0, max: 1, step: 0.01, hint: 'Adds airy, breathy noise under the voice.', format: percent },
  drive: { key: 'drive', label: 'Drive', min: 0, max: 1, step: 0.01, hint: 'Warm saturation through to gritty distortion.', format: percent },
  compress: { key: 'compress', label: 'Compress', min: 0, max: 1, step: 0.01, hint: 'Evens out loud and soft parts for a broadcast sound.', format: percent },
  reverb: { key: 'reverb', label: 'Reverb', min: 0, max: 1, step: 0.01, hint: 'How much room sound is mixed in.', format: percent },
  room: { key: 'room', label: 'Room', min: 0, max: 1, step: 0.01, hint: 'Size of the reverb space, from a booth to a cathedral.', format: percent },
  output: { key: 'output', label: 'Output', min: -24, max: 12, step: 0.5, snap: 0.5, bipolar: true, hint: 'Final volume.', format: (v) => `${signed(v)} dB` },
};

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function sanitizeSettings(input: Partial<TuningSettings> | null | undefined): TuningSettings {
  const result = { ...DEFAULT_SETTINGS, eq: [...DEFAULT_SETTINGS.eq] };
  if (!input) return result;
  for (const spec of Object.values(PARAMS)) {
    const v = input[spec.key];
    if (typeof v === 'number' && Number.isFinite(v)) result[spec.key] = clamp(v, spec.min, spec.max);
  }
  result.eq = EQ_FREQUENCIES.map((_, i) => {
    const v = input.eq?.[i];
    return typeof v === 'number' && Number.isFinite(v) ? clamp(v, -EQ_RANGE, EQ_RANGE) : 0;
  });
  return result;
}

export function settingsEqual(a: TuningSettings, b: TuningSettings): boolean {
  for (const key of Object.keys(PARAMS) as ScalarKey[]) if (Math.abs(a[key] - b[key]) > 1e-9) return false;
  return a.eq.every((v, i) => Math.abs(v - (b.eq[i] ?? 0)) < 1e-9);
}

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

/** A tasteful random voice: moderate pitch/timbre moves and a gentle EQ shape. */
export function randomSettings(random: () => number = Math.random): TuningSettings {
  const r = (min: number, max: number) => min + (max - min) * random();
  const round = (v: number, step: number) => Math.round(v / step) * step;
  const pitch = round(r(-7, 7), 0.5);
  return sanitizeSettings({
    pitch,
    formant: round(clamp(pitch * 0.4 + r(-2, 2), -6, 6), 0.1),
    speed: round(r(0.85, 1.2), 0.01),
    intonation: round(r(0.5, 1.6), 0.05),
    vibrato: random() < 0.25 ? round(r(5, 40), 1) : 0,
    breath: random() < 0.25 ? round(r(0.1, 0.5), 0.01) : 0,
    eq: EQ_FREQUENCIES.map((_, i) => round(r(-4, 4) * Math.sin(((i + 1) / 10) * Math.PI), 0.5)),
    drive: random() < 0.2 ? round(r(0.05, 0.4), 0.01) : 0,
    compress: round(r(0, 0.6), 0.01),
    reverb: random() < 0.5 ? round(r(0.05, 0.35), 0.01) : 0,
    room: round(r(0.1, 0.9), 0.01),
    output: 0,
  });
}

export const semitonesToRatio = (st: number) => Math.pow(2, st / 12);
export const dbToGain = (db: number) => Math.pow(10, db / 20);

/** Magnitude response (dB) of the peaking EQ cascade, using the same RBJ biquads as Web Audio. */
export function eqResponseDb(gains: number[], frequencies: ArrayLike<number>, sampleRate = 48000): Float32Array {
  const out = new Float32Array(frequencies.length);
  EQ_FREQUENCIES.forEach((f0, band) => {
    const gain = gains[band] ?? 0;
    if (Math.abs(gain) < 1e-6 || f0 >= sampleRate / 2) return;
    const A = Math.pow(10, gain / 40);
    const w0 = (2 * Math.PI * f0) / sampleRate;
    const alpha = Math.sin(w0) / (2 * EQ_Q);
    const cos = Math.cos(w0);
    const b0 = 1 + alpha * A, b1 = -2 * cos, b2 = 1 - alpha * A;
    const a0 = 1 + alpha / A, a1 = -2 * cos, a2 = 1 - alpha / A;
    for (let i = 0; i < frequencies.length; i++) {
      const w = (2 * Math.PI * frequencies[i]) / sampleRate;
      const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
      const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
      const dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
      const mag2 = (nr * nr + ni * ni) / (dr * dr + di * di);
      out[i] += 10 * Math.log10(mag2);
    }
  });
  return out;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}
