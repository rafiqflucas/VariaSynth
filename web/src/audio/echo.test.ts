import { describe, expect, it } from 'vitest';
import { ECHO_MAX_MS, Echo, echoTailSeconds, type EchoParams } from './echo';
import { PARAMS } from './settings';

const SR = 48000;
const BLOCK = 128;

/** Runs `left`/`right` through the echo in render-quantum blocks. `between` is called before each block. */
function run(echo: Echo, left: Float32Array, right: Float32Array = left, between?: (frame: number) => void): { left: Float32Array; right: Float32Array } {
  const outL = new Float32Array(left.length);
  const outR = new Float32Array(left.length);
  for (let at = 0; at + BLOCK <= left.length; at += BLOCK) {
    between?.(at);
    echo.process(left.subarray(at, at + BLOCK), right.subarray(at, at + BLOCK), outL.subarray(at, at + BLOCK), outR.subarray(at, at + BLOCK));
  }
  return { left: outL, right: outR };
}

function make(params: EchoParams, sampleRate = SR): Echo {
  const echo = new Echo(sampleRate);
  echo.setParams(params, true);
  return echo;
}

const blocks = (seconds: number, sampleRate = SR) => Math.ceil((seconds * sampleRate) / BLOCK) * BLOCK;
const db = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-12));

function noise(length: number, seed = 1, gain = 0.5): Float32Array {
  const out = new Float32Array(length);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s / 2147483648 - 1) * gain;
  }
  return out;
}

function energy(x: Float32Array, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = Math.max(0, from); i < Math.min(x.length, to); i++) sum += x[i] * x[i];
  return sum;
}

function firstSound(x: Float32Array, from: number): number {
  for (let i = from; i < x.length; i++) if (x[i] !== 0) return i;
  return -1;
}

function peakIndex(x: Float32Array, from: number, to: number): number {
  let best = from;
  for (let i = from; i < to; i++) if (Math.abs(x[i]) > Math.abs(x[best])) best = i;
  return best;
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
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
    for (let start = 0; start < n; start += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k), wi = Math.sin(angle * k);
        const a = start + k, b = a + len / 2;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/**
 * Worst level (dB relative to the strongest bin) of anything above `aboveHz`, over overlapping
 * Hann-windowed frames of x[from, to).
 */
function worstAboveDb(x: Float32Array, from: number, to: number, aboveHz: number, sampleRate = SR): number {
  const size = 4096;
  let worst = -Infinity;
  for (let start = from; start + size <= to; start += size / 4) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    fft(re, im);
    let peak = 0, above = 0;
    for (let k = 1; k < size / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      if (p > peak) peak = p;
      if ((k * sampleRate) / size > aboveHz && p > above) above = p;
    }
    if (peak > 0) worst = Math.max(worst, 10 * Math.log10(above / peak + 1e-30));
  }
  return worst;
}

function tone(length: number, hz: number, gain = 0.5, fadeIn = 0.05): Float32Array {
  const out = new Float32Array(length);
  const ramp = fadeIn * SR;
  for (let i = 0; i < length; i++) {
    const g = i < ramp ? 0.5 - 0.5 * Math.cos((Math.PI * i) / ramp) : 1;
    out[i] = gain * g * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return out;
}

describe('Echo', () => {
  it('holds the longest echo time the settings allow', () => {
    expect(ECHO_MAX_MS).toBeGreaterThanOrEqual(PARAMS.echoTime.max);
    expect(PARAMS.echoFeedback.max).toBeLessThan(0.95);
  });

  it.each([
    [SR, 280, 0.5, 1],
    [SR, 50, 0.75, 1],
    [SR, 1000, 0.2, 0.6],
    [44100, 333, 0.35, 1],
  ])('repeats an impulse every echo time, each repeat `feedback` times the last (%i Hz, %i ms, feedback %f)', (sampleRate, timeMs, feedback, mix) => {
    const echo = make({ mix, timeMs, feedback }, sampleRate);
    const delay = Math.round((timeMs / 1000) * sampleRate);
    const repeats = 5;
    const input = new Float32Array(blocks((timeMs / 1000) * (repeats + 1.5), sampleRate));
    const at = 100;
    input[at] = 0.5;
    const out = run(echo, input).left;

    expect(out[at]).toBe(0.5);
    let previous = 0;
    for (let n = 1; n <= repeats; n++) {
      const expected = at + n * delay;
      // Spec: within one render block. The line is sample-exact, so the repeat must start on the
      // very sample; its peak moves a few samples later with every pass through the low-pass.
      expect(firstSound(out, expected - BLOCK), `start of repeat ${n}`).toBe(expected);
      expect(peakIndex(out, expected - BLOCK, expected + BLOCK) - expected, `peak of repeat ${n}`).toBeLessThanOrEqual(n);
      // The feedback low-pass smears each repeat but has unity gain at DC, so the sum of a repeat's
      // samples is its level with the low-pass allowed for.
      let sum = 0;
      for (let i = expected; i < expected + Math.min(delay, 2000) - 1; i++) sum += out[i];
      if (n === 1) expect(db(sum / (0.5 * mix)), 'level of the first repeat').toBeCloseTo(0, 1);
      else expect(Math.abs(db(sum / previous) - db(feedback)), `drop from repeat ${n - 1} to ${n}`).toBeLessThan(0.5);
      previous = sum;
    }
    // Nothing between the repeats.
    expect(energy(out, at + 1, at + delay)).toBe(0);
  });

  it('drops a low tone burst by the feedback from repeat to repeat', () => {
    const feedback = 0.6;
    const echo = make({ mix: 1, timeMs: 200, feedback });
    const delay = 0.2 * SR;
    const input = new Float32Array(blocks(1.5));
    const burst = 0.04 * SR;
    for (let i = 0; i < burst; i++) input[i] = 0.5 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / burst)) * Math.sin((2 * Math.PI * 200 * i) / SR);
    const out = run(echo, input).left;
    const levels = [1, 2, 3, 4, 5, 6].map((n) => 10 * Math.log10(energy(out, n * delay, n * delay + burst + 400)));
    expect(levels[0] - 10 * Math.log10(energy(input))).toBeCloseTo(0, 1);
    for (let n = 1; n < levels.length; n++) expect(Math.abs(levels[n] - levels[n - 1] - db(feedback))).toBeLessThan(0.5);
  });

  it('darkens each repeat: the feedback low-pass takes about 3 dB off 3.5 kHz per pass', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
    const delay = 0.1 * SR;
    const input = new Float32Array(blocks(0.5));
    input[0] = 1;
    const out = run(echo, input).left;
    const at3500 = (from: number) => {
      let re = 0, im = 0;
      for (let i = 0; i < 2048; i++) {
        re += out[from + i] * Math.cos((2 * Math.PI * 3500 * i) / SR);
        im += out[from + i] * Math.sin((2 * Math.PI * 3500 * i) / SR);
      }
      return db(Math.hypot(re, im));
    };
    expect(at3500(delay)).toBeCloseTo(0, 1);
    const perPass = at3500(3 * delay) - at3500(2 * delay) - db(0.75);
    expect(perPass).toBeGreaterThan(-4);
    expect(perPass).toBeLessThan(-2);
  });

  it.each([
    [100, 20],
    [1000, 20],
    [50, 5],
  ])('never grows at the highest feedback (%i ms, %i s)', (timeMs, seconds) => {
    const feedback = PARAMS.echoFeedback.max;
    const echo = make({ mix: 1, timeMs, feedback });
    const delay = Math.round((timeMs / 1000) * SR);
    const input = new Float32Array(blocks(seconds));
    input.set(noise(Math.round(Math.min(0.04 * SR, delay * 0.8)), 7));
    const out = run(echo, input).left;

    const windows = Math.floor(out.length / delay) - 1;
    let previous = energy(out, delay, 2 * delay);
    expect(previous).toBeGreaterThan(0);
    let peak = 0;
    for (let i = delay; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    expect(peak).toBeLessThanOrEqual(0.5);
    for (let n = 2; n <= windows; n++) {
      const e = energy(out, n * delay, (n + 1) * delay);
      // Each repeat must be quieter than the last by at least the feedback (the low-pass only removes more).
      expect(e, `repeat ${n}`).toBeLessThanOrEqual(previous * feedback * feedback * 1.0001);
      previous = e;
    }
    for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i])) throw new Error(`not finite at ${i}`);
  });

  it('has decayed 60 dB below the first repeat after echoTailSeconds', () => {
    for (const [timeMs, feedback] of [[100, 0.75], [280, 0.35], [400, 0], [1000, 0.75]]) {
      const tail = echoTailSeconds(timeMs, feedback);
      const delay = Math.round((timeMs / 1000) * SR);
      const echo = make({ mix: 1, timeMs, feedback });
      const input = new Float32Array(blocks(tail + 2 * (timeMs / 1000) + 0.1));
      // A low burst, so the low-pass does not help the tail along.
      const burst = 0.02 * SR;
      for (let i = 0; i < burst; i++) input[i] = 0.5 * Math.sin((Math.PI * i) / burst) * Math.sin((2 * Math.PI * 150 * i) / SR);
      const out = run(echo, input).left;
      const first = energy(out, delay, delay + burst);
      const after = Math.ceil(tail * SR) + burst;
      let worst = 0;
      for (let from = after; from + burst <= out.length; from += burst) worst = Math.max(worst, energy(out, from, from + burst));
      expect(10 * Math.log10(worst / first + 1e-30), `${timeMs} ms, feedback ${feedback}`).toBeLessThanOrEqual(-60);
      // ...and not long before: the tail estimate is not padded.
      const before = (Math.floor((tail * SR) / delay) - 1) * delay;
      if (feedback > 0) expect(10 * Math.log10(energy(out, before, before + burst) / first), `${timeMs} ms, feedback ${feedback}`).toBeGreaterThan(-60);
    }
    expect(echoTailSeconds(280, 0)).toBeCloseTo(0.28, 6);
    expect(echoTailSeconds(1000, 0.75)).toBeCloseTo(1 + Math.log(0.001) / Math.log(0.75), 6);
  });

  it('passes the signal bit for bit when the mix is 0', () => {
    const input = noise(blocks(0.5), 3);
    input[5] = -0;
    const right = noise(input.length, 4);
    const echo = make({ mix: 0, timeMs: 100, feedback: 0.75 });
    const out = run(echo, input, right);
    for (let i = 0; i < input.length; i++) {
      if (!Object.is(out.left[i], input[i]) || !Object.is(out.right[i], right[i])) throw new Error(`differs at ${i}`);
    }
  });

  it('feeds nothing into the line while the mix is 0', () => {
    const echo = make({ mix: 0, timeMs: 100, feedback: 0.75 });
    run(echo, noise(blocks(0.5), 5));
    echo.setParams({ mix: 1 });
    const out = run(echo, new Float32Array(blocks(1))).left;
    expect(energy(out)).toBe(0);
  });

  it('fades out when switched off, is then bit-exact, and comes back empty', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
    run(echo, noise(blocks(0.5), 6));
    echo.setParams({ mix: 0 });
    const silence = new Float32Array(blocks(0.5));
    const fading = run(echo, silence).left;
    // The repeats die away smoothly (no step), and within a fraction of a second they are gone.
    let step = 0;
    for (let i = 1; i < fading.length; i++) step = Math.max(step, Math.abs(fading[i] - fading[i - 1]));
    expect(step).toBeLessThan(1);
    expect(energy(fading, 0, 0.01 * SR)).toBeGreaterThan(0);
    expect(energy(fading, 0.25 * SR)).toBe(0);

    const input = noise(blocks(0.2), 8);
    const through = run(echo, input).left;
    for (let i = 0; i < input.length; i++) if (!Object.is(through[i], input[i])) throw new Error(`differs at ${i}`);
    echo.setParams({ mix: 1 });
    expect(energy(run(echo, silence).left)).toBe(0);
  });

  it('is silent within one block of reset()', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
    const ringing = run(echo, noise(blocks(0.5), 9)).left;
    expect(energy(ringing, ringing.length - BLOCK)).toBeGreaterThan(0);
    echo.reset();
    const out = run(echo, new Float32Array(blocks(1)));
    expect(energy(out.left)).toBe(0);
    expect(energy(out.right)).toBe(0);
    // It still echoes afterwards, at full level from the first sample (nothing fades back in).
    const input = new Float32Array(blocks(0.3));
    input[0] = 0.5;
    expect(run(echo, input).left[0.1 * SR]).toBeCloseTo(0.5, 6);
  });

  it('keeps the input out of the line for the hold time after a reset', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.5 });
    const hold = 512;
    echo.reset(hold);
    const input = new Float32Array(blocks(0.5));
    input.set(noise(hold, 10));
    // A marker well after the hold (and after the send has opened again) does repeat.
    const marker = hold + 0.05 * SR;
    input[marker] = 0.5;
    const out = run(echo, input).left;
    const delay = 0.1 * SR;
    expect(energy(out, delay, delay + hold)).toBe(0);
    expect(out[marker + delay]).toBeGreaterThan(0.45);
  });

  it('flush() fades the repeats out in 5 ms instead of cutting them, then leaves the line empty', () => {
    const ringing = () => {
      const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
      run(echo, tone(blocks(1.5), 100, 0.25));
      return echo;
    };
    // The input carries on (a seek during playback); only the repeats go.
    const carryOn = tone(blocks(1.5) + blocks(0.5), 100, 0.25).subarray(blocks(1.5));
    const largestStep = (x: Float32Array, to: number) => {
      let step = 0;
      for (let i = 1; i < to; i++) step = Math.max(step, Math.abs(x[i] - x[i - 1]));
      return step;
    };
    const hard = ringing();
    hard.reset();
    const cut = run(hard, carryOn).left;
    const soft = ringing();
    soft.flush();
    const faded = run(soft, carryOn).left;
    // The tone's own largest step is 0.25 × 2π × 100 / 48000 = 0.0033. The repeats sum to about three
    // times the tone, so cutting them is a jump of up to 0.75 at once (first sample) and fading them is not.
    const before = run(ringing(), carryOn).left;
    expect(Math.abs(cut[0] - before[0])).toBeGreaterThan(0.2);
    expect(largestStep(faded, 0.02 * SR)).toBeLessThan(0.012);
    console.log(`cutting a ringing echo: reset() jumps ${Math.abs(cut[0] - before[0]).toFixed(3)} in one sample, flush() never steps more than ${largestStep(faded, 0.02 * SR).toFixed(4)} (the ringing itself: ${largestStep(before, 0.02 * SR).toFixed(4)})`);
    expect(Math.abs(faded[0] - before[0])).toBeLessThan(0.01);
    // 5 ms later (to the end of that block) the output is the input alone, until its first new repeat.
    const done = Math.ceil((0.005 * SR) / BLOCK) * BLOCK;
    for (let i = done; i < 0.1 * SR; i++) if (faded[i] !== carryOn[i]) throw new Error(`repeats still sounding at ${i}`);
    expect(Math.abs(faded[done + 0.1 * SR + 100] - carryOn[done + 0.1 * SR + 100])).toBeGreaterThan(0);

    // With a hold, the input stays out of the line for that long after the fade.
    const held = ringing();
    const hold = 0.02 * SR;
    held.flush(hold);
    const out = run(held, carryOn).left;
    for (let i = done; i < done + hold + 0.1 * SR - 1; i++) if (out[i] !== carryOn[i]) throw new Error(`a repeat of held input at ${i}`);

    // Flushing an echo that is off does nothing and leaves nothing pending.
    const off = make({ mix: 0, timeMs: 100, feedback: 0.5 });
    off.flush();
    const through = run(off, carryOn).left;
    expect(through).toEqual(carryOn);
  });

  it('changes the echo time without a pitch chirp', () => {
    const input = tone(blocks(3), 1000);
    const change = blocks(1);
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.5 });
    const out = run(echo, input, input, (frame) => {
      if (frame === change) echo.setParams({ timeMs: 800 });
    }).left;
    // Spec: no component above 1.5 kHz. Measured: nothing within 60 dB of the tone.
    const crossfaded = worstAboveDb(out, change - 4096, change + SR, 1500);
    expect(crossfaded).toBeLessThan(-60);
    // The new time is in force 50 ms later: an impulse now repeats after 800 ms.
    const probe = new Float32Array(blocks(1));
    echo.reset();
    probe[0] = 0.5;
    expect(peakIndex(run(echo, probe).left, 1, probe.length)).toBe(0.8 * SR);

    // The same measurement does catch a tap that glides to the new time instead.
    const line = new Float32Array(65536);
    const glided = new Float32Array(input.length);
    let delay = 0.1 * SR;
    for (let i = 0; i < input.length; i++) {
      if (i >= change) delay += (0.8 * SR - delay) * (1 - Math.exp(-1 / (0.02 * SR)));
      const at = i - delay;
      const whole = Math.floor(at), frac = at - whole;
      const tap = line[whole & 65535] * (1 - frac) + line[(whole + 1) & 65535] * frac;
      line[i & 65535] = input[i] + tap * 0.5;
      glided[i] = input[i] + tap;
    }
    const chirp = worstAboveDb(glided, change - 4096, change + SR, 1500);
    expect(chirp).toBeGreaterThan(-30);
    console.log(`echo time 100 -> 800 ms under a 1 kHz tone: strongest component above 1.5 kHz ${crossfaded.toFixed(1)} dB re the tone (a gliding tap: ${chirp.toFixed(1)} dB)`);
  });

  it('stays chirp-free and bounded while the echo time is dragged continuously', () => {
    const input = tone(blocks(4), 1000, 0.25);
    const echo = make({ mix: 1, timeMs: 50, feedback: 0.75 });
    const from = blocks(1), to = blocks(3);
    const out = run(echo, input, input, (frame) => {
      // A new time every block, sweeping the whole range up and back.
      if (frame >= from && frame < to) {
        const t = (frame - from) / (to - from);
        echo.setParams({ timeMs: 50 * Math.pow(20, 1 - Math.abs(2 * t - 1)) });
      }
    }).left;
    const worst = worstAboveDb(out, from - 4096, out.length, 1500);
    expect(worst).toBeLessThan(-60);
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    // Dry 0.25 plus repeats that can sum to at most 0.25 / (1 - 0.75).
    expect(peak).toBeLessThanOrEqual(0.25 + 0.25 / (1 - 0.75));
    console.log(`echo time dragged 50 -> 1000 -> 50 ms over 2 s at feedback 0.75: strongest component above 1.5 kHz ${worst.toFixed(1)} dB re the tone, peak ${peak.toFixed(3)}`);
  });

  it('glides level and feedback changes instead of stepping', () => {
    const input = new Float32Array(blocks(1)).fill(0.5);
    const echo = make({ mix: 1, timeMs: 50, feedback: 0.5 });
    const change = blocks(0.5);
    const out = run(echo, input, input, (frame) => {
      if (frame === change) echo.setParams({ mix: 0.2, feedback: 0.1 });
    }).left;
    let step = 0;
    for (let i = change; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - out[i - 1]));
    // 0.8 of level change spread over a 15 ms time constant.
    expect(step).toBeLessThan(0.002);
    expect(out[out.length - 1]).toBeCloseTo(0.5 + 0.2 * (0.5 / (1 - 0.1)), 3);
  });

  it('keeps the two channels apart', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
    const left = noise(blocks(1), 11);
    const out = run(echo, left, new Float32Array(left.length));
    expect(energy(out.left, 0.1 * SR)).toBeGreaterThan(0);
    expect(energy(out.right)).toBe(0);
  });

  it('works in place', () => {
    const input = noise(blocks(0.5), 12);
    const expected = run(make({ mix: 0.7, timeMs: 60, feedback: 0.6 }), input).left;
    const echo = make({ mix: 0.7, timeMs: 60, feedback: 0.6 });
    const buffer = input.slice();
    const other = input.slice();
    for (let at = 0; at < buffer.length; at += BLOCK) echo.process(buffer.subarray(at, at + BLOCK), other.subarray(at, at + BLOCK), buffer.subarray(at, at + BLOCK), other.subarray(at, at + BLOCK));
    expect(buffer).toEqual(expected);
  });

  it('allocates nothing while processing', () => {
    const echo = make({ mix: 1, timeMs: 100, feedback: 0.75 });
    const inL = noise(BLOCK, 13), inR = noise(BLOCK, 14);
    const outL = new Float32Array(BLOCK), outR = new Float32Array(BLOCK);
    const originals = { Float32Array: globalThis.Float32Array, Float64Array: globalThis.Float64Array, Array: globalThis.Array, ArrayBuffer: globalThis.ArrayBuffer };
    let built = 0;
    const counting = <T extends object>(ctor: T): T =>
      new Proxy(ctor, {
        construct(target, args, newTarget) {
          built++;
          return Reflect.construct(target as never, args, newTarget);
        },
        apply(target, self, args) {
          built++;
          return Reflect.apply(target as never, self, args);
        },
      });
    const globals = globalThis as unknown as Record<string, unknown>;
    try {
      for (const [name, ctor] of Object.entries(originals)) globals[name] = counting(ctor);
      // Every state: running, time crossfade, parameter glide, switching off, off, switching on, reset.
      for (let block = 0; block < 4000; block++) {
        if (block === 500) echo.setParams({ timeMs: 700 });
        if (block === 1000) echo.setParams({ mix: 0.3, feedback: 0.2 });
        if (block === 1500) echo.setParams({ mix: 0 });
        if (block === 2500) echo.setParams({ mix: 1, timeMs: 50 });
        if (block === 3000) echo.reset(480);
        if (block === 3500) echo.flush(480);
        echo.process(inL, inR, outL, outR);
      }
    } finally {
      Object.assign(globals, originals);
    }
    expect(built).toBe(0);
  });
});
