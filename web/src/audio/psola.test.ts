import { describe, expect, it } from 'vitest';
import { NEUTRAL_PARAMS, PsolaEngine, type ShifterParams, type ShifterSource } from './psola';

const SR = 16000;

/** Impulse train through a formant resonator, with exact pitch marks on the pulses. */
function voice(seconds: number, f0: (t: number) => number): ShifterSource {
  const n = Math.floor(seconds * SR);
  const samples = new Float32Array(n);
  const positions: number[] = [];
  const periods: number[] = [];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const f = f0(i / SR);
    phase += f / SR;
    if (phase >= 1) {
      phase -= 1;
      samples[i] = 1;
      positions.push(i);
      periods.push(SR / f);
    }
  }
  const r = Math.exp((-Math.PI * 120) / SR);
  const c1 = 2 * r * Math.cos((2 * Math.PI * 700) / SR);
  const c2 = -r * r;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < n; i++) {
    const y = samples[i] + c1 * y1 + c2 * y2;
    y2 = y1;
    y1 = y;
    samples[i] = y * 0.05;
  }
  return {
    samples,
    sampleRate: SR,
    positions: Int32Array.from(positions),
    periods: Float32Array.from(periods),
    voiced: new Uint8Array(positions.length).fill(1),
    f0Ref: 150,
  };
}

function renderAll(source: ShifterSource, params: Partial<ShifterParams> = {}, maxSeconds = 10): Float32Array {
  const engine = new PsolaEngine(source);
  engine.setParams(params);
  engine.play();
  const chunks: Float32Array[] = [];
  const block = new Float32Array(128);
  for (let i = 0; i < (maxSeconds * SR) / 128 && engine.playing; i++) {
    engine.render(block);
    chunks.push(block.slice());
  }
  const out = new Float32Array(chunks.length * 128);
  chunks.forEach((c, i) => out.set(c, i * 128));
  return out;
}

/** Fundamental frequency of a segment by autocorrelation peak picking. */
function estimateF0(x: Float32Array, minHz = 60, maxHz = 600): number {
  const minLag = Math.floor(SR / maxHz);
  const maxLag = Math.ceil(SR / minHz);
  let best = minLag;
  let bestValue = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < x.length; i++) sum += x[i] * x[i + lag];
    sum /= x.length - lag;
    if (sum > bestValue * 1.02) {
      bestValue = sum;
      best = lag;
    }
  }
  return SR / best;
}

const segment = (x: Float32Array, startSec: number, endSec: number) => x.slice(Math.floor(startSec * SR), Math.floor(endSec * SR));

describe('PsolaEngine', () => {
  it('reproduces the input with neutral settings', () => {
    const src = voice(1, () => 150);
    const out = renderAll(src);
    expect(out.length).toBeGreaterThanOrEqual(src.samples.length);

    // Compare the steady middle part sample by sample.
    let num = 0;
    let a2 = 0;
    let b2 = 0;
    for (let i = SR * 0.2; i < SR * 0.8; i++) {
      num += src.samples[i] * out[i];
      a2 += src.samples[i] ** 2;
      b2 += out[i] ** 2;
    }
    expect(num / Math.sqrt(a2 * b2)).toBeGreaterThan(0.95);
  });

  it('shifts pitch without changing duration', () => {
    const src = voice(1, () => 150);
    const up = renderAll(src, { pitch: 2 });
    const down = renderAll(src, { pitch: 0.75 });

    expect(estimateF0(segment(up, 0.3, 0.7))).toBeCloseTo(300, -1);
    expect(estimateF0(segment(down, 0.3, 0.7))).toBeCloseTo(112.5, -1);
    expect(Math.abs(up.length - src.samples.length)).toBeLessThan(MAX_TAIL);
  });

  it('changes speed without changing pitch', () => {
    const src = voice(2, () => 150);
    const fast = renderAll(src, { speed: 2 });
    const slow = renderAll(src, { speed: 0.5 });

    expect(fast.length / SR).toBeCloseTo(1, 0);
    expect(slow.length / SR).toBeCloseTo(4, 0);
    expect(estimateF0(segment(fast, 0.2, 0.6))).toBeCloseTo(150, -1);
    expect(estimateF0(segment(slow, 1, 2))).toBeCloseTo(150, -1);
  });

  it('shifts formants while keeping the pitch', () => {
    const src = voice(1, () => 150);
    const out = renderAll(src, { formant: 1.4 });
    expect(estimateF0(segment(out, 0.3, 0.7))).toBeCloseTo(150, -1);
  });

  it('flattens the melody at zero intonation', () => {
    const src = voice(2, (t) => 110 + 40 * t); // glide 110 → 190 Hz around f0Ref 150
    const flat = renderAll(src, { intonation: 0 });

    expect(estimateF0(segment(flat, 0.2, 0.5))).toBeCloseTo(150, -1);
    expect(estimateF0(segment(flat, 1.5, 1.8))).toBeCloseTo(150, -1);
  });

  it('plays the untouched source in bypass mode and supports seeking', () => {
    const src = voice(0.5, () => 150);
    const engine = new PsolaEngine(src);
    engine.setParams({ ...NEUTRAL_PARAMS, pitch: 3 });
    engine.setBypass(true);
    engine.seek(1000);
    engine.play();
    const block = new Float32Array(128);
    engine.render(block);

    expect(Array.from(block)).toEqual(Array.from(src.samples.slice(1000, 1128)));
    expect(engine.position).toBe(1128);
  });

  it('loops forever when looping is on', () => {
    const src = voice(0.2, () => 150);
    const engine = new PsolaEngine(src);
    engine.loop = true;
    engine.play();
    const block = new Float32Array(128);
    for (let i = 0; i < 200; i++) engine.render(block);

    expect(engine.playing).toBe(true);
    expect(engine.ended).toBe(false);
  });

  it('works without pitch marks', () => {
    const src = voice(0.5, () => 150);
    const out = renderAll({ ...src, positions: new Int32Array(0), periods: new Float32Array(0), voiced: new Uint8Array(0) });
    expect(out.length).toBeGreaterThan(src.samples.length * 0.9);
    expect(out.some((v) => v !== 0)).toBe(true);
  });

  it('adds breath noise only while the voice is sounding', () => {
    const src = voice(0.5, () => 150);
    const silent = { ...src, samples: new Float32Array(src.samples.length) };
    const out = renderAll(silent, { breath: 1 });
    expect(out.every((v) => v === 0)).toBe(true);

    const breathy = renderAll(src, { breath: 1 });
    const clean = renderAll(src);
    expect(breathy.some((v, i) => Math.abs(v - clean[i]) > 1e-4)).toBe(true);
  });
});

const MAX_TAIL = 4096 + 512;
