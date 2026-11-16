import type { TuningSettings } from '../api/types';
import { EQ_FREQUENCIES, EQ_Q, dbToGain } from './settings';

/**
 * The post-shifter effects chain, built on any BaseAudioContext so live playback and offline export
 * sound identical:
 *
 *   input → 10× peaking EQ → drive (dry + saturated) → compressor → makeup → dry ┐
 *                                                                  └→ convolver → wet ┴→ output gain → limiter → output
 *
 * The final limiter only catches peaks that big boosts push past full scale.
 */
export interface EffectsChain {
  readonly input: AudioNode;
  readonly output: AudioNode;
  apply(settings: TuningSettings, immediate?: boolean): void;
  /** Silences reverb and echo tails at once (on stop, seek and when the source changes). */
  flush(): void;
  /** Gain reduction of the output limiter right now, in dB (0 or negative). */
  limiterReductionDb(): number;
  dispose(): void;
}

const SPEECH_LEVEL_DB = -18;
const LIMITER_THRESHOLD = -1.5;
const LIMITER_RATIO = 20;

/** The makeup gain the Web Audio spec applies inside DynamicsCompressorNode: 0.6 × the gain lost at full scale. */
export function autoMakeupDb(threshold: number, ratio: number): number {
  return 0.6 * -threshold * (1 - 1 / ratio);
}

export function reverbSeconds(room: number): number {
  return 0.35 + room * 3.4;
}

/**
 * Loads the AudioWorklet modules the chain needs into `ctx`. Call (and await) once per context
 * before createEffectsChain.
 */
export async function loadChainModules(_ctx: BaseAudioContext): Promise<void> {}

/** The fixed delay of the dry path through the chain, in seconds (offline export trims it). */
export function chainLatencySeconds(_sampleRate: number): number {
  return 0;
}

/** How long the chain keeps sounding after its input stops (reverb and echo tails), for offline export. */
export function chainTailSeconds(s: TuningSettings): number {
  return s.reverb > 0 ? reverbSeconds(s.room) + 0.2 : 0.3;
}

export function createEffectsChain(ctx: BaseAudioContext): EffectsChain {
  const input = ctx.createGain();

  const eq = EQ_FREQUENCIES.map((frequency) => {
    const band = ctx.createBiquadFilter();
    band.type = 'peaking';
    band.frequency.value = Math.min(frequency, ctx.sampleRate * 0.45);
    band.Q.value = EQ_Q;
    band.gain.value = 0;
    return band;
  });
  input.connect(eq[0]);
  for (let i = 1; i < eq.length; i++) eq[i - 1].connect(eq[i]);
  const eqOut = eq[eq.length - 1];

  const driveDry = ctx.createGain();
  const driveWet = ctx.createGain();
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '4x';
  const driveSum = ctx.createGain();
  eqOut.connect(driveDry).connect(driveSum);
  eqOut.connect(shaper).connect(driveWet).connect(driveSum);

  const compressor = ctx.createDynamicsCompressor();
  const makeup = ctx.createGain();
  driveSum.connect(compressor).connect(makeup);

  const dry = ctx.createGain();
  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  const wet = ctx.createGain();
  const outputGain = ctx.createGain();
  makeup.connect(dry).connect(outputGain);
  makeup.connect(convolver).connect(wet).connect(outputGain);

  const output = ctx.createDynamicsCompressor();
  output.threshold.value = LIMITER_THRESHOLD;
  output.knee.value = 0;
  output.ratio.value = LIMITER_RATIO;
  output.attack.value = 0.001;
  output.release.value = 0.08;
  outputGain.connect(output);

  let currentDrive = -1;
  let currentRoom = -1;

  const set = (param: AudioParam, value: number, immediate: boolean) => {
    if (immediate) {
      param.cancelScheduledValues(0);
      param.value = value;
    } else {
      param.setTargetAtTime(value, ctx.currentTime, 0.02);
    }
  };

  return {
    input,
    output,
    apply(s, immediate = false) {
      eq.forEach((band, i) => set(band.gain, s.eq[i] ?? 0, immediate));

      // The curve's small-signal gain grows with `amount`; scaling the wet path by amount^-0.8 keeps
      // loudness roughly level while peaks get rounded off.
      const drive = s.drive;
      const amount = 1 + drive * 9;
      if (Math.abs(drive - currentDrive) > 1e-3) {
        shaper.curve = saturationCurve(amount);
        currentDrive = drive;
      }
      set(driveDry.gain, 1 - drive * 0.85, immediate);
      set(driveWet.gain, (drive * 0.85) / Math.pow(amount, 0.8), immediate);

      // Web Audio compressors add their own makeup gain. Cancel it, then level the result so typical
      // speech (around -18 dBFS) comes out about as loud as it went in, plus a little punch.
      const c = s.compress;
      const threshold = -6 - 26 * c;
      const ratio = 1 + 7 * c;
      const reductionAtSpeech = Math.max(0, (SPEECH_LEVEL_DB - threshold) * (1 - 1 / ratio));
      set(compressor.threshold, threshold, immediate);
      set(compressor.ratio, ratio, immediate);
      set(compressor.knee, 12, immediate);
      set(compressor.attack, 0.004, immediate);
      set(compressor.release, 0.14, immediate);
      set(makeup.gain, dbToGain(reductionAtSpeech - autoMakeupDb(threshold, ratio) + 2 * c), immediate);

      if (s.reverb > 0 && Math.abs(s.room - currentRoom) > 0.01) {
        convolver.buffer = impulseResponse(ctx, s.room);
        currentRoom = s.room;
      }
      set(wet.gain, s.reverb > 0 ? s.reverb * 0.9 : 0, immediate);
      set(dry.gain, 1 - s.reverb * 0.5, immediate);

      set(outputGain.gain, dbToGain(s.output - autoMakeupDb(LIMITER_THRESHOLD, LIMITER_RATIO)), immediate);
    },
    flush() {},
    limiterReductionDb() {
      return output.reduction;
    },
    dispose() {
      for (const node of [input, ...eq, driveDry, driveWet, shaper, driveSum, compressor, makeup, dry, convolver, wet, outputGain, output]) {
        node.disconnect();
      }
    },
  };
}

/** tanh saturation normalised to unity at full scale. */
function saturationCurve(amount: number): Float32Array {
  const n = 2048;
  const curve = new Float32Array(n);
  const norm = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(amount * x) / norm;
  }
  return curve;
}

/**
 * Synthetic room: a short pre-delay, a few early reflections, then an exponentially decaying
 * stereo noise tail that darkens over time (air and wall absorption).
 */
function impulseResponse(ctx: BaseAudioContext, room: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const t60 = reverbSeconds(room);
  const length = Math.floor(sr * t60);
  const preDelay = Math.floor(sr * (0.004 + room * 0.03));
  const buffer = ctx.createBuffer(2, length, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    let energy = 0;
    for (let i = preDelay; i < length; i++) {
      const t = (i - preDelay) / sr;
      const decay = Math.exp((-6.9 * t) / t60);
      const brightness = 0.6 * Math.exp(-t / (t60 * 0.5)) + 0.08;
      lp += ((Math.random() * 2 - 1) - lp) * brightness;
      data[i] = lp * decay;
    }
    for (let r = 0; r < 6; r++) {
      const at = preDelay + Math.floor(sr * (0.005 + Math.random() * (0.01 + room * 0.05)));
      if (at < length) data[at] += (Math.random() < 0.5 ? -1 : 1) * (0.5 - r * 0.06);
    }
    for (let i = 0; i < length; i++) energy += data[i] * data[i];
    const scale = 1 / Math.sqrt(Math.max(energy, 1e-9));
    for (let i = 0; i < length; i++) data[i] *= scale * 0.7;
  }
  return buffer;
}
