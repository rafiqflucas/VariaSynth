import type { ShifterSource } from './psola';

/**
 * What the grain engine knows about each pitch mark beyond its position: whether it is a pause,
 * a consonant or a vowel, how loud it is, and where it sits in its phrase. Computed once per clip
 * in the browser, so the rules built on it (pauses, emphasis, endings, gate…) also apply to any
 * clip the voice speaks later.
 */
export const MARK_PAUSE = 0;
export const MARK_CONSONANT = 1;
export const MARK_VOWEL = 2;

export interface MarkInfo {
  /** Per mark: MARK_PAUSE, MARK_CONSONANT (unvoiced speech) or MARK_VOWEL (voiced). */
  kind: Uint8Array;
  /** Per mark: level in dBFS (RMS over about ± one period). */
  levelDb: Float32Array;
  /** Per mark: 1 in the core of a pause, falling to 0 across the guard at its edges, 0 in speech. */
  pauseWeight: Float32Array;
  /** Per mark: seconds of source time until the last voiced mark of its phrase (0 after it). */
  toPhraseEnd: Float32Array;
  /** Level of loud speech in the clip (dBFS). */
  referenceDb: number;
  /** Background level between phrases (dBFS). */
  noiseDb: number;
  /** Phrases (speech between pauses) as sample ranges, in order. */
  phrases: { start: number; end: number }[];
}

/** A quiet stretch shorter than this is a stop closure or a breath between syllables, not a pause. */
const MIN_PAUSE_SECONDS = 0.18;
/** The edges of a pause keep their length: they hold the release of the last word and the onset of the next. */
const PAUSE_GUARD_SECONDS = 0.05;
/** Marks outside any phrase report this distance to the phrase end. */
const NO_PHRASE = 1e9;
/**
 * A floor this close to the loud speech is part of the performance (music bed, crowd, heavy room
 * noise), not a gap: without this cap the floor would always sit below "its own level + 8 dB" and
 * every stretch of it would count as a pause.
 */
const MIN_SPEECH_TO_FLOOR_DB = 15;

/**
 * Marks quieter than this are "quiet": pause material and what the gate turns down. It is the rule
 * the server uses to trim recordings (VoiceAnalyzer.FindSpeechBounds), capped for noisy clips.
 */
export function quietThresholdDb(info: Pick<MarkInfo, 'referenceDb' | 'noiseDb'>): number {
  return Math.min(Math.max(info.noiseDb + 8, info.referenceDb - 40), info.referenceDb - MIN_SPEECH_TO_FLOOR_DB);
}

interface Cached {
  samples: Float32Array;
  periods: Float32Array;
  voiced: Uint8Array;
  info: MarkInfo;
}

const cache = new WeakMap<Int32Array, Cached>();

/** Analyses the marks of `source`. Results are cached per source. */
export function annotateMarks(source: ShifterSource): MarkInfo {
  const hit = cache.get(source.positions);
  // Sources derived from one another can share the marks but not the audio.
  if (hit && hit.samples === source.samples && hit.periods === source.periods && hit.voiced === source.voiced) return hit.info;
  const info = annotate(source);
  cache.set(source.positions, { samples: source.samples, periods: source.periods, voiced: source.voiced, info });
  return info;
}

function annotate(source: ShifterSource): MarkInfo {
  const { samples, positions, periods, voiced } = source;
  const sr = source.sampleRate > 0 ? source.sampleRate : 1;
  const len = samples.length;
  const n = Math.min(positions.length, periods.length, voiced.length);

  const levelDb = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const period = periods[k] >= 1 ? Math.min(periods[k], 8192) : 1;
    const from = Math.max(0, Math.floor(positions[k] - period));
    const to = Math.min(len, Math.ceil(positions[k] + period) + 1);
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] * samples[i];
    levelDb[k] = to > from ? Math.max(-120, 10 * Math.log10(sum / (to - from) + 1e-12)) : -120;
  }

  const voicedLevels: number[] = [];
  const unvoicedLevels: number[] = [];
  for (let k = 0; k < n; k++) (voiced[k] ? voicedLevels : unvoicedLevels).push(levelDb[k]);
  const referenceDb = n === 0 ? -120 : percentile(voicedLevels.length > 0 ? voicedLevels : unvoicedLevels, 0.95);
  const noiseDb = unvoicedLevels.length > 0 ? percentile(unvoicedLevels, 0.1) : -80;
  const threshold = quietThresholdDb({ referenceDb, noiseDb });

  // Segment edges: halfway between neighbouring marks, the clip's own ends at the outside.
  const edge = (k: number) => (k <= 0 ? 0 : k >= n ? len : (positions[k - 1] + positions[k]) / 2);

  const kind = new Uint8Array(n);
  const pauseWeight = new Float32Array(n);
  const toPhraseEnd = new Float32Array(n).fill(NO_PHRASE);
  const phrases: { start: number; end: number }[] = [];
  const guard = PAUSE_GUARD_SECONDS * sr;

  /** Closes the stretch of speech marks [first, last]: it is a phrase if anything in it is voiced. */
  const closeSpeech = (first: number, last: number) => {
    let lastVoiced = -1;
    for (let k = last; k >= first; k--) {
      if (voiced[k]) {
        lastVoiced = k;
        break;
      }
    }
    if (lastVoiced < 0) return;
    phrases.push({ start: edge(first), end: edge(last + 1) });
    for (let k = first; k <= last; k++) toPhraseEnd[k] = k < lastVoiced ? Math.max(0, positions[lastVoiced] - positions[k]) / sr : 0;
  };

  let speechStart = 0;
  let k = 0;
  while (k < n) {
    if (voiced[k] || !(levelDb[k] < threshold)) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < n && !voiced[end + 1] && levelDb[end + 1] < threshold) end++;
    const from = edge(k);
    const to = edge(end + 1);
    if (to - from >= MIN_PAUSE_SECONDS * sr) {
      if (k > speechStart) closeSpeech(speechStart, k - 1);
      for (let j = k; j <= end; j++) {
        // Silence at the very start or end of the clip has no word to protect on its outer side.
        const inner = Math.min(k === 0 ? Infinity : positions[j] - from, end === n - 1 ? Infinity : to - positions[j]);
        pauseWeight[j] = Math.max(0, Math.min(1, inner / guard));
      }
      speechStart = end + 1;
    }
    k = end + 1;
  }
  if (speechStart < n) closeSpeech(speechStart, n - 1);

  for (let j = 0; j < n; j++) kind[j] = voiced[j] ? MARK_VOWEL : pauseWeight[j] > 0 ? MARK_PAUSE : MARK_CONSONANT;
  return { kind, levelDb, pauseWeight, toPhraseEnd, referenceDb, noiseDb, phrases };
}

function percentile(values: number[], q: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
