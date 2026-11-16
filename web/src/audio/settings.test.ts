import { describe, expect, it } from 'vitest';
import type { TuningSettings } from '../api/types';
import { NEUTRAL_PARAMS, TUNE_SCALES } from './psola';
import ranges from './tuning-ranges.json';
import {
  DEFAULT_SETTINGS,
  EQ_FREQUENCIES,
  EQ_RANGE,
  HIGH_CUT_OFF,
  LOW_CUT_OFF,
  MODULES,
  PARAMS,
  SCALAR_KEYS,
  applyPreset,
  changedParams,
  eqResponseDb,
  maskSettings,
  mixSettings,
  noteName,
  presetActive,
  randomSettings,
  resetModule,
  sanitizeSettings,
  scaleSettings,
  settingsEqual,
  toShifterParams,
  withMatch,
} from './settings';

const tuned = (patch: Partial<TuningSettings>): TuningSettings => sanitizeSettings({ ...DEFAULT_SETTINGS, ...patch });

describe('settings contract', () => {
  it('tuning-ranges.json is exactly what PARAMS says (the C# tests read the same file)', () => {
    const expected = SCALAR_KEYS.map((key) => ({ key, min: PARAMS[key].min, max: PARAMS[key].max, default: DEFAULT_SETTINGS[key], integer: !!PARAMS[key].options }));
    expect(ranges.params).toEqual(expected);
    expect(ranges.eqBands).toBe(EQ_FREQUENCIES.length);
    expect(ranges.eqRange).toBe(EQ_RANGE);
  });

  it('every setting has a spec, a module and a default inside its range', () => {
    const keys = Object.keys(DEFAULT_SETTINGS).filter((k) => k !== 'eq');
    expect(keys.sort()).toEqual([...SCALAR_KEYS].sort());
    for (const key of SCALAR_KEYS) {
      const p = PARAMS[key];
      expect(DEFAULT_SETTINGS[key], key).toBeGreaterThanOrEqual(p.min);
      expect(DEFAULT_SETTINGS[key], key).toBeLessThanOrEqual(p.max);
      expect(MODULES.filter((m) => m.keys.includes(key)), key).toHaveLength(1);
      expect(p.format(DEFAULT_SETTINGS[key]).length, key).toBeGreaterThan(0);
      if (p.scale === 'log') expect(p.min, key).toBeGreaterThan(0);
      if (p.needs) expect(PARAMS[p.needs].needs, `${key} depends on a dependent control`).toBeUndefined();
    }
    expect(PARAMS.tuneScale.max).toBe(TUNE_SCALES.length - 1);
  });

  it('the default settings are the neutral engine parameters', () => {
    expect(toShifterParams(DEFAULT_SETTINGS)).toEqual(NEUTRAL_PARAMS);
  });

  it('every engine parameter is driven by a setting', () => {
    // Changing every setting must change every engine parameter: none is left hard-wired.
    const moved = { ...DEFAULT_SETTINGS } as TuningSettings;
    for (const key of SCALAR_KEYS) moved[key] = DEFAULT_SETTINGS[key] === PARAMS[key].max ? PARAMS[key].min : PARAMS[key].max;
    const a = toShifterParams(DEFAULT_SETTINGS) as unknown as Record<string, number>;
    const b = toShifterParams(moved) as unknown as Record<string, number>;
    for (const name of Object.keys(NEUTRAL_PARAMS)) expect(b[name], name).not.toBe(a[name]);
  });
});

describe('sanitizeSettings', () => {
  it('fills missing fields with defaults, so voices saved before a control existed still load', () => {
    const old = { pitch: 3, formant: -1, speed: 1.1, intonation: 1, vibrato: 0, breath: 0.2, eq: [1, 2, 3], drive: 0, compress: 0.5, reverb: 0, room: 0.4, output: 0 };
    const s = sanitizeSettings(old);
    expect(s.pitch).toBe(3);
    expect(s.breath).toBe(0.2);
    expect(s.eq).toEqual([1, 2, 3, 0, 0, 0, 0, 0, 0, 0]);
    expect(s.whisper).toBe(0);
    expect(s.pauses).toBe(1);
    expect(s.highCut).toBe(HIGH_CUT_OFF);
  });

  it('clamps ranges, rounds choices and repairs bad numbers', () => {
    const s = sanitizeSettings({ pitch: 99, tuneScale: 2.6, tuneKey: -4, lowCut: 1, echoFeedback: 5, whisper: Number.NaN, speed: Number.POSITIVE_INFINITY, eq: [40, -40] } as Partial<TuningSettings>);
    expect(s.pitch).toBe(12);
    expect(s.tuneScale).toBe(3);
    expect(s.tuneKey).toBe(0);
    expect(s.lowCut).toBe(LOW_CUT_OFF);
    expect(s.echoFeedback).toBe(PARAMS.echoFeedback.max);
    expect(s.whisper).toBe(0);
    expect(s.speed).toBe(1);
    expect(s.eq.slice(0, 2)).toEqual([12, -12]);
  });

  it('random voices are always valid', () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 200; i++) {
      const s = randomSettings(random);
      expect(settingsEqual(s, sanitizeSettings(s))).toBe(true);
    }
  });
});

describe('modules', () => {
  it('masking a section returns it to neutral and leaves the rest alone', () => {
    const s = tuned({ pitch: 4, reverb: 0.5, echo: 0.3, eq: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0], lowCut: 200 });
    const heard = maskSettings(s, new Set(['space', 'tone']));
    expect(heard.reverb).toBe(0);
    expect(heard.echo).toBe(0);
    expect(heard.eq.every((g) => g === 0)).toBe(true);
    expect(heard.lowCut).toBe(LOW_CUT_OFF);
    expect(heard.pitch).toBe(4);
    expect(maskSettings(s, new Set())).toBe(s);
  });

  it('resetModule and changedParams agree', () => {
    const s = tuned({ whisper: 0.4, rasp: 0.2, echoTime: 500 });
    // Echo time alone is not a change: echo is off.
    expect(changedParams(s).map((c) => c.key)).toEqual(['whisper', 'rasp']);
    const texture = MODULES.find((m) => m.id === 'texture')!;
    expect(changedParams(resetModule(s, texture))).toEqual([]);
    expect(changedParams(tuned({ eq: [0, 2, 0, -1, 0, 0, 0, 0, 0, 0] }))).toEqual([{ key: 'eq', module: 'tone', label: 'EQ', text: '2 bands' }]);
  });
});

describe('presets', () => {
  const cathedral = { settings: { reverb: 0.55, room: 1 }, scope: ['space'] };

  it('a scoped preset only changes its own section', () => {
    const mine = tuned({ pitch: -3, whisper: 0.5, echo: 0.4 });
    const next = applyPreset(mine, cathedral);
    expect(next.pitch).toBe(-3);
    expect(next.whisper).toBe(0.5);
    expect(next.reverb).toBe(0.55);
    expect(next.room).toBe(1);
    expect(next.echo).toBe(0); // the whole Space section is the preset's
    expect(presetActive(next, cathedral)).toBe(true);
    expect(presetActive(mine, cathedral)).toBe(false);
  });

  it('an unscoped preset replaces the whole voice', () => {
    const next = applyPreset(tuned({ pitch: -3, whisper: 0.5 }), { settings: { pitch: 5 }, scope: null });
    expect(next.pitch).toBe(5);
    expect(next.whisper).toBe(0);
  });
});

describe('mixSettings and scaleSettings', () => {
  const a = tuned({ pitch: -4, speed: 0.8, lowCut: 100, reverb: 0.2, tuneScale: 1, tune: 1, eq: [4, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
  const b = tuned({ pitch: 4, speed: 1.2, lowCut: 400, reverb: 0.6, tuneScale: 2, tune: 1, eq: [-4, 0, 0, 0, 0, 0, 0, 0, 0, 0] });

  it('ends exactly on the two versions and always yields valid settings', () => {
    expect(settingsEqual(mixSettings(a, b, 0), a)).toBe(true);
    expect(settingsEqual(mixSettings(a, b, 1), b)).toBe(true);
    // Also when only one side uses a dependent control (robot tone, room size): in between it is
    // taken from the side that uses it, but each end is its own version, or its button would not light.
    const robot = tuned({ robot: 0.6, robotFreq: 55 });
    const roomy = tuned({ reverb: 0.3, room: 0.3 });
    expect(settingsEqual(mixSettings(roomy, robot, 0), roomy)).toBe(true);
    expect(settingsEqual(mixSettings(roomy, robot, 1), robot)).toBe(true);
    expect(mixSettings(roomy, robot, 0.5).robotFreq).toBe(55);
    expect(mixSettings(roomy, robot, 0.5).room).toBe(0.3);
    for (let t = 0; t <= 1; t += 0.05) {
      const m = mixSettings(a, b, t);
      expect(settingsEqual(m, sanitizeSettings(m))).toBe(true);
    }
  });

  it('blends frequencies by ratio and switches choices halfway', () => {
    const mid = mixSettings(a, b, 0.5);
    expect(mid.pitch).toBeCloseTo(0);
    expect(mid.lowCut).toBe(200); // geometric mean of 100 and 400
    expect(mid.eq[0]).toBe(0);
    expect(mixSettings(a, b, 0.49).tuneScale).toBe(1);
    expect(mixSettings(a, b, 0.51).tuneScale).toBe(2);
  });

  it('takes a dependent control from the side that uses it instead of sweeping it', () => {
    const dry = tuned({ echo: 0, echoTime: 280 });
    const wet = tuned({ echo: 0.5, echoTime: 800, harmony: 0.6, harmonyInterval: 7 });
    for (const t of [0.1, 0.5, 0.9]) {
      const m = mixSettings(dry, wet, t);
      expect(m.echoTime).toBe(800);
      expect(m.harmonyInterval).toBe(7);
    }
    expect(mixSettings(dry, wet, 0.5).echo).toBeCloseTo(0.25);
  });

  it('Amount 0 is the natural voice, 1 is unchanged, and more exaggerates within range', () => {
    expect(settingsEqual(scaleSettings(a, 1), a)).toBe(true);
    const none = scaleSettings(a, 0);
    expect(none.pitch).toBe(0);
    expect(none.speed).toBe(1);
    expect(none.lowCut).toBe(LOW_CUT_OFF);
    expect(none.reverb).toBe(0);
    // At zero it is the natural voice exactly, so the Natural preset lights up and nothing reads as changed.
    expect(settingsEqual(none, DEFAULT_SETTINGS)).toBe(true);
    expect(settingsEqual(scaleSettings(tuned({ echo: 0.5, echoTime: 450, echoFeedback: 0.55, room: 0.7, reverb: 0.4 }), 0), DEFAULT_SETTINGS)).toBe(true);
    expect(scaleSettings(a, 0.5).tuneScale).toBe(1); // choices are kept on the way there
    const more = scaleSettings(a, 1.5);
    expect(more.pitch).toBe(-6);
    expect(more.reverb).toBeCloseTo(0.3);
    expect(scaleSettings(tuned({ pitch: 11 }), 1.5).pitch).toBe(12);
    expect(settingsEqual(more, sanitizeSettings(more))).toBe(true);
  });
});

describe('withMatch', () => {
  it('adds the voice match on top of the tuning, or of the neutral voice', () => {
    const s = tuned({ pitch: 2, eq: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    const match = { pitchSemitones: -3, eq: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(withMatch(s, match).pitch).toBe(-1);
    expect(withMatch(s, match).eq[0]).toBe(3);
    expect(withMatch(s, match, false).pitch).toBe(-3);
    expect(withMatch(s, null)).toBe(s);
  });
});

describe('eqResponseDb', () => {
  const at = (settings: { eq?: number[]; lowCut?: number; highCut?: number }, f: number, sampleRate = 48000) =>
    eqResponseDb(settings.eq ?? DEFAULT_SETTINGS.eq, [f], sampleRate, { lowCut: settings.lowCut ?? LOW_CUT_OFF, highCut: settings.highCut ?? HIGH_CUT_OFF })[0];

  it('is flat in the speech range with everything at its end stop', () => {
    for (const f of [60, 100, 1000, 5000, 12000]) expect(Math.abs(at({}, f))).toBeLessThan(0.15);
  });

  it('puts each band gain at its centre frequency', () => {
    const eq = [0, 0, 0, 0, 0, 6, 0, 0, 0, 0];
    expect(at({ eq }, 1000)).toBeCloseTo(6, 1);
    expect(Math.abs(at({ eq }, 100))).toBeLessThan(0.3);
  });

  it('cuts are 4th-order Butterworth: -3 dB at the corner and 24 dB per octave beyond', () => {
    expect(at({ lowCut: 300 }, 300)).toBeCloseTo(-3.01, 1);
    expect(at({ lowCut: 300 }, 150) - at({ lowCut: 300 }, 75)).toBeCloseTo(24, 0);
    expect(Math.abs(at({ lowCut: 300 }, 3000))).toBeLessThan(0.05);
    expect(at({ highCut: 3400 }, 3400)).toBeCloseTo(-3.01, 1);
    expect(at({ highCut: 3400 }, 6800)).toBeLessThan(-22);
    expect(Math.abs(at({ highCut: 3400 }, 340))).toBeLessThan(0.05);
  });

  it('stays finite at low sample rates', () => {
    const r = eqResponseDb([12, 12, 12, 12, 12, 12, 12, 12, 12, 12], [20, 1000, 8000, 11000], 22050, { lowCut: 20, highCut: 20000 });
    expect(Array.from(r).every(Number.isFinite)).toBe(true);
  });
});

describe('noteName', () => {
  it('names notes', () => {
    expect(noteName(440)).toBe('A4');
    expect(noteName(261.63)).toBe('C4');
    expect(noteName(110)).toBe('A2');
    expect(noteName(0)).toBe('–');
  });
});
