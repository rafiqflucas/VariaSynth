import { describe, expect, it } from 'vitest';
import { annotateMarks } from './marks';
import { NEUTRAL_PARAMS, PsolaEngine, STREAM, TUNE_SCALES, estimateOutputSamples, layerDelaySeconds, withFallbackMarks, type GrainTrace, type ShifterParams, type ShifterSource } from './psola';
import {
  autocorr,
  bandDb,
  bandPower,
  correlation,
  db,
  estimateF0,
  median,
  noise,
  pitchStrength,
  powerSpectrum,
  render,
  renderMono,
  rms,
  rmsDb,
  rng,
  semitones,
  silence,
  soundingRange,
  speech,
  strongestThirdOctave,
  voiced,
} from './psola-testkit';

const SR = 16000;
/** Room noise about 55 dB below the voice. */
const QUIET = 0.0001;
const MS = SR / 1000;

/** Impulse train through a formant resonator, with exact pitch marks on the pulses. */
function voice(seconds: number, f0: number | ((t: number) => number), markOffset = 0): ShifterSource {
  return speech(SR, [voiced(seconds, f0, 1, markOffset)]);
}

const f0At = (x: Float32Array, startSec: number, endSec: number) => estimateF0(x, SR, startSec * SR, endSec * SR);
const mainGrains = (grains: GrainTrace[]) => grains.filter((g) => g.stream === STREAM.main);
const noteOf = (hz: number) => 69 + 12 * Math.log2(hz / 440);
/** Level of the steady middle of a 3 s render. */
const steadyDb = (x: Float32Array) => rmsDb(x, 0.5 * SR, 2.5 * SR);

/** Captured from the engine before the overhaul: output samples 7, 66, 125… of `goldenSource()` at neutral settings. */
const GOLDEN = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0.05521815, -0.0141585, 0.03191433,
  0.03384156, -0.03085949, 0.1747702, -0.03668949, 0.01615831, 0.0142059, -0.1331526, 0.03231697, 0.003891706, -0.0130434,
  0.09236963, -0.0163594, -0.04880716, 0.01777011, -0.0291168, -0.0006203912, 0.05480302, 0.06144594, -0.03291678, 0.06322853,
  0.00269141, -0.1078203, 0.02008174, 0.0932569, -0.02209785, -0.06369682, 0.01855199, 0.03334742, -0.01277855, -0.01686761,
  0.03606151, 0.01002078, -0.03512336, -0.002357396, 0.02192228, 0.004298231, -0.006609609, -0.006505215, -0.001538663, 0.01012105,
  0.01372565, 0.03103309, -0.01562258, -0.0533241, 0.01720805, 0.05154707, 0.1493079, -0.02932311, -0.0688573, 0.007295602,
  -0.01512391, 0.0121571, 0.04927247, 0.147218, -0.03140304, -0.0278336, -0.005373239, -0.05802424, 0.01757894, 0.03951639,
  -0.003410543, 0.01578033, 0.08876865, -0.0197012, -0.00845236, 0.1416346, -0.04006872, -0.03499101, -0.004482377, -0.06851959,
  0.01511427, -0.006362049, -0.1179506, 0.02465539, -0.04288324, 0.01714, 0.02415867, -0.1200154, 0.03114987, -0.03118147,
  0.01558466, 0.01624119, -0.1225651, 0.02883813, -0.06049547, 0.01917757, -0.01668988, -0.07275898, 0.009025234, -0.06092748,
  0.1603072, -0.04223417, 0.08186713, -0.02499141, 0.04449408, -0.01393126, 0.01861689, -0.001592068, 0.01078084, -0.003135887,
  -0.04867653, 0.001341365, -0.01306405, 0.003032992, 0.02349456, 0.01498682, -0.04203708, 0.03101288, -0.009660228, 0.01915902,
  -0.0228322, 0.002374789, -0.03612481, -0.006396942, 0.03095588, -0.01149395, -0.04338054, -0.01419151, -0.01302029, 0.01177759,
  -0.008804554, -0.0439122, -0.01102602, 0.02210975, -0.02427416, -0.003331854, -0.005465814, -0.01355038, -0.027353, -0.04012775,
  0.01218504, 0.009667526, 0.02038036, -0.04420866, -0.03120062, 0.002472298, -0.02113331, 0.003069015, 0.04309907, -0.0006946159,
  0.00100197, 0.01234349, -0.01168569, 0.03307601, -0.04153955, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, -0.01446914, 0.01324256, -0.004769527, 0.01215, 0.001591985, -0.04427909, 0.009485886,
  0.03461657, -0.01379372, 0.04281607, 0.0009162812, -0.003431319, 0.02853804, -0.004651165, -0.03954917, 0.01161242, -0.004320315,
  -0.007853357, 0.08830375, -0.01431319, 0.00110145, 0.03413564, -0.008150354, -0.0176162, 0.009886465, -0.04617943, 0.003786302,
  0.09960818, -0.02431157, 0.004668876, 0.02605742, -0.008788398, 0.01394368, 0.002658452, -0.07304122, 0.01415827, 0.07147129,
  -0.02522602, 0.006242675, 0.006171056, -0.005636992, 0.04381289, -0.005874975, -0.07215203, 0.01935512, 0.007554621, -0.01573056,
  0.006156126, -0.01899814, 0.0002362434, 0.05807043, -0.01193007, -0.04064395, 0.01772566, -0.005231156, 0.001791993, 0.002871915,
  -0.03856459, 0.005270248, 0.05013686, -0.01528769, 0.01105185, 0.007819723, -0.004001115, 0.01985049, -0.0005073574, -0.04465999,
  0.01095827, 0.01931297, -0.01144057, 0.0644023, -0.005384356, -0.002163579, 0.03256542, -0.006456328, -0.03202299, 0.01113832,
  -0.02278493, -0.002087973, -0.001153394, -0.001621671, 0.008340435, 0.009635693, -0.002722408, -0.005217421, -0.002042075, -0.0121529,
  -0.003814594, 0.01045029, 0.0106841, 0.01568891, -0.003469113, 0.00003534143, 0.004900459, 0.002190785, 0.001758141, -0.005195769,
  -0.002160415, -0.001954783, -0.01201391, 0.004524925, -0.01144129, -0.01486715, 0.01602348, 0.010407, 0.007487767, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

/** Silence, a rising vowel, a consonant, a gap, a vowel whose marks sit a quarter period late, a soft consonant. */
const goldenSource = () => speech(SR, [silence(0.05), voiced(0.4, (t) => 140 + 75 * t), noise(0.15, 0.05), silence(0.1), voiced(0.3, 120, 0.6, 0.25), noise(0.1, 0.02)]);

/** A sentence-like clip: words with consonants, a pause, an off-mark vowel. */
const phraseSource = () =>
  speech(SR, [silence(0.1), voiced(0.5, (t) => 130 + 40 * t), noise(0.08, 0.03), voiced(0.4, 170, 0.8, 0.25), noise(0.3, QUIET), voiced(0.6, (t) => 160 - 30 * t, 1, 0.5), noise(0.1, 0.02), silence(0.2)]);

/** Every control away from neutral at once. */
const EVERYTHING: Partial<ShifterParams> = {
  pitch: 1.2,
  formant: 0.9,
  speed: 0.9,
  intonation: 1.3,
  vibratoCents: 30,
  vibratoRate: 6,
  breath: 0.4,
  tremor: 0.5,
  tune: 0.6,
  tuneGlideMs: 60,
  tuneKey: 2,
  tuneScale: 1,
  pauses: 1.5,
  vowels: 1.2,
  emphasis: 1.4,
  endingSemitones: 2,
  articulationDb: 3,
  effort: 0.5,
  whisper: 0.3,
  rasp: 0.4,
  growl: 0.4,
  double: 0.8,
  doubleDetuneCents: 15,
  width: 1,
  harmony: 0.6,
  harmonyInterval: 7,
  clean: 0.5,
};

describe('PsolaEngine', () => {
  it('reproduces the input with neutral settings', () => {
    const src = voice(1, 150);
    const out = renderMono(src);
    expect(out.length).toBeGreaterThanOrEqual(src.samples.length);
    // Compare the steady middle part sample by sample.
    expect(correlation(src.samples, out, SR * 0.2, SR * 0.8)).toBeGreaterThan(0.95);
  });

  it('shifts pitch without changing duration', () => {
    const src = voice(1, 150);
    const up = renderMono(src, { pitch: 2 });
    const down = renderMono(src, { pitch: 0.75 });

    expect(f0At(up, 0.3, 0.7)).toBeCloseTo(300, 0);
    expect(f0At(down, 0.3, 0.7)).toBeCloseTo(112.5, 0);
    expect(Math.abs(up.length - src.samples.length)).toBeLessThan(512);
    expect(Math.abs(down.length - src.samples.length)).toBeLessThan(512);
  });

  it('changes speed without changing pitch', () => {
    const src = voice(2, 150);
    const fast = renderMono(src, { speed: 2 });
    const slow = renderMono(src, { speed: 0.5 });

    expect(fast.length / SR).toBeCloseTo(1, 1);
    expect(slow.length / SR).toBeCloseTo(4, 1);
    expect(f0At(fast, 0.2, 0.6)).toBeCloseTo(150, 0);
    expect(f0At(slow, 1, 2)).toBeCloseTo(150, 0);
  });

  it('shifts formants while keeping the pitch', () => {
    const src = voice(1, 150);
    const out = renderMono(src, { formant: 1.4 });
    expect(f0At(out, 0.3, 0.7)).toBeCloseTo(150, 0);
    // The 700 Hz resonance moves up with the vocal-tract ratio.
    const peak = (x: Float32Array) => strongestThirdOctave(powerSpectrum(x, 0.2 * SR, 0.8 * SR, 2048), SR).centreHz;
    expect(peak(src.samples)).toBeLessThan(900);
    expect(peak(out)).toBeGreaterThan(900);
  });

  it('flattens the melody at zero intonation', () => {
    const src = voice(2, (t) => 110 + 40 * t); // glide 110 → 190 Hz around f0Ref 150
    const flat = renderMono(src, { intonation: 0 });

    expect(f0At(flat, 0.2, 0.5)).toBeCloseTo(150, 0);
    expect(f0At(flat, 1.5, 1.8)).toBeCloseTo(150, 0);
  });

  it('plays the untouched source in bypass mode and supports seeking', () => {
    const src = voice(0.5, 150);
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
    const src = voice(0.2, 150);
    const engine = new PsolaEngine(src);
    engine.loop = true;
    engine.play();
    const block = new Float32Array(128);
    let energy = 0;
    for (let i = 0; i < 200; i++) {
      engine.render(block);
      if (i >= 150) energy += rms(block);
    }

    expect(engine.playing).toBe(true);
    expect(engine.ended).toBe(false);
    expect(energy).toBeGreaterThan(0);
  });

  it('works without pitch marks', () => {
    const src = voice(0.5, 150);
    const out = renderMono({ ...src, positions: new Int32Array(0), periods: new Float32Array(0), voiced: new Uint8Array(0) });
    expect(out.length).toBeGreaterThan(src.samples.length * 0.9);
    // Evenly spaced noise grains at their own spacing add back up to the source, half a grain late.
    const late = out.subarray(40);
    expect(correlation(src.samples, late, SR * 0.1, SR * 0.4)).toBeGreaterThan(0.999);
  });

  it('stops, and reports the end, once the last grain has played', () => {
    const src = phraseSource();
    const r = render(src, { double: 1, harmony: 1, whisper: 0.3 });
    const engine = new PsolaEngine(src);
    engine.play();
    const block = new Float32Array(128);
    let blocks = 0;
    while (engine.playing && blocks++ < 1000) engine.render(block);

    expect(engine.ended).toBe(true);
    expect(engine.position).toBe(src.samples.length);
    // The tail is short (the old engine kept 4096 samples of silence), and nothing was cut off:
    // every grain of every voice ends inside the render, and the last samples are silent.
    expect(blocks * 128 - src.samples.length).toBeLessThan(0.03 * SR);
    expect(Math.max(...r.grains.map((g) => g.time))).toBeLessThan(r.length);
    expect(new Set(r.grains.map((g) => g.stream)).size).toBe(5);
    expect(rms(r.left, r.length - 8, r.length)).toBeLessThan(1e-4);

    engine.play();
    expect(engine.ended).toBe(false);
    expect(engine.position).toBe(0);
  });
});

describe('safety net', () => {
  it('reproduces the pre-overhaul engine at neutral settings (golden samples)', () => {
    const out = renderMono(goldenSource());
    let worst = 0;
    GOLDEN.forEach((want, i) => (worst = Math.max(worst, Math.abs((out[7 + i * 59] ?? 0) - want))));
    console.log(`golden: worst difference ${worst.toExponential(2)} over ${GOLDEN.length} samples (${GOLDEN.filter((v) => v !== 0).length} non-zero)`);
    expect(worst).toBeLessThan(1e-4);
  });

  it('renders the same in stereo, with identical channels', () => {
    const r = render(goldenSource(), {}, { stereo: true });
    let worst = 0;
    GOLDEN.forEach((want, i) => (worst = Math.max(worst, Math.abs((r.left[7 + i * 59] ?? 0) - want))));
    expect(worst).toBeLessThan(1e-4);
    expect(Array.from(r.right)).toEqual(Array.from(r.left));
  });

  it('is unchanged by every parameter at its neutral value, and by the secondary controls of features that are off', () => {
    const src = goldenSource();
    const want = Array.from(renderMono(src));
    for (const key of Object.keys(NEUTRAL_PARAMS) as (keyof ShifterParams)[]) {
      expect(Array.from(renderMono(src, { [key]: NEUTRAL_PARAMS[key] })), key).toEqual(want);
    }
    expect(Array.from(renderMono(src, { ...NEUTRAL_PARAMS }))).toEqual(want);
    // Rate, key, scale, glide, detune, width and interval only matter once their amount is up.
    const idle = { vibratoRate: 9, tuneGlideMs: 300, tuneKey: 7, tuneScale: 3, doubleDetuneCents: 40, width: 0.2, harmonyInterval: 5, robotFreq: 400 };
    expect(Array.from(renderMono(src, idle))).toEqual(want);
  });

  it('gives bit-identical output for the same source, settings and seek position, whatever was played before', () => {
    const src = phraseSource();
    const a = new PsolaEngine(src);
    a.setParams(EVERYTHING);
    a.seek(4800);
    a.play();

    // The second engine has a past: other settings, some playback, a bypass toggle, a loop.
    const b = new PsolaEngine(src);
    b.setParams({ pitch: 0.7, whisper: 1, rasp: 1, tune: 1, pauses: 3 });
    b.loop = true;
    b.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 90; i++) b.render(l, r);
    b.setBypass(true);
    for (let i = 0; i < 20; i++) b.render(l, r);
    b.setBypass(false);
    b.loop = false;
    b.setParams({ ...NEUTRAL_PARAMS, ...EVERYTHING });
    b.seek(4800);

    const l2 = new Float32Array(128);
    const r2 = new Float32Array(128);
    let differing = 0;
    let energy = 0;
    for (let i = 0; i < 300; i++) {
      a.render(l, r);
      b.render(l2, r2);
      for (let j = 0; j < 128; j++) {
        if (l[j] !== l2[j] || r[j] !== r2[j]) differing++;
        energy += l[j] * l[j];
      }
    }
    expect(differing).toBe(0);
    expect(energy).toBeGreaterThan(0);
    expect(a.position).toBe(b.position);
  });

  it('does not depend on the block size, and the mono render is the mix of the stereo one', () => {
    const src = phraseSource();
    const small = render(src, EVERYTHING, { stereo: true, block: 128 });
    for (const block of [1000, 5000]) {
      const big = render(src, EVERYTHING, { stereo: true, block });
      let worst = 0;
      for (let i = 0; i < Math.min(small.length, big.length); i++) worst = Math.max(worst, Math.abs(small.left[i] - big.left[i]), Math.abs(small.right[i] - big.right[i]));
      expect(worst, `block ${block}`).toBeLessThan(1e-5);
    }
    const mono = renderMono(src, EVERYTHING);
    let worst = 0;
    let side = 0;
    for (let i = 0; i < mono.length; i++) {
      worst = Math.max(worst, Math.abs(mono[i] - (small.left[i] + small.right[i]) / 2));
      side = Math.max(side, Math.abs(small.left[i] - small.right[i]));
    }
    expect(worst).toBeLessThan(1e-6);
    expect(side).toBeGreaterThan(0.01);
  });

  it('never throws or emits NaN, whatever setParams is given', () => {
    const random = rng(99);
    const weird = [NaN, Infinity, -Infinity, 1e30, -1e30, -1, 0, 1e-12, 0.5, 3.7, 1000];
    const keys = Object.keys(NEUTRAL_PARAMS) as (keyof ShifterParams)[];
    const engine = new PsolaEngine(phraseSource());
    engine.loop = true;
    engine.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    let energy = 0;
    for (let round = 0; round < 500; round++) {
      const params: Record<string, unknown> = {};
      for (const key of keys) {
        const pick = random();
        if (pick < 0.45) params[key] = weird[Math.floor(random() * weird.length)];
        else if (pick < 0.85) params[key] = (random() * 2 - 0.5) * 20;
        else if (pick < 0.9) params[key] = undefined;
        else if (pick < 0.95) params[key] = 'loud';
        else params[key] = null;
      }
      engine.setParams(params as Partial<ShifterParams>);
      if (round % 7 === 0) engine.seek(weird[round % weird.length]);
      if (round % 11 === 0) engine.setLoopRegion(weird[round % weird.length], weird[(round + 3) % weird.length]);
      if (round % 13 === 0) engine.setBypass(!engine.bypass);
      if (round % 17 === 0) engine.loop = !engine.loop;
      if (!engine.playing) engine.play();
      for (let b = 0; b < 3; b++) {
        engine.render(l, r);
        for (let i = 0; i < 128; i++) {
          if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) throw new Error(`non-finite output in round ${round}`);
          energy += l[i] * l[i];
        }
      }
      const p = engine.params;
      for (const key of keys) expect(Number.isFinite(p[key]), key).toBe(true);
      expect(Number.isInteger(p.tuneKey) && p.tuneKey >= 0 && p.tuneKey <= 11).toBe(true);
      expect(Number.isInteger(p.tuneScale) && p.tuneScale >= 0 && p.tuneScale < TUNE_SCALES.length).toBe(true);
      expect(Number.isInteger(p.harmonyInterval) && Math.abs(p.harmonyInterval) <= 12).toBe(true);
      expect(p.pitch >= 0.25 && p.pitch <= 4 && p.formant >= 0.5 && p.formant <= 2 && p.speed >= 0.25 && p.speed <= 4).toBe(true);
      expect(p.whisper >= 0 && p.whisper <= 1 && p.pauses >= 0.1 && p.vowels >= 0.5 && Math.abs(p.effort) <= 1).toBe(true);
      expect(Number.isFinite(engine.position)).toBe(true);
    }
    expect(energy).toBeGreaterThan(0);
    (engine.setParams as (p: unknown) => void)(null);
    (engine.setParams as (p: unknown) => void)('pitch');
  });

  it('survives malformed sources', () => {
    const good = phraseSource();
    const empty = { samples: new Float32Array(0), sampleRate: SR, positions: new Int32Array(0), periods: new Float32Array(0), voiced: new Uint8Array(0), f0Ref: 0 };
    const sources: ShifterSource[] = [
      empty,
      { ...empty, samples: new Float32Array(3).fill(0.5) },
      { ...good, periods: good.periods.map(() => NaN) },
      { ...good, periods: good.periods.map((p, i) => (i % 3 ? p : 0)), f0Ref: NaN },
      { ...good, periods: good.periods.subarray(0, 7) },
      { ...good, positions: good.positions.map((p, i) => (i % 5 ? p : p + 100000)) },
      { ...good, positions: good.positions.map(() => 5000) },
      { ...good, sampleRate: NaN },
    ];
    for (const [i, source] of sources.entries()) {
      for (const params of [{}, EVERYTHING, { speed: 4, pitch: 4, formant: 0.5, whisper: 1, double: 1, harmony: 1, pauses: 0.1 }]) {
        const r = render(source, params, { stereo: true, maxSeconds: 3 });
        expect(r.left.every(Number.isFinite) && r.right.every(Number.isFinite), `source ${i}`).toBe(true);
        expect(Number.isFinite(estimateOutputSamples(source, { speed: 1, pauses: 2, vowels: 1.5 }))).toBe(true);
      }
    }
    expect(estimateOutputSamples(good, { speed: NaN, pauses: Infinity, vowels: -3 })).toBeGreaterThan(0);
    expect(withFallbackMarks(empty).positions.length).toBeGreaterThan(0);
  });
});

describe('melody', () => {
  /** Pitch of each main-voice grain in cents relative to `hz`, with its output time in seconds. */
  const contour = (grains: GrainTrace[], hz: number) => mainGrains(grains).filter((g) => g.f0 > 0).map((g) => ({ t: g.time / SR, cents: 1200 * Math.log2(g.f0 / hz) }));

  /** Rate in Hz of a contour's oscillation, from its upward zero crossings. */
  function oscillationRate(points: { t: number; cents: number }[]): number {
    const crossings: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a.cents < 0 && b.cents >= 0) crossings.push(a.t + ((b.t - a.t) * -a.cents) / (b.cents - a.cents));
    }
    return (crossings.length - 1) / (crossings[crossings.length - 1] - crossings[0]);
  }

  it('bends the end of every phrase, and only the end', () => {
    const src = speech(SR, [voiced(1, 150), noise(0.4, QUIET), voiced(1, 150), silence(0.3)]);
    const plain = render(src);
    const bent = render(src, { endingSemitones: 4 });
    const info = annotateMarks(src);
    expect(info.phrases).toHaveLength(2);

    const ends: number[] = [];
    const starts: number[] = [];
    for (const g of mainGrains(bent.grains)) {
      if (g.f0 === 0) continue;
      const st = semitones(g.f0 / 150);
      if (info.toPhraseEnd[g.mark] <= 0.08) ends.push(st);
      // The first 300 ms of each 1 s phrase.
      if (info.toPhraseEnd[g.mark] >= 0.7) starts.push(st);
    }
    expect(ends.length).toBeGreaterThan(20);
    expect(starts.length).toBeGreaterThan(60);
    expect(Math.min(...ends)).toBeGreaterThan(3.3);
    expect(Math.max(...ends)).toBeLessThanOrEqual(4.0001);
    expect(Math.max(...starts.map(Math.abs))).toBeLessThan(0.2);

    // The same in the audio: the last 80 ms of each phrase, and its first 300 ms.
    const lastA = semitones(f0At(bent.left, 0.925, 1.0) / 150);
    const lastB = semitones(f0At(bent.left, 2.325, 2.4) / 150);
    const firstA = semitones(f0At(bent.left, 0.02, 0.3) / 150);
    const firstB = semitones(f0At(bent.left, 1.42, 1.7) / 150);
    console.log(`endings +4 st: last 80 ms ${lastA.toFixed(2)} / ${lastB.toFixed(2)} st (trace ${Math.min(...ends).toFixed(2)}..${Math.max(...ends).toFixed(2)}), first 300 ms ${firstA.toFixed(3)} / ${firstB.toFixed(3)} st`);
    for (const st of [lastA, lastB]) {
      expect(st).toBeGreaterThan(3.3);
      expect(st).toBeLessThan(4.0);
    }
    expect(Math.abs(firstA)).toBeLessThan(0.2);
    expect(Math.abs(firstB)).toBeLessThan(0.2);

    // A falling ending mirrors it, and neither changes the length.
    const fall = render(src, { endingSemitones: -4 });
    expect(semitones(f0At(fall.left, 0.925, 1.0) / 150)).toBeLessThan(-3.3);
    expect(bent.length).toBe(plain.length);
    expect(fall.length).toBe(plain.length);
    // The next phrase still starts where it did, to within one 5 ms noise grain.
    expect(Math.abs(soundingRange(bent.left.subarray(1.1 * SR), 0.01).first - soundingRange(plain.left.subarray(1.1 * SR), 0.01).first)).toBeLessThan(6 * MS);
  });

  it('tunes onto notes of the scale only, in every key and scale', () => {
    const src = voice(0.6, (t) => 110 + 130 * t);
    let grains = 0;
    let worst = 0;
    for (let key = 0; key < 12; key++) {
      for (let scale = 0; scale < TUNE_SCALES.length; scale++) {
        const allowed = new Set(TUNE_SCALES[scale].notes.map((n) => (n + key) % 12));
        const notes = new Set<number>();
        for (const g of mainGrains(render(src, { tune: 1, tuneGlideMs: 0, tuneKey: key, tuneScale: scale }).grains)) {
          const note = noteOf(g.f0);
          const nearest = Math.round(note);
          worst = Math.max(worst, Math.abs(note - nearest));
          if (!allowed.has(((nearest % 12) + 12) % 12)) throw new Error(`key ${key} scale ${TUNE_SCALES[scale].name}: landed on pitch class ${nearest % 12}`);
          notes.add(nearest);
          grains++;
        }
        // The 9-semitone glide visits several notes unless the scale has only one per octave.
        if (TUNE_SCALES[scale].notes.length > 1) expect(notes.size).toBeGreaterThan(2);
      }
    }
    console.log(`auto-tune: ${grains} grains over 12 keys x ${TUNE_SCALES.length} scales, worst distance from a scale note ${(worst * 100).toFixed(3)} cents`);
    expect(worst).toBeLessThan(0.001);
  });

  it('holds its note when the pitch sits on the border between two', () => {
    // Halfway between D3 and E flat 3, wobbling ±25 cents from one millisecond to the next.
    const border = 440 * Math.pow(2, (50.5 - 69) / 12);
    const random = rng(7);
    const wobble = Array.from({ length: 3000 }, () => (random() * 2 - 1) * 25);
    const src = voice(2, (t) => border * Math.pow(2, wobble[Math.floor(t * 1000)] / 1200));

    let naive = 0;
    for (let k = 1; k < src.periods.length; k++) if (Math.round(noteOf(SR / src.periods[k])) !== Math.round(noteOf(SR / src.periods[k - 1]))) naive++;
    const notes = mainGrains(render(src, { tune: 1, tuneGlideMs: 0, intonation: 1 }).grains).map((g) => Math.round(noteOf(g.f0)));
    let changes = 0;
    for (let i = 1; i < notes.length; i++) if (notes[i] !== notes[i - 1]) changes++;
    console.log(`auto-tune on a border: nearest-note snapping would switch ${naive} times, the engine switches ${changes} times`);
    expect(naive).toBeGreaterThan(50);
    expect(changes).toBe(0);
  });

  it('turns a glide into steps', () => {
    const src = voice(10, (t) => 110 + 8 * t);
    const out = renderMono(src, { tune: 1, tuneGlideMs: 0 });
    let onNote = 0;
    let windows = 0;
    for (let t = 0.2; t + 0.08 <= 9.8; t += 0.08) {
      const note = noteOf(f0At(out, t, t + 0.08));
      if (Math.abs(note - Math.round(note)) < 0.15) onNote++;
      windows++;
    }
    // Without tuning hardly any window is that close to a note.
    const dry = renderMono(src);
    let dryOnNote = 0;
    for (let t = 0.2; t + 0.08 <= 9.8; t += 0.08) {
      const note = noteOf(f0At(dry, t, t + 0.08));
      if (Math.abs(note - Math.round(note)) < 0.15) dryOnNote++;
    }
    console.log(`auto-tune glide 110-190 Hz: ${onNote} of ${windows} 80 ms windows within 15 cents of a semitone (untuned: ${dryOnNote})`);
    expect(onNote / windows).toBeGreaterThanOrEqual(0.9);
    expect(dryOnNote / windows).toBeLessThan(0.5);
  });

  it('slides between notes when the glide is longer', () => {
    const src = voice(4, (t) => 110 + 8 * t);
    const notes = (glide: number) => mainGrains(render(src, { tune: 1, tuneGlideMs: glide }).grains).map((g) => ({ t: g.time / SR, note: noteOf(g.f0) }));
    const biggestStep = (track: { note: number }[]) => Math.max(...track.slice(1).map((p, i) => Math.abs(p.note - track[i].note)));
    const hard = notes(0);
    const soft = notes(150);
    // Where the hard-tuned voice first changes note, and what the gliding voice does around then.
    const at = hard.findIndex((p, i) => i > 20 && Math.round(p.note) !== Math.round(hard[i - 1].note));
    const near = (track: { t: number; note: number }[], t: number) => track.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best)).note;
    // While the source glides, the gliding voice trails its note by a constant amount: measure the step from there.
    const before = near(soft, hard[at].t - 0.01);
    const early = near(soft, hard[at].t + 0.01) - before;
    const mid = near(soft, hard[at].t + 0.15) - before;
    const late = near(soft, hard[at].t + 0.6) - before;
    console.log(`auto-tune glide 150 ms: biggest grain-to-grain step ${biggestStep(soft).toFixed(3)} st (hard: ${biggestStep(hard).toFixed(3)} st); after a note change it has moved ${early.toFixed(2)} st at 10 ms, ${mid.toFixed(2)} at 150 ms, ${late.toFixed(2)} at 600 ms`);
    expect(biggestStep(hard)).toBeGreaterThan(0.9);
    expect(biggestStep(soft)).toBeLessThan(0.15);
    expect(early).toBeLessThan(0.2);
    // One time constant in: about 1 - 1/e of the semitone.
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(0.76);
    expect(late).toBeGreaterThan(0.9);
    expect(late).toBeLessThan(1.1);
  });

  it('keeps the glide time as it is heard when the voice is drawn out or slowed', () => {
    const src = voice(4, (t) => 110 + 8 * t);
    const near = (track: { t: number; note: number }[], t: number) => track.reduce((best, p) => (Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best)).note;
    const rows: string[] = [];
    for (const params of [{ vowels: 2 }, { speed: 0.5 }, { vowels: 2, speed: 2 }, { vowels: 0.6 }] as Partial<ShifterParams>[]) {
      const notes = (glide: number) => mainGrains(render(src, { ...params, tune: 1, tuneGlideMs: glide }).grains).map((g) => ({ t: g.time / SR, note: noteOf(g.f0) }));
      const hard = notes(0);
      const soft = notes(150);
      const at = hard.findIndex((p, i) => i > 20 && Math.round(p.note) !== Math.round(hard[i - 1].note));
      const before = near(soft, hard[at].t - 0.01);
      // 150 ms of output after the note change, whatever that is in the recording: one time constant.
      const mid = near(soft, hard[at].t + 0.15) - before;
      rows.push(`${JSON.stringify(params)} ${mid.toFixed(2)}`);
      expect(mid, JSON.stringify(params)).toBeGreaterThan(0.5);
      expect(mid, JSON.stringify(params)).toBeLessThan(0.78);
    }
    console.log(`auto-tune glide 150 ms, share of the step after 150 ms of output: ${rows.join(', ')}`);
  });

  it('sings one note when the melody is flattened and tuned', () => {
    const src = voice(1.5, (t) => 110 + 60 * t);
    const out = renderMono(src, { intonation: 0, tune: 1 });
    const note = noteOf(f0At(out, 0.3, 1.2));
    console.log(`melody 0 + auto-tune 1: ${(100 * (note - Math.round(note))).toFixed(2)} cents from note ${Math.round(note)}`);
    expect(Math.abs(note - Math.round(note))).toBeLessThan(0.05);
    // f0Ref 150 Hz is a little above D3 (146.8 Hz), which is where it lands.
    expect(Math.round(note)).toBe(50);
  });

  it('partial tuning pulls the pitch part of the way', () => {
    const src = voice(1, 150);
    const full = noteOf(f0At(renderMono(src, { tune: 1 }), 0.3, 0.8));
    const half = noteOf(f0At(renderMono(src, { tune: 0.5 }), 0.3, 0.8));
    const none = noteOf(f0At(renderMono(src, { tune: 0, tuneKey: 4, tuneScale: 2 }), 0.3, 0.8));
    expect(none).toBeCloseTo(noteOf(150), 2);
    expect(full).toBeCloseTo(50, 1);
    expect(half).toBeCloseTo((50 + noteOf(150)) / 2, 1);
  });

  it('keeps vibrato on top of auto-tune', () => {
    const src = voice(3, 150);
    const r = render(src, { tune: 1, vibratoCents: 100, vibratoRate: 5.5 });
    const cents = contour(r.grains, 440 * Math.pow(2, (50 - 69) / 12)).map((p) => p.cents);
    expect(Math.max(...cents)).toBeGreaterThan(95);
    expect(Math.min(...cents)).toBeLessThan(-95);
    expect(Math.abs(median(cents))).toBeLessThan(10);

    // In the audio: pitch in 30 ms windows swings well over a semitone peak to peak.
    const track: number[] = [];
    for (let t = 0.5; t < 2.5; t += 0.01) track.push(1200 * Math.log2(f0At(r.left, t, t + 0.03) / 146.83));
    console.log(`vibrato 100 cents over auto-tune: trace ${Math.min(...cents).toFixed(0)}..${Math.max(...cents).toFixed(0)} cents, audio ${Math.min(...track).toFixed(0)}..${Math.max(...track).toFixed(0)} cents`);
    expect(Math.max(...track) - Math.min(...track)).toBeGreaterThan(120);
  });

  it('keeps the harmony in the scale', () => {
    const src = voice(2, (t) => 110 + 40 * t);
    const major = new Set(TUNE_SCALES[1].notes);
    const r = render(src, { tune: 1, tuneGlideMs: 0, tuneKey: 0, tuneScale: 1, harmony: 1, harmonyInterval: 4 });
    // Note of the main voice at each mark (it may skip a mark the harmony uses: take the one before).
    const main = new Map<number, number>();
    let previous = 0;
    const sung = new Map(mainGrains(r.grains).map((g) => [g.mark, Math.round(noteOf(g.f0))]));
    for (let k = 0; k < src.positions.length; k++) main.set(k, (previous = sung.get(k) ?? previous));
    const intervals = new Set<number>();
    let worst = 0;
    let count = 0;
    for (const g of r.grains) {
      if (g.stream !== STREAM.harmony) continue;
      const note = noteOf(g.f0);
      const nearest = Math.round(note);
      worst = Math.max(worst, Math.abs(note - nearest));
      expect(major.has(((nearest % 12) + 12) % 12)).toBe(true);
      intervals.add(nearest - main.get(g.mark)!);
      count++;
    }
    console.log(`harmony +4 in C major: ${count} grains, intervals used ${[...intervals].sort().join(' and ')} semitones, worst ${(worst * 100).toFixed(1)} cents off a scale note`);
    expect(count).toBeGreaterThan(100);
    // A third above a major-scale note is major or minor depending on the note.
    expect([...intervals].sort()).toEqual([3, 4]);
    // The harmony wanders a few cents around its note, as a second singer would.
    expect(worst).toBeLessThan(0.08);

    // Chromatic tuning leaves the interval alone.
    const chromatic = render(src, { tune: 1, tuneGlideMs: 0, tuneScale: 0, harmony: 1, harmonyInterval: 4 });
    const mainNotes = new Map(mainGrains(chromatic.grains).map((g) => [g.mark, noteOf(g.f0)]));
    for (const g of chromatic.grains) if (g.stream === STREAM.harmony && mainNotes.has(g.mark)) expect(Math.abs(noteOf(g.f0) - mainNotes.get(g.mark)! - 4)).toBeLessThan(0.08);
  });

  it('wobbles at the vibrato rate', () => {
    const src = voice(4, 150);
    for (const rate of [3, 5.5, 9]) {
      const points = contour(render(src, { vibratoCents: 50, vibratoRate: rate }).grains, 150);
      const measured = oscillationRate(points);
      const depth = Math.max(...points.map((p) => p.cents));
      console.log(`vibrato ${rate} Hz, 50 cents: measured ${measured.toFixed(3)} Hz, depth ${depth.toFixed(1)} cents`);
      expect(Math.abs(measured - rate)).toBeLessThan(0.2);
      expect(depth).toBeGreaterThan(47);
      expect(depth).toBeLessThanOrEqual(50.001);
    }
    // And in the audio: the pitch of 30 ms windows crosses its mean at that rate.
    const out = renderMono(src, { vibratoCents: 100, vibratoRate: 5.5 });
    const track: { t: number; cents: number }[] = [];
    for (let t = 0.5; t < 3.5; t += 0.005) track.push({ t, cents: 1200 * Math.log2(f0At(out, t, t + 0.03) / 150) });
    expect(Math.abs(oscillationRate(track) - 5.5)).toBeLessThan(0.2);
    expect(Math.abs(median(track.map((p) => p.cents)))).toBeLessThan(10);
  });

  it('tremor is a bounded, repeatable 4-8 Hz shake around the same pitch', () => {
    const src = voice(6, 150);
    const r = render(src, { tremor: 1 });
    const points = contour(r.grains, 150);
    const cents = points.map((p) => p.cents);
    const period = SR / 150;
    const levels = mainGrains(r.grains).map((g) => db(g.gain / Math.sqrt(SR / g.f0 / period)));

    // Spectrum of the pitch contour, resampled to 200 Hz.
    const size = 1024;
    const re = new Float64Array(size);
    let at = 0;
    for (let i = 0; i < size; i++) {
      const t = 0.3 + i / 200;
      while (points[at + 1].t < t) at++;
      const a = points[at];
      const b = points[at + 1];
      re[i] = (a.cents + ((b.cents - a.cents) * (t - a.t)) / (b.t - a.t)) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    }
    let inBand = 0;
    let total = 0;
    for (let k = 1; k < size / 2; k++) {
      let cr = 0;
      let ci = 0;
      for (let i = 0; i < size; i++) {
        cr += re[i] * Math.cos((2 * Math.PI * k * i) / size);
        ci -= re[i] * Math.sin((2 * Math.PI * k * i) / size);
      }
      const hz = (k * 200) / size;
      total += cr * cr + ci * ci;
      if (hz >= 3.8 && hz <= 8.2) inBand += cr * cr + ci * ci;
    }
    const audio: number[] = [];
    for (let t = 0.5; t < 5.5; t += 0.02) audio.push(1200 * Math.log2(f0At(r.left, t, t + 0.04) / 150));
    console.log(
      `tremor 1: pitch ${Math.min(...cents).toFixed(1)}..${Math.max(...cents).toFixed(1)} cents (median ${median(cents).toFixed(2)}), level ${Math.min(...levels).toFixed(2)}..${Math.max(...levels).toFixed(2)} dB, ${((100 * inBand) / total).toFixed(1)}% of the motion in 4-8 Hz, audio median ${median(audio).toFixed(1)} cents`,
    );
    expect(Math.max(...cents.map(Math.abs))).toBeLessThanOrEqual(60);
    expect(Math.max(...cents.map(Math.abs))).toBeGreaterThan(40);
    expect(Math.max(...levels.map(Math.abs))).toBeLessThanOrEqual(3.0001);
    expect(Math.max(...levels.map(Math.abs))).toBeGreaterThan(2);
    expect(inBand / total).toBeGreaterThan(0.95);
    expect(Math.abs(median(cents))).toBeLessThan(5);
    expect(Math.abs(median(audio))).toBeLessThan(10);

    // Half the amount is half the shake, and the same render twice is the same audio.
    const halfCents = contour(render(src, { tremor: 0.5 }).grains, 150).map((p) => Math.abs(p.cents));
    expect(Math.max(...halfCents)).toBeLessThanOrEqual(30);
    expect(Math.max(...halfCents)).toBeGreaterThan(20);
    expect(Array.from(renderMono(src, { tremor: 1 }))).toEqual(Array.from(r.left));
  });
});

describe('delivery', () => {
  /** Output times (samples) of the first and last grain of every run of voiced / unvoiced main grains. */
  function runs(grains: GrainTrace[]): { voiced: boolean; start: number; end: number; firstMark: number; lastMark: number }[] {
    const out: { voiced: boolean; start: number; end: number; firstMark: number; lastMark: number }[] = [];
    for (const g of mainGrains(grains)) {
      const isVoiced = g.f0 > 0;
      const last = out[out.length - 1];
      if (last && last.voiced === isVoiced) {
        last.end = g.time;
        last.lastMark = g.mark;
      } else {
        out.push({ voiced: isVoiced, start: g.time, end: g.time, firstMark: g.mark, lastMark: g.mark });
      }
    }
    return out;
  }

  it('emphasis evens out or exaggerates the loudness contour', () => {
    const src = speech(SR, [voiced(1, 150, 1), noise(0.3, 0.00003), voiced(1, 150, 0.2512), silence(0.2)]);
    const measure = (emphasis: number) => {
      const out = renderMono(src, { emphasis });
      return { loud: rmsDb(out, 0.2 * SR, 0.8 * SR), soft: rmsDb(out, 1.5 * SR, 2.1 * SR), gap: rmsDb(out, 1.06 * SR, 1.24 * SR) };
    };
    const natural = measure(1);
    const even = measure(0);
    const strong = measure(2);
    console.log(
      `emphasis: loud-soft difference ${(even.loud - even.soft).toFixed(2)} dB at 0, ${(natural.loud - natural.soft).toFixed(2)} dB at 1, ${(strong.loud - strong.soft).toFixed(2)} dB at 2; gap ${(even.gap - natural.gap).toFixed(2)} / ${(strong.gap - natural.gap).toFixed(2)} dB`,
    );
    expect(natural.loud - natural.soft).toBeCloseTo(12, 0);
    expect(Math.abs(even.loud - even.soft)).toBeLessThanOrEqual(2);
    expect(Math.abs(strong.loud - strong.soft - 24)).toBeLessThanOrEqual(2);
    // The loud syllables are the reference: they stay where they were.
    expect(Math.abs(even.loud - natural.loud)).toBeLessThan(0.5);
    expect(Math.abs(strong.loud - natural.loud)).toBeLessThan(0.5);
    // The gap between the words never gets louder.
    expect(even.gap).toBeLessThanOrEqual(natural.gap + 0.1);
    expect(strong.gap).toBeLessThanOrEqual(natural.gap + 0.1);
  });

  it('diction moves consonants, not vowels or near-silent gaps', () => {
    // vowel, "s", vowel, a 100 ms closure with a trace of room noise, vowel
    const src = speech(SR, [voiced(0.6, 150), noise(0.3, 0.03), voiced(0.5, 150), noise(0.1, 0.00002), voiced(0.5, 150)]);
    const measure = (articulationDb: number) => {
      const out = renderMono(src, { articulationDb });
      return { vowel: rmsDb(out, 0.1 * SR, 0.5 * SR), consonant: rmsDb(out, 0.66 * SR, 0.86 * SR), closure: rmsDb(out, 1.43 * SR, 1.48 * SR), lastVowel: rmsDb(out, 1.6 * SR, 1.9 * SR) };
    };
    const plain = measure(0);
    const crisp = measure(6);
    const soft = measure(-6);
    console.log(
      `diction +6 dB: consonant ${(crisp.consonant - plain.consonant).toFixed(2)} dB, vowel ${(crisp.vowel - plain.vowel).toFixed(2)} dB, closure ${(crisp.closure - plain.closure).toFixed(2)} dB; -6 dB: consonant ${(soft.consonant - plain.consonant).toFixed(2)} dB`,
    );
    expect(Math.abs(crisp.consonant - plain.consonant - 6)).toBeLessThan(1);
    expect(Math.abs(soft.consonant - plain.consonant + 6)).toBeLessThan(1);
    for (const m of [crisp, soft]) {
      expect(Math.abs(m.vowel - plain.vowel)).toBeLessThan(0.5);
      expect(Math.abs(m.lastVowel - plain.lastVowel)).toBeLessThan(0.5);
      expect(Math.abs(m.closure - plain.closure)).toBeLessThan(0.5);
    }
  });

  it('clean turns down the room between words and leaves the words alone', () => {
    // -60 dBFS of room noise in a half-second gap.
    const src = speech(SR, [voiced(0.8, 150), noise(0.5, 0.00173), voiced(0.8, 150)]);
    const plain = renderMono(src);
    const cleaned = renderMono(src, { clean: 1 });
    const half = renderMono(src, { clean: 0.5 });
    const onset = soundingRange(plain.subarray(1.2 * SR), 0.01).first + 1.2 * SR;
    const gap = rmsDb(cleaned, 0.95 * SR, 1.25 * SR) - rmsDb(plain, 0.95 * SR, 1.25 * SR);
    const word = rmsDb(cleaned, 0.1 * SR, 0.7 * SR) - rmsDb(plain, 0.1 * SR, 0.7 * SR);
    const attack = rmsDb(cleaned, onset, onset + 10 * MS) - rmsDb(plain, onset, onset + 10 * MS);
    console.log(`clean 1: gap ${gap.toFixed(2)} dB (floor was ${rmsDb(plain, 0.95 * SR, 1.25 * SR).toFixed(1)} dBFS), words ${word.toFixed(3)} dB, first 10 ms of the next word ${attack.toFixed(3)} dB; clean 0.5: gap ${(rmsDb(half, 0.95 * SR, 1.25 * SR) - rmsDb(plain, 0.95 * SR, 1.25 * SR)).toFixed(2)} dB`);
    expect(Math.abs(gap + 24)).toBeLessThan(2);
    expect(Math.abs(rmsDb(half, 0.95 * SR, 1.25 * SR) - rmsDb(plain, 0.95 * SR, 1.25 * SR) + 12)).toBeLessThan(1.5);
    expect(Math.abs(word)).toBeLessThan(0.5);
    expect(Math.abs(attack)).toBeLessThan(1);
    // The gate holds on for a moment after the word: its tail is not chopped.
    expect(Math.abs(rmsDb(cleaned, 0.8 * SR, 0.84 * SR) - rmsDb(plain, 0.8 * SR, 0.84 * SR))).toBeLessThan(1);
    expect(Array.from(renderMono(src, { clean: 0 }))).toEqual(Array.from(plain));
  });

  it('stretches and shrinks pauses, and only pauses', () => {
    const src = speech(SR, [voiced(1, 150), noise(0.6, QUIET), voiced(1, 150)]);
    const measure = (pauses: number) => {
      const r = render(src, { pauses });
      const [first, gap, second] = runs(r.grains);
      expect(first.voiced && !gap.voiced && second.voiced).toBe(true);
      const quiet = soundingRange(r.left.subarray(first.end, second.start + 1), 0.005);
      return {
        gap: second.start - first.end,
        // The same from the audio alone: the stretch between the last and the first loud sample.
        heard: soundingRange(r.left.subarray(first.end + 400), 0.005).first + 400,
        first: first.end - first.start,
        second: second.end - second.start,
        length: r.length,
        predicted: estimateOutputSamples(src, { speed: 1, pauses, vowels: 1 }, { start: src.positions[first.lastMark], end: src.positions[second.firstMark] }),
        total: estimateOutputSamples(src, { speed: 1, pauses, vowels: 1 }),
        quiet,
      };
    };
    const natural = measure(1);
    for (const pauses of [0.5, 2, 0.25, 3]) {
      const m = measure(pauses);
      console.log(
        `pauses ${pauses}: gap ${(m.gap / MS).toFixed(0)} ms (map predicts ${(m.predicted / MS).toFixed(0)} ms, natural ${(natural.gap / MS).toFixed(0)} ms), voiced parts ${(m.first / MS).toFixed(0)} / ${(m.second / MS).toFixed(0)} ms, length ${m.length} vs estimate ${m.total}`,
      );
      expect(Math.abs(m.gap - m.predicted)).toBeLessThan(40 * MS);
      expect(Math.abs(m.heard - natural.heard - (m.predicted - natural.predicted))).toBeLessThan(40 * MS);
      expect(Math.abs(m.first - natural.first)).toBeLessThan(20 * MS);
      expect(Math.abs(m.second - natural.second)).toBeLessThan(20 * MS);
      // One grain (two periods at 150 Hz) plus the block the engine stops on.
      expect(m.length).toBeGreaterThanOrEqual(m.total);
      expect(m.length - m.total).toBeLessThan(2 * 107 + 128 + 1);
    }
    // The core of the 600 ms gap scales; its 50 ms edges keep close to their length.
    expect(Math.abs((measure(2).gap - natural.gap) / MS - 544)).toBeLessThan(40);
    expect(Math.abs((measure(0.5).gap - natural.gap) / MS + 278)).toBeLessThan(40);
    expect(natural.length).toBeGreaterThanOrEqual(src.samples.length);
  });

  it('drawl stretches vowels and leaves consonants crisp', () => {
    const word = [voiced(0.2, 150), noise(0.1, 0.03)];
    const src = speech(SR, [...word, ...word, ...word, ...word, ...word]);
    const natural = runs(render(src).grains);
    const r = render(src, { vowels: 1.5 });
    const slow = runs(r.grains);
    expect(slow.map((s) => s.voiced)).toEqual([true, false, true, false, true, false, true, false, true, false]);
    const vowels: number[] = [];
    const consonants: number[] = [];
    for (let i = 0; i + 1 < slow.length; i++) (slow[i].voiced ? vowels : consonants).push((slow[i + 1].start - slow[i].start) / MS);
    const before = (natural[2].start - natural[0].start) / MS;
    console.log(`drawl 1.5: vowels ${vowels.map((v) => v.toFixed(0)).join(', ')} ms, consonants ${consonants.map((v) => v.toFixed(0)).join(', ')} ms (a word was ${before.toFixed(0)} ms); pitch ${f0At(r.left, 0.06, 0.24).toFixed(2)} Hz`);
    for (const v of vowels) expect(Math.abs(v - 285)).toBeLessThan(20);
    for (const c of consonants) expect(Math.abs(c - 100)).toBeLessThan(15);
    expect(Math.abs(before - 300)).toBeLessThan(10);
    expect(Math.abs(f0At(r.left, 0.06, 0.24) - 150)).toBeLessThan(1);
    expect(Math.abs(f0At(r.left, 1.3, 1.5) - 150)).toBeLessThan(1);

    // Clipped vowels: shorter, consonants still untouched.
    const fast = runs(render(src, { vowels: 0.6 }).grains);
    expect(Math.abs((fast[1].start - fast[0].start) / MS - (30 + 170 * 0.6))).toBeLessThan(20);
    expect(Math.abs((fast[2].start - fast[1].start) / MS - 100)).toBeLessThan(15);

    // The first 30 ms of a vowel play at their recorded rate: the read position there moves 1:1.
    const onset = mainGrains(r.grains).filter((g) => g.f0 > 0 && g.time < slow[0].start + 30 * MS);
    const rate = (onset[onset.length - 1].sourcePos - onset[0].sourcePos) / (onset[onset.length - 1].time - onset[0].time);
    expect(rate).toBeGreaterThan(0.9);
  });

  it('predicts the length of a render for any speed, pauses and drawl', () => {
    const src = speech(SR, [silence(0.25), voiced(0.5, (t) => 130 + 40 * t), noise(0.08, 0.03), voiced(0.4, 170, 0.8, 0.25), noise(0.3, QUIET), voiced(0.6, 150)]);
    const random = rng(2024);
    let earliest = Infinity;
    let latest = -Infinity;
    for (let i = 0; i < 24; i++) {
      const params = i === 0 ? { speed: 1, pauses: 1, vowels: 1 } : { speed: 0.5 + 1.5 * random(), pauses: 0.25 + 2.75 * random(), vowels: 0.6 + 1.4 * random() };
      const out = renderMono(src, params);
      const estimate = estimateOutputSamples(src, params);
      // The clip ends in a vowel, so the last sounding sample is where the clip really ends.
      const sounding = soundingRange(out, 0.002).last + 1;
      earliest = Math.min(earliest, sounding - estimate);
      latest = Math.max(latest, out.length - estimate);
      expect(out.length - estimate, JSON.stringify(params)).toBeLessThanOrEqual(50 * MS);
      expect(sounding - estimate, JSON.stringify(params)).toBeGreaterThanOrEqual(-20 * MS);
    }
    console.log(`estimateOutputSamples over 24 random settings: the render stops at most ${(latest / MS).toFixed(1)} ms after the estimate; the sound ends at worst ${(earliest / MS).toFixed(1)} ms relative to it`);
    expect(estimateOutputSamples(src, { speed: 2, pauses: 1, vowels: 1 })).toBe(Math.ceil(src.samples.length / 2));
    expect(estimateOutputSamples(src, { speed: 1, pauses: 1, vowels: 1 }, { start: 4000, end: 12000 })).toBe(8000);
    expect(estimateOutputSamples(src, { speed: 1, pauses: 1, vowels: 1 }, { start: 12000, end: 4000 })).toBe(0);

    // It runs on every settings change: 2000 estimates of a five-minute clip's worth of marks must be quick.
    const word = [voiced(0.4, 150), noise(0.1, 0.03), voiced(0.3, 180), noise(0.2, QUIET)];
    const long = speech(SR, Array.from({ length: 60 }, () => word).flat());
    estimateOutputSamples(long, { speed: 1, pauses: 1, vowels: 1 });
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) estimateOutputSamples(long, { speed: 1 + (i % 7) / 10, pauses: 1 + (i % 5) / 10, vowels: 1 + (i % 3) / 10 });
    const each = (performance.now() - t0) / 2000;
    console.log(`estimateOutputSamples: ${(each * 1000).toFixed(0)} microseconds per call on a 60 s clip with ${long.positions.length} marks`);
    expect(each).toBeLessThan(2);
  });

  it('does not buzz when noise is slowed down', () => {
    const hop = 0.005 * SR;
    const hiss = speech(SR, [noise(4, 0.05)]);
    const slow = renderMono(hiss, { speed: 0.5 });
    const normal = renderMono(hiss);
    const buzz = autocorr(slow, hop, 1 * SR, 6 * SR);
    console.log(`noise at half speed: autocorrelation at the 5 ms grain lag ${buzz.toFixed(3)} (the old engine: 0.58), at 10 ms ${autocorr(slow, 2 * hop, SR, 6 * SR).toFixed(3)}; level ${(rmsDb(slow, SR, 6 * SR) - rmsDb(hiss.samples)).toFixed(2)} dB`);
    expect(Math.abs(buzz)).toBeLessThan(0.15);
    expect(Math.abs(autocorr(slow, 2 * hop, SR, 6 * SR))).toBeLessThan(0.15);
    expect(Math.abs(autocorr(renderMono(hiss, { speed: 0.3 }), hop, SR, 6 * SR))).toBeLessThan(0.15);
    expect(Math.abs(rmsDb(slow, SR, 6 * SR) - rmsDb(hiss.samples))).toBeLessThan(1.5);
    expect(slow.length / SR).toBeCloseTo(8, 1);
    // At full speed nothing repeats and the noise is rebuilt exactly.
    expect(correlation(hiss.samples, normal.subarray(40), SR, 3 * SR)).toBeGreaterThan(0.9999);

    // A clip without marks takes the same path.
    const unmarked = { ...hiss, positions: new Int32Array(0), periods: new Float32Array(0), voiced: new Uint8Array(0) };
    expect(Math.abs(autocorr(renderMono(unmarked, { speed: 0.5 }), hop, SR, 6 * SR))).toBeLessThan(0.15);
  });

  it('does not buzz when a pause is stretched', () => {
    const hop = 0.005 * SR;
    const src = speech(SR, [voiced(0.5, 150), noise(1, QUIET), voiced(0.5, 150)]);
    const natural = render(src);
    const [, pause] = runs(natural.grains);
    const r = render(src, { pauses: 3 });
    const [, gap] = runs(r.grains);
    const from = gap.start + 0.3 * SR;
    const to = gap.end - 0.3 * SR;
    const buzz = autocorr(r.left, hop, from, to);
    const level = rmsDb(r.left, from, to) - rmsDb(natural.left, pause.start + 0.3 * SR, pause.end - 0.3 * SR);
    console.log(`room noise in a pause stretched 3x (${((gap.end - gap.start) / SR).toFixed(2)} s): autocorrelation at the grain lag ${buzz.toFixed(3)}, level ${level.toFixed(2)} dB re the unstretched pause`);
    expect(to - from).toBeGreaterThan(1.5 * SR);
    expect(Math.abs(buzz)).toBeLessThan(0.15);
    expect(Math.abs(level)).toBeLessThan(1.5);
  });
});

describe('texture', () => {
  /** Positions of the pulses in a render of an impulse-train voice: the highest sample around each grain centre. */
  function pulses(x: Float32Array, grains: GrainTrace[], from: number, to: number): { at: number; peak: number }[] {
    const out: { at: number; peak: number }[] = [];
    for (const g of mainGrains(grains)) {
      if (g.time < from || g.time > to) continue;
      let at = 0;
      let peak = -Infinity;
      for (let i = Math.round(g.time) - 20; i <= Math.round(g.time) + 20; i++) {
        if (x[i] > peak) {
          peak = x[i];
          at = i;
        }
      }
      out.push({ at, peak });
    }
    return out;
  }
  const std = (values: number[]) => {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / values.length);
  };
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  /** 160 Hz at 16 kHz: exactly 100 samples per period. */
  const exact = () => speech(SR, [voiced(3, 160)], 160);

  it('rasp makes the pulses irregular in time and level without moving pitch or length', () => {
    const src = exact();
    const plain = render(src);
    const measure = (rasp: number) => {
      const r = render(src, { rasp });
      const all = mainGrains(r.grains);
      const grid = mainGrains(plain.grains);
      const picked = all.map((g, i) => ({ g, i })).filter(({ g }) => g.time > 0.3 * SR && g.time < 2.7 * SR);
      const grains = picked.map(({ g }) => g);
      const periods = grains.slice(1).map((g, i) => g.time - grains[i].time);
      // The clock is untouched, so grain i of the plain render marks where grain i would have been.
      const offsets = picked.map(({ g, i }) => g.time - grid[i].time);
      const levels = picked.map(({ g, i }) => db(g.gain / grid[i].gain));
      const heard = pulses(r.left, r.grains, 0.3 * SR, 2.7 * SR);
      const heardPeriods = heard.slice(1).map((p, i) => p.at - heard[i].at);
      const heardLevels = heard.map((p) => db(p.peak));
      return {
        jitter: std(periods) / 100,
        furthest: Math.max(...offsets.map(Math.abs)) / 100,
        meanPeriod: mean(periods),
        shimmer: Math.max(...levels.map(Math.abs)),
        heardJitter: std(heardPeriods) / 100,
        heardMeanPeriod: mean(heardPeriods),
        heardShimmer: std(heardLevels),
        length: r.length,
        level: steadyDb(r.left) - steadyDb(plain.left),
      };
    };
    const full = measure(1);
    const half = measure(0.5);
    const none = measure(0);
    console.log(
      `rasp 1: period deviation ${(100 * full.jitter).toFixed(2)}% rms (audio ${(100 * full.heardJitter).toFixed(2)}%), pulses up to ${(100 * full.furthest).toFixed(2)}% of a period off the grid, level up to ±${full.shimmer.toFixed(2)} dB (audio ${full.heardShimmer.toFixed(2)} dB rms); rasp 0.5: ${(100 * half.jitter).toFixed(2)}%, ±${half.shimmer.toFixed(2)} dB; mean period ${full.meanPeriod.toFixed(3)} (audio ${full.heardMeanPeriod.toFixed(3)}) samples; level ${full.level.toFixed(2)} dB`,
    );
    // Each pulse moves up to ±4% of the period, so period-to-period deviation is about 4% (3.3% rms).
    expect(full.furthest).toBeGreaterThan(0.036);
    expect(full.furthest).toBeLessThanOrEqual(0.04);
    expect(full.jitter).toBeGreaterThan(0.028);
    expect(full.jitter).toBeLessThan(0.04);
    expect(full.heardJitter).toBeGreaterThan(0.025);
    expect(full.heardJitter).toBeLessThan(0.045);
    expect(full.shimmer).toBeGreaterThan(2.3);
    expect(full.shimmer).toBeLessThanOrEqual(2.5);
    expect(full.heardShimmer).toBeGreaterThan(1.1);
    expect(full.heardShimmer).toBeLessThan(1.9);
    // Half the amount, half the deviation.
    expect(half.jitter / full.jitter).toBeGreaterThan(0.4);
    expect(half.jitter / full.jitter).toBeLessThan(0.6);
    expect(half.shimmer / full.shimmer).toBeGreaterThan(0.4);
    expect(half.shimmer / full.shimmer).toBeLessThan(0.6);
    expect(none.jitter).toBe(0);
    // Mean pitch and length are exact, not just close.
    expect(Math.abs(full.meanPeriod - 100) / 100).toBeLessThan(0.005);
    expect(Math.abs(full.heardMeanPeriod - 100) / 100).toBeLessThan(0.005);
    expect(Math.abs(full.length - plain.length) / plain.length).toBeLessThan(0.005);
    expect(Math.abs(full.level)).toBeLessThan(1.5);
  });

  it('growl adds a subharmonic without changing the pulse rate', () => {
    const src = exact();
    const plain = render(src);
    // Odd multiples of half the pitch: only a subharmonic puts energy there.
    const sub = (x: Float32Array) => {
      const spectrum = powerSpectrum(x, 0.5 * SR, 2.5 * SR);
      return 10 * Math.log10([80, 240, 400, 560, 720].reduce((sum, hz) => sum + bandPower(spectrum, SR, hz - 8, hz + 8), 1e-30));
    };
    const levels = [0, 0.25, 0.5, 0.75, 1].map((growl) => sub(renderMono(src, { growl })));
    const r = render(src, { growl: 1 });
    const grains = mainGrains(r.grains).filter((g) => g.time > 0.3 * SR && g.time < 2.7 * SR);
    const top = Math.max(...grains.map((g) => g.gain));
    const strong = grains.filter((g) => g.gain > 0.99 * top);
    const strongSpacing = strong.slice(1).map((g, i) => g.time - strong[i].time);
    const heard = pulses(r.left, r.grains, 0.3 * SR, 2.7 * SR);
    const heardSpacing = heard.slice(1).map((p, i) => p.at - heard[i].at);
    const loud = heard.filter((p) => p.peak > 0.7 * Math.max(...heard.map((h) => h.peak)));
    const loudSpacing = loud.slice(1).map((p, i) => p.at - loud[i].at);
    console.log(
      `growl 0..1: energy at odd multiples of F0/2 ${levels.map((l) => l.toFixed(1)).join(', ')} dB; at 1 the strong pulses are ${median(loudSpacing)} samples apart, all pulses ${mean(heardSpacing).toFixed(2)} on average (period 100), weak pulses ${(20 * Math.log10(Math.min(...grains.map((g) => g.gain)) / top)).toFixed(1)} dB; level ${(steadyDb(r.left) - steadyDb(plain.left)).toFixed(2)} dB`,
    );
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThan(levels[i - 1] + 0.5);
    expect(levels[4] - levels[0]).toBeGreaterThan(30);
    // Every other pulse stays strong, exactly two periods apart; the pulse rate itself is unchanged.
    expect(new Set(strongSpacing)).toEqual(new Set([200]));
    expect(Math.min(...loudSpacing)).toBeGreaterThanOrEqual(199);
    expect(Math.max(...loudSpacing)).toBeLessThanOrEqual(201);
    expect(Math.abs(mean(heardSpacing) - 100)).toBeLessThan(0.5);
    expect(Math.abs(mean(grains.slice(1).map((g, i) => g.time - grains[i].time)) - 100)).toBeLessThan(0.5);
    expect(r.length).toBe(plain.length);

    // Higher voices get a deeper division, so the rattle stays at 40-90 Hz.
    for (const [f0, order] of [[100, 2], [200, 3], [300, 4]]) {
      const g = mainGrains(render(speech(SR, [voiced(1, f0)], f0), { growl: 1 }).grains).filter((x) => x.time > 0.3 * SR);
      const peak = Math.max(...g.map((x) => x.gain));
      const kept = g.filter((x) => x.gain > 0.99 * peak);
      expect(Math.round(g.length / kept.length)).toBe(order);
      expect(f0 / order).toBeGreaterThanOrEqual(40);
      expect(f0 / order).toBeLessThanOrEqual(90);
    }
  });

  it('whisper removes the pitch and keeps the vowel', () => {
    // A broad resonance, whose ringing is over well inside the shortest pitch lag, so that what
    // the autocorrelation sees at 60-600 Hz is pitch and nothing else.
    for (const offset of [0, 0.25, 0.5]) {
      const src = speech(SR, [voiced(3, 150, 1, offset)], 150, 1234, [2000, 500]);
      const dry = pitchStrength(renderMono(src), SR, SR, 2 * SR);
      const whispered = pitchStrength(renderMono(src, { whisper: 1 }), SR, SR, 2 * SR);
      console.log(`whisper 1, marks ${offset} periods off the pulses: pitch strength ${whispered.toFixed(3)} (voiced: ${dry.toFixed(3)})`);
      expect(dry).toBeGreaterThan(0.9);
      expect(whispered).toBeLessThan(0.2);
    }

    // The 700 Hz vowel: noise through that resonance rings on by itself, so compare with exactly that.
    const random = rng(5);
    const reference = new Float32Array(3 * SR);
    const pole = Math.exp((-Math.PI * 120) / SR);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < reference.length; i++) {
      const y = random() * 2 - 1 + 2 * pole * Math.cos((2 * Math.PI * 700) / SR) * y1 - pole * pole * y2;
      y2 = y1;
      y1 = y;
      reference[i] = y;
    }
    const ringing = pitchStrength(reference, SR, SR, 2 * SR);
    for (const f0 of [80, 150, 300]) {
      for (const offset of [0, 0.25, 0.5]) {
        const src = speech(SR, [voiced(3, f0, 1, offset)], f0);
        const out = renderMono(src, { whisper: 1 });
        const period = Math.round(SR / f0);
        const atPitch = Math.max(...[1, 2, 3].map((m) => Math.abs(autocorr(out, m * period, SR, 2 * SR))));
        const strength = pitchStrength(out, SR, SR, 2 * SR);
        if (offset === 0) console.log(`whisper 1 at ${f0} Hz, 700 Hz vowel: autocorrelation at the pitch period and its multiples ${atPitch.toFixed(3)}, strongest anywhere ${strength.toFixed(3)} (noise through the same resonance: ${ringing.toFixed(3)})`);
        expect(atPitch).toBeLessThan(0.1);
        expect(strength).toBeLessThan(ringing + 0.05);
      }
    }
  });

  it('whisper keeps the resonance, loses the low end and holds its level at any pitch', () => {
    const low = (spectrum: Float64Array) => bandDb(spectrum, SR, 20, 300) - bandDb(spectrum, SR, 20, 8000);
    for (const f0 of [80, 100, 150, 220, 300]) {
      const levels: number[] = [];
      for (const offset of [0, 0.25, 0.5]) {
        const src = speech(SR, [voiced(3, f0, 1, offset)], f0);
        const dry = renderMono(src);
        const out = renderMono(src, { whisper: 1 });
        const half = renderMono(src, { whisper: 0.5 });
        const spectrum = powerSpectrum(out, 0.5 * SR, 2.5 * SR);
        const original = powerSpectrum(src.samples, 0.5 * SR, 2.5 * SR);
        const level = steadyDb(out) - steadyDb(src.samples);
        levels.push(level);
        if (offset === 0.25) {
          console.log(
            `whisper at ${f0} Hz: level ${level.toFixed(2)} dB re the clip (0.5: ${(steadyDb(half) - steadyDb(dry)).toFixed(2)} dB), strongest third-octave band ${strongestThirdOctave(spectrum, SR).centreHz.toFixed(0)} Hz (clip ${strongestThirdOctave(original, SR).centreHz.toFixed(0)} Hz), energy below 300 Hz ${low(spectrum).toFixed(1)} dB (clip ${low(original).toFixed(1)} dB)`,
          );
        }
        expect(Math.abs(level)).toBeLessThan(2);
        expect(Math.abs(steadyDb(half) - steadyDb(dry))).toBeLessThan(1.5);
        expect(Math.abs(steadyDb(half) - steadyDb(out))).toBeLessThan(1.5);
        expect(Math.abs(strongestThirdOctave(spectrum, SR).band - strongestThirdOctave(original, SR).band)).toBeLessThanOrEqual(1);
        expect(low(spectrum)).toBeLessThan(low(original) - 2);
        expect(Math.abs(out.length - dry.length)).toBeLessThanOrEqual(256);
      }
      // The level does not depend on where in the cycle the marks sit.
      expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(2.5);
    }
  });

  it('whisper and breath are silent on silence and leave consonants alone', () => {
    const src = voice(0.5, 150);
    const silent = { ...src, samples: new Float32Array(src.samples.length) };
    for (const params of [{ whisper: 1 }, { breath: 1 }, { whisper: 0.5, breath: 1, double: 1, harmony: 1 }]) {
      expect(renderMono(silent, params).every((v) => v === 0)).toBe(true);
    }

    const word = speech(SR, [voiced(0.5, 150), noise(0.3, 0.03), voiced(0.5, 150)]);
    const plain = renderMono(word);
    for (const params of [{ whisper: 1 }, { breath: 1 }]) {
      const out = renderMono(word, params);
      // Away from the vowels on either side the consonant is sample-for-sample what it was.
      let worst = 0;
      for (let i = Math.round(0.55 * SR); i < 0.75 * SR; i++) worst = Math.max(worst, Math.abs(out[i] - plain[i]));
      expect(worst).toBeLessThan(1e-7);
      expect(rms(out, 0.1 * SR, 0.4 * SR)).toBeGreaterThan(0.5 * rms(plain, 0.1 * SR, 0.4 * SR));
    }
  });

  it('breath mixes noise in under the voice', () => {
    const src = voice(3, 150);
    const plain = renderMono(src);
    // Between the harmonics of a clean voice there is almost nothing; breath fills that in.
    const between = (x: Float32Array) => {
      const spectrum = powerSpectrum(x, 0.5 * SR, 2.5 * SR);
      return 10 * Math.log10([3.5, 4.5, 5.5, 6.5].reduce((sum, h) => sum + bandPower(spectrum, SR, h * 150 - 15, h * 150 + 15), 1e-30));
    };
    const on = (x: Float32Array) => {
      const spectrum = powerSpectrum(x, 0.5 * SR, 2.5 * SR);
      return 10 * Math.log10([4, 5, 6].reduce((sum, h) => sum + bandPower(spectrum, SR, h * 150 - 15, h * 150 + 15), 1e-30));
    };
    const levels = [0, 0.5, 1].map((breath) => renderMono(src, { breath }));
    console.log(
      `breath 0 / 0.5 / 1: noise between harmonics ${levels.map((x) => between(x).toFixed(1)).join(' / ')} dB, harmonics ${levels.map((x) => on(x).toFixed(1)).join(' / ')} dB, pitch strength ${levels.map((x) => pitchStrength(x, SR, SR, 2 * SR).toFixed(2)).join(' / ')}, level ${levels.map((x) => (steadyDb(x) - steadyDb(plain)).toFixed(2)).join(' / ')} dB`,
    );
    expect(between(levels[1])).toBeGreaterThan(between(levels[0]) + 10);
    expect(between(levels[2])).toBeGreaterThan(between(levels[1]) + 3);
    expect(on(levels[2])).toBeLessThan(on(levels[0]) - 1.5);
    // Still clearly pitched, at the same pitch.
    expect(pitchStrength(levels[2], SR, SR, 2 * SR)).toBeGreaterThan(0.4);
    // (Searched between 100 and 200 Hz: under the noise, the vowel's own 700 Hz ringing rivals the pitch peak.)
    expect(Math.abs(estimateF0(levels[2], SR, 1 * SR, 2 * SR, 100, 200) - 150)).toBeLessThan(1);
  });

  it('effort tilts the voice and leaves consonants alone', () => {
    const src = speech(SR, [voiced(2, 150), noise(1, 0.05)]);
    const tilt = (x: Float32Array, from: number, to: number) => {
      const spectrum = powerSpectrum(x, from * SR, to * SR, 2048);
      return bandDb(spectrum, SR, 2000, 4000) - bandDb(spectrum, SR, 200, 400);
    };
    const plain = renderMono(src);
    const pressed = renderMono(src, { effort: 1 });
    const soft = renderMono(src, { effort: -1 });
    const up = tilt(pressed, 0.3, 1.8) - tilt(plain, 0.3, 1.8);
    const down = tilt(soft, 0.3, 1.8) - tilt(plain, 0.3, 1.8);
    const hissUp = tilt(pressed, 2.2, 2.9) - tilt(plain, 2.2, 2.9);
    const hissDown = tilt(soft, 2.2, 2.9) - tilt(plain, 2.2, 2.9);
    console.log(
      `effort +1 / -1: voiced 2-4 kHz vs 200-400 Hz ${up.toFixed(2)} / ${down.toFixed(2)} dB, noise ${hissUp.toFixed(3)} / ${hissDown.toFixed(3)} dB; voiced level ${(rmsDb(pressed, 0.3 * SR, 1.8 * SR) - rmsDb(plain, 0.3 * SR, 1.8 * SR)).toFixed(2)} / ${(rmsDb(soft, 0.3 * SR, 1.8 * SR) - rmsDb(plain, 0.3 * SR, 1.8 * SR)).toFixed(2)} dB`,
    );
    expect(Math.abs(up - 6.5)).toBeLessThan(1);
    expect(Math.abs(down + 6.5)).toBeLessThan(1);
    expect(Math.abs(hissUp)).toBeLessThan(0.5);
    expect(Math.abs(hissDown)).toBeLessThan(0.5);
    expect(Math.abs(tilt(renderMono(src, { effort: 0.5 }), 0.3, 1.8) - tilt(plain, 0.3, 1.8) - 3.3)).toBeLessThan(1);
    expect(Math.abs(f0At(pressed, 0.5, 1.5) - 150)).toBeLessThan(1);
  });

  // The output feeds a limiter, which would hide a level change: each control has to hold the level itself.
  it.each([
    ['whisper', { whisper: 1 }, 1.5],
    ['breath', { breath: 1 }, 1.5],
    ['rasp', { rasp: 1 }, 1.5],
    ['growl', { growl: 1 }, 1.5],
    ['tremor', { tremor: 1 }, 1.5],
    ['effort up', { effort: 1 }, 2],
    ['effort down', { effort: -1 }, 2],
    ['double', { double: 1 }, 1.5],
    ['double, wide and far detuned', { double: 1, width: 1, doubleDetuneCents: 50 }, 1.5],
    ['harmony an octave down', { harmony: 1, harmonyInterval: -12 }, 1.5],
    ['harmony a fourth down', { harmony: 1, harmonyInterval: -5 }, 1.5],
    ['harmony a third up', { harmony: 1, harmonyInterval: 4 }, 1.5],
    ['harmony a fifth up', { harmony: 1, harmonyInterval: 7 }, 1.5],
    ['vibrato', { vibratoCents: 100 }, 1.5],
    ['everything in the texture and layers modules', { whisper: 0.5, breath: 0.5, rasp: 1, growl: 1, tremor: 1, effort: 1, double: 1, harmony: 1 }, 2],
  ] as [string, Partial<ShifterParams>, number][])('keeps the level with %s at its extreme', (name, params, limit) => {
    const deltas: number[] = [];
    for (const f0 of [110, 150, 220]) {
      const src = speech(SR, [voiced(3, f0)], f0);
      deltas.push(steadyDb(renderMono(src, params)) - steadyDb(renderMono(src)));
    }
    console.log(`level with ${name}: ${deltas.map((d) => `${d >= 0 ? '+' : ''}${d.toFixed(2)}`).join(' / ')} dB at 110 / 150 / 220 Hz`);
    for (const d of deltas) expect(Math.abs(d)).toBeLessThanOrEqual(limit);
  });
});

describe('timbre on noise', () => {
  it('keeps consonants and room noise smooth and at their level when the timbre moves', () => {
    // Noise marks are 5 ms apart. Grains that shrank with the timbre left gaps between them: the
    // noise was chopped at 200 Hz (a buzz), and grains that grew piled up and lost level.
    const hiss = speech(SR, [noise(3, 0.05)]);
    const grainRate = SR / Math.round(SR * 0.005);
    /** How strongly the loudness of `x` pulses at the grain rate: 0 for steady noise, towards 1 for chopped. */
    const chop = (x: Float32Array) => {
      let re = 0;
      let im = 0;
      let sum = 0;
      for (let i = Math.round(0.5 * SR); i < Math.round(2.5 * SR); i++) {
        const e = x[i] * x[i];
        const a = (2 * Math.PI * grainRate * i) / SR;
        re += e * Math.cos(a);
        im += e * Math.sin(a);
        sum += e;
      }
      return (2 * Math.hypot(re, im)) / sum;
    };
    const source = rmsDb(hiss.samples, 0.5 * SR, 2.5 * SR);
    const rows: string[] = [];
    const checks: (() => void)[] = [];
    for (const st of [-6, -3, -1, 0, 1, 3, 6]) {
      const out = renderMono(hiss, { formant: Math.pow(2, st / 12) });
      const pulsing = chop(out);
      const level = rmsDb(out, 0.5 * SR, 2.5 * SR) - source;
      rows.push(`${st > 0 ? '+' : ''}${st}: ${pulsing.toFixed(3)}, ${level.toFixed(1)} dB`);
      checks.push(() => {
        expect(pulsing, `chopping at timbre ${st}`).toBeLessThan(0.06);
        // Reading between samples averages neighbours, which costs full-band white noise a third of
        // its power (1.8 dB); a real consonant, which has little at the very top, loses less.
        expect(Math.abs(level), `level at timbre ${st}`).toBeLessThan(st === 0 ? 0.1 : 2.2);
      });
    }
    console.log(`white noise by timbre (st: pulsing at the grain rate, level): ${rows.join(' | ')}`);
    for (const check of checks) check();
  });

  it('still moves the colour of the noise with the timbre', () => {
    // Noise with a peak at 2 kHz: a smaller vocal tract moves it up, a larger one down.
    const src = speech(SR, [noise(3, 0.05)]);
    const r = Math.exp((-Math.PI * 300) / SR);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < src.samples.length; i++) {
      const y = src.samples[i] + 2 * r * Math.cos((2 * Math.PI * 2000) / SR) * y1 - r * r * y2;
      y2 = y1;
      y1 = y;
      src.samples[i] = y * 0.1;
    }
    const peak = (x: ArrayLike<number>) => strongestThirdOctave(powerSpectrum(x, 0.5 * SR, 2.5 * SR), SR).centreHz;
    const natural = peak(renderMono(src));
    expect(peak(renderMono(src, { formant: Math.pow(2, 6 / 12) }))).toBeGreaterThan(natural * 1.25);
    expect(peak(renderMono(src, { formant: Math.pow(2, -6 / 12) }))).toBeLessThan(natural / 1.25);
  });
});

describe('layers', () => {
  it('tunes the doubles up and down by the detune', () => {
    const src = voice(2, (t) => 120 + 30 * t);
    for (const [detune, expected] of [[12, 12], [40, 40], [0, 3]]) {
      const r = render(src, { double: 1, doubleDetuneCents: detune });
      const up: number[] = [];
      const down: number[] = [];
      for (const g of r.grains) {
        if (g.stream !== STREAM.doubleUp && g.stream !== STREAM.doubleDown) continue;
        // At neutral settings the main voice's target for a mark is the mark's own pitch.
        (g.stream === STREAM.doubleUp ? up : down).push(1200 * Math.log2(g.f0 / (SR / src.periods[g.mark])));
      }
      expect(up.length).toBeGreaterThan(200);
      expect(down.length).toBeGreaterThan(200);
      for (const c of up) expect(c).toBeCloseTo(expected, 6);
      for (const c of down) expect(c).toBeCloseTo(-expected, 6);
    }
    // And in the audio: each double on its own channel is a few cents off the main voice.
    const steady = voice(3, 150);
    const wide = render(steady, { double: 1, doubleDetuneCents: 40, width: 1 }, { stereo: true });
    const side = new Float32Array(wide.length);
    for (let i = 0; i < side.length; i++) side[i] = wide.left[i] - wide.right[i];
    // Left minus right cancels the centred main voice and leaves the two doubles.
    const sideSpectrum = powerSpectrum(side, 0.5 * SR, 2.5 * SR, 16384);
    let peak = 0;
    for (let k = 1; k < sideSpectrum.length; k++) if (sideSpectrum[k] > sideSpectrum[peak]) peak = k;
    const peakHz = (peak * SR) / 16384;
    const fifth = 150 * 5;
    console.log(`doubles at ±40 cents: strongest line of left-right at ${peakHz.toFixed(1)} Hz (5th harmonic of the main voice: ${fifth} Hz, ±40 cents: ${(fifth * Math.pow(2, -40 / 1200)).toFixed(1)} / ${(fifth * Math.pow(2, 40 / 1200)).toFixed(1)} Hz)`);
    expect(Math.abs(Math.abs(1200 * Math.log2(peakHz / fifth)) - 40)).toBeLessThan(4);
  });

  it('spreads the doubles left and right by the width', () => {
    const src = voice(3, 150);
    const plain = renderMono(src);
    const wide = render(src, { double: 1, width: 1 }, { stereo: true });
    const narrow = render(src, { double: 1, width: 0 }, { stereo: true });
    const part = render(src, { double: 1, width: 0.5 }, { stereo: true });
    const similarity = (r: { left: Float32Array; right: Float32Array }) => correlation(r.left, r.right, 0.5 * SR, 2.5 * SR);
    const mono = renderMono(src, { double: 1, width: 1 });
    console.log(
      `double 1: left/right correlation ${similarity(wide).toFixed(3)} at width 1, ${similarity(part).toFixed(3)} at 0.5, ${similarity(narrow).toFixed(6)} at 0; mono sum ${(steadyDb(mono) - steadyDb(plain)).toFixed(2)} dB, left ${(steadyDb(wide.left) - steadyDb(plain)).toFixed(2)} dB, right ${(steadyDb(wide.right) - steadyDb(plain)).toFixed(2)} dB`,
    );
    expect(similarity(wide)).toBeLessThan(0.95);
    expect(similarity(part)).toBeGreaterThan(similarity(wide));
    expect(Array.from(narrow.right)).toEqual(Array.from(narrow.left));
    expect(Math.abs(steadyDb(mono) - steadyDb(plain))).toBeLessThan(1.5);
    expect(Math.abs(steadyDb(wide.left) - steadyDb(plain))).toBeLessThan(1.5);
    expect(Math.abs(steadyDb(wide.right) - steadyDb(plain))).toBeLessThan(1.5);
    // Nothing is a static comb: the delays of the layers drift, each within ±2 ms of its own.
    for (const [stream, base] of [[STREAM.doubleUp, 0.015], [STREAM.doubleDown, 0.025], [STREAM.harmony, 0.009]]) {
      const delays = Array.from({ length: 400 }, (_, i) => layerDelaySeconds(stream, i * 0.05, SR));
      expect(Math.min(...delays)).toBeGreaterThanOrEqual(base - 0.002);
      expect(Math.max(...delays)).toBeLessThanOrEqual(base + 0.002);
      expect(Math.max(...delays) - Math.min(...delays)).toBeGreaterThan(0.0015);
    }
    expect(layerDelaySeconds(STREAM.main, 1, SR)).toBe(0);
  });

  it('keeps consonants centred and free of combing', () => {
    const hiss = speech(SR, [noise(2, 0.05)]);
    const plain = render(hiss, {}, { stereo: true });
    const layered = render(hiss, { double: 1, harmony: 1, width: 1 }, { stereo: true });
    // No pitched grains, so the layers add nothing: left = right = the main voice, sample for sample.
    // (They do keep the engine running a moment longer, for the delayed grains they might have had.)
    expect(Array.from(layered.left.subarray(0, plain.length))).toEqual(Array.from(plain.left));
    expect(Array.from(layered.right.subarray(0, plain.length))).toEqual(Array.from(plain.left));
    expect(layered.left.subarray(plain.length).every((v) => v === 0)).toBe(true);
    expect(layered.length - plain.length).toBeLessThan(30 * MS);
    // Which means the long-term spectrum of the mono sum has no notches.
    const before = powerSpectrum(plain.left, 0.2 * SR, 1.8 * SR, 1024);
    const after = powerSpectrum(renderMono(hiss, { double: 1, harmony: 1 }), 0.2 * SR, 1.8 * SR, 1024);
    let deepest = 0;
    for (let k = 4; k < before.length - 4; k++) deepest = Math.min(deepest, 10 * Math.log10(after[k] / before[k]));
    expect(deepest).toBeGreaterThan(-0.01);

    // In a word, the consonant between two vowels stays centred and at its level.
    const word = speech(SR, [voiced(0.5, 150), noise(0.3, 0.03), voiced(0.5, 150)]);
    const dry = renderMono(word);
    const wet = render(word, { double: 1, harmony: 1, width: 1 }, { stereo: true });
    let side = 0;
    for (let i = Math.round(0.56 * SR); i < 0.78 * SR; i++) side = Math.max(side, Math.abs(wet.left[i] - wet.right[i]));
    expect(side).toBeLessThan(1e-7);
    expect(Math.abs(rmsDb(wet.left, 0.56 * SR, 0.78 * SR) - rmsDb(dry, 0.56 * SR, 0.78 * SR))).toBeLessThan(0.01);
    expect(Math.abs(rmsDb(wet.left, 0.1 * SR, 0.45 * SR) - rmsDb(dry, 0.1 * SR, 0.45 * SR))).toBeLessThan(1.5);
  });

  it('adds a harmony at the interval, growing with its level', () => {
    const src = voice(3, 150);
    // A fifth up: a line at 1.5 x 150 Hz, where the voice alone has nothing.
    const line = (harmony: number, hz: number, interval = 7) => bandDb(powerSpectrum(renderMono(src, { harmony, harmonyInterval: interval }), 0.5 * SR, 2.5 * SR, 8192), SR, hz - 5, hz + 5);
    const levels = [0, 0.25, 0.5, 1].map((h) => line(h, 225));
    console.log(`harmony +7 at level 0 / 0.25 / 0.5 / 1: line at 225 Hz ${levels.map((l) => l.toFixed(1)).join(' / ')} dB; -12: line at 75 Hz ${line(0, 75, -12).toFixed(1)} -> ${line(1, 75, -12).toFixed(1)} dB`);
    expect(levels[1]).toBeGreaterThan(levels[0] + 20);
    expect(levels[2]).toBeGreaterThan(levels[1] + 3);
    expect(levels[3]).toBeGreaterThan(levels[2] + 3);
    expect(line(1, 75, -12)).toBeGreaterThan(line(0, 75, -12) + 20);

    // It is re-spaced, not resampled: the resonance stays at 700 Hz however far the harmony is shifted.
    const high = renderMono(src, { harmony: 1, harmonyInterval: 12 });
    expect(strongestThirdOctave(powerSpectrum(high, 0.5 * SR, 2.5 * SR), SR).band).toBe(strongestThirdOctave(powerSpectrum(src.samples, 0.5 * SR, 2.5 * SR), SR).band);

    // It stays the interval that was asked for, however low that is and whatever the pitch and
    // timbre: an octave down must never fold back up into unison with the main voice.
    for (const [interval, params] of [
      [-12, {}],
      [-12, { pitch: Math.pow(2, -2 / 12) }],
      [-12, { pitch: 0.5 }],
      [-12, { formant: Math.pow(2, 3 / 12) }],
      [-5, { pitch: Math.pow(2, -5 / 12) }],
      [-12, { pitch: 2, formant: 0.75 }],
    ] as [number, Partial<ShifterParams>][]) {
      const main = 150 * (params.pitch ?? 1);
      const grains = render(src, { ...params, harmony: 1, harmonyInterval: interval }).grains.filter((g) => g.stream === STREAM.harmony);
      expect(grains.length).toBeGreaterThan(100);
      // Within the few cents the harmony wanders.
      for (const g of grains) expect(Math.abs(semitones(g.f0 / main) - interval), `interval ${interval} with ${JSON.stringify(params)}`).toBeLessThan(0.1);
    }
  });

  it('keeps every layer locked to the main voice through speed, pauses and drawl', () => {
    // 20 s, 20 pauses.
    const word = [voiced(0.45, (t: number) => 140 + 40 * t), noise(0.07, 0.03), voiced(0.2, 170), noise(0.28, QUIET)];
    const src = speech(SR, Array.from({ length: 20 }, () => word).flat());
    expect(annotateMarks(src).phrases).toHaveLength(20);
    const r = render(src, { speed: 0.8, pauses: 2, vowels: 1.5, double: 1, harmony: 1, whisper: 0.3 }, { maxSeconds: 60 });
    expect(r.length / SR).toBeGreaterThan(30);

    // Where the main voice was at any output time, from its own grains.
    const main = mainGrains(r.grains);
    let at = 0;
    const mainPosition = (time: number) => {
      if (time < main[at].time) at = 0;
      while (at + 2 < main.length && main[at + 1].time <= time) at++;
      const a = main[at];
      const b = main[at + 1];
      return a.sourcePos + ((b.sourcePos - a.sourcePos) * (time - a.time)) / (b.time - a.time);
    };
    const worst = [0, 0, 0, 0, 0];
    const counts = [0, 0, 0, 0, 0];
    for (const g of r.grains) {
      if (g.stream === STREAM.main) continue;
      const expected = mainPosition(g.time - layerDelaySeconds(g.stream, g.time / SR, SR) * SR);
      worst[g.stream] = Math.max(worst[g.stream], Math.abs(g.sourcePos - expected));
      counts[g.stream]++;
    }
    console.log(
      `layer sync over ${(r.length / SR).toFixed(1)} s (speed 0.8, pauses 2, drawl 1.5): furthest from the main voice's position ${worst.slice(1).map((w) => (w / MS).toFixed(4)).join(' / ')} ms (double up / double down / harmony / air), ${counts.slice(1).join(' / ')} grains`,
    );
    for (const stream of [STREAM.doubleUp, STREAM.doubleDown, STREAM.harmony, STREAM.air]) {
      expect(counts[stream]).toBeGreaterThan(1000);
      expect(worst[stream]).toBeLessThan(1 * MS);
    }
    // The last word is as far behind as the first: delays are 15 and 25 ms, give or take 2.
    const late = r.grains.filter((g) => g.stream === STREAM.doubleDown).slice(-50);
    for (const g of late) {
      const behind = (mainPosition(g.time) - g.sourcePos) / MS;
      expect(behind).toBeGreaterThan(0);
      expect(behind).toBeLessThan(27 * 1.6);
    }
  });

  it('switches layers on and off without a click', () => {
    const src = voice(4, 150);
    const engine = new PsolaEngine(src);
    engine.play();
    const out = new Float32Array(4 * SR);
    const block = new Float32Array(128);
    const changes: Record<number, Partial<ShifterParams>> = {
      100: { breath: 0.6 },
      150: { breath: 0, whisper: 0.5 },
      200: { whisper: 0 },
      // Pitched layers beat against the main voice by design, so for them only clicks are checked.
      250: { harmony: 1, harmonyInterval: 4 },
      300: { double: 1 },
      360: { harmony: 1, harmonyInterval: 7, breath: 1 },
      400: { double: 0, harmony: 0, breath: 0 },
    };
    for (let i = 0; i < 480 && engine.playing; i++) {
      if (changes[i]) engine.setParams(changes[i]);
      engine.render(block);
      out.set(block, i * 128);
    }
    // A click is a jump between neighbouring samples far beyond what the signal does anyway.
    const jump = (from: number, to: number) => {
      let top = 0;
      for (let i = from + 1; i < to; i++) top = Math.max(top, Math.abs(out[i] - out[i - 1]));
      return top;
    };
    const normal = jump(20 * 128, 90 * 128);
    const steady = rmsDb(out, 20 * 128, 90 * 128);
    const levels: number[] = [];
    for (let i = 90; i < 244; i++) levels.push(rmsDb(out, i * 128, (i + 4) * 128) - steady);
    console.log(`switching layers while playing: largest sample-to-sample step ${(jump(90 * 128, 470 * 128) / normal).toFixed(2)}x that of the plain voice; while breath and whisper come and go the 32 ms level stays within ${Math.min(...levels).toFixed(2)} .. ${Math.max(...levels).toFixed(2)} dB`);
    expect(jump(90 * 128, 470 * 128)).toBeLessThan(2 * normal);
    // Noise under a voice makes the short-term level wander a couple of dB by itself; a switch adds nothing to that.
    const within = (from: number, to: number) => levels.slice(from - 90, to - 90);
    const settled = [...within(110, 146), ...within(160, 196)];
    const switching = [...within(96, 110), ...within(146, 160), ...within(196, 210)];
    expect(Math.min(...switching)).toBeGreaterThan(Math.min(...settled) - 1);
    expect(Math.max(...switching)).toBeLessThan(Math.max(...settled) + 1);
    expect(Math.min(...levels)).toBeGreaterThan(-3);
    expect(Math.max(...levels)).toBeLessThan(3);
    // And once they are off again the output is the plain voice, exactly.
    const plain = renderMono(src);
    let worst = 0;
    for (let i = 430 * 128; i < 470 * 128; i++) worst = Math.max(worst, Math.abs(out[i] - plain[i]));
    expect(worst).toBeLessThan(1e-7);
  });
});

describe('transport', () => {
  /** 160 Hz at 16 kHz: exactly 100 samples per period, so a region can hold a whole number of periods. */
  const exact = (seconds: number) => speech(SR, [voiced(seconds, 160)], 160);

  it('loops a region: the position stays inside it and the output repeats', () => {
    const src = exact(3);
    const start = 8000;
    const end = 20800;
    const engine = new PsolaEngine(src);
    engine.loop = true;
    engine.setLoopRegion(start, end);
    engine.seek(start);
    engine.play();
    const out = new Float32Array(10 * SR);
    const block = new Float32Array(128);
    let lowest = Infinity;
    let highest = -Infinity;
    let wraps = 0;
    let last = start;
    for (let i = 0; i < out.length / 128; i++) {
      engine.render(block);
      out.set(block, i * 128);
      const position = engine.position;
      lowest = Math.min(lowest, position);
      highest = Math.max(highest, position);
      if (position < last) wraps++;
      last = position;
    }
    const period = estimateOutputSamples(src, engine.params, { start, end });
    const repeat = correlation(out.subarray(period, 9 * SR), out.subarray(2 * period, 9 * SR + period));
    console.log(`loop region ${start}..${end}: position stayed in ${lowest.toFixed(0)}..${highest.toFixed(0)}, wrapped ${wraps} times in 10 s, output repeats every ${period} samples with correlation ${repeat.toFixed(6)}`);
    expect(lowest).toBeGreaterThanOrEqual(start);
    expect(highest).toBeLessThanOrEqual(end);
    expect(highest).toBeGreaterThan(end - 300);
    expect(period).toBe(end - start);
    expect(wraps).toBe(Math.floor((10 * SR) / period));
    expect(repeat).toBeGreaterThan(0.9999);
    expect(engine.playing).toBe(true);

    // The same with the rate changed: the period is what the estimate says.
    const slow = new PsolaEngine(src);
    slow.setParams({ speed: 0.8, double: 1, harmony: 0.5 });
    slow.loop = true;
    slow.setLoopRegion(start, end);
    slow.seek(start);
    slow.play();
    const slowOut = new Float32Array(10 * SR);
    for (let i = 0; i < slowOut.length / 128; i++) {
      slow.render(block);
      slowOut.set(block, i * 128);
      expect(slow.position).toBeGreaterThanOrEqual(start);
      expect(slow.position).toBeLessThanOrEqual(end);
    }
    expect(estimateOutputSamples(src, slow.params, { start, end })).toBe(16000);
    expect(rms(slowOut, 9 * SR, 10 * SR)).toBeGreaterThan(0.5 * rms(slowOut, SR, 2 * SR));
  });

  it('loops the same region in bypass, sample for sample', () => {
    const src = phraseSource();
    const start = 3000;
    const end = 9123;
    const engine = new PsolaEngine(src);
    engine.setBypass(true);
    engine.loop = true;
    engine.setLoopRegion(start, end);
    engine.seek(start);
    engine.play();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    let wrong = 0;
    for (let i = 0; i < 400; i++) {
      engine.render(left, right);
      for (let j = 0; j < 128; j++) {
        const want = src.samples[start + ((i * 128 + j) % (end - start))];
        if (left[j] !== want || right[j] !== want) wrong++;
      }
      expect(engine.position).toBeGreaterThanOrEqual(start);
      expect(engine.position).toBeLessThanOrEqual(end);
    }
    expect(wrong).toBe(0);

    // A region shorter than 50 ms is ignored: the whole clip loops.
    const short = new PsolaEngine(src);
    short.setBypass(true);
    short.loop = true;
    short.setLoopRegion(1000, 1000 + 0.04 * SR);
    short.play();
    let furthest = 0;
    for (let i = 0; i < 400; i++) {
      short.render(left);
      furthest = Math.max(furthest, short.position);
    }
    expect(furthest).toBeGreaterThan(src.samples.length - 200);
    expect(short.playing).toBe(true);
  });

  it('plays past a region it was started behind, and into one it was started before', () => {
    const src = exact(2);
    const engine = new PsolaEngine(src);
    engine.loop = true;
    engine.setLoopRegion(8000, 16000);
    engine.seek(24000);
    engine.play();
    const block = new Float32Array(128);
    const seen: number[] = [];
    for (let i = 0; i < 300; i++) {
      engine.render(block);
      seen.push(engine.position);
    }
    // From 1.5 s to the end of the clip, then round the region.
    expect(Math.max(...seen.slice(0, 50))).toBeGreaterThan(28000);
    for (const position of seen.slice(80)) {
      expect(position).toBeGreaterThanOrEqual(8000);
      expect(position).toBeLessThanOrEqual(16000);
    }
    engine.seek(0);
    const early: number[] = [];
    for (let i = 0; i < 200; i++) {
      engine.render(block);
      early.push(engine.position);
    }
    expect(Math.min(...early.slice(0, 20))).toBeLessThan(3000);
    expect(Math.max(...early)).toBeLessThanOrEqual(16000);
    expect(Math.min(...early.slice(140))).toBeGreaterThanOrEqual(8000);
  });

  it('stops at the end of a region when not looping: this is how a selection is exported', () => {
    const src = phraseSource();
    const range = { start: 0.35 * SR, end: 1.1 * SR };
    for (const params of [{}, { speed: 0.7, pauses: 2, vowels: 1.4 }, { speed: 1.6, pitch: 1.3, double: 1 }]) {
      const r = render(src, params, {
        setup: (engine) => {
          engine.setLoopRegion(range.start, range.end);
          engine.seek(range.start);
        },
      });
      const estimate = estimateOutputSamples(src, { ...NEUTRAL_PARAMS, ...params }, range);
      const engine = new PsolaEngine(src);
      engine.setParams(params);
      engine.setLoopRegion(range.start, range.end);
      engine.seek(range.start);
      engine.play();
      const block = new Float32Array(128);
      while (engine.playing) engine.render(block);
      console.log(`selection 0.35-1.10 s with ${JSON.stringify(params)}: rendered ${r.length} samples, estimate ${estimate}; stopped at ${(engine.position / SR).toFixed(3)} s`);
      expect(engine.ended).toBe(true);
      expect(engine.position).toBe(range.end);
      // Nothing after the region's end was read.
      expect(Math.max(...mainGrains(r.grains).map((g) => g.sourcePos))).toBeLessThan(range.end);
      // Within one grain plus the drain (the layers' 27 ms and a block).
      expect(r.length).toBeGreaterThanOrEqual(estimate);
      expect(r.length - estimate).toBeLessThan(50 * MS);
      // Playing again starts the selection over.
      engine.play();
      expect(engine.position).toBe(range.start);
    }
    // Bypass obeys the same region.
    const bypassed = new PsolaEngine(src);
    bypassed.setBypass(true);
    bypassed.setLoopRegion(range.start, range.end);
    bypassed.seek(range.start);
    bypassed.play();
    const block = new Float32Array(128);
    let count = 0;
    while (bypassed.playing && count++ < 1000) bypassed.render(block);
    expect(bypassed.position).toBe(range.end);
    expect(count).toBe(Math.ceil((range.end - range.start + 1) / 128));
  });

  it('reports the audible position', () => {
    const src = voice(2, 150);
    const engine = new PsolaEngine(src);
    engine.setParams({ speed: 0.5, pitch: 1.5 });
    engine.seek(4000);
    engine.play();
    const block = new Float32Array(128);
    let previous = engine.position;
    expect(previous).toBe(4000);
    for (let i = 1; i <= 100; i++) {
      engine.render(block);
      const position = engine.position;
      expect(position).toBeGreaterThanOrEqual(previous);
      previous = position;
      // Half speed: 64 source samples per block, behind by the first grain's rise.
      if (i > 5) expect(Math.abs(position - (4000 + i * 64))).toBeLessThan(200);
    }
    engine.pause();
    engine.render(block);
    expect(block.every((v) => v === 0)).toBe(true);
    expect(engine.position).toBe(previous);
  });

  it('switches to and from the original without a gap', () => {
    const src = voice(3, 150);
    const engine = new PsolaEngine(src);
    engine.play();
    const out = new Float32Array(2 * SR);
    const block = new Float32Array(128);
    const positions: number[] = [];
    for (let i = 0; i < out.length / 128; i++) {
      if (i === 60 || i === 180) engine.setBypass(true);
      if (i === 120 || i === 200) engine.setBypass(false);
      engine.render(block);
      out.set(block, i * 128);
      positions.push(engine.position);
    }
    // Level in 4 ms steps: a gap would show as a dip.
    const steady = rmsDb(out, 0.1 * SR, 0.4 * SR);
    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 0.1 * SR; i + 64 < 1.9 * SR; i += 32) {
      const level = rmsDb(out, i, i + 107) - steady;
      lowest = Math.min(lowest, level);
      highest = Math.max(highest, level);
    }
    let backwards = 0;
    for (let i = 1; i < positions.length; i++) if (positions[i] < positions[i - 1] - 1) backwards++;
    console.log(`bypass on/off four times while playing: level over one period stays within ${lowest.toFixed(2)} .. ${highest.toFixed(2)} dB of the steady voice; position jumped back ${backwards} times`);
    expect(lowest).toBeGreaterThan(-3);
    expect(highest).toBeLessThan(3);
    expect(backwards).toBe(0);
    // In bypass the output is the source itself.
    const at = 100 * 128;
    const offset = Math.round(positions[100]) - (at + 128);
    let worst = 0;
    for (let i = 0; i < 128; i++) worst = Math.max(worst, Math.abs(out[at + i] - src.samples[at + i + offset]));
    expect(worst).toBe(0);
  });

  it('skips post-processing in bypass and resets it on seek', () => {
    // The post-processor belongs to another module; the engine's part is to drive it correctly.
    const src = voice(1, 150);
    const engine = new PsolaEngine(src);
    const post = (engine as unknown as { post: { process: (l: Float32Array, r?: Float32Array) => void; reset: () => void; setParams: (p: object) => void } }).post;
    const calls = { process: 0, stereo: 0, reset: 0, params: [] as object[] };
    const original = { process: post.process.bind(post), reset: post.reset.bind(post), setParams: post.setParams.bind(post) };
    post.process = (l, r) => {
      calls.process++;
      if (r) calls.stereo++;
      original.process(l, r);
    };
    post.reset = () => {
      calls.reset++;
      original.reset();
    };
    post.setParams = (p) => {
      calls.params.push(p);
      original.setParams(p);
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engine.render(l, r);
    expect(calls.process).toBe(0); // not playing
    engine.play();
    engine.render(l, r);
    engine.render(l);
    expect(calls.process).toBe(2);
    expect(calls.stereo).toBe(1);
    engine.setBypass(true);
    engine.render(l, r);
    expect(calls.process).toBe(2);
    engine.setBypass(false);
    engine.render(l, r);
    expect(calls.process).toBe(3);
    const resets = calls.reset;
    engine.seek(100);
    expect(calls.reset).toBe(resets + 1);
    engine.setParams({ pitch: 1.2 });
    expect(calls.params).toHaveLength(0);
    engine.setParams({ robot: 0.5, robotFreq: 80, deEssDb: 6, crush: 0.2 });
    expect(calls.params).toEqual([{ deEssDb: 6, robot: 0.5, robotFreq: 80, crush: 0.2 }]);
  });

  it('responds to a parameter change within 45 ms at 48 kHz', () => {
    const rate = 48000;
    const src = speech(rate, [voiced(4, 120)], 120);
    const engine = new PsolaEngine(src);
    const grains: GrainTrace[] = [];
    engine.trace = (g) => grains.push(g);
    engine.play();
    const out = new Float32Array(2 * rate);
    const block = new Float32Array(128);
    const change = 375 * 128;
    for (let i = 0; i < out.length / 128; i++) {
      if (i === 375) engine.setParams({ pitch: 2 });
      engine.render(block);
      out.set(block, i * 128);
    }
    const first = grains.find((g) => g.f0 > 200)!;
    const audible = (first.time - rate / 120 - change) / rate;
    const reference = renderMono(src, {}, { maxSeconds: 2 });
    let differs = change;
    while (differs < out.length && Math.abs(out[differs] - reference[differs]) < 1e-5) differs++;
    const settled = estimateF0(out, rate, change + 0.045 * rate, change + 0.145 * rate);
    console.log(`pitch x2 at 48 kHz: first grain at the new pitch is centred ${((1000 * (first.time - change)) / rate).toFixed(1)} ms after the change, the output first differs after ${((1000 * (differs - change)) / rate).toFixed(1)} ms (the old engine: 85 ms); pitch 45-145 ms after: ${settled.toFixed(1)} Hz`);
    expect(first.f0).toBeCloseTo(240, 3);
    expect((first.time - change) / rate).toBeLessThan(0.045);
    expect(audible).toBeLessThan(0.045);
    expect((differs - change) / rate).toBeLessThan(0.045);
    expect(Math.abs(settled - 240)).toBeLessThan(2);
    expect(Math.abs(estimateF0(out, rate, change - 0.2 * rate, change - 0.01 * rate) - 120)).toBeLessThan(1);
  });

  it('renders everything at once far faster than real time', () => {
    const rate = 48000;
    const word = [voiced(0.5, (t: number) => 110 + 60 * t), noise(0.1, 0.03), voiced(0.4, 180, 0.8, 0.25), noise(0.3, QUIET)];
    const src = speech(rate, Array.from({ length: 6 }, () => word).flat(), 140);
    const all: Partial<ShifterParams> = { ...EVERYTHING, tune: 1, whisper: 0.4, breath: 0.6, double: 1, harmony: 1, rasp: 1, growl: 1, tremor: 1, effort: 1, clean: 1, deEssDb: 6, robot: 0.3, crush: 0.2 };
    const run = (params: Partial<ShifterParams>) => {
      const engine = new PsolaEngine(src);
      engine.setParams(params);
      engine.loop = true;
      engine.play();
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      for (let i = 0; i < 400; i++) engine.render(l, r); // warm up the JIT
      let worst = 0;
      const blocks = (10 * rate) / 128;
      const t0 = performance.now();
      for (let i = 0; i < blocks; i++) {
        const b0 = performance.now();
        engine.render(l, r);
        worst = Math.max(worst, performance.now() - b0);
      }
      return { total: performance.now() - t0, worst };
    };
    const plain = run({});
    const full = run(all);
    const worstCase = run({ ...all, pitch: 2, formant: 0.5, speed: 2 });
    const budget = (128 / rate) * 1000;
    console.log(
      `10 s of 48 kHz stereo: neutral ${plain.total.toFixed(0)} ms (${(plain.total / 100).toFixed(2)}% of real time), every feature on ${full.total.toFixed(0)} ms (${(full.total / 100).toFixed(2)}%, worst 128-sample block ${full.worst.toFixed(3)} ms of a ${budget.toFixed(2)} ms budget), plus pitch x2 / formant 0.5 / speed 2: ${worstCase.total.toFixed(0)} ms (worst block ${worstCase.worst.toFixed(3)} ms)`,
    );
    expect(full.total).toBeLessThan(4000);
    expect(worstCase.total).toBeLessThan(4000);

    // The first block after a seek fills the whole look-ahead: it must still fit.
    const engine = new PsolaEngine(src);
    engine.setParams(all);
    engine.play();
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 500; i++) engine.render(l, r);
    const times: number[] = [];
    for (let k = 0; k < 200; k++) {
      engine.seek(10000 + k * 997);
      const t0 = performance.now();
      engine.render(l, r);
      times.push(performance.now() - t0);
      for (let i = 0; i < 3; i++) engine.render(l, r);
    }
    times.sort((a, b) => a - b);
    console.log(`first block after a seek, every feature on: median ${times[100].toFixed(3)} ms, 95th percentile ${times[190].toFixed(3)} ms`);
    expect(times[100]).toBeLessThan(budget);

    // Changing a control re-derives the per-mark tables: that happens on the audio thread too.
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) engine.setParams({ pitch: 1 + (i % 10) / 20, pauses: 1 + (i % 7) / 10, emphasis: 1 + (i % 5) / 10, tune: 1 });
    const each = (performance.now() - t0) / 200;
    console.log(`setParams with auto-tune, pauses and emphasis changing (${src.positions.length} marks): ${each.toFixed(3)} ms per call`);
    expect(each).toBeLessThan(budget);
  });
});
