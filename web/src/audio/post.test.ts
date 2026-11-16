import { describe, expect, it } from 'vitest';
import { CRUSH_MIN_RATE, Crossover, DE_ESS_SPLIT_HZ, NEUTRAL_POST, PostProcessor, crushBits, crushHold, type PostParams } from './post';
import { bandDb, db, powerSpectrum, rms, rmsDb, rng } from './psola-testkit';

/**
 * Nobody can listen to a unit test, so each effect is pinned by numbers: level in a band, the
 * frequencies a tone turns into, how many distinct values survive.
 */
const SR = 48000;

const sine = (hz: number, seconds: number, amplitude = 0.5, sampleRate = SR) => {
  const x = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < x.length; i++) x[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  return x;
};

/** Amplitude of the component at `hz` (Hann-windowed single-bin DFT). */
function tone(x: ArrayLike<number>, hz: number, from = 0, to = x.length, sampleRate = SR): number {
  const n = to - from;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    const a = (2 * Math.PI * hz * i) / sampleRate;
    re += x[from + i] * w * Math.cos(a);
    im -= x[from + i] * w * Math.sin(a);
  }
  // A Hann window halves the sum; a sine of amplitude A gives A/2 * n/2.
  return (4 * Math.hypot(re, im)) / n;
}

/** White noise through a two-pole resonance: a stand-in for an "s" when the centre is high. */
function hiss(seconds: number, centreHz: number, bandwidth: number, level: number, seed = 7): Float32Array {
  const random = rng(seed);
  const x = new Float32Array(Math.round(seconds * SR));
  const r = Math.exp((-Math.PI * bandwidth) / SR);
  const c1 = 2 * r * Math.cos((2 * Math.PI * centreHz) / SR);
  const c2 = -r * r;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = random() * 2 - 1 + c1 * y1 + c2 * y2;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  const scale = level / rms(x);
  for (let i = 0; i < x.length; i++) x[i] *= scale;
  return x;
}

/** Harmonics of `f0` up to `topHz` falling at 6 dB per octave: a vowel with no hiss in it. */
function vowel(seconds: number, f0: number, topHz: number, level: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR));
  for (let h = 1; h * f0 <= topHz; h++) {
    for (let i = 0; i < x.length; i++) x[i] += Math.sin((2 * Math.PI * h * f0 * i) / SR + h) / h;
  }
  const scale = level / rms(x);
  for (let i = 0; i < x.length; i++) x[i] *= scale;
  return x;
}

const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Runs `input` through a processor in worklet-sized blocks and returns the result. */
function run(params: Partial<PostParams>, input: Float32Array, right?: Float32Array, post = new PostProcessor(SR), block = 128): { left: Float32Array; right?: Float32Array } {
  post.setParams(params);
  const left = Float32Array.from(input);
  const r = right ? Float32Array.from(right) : undefined;
  for (let i = 0; i < left.length; i += block) post.process(left.subarray(i, i + block), r?.subarray(i, i + block));
  return { left, right: r };
}

const identical = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]) || v === b[i]);

describe('neutral and safety', () => {
  const speechy = concat(vowel(0.2, 150, 4000, 0.1), hiss(0.2, 7000, 3000, 0.1));

  it('leaves the audio bit-identical when every effect is off', () => {
    const out = run(NEUTRAL_POST, speechy, speechy);
    expect(identical(out.left, speechy)).toBe(true);
    expect(identical(out.right!, speechy)).toBe(true);
    // Also with a carrier frequency set but no robot mix.
    expect(identical(run({ robotFreq: 440 }, speechy).left, speechy)).toBe(true);
  });

  it('gives exact silence for silence, with everything on', () => {
    const out = run({ deEssDb: 12, robot: 1, robotFreq: 80, crush: 1 }, new Float32Array(4800), new Float32Array(4800));
    expect(out.left.every((v) => v === 0)).toBe(true);
    expect(out.right!.every((v) => v === 0)).toBe(true);
  });

  it('returns to exact silence after sound stops', () => {
    const post = new PostProcessor(SR);
    run({ deEssDb: 12, robot: 0.5, crush: 0.6 }, speechy, undefined, post);
    const tail = run({}, new Float32Array(SR), undefined, post).left;
    expect(tail.subarray(SR / 2).every((v) => v === 0)).toBe(true);
  });

  it('clamps parameters and ignores values that are not finite numbers', () => {
    const post = new PostProcessor(SR);
    post.setParams({ deEssDb: 99, robot: -3, robotFreq: 1e9, crush: 7 });
    expect(post.params).toEqual({ deEssDb: 24, robot: 0, robotFreq: 5000, crush: 1 });
    post.setParams({ deEssDb: NaN, robot: Infinity, robotFreq: 'x' as unknown as number, crush: undefined });
    expect(post.params).toEqual({ deEssDb: 24, robot: 0, robotFreq: 5000, crush: 1 });
  });

  it('never emits NaN or runs away, whatever it is fed', () => {
    const random = rng(99);
    const post = new PostProcessor(SR);
    const junk = [NaN, Infinity, -Infinity, -1, 0, 0.5, 1, 3, 1e9, undefined, null, 'a'] as unknown as number[];
    const pick = () => junk[Math.floor(random() * junk.length)];
    let worst = 0;
    for (let round = 0; round < 300; round++) {
      post.setParams({ deEssDb: pick(), robot: pick(), robotFreq: pick(), crush: pick() });
      if (round % 17 === 0) post.reset();
      const n = 1 + Math.floor(random() * 700);
      const left = new Float32Array(n);
      const right = round % 3 === 0 ? undefined : new Float32Array(n);
      for (let i = 0; i < n; i++) {
        left[i] = (random() * 2 - 1) * (round % 5 === 0 ? 4 : 0.5);
        if (right) right[i] = random() * 2 - 1;
      }
      post.process(left, right);
      for (const channel of [left, right]) {
        if (!channel) continue;
        for (let i = 0; i < n; i++) {
          expect(Number.isFinite(channel[i])).toBe(true);
          worst = Math.max(worst, Math.abs(channel[i]));
        }
      }
    }
    // Input peaks at 4; the ring modulator can add up to 4.6 dB on top.
    expect(worst).toBeLessThan(8);
  });

  it('is repeatable: the same input after reset() gives the same output', () => {
    const settings = { deEssDb: 9, robot: 0.7, robotFreq: 130, crush: 0.5 };
    const a = run(settings, speechy).left;
    const post = new PostProcessor(SR);
    run({ deEssDb: 3, robot: 1, robotFreq: 900, crush: 1 }, hiss(0.3, 5000, 2000, 0.3), undefined, post);
    post.reset();
    const b = run(settings, speechy, undefined, post).left;
    expect(identical(a, b)).toBe(true);
  });

  it('treats a mono buffer like either channel of the same sound in stereo', () => {
    const settings = { deEssDb: 12, robot: 0.6, robotFreq: 90, crush: 0.7 };
    const mono = run(settings, speechy).left;
    const stereo = run(settings, speechy, speechy);
    expect(identical(stereo.left, stereo.right!)).toBe(true);
    for (let i = 0; i < mono.length; i++) expect(stereo.left[i]).toBeCloseTo(mono[i], 5);
  });

  it('does not depend on how the audio is cut into blocks', () => {
    const settings = { deEssDb: 12, robot: 0.6, robotFreq: 90 };
    const a = run(settings, speechy, undefined, new PostProcessor(SR), 128).left;
    const b = run(settings, speechy, undefined, new PostProcessor(SR), 1000).left;
    let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    expect(worst).toBeLessThan(1e-6);
  });

  it('does not click when a control jumps', () => {
    // A steady low tone: any step in the output larger than the tone's own slope is a click.
    const x = sine(100, 1, 0.5);
    const slope = 0.5 * 2 * Math.PI * (100 / SR);
    for (const jump of [{ robot: 1, robotFreq: 30 }, { crush: 0.2 }, { deEssDb: 12 }] as Partial<PostParams>[]) {
      const post = new PostProcessor(SR);
      const out = Float32Array.from(x);
      for (let i = 0; i < out.length; i += 128) {
        if (i === 128 * 100) post.setParams(jump);
        if (i === 128 * 200) post.setParams(NEUTRAL_POST);
        post.process(out.subarray(i, i + 128));
      }
      let worst = 0;
      for (let i = 1; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i] - out[i - 1]));
      // The robot at 30 Hz adds its own (slow) slope; lo-fi at 0.2 holds a sample or two.
      expect(worst, JSON.stringify(jump)).toBeLessThan(slope * 4);
      // And the effect is fully gone again afterwards.
      expect(identical(out.subarray(128 * 300), x.subarray(128 * 300))).toBe(true);
    }
  });
});

describe('de-esser', () => {
  it('splits into two bands that sum back flat', () => {
    // Neutral skips the splitter, so measure the splitter itself.
    for (const hz of [100, 1000, 2500, DE_ESS_SPLIT_HZ, 5000, 9000, 16000]) {
      const split = new Crossover(SR, DE_ESS_SPLIT_HZ);
      const x = sine(hz, 0.5, 0.5);
      const sum = new Float32Array(x.length);
      const high = new Float32Array(x.length);
      for (let i = 0; i < x.length; i++) {
        split.split(x[i]);
        sum[i] = split.low + split.high;
        high[i] = split.high;
      }
      const from = SR / 10;
      expect(Math.abs(rmsDb(sum, from) - rmsDb(x, from)), `${hz} Hz`).toBeLessThan(0.05);
      // And the split is where it says: -6 dB at the corner, most of an "s" above it.
      const highDb = rmsDb(high, from) - rmsDb(x, from);
      if (hz === DE_ESS_SPLIT_HZ) expect(highDb).toBeCloseTo(-6.02, 1);
      if (hz >= 9000) expect(highDb).toBeGreaterThan(-0.5);
      if (hz <= 1000) expect(highDb).toBeLessThan(-40);
    }
  });

  const voicedPart = () => vowel(0.3, 150, 3000, 0.1);
  const essPart = () => hiss(0.3, 7000, 2500, 0.1);
  /** vowel, s, vowel, s, then a long vowel to watch the recovery on. */
  const phrase = (level = 1) => {
    const x = concat(voicedPart(), essPart(), voicedPart(), essPart(), vowel(0.6, 150, 3000, 0.1));
    for (let i = 0; i < x.length; i++) x[i] *= level;
    return x;
  };
  const span = (index: number) => ({ from: Math.round(index * 0.3 * SR + 0.05 * SR), to: Math.round((index + 1) * 0.3 * SR - 0.02 * SR) });
  /** Level of the sibilant band (6 to 10 kHz) in a stretch of audio, in dB. */
  const sibilance = (x: Float32Array, from: number, to: number) => bandDb(powerSpectrum(x, from, to), SR, 6000, 10000);

  it('turns the hiss of an "s" down by close to the amount set and leaves the vowels alone', () => {
    const x = phrase();
    for (const amount of [3, 6, 12]) {
      const y = run({ deEssDb: amount }, x).left;
      for (const s of [1, 3]) {
        const { from, to } = span(s);
        const cut = sibilance(x, from, to) - sibilance(y, from, to);
        // Just above the split only part of the sound is in the cut band, so a little under the maximum.
        expect(cut, `hiss cut at ${amount} dB`).toBeGreaterThan(amount - 1.5);
        expect(cut, `hiss cut at ${amount} dB`).toBeLessThan(amount + 0.2);
        // The "s" as a whole (it also has energy below the split) drops by most of that.
        expect(rmsDb(x, from, to) - rmsDb(y, from, to), `whole s at ${amount} dB`).toBeGreaterThan(amount * 0.55);
      }
      for (const v of [0, 2]) {
        const { from, to } = span(v);
        expect(Math.abs(rmsDb(x, from, to) - rmsDb(y, from, to)), `vowel at ${amount} dB`).toBeLessThan(0.5);
      }
    }
  });

  it('works the same on a recording 20 dB quieter', () => {
    const loud = phrase();
    const quiet = phrase(0.1);
    const yLoud = run({ deEssDb: 12 }, loud).left;
    const yQuiet = run({ deEssDb: 12 }, quiet).left;
    const { from, to } = span(1);
    const cutLoud = sibilance(loud, from, to) - sibilance(yLoud, from, to);
    const cutQuiet = sibilance(quiet, from, to) - sibilance(yQuiet, from, to);
    expect(Math.abs(cutLoud - cutQuiet)).toBeLessThan(0.5);
    expect(cutQuiet).toBeGreaterThan(10.5);
  });

  it('lets go within 150 ms of the end of an "s"', () => {
    const x = phrase();
    const y = run({ deEssDb: 12 }, x).left;
    // The last vowel starts at 1.2 s. Compare its level 150 ms in with the unprocessed one.
    const from = Math.round(1.35 * SR);
    const to = Math.round(1.45 * SR);
    expect(Math.abs(rmsDb(x, from, to) - rmsDb(y, from, to))).toBeLessThan(0.3);
  });

  it('does not dull a bright vowel', () => {
    // Strong harmonics all the way to 4 kHz (flat, not falling), nothing above 5 kHz.
    const x = new Float32Array(SR / 2);
    for (let h = 1; h * 200 <= 4000; h++) for (let i = 0; i < x.length; i++) x[i] += 0.02 * Math.sin((2 * Math.PI * h * 200 * i) / SR + h * h);
    const y = run({ deEssDb: 12 }, x).left;
    expect(rmsDb(x, SR / 10) - rmsDb(y, SR / 10)).toBeLessThan(1);
  });

  it('cuts the highs of the "s", not the whole "s"', () => {
    // An "s" with some low-frequency body under it: only the part above the split goes down.
    const body = sine(400, 0.3, 0.01);
    const ess = hiss(0.3, 8000, 2500, 0.1);
    const x = Float32Array.from(ess, (v, i) => v + body[i]);
    const y = run({ deEssDb: 12 }, x).left;
    const from = SR / 10;
    expect(Math.abs(db(tone(y, 400, from) / tone(x, 400, from)))).toBeLessThan(0.3);
    expect(sibilance(x, from, x.length) - sibilance(y, from, y.length)).toBeGreaterThan(10.5);
  });
});

describe('robot (ring modulator)', () => {
  it('turns a tone into the two side tones and removes the tone itself', () => {
    const x = sine(1000, 1, 0.5);
    const y = run({ robot: 1, robotFreq: 100 }, x).left;
    const from = SR / 10;
    // x * sqrt(2) * sin: each side tone has amplitude 0.5 * sqrt(2) / 2.
    expect(tone(y, 900, from)).toBeCloseTo(0.3536, 3);
    expect(tone(y, 1100, from)).toBeCloseTo(0.3536, 3);
    expect(tone(y, 1000, from)).toBeLessThan(0.001);
  });

  it('keeps the loudness steady across the mix', () => {
    const x = sine(1000, 1, 0.5);
    for (const robot of [0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      const y = run({ robot, robotFreq: 100 }, x).left;
      expect(Math.abs(rmsDb(y, SR / 10) - rmsDb(x, SR / 10)), `mix ${robot}`).toBeLessThan(0.1);
    }
  });

  it('keeps some of the tone at a partial mix', () => {
    const x = sine(1000, 1, 0.5);
    const y = run({ robot: 0.5, robotFreq: 100 }, x).left;
    const from = SR / 10;
    // dry 0.5, wet 0.5: both divided by sqrt(0.5).
    expect(tone(y, 1000, from)).toBeCloseTo(0.5 * 0.5 * Math.SQRT2, 3);
    expect(tone(y, 900, from)).toBeCloseTo(0.5 * 0.5 * (Math.SQRT2 / 2) * Math.SQRT2, 3);
  });

  it('follows the carrier frequency', () => {
    const x = sine(2000, 1, 0.5);
    for (const robotFreq of [20, 60, 440, 1000]) {
      const y = run({ robot: 1, robotFreq }, x).left;
      expect(tone(y, 2000 + robotFreq, SR / 10), `${robotFreq} Hz`).toBeCloseTo(0.3536, 2);
      expect(tone(y, 2000 - robotFreq, SR / 10), `${robotFreq} Hz`).toBeCloseTo(0.3536, 2);
    }
  });

  it('glides to a new carrier frequency instead of jumping', () => {
    const post = new PostProcessor(SR);
    const x = sine(2000, 0.5, 0.5);
    run({ robot: 1, robotFreq: 100 }, x, undefined, post);
    const y = run({ robotFreq: 400 }, sine(2000, 1, 0.5), undefined, post).left;
    // Settled on the new carrier well within 100 ms.
    expect(tone(y, 2400, SR / 10)).toBeCloseTo(0.3536, 2);
    expect(tone(y, 2100, SR / 10)).toBeLessThan(0.005);
  });
});

describe('lo-fi', () => {
  it('holds each sample for longer and uses fewer bits as the knob rises', () => {
    expect(crushHold(0, SR)).toBe(1);
    expect(crushHold(1, SR)).toBeCloseTo(SR / CRUSH_MIN_RATE, 9);
    // The same sound at any device rate: 4 kHz at full strength.
    expect(44100 / crushHold(1, 44100)).toBeCloseTo(CRUSH_MIN_RATE, 6);
    expect(crushHold(1, 2000)).toBe(1);
    // Half way is already a clearly lowered rate.
    expect(SR / crushHold(0.5, SR)).toBeLessThan(12000);
    expect(crushBits(0)).toBe(12);
    expect(crushBits(1)).toBe(5);
    for (let c = 0.1; c <= 1; c += 0.1) {
      expect(crushHold(c, SR)).toBeGreaterThan(crushHold(c - 0.1, SR));
      expect(crushBits(c)).toBeLessThan(crushBits(c - 0.1));
    }
  });

  it('leaves fewer distinct values in a ramp as it rises', () => {
    const ramp = new Float32Array(SR);
    for (let i = 0; i < ramp.length; i++) ramp[i] = (i / ramp.length) * 1.6 - 0.8;
    let last = Infinity;
    for (const crush of [0.25, 0.5, 0.75, 1]) {
      const distinct = new Set(run({ crush }, ramp).left).size;
      expect(distinct, `crush ${crush}`).toBeLessThan(last * 0.7);
      last = distinct;
    }
    // 5 bits, companded: at most 16 steps each side of zero, plus zero.
    expect(last).toBeLessThanOrEqual(33);
    expect(last).toBeGreaterThan(20);
  });

  it('adds the images that a 4 kHz sample rate gives a 1 kHz tone', () => {
    const x = sine(1000, 1, 0.25);
    const y = run({ crush: 1 }, x).left;
    const from = SR / 10;
    const base = tone(y, 1000, from);
    // Sample-and-hold at 4 kHz: images at 4k ± 1k and 8k ± 1k, falling like sin(x)/x.
    const sinc = (hz: number) => Math.abs(Math.sin((Math.PI * hz) / 4000) / ((Math.PI * hz) / 4000));
    for (const hz of [3000, 5000, 7000, 9000]) {
      // Within 1.5 dB: the coarse word length adds noise of its own on top of the images.
      expect(Math.abs(db(tone(y, hz, from) / base) - db(sinc(hz) / sinc(1000))), `${hz} Hz`).toBeLessThan(1.5);
    }
    // And nothing like that in the input.
    expect(tone(x, 3000, from)).toBeLessThan(1e-4);
  });

  it('distorts more as it rises', () => {
    const x = sine(1000, 1, 0.25);
    const from = SR / 10;
    let last = -Infinity;
    for (const crush of [0.05, 0.15, 0.25, 0.4, 0.55, 0.7, 0.85, 1]) {
      const y = run({ crush }, x).left;
      const fundamental = tone(y, 1000, from);
      const total = rms(y, from);
      // Energy that is not the 1 kHz tone, relative to the tone.
      const rest = Math.sqrt(Math.max(0, total * total - (fundamental * fundamental) / 2));
      const distortion = db(rest / (fundamental / Math.SQRT2));
      expect(distortion, `crush ${crush}`).toBeGreaterThan(last + 0.5);
      last = distortion;
    }
    expect(last).toBeGreaterThan(-12);
  });

  it('keeps the level steady, also for quiet speech (it must not gate)', () => {
    for (const hz of [317, 1000]) {
      for (const levelDb of [-6, -18, -30, -40]) {
        const x = sine(hz, 1, Math.SQRT2 * Math.pow(10, levelDb / 20));
        for (const crush of [0.1, 0.25, 0.5, 0.75, 1]) {
          const y = run({ crush }, x).left;
          expect(Math.abs(rmsDb(y, SR / 10) - rmsDb(x, SR / 10)), `${hz} Hz at ${levelDb} dBFS, crush ${crush}`).toBeLessThan(2);
        }
      }
      // A plain 5-bit staircase would silence anything under -30 dBFS. Here even -55 dBFS survives,
      // roughened by a few dB.
      const faint = sine(hz, 1, Math.SQRT2 * Math.pow(10, -55 / 20));
      expect(Math.abs(rmsDb(run({ crush: 1 }, faint).left, SR / 10) - rmsDb(faint, SR / 10)), `${hz} Hz at -55 dBFS`).toBeLessThan(5);
    }
  });

  it('adds no offset', () => {
    const x = sine(300, 1, 0.1);
    const y = run({ crush: 1 }, x).left;
    let mean = 0;
    for (let i = SR / 10; i < y.length; i++) mean += y[i];
    expect(Math.abs(mean / (y.length - SR / 10))).toBeLessThan(1e-3);
  });
});

describe('cost', () => {
  it('processes ten seconds of stereo with everything on in a small fraction of real time', () => {
    const left = hiss(10, 3000, 6000, 0.1, 3);
    const right = hiss(10, 3000, 6000, 0.1, 4);
    const post = new PostProcessor(SR);
    post.setParams({ deEssDb: 12, robot: 0.5, robotFreq: 80, crush: 0.5 });
    const start = performance.now();
    for (let i = 0; i < left.length; i += 128) post.process(left.subarray(i, i + 128), right.subarray(i, i + 128));
    const ms = performance.now() - start;
    console.log(`post-processing 10 s of 48 kHz stereo, everything on: ${ms.toFixed(0)} ms (${(ms / 100).toFixed(2)}% of real time)`);
    expect(ms).toBeLessThan(1000);
  });
});
