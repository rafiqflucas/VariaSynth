import { MARK_CONSONANT, MARK_PAUSE, annotateMarks, quietThresholdDb } from './marks';
import type { ShifterSource } from './psola';

/**
 * Per-mark tables in the source domain. Everything the engine decides about a grain beyond "which
 * mark" is looked up here, so it depends on where in the clip the grain reads and never on how
 * playback got there: seeking, looping and exporting all give the same result, and gates and tuning
 * get true look-ahead for free.
 */
export interface SourceTables {
  count: number;
  /** Longest period in the source, in samples. */
  maxPeriod: number;
  /** Pitch of each voiced mark as a MIDI note number (fractional). */
  note: Float32Array;
  /** The same, median-smoothed over about 50 ms: what auto-tune uses to decide which note is meant. */
  noteSmooth: Float32Array;
  /** 0..1: how far into the bend at the end of its phrase a voiced mark is. */
  endWeight: Float32Array;
  /** Smoothed speech level relative to the level of the clip's loud syllables, in dB (<= 0 for most marks). */
  emphasisDb: Float32Array;
  /** 1 for marks that emphasis must never turn up: pauses and near-silence. */
  quiet: Uint8Array;
  /** 0..1: how much of the diction gain a mark takes (1 for audible consonants). */
  articulationWeight: Float32Array;
  /** 0..1: how closed the noise gate is at a mark (1 in quiet gaps). */
  gateWeight: Float32Array;
  /** 0..1: how voiced the neighbourhood of a mark is; fades tone changes in and out at voicing edges. */
  voicedWeight: Float32Array;
}

const TUNE_MEDIAN_SECONDS = 0.05;
const EMPHASIS_WINDOW_SECONDS = 0.15;
const ENDING_SECONDS = 0.35;
const GATE_OPEN_SECONDS = 0.01;
const GATE_HOLD_SECONDS = 0.08;
/** Auto-tune leaves a note only once the pitch is this far (semitones) past the halfway point to the next. */
const TUNE_HYSTERESIS = 0.3;

const noteOf = (hz: number) => 69 + 12 * Math.log2(hz / 440);

export function buildTables(source: ShifterSource, count: number): SourceTables {
  const { positions, periods, voiced } = source;
  const sr = source.sampleRate;
  const n = count;
  const info = annotateMarks(source);
  const quietDb = quietThresholdDb(info);

  let maxPeriod = 16;
  const note = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const period = periods[k] > 16 ? Math.min(periods[k], 4096) : 16;
    if (period > maxPeriod) maxPeriod = period;
    if (voiced[k]) note[k] = noteOf(sr / period);
  }

  const noteSmooth = new Float32Array(n);
  const window = new Float64Array(33);
  const half = (TUNE_MEDIAN_SECONDS / 2) * sr;
  for (let k = 0; k < n; k++) {
    if (!voiced[k]) continue;
    let lo = k;
    let hi = k;
    while (lo > 0 && voiced[lo - 1] && positions[k] - positions[lo - 1] <= half && k - lo < 16) lo--;
    while (hi + 1 < n && voiced[hi + 1] && positions[hi + 1] - positions[k] <= half && hi - k < 16) hi++;
    let m = 0;
    for (let j = lo; j <= hi; j++) {
      const v = note[j];
      let i = m++;
      for (; i > 0 && window[i - 1] > v; i--) window[i] = window[i - 1];
      window[i] = v;
    }
    noteSmooth[k] = m % 2 ? window[m >> 1] : (window[(m >> 1) - 1] + window[m >> 1]) / 2;
  }

  const endWeight = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    if (!voiced[k]) continue;
    const x = Math.max(0, Math.min(1, 1 - info.toPhraseEnd[k] / ENDING_SECONDS));
    endWeight[k] = x * x * (3 - 2 * x);
  }

  // Emphasis: the level of the speech around each mark (power mean over about 150 ms of speech
  // marks), relative to the level of the clip's loud syllables.
  const emphasisDb = new Float32Array(n);
  const quiet = new Uint8Array(n);
  const power = new Float64Array(n + 1);
  const speechCount = new Int32Array(n + 1);
  for (let k = 0; k < n; k++) {
    const speech = info.kind[k] !== MARK_PAUSE;
    power[k + 1] = power[k] + (speech ? Math.pow(10, info.levelDb[k] / 10) : 0);
    speechCount[k + 1] = speechCount[k] + (speech ? 1 : 0);
  }
  const radius = (EMPHASIS_WINDOW_SECONDS / 2) * sr;
  const speechLevels: number[] = [];
  for (let k = 0, lo = 0, hi = 0; k < n; k++) {
    while (positions[k] - positions[lo] > radius) lo++;
    if (hi < k) hi = k;
    while (hi + 1 < n && positions[hi + 1] - positions[k] <= radius) hi++;
    const marks = speechCount[hi + 1] - speechCount[lo];
    emphasisDb[k] = marks > 0 ? 10 * Math.log10((power[hi + 1] - power[lo]) / marks + 1e-12) : info.levelDb[k];
    if (info.kind[k] !== MARK_PAUSE) speechLevels.push(emphasisDb[k]);
  }
  if (speechLevels.length > 0) {
    const sorted = Float32Array.from(speechLevels).sort();
    const loud = sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))];
    for (let k = 0; k < n; k++) {
      emphasisDb[k] -= loud;
      quiet[k] = info.kind[k] === MARK_PAUSE || info.levelDb[k] < loud - 30 ? 1 : 0;
    }
  } else {
    emphasisDb.fill(0);
    quiet.fill(1);
  }

  // Diction: consonants that are clearly audible. Near-silent gaps and stop closures stay out.
  const raw = new Float32Array(n);
  for (let k = 0; k < n; k++) raw[k] = info.kind[k] === MARK_CONSONANT ? Math.max(0, Math.min(1, (info.levelDb[k] - quietDb) / 10)) : 0;
  const articulationWeight = smoothed(raw, 3);

  // Gate: closed on quiet marks, opening just before speech and holding on after it.
  const open = GATE_OPEN_SECONDS * sr;
  const hold = GATE_HOLD_SECONDS * sr;
  let last = -Infinity;
  for (let k = 0; k < n; k++) {
    if (info.levelDb[k] > quietDb) last = positions[k];
    raw[k] = positions[k] - last <= hold ? 0 : 1;
  }
  let next = Infinity;
  for (let k = n - 1; k >= 0; k--) {
    if (info.levelDb[k] > quietDb) next = positions[k];
    if (next - positions[k] <= open) raw[k] = 0;
  }
  // The gain ramps inside the closed stretch: open marks stay fully open, so a word's onset is not shaved.
  const gateWeight = smoothed(raw, 2);
  for (let k = 0; k < n; k++) if (raw[k] === 0) gateWeight[k] = 0;

  for (let k = 0; k < n; k++) raw[k] = voiced[k] ? 1 : 0;
  const voicedWeight = smoothed(raw, 2);

  return { count: n, maxPeriod, note, noteSmooth, endWeight, emphasisDb, quiet, articulationWeight, gateWeight, voicedWeight };
}

/** Moving average over ± `radius` marks. */
function smoothed(values: Float32Array, radius: number): Float32Array {
  const n = values.length;
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const lo = Math.max(0, k - radius);
    const hi = Math.min(n - 1, k + radius);
    let sum = 0;
    for (let j = lo; j <= hi; j++) sum += values[j];
    out[k] = sum / (hi - lo + 1);
  }
  return out;
}

/**
 * Linear gain of every mark from emphasis, diction and the gate. Returns true when the result is
 * unity everywhere (the engine then skips the table).
 */
export function fillGains(t: SourceTables, emphasis: number, articulationDb: number, clean: number, out: Float32Array): boolean {
  if (emphasis === 1 && articulationDb === 0 && clean === 0) {
    out.fill(1);
    return true;
  }
  for (let k = 0; k < t.count; k++) {
    let gainDb = Math.max(-18, Math.min(12, (emphasis - 1) * t.emphasisDb[k]));
    if (gainDb > 0 && t.quiet[k]) gainDb = 0;
    gainDb += articulationDb * t.articulationWeight[k] - 24 * clean * t.gateWeight[k];
    out[k] = Math.pow(10, gainDb / 20);
  }
  return false;
}

export interface TuneSettings {
  /** Reference F0 for intonation scaling (0 = unknown). */
  f0Ref: number;
  intonation: number;
  /** Pitch ratio. */
  pitch: number;
  endingSemitones: number;
  speed: number;
  /** How much longer than recorded each mark's stretch of the clip plays, before `speed` (pauses, drawl). */
  stretch: ArrayLike<number>;
  glideMs: number;
  /** Tonic, 0 = C. */
  key: number;
  /** Pitch classes of the scale relative to the tonic. */
  scale: readonly number[];
  harmonyInterval: number;
}

/**
 * Auto-tune, computed along the clip: for every voiced mark, the correction (semitones) that takes
 * the pitch the engine would otherwise give it onto a note of the scale, and the interval at which
 * a harmony voice above or below that note stays in the scale.
 *
 * The note is chosen from the median-smoothed pitch, with hysteresis, so jitter cannot make it
 * flicker; the correction itself follows the actual pitch through a one-pole whose time constant
 * is the glide, which is what turns hard steps into slides.
 */
export function fillTuning(source: ShifterSource, t: SourceTables, s: TuneSettings, correction: Float32Array, harmony: Float32Array): void {
  const { positions, voiced } = source;
  const allowed = new Uint8Array(12);
  for (const pc of s.scale) allowed[(((Math.round(pc) + s.key) % 12) + 12) % 12] = 1;
  const diatonic = s.scale.length < 12;
  const refNote = s.f0Ref > 0 ? noteOf(s.f0Ref) : 0;
  const shift = 12 * Math.log2(s.pitch);
  // The glide is a time the listener hears: in the source it is shorter where playback is slowed.
  const tau = (s.glideMs / 1000) * source.sampleRate * s.speed;

  let held = 0;
  let corr = 0;
  let interval = s.harmonyInterval;
  let onset = true;
  for (let k = 0; k < t.count; k++) {
    if (!voiced[k]) {
      onset = true;
      correction[k] = 0;
      harmony[k] = s.harmonyInterval;
      continue;
    }
    // The pitch target the engine computes before tuning, as a note number.
    const bend = shift + s.endingSemitones * t.endWeight[k];
    const actual = (s.f0Ref > 0 ? refNote + s.intonation * (t.note[k] - refNote) : t.note[k]) + bend;
    const smooth = (s.f0Ref > 0 ? refNote + s.intonation * (t.noteSmooth[k] - refNote) : t.noteSmooth[k]) + bend;

    const nearest = nearestAllowed(smooth, allowed);
    if (onset || Math.abs(smooth - held) - Math.abs(nearest - held) / 2 > TUNE_HYSTERESIS) held = nearest;
    const wantedInterval = diatonic ? nearestAllowed(held + s.harmonyInterval, allowed) - held : s.harmonyInterval;

    if (onset || tau <= 0) {
      corr = held - actual;
      interval = wantedInterval;
    } else {
      const a = 1 - Math.exp((-(positions[k] - positions[k - 1]) * s.stretch[k]) / tau);
      corr += (held - actual - corr) * a;
      interval += (wantedInterval - interval) * a;
    }
    correction[k] = corr;
    harmony[k] = interval;
    onset = false;
  }
}

/** The allowed note nearest to `note`; candidates wrap across the octave, so a sparse scale still finds its neighbour. */
function nearestAllowed(note: number, allowed: Uint8Array): number {
  let best = note;
  let distance = Infinity;
  for (let pc = 0; pc < 12; pc++) {
    if (!allowed[pc]) continue;
    const candidate = pc + 12 * Math.round((note - pc) / 12);
    const d = Math.abs(note - candidate);
    if (d < distance) {
      distance = d;
      best = candidate;
    }
  }
  return best;
}
