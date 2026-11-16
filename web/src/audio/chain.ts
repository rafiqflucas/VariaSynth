import type { TuningSettings } from '../api/types';
import { echoTailSeconds, type EchoParams } from './echo';
import type { EchoMessage, EchoProcessorOptions } from './echo.worklet';
import echoUrl from './echo.worklet.ts?worker&url';
import { CUT_STAGE_Q, EQ_FREQUENCIES, EQ_Q, HIGH_CUT_OFF, LOW_CUT_OFF, clamp, dbToGain, maxFilterFrequency } from './settings';

/**
 * The post-shifter effects chain, built on any BaseAudioContext so live playback and offline export
 * sound identical. Stereo throughout:
 *
 *   input → low cut → high cut → 10× peaking EQ → drive → compressor → makeup → echo ─┬→ dry ──────────┐
 *                                                                                     └→ reverb → wet ─┴→ output gain → limiter → ceiling → output
 *
 * - Low and high cut are 4th-order Butterworth filters that stay in circuit at their end stops;
 *   `eqResponseDb` in settings.ts draws exactly these filters and the EQ.
 * - Drive is a single path through a wave shaper whose curve goes from a straight line to tanh.
 * - The echo is a worklet (echo.worklet.ts); everything else is a native node.
 * - The reverb is a convolver with a synthetic room that depends only on `room` and the sample rate.
 * - The final limiter only works on peaks that big boosts push toward full scale. It is a compressor,
 *   so a sudden peak gets past it for a moment; the ceiling after it is what guarantees that nothing
 *   leaves the chain above full scale (an export would clip there, a loudspeaker distort).
 *
 * The shaper (oversampling) and both compressors (look-ahead) delay the signal. Nothing in here may
 * add such a path to an undelayed copy of the same signal: that is a comb filter. The reverb send is
 * safe because the convolver has no latency. The shaper and the convolver each exist twice, so that
 * a new curve or room can be crossfaded in (see createSwapper); the twins have the same latency.
 */
export interface EffectsChain {
  readonly input: AudioNode;
  readonly output: AudioNode;
  apply(settings: TuningSettings, immediate?: boolean): void;
  /** Silences reverb and echo tails at once, with a fade of a few ms (on stop, seek and when the source changes). */
  flush(): void;
  /** Gain reduction of the output limiter right now, in dB (0 or negative). */
  limiterReductionDb(): number;
  dispose(): void;
}

const LIMITER_THRESHOLD = -1.5;
const LIMITER_RATIO = 20;
/** Where the ceiling starts to bend the wave, and the level no sample can exceed (linear; -1 and -0.2 dBFS). */
const CEILING_KNEE = 0.891;
const CEILING_TOP = 0.977;
/** Range of the ceiling's curve as a multiple of full scale: what gets past the limiter is at most a few dB over. */
const CEILING_HEADROOM = 4;
const CEILING_CURVE_POINTS = 8193;
const COMPRESSOR_KNEE = 12;
/**
 * The input level (dBFS) at which the compressor's static curve loses as much as a voice in this app
 * really loses on average. The detector follows peaks, so it is well above the average level; it
 * comes down as the threshold drops and more than just the peaks is compressed. Recordings arrive
 * normalised by the server (loud frames at -18 dBFS, speech averaging about -22), and the line is
 * fitted so that two such voices come out within 1 dB of their own loudness at every setting,
 * measured through the node in Chromium.
 */
const speechDetectorDb = (compress: number) => -8 - 4.6 * compress;
/** RMS of typical speech as a linear amplitude (-18 dBFS); drive keeps this level constant. */
const SPEECH_RMS = 0.126;

const RAMP_SECONDS = 0.02;
/**
 * Compressor settings move slowly: each render block (2.7 ms) steps the gain of quiet sound by the
 * block's share of the change, up to 17 dB for `compress` 0 to 1, and only small steps are inaudible.
 */
const COMPRESSOR_RAMP_SECONDS = 0.2;

/** Signal range the drive curve covers, as a multiple of full scale: +18 dB of room for EQ boosts. */
const DRIVE_HEADROOM = 8;
const DRIVE_CURVE_POINTS = 8193;
/** Small-signal gain into the tanh at full drive. */
const DRIVE_MAX_GAIN = 10;
/** While a control is dragged, the drive curve and the room are rebuilt at most this often, and crossfaded in over this long. */
const DRIVE_REBUILD_MS = 250;
const REVERB_REBUILD_MS = 150;
const DRIVE_FADE_SECONDS = 0.03;
const REVERB_FADE_SECONDS = 0.08;
/** A flush fades the room's tail out over this long. */
const FLUSH_FADE_SECONDS = 0.008;

/** Frames a WaveShaperNode at oversample '4x' delays its input (Chromium, at every sample rate). */
const SHAPER_LATENCY_FRAMES = 192;
/** Look-ahead of a DynamicsCompressorNode in frames: 6 ms, rounded down. */
const compressorLatencyFrames = (sampleRate: number) => Math.floor(Math.fround(0.006) * sampleRate);

/** The makeup gain the Web Audio spec applies inside DynamicsCompressorNode with a hard knee: 0.6 × the gain lost at full scale. */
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
export async function loadChainModules(ctx: BaseAudioContext): Promise<void> {
  await ctx.audioWorklet.addModule(echoUrl);
}

/**
 * The fixed delay of the dry path through the chain, in seconds (offline export trims it): the
 * shaper's oversampling filters plus the look-ahead of the compressor and of the limiter. The other
 * nodes, the echo worklet included, add none. 768 frames (16.0 ms) at 48 kHz, 720 (16.3 ms) at 44.1 kHz.
 */
export function chainLatencySeconds(sampleRate: number): number {
  return (SHAPER_LATENCY_FRAMES + 2 * compressorLatencyFrames(sampleRate)) / sampleRate;
}

/** How long the chain keeps sounding after its input stops (reverb and echo tails), for offline export. */
export function chainTailSeconds(s: TuningSettings): number {
  const reverb = s.reverb > 0 ? reverbSeconds(s.room) + 0.2 : 0.3;
  // The echo feeds the reverb, so the last repeat still has a whole reverb tail to go.
  return reverb + (s.echo > 0 ? echoTailSeconds(s.echoTime, s.echoFeedback) : 0);
}

export function createEffectsChain(ctx: BaseAudioContext): EffectsChain {
  const top = maxFilterFrequency(ctx.sampleRate);
  const input = ctx.createGain();

  const cutStages = (type: 'highpass' | 'lowpass', frequency: number) =>
    CUT_STAGE_Q.map((q) => {
      const stage = ctx.createBiquadFilter();
      stage.type = type;
      stage.frequency.value = frequency;
      // For these two filter types Web Audio takes Q in dB.
      stage.Q.value = 20 * Math.log10(q);
      return stage;
    });
  const lowCut = cutStages('highpass', LOW_CUT_OFF);
  const highCut = cutStages('lowpass', Math.min(HIGH_CUT_OFF, top));

  const eq = EQ_FREQUENCIES.map((frequency) => {
    const band = ctx.createBiquadFilter();
    band.type = 'peaking';
    band.frequency.value = Math.min(frequency, top);
    band.Q.value = EQ_Q;
    band.gain.value = 0;
    return band;
  });

  // The shaper clips its input at ±1, so the signal goes in scaled down and the curve scales it back up.
  const driveIn = ctx.createGain();
  driveIn.gain.value = 1 / DRIVE_HEADROOM;
  const compressor = ctx.createDynamicsCompressor();
  compressor.knee.value = COMPRESSOR_KNEE;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.14;
  // The compressor reads its settings once per render block, and its built-in makeup gain jumps with
  // them. The gain that cancels it has to jump on the same blocks, or the two beat against each other.
  const makeup = ctx.createGain();
  makeup.gain.automationRate = 'k-rate';

  const tone = [input, ...lowCut, ...highCut, ...eq, driveIn];
  for (let i = 1; i < tone.length; i++) tone[i - 1].connect(tone[i]);
  const drive = createSwapper(
    ctx,
    driveIn,
    compressor,
    () => {
      const shaper = ctx.createWaveShaper();
      shaper.oversample = '4x';
      shaper.curve = driveCurve(0);
      return shaper;
    },
    (shaper, curve: Float32Array) => {
      shaper.curve = curve;
    },
    DRIVE_FADE_SECONDS,
  );
  compressor.connect(makeup);

  // `echoOut` stands for the echo so the worklet node behind it can be replaced (see setEcho).
  const echoOut = ctx.createGain();
  const dry = ctx.createGain();
  // Both are 1 except around a flush: the send keeps cut-off sound out of the room, the gate mutes its tail.
  const reverbSend = ctx.createGain();
  const reverbGate = ctx.createGain();
  const wet = ctx.createGain();
  wet.gain.value = 0;
  const outputGain = ctx.createGain();
  echoOut.connect(dry).connect(outputGain);
  echoOut.connect(reverbSend);
  const reverb = createSwapper(
    ctx,
    reverbSend,
    reverbGate,
    () => {
      const convolver = ctx.createConvolver();
      convolver.normalize = false;
      return convolver;
    },
    (convolver, impulse: AudioBuffer | null) => {
      // Through null first, so the convolver also forgets the tail it is holding.
      convolver.buffer = null;
      if (impulse) convolver.buffer = impulse;
    },
    REVERB_FADE_SECONDS,
    null,
  );
  reverbGate.connect(wet).connect(outputGain);

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = LIMITER_THRESHOLD;
  limiter.knee.value = 0;
  limiter.ratio.value = LIMITER_RATIO;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;
  // The node adds makeup gain of its own after limiting; taken off again here, together with the
  // scaling that keeps peaks of up to CEILING_HEADROOM inside the range a shaper accepts.
  const ceilingIn = ctx.createGain();
  ceilingIn.gain.value = dbToGain(-autoMakeupDb(LIMITER_THRESHOLD, LIMITER_RATIO)) / CEILING_HEADROOM;
  // Not oversampled: that would delay the signal, and the curve is a straight line except on the rare peak.
  const output = ctx.createWaveShaper();
  output.curve = ceilingCurve();
  outputGain.connect(limiter).connect(ceilingIn).connect(output);

  let echoParams: EchoParams = { mix: 0, timeMs: 280, feedback: 0 };
  const createEcho = () => {
    const node = new AudioWorkletNode(ctx, 'echo', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { params: echoParams } satisfies EchoProcessorOptions,
    });
    makeup.connect(node).connect(echoOut);
    return node;
  };
  const removeEcho = () => {
    echo.port.postMessage({ type: 'close' } satisfies EchoMessage);
    echo.disconnect();
  };
  let echo = createEcho();
  const setEcho = (params: EchoParams, immediate: boolean) => {
    if (params.mix === echoParams.mix && params.timeMs === echoParams.timeMs && params.feedback === echoParams.feedback) return;
    echoParams = params;
    if (immediate) {
      // A message posted just before an offline render starts is not delivered until the render is
      // over, so "immediate" builds a new processor that starts out with the values instead.
      makeup.disconnect(echo);
      removeEcho();
      echo = createEcho();
    } else {
      echo.port.postMessage({ type: 'params', params } satisfies EchoMessage);
    }
  };

  // What apply() last asked each AudioParam for. Dragging one control calls apply() on every pointer
  // move with all the other values unchanged; those must not pile up automation events.
  const asked = new Map<AudioParam, number>();
  const set = (param: AudioParam, value: number, immediate: boolean, rampSeconds = RAMP_SECONDS) => {
    if (immediate) {
      param.cancelScheduledValues(0);
      param.value = value;
    } else if (asked.get(param) !== value) {
      param.setTargetAtTime(value, ctx.currentTime, rampSeconds);
    }
    asked.set(param, value);
  };

  let wantedDrive = 0;
  let loadedDrive = 0;
  const driveRebuild = createThrottle((immediate) => {
    if (wantedDrive === loadedDrive) return;
    drive.load(driveCurve(wantedDrive), immediate);
    loadedDrive = wantedDrive;
  }, DRIVE_REBUILD_MS);

  // `null` is "no reverb": the convolvers are left empty and cost nothing.
  let wantedRoom: number | null = null;
  let loadedRoom: number | null = null;
  let impulse: AudioBuffer | null = null;
  const reverbRebuild = createThrottle((immediate) => {
    if (wantedRoom === loadedRoom) return;
    impulse = wantedRoom === null ? null : impulseResponse(ctx, wantedRoom);
    reverb.load(impulse, immediate);
    loadedRoom = wantedRoom;
  }, REVERB_REBUILD_MS);

  // What is still inside the shaper and the compressor when the sound is cut off belongs to the old
  // sound: it is kept out of the echo line and the room, or it would come back as one last faint
  // repeat. The player's stop and this flush can reach the audio thread a device buffer apart, hence
  // the margin; all it costs is the echo of the first 25 ms or so after a seek.
  const holdSeconds = (SHAPER_LATENCY_FRAMES + compressorLatencyFrames(ctx.sampleRate)) / ctx.sampleRate + 0.005 + ((ctx as Partial<AudioContext>).baseLatency ?? 0);
  let flushedAt = 0;
  let flushedAtMs = 0;
  let roomEmptiedAtMs = -Infinity;
  let roomTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Empties the room after a flush, once its gate has faded the tail out. Emptying a convolver means
   * giving it its buffer again, which takes the main thread up to 25 ms for the largest room, and
   * scrubbing flushes on every pointer move: so at most once per REVERB_REBUILD_MS. Until then the
   * gate keeps the room silent.
   */
  const emptyRoom = () => {
    roomTimer = undefined;
    const nowMs = performance.now();
    // The fade is counted in context time, which a running context hands out a device buffer at a
    // time; a suspended one is not heard, and one that has stopped counting is not waited for.
    const fading = ctx.state === 'running' && ctx.currentTime < flushedAt + FLUSH_FADE_SECONDS && nowMs < flushedAtMs + 250;
    const wait = Math.max(fading ? 4 : 0, roomEmptiedAtMs + REVERB_REBUILD_MS - nowMs);
    if (wait > 0) {
      roomTimer = setTimeout(emptyRoom, wait);
      return;
    }
    roomEmptiedAtMs = nowMs;
    if (impulse) reverb.load(impulse, true);
    const now = ctx.currentTime;
    reverbGate.gain.cancelScheduledValues(0);
    reverbGate.gain.setValueAtTime(1, now);
    // Opened gradually: the low cut is still ringing from the cut, and a send that snaps open on it is a step into the room.
    reverbSend.gain.setTargetAtTime(1, Math.max(now, flushedAt + holdSeconds), 0.01);
  };

  let compress = -1;
  let compressorMakeup = 1;

  return {
    input,
    output,
    apply(s, immediate = false) {
      set(lowCut[0].frequency, clamp(s.lowCut, LOW_CUT_OFF, top), immediate);
      set(lowCut[1].frequency, clamp(s.lowCut, LOW_CUT_OFF, top), immediate);
      set(highCut[0].frequency, clamp(s.highCut, LOW_CUT_OFF, Math.min(HIGH_CUT_OFF, top)), immediate);
      set(highCut[1].frequency, clamp(s.highCut, LOW_CUT_OFF, Math.min(HIGH_CUT_OFF, top)), immediate);
      for (let i = 0; i < eq.length; i++) set(eq[i].gain, s.eq[i] ?? 0, immediate);

      wantedDrive = s.drive;
      driveRebuild.request(immediate);

      if (s.compress !== compress) {
        compress = s.compress;
        compressorMakeup = dbToGain(compressorMakeupDb(compress));
      }
      set(compressor.threshold, compressorThreshold(compress), immediate, COMPRESSOR_RAMP_SECONDS);
      set(compressor.ratio, compressorRatio(compress), immediate, COMPRESSOR_RAMP_SECONDS);
      set(makeup.gain, compressorMakeup, immediate, COMPRESSOR_RAMP_SECONDS);

      setEcho({ mix: s.echo, timeMs: s.echoTime, feedback: s.echoFeedback }, immediate);

      wantedRoom = s.reverb > 0 ? s.room : null;
      reverbRebuild.request(immediate);
      set(wet.gain, s.reverb * 0.9, immediate);
      set(dry.gain, 1 - s.reverb * 0.5, immediate);

      set(outputGain.gain, dbToGain(s.output), immediate);
    },
    flush() {
      echo.port.postMessage({ type: 'reset', holdSeconds } satisfies EchoMessage);
      if (!impulse) return;
      flushedAt = ctx.currentTime;
      flushedAtMs = performance.now();
      reverbSend.gain.cancelScheduledValues(0);
      reverbSend.gain.setValueAtTime(0, flushedAt);
      // Like the echo, the room's tail is faded out, not cut: a few ms, and no click.
      reverbGate.gain.cancelScheduledValues(0);
      reverbGate.gain.setTargetAtTime(0, flushedAt, FLUSH_FADE_SECONDS / 5);
      if (roomTimer === undefined) roomTimer = setTimeout(emptyRoom, FLUSH_FADE_SECONDS * 1000);
    },
    limiterReductionDb() {
      return limiter.reduction;
    },
    dispose() {
      driveRebuild.cancel();
      reverbRebuild.cancel();
      clearTimeout(roomTimer);
      drive.dispose();
      reverb.dispose();
      removeEcho();
      for (const node of [...tone, compressor, makeup, echoOut, dry, reverbSend, reverbGate, wet, outputGain, limiter, ceilingIn, output]) node.disconnect();
    },
  };
}

// ---------- Changing a node without a click ----------

interface Swapper<V> {
  /** Makes `value` what is heard: with a short crossfade, or at once if `immediate`. */
  load(value: V, immediate: boolean): void;
  dispose(): void;
}

/**
 * Two identical nodes between `from` and `to`, one of them audible. Giving a sounding node a new
 * shaper curve or convolver buffer clicks (and Chromium mutes the block in which it happens), so the
 * new value goes into the silent twin and the two are crossfaded. Both twins have the same latency.
 * With `rest`, the twin that has faded out is given that value so it stops costing CPU.
 */
function createSwapper<N extends AudioNode, V>(ctx: BaseAudioContext, from: AudioNode, to: AudioNode, make: () => N, assign: (node: N, value: V) => void, fadeSeconds: number, rest?: V): Swapper<V> {
  const sides = [1, 0].map((level) => {
    const node = make();
    const gain = ctx.createGain();
    gain.gain.value = level;
    from.connect(node).connect(gain).connect(to);
    return { node, gain: gain.gain, out: gain };
  });
  let active = 0;
  let fadeEnd = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The crossfade is scheduled a little ahead. `currentTime` read here is behind the audio thread by
  // up to a device buffer, and a ramp that starts in the past begins with a jump.
  const lead = 2 * ((ctx as Partial<AudioContext>).baseLatency ?? 0) + 0.005;

  /** Ends any crossfade where it is going. */
  const settle = () => {
    clearTimeout(timer);
    timer = undefined;
    fadeEnd = 0;
    for (const side of sides) side.gain.cancelScheduledValues(0);
    sides[active].gain.value = 1;
    sides[1 - active].gain.value = 0;
    if (rest !== undefined) assign(sides[1 - active].node, rest);
  };

  return {
    load(value, immediate) {
      const now = ctx.currentTime;
      // A fade that is still running in context time means the context is not (a suspended
      // AudioContext, an offline one before it starts): nobody is listening, so just switch.
      if (immediate || now < fadeEnd) {
        assign(sides[active].node, value);
        settle();
        return;
      }
      const previous = sides[active];
      active = 1 - active;
      const next = sides[active];
      assign(next.node, value);
      const start = now + lead;
      fadeEnd = start + fadeSeconds;
      previous.gain.setValueAtTime(1, start);
      previous.gain.linearRampToValueAtTime(0, fadeEnd);
      next.gain.setValueAtTime(0, start);
      next.gain.linearRampToValueAtTime(1, fadeEnd);
      clearTimeout(timer);
      timer = setTimeout(settle, (lead + fadeSeconds) * 1000 + 100);
    },
    dispose() {
      clearTimeout(timer);
      for (const side of sides) {
        side.node.disconnect();
        side.out.disconnect();
      }
    },
  };
}

/**
 * Runs `run` at most once per `intervalMs`. A request that comes too soon is run when the interval
 * is up, so the last value of a drag always lands. `run` reads the value it needs when it is called.
 */
function createThrottle(run: (immediate: boolean) => void, intervalMs: number): { request(immediate: boolean): void; cancel(): void } {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    request(immediate) {
      if (immediate) {
        cancel();
        run(true);
        return;
      }
      if (timer !== undefined) return;
      const wait = last + intervalMs - performance.now();
      if (wait <= 0) {
        last = performance.now();
        run(false);
      } else {
        timer = setTimeout(() => {
          timer = undefined;
          last = performance.now();
          run(false);
        }, wait);
      }
    },
    cancel,
  };
}

// ---------- Drive ----------

/**
 * The shaper curve for `drive` 0..1: a straight line at 0, bending into tanh as the gain into it
 * rises. The output is scaled so speech keeps its RMS level while its peaks are rounded off.
 */
function driveCurve(drive: number): Float32Array {
  const curve = new Float32Array(DRIVE_CURVE_POINTS);
  const gain = DRIVE_MAX_GAIN * Math.pow(clamp(drive, 0, 1), 1.5);
  const half = (DRIVE_CURVE_POINTS - 1) / 2;
  if (gain < 1e-6) {
    for (let i = 0; i < DRIVE_CURVE_POINTS; i++) curve[i] = ((i - half) / half) * DRIVE_HEADROOM;
    return curve;
  }
  const level = driveLevel(gain) / gain;
  for (let i = 0; i < DRIVE_CURVE_POINTS; i++) curve[i] = Math.tanh((gain * (i - half) * DRIVE_HEADROOM) / half) * level;
  return curve;
}

/**
 * The factor that brings speech back to its level after tanh(gain × x): input RMS over output RMS,
 * for a Laplace distribution (which sample values of speech roughly follow) at speech level.
 */
function driveLevel(gain: number): number {
  const scale = SPEECH_RMS / Math.SQRT2;
  const steps = 400;
  const dx = (12 * scale) / steps;
  let power = 0;
  for (let i = 0; i < steps; i++) {
    const x = (i + 0.5) * dx;
    const y = Math.tanh(gain * x);
    power += y * y * Math.exp(-x / scale) * (dx / scale);
  }
  return (gain * SPEECH_RMS) / Math.sqrt(power);
}

// ---------- Ceiling ----------

/**
 * The curve of the last node in the chain, for input scaled down by CEILING_HEADROOM: a straight
 * line up to CEILING_KNEE, then bending over (with no corner) toward CEILING_TOP, which it never
 * reaches. Below the knee the signal passes through untouched.
 */
function ceilingCurve(): Float32Array {
  const curve = new Float32Array(CEILING_CURVE_POINTS);
  const half = (CEILING_CURVE_POINTS - 1) / 2;
  const room = CEILING_TOP - CEILING_KNEE;
  for (let i = 0; i < CEILING_CURVE_POINTS; i++) {
    const x = ((i - half) / half) * CEILING_HEADROOM;
    const a = Math.abs(x);
    const y = a <= CEILING_KNEE ? a : CEILING_KNEE + room * Math.tanh((a - CEILING_KNEE) / room);
    curve[i] = x < 0 ? -y : y;
  }
  return curve;
}

// ---------- Compressor ----------

const compressorThreshold = (compress: number) => -6 - 26 * compress;
const compressorRatio = (compress: number) => 1 + 7 * compress;
const gainToDb = (gain: number) => 20 * Math.log10(gain);

/**
 * The gain to put after the compressor so speech comes out as loud as it went in. It cancels the
 * node's own makeup gain and restores what the compressor takes off speech.
 */
function compressorMakeupDb(compress: number): number {
  const curve = compressorCurve(compressorThreshold(compress), COMPRESSOR_KNEE, compressorRatio(compress));
  const builtIn = -0.6 * gainToDb(curve(1));
  const level = dbToGain(speechDetectorDb(compress));
  const reduction = gainToDb(level / curve(level));
  return reduction - builtIn;
}

/**
 * Static curve (linear level in → linear level out) of DynamicsCompressorNode with a soft knee, as
 * implemented by the kernel that Chromium, Firefox and Safari share. The knee is an exponential
 * whose constant `k` is found by bisection so that its slope meets the ratio where the knee ends.
 * The node's built-in makeup gain is (1 / curve(1))^0.6; `autoMakeupDb` is the same thing for knee 0.
 */
function compressorCurve(threshold: number, knee: number, ratio: number): (level: number) => number {
  const linearThreshold = dbToGain(threshold);
  const kneeEndDb = threshold + knee;
  const kneeEnd = dbToGain(kneeEndDb);
  const kneeCurve = (x: number, k: number) => (x < linearThreshold ? x : linearThreshold + (1 - Math.exp(-k * (x - linearThreshold))) / k);
  const slopeAt = (x: number, k: number) => (gainToDb(kneeCurve(x * 1.001, k)) - gainToDb(kneeCurve(x, k))) / gainToDb(1.001);
  let minK = 0.1;
  let maxK = 10000;
  let k = 5;
  for (let i = 0; i < 15; i++) {
    if (slopeAt(kneeEnd, k) < 1 / ratio) maxK = k;
    else minK = k;
    k = Math.sqrt(minK * maxK);
  }
  const kneeEndOutDb = gainToDb(kneeCurve(kneeEnd, k));
  return (x) => (x < kneeEnd ? kneeCurve(x, k) : dbToGain(kneeEndOutDb + (gainToDb(x) - kneeEndDb) / ratio));
}

// ---------- Reverb ----------

/** Uniform numbers in [0, 1) from a seed (mulberry32), so an impulse response is repeatable. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Synthetic room: a short pre-delay, a few early reflections, then an exponentially decaying
 * stereo noise tail that darkens over time (air and wall absorption). A pure function of `room` and
 * the sample rate: the noise comes from a fixed seed per channel, so two exports are identical.
 */
function impulseResponse(ctx: BaseAudioContext, room: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const t60 = reverbSeconds(room);
  const length = Math.floor(sr * t60);
  const preDelay = Math.floor(sr * (0.004 + room * 0.03));
  const buffer = ctx.createBuffer(2, length, sr);
  // Per-sample factors of exp(-6.9 t / t60) (the level) and exp(-t / (t60 / 2)) (the brightness).
  const decayStep = Math.exp(-6.9 / (t60 * sr));
  const darkenStep = Math.exp(-2 / (t60 * sr));
  for (let ch = 0; ch < 2; ch++) {
    const random = seededRandom(0x5eed0000 + ch);
    const data = buffer.getChannelData(ch);
    let lp = 0;
    let decay = 1;
    let bright = 1;
    for (let i = preDelay; i < length; i++) {
      lp += (random() * 2 - 1 - lp) * (0.6 * bright + 0.08);
      data[i] = lp * decay;
      decay *= decayStep;
      bright *= darkenStep;
    }
    for (let r = 0; r < 6; r++) {
      const at = preDelay + Math.floor(sr * (0.005 + random() * (0.01 + room * 0.05)));
      const sign = random() < 0.5 ? -1 : 1;
      if (at < length) data[at] += sign * (0.5 - r * 0.06);
    }
    let energy = 0;
    for (let i = 0; i < length; i++) energy += data[i] * data[i];
    const scale = 0.7 / Math.sqrt(Math.max(energy, 1e-9));
    for (let i = 0; i < length; i++) data[i] *= scale;
  }
  return buffer;
}
