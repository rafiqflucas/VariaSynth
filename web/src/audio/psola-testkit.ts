/**
 * Synthetic sources and measurements shared by the grain-engine tests. Nobody can listen to a unit
 * test, so everything here turns audio into a number: level, pitch, spectrum, correlation.
 */

import { PsolaEngine, type GrainTrace, type ShifterParams, type ShifterSource } from './psola';

export type Segment =
  | { kind: 'voiced'; seconds: number; f0: number | ((t: number) => number); gain?: number; markOffset?: number }
  | { kind: 'noise'; seconds: number; gain?: number }
  | { kind: 'silence'; seconds: number };

export interface Fixture extends ShifterSource {
  /** Sample range of each segment, in the order given. */
  ranges: { start: number; end: number; kind: Segment['kind'] }[];
}

export const voiced = (seconds: number, f0: number | ((t: number) => number), gain = 1, markOffset = 0): Segment => ({ kind: 'voiced', seconds, f0, gain, markOffset });
export const noise = (seconds: number, gain = 0.05): Segment => ({ kind: 'noise', seconds, gain });
export const silence = (seconds: number): Segment => ({ kind: 'silence', seconds });

/** Uniform numbers in [0, 1) from a seed (xorshift32). */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * A clip made of voiced stretches (an impulse train through one resonance, with a pitch mark on
 * every pulse or `markOffset` periods after it), white-noise stretches and silences. Noise and
 * silence carry evenly spaced unvoiced marks, as the server's analysis produces.
 */
export function speech(sampleRate: number, segments: Segment[], f0Ref = 150, seed = 1234, resonance: [hz: number, bandwidth: number] = [700, 120]): Fixture {
  const total = segments.reduce((n, s) => n + Math.round(s.seconds * sampleRate), 0);
  const samples = new Float32Array(total);
  const positions: number[] = [];
  const periods: number[] = [];
  const flags: number[] = [];
  const ranges: Fixture['ranges'] = [];
  const random = rng(seed);
  const hop = Math.round(sampleRate * 0.005);
  const fade = Math.round(sampleRate * 0.002);
  let start = 0;

  for (const seg of segments) {
    const n = Math.round(seg.seconds * sampleRate);
    ranges.push({ start, end: start + n, kind: seg.kind });
    if (seg.kind === 'voiced') {
      const r = Math.exp((-Math.PI * resonance[1]) / sampleRate);
      const c1 = 2 * r * Math.cos((2 * Math.PI * resonance[0]) / sampleRate);
      const c2 = -r * r;
      const gain = 0.05 * (seg.gain ?? 1);
      let phase = 0;
      let y1 = 0;
      let y2 = 0;
      for (let i = 0; i < n; i++) {
        const f = typeof seg.f0 === 'number' ? seg.f0 : seg.f0(i / sampleRate);
        phase += f / sampleRate;
        let x = 0;
        if (phase >= 1) {
          phase -= 1;
          x = 1;
          const mark = Math.round(i + (seg.markOffset ?? 0) * (sampleRate / f));
          if (mark < n) {
            positions.push(start + mark);
            periods.push(sampleRate / f);
            flags.push(1);
          }
        }
        const y = x + c1 * y1 + c2 * y2;
        y2 = y1;
        y1 = y;
        // The last 2 ms fade out, so the resonance does not ring on into what follows.
        samples[start + i] = y * gain * Math.min(1, (n - 1 - i) / fade);
      }
    } else {
      if (seg.kind === 'noise') for (let i = 0; i < n; i++) samples[start + i] = (random() * 2 - 1) * (seg.gain ?? 0.05);
      for (let p = hop >> 1; p < n; p += hop) {
        positions.push(start + p);
        periods.push(hop);
        flags.push(0);
      }
    }
    start += n;
  }
  return { samples, sampleRate, positions: Int32Array.from(positions), periods: Float32Array.from(periods), voiced: Uint8Array.from(flags), f0Ref, ranges };
}

export interface RenderOptions {
  maxSeconds?: number;
  stereo?: boolean;
  block?: number;
  /** Called with the engine before playback starts (seek, loop, trace…). */
  setup?: (engine: PsolaEngine) => void;
}

export interface Rendered {
  left: Float32Array;
  right: Float32Array;
  /** Samples rendered before the engine stopped (a multiple of the block size). */
  length: number;
  grains: GrainTrace[];
}

/** Plays `source` to its end (or `maxSeconds`) and collects the output and the grain trace. */
export function render(source: ShifterSource, params: Partial<ShifterParams> = {}, options: RenderOptions = {}): Rendered {
  const engine = new PsolaEngine(source);
  const grains: GrainTrace[] = [];
  engine.trace = (g) => grains.push(g);
  engine.setParams(params);
  options.setup?.(engine);
  engine.play();
  const size = options.block ?? 128;
  const blocks = Math.ceil(((options.maxSeconds ?? 30) * source.sampleRate) / size);
  const left = new Float32Array(blocks * size);
  const right = new Float32Array(blocks * size);
  const l = new Float32Array(size);
  const r = new Float32Array(size);
  let count = 0;
  while (count < blocks && engine.playing) {
    if (options.stereo) {
      engine.render(l, r);
      right.set(r, count * size);
    } else {
      engine.render(l);
      right.set(l, count * size);
    }
    left.set(l, count * size);
    count++;
  }
  return { left: left.subarray(0, count * size), right: right.subarray(0, count * size), length: count * size, grains };
}

/** Mono render: just the samples. */
export const renderMono = (source: ShifterSource, params: Partial<ShifterParams> = {}, options: RenderOptions = {}) => render(source, params, options).left;

export function rms(x: ArrayLike<number>, from = 0, to = x.length): number {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(x.length, Math.floor(to));
  let sum = 0;
  for (let i = a; i < b; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, b - a));
}

export const db = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-12));
export const rmsDb = (x: ArrayLike<number>, from = 0, to = x.length) => db(rms(x, from, to));
export const semitones = (ratio: number) => 12 * Math.log2(ratio);

/** Normalised autocorrelation of x[from..to) at one lag. */
export function autocorr(x: ArrayLike<number>, lag: number, from = 0, to = x.length): number {
  const end = Math.min(x.length, Math.floor(to)) - lag;
  let num = 0;
  let a = 0;
  let b = 0;
  for (let i = Math.max(0, Math.floor(from)); i < end; i++) {
    num += x[i] * x[i + lag];
    a += x[i] * x[i];
    b += x[i + lag] * x[i + lag];
  }
  return a > 0 && b > 0 ? num / Math.sqrt(a * b) : 0;
}

/** Strongest normalised autocorrelation over the lags of minHz..maxHz: about 1 for a pitched sound, near 0 for noise. */
export function pitchStrength(x: ArrayLike<number>, sampleRate: number, from = 0, to = x.length, minHz = 60, maxHz = 600): number {
  let best = -1;
  for (let lag = Math.floor(sampleRate / maxHz); lag <= Math.ceil(sampleRate / minHz); lag++) best = Math.max(best, autocorr(x, lag, from, to));
  return best;
}

/**
 * Fundamental frequency of x[from..to) from the autocorrelation peak, refined by fitting a parabola
 * through the peak and its neighbours (an integer lag alone is ±16 cents at 150 Hz and 16 kHz).
 */
export function estimateF0(x: ArrayLike<number>, sampleRate: number, from = 0, to = x.length, minHz = 60, maxHz = 600): number {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(x.length, Math.floor(to));
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(b - a - 2, Math.ceil(sampleRate / minHz));
  const r = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) r[lag] = autocorr(x, lag, a, b);
  let top = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) top = Math.max(top, r[lag]);
  // The first strong peak: later ones are multiples of the period.
  let best = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (r[lag] >= 0.9 * top && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) {
      best = lag;
      break;
    }
  }
  const denom = r[best - 1] - 2 * r[best] + r[best + 1];
  const shift = denom < 0 ? (0.5 * (r[best - 1] - r[best + 1])) / denom : 0;
  return sampleRate / (best + Math.max(-0.5, Math.min(0.5, shift)));
}

/** In-place radix-2 FFT. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Long-term power spectrum of x[from..to) (Welch, Hann windows of `size`, half overlap). Bin k is k · sampleRate / size Hz. */
export function powerSpectrum(x: ArrayLike<number>, from: number, to: number, size = 4096): Float64Array {
  const acc = new Float64Array(size / 2 + 1);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let frames = 0;
  for (let start = Math.floor(from); start + size <= to; start += size / 2) {
    for (let i = 0; i < size; i++) {
      re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k <= size / 2; k++) acc[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  for (let k = 0; k < acc.length; k++) acc[k] /= Math.max(1, frames);
  return acc;
}

/** Power between two frequencies of a spectrum from `powerSpectrum`. */
export function bandPower(spectrum: Float64Array, sampleRate: number, lowHz: number, highHz: number): number {
  const size = (spectrum.length - 1) * 2;
  let sum = 0;
  for (let k = Math.max(1, Math.ceil((lowHz * size) / sampleRate)); k <= Math.min(spectrum.length - 1, Math.floor((highHz * size) / sampleRate)); k++) sum += spectrum[k];
  return sum;
}

export const bandDb = (spectrum: Float64Array, sampleRate: number, lowHz: number, highHz: number) => 10 * Math.log10(bandPower(spectrum, sampleRate, lowHz, highHz) + 1e-30);

/** Index of the strongest third-octave band (band b is centred on 100 · 2^(b/3) Hz) and its centre. */
export function strongestThirdOctave(spectrum: Float64Array, sampleRate: number): { band: number; centreHz: number } {
  let band = 0;
  let top = -Infinity;
  for (let b = 0; 100 * Math.pow(2, (b + 0.5) / 3) < sampleRate / 2; b++) {
    const centre = 100 * Math.pow(2, b / 3);
    const power = bandPower(spectrum, sampleRate, centre * Math.pow(2, -1 / 6), centre * Math.pow(2, 1 / 6));
    if (power > top) {
      top = power;
      band = b;
    }
  }
  return { band, centreHz: 100 * Math.pow(2, band / 3) };
}

/** Median of a list. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Pearson correlation of two equally long stretches. */
export function correlation(a: ArrayLike<number>, b: ArrayLike<number>, from = 0, to = Math.min(a.length, b.length)): number {
  let num = 0;
  let aa = 0;
  let bb = 0;
  for (let i = Math.max(0, Math.floor(from)); i < Math.min(a.length, b.length, Math.floor(to)); i++) {
    num += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa > 0 && bb > 0 ? num / Math.sqrt(aa * bb) : 0;
}

/** First and last sample whose magnitude exceeds `threshold`, or -1 when none does. */
export function soundingRange(x: ArrayLike<number>, threshold = 1e-5): { first: number; last: number } {
  let first = -1;
  let last = -1;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) > threshold) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return { first, last };
}
