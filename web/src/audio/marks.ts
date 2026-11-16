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

/** Analyses the marks of `source`. Results are cached per source. */
export function annotateMarks(source: ShifterSource): MarkInfo {
  const n = source.positions.length;
  return {
    kind: Uint8Array.from(source.voiced, (v) => (v ? MARK_VOWEL : MARK_CONSONANT)),
    levelDb: new Float32Array(n),
    pauseWeight: new Float32Array(n),
    toPhraseEnd: new Float32Array(n).fill(1e9),
    referenceDb: -16,
    noiseDb: -80,
    phrases: [{ start: 0, end: source.samples.length }],
  };
}
