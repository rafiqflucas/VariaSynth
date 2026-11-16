/**
 * Per-sample effects that run inside the voice-shifter worklet, after the grain engine and before the
 * Web Audio effects chain. They live here (rather than as audio nodes) so they are unit-testable and
 * render identically in live playback and offline export.
 *
 * Order: de-ess, robot, lo-fi. An effect that is off is skipped, so neutral settings leave the audio
 * bit-identical.
 */

export interface PostParams {
  /** Maximum cut in dB (>= 0) applied to the band above ~3.5 kHz while it dominates ("s", "sh"). */
  deEssDb: number;
  /** 0..1 ring-modulator mix. */
  robot: number;
  /** Ring-modulator carrier frequency in Hz. */
  robotFreq: number;
  /** 0..1 bit-depth and sample-rate reduction. */
  crush: number;
}

export const NEUTRAL_POST: PostParams = { deEssDb: 0, robot: 0, robotFreq: 60, crush: 0 };

/** Where the de-esser splits the voice. Sibilants live above it; vowels almost entirely below. */
export const DE_ESS_SPLIT_HZ = 3500;
/**
 * The de-esser acts on how much of the sound is in the high band, not on how loud it is, so it works
 * the same on a quiet recording. Below the first share (in dB) nothing happens; from the second on
 * the full cut applies. A vowel sits around -20 dB or lower, an "s" within a few dB of 0.
 */
const DE_ESS_START_DB = -14;
const DE_ESS_FULL_DB = -4;

/** The lo-fi effect lowers the sample rate to this at full strength, whatever the device's own rate. */
export const CRUSH_MIN_RATE = 4000;
/** Word length at the lightest and the heaviest lo-fi setting (companded, so quiet speech survives). */
const CRUSH_MAX_BITS = 12;
const CRUSH_MIN_BITS = 5;
/** Below this the lo-fi effect fades in over the dry signal; from here up it is all that is heard. */
const CRUSH_FULL_MIX = 0.25;
/** Bends the lo-fi knob so that its first half is already clearly audible. */
const CRUSH_CURVE = 0.6;
const MU = 255;
const LOG1P_MU = Math.log(1 + MU);

/** Time for a mix control to travel its whole range, so a jump in a parameter cannot click. */
const RAMP_SECONDS = 0.02;
/** Filter and envelope state below this is treated as zero: denormal numbers are slow. */
const TINY = 1e-20;

const finite = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

/** Lo-fi sample-and-hold length in samples for a knob position 0..1. */
export function crushHold(crush: number, sampleRate: number): number {
  return Math.max(1, Math.pow(Math.max(1, sampleRate / CRUSH_MIN_RATE), Math.pow(crush, CRUSH_CURVE)));
}

/** Lo-fi word length in bits for a knob position 0..1. */
export function crushBits(crush: number): number {
  return CRUSH_MAX_BITS - (CRUSH_MAX_BITS - CRUSH_MIN_BITS) * Math.pow(crush, CRUSH_CURVE);
}

/**
 * Fourth-order Linkwitz-Riley crossover for one channel. `low + high` has exactly the magnitude of
 * the input at every frequency (the two bands stay in phase), so turning `high` down gives a smooth
 * shelf with no bump at the crossover.
 */
export class Crossover {
  low = 0;
  high = 0;

  private readonly lb0: number;
  private readonly lb1: number;
  private readonly hb0: number;
  private readonly hb1: number;
  private readonly a1: number;
  private readonly a2: number;
  // Two state values for each of the four biquads: low-pass twice, high-pass twice.
  private l1 = 0;
  private l2 = 0;
  private l3 = 0;
  private l4 = 0;
  private h1 = 0;
  private h2 = 0;
  private h3 = 0;
  private h4 = 0;

  constructor(sampleRate: number, hz: number) {
    // Keep the corner under Nyquist for very low sample rates.
    const w = (2 * Math.PI * Math.min(hz, sampleRate * 0.4)) / sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    this.lb0 = (1 - cos) / 2 / a0;
    this.lb1 = (1 - cos) / a0;
    this.hb0 = (1 + cos) / 2 / a0;
    this.hb1 = -(1 + cos) / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  reset(): void {
    this.l1 = this.l2 = this.l3 = this.l4 = 0;
    this.h1 = this.h2 = this.h3 = this.h4 = 0;
    this.low = this.high = 0;
  }

  split(x: number): void {
    const { lb0, lb1, hb0, hb1, a1, a2 } = this;
    let y = lb0 * x + this.l1;
    this.l1 = lb1 * x - a1 * y + this.l2;
    this.l2 = lb0 * x - a2 * y;
    const low = lb0 * y + this.l3;
    this.l3 = lb1 * y - a1 * low + this.l4;
    this.l4 = lb0 * y - a2 * low;
    this.low = low;

    y = hb0 * x + this.h1;
    this.h1 = hb1 * x - a1 * y + this.h2;
    this.h2 = hb0 * x - a2 * y;
    const high = hb0 * y + this.h3;
    this.h3 = hb1 * y - a1 * high + this.h4;
    this.h4 = hb0 * y - a2 * high;
    this.high = high;
  }

  /** Call once per block: stops the state from decaying into denormal numbers during silence. */
  flush(): void {
    if (Math.abs(this.l1) < TINY) this.l1 = 0;
    if (Math.abs(this.l2) < TINY) this.l2 = 0;
    if (Math.abs(this.l3) < TINY) this.l3 = 0;
    if (Math.abs(this.l4) < TINY) this.l4 = 0;
    if (Math.abs(this.h1) < TINY) this.h1 = 0;
    if (Math.abs(this.h2) < TINY) this.h2 = 0;
    if (Math.abs(this.h3) < TINY) this.h3 = 0;
    if (Math.abs(this.h4) < TINY) this.h4 = 0;
  }
}

/** Companded quantiser: steps are fine near zero and coarse near full scale, so it never gates. */
function quantise(x: number, levels: number): number {
  const a = Math.abs(x);
  const compressed = Math.log(1 + MU * (a > 1 ? 1 : a)) / LOG1P_MU;
  const stepped = Math.min(1, Math.round(compressed * levels) / levels);
  if (stepped === 0) return 0;
  const expanded = (Math.exp(stepped * LOG1P_MU) - 1) / MU;
  return x < 0 ? -expanded : expanded;
}

export class PostProcessor {
  readonly sampleRate: number;
  params: PostParams = { ...NEUTRAL_POST };

  /** Nothing has been processed since construction or `reset()`: parameters apply at once. */
  private fresh = true;
  private readonly ramp: number;

  // De-esser.
  private readonly splitLeft: Crossover;
  private readonly splitRight: Crossover;
  private readonly envAttack: number;
  private readonly envRelease: number;
  private readonly cutAttack: number;
  private readonly cutRelease: number;
  private deEssMix = 0;
  private highPower = 0;
  private fullPower = 0;
  private cutDb = 0;

  // Robot.
  private readonly freqSmooth: number;
  private robotMix = 0;
  private robotHz = NEUTRAL_POST.robotFreq;
  private phase = 0;

  // Lo-fi.
  private crushNow = 0;
  private holdPhase = Infinity;
  private heldLeft = 0;
  private heldRight = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate > 0 && Number.isFinite(sampleRate) ? sampleRate : 48000;
    const pole = (seconds: number) => 1 - Math.exp(-1 / (seconds * this.sampleRate));
    this.ramp = 1 / (RAMP_SECONDS * this.sampleRate);
    this.splitLeft = new Crossover(this.sampleRate, DE_ESS_SPLIT_HZ);
    this.splitRight = new Crossover(this.sampleRate, DE_ESS_SPLIT_HZ);
    this.envAttack = pole(0.001);
    this.envRelease = pole(0.012);
    this.cutAttack = pole(0.002);
    this.cutRelease = pole(0.06);
    this.freqSmooth = pole(0.01);
  }

  /** Values outside a parameter's range are clamped; anything that is not a finite number is ignored. */
  setParams(params: Partial<PostParams>): void {
    const p = this.params;
    this.params = {
      deEssDb: finite(params.deEssDb, p.deEssDb, 0, 24),
      robot: finite(params.robot, p.robot, 0, 1),
      robotFreq: finite(params.robotFreq, p.robotFreq, 1, 5000),
      crush: finite(params.crush, p.crush, 0, 1),
    };
    if (this.fresh) this.snap();
  }

  /** Clears filter and oscillator state (call on seek so renders are repeatable). */
  reset(): void {
    this.splitLeft.reset();
    this.splitRight.reset();
    this.highPower = this.fullPower = this.cutDb = 0;
    this.phase = 0;
    this.holdPhase = Infinity;
    this.heldLeft = this.heldRight = 0;
    this.fresh = true;
    this.snap();
  }

  /** Puts every ramped value on its target, as if the current parameters had always been set. */
  private snap(): void {
    this.deEssMix = this.params.deEssDb > 0 ? 1 : 0;
    this.robotMix = this.params.robot;
    this.robotHz = this.params.robotFreq;
    this.crushNow = this.params.crush;
  }

  /** Processes a buffer in place. `right` is absent for mono. */
  process(left: Float32Array, right?: Float32Array): void {
    const n = right ? Math.min(left.length, right.length) : left.length;
    this.fresh = false;
    if (n === 0) return;
    const p = this.params;
    if (p.deEssDb > 0 || this.deEssMix > 0) this.deEss(left, right, n);
    if (p.robot > 0 || this.robotMix > 0) this.ringModulate(left, right, n);
    if (p.crush > 0 || this.crushNow > 0) this.crush(left, right, n);
  }

  private deEss(left: Float32Array, right: Float32Array | undefined, n: number): void {
    const { splitLeft, splitRight, envAttack, envRelease, cutAttack, cutRelease, ramp } = this;
    const maxCut = this.params.deEssDb;
    const mixTarget = maxCut > 0 ? 1 : 0;
    let mix = this.deEssMix;
    if (mix === 0) {
      // Switching on: start from clean filters rather than whatever they held when last used.
      splitLeft.reset();
      splitRight.reset();
      this.highPower = this.fullPower = this.cutDb = 0;
    }
    let highPower = this.highPower;
    let fullPower = this.fullPower;
    let cutDb = this.cutDb;

    for (let i = 0; i < n; i++) {
      const xl = left[i];
      splitLeft.split(xl);
      let high = splitLeft.high * splitLeft.high;
      let full = xl * xl;
      let xr = 0;
      if (right) {
        xr = right[i];
        splitRight.split(xr);
        high += splitRight.high * splitRight.high;
        full += xr * xr;
      }
      highPower += (high - highPower) * (high > highPower ? envAttack : envRelease);
      fullPower += (full - fullPower) * (full > fullPower ? envAttack : envRelease);

      // Share of the sound that is in the high band, in dB, mapped onto 0..1 of the cut.
      let wanted = 0;
      if (highPower > 1e-14) {
        const share = 10 * Math.log10(highPower / (fullPower + 1e-14));
        const t = (share - DE_ESS_START_DB) / (DE_ESS_FULL_DB - DE_ESS_START_DB);
        wanted = t <= 0 ? 0 : t >= 1 ? maxCut : maxCut * t * t * (3 - 2 * t);
      }
      cutDb += (wanted - cutDb) * (wanted > cutDb ? cutAttack : cutRelease);
      const gain = cutDb > 1e-4 ? Math.exp(-0.11512925464970229 * cutDb) : 1;

      if (mix !== mixTarget) mix = mixTarget > mix ? Math.min(mixTarget, mix + ramp) : Math.max(mixTarget, mix - ramp);
      left[i] = xl + mix * (splitLeft.low + gain * splitLeft.high - xl);
      if (right) right[i] = xr + mix * (splitRight.low + gain * splitRight.high - xr);
    }

    splitLeft.flush();
    splitRight.flush();
    this.deEssMix = mix;
    this.highPower = highPower < TINY ? 0 : highPower;
    this.fullPower = fullPower < TINY ? 0 : fullPower;
    this.cutDb = cutDb < 1e-9 ? 0 : cutDb;
  }

  private ringModulate(left: Float32Array, right: Float32Array | undefined, n: number): void {
    const { ramp, freqSmooth } = this;
    const mixTarget = this.params.robot;
    const hzTarget = this.params.robotFreq;
    const toPhase = (2 * Math.PI) / this.sampleRate;
    let mix = this.robotMix;
    let hz = this.robotHz;
    let phase = this.phase;

    for (let i = 0; i < n; i++) {
      if (mix !== mixTarget) mix = mixTarget > mix ? Math.min(mixTarget, mix + ramp) : Math.max(mixTarget, mix - ramp);
      if (hz !== hzTarget) {
        hz += (hzTarget - hz) * freqSmooth;
        if (Math.abs(hzTarget - hz) < 1e-3) hz = hzTarget;
      }
      // The dry part and the modulated part are uncorrelated, so their powers add: divide by the
      // root of that sum and the loudness stays put as the mix rises.
      const dry = 1 - mix;
      const g = (dry + mix * Math.SQRT2 * Math.sin(phase)) / Math.sqrt(dry * dry + mix * mix);
      left[i] *= g;
      if (right) right[i] *= g;
      phase += hz * toPhase;
      if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
    }

    this.robotMix = mix;
    this.robotHz = hz;
    this.phase = phase;
  }

  private crush(left: Float32Array, right: Float32Array | undefined, n: number): void {
    const { ramp, sampleRate } = this;
    const target = this.params.crush;
    let amount = this.crushNow;
    let holdPhase = this.holdPhase;
    let heldLeft = this.heldLeft;
    let heldRight = this.heldRight;
    let hold = 1;
    let levels = 1;

    for (let i = 0; i < n; i++) {
      // The hold length and word length follow the knob in 32-sample steps; only the mix needs
      // to be smooth per sample.
      if ((i & 31) === 0) {
        hold = crushHold(amount, sampleRate);
        levels = Math.pow(2, crushBits(amount) - 1);
      }
      if (amount !== target) amount = target > amount ? Math.min(target, amount + ramp) : Math.max(target, amount - ramp);
      const xl = left[i];
      const xr = right ? right[i] : 0;
      holdPhase += 1;
      if (holdPhase >= hold) {
        // Fractional hold lengths alternate between the two nearest whole lengths.
        holdPhase = holdPhase === Infinity ? 0 : holdPhase - hold;
        if (holdPhase >= hold) holdPhase = 0;
        heldLeft = quantise(xl, levels);
        if (right) heldRight = quantise(xr, levels);
      }
      const mix = amount >= CRUSH_FULL_MIX ? 1 : amount / CRUSH_FULL_MIX;
      left[i] = xl + mix * (heldLeft - xl);
      if (right) right[i] = xr + mix * (heldRight - xr);
    }

    this.crushNow = amount;
    this.holdPhase = holdPhase;
    this.heldLeft = heldLeft;
    this.heldRight = heldRight;
  }
}
