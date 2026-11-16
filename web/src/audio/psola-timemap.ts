import { annotateMarks } from './marks';
import type { ShifterSource } from './psola';

/** The drawl factor is blended in over this much speech either side of a mark. */
const VOWEL_SMOOTH_SECONDS = 0.015;
/** A vowel keeps its recorded length this long after its onset, so bursts and attacks are not smeared. */
const ONSET_GUARD_SECONDS = 0.03;

/**
 * A place in the map, filled in by `TimeMap.atWarp` and `TimeMap.atSource`. Positions travel in this
 * object rather than as arguments and return values: the engine asks once per grain, on the audio
 * thread, and a float passed to a function that the JIT does not inline is boxed on the heap.
 */
export class MapCursor {
  /** Warped time (input of `atWarp`). */
  warp = 0;
  /** Source position in samples (input of `atSource`, output of `atWarp`). */
  source = 0;
  /** Segment (mark) index: a hint going in, the answer coming out. */
  segment = 0;
  /** The value being searched for (internal). */
  key = 0;
}

/**
 * The piecewise-linear map between source position and "warped time": the source with its pauses and
 * vowels stretched. The engine advances through warped time at `speed` and looks the read position up
 * here, and the length of a render is read off the same map, so the two can never disagree.
 *
 * Segment k is the stretch of source nearest to mark k (its edges lie halfway to the neighbouring
 * marks); every segment has one stretch factor.
 */
export class TimeMap {
  /** Number of segments (one per mark). */
  readonly count: number;
  /** Source length in samples. */
  readonly length: number;
  /** Segment edges in source samples; count + 1 entries, from 0 to `length`. */
  readonly bounds: Float64Array;
  /** Warped time at each segment edge. */
  readonly warp: Float64Array;
  pauses = 1;
  vowels = 1;

  /** How much longer than recorded each segment plays, before `speed` (one value per mark). */
  readonly stretch: Float64Array;
  private readonly pauseWeight: Float32Array;
  private readonly vowelWeight: Float32Array;
  private readonly scratch = new MapCursor();

  constructor(source: ShifterSource) {
    const { positions, voiced } = source;
    const marks = Math.min(positions.length, source.periods.length, voiced.length);
    const n = Math.max(1, marks);
    const len = source.samples.length;
    this.count = n;
    this.length = len;
    this.bounds = new Float64Array(n + 1);
    this.warp = new Float64Array(n + 1);
    this.stretch = new Float64Array(n).fill(1);
    this.pauseWeight = marks > 0 ? annotateMarks(source).pauseWeight : new Float32Array(n);
    this.vowelWeight = new Float32Array(n);

    for (let k = 1; k < n; k++) {
      const mid = (positions[k - 1] + positions[k]) / 2;
      this.bounds[k] = Math.min(len, Math.max(this.bounds[k - 1], mid));
    }
    this.bounds[n] = len;
    if (marks > 0) this.fillVowelWeight(source, marks);
    this.build(1, 1);
  }

  /** Total warped length in samples. */
  get total(): number {
    return this.warp[this.count];
  }

  /** How much of the drawl each mark takes: 1 inside vowels, 0 for consonants, pauses and vowel onsets. */
  private fillVowelWeight(source: ShifterSource, n: number): void {
    const { positions, voiced } = source;
    const out = this.vowelWeight;
    const radius = VOWEL_SMOOTH_SECONDS * source.sampleRate;
    const guard = ONSET_GUARD_SECONDS * source.sampleRate;
    const prefix = new Float64Array(n + 1);
    for (let k = 0; k < n; k++) prefix[k + 1] = prefix[k] + (voiced[k] ? 1 : 0);
    let lo = 0;
    let hi = 0;
    let onset = 0;
    for (let k = 0; k < n; k++) {
      if (!voiced[k]) continue;
      if (k === 0 || !voiced[k - 1]) onset = positions[k];
      if (positions[k] - onset < guard) continue;
      while (positions[k] - positions[lo] > radius) lo++;
      if (hi < k) hi = k;
      while (hi + 1 < n && positions[hi + 1] - positions[k] <= radius) hi++;
      out[k] = (prefix[hi + 1] - prefix[lo]) / (hi + 1 - lo);
    }
  }

  /** Recomputes the map for new pause and vowel factors. */
  build(pauses: number, vowels: number): void {
    this.pauses = pauses;
    this.vowels = vowels;
    const { bounds, warp, stretch, pauseWeight, vowelWeight } = this;
    for (let k = 0; k < this.count; k++) {
      const pw = pauseWeight[k];
      const vw = vowelWeight[k];
      let s = 1;
      if (pw > 0 && pauses !== 1) s = pw >= 1 ? pauses : Math.pow(pauses, pw);
      if (vw > 0 && vowels !== 1) s *= vw >= 1 ? vowels : Math.pow(vowels, vw);
      stretch[k] = s;
      warp[k + 1] = warp[k] + (bounds[k + 1] - bounds[k]) * s;
    }
  }

  /** Finds the segment holding `cursor.warp` (starting from the hint in `cursor.segment`) and the source position there. */
  atWarp(cursor: MapCursor): void {
    const w = cursor.warp;
    cursor.key = w;
    const k = locate(this.warp, this.count, cursor);
    const pos = this.bounds[k] + (w - this.warp[k]) / this.stretch[k];
    cursor.source = pos < this.bounds[k] ? this.bounds[k] : pos > this.bounds[k + 1] ? this.bounds[k + 1] : pos;
  }

  /** Finds the segment holding `cursor.source`: the index of the mark nearest to it. */
  atSource(cursor: MapCursor): void {
    cursor.key = cursor.source;
    locate(this.bounds, this.count, cursor);
  }

  /** How much longer than recorded segment `k` plays, before `speed`. */
  stretchAt(k: number): number {
    return this.stretch[k];
  }

  /** Warped time of source position `pos`. */
  toWarp(pos: number): number {
    const p = pos > 0 ? Math.min(pos, this.length) : 0;
    this.scratch.segment = 0;
    this.scratch.key = p;
    const k = locate(this.bounds, this.count, this.scratch);
    return this.warp[k] + (p - this.bounds[k]) * this.stretch[k];
  }
}

/**
 * Largest k in [0, count) with edges[k] <= cursor.key (0 when the key lies before the first edge),
 * searched from the hint in `cursor.segment` (playback moves forward a mark or two at a time, which
 * makes it O(1)) and left there.
 */
function locate(edges: Float64Array, count: number, cursor: MapCursor): number {
  const value = cursor.key;
  let k = cursor.segment >= 0 && cursor.segment < count ? cursor.segment : 0;
  if (edges[k] <= value) {
    for (let step = 0; step < 8; step++) {
      if (k + 1 >= count || edges[k + 1] > value) return (cursor.segment = k);
      k++;
    }
  }
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (edges[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return (cursor.segment = lo);
}

const estimateMaps = new WeakMap<Int32Array, { samples: Float32Array; map: TimeMap }>();

/** A map kept per source for length estimates, which run on every settings change. */
export function sharedTimeMap(source: ShifterSource, pauses: number, vowels: number): TimeMap {
  let entry = estimateMaps.get(source.positions);
  if (!entry || entry.samples !== source.samples) {
    entry = { samples: source.samples, map: new TimeMap(source) };
    estimateMaps.set(source.positions, entry);
  }
  if (entry.map.pauses !== pauses || entry.map.vowels !== vowels) entry.map.build(pauses, vowels);
  return entry.map;
}
