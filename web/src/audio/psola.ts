/**
 * Streaming TD-PSOLA voice shifter.
 *
 * The server supplies analysis epochs ("pitch marks"): voiced marks sit on glottal pulses and carry the
 * local period; unvoiced marks are evenly spaced. Each output grain is a Hann-windowed slice of ±1 period
 * around the analysis mark nearest the current read position, overlap-added at a new spacing:
 *
 *  - pitch:      synthesis marks are spaced by the *target* period, so pulses repeat faster or slower
 *  - formant:    each grain is resampled in time, which scales the spectral envelope (vocal-tract size)
 *  - speed:      the read position advances at `speed` × real time, independent of pitch
 *  - intonation: the target F0 is the median F0 times (f0 / median) ^ intonation
 *
 * Grains are written into a ring buffer up to MAX_HALF_GRAIN samples ahead of the output, so
 * parameters can change continuously while playing. Pure TypeScript: used by the AudioWorklet and tests.
 */

import { NEUTRAL_POST, type PostParams } from './post';

export interface ShifterSource {
  samples: Float32Array;
  sampleRate: number;
  /** Analysis mark positions in samples, ascending. */
  positions: Int32Array;
  /** Local period (grain half-length) at each mark, in samples. */
  periods: Float32Array;
  /** 1 = voiced, 0 = unvoiced. */
  voiced: Uint8Array;
  /** Reference F0 (the recording's median) used by intonation scaling; 0 if unknown. */
  f0Ref: number;
}

export interface ShifterParams extends PostParams {
  /** Pitch ratio (2 = one octave up). */
  pitch: number;
  /** Formant ratio (>1 = smaller, brighter vocal tract). */
  formant: number;
  /** Time ratio (2 = twice as fast). */
  speed: number;
  /** 0 = monotone, 1 = natural, 2 = exaggerated. */
  intonation: number;
  vibratoCents: number;
  /** Vibrato rate in Hz. */
  vibratoRate: number;
  /** 0..1 breathy noise. */
  breath: number;
  /** 0..1 irregular slow modulation of pitch and loudness. */
  tremor: number;
  /** 0..1 strength of pitch quantisation to `tuneKey` / `tuneScale`. */
  tune: number;
  /** Time constant (ms) with which the tuning correction follows note changes; 0 = instant. */
  tuneGlideMs: number;
  /** Pitch class of the scale's tonic, 0 = C .. 11 = B. */
  tuneKey: number;
  /** Index into TUNE_SCALES. */
  tuneScale: number;
  /** Length multiplier for detected pauses (1 = as recorded). */
  pauses: number;
  /** Length multiplier for voiced speech (vowels) only; consonants and pauses keep their length. */
  vowels: number;
  /** Scales the loudness contour around its typical level: 0 = evened out, 1 = natural, 2 = exaggerated. */
  emphasis: number;
  /** Pitch bend in semitones reached at the end of each phrase (positive = rising). */
  endingSemitones: number;
  /** Gain in dB applied to consonant (unvoiced, non-pause) grains. */
  articulationDb: number;
  /** -1..1 spectral tilt of voiced grains only: negative = soft/dark, positive = pressed/bright. */
  effort: number;
  /** 0..1 crossfade from the voiced signal to a noise-excited (whispered) version. */
  whisper: number;
  /** 0..1 jitter and shimmer on voiced grains. */
  rasp: number;
  /** 0..1 subharmonic (every other pulse weakened and delayed). */
  growl: number;
  /** 0..1 level of the two doubling voices. */
  double: number;
  /** Detune of the doubling voices in cents (one up, one down). */
  doubleDetuneCents: number;
  /** 0..1 stereo spread of the doubling voices. */
  width: number;
  /** 0..1 level of the harmony voice. */
  harmony: number;
  /** Interval of the harmony voice in semitones. */
  harmonyInterval: number;
  /** 0..1: how far quiet gaps (room noise between words) are turned down, up to about 24 dB. */
  clean: number;
}

export const NEUTRAL_PARAMS: ShifterParams = {
  pitch: 1,
  formant: 1,
  speed: 1,
  intonation: 1,
  vibratoCents: 0,
  vibratoRate: 5.5,
  breath: 0,
  tremor: 0,
  tune: 0,
  tuneGlideMs: 40,
  tuneKey: 0,
  tuneScale: 0,
  pauses: 1,
  vowels: 1,
  emphasis: 1,
  endingSemitones: 0,
  articulationDb: 0,
  effort: 0,
  whisper: 0,
  rasp: 0,
  growl: 0,
  double: 0,
  doubleDetuneCents: 12,
  width: 0.7,
  harmony: 0,
  harmonyInterval: -12,
  clean: 0,
  ...NEUTRAL_POST,
};

/**
 * Scales for auto-tune, as pitch classes relative to the key. Saved voices store the index, so this
 * list is append-only: never reorder or remove entries.
 */
export const TUNE_SCALES: { name: string; notes: number[] }[] = [
  { name: 'Chromatic', notes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { name: 'Major', notes: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Minor', notes: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Pentatonic', notes: [0, 2, 4, 7, 9] },
  { name: 'Blues', notes: [0, 3, 5, 6, 7, 10] },
  { name: 'One note', notes: [0] },
];

export const MAX_HALF_GRAIN = 4096;
const RING_SIZE = 1 << 15;
const RING_MASK = RING_SIZE - 1;

export class PsolaEngine {
  readonly sampleRate: number;
  params: ShifterParams = { ...NEUTRAL_PARAMS };
  playing = false;
  ended = false;
  loop = false;
  bypass = false;
  /** Loop region in source samples; used when `loop` is on and loopEnd > loopStart. */
  loopStart = 0;
  loopEnd = 0;

  private readonly src: ShifterSource;
  private readonly ring = new Float32Array(RING_SIZE);
  /** Absolute output sample index of the next sample to emit. */
  private outTime = 0;
  /** Absolute output time of the next grain centre. */
  private nextSynth = 0;
  /** Read position in the source, in samples. */
  private inPos = 0;
  private markHint = 0;
  /** When the source is exhausted (no loop): output time at which the last grain has played. */
  private drainUntil = -1;
  private vibPhase = 0;
  private env = 0;
  private noiseLp = 0;
  private seed = 0x9e3779b9;

  constructor(source: ShifterSource) {
    this.src = source.positions.length > 0 ? source : withFallbackMarks(source);
    this.sampleRate = source.sampleRate;
  }

  get length(): number {
    return this.src.samples.length;
  }

  /** Source position (samples) currently audible at the output. */
  get position(): number {
    if (this.bypass) return Math.min(this.inPos, this.length);
    const ahead = Math.max(0, this.nextSynth - this.outTime);
    return clamp(this.inPos - ahead * this.params.speed, 0, this.length);
  }

  setParams(params: Partial<ShifterParams>): void {
    const p = { ...this.params, ...params };
    p.pitch = clamp(finite(p.pitch, 1), 0.25, 4);
    p.formant = clamp(finite(p.formant, 1), 0.5, 2);
    p.speed = clamp(finite(p.speed, 1), 0.25, 4);
    p.intonation = clamp(finite(p.intonation, 1), 0, 3);
    p.vibratoCents = clamp(finite(p.vibratoCents, 0), 0, 200);
    p.vibratoRate = clamp(finite(p.vibratoRate, 5.5), 0.5, 12);
    p.breath = clamp(finite(p.breath, 0), 0, 1);
    this.params = p;
  }

  play(): void {
    if (this.ended || this.inPos >= this.length) this.seek(0);
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  seek(samplePosition: number): void {
    this.inPos = clamp(finite(samplePosition, 0), 0, this.length);
    this.ring.fill(0);
    this.nextSynth = this.outTime;
    this.drainUntil = -1;
    this.ended = false;
  }

  setBypass(bypass: boolean): void {
    if (bypass === this.bypass) return;
    const pos = this.position;
    this.bypass = bypass;
    this.seek(pos);
  }

  /** Loops between two source positions (samples) while `loop` is on. `end` <= `start` means the whole clip. */
  setLoopRegion(start: number, end: number): void {
    this.loopStart = clamp(finite(start, 0), 0, this.length);
    this.loopEnd = clamp(finite(end, 0), 0, this.length);
  }

  /** Fills the next block of audio. With `right`, renders stereo; otherwise a mono mix into `left`. */
  render(left: Float32Array, right?: Float32Array): void {
    this.renderMono(left);
    right?.set(left);
  }

  private renderMono(out: Float32Array): void {
    const n = out.length;
    if (!this.playing) {
      out.fill(0);
      return;
    }
    if (this.bypass) {
      this.renderBypass(out);
      return;
    }

    const blockEnd = this.outTime + n;
    while (this.drainUntil < 0 && this.nextSynth < blockEnd + MAX_HALF_GRAIN) this.placeGrain();

    const ring = this.ring;
    for (let i = 0; i < n; i++) {
      const idx = (this.outTime + i) & RING_MASK;
      out[i] = ring[idx];
      ring[idx] = 0;
    }
    if (this.params.breath > 0) this.applyBreath(out);
    this.outTime = blockEnd;

    if (this.drainUntil >= 0 && this.outTime >= this.drainUntil) {
      this.playing = false;
      this.ended = true;
      this.inPos = this.length;
    }
  }

  private renderBypass(out: Float32Array): void {
    const s = this.src.samples;
    for (let i = 0; i < out.length; i++) {
      if (this.inPos >= s.length) {
        if (this.loop) {
          this.inPos = 0;
        } else {
          out.fill(0, i);
          this.playing = false;
          this.ended = true;
          break;
        }
      }
      out[i] = s[Math.floor(this.inPos)];
      this.inPos += 1;
    }
    this.outTime += out.length;
    this.nextSynth = this.outTime;
  }

  private placeGrain(): void {
    const src = this.src;
    const len = src.samples.length;
    if (this.inPos >= len) {
      if (this.loop && len > 0) {
        this.inPos %= len;
      } else {
        this.drainUntil = Math.ceil(this.nextSynth + MAX_HALF_GRAIN);
        return;
      }
    }

    const p = this.params;
    const sr = this.sampleRate;
    const k = this.nearestMark(this.inPos);
    const center = src.positions[k];
    const period = Math.max(16, src.periods[k]);
    const voiced = src.voiced[k] === 1;

    let hop: number;
    let gain: number;
    if (voiced) {
      const f0 = sr / period;
      let target = src.f0Ref > 0 ? src.f0Ref * Math.pow(f0 / src.f0Ref, p.intonation) : f0;
      target *= p.pitch;
      if (p.vibratoCents > 0) target *= Math.pow(2, (p.vibratoCents / 1200) * Math.sin(this.vibPhase));
      target = clamp(target, 30, 1600);
      hop = sr / target;
      // Keep loudness roughly constant: more pulses per second would otherwise add power.
      gain = Math.sqrt(hop / period) * Math.sqrt(p.formant);
    } else {
      hop = period;
      gain = 1;
    }

    const half = Math.min(MAX_HALF_GRAIN, period / p.formant);
    if (!voiced) gain *= hop / half; // Hann window sum normalisation for noise grains.

    // After a reset, start the grain on its rising edge rather than mid-window.
    if (this.nextSynth - half < this.outTime) this.nextSynth = this.outTime + half;

    const c = this.nextSynth;
    const t0 = Math.max(this.outTime, Math.ceil(c - half));
    const t1 = Math.floor(c + half);
    const s = src.samples;
    const ring = this.ring;
    const f = p.formant;
    const w = Math.PI / half;
    for (let t = t0; t <= t1; t++) {
      const j = t - c;
      const sp = center + j * f;
      const i0 = Math.floor(sp);
      if (i0 < 0 || i0 + 1 >= len) continue;
      const v = s[i0] + (s[i0 + 1] - s[i0]) * (sp - i0);
      ring[t & RING_MASK] += v * (0.5 + 0.5 * Math.cos(j * w)) * gain;
    }

    this.inPos += hop * p.speed;
    this.nextSynth += hop;
    this.vibPhase = (this.vibPhase + (2 * Math.PI * p.vibratoRate * hop) / sr) % (2 * Math.PI);
  }

  private nearestMark(pos: number): number {
    const m = this.src.positions;
    const n = m.length;
    let k = this.markHint;
    if (k >= n || Math.abs(m[k] - pos) > 8192) k = lowerBound(m, pos);
    while (k + 1 < n && Math.abs(m[k + 1] - pos) <= Math.abs(m[k] - pos)) k++;
    while (k > 0 && Math.abs(m[k - 1] - pos) < Math.abs(m[k] - pos)) k--;
    this.markHint = k;
    return k;
  }

  // Aspiration-like noise: high-passed white noise that follows the voice's envelope.
  private applyBreath(out: Float32Array): void {
    const amount = this.params.breath;
    const sr = this.sampleRate;
    const attack = 1 - Math.exp(-1 / (0.004 * sr));
    const release = 1 - Math.exp(-1 / (0.06 * sr));
    const lp = 1 - Math.exp((-2 * Math.PI * 1800) / sr);
    const dry = 1 - 0.35 * amount;
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      const a = Math.abs(x);
      this.env += (a - this.env) * (a > this.env ? attack : release);
      this.seed ^= this.seed << 13;
      this.seed ^= this.seed >>> 17;
      this.seed ^= this.seed << 5;
      const noise = (this.seed >>> 0) / 2147483648 - 1;
      this.noiseLp += (noise - this.noiseLp) * lp;
      out[i] = x * dry + (noise - this.noiseLp) * this.env * amount * 1.6;
    }
  }
}

function lowerBound(arr: Int32Array, value: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Number of output samples an un-looped render of `source` produces with these parameters:
 * the whole clip, or just `range` (source sample positions).
 */
export function estimateOutputSamples(
  source: ShifterSource,
  params: Pick<ShifterParams, 'speed' | 'pauses' | 'vowels'>,
  range?: { start: number; end: number },
): number {
  const span = range ? Math.max(0, Math.min(source.samples.length, range.end) - Math.max(0, range.start)) : source.samples.length;
  return Math.ceil(span / params.speed);
}

/** Evenly spaced unvoiced marks, for sources that arrived without analysis. */
export function withFallbackMarks(source: ShifterSource): ShifterSource {
  const hop = Math.max(16, Math.round(source.sampleRate * 0.005));
  const count = Math.max(1, Math.ceil(source.samples.length / hop));
  const positions = new Int32Array(count);
  for (let i = 0; i < count; i++) positions[i] = Math.min(source.samples.length - 1, i * hop + (hop >> 1));
  return { ...source, positions, periods: new Float32Array(count).fill(hop), voiced: new Uint8Array(count), f0Ref: 0 };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);
