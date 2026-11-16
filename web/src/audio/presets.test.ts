import { describe, expect, it } from 'vitest';
import presetFile from '../../../src/VariaSynth.Core/Voices/factory-presets.json';
import type { TuningSettings } from '../api/types';
import { PsolaEngine, estimateOutputSamples, type ShifterSource } from './psola';
import { DEFAULT_SETTINGS, MODULES, applyPreset, changedParams, sanitizeSettings, toShifterParams, type ModuleId } from './settings';

/**
 * The factory presets are data shared with the server (it embeds the same file). Nobody can audition
 * them during development, so every one is rendered through the voice engine here and checked for
 * sane level, length and content.
 */
interface PresetFile {
  id: string;
  name: string;
  description: string;
  category: string;
  scope: string[] | null;
  settings: Partial<TuningSettings>;
}

const presets = presetFile as PresetFile[];

const SR = 16000;

/**
 * A speech-like clip: three phrases separated by quiet pauses; each phrase alternates vowels (pulse
 * train with a falling pitch through a formant resonator) and noisy consonants. Marks are exact.
 */
function speechLike(): ShifterSource {
  const samples: number[] = [];
  const positions: number[] = [];
  const periods: number[] = [];
  const voiced: number[] = [];
  let seed = 12345;
  const noise = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2147483648 - 1;
  };
  const unvoicedHop = Math.round(SR * 0.005);
  const addNoise = (seconds: number, level: number) => {
    const n = Math.round(seconds * SR);
    const start = samples.length;
    for (let i = 0; i < n; i++) samples.push(noise() * level);
    for (let p = start + (unvoicedHop >> 1); p < start + n; p += unvoicedHop) {
      positions.push(p);
      periods.push(unvoicedHop);
      voiced.push(0);
    }
  };
  const addVowel = (seconds: number, f0Start: number, f0End: number, level: number) => {
    const n = Math.round(seconds * SR);
    const start = samples.length;
    const r = Math.exp((-Math.PI * 130) / SR);
    const c1 = 2 * r * Math.cos((2 * Math.PI * 720) / SR);
    const c2 = -r * r;
    let y1 = 0;
    let y2 = 0;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const f = f0Start + ((f0End - f0Start) * i) / n;
      phase += f / SR;
      let x = 0;
      if (phase >= 1) {
        phase -= 1;
        x = 1;
        positions.push(start + i);
        periods.push(SR / f);
        voiced.push(1);
      }
      const y = x + c1 * y1 + c2 * y2;
      y2 = y1;
      y1 = y;
      samples.push(y * 0.05 * level);
    }
  };
  addNoise(0.3, 0.0005);
  for (let phrase = 0; phrase < 3; phrase++) {
    for (let syllable = 0; syllable < 3; syllable++) {
      addNoise(0.06, 0.05);
      addVowel(0.22, 190 - phrase * 15 - syllable * 12, 170 - phrase * 15 - syllable * 12, syllable === 1 ? 1 : 0.6);
    }
    addNoise(0.4, 0.0005);
  }
  return {
    samples: Float32Array.from(samples),
    sampleRate: SR,
    positions: Int32Array.from(positions),
    periods: Float32Array.from(periods),
    voiced: Uint8Array.from(voiced),
    f0Ref: 160,
  };
}

function render(source: ShifterSource, settings: TuningSettings): { left: Float32Array; right: Float32Array } {
  const engine = new PsolaEngine(source);
  engine.setParams(toShifterParams(settings));
  engine.play();
  const limit = Math.ceil(source.samples.length * 4);
  const left = new Float32Array(limit);
  const right = new Float32Array(limit);
  let n = 0;
  while (engine.playing && n + 128 <= limit) {
    engine.render(left.subarray(n, n + 128), right.subarray(n, n + 128));
    n += 128;
  }
  return { left: left.subarray(0, n), right: right.subarray(0, n) };
}

const rmsDb = (x: Float32Array) => {
  let sum = 0;
  for (const v of x) sum += v * v;
  return 10 * Math.log10(sum / Math.max(1, x.length) + 1e-20);
};

const moduleOf = (key: string): ModuleId | undefined => MODULES.find((m) => (m.keys as string[]).includes(key) || (key === 'eq' && m.eq))?.id;

describe('factory presets (data)', () => {
  it('has unique ids and the natural voice', () => {
    expect(new Set(presets.map((p) => p.id)).size).toBe(presets.length);
    const natural = presets.find((p) => p.id === 'natural')!;
    expect(changedParams(sanitizeSettings(natural.settings))).toEqual([]);
    expect(natural.scope).toBeNull();
  });

  it.each(presets.map((p) => [p.id, p] as const))('%s is valid', (_id, preset) => {
    expect(preset.name.length).toBeGreaterThan(0);
    expect(preset.description.length).toBeGreaterThan(0);
    const clean = sanitizeSettings(preset.settings) as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(preset.settings)) {
      expect(key in DEFAULT_SETTINGS, `unknown setting ${key}`).toBe(true);
      expect(clean[key], `${key} is out of range`).toEqual(value);
    }
    if (preset.scope) {
      expect(preset.scope.length).toBeGreaterThan(0);
      for (const id of preset.scope) expect(MODULES.some((m) => m.id === id), `unknown section ${id}`).toBe(true);
      for (const key of Object.keys(preset.settings)) expect(preset.scope, `${key} is outside the preset's scope`).toContain(moduleOf(key));
    }
    // A preset that changes nothing audible would look broken (except Natural).
    if (preset.id !== 'natural') expect(changedParams(applyPreset(DEFAULT_SETTINGS, preset)).length).toBeGreaterThan(0);
  });
});

describe('factory presets (rendered through the voice engine)', () => {
  const source = speechLike();
  const natural = render(source, DEFAULT_SETTINGS);
  const naturalDb = rmsDb(natural.left);

  it.each(presets.map((p) => [p.id, p] as const))('%s renders sanely', (_id, preset) => {
    const settings = applyPreset(DEFAULT_SETTINGS, preset);
    const out = render(source, settings);

    for (const channel of [out.left, out.right]) {
      let peak = 0;
      let finite = true;
      for (let i = 0; i < channel.length; i++) {
        const a = Math.abs(channel[i]);
        if (!(a <= Number.MAX_VALUE)) finite = false;
        if (a > peak) peak = a;
      }
      expect(finite).toBe(true);
      // The engine feeds a limiter, but a preset should not rely on it to stay near full scale.
      expect(peak).toBeLessThan(2);
    }

    // Loudness stays in the same ballpark as the natural voice (the chain's EQ, compressor and
    // limiter come after this, so the bounds are generous).
    const db = rmsDb(out.left);
    expect(db - naturalDb).toBeGreaterThan(-9);
    expect(db - naturalDb).toBeLessThan(7);

    // The render ends when the engine's own estimate says it should.
    const expected = estimateOutputSamples(source, toShifterParams(settings));
    expect(out.left.length).toBeGreaterThan(expected - 0.05 * SR);
    expect(out.left.length).toBeLessThan(expected + 0.6 * SR);
  });
});
