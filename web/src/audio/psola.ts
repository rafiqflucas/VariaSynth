/**
 * Streaming TD-PSOLA voice shifter.
 *
 * The server supplies analysis epochs ("pitch marks"): voiced marks sit on glottal pulses and carry the
 * local period; unvoiced marks are evenly spaced. Each output grain is a Hann-windowed slice of ±1 period
 * around the analysis mark nearest the current read position, overlap-added at a new spacing:
 *
 *  - pitch:      synthesis marks are spaced by the *target* period, so pulses repeat faster or slower
 *  - formant:    each grain is resampled in time, which scales the spectral envelope (vocal-tract size)
 *  - speed:      the read position advances at `speed` × real time, independent of pitch
 *  - intonation: the target F0 is the median F0 times (f0 / median) ^ intonation
 *
 * Everything else is built from the same three ideas:
 *
 *  - Where a grain reads decides what it is. Pauses, vowels, phrase endings, loudness, the gate and the
 *    auto-tune correction are tables per mark (psola-tables.ts, psola-timemap.ts), so they do not
 *    depend on how playback got there.
 *  - When a grain sounds decides how it is modulated. Vibrato, tremor and the layers' delays are pure
 *    functions of output time since the last seek.
 *  - One clock. Only the main voice advances the read position. The doubles, the harmony and the
 *    noise ("air") voice have their own grain spacing but read where the main voice was a moment
 *    before, from its recorded history, so seeking, looping, speed, pauses and drawl cannot pull
 *    them apart.
 *
 * Grains are written into a ring buffer per channel, a little ahead of the output, so parameters can
 * change continuously while playing. Pure TypeScript: used by the AudioWorklet and tests.
 */

import { NEUTRAL_POST, PostProcessor, type PostParams } from './post';
import { buildTables, fillGains, fillTuning, type SourceTables } from './psola-tables';
import { MapCursor, TimeMap, sharedTimeMap } from './psola-timemap';

export interface ShifterSource {
  samples: Float32Array;
  sampleRate: number;
  /** Analysis mark positions in samples, ascending. */
  positions: Int32Array;
  /** Local period (grain half-length) at each mark, in samples. */
  periods: Float32Array;
  /** 1 = voiced, 0 = unvoiced. */
  voiced: Uint8Array;
  /** Reference F0 (the recording's median) used by intonation scaling; 0 if unknown. */
  f0Ref: number;
}

export interface ShifterParams extends PostParams {
  /** Pitch ratio (2 = one octave up). */
  pitch: number;
  /** Formant ratio (>1 = smaller, brighter vocal tract). */
  formant: number;
  /** Time ratio (2 = twice as fast). */
  speed: number;
  /** 0 = monotone, 1 = natural, 2 = exaggerated. */
  intonation: number;
  vibratoCents: number;
  /** Vibrato rate in Hz. */
  vibratoRate: number;
  /** 0..1 breathy noise. */
  breath: number;
  /** 0..1 irregular slow modulation of pitch and loudness. */
  tremor: number;
  /** 0..1 strength of pitch quantisation to `tuneKey` / `tuneScale`. */
  tune: number;
  /** Time constant (ms) with which the tuning correction follows note changes; 0 = instant. */
  tuneGlideMs: number;
  /** Pitch class of the scale's tonic, 0 = C .. 11 = B. */
  tuneKey: number;
  /** Index into TUNE_SCALES. */
  tuneScale: number;
  /** Length multiplier for detected pauses (1 = as recorded). */
  pauses: number;
  /** Length multiplier for voiced speech (vowels) only; consonants and pauses keep their length. */
  vowels: number;
  /** Scales the loudness contour around its typical level: 0 = evened out, 1 = natural, 2 = exaggerated. */
  emphasis: number;
  /** Pitch bend in semitones reached at the end of each phrase (positive = rising). */
  endingSemitones: number;
  /** Gain in dB applied to consonant (unvoiced, non-pause) grains. */
  articulationDb: number;
  /** -1..1 spectral tilt of voiced grains only: negative = soft/dark, positive = pressed/bright. */
  effort: number;
  /** 0..1 crossfade from the voiced signal to a noise-excited (whispered) version. */
  whisper: number;
  /** 0..1 jitter and shimmer on voiced grains. */
  rasp: number;
  /** 0..1 subharmonic (every other pulse weakened and delayed). */
  growl: number;
  /** 0..1 level of the two doubling voices. */
  double: number;
  /** Detune of the doubling voices in cents (one up, one down). */
  doubleDetuneCents: number;
  /** 0..1 stereo spread of the doubling voices. */
  width: number;
  /** 0..1 level of the harmony voice. */
  harmony: number;
  /** Interval of the harmony voice in semitones. */
  harmonyInterval: number;
  /** 0..1: how far quiet gaps (room noise between words) are turned down, up to about 24 dB. */
  clean: number;
}

export const NEUTRAL_PARAMS: ShifterParams = {
  pitch: 1,
  formant: 1,
  speed: 1,
  intonation: 1,
  vibratoCents: 0,
  vibratoRate: 5.5,
  breath: 0,
  tremor: 0,
  tune: 0,
  tuneGlideMs: 40,
  tuneKey: 0,
  tuneScale: 0,
  pauses: 1,
  vowels: 1,
  emphasis: 1,
  endingSemitones: 0,
  articulationDb: 0,
  effort: 0,
  whisper: 0,
  rasp: 0,
  growl: 0,
  double: 0,
  doubleDetuneCents: 12,
  width: 0.7,
  harmony: 0,
  harmonyInterval: -12,
  clean: 0,
  ...NEUTRAL_POST,
};

/**
 * Scales for auto-tune, as pitch classes relative to the key. Saved voices store the index, so this
 * list is append-only: never reorder or remove entries.
 */
export const TUNE_SCALES: { name: string; notes: number[] }[] = [
  { name: 'Chromatic', notes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { name: 'Major', notes: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Minor', notes: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Pentatonic', notes: [0, 2, 4, 7, 9] },
  { name: 'Blues', notes: [0, 3, 5, 6, 7, 10] },
  { name: 'One note', notes: [0] },
];

/** One synthesis grain, as reported to `PsolaEngine.trace`. */
export interface GrainTrace {
  /** Which voice wrote it: see STREAM. */
  stream: number;
  /** Output sample (since the last seek) the grain is centred on. */
  time: number;
  /** Analysis mark it was cut from. */
  mark: number;
  /** Read position (source samples) the voice was at. */
  sourcePos: number;
  /** Pitch target in Hz; 0 for unvoiced and noise grains. */
  f0: number;
  /** Linear gain, before panning. */
  gain: number;
}

export const STREAM = { main: 0, doubleUp: 1, doubleDown: 2, harmony: 3, air: 4 } as const;

export const MAX_HALF_GRAIN = 4096;
/**
 * The furthest a grain can reach past the output position is one block (MAX_BLOCK) + the look-ahead
 * (<= MAX_HALF_GRAIN) + its own half length (<= MAX_HALF_GRAIN) + the growl's delay of a tenth of a
 * period: under 11 000 samples at any sensible sample rate, well inside the ring.
 */
const RING_SIZE = 1 << 15;
const RING_MASK = RING_SIZE - 1;
const HISTORY_SIZE = 1 << 12;
const HISTORY_MASK = HISTORY_SIZE - 1;
/** render() works through longer buffers in pieces, so the ring always covers a piece plus the look-ahead. */
const MAX_BLOCK = 2048;
const MIN_FORMANT = 0.5;
const MAX_FORMANT = 2;
/** A loop shorter than this is a slip of the mouse, not a region. */
const MIN_LOOP_SECONDS = 0.05;
/** Length of the crossfade when the A/B switch is thrown while playing. */
const BYPASS_FADE_SECONDS = 0.012;
/** While a layer has nothing to say (unvoiced speech, or its delay has not elapsed yet) it checks again this often. */
const LAYER_IDLE_SECONDS = 0.002;
/** Nominal delay of each stream behind the main voice, in seconds. */
const LAYER_DELAY = [0, 0.015, 0.025, 0.009, 0];
/** How far each delay drifts either way. */
const LAYER_DRIFT = [0, 0.002, 0.002, 0.002, 0];
/** New drift targets per second. */
const LAYER_DRIFT_RATE = 0.6;
const LAYER_SEEDS = [0x9e3779b9, 0x7f4a7c15, 0x51afd7ed, 0x2545f491, 0x6c8e9cf5];
const HARMONY_WANDER_CENTS = 7;
const HARMONY_WANDER_RATE = 2;
const HARMONY_WANDER_SEED = 0x3c6ef372;
const TREMOR_CENTS = 60;
const TREMOR_DB = 3;

/**
 * Delay of a layer behind the main voice at an output time, in seconds: its nominal delay plus a
 * slow drift, so the layers never form a static comb filter with the main voice.
 */
export function layerDelaySeconds(stream: number, outputSeconds: number, sampleRate: number): number {
  const s = stream >= 0 && stream < LAYER_DELAY.length ? stream | 0 : 0;
  const noise = smoothNoise(Math.round(outputSeconds * sampleRate), Math.round(sampleRate / LAYER_DRIFT_RATE), LAYER_SEEDS[s]);
  return LAYER_DELAY[s] + LAYER_DRIFT[s] * noise * NOISE_UNIT;
}

const RANDOM_UNIT = 1 / (1 << 24);
/** Smooth noise is passed around as a whole number of these, see `smoothNoise`. */
const NOISE_UNIT = 1 / (1 << 20);

/** Synthesis clock and random source of one voice. */
class Voice {
  /** Output time of the next grain centre. */
  next = 0;
  hint = 0;
  active = false;
  done = false;
  private state: number;

  constructor(
    readonly stream: number,
    private readonly seed: number,
  ) {
    this.state = seed;
  }

  reset(): void {
    this.next = 0;
    this.hint = 0;
    this.active = false;
    this.done = false;
    this.state = this.seed;
  }

  /**
   * A whole number, uniform in 0 .. 2^24 - 1 (multiply by RANDOM_UNIT for 0..1): xorshift32, so an
   * export is repeatable.
   */
  random(): number {
    let s = this.state;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.state = s;
    return s >>> 8;
  }
}

/**
 * The numbers one grain is made from. They are handed to the grain writers through this object
 * rather than as arguments: a float passed to (or returned from) a function that the JIT does not
 * inline is boxed on the heap, and render() runs on the audio thread, where nothing should allocate.
 */
class Grain {
  /** Source position the grain is cut around. */
  source = 0;
  /** Output time of its centre. */
  time = 0;
  /** Half its length in output samples. */
  half = 0;
  /** Spacing to the voice's next grain. */
  hop = 0;
  /** Read position of the voice, for the trace. */
  pos = 0;
  /** Pitch target in Hz. */
  f0 = 0;
  gain = 0;
  panL = 1;
  panR = 1;
  /** Gain added above 1 kHz (effort). */
  tilt = 0;
  /** Energy an air grain is scaled to. */
  energy = 0;
}

/** A layer that is off, or has played out after the main voice stopped. */
const finished = (v: Voice) => !v.active || v.done;

export class PsolaEngine {
  readonly sampleRate: number;
  params: ShifterParams = { ...NEUTRAL_PARAMS };
  playing = false;
  ended = false;
  loop = false;
  bypass = false;
  /**
   * Region in source samples. With `loop` on (and at least 50 ms long) playback wraps from loopEnd to
   * loopStart; with `loop` off it stops at loopEnd. `loopEnd <= loopStart` means the whole clip.
   */
  loopStart = 0;
  loopEnd = 0;
  /** Called once per grain when set (tests and diagnostics); costs nothing when unset. */
  trace?: (grain: GrainTrace) => void;

  private readonly src: ShifterSource;
  private readonly samples: Float32Array;
  private readonly positions: Int32Array;
  /** Period of each mark, limited to what a grain can be. */
  private readonly periods: Float32Array;
  private readonly voicedFlags: Uint8Array;
  private readonly f0Ref: number;
  private readonly map: TimeMap;
  private readonly tables: SourceTables;
  private readonly post: PostProcessor;
  /** Per mark: linear gain from emphasis, diction and the gate. */
  private readonly markGain: Float32Array;
  /** Per mark: auto-tune correction in semitones at full strength. */
  private readonly tuneCorrection: Float32Array;
  /** Per mark: interval of the harmony voice that keeps it in the scale. */
  private readonly tuneHarmony: Float32Array;
  private gainsFlat = true;
  private tuneStale = true;

  private readonly ringL = new Float32Array(RING_SIZE);
  private readonly ringR = new Float32Array(RING_SIZE);
  private readonly scratch = new Float32Array(2 * MAX_HALF_GRAIN + 4);
  private readonly grain = new Grain();
  private readonly cursor = new MapCursor();
  /** Goes into `locate` as an output time and comes out as where the main voice was then. */
  private found = 0;
  /** Grains are placed while their centre is less than this many samples past the end of the block. */
  private readonly lookAhead: number;
  /** Output sample index (since the last seek) of the next sample to emit. */
  private outTime = 0;
  /** One past the last output sample any grain has written. */
  private lastWrite = 0;
  /** Output time up to which grains had been placed when the previous block ended (0 after a seek). */
  private placedUntil = 0;

  // Main voice: the only one that moves the read position.
  private readonly main = new Voice(STREAM.main, LAYER_SEEDS[0]);
  /** Output time of the next grain centre. */
  private nextSynth = 0;
  /** Read position in warped time (see TimeMap) and what it maps to: the mark and source position of the next grain. */
  private wPos = 0;
  private markK = 0;
  private inPos = 0;
  /** Source position the read head approached just before `inPos` (differs from it only across a loop wrap). */
  private prePos = 0;
  private lastMark = -1;
  /** Voiced grains since the last unvoiced one (growl groups them). */
  private voicedRun = 0;
  /** The read position ran off the end: no more main grains, the output drains. */
  private stopped = false;
  private endTime = 0;
  private endPos = 0;
  private startPos = 0;

  // Where the main voice was when: one knot per grain, for the layers and the position readout.
  private readonly knotTime = new Float64Array(HISTORY_SIZE);
  private readonly knotPos = new Float64Array(HISTORY_SIZE);
  private readonly knotPre = new Float64Array(HISTORY_SIZE);
  private knots = 0;

  private readonly doubleUp = new Voice(STREAM.doubleUp, LAYER_SEEDS[1]);
  private readonly doubleDown = new Voice(STREAM.doubleDown, LAYER_SEEDS[2]);
  private readonly harmony = new Voice(STREAM.harmony, LAYER_SEEDS[3]);
  private readonly air = new Voice(STREAM.air, LAYER_SEEDS[4]);
  /** Level the air voice is running at (kept while it finishes after being switched off). */
  private airLevel = 0;
  private energyMark = -1;
  private energy = 0;

  // Region state, derived from loop / loopStart / loopEnd whenever they change.
  private keyStart = NaN;
  private keyEnd = NaN;
  private keyLoop = false;
  private regionOn = false;
  private regStart = 0;
  private regEnd = 0;
  private wRegStart = 0;
  private wRegEnd = 0;
  /** The read position is before the region's end, so reaching it wraps (or stops). */
  private armed = false;

  private bypassPos = 0;
  private readonly fadeLength: number;
  private fadeLeft = 0;
  private fadePos = 0;

  // Derived from params.
  private voicedGain = 1;
  private airGain = 0;
  private layerNorm = 1;
  private doubleLevel = 0;
  private detune = 1;
  private panNear = 1;
  private panFar = 1;
  private harmonyLevel = 0;
  private harmonyInScale = false;
  private readonly tiltK: number;
  /** Lattice spacing, in samples, of the layers' delay drift and of the harmony's pitch wander. */
  private readonly driftPeriod: number;
  private readonly wanderPeriod: number;

  constructor(source: ShifterSource) {
    const marks = Math.min(source.positions.length, source.periods.length, source.voiced.length);
    const marked = marks > 0 ? source : withFallbackMarks(source);
    this.sampleRate = source.sampleRate > 0 && Number.isFinite(source.sampleRate) ? source.sampleRate : 48000;
    this.src = marked.sampleRate === this.sampleRate ? marked : { ...marked, sampleRate: this.sampleRate };
    this.samples = this.src.samples;
    this.positions = this.src.positions;
    this.periods = this.src.periods.map((period) => (period > 16 ? Math.min(period, MAX_HALF_GRAIN) : 16));
    this.voicedFlags = this.src.voiced;
    this.f0Ref = this.src.f0Ref > 0 && Number.isFinite(this.src.f0Ref) ? this.src.f0Ref : 0;

    const count = Math.min(this.positions.length, this.periods.length, this.voicedFlags.length);
    this.map = new TimeMap(this.src);
    this.tables = buildTables(this.src, count);
    this.markGain = new Float32Array(count).fill(1);
    this.tuneCorrection = new Float32Array(count);
    this.tuneHarmony = new Float32Array(count);
    this.post = new PostProcessor(this.sampleRate);

    // The longest grain this source can produce, plus room for rasp to pull a grain early.
    this.lookAhead = Math.min(MAX_HALF_GRAIN, Math.ceil((this.tables.maxPeriod / MIN_FORMANT) * 1.1) + 8);
    this.fadeLength = Math.max(16, Math.round(BYPASS_FADE_SECONDS * this.sampleRate));
    this.tiltK = 1 - Math.exp((-2 * Math.PI * 1000) / this.sampleRate);
    this.driftPeriod = Math.max(1, Math.round(this.sampleRate / LAYER_DRIFT_RATE));
    this.wanderPeriod = Math.max(1, Math.round(this.sampleRate / HARMONY_WANDER_RATE));
    this.derive();
    this.restart(0);
  }

  get length(): number {
    return this.samples.length;
  }

  /** Source position (samples) currently audible at the output. */
  get position(): number {
    if (this.bypass) return Math.min(this.bypassPos, this.length);
    if (this.ended) return this.endPos;
    this.found = this.outTime;
    return clamp(this.locate() ? this.found : this.startPos, 0, this.length);
  }

  /** Applies the given fields. Every value is clamped to a safe range; non-finite values are ignored. */
  setParams(params: Partial<ShifterParams>): void {
    if (!params || typeof params !== 'object') return;
    const old = this.params;
    const p = sanitise(old, params);
    this.params = p;

    if (p.deEssDb !== old.deEssDb || p.robot !== old.robot || p.robotFreq !== old.robotFreq || p.crush !== old.crush) {
      this.post.setParams({ deEssDb: p.deEssDb, robot: p.robot, robotFreq: p.robotFreq, crush: p.crush });
    }
    if (p.pauses !== old.pauses || p.vowels !== old.vowels) {
      // The read position stays where it is in the source; only its warped time changes.
      this.map.build(p.pauses, p.vowels);
      this.wPos = this.map.toWarp(this.inPos);
      this.keyStart = NaN;
      this.syncRegion();
    }
    if (p.emphasis !== old.emphasis || p.articulationDb !== old.articulationDb || p.clean !== old.clean) {
      this.gainsFlat = fillGains(this.tables, p.emphasis, p.articulationDb, p.clean, this.markGain);
    }
    if (
      p.tuneKey !== old.tuneKey ||
      p.tuneScale !== old.tuneScale ||
      p.tuneGlideMs !== old.tuneGlideMs ||
      p.intonation !== old.intonation ||
      p.pitch !== old.pitch ||
      p.endingSemitones !== old.endingSemitones ||
      p.speed !== old.speed ||
      p.pauses !== old.pauses ||
      p.vowels !== old.vowels ||
      p.harmonyInterval !== old.harmonyInterval
    ) {
      this.tuneStale = true;
    }
    if (p.tune > 0 && this.tuneStale) {
      fillTuning(
        this.src,
        this.tables,
        {
          f0Ref: this.f0Ref,
          intonation: p.intonation,
          pitch: p.pitch,
          endingSemitones: p.endingSemitones,
          speed: p.speed,
          stretch: this.map.stretch,
          glideMs: p.tuneGlideMs,
          key: p.tuneKey,
          scale: TUNE_SCALES[p.tuneScale].notes,
          harmonyInterval: p.harmonyInterval,
        },
        this.tuneCorrection,
        this.tuneHarmony,
      );
      this.tuneStale = false;
    }
    this.derive();
  }

  play(): void {
    if (this.ended || (this.bypass ? this.bypassPos : this.inPos) >= this.length) {
      this.syncRegion();
      this.seek(this.regionOn ? this.regStart : 0);
    }
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  seek(samplePosition: number): void {
    this.restart(samplePosition);
  }

  /** A/B: true plays the untouched source. Switching while playing crossfades, so there is no gap. */
  setBypass(bypass: boolean): void {
    if (bypass === this.bypass) return;
    const fade = this.playing && !this.ended ? this.fadeLength : 0;
    if (bypass) {
      // What is already in the rings fades out under the source.
      this.bypassPos = Math.floor(this.position);
      this.bypass = true;
      this.keyStart = NaN;
      this.syncRegion();
    } else {
      const from = this.bypassPos;
      this.bypass = false;
      this.restart(from);
      this.fadePos = from;
    }
    this.fadeLeft = fade;
  }

  /** Sets the region (source samples) that `loop` repeats, or that playback stops at when `loop` is off. `end` <= `start` means the whole clip. */
  setLoopRegion(start: number, end: number): void {
    this.loopStart = Math.round(clamp(finite(start, 0), 0, this.length));
    this.loopEnd = Math.round(clamp(finite(end, 0), 0, this.length));
    this.syncRegion();
  }

  /** Fills the next block of audio. With `right`, renders stereo; otherwise a mono mix into `left`. */
  render(left: Float32Array, right?: Float32Array): void {
    const total = right ? Math.min(left.length, right.length) : left.length;
    if (!this.playing) {
      left.fill(0);
      right?.fill(0);
      return;
    }
    const processed = !this.bypass;
    for (let offset = 0; offset < total; offset += MAX_BLOCK) {
      const n = Math.min(MAX_BLOCK, total - offset);
      if (!this.playing) {
        left.fill(0, offset);
        right?.fill(0, offset);
        break;
      }
      this.syncRegion();
      if (this.bypass) this.renderBypass(left, right, offset, n);
      else this.renderGrains(left, right, offset, n);
    }
    if (left.length > total) left.fill(0, total);
    if (right && right.length > total) right.fill(0, total);
    if (processed) this.post.process(left, right);
  }

  private renderGrains(left: Float32Array, right: Float32Array | undefined, offset: number, n: number): void {
    const blockEnd = this.outTime + n;
    const limit = blockEnd + this.lookAhead;
    while (!this.stopped && this.nextSynth < limit) this.placeMain();
    const layered = this.voicedGain > 0;
    this.placeLayer(this.doubleUp, layered && this.doubleLevel > 0, limit);
    this.placeLayer(this.doubleDown, layered && this.doubleLevel > 0, limit);
    this.placeLayer(this.harmony, layered && this.harmonyLevel > 0, limit);
    this.placeAir(this.airGain > 0, limit);

    const ringL = this.ringL;
    const ringR = this.ringR;
    if (right) {
      for (let i = 0; i < n; i++) {
        const idx = (this.outTime + i) & RING_MASK;
        left[offset + i] = ringL[idx];
        right[offset + i] = ringR[idx];
        ringL[idx] = 0;
        ringR[idx] = 0;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const idx = (this.outTime + i) & RING_MASK;
        left[offset + i] = (ringL[idx] + ringR[idx]) * 0.5;
        ringL[idx] = 0;
        ringR[idx] = 0;
      }
    }

    // Coming out of bypass: the source carries on underneath until the first grains have built up.
    for (let i = 0; i < n && this.fadeLeft > 0; i++, this.fadeLeft--, this.fadePos++) {
      const a = this.fadeLeft / this.fadeLength;
      const dry = this.fadePos < this.samples.length ? this.samples[this.fadePos] : 0;
      left[offset + i] = left[offset + i] * (1 - a) + dry * a;
      if (right) right[offset + i] = right[offset + i] * (1 - a) + dry * a;
    }

    this.outTime = blockEnd;
    this.placedUntil = limit;
    if (this.stopped && blockEnd >= this.endTime && blockEnd >= this.lastWrite && this.layersDone()) this.finish(this.endPos);
  }

  private renderBypass(left: Float32Array, right: Float32Array | undefined, offset: number, n: number): void {
    const s = this.samples;
    const len = s.length;
    for (let i = 0; i < n; i++) {
      if (this.armed && this.bypassPos >= this.regEnd) {
        if (this.loop) {
          this.bypassPos = this.regStart;
        } else {
          this.finish(this.regEnd);
        }
      } else if (this.bypassPos >= len) {
        if (this.loop && len > 0) {
          this.bypassPos = this.regionOn ? this.regStart : 0;
          this.armed = this.regionOn;
        } else {
          this.finish(len);
        }
      }
      if (!this.playing) {
        left.fill(0, offset + i, offset + n);
        right?.fill(0, offset + i, offset + n);
        break;
      }
      let l = s[this.bypassPos];
      let r = l;
      if (this.fadeLeft > 0) {
        // Going into bypass: the grains already synthesised fade out under the source.
        const a = this.fadeLeft / this.fadeLength;
        const idx = (this.outTime + i) & RING_MASK;
        if (right) {
          r = l * (1 - a) + this.ringR[idx] * a;
          l = l * (1 - a) + this.ringL[idx] * a;
        } else {
          l = l * (1 - a) + (this.ringL[idx] + this.ringR[idx]) * 0.5 * a;
        }
        this.fadeLeft--;
      }
      left[offset + i] = l;
      if (right) right[offset + i] = r;
      this.bypassPos += 1;
    }
    this.outTime += n;
  }

  /** Restarts synthesis at a source position: clocks, random sources and filters all start over, so a render is repeatable. */
  private restart(samplePosition: number): void {
    const pos = clamp(finite(samplePosition, 0), 0, this.length);
    this.ringL.fill(0);
    this.ringR.fill(0);
    this.outTime = 0;
    this.lastWrite = 0;
    this.placedUntil = 0;
    this.nextSynth = 0;
    this.knots = 0;
    this.stopped = false;
    this.ended = false;
    this.endTime = 0;
    this.lastMark = -1;
    this.voicedRun = 0;
    this.fadeLeft = 0;
    this.main.reset();
    this.doubleUp.reset();
    this.doubleDown.reset();
    this.harmony.reset();
    this.air.reset();
    this.startPos = pos;
    this.bypassPos = Math.floor(pos);
    this.wPos = this.map.toWarp(pos);
    this.inPos = pos;
    this.keyStart = NaN;
    this.syncRegion();
    this.post.reset();
  }

  private finish(position: number): void {
    this.playing = false;
    this.ended = true;
    this.endPos = position;
    this.inPos = position;
  }

  /** Brings the region state in line with `loop`, `loopStart` and `loopEnd`, which callers may set at any time. */
  private syncRegion(): void {
    if (this.loopStart === this.keyStart && this.loopEnd === this.keyEnd && this.loop === this.keyLoop) return;
    this.keyStart = this.loopStart;
    this.keyEnd = this.loopEnd;
    this.keyLoop = this.loop;
    const start = Math.round(clamp(finite(this.loopStart, 0), 0, this.length));
    const end = Math.round(clamp(finite(this.loopEnd, 0), 0, this.length));
    this.regionOn = end > start && (!this.loop || end - start >= MIN_LOOP_SECONDS * this.sampleRate);
    this.regStart = this.regionOn ? start : 0;
    this.regEnd = this.regionOn ? end : this.length;
    this.wRegStart = this.map.toWarp(this.regStart);
    this.wRegEnd = this.map.toWarp(this.regEnd);
    this.armed = this.regionOn && (this.bypass ? this.bypassPos < end : this.wPos < this.wRegEnd);
    if (!this.stopped) this.resolve();
  }

  /** Turns the warped read position into the next grain's mark and source position, wrapping or stopping at the end. */
  private resolve(): void {
    const map = this.map;
    let pre = -1;
    if (this.armed && this.wPos >= this.wRegEnd) {
      const span = this.wRegEnd - this.wRegStart;
      if (!this.loop || !(span > 0)) return this.stopAt(this.regEnd);
      pre = this.regEnd;
      this.wPos = this.wRegStart + ((this.wPos - this.wRegEnd) % span);
    } else if (!(this.wPos < map.total)) {
      if (!this.loop || !(map.total > 0)) return this.stopAt(this.length);
      pre = this.length;
      if (this.regionOn && this.wRegEnd > this.wRegStart) {
        this.wPos = this.wRegStart + ((this.wPos - map.total) % (this.wRegEnd - this.wRegStart));
        this.armed = true;
      } else {
        this.wPos %= map.total;
      }
    }
    const cursor = this.cursor;
    cursor.warp = this.wPos;
    cursor.segment = this.markK;
    map.atWarp(cursor);
    this.markK = cursor.segment;
    this.inPos = cursor.source;
    this.prePos = cursor.source;
    if (pre >= 0) this.prePos = pre;
  }

  private stopAt(position: number): void {
    this.stopped = true;
    this.endTime = this.nextSynth;
    this.endPos = position;
    this.inPos = position;
    this.prePos = position;
  }

  private layersDone(): boolean {
    return finished(this.doubleUp) && finished(this.doubleDown) && finished(this.harmony) && finished(this.air);
  }

  /** Scalars the grain loops need, worked out once per parameter change. */
  private derive(): void {
    const p = this.params;
    // Whisper crossfades the pitched grains into the noise voice at constant power; breath adds noise on top.
    const pitched = p.whisper >= 1 ? 0 : Math.cos((p.whisper * Math.PI) / 2) * (1 - 0.3 * p.breath);
    const airy = Math.sin((p.whisper * Math.PI) / 2) + 0.7 * p.breath;
    const over = Math.max(1, Math.hypot(pitched, airy));
    this.voicedGain = pitched / over;
    this.airGain = airy / over;

    this.doubleLevel = 0.7 * p.double;
    this.harmonyLevel = p.harmony;
    this.layerNorm = 1 / Math.sqrt(1 + 2 * this.doubleLevel * this.doubleLevel + this.harmonyLevel * this.harmonyLevel);
    this.detune = Math.pow(2, Math.max(p.doubleDetuneCents, 3) / 1200);
    // Constant-power pan, scaled so that a centred voice has gain 1 in both channels.
    const angle = ((1 - p.width) * Math.PI) / 4;
    this.panNear = Math.SQRT2 * Math.cos(angle);
    this.panFar = Math.SQRT2 * Math.sin(angle);
    this.harmonyInScale = p.tune > 0 && TUNE_SCALES[p.tuneScale].notes.length < 12;
  }

  /** Sets `grain.f0` to the pitch target of a voiced mark from everything that is tied to the source: melody, pitch, phrase ending, auto-tune. */
  private aim(k: number): void {
    const p = this.params;
    const f0 = this.sampleRate / this.periods[k];
    let target = this.f0Ref > 0 ? this.f0Ref * Math.pow(f0 / this.f0Ref, p.intonation) : f0;
    target *= p.pitch;
    if (p.endingSemitones !== 0) {
      const w = this.tables.endWeight[k];
      if (w > 0) target *= Math.pow(2, (p.endingSemitones * w) / 12);
    }
    if (p.tune > 0) target *= Math.pow(2, (p.tune * this.tuneCorrection[k]) / 12);
    this.grain.f0 = target;
  }

  /**
   * Vibrato and tremor on `grain.f0`: they depend only on output time (`grain.time`), so every voice
   * wobbles together, and they come after auto-tune, so tuning cannot iron them out.
   */
  private wobble(): void {
    const p = this.params;
    const g = this.grain;
    const seconds = g.time / this.sampleRate;
    if (p.vibratoCents > 0) g.f0 *= Math.pow(2, (p.vibratoCents * Math.sin(2 * Math.PI * p.vibratoRate * seconds)) / 1200);
    if (p.tremor > 0) {
      // Three slow sines at rates that never line up: an irregular shake that is a pure function of time.
      const w = 2 * Math.PI * seconds;
      const sway = (Math.sin(w * 4.3 + 0.4) + Math.sin(w * 5.7 + 2.1) + Math.sin(w * 7.1 + 4.4)) / 3;
      g.f0 *= Math.pow(2, (TREMOR_CENTS * p.tremor * sway) / 1200);
    }
    g.f0 = clamp(g.f0, 30, 1600);
  }

  /** Tremor on `grain.gain`, at `grain.time`: the same kind of shake as on the pitch, at its own rates. */
  private tremble(): void {
    const g = this.grain;
    const w = (2 * Math.PI * g.time) / this.sampleRate;
    const sway = (Math.sin(w * 4.7 + 5.2) + Math.sin(w * 6.1 + 1.3) + Math.sin(w * 7.7 + 3.0)) / 3;
    g.gain *= Math.pow(10, (TREMOR_DB * this.params.tremor * sway) / 20);
  }

  private placeMain(): void {
    const p = this.params;
    const k = this.markK;
    const pos = this.inPos;
    const period = this.periods[k];
    const half = Math.min(MAX_HALF_GRAIN, period / p.formant);

    // After a reset, start the grain on its rising edge rather than mid-window.
    if (this.nextSynth - half < this.outTime) this.nextSynth = this.outTime + half;
    const c = this.nextSynth;
    const knot = this.knots++ & HISTORY_MASK;
    this.knotTime[knot] = c;
    this.knotPos[knot] = pos;
    this.knotPre[knot] = this.prePos;

    const g = this.grain;
    g.pos = pos;
    g.half = half;
    let hop: number;
    if (this.voicedFlags[k] === 1) {
      this.aim(k);
      const base = g.f0;
      g.time = c;
      this.wobble();
      const target = g.f0;
      hop = Math.max(2, this.sampleRate / target);
      // Keep loudness roughly constant: more pulses per second would otherwise add power.
      let gain = Math.sqrt(hop / period) * Math.sqrt(p.formant);
      let centre = c;
      if (p.growl > 0) {
        // A subharmonic at 40-90 Hz: one pulse in every 2, 3 or 4 stays strong, the rest are weakened and late.
        const order = base < 162.5 ? 2 : base < 227.5 ? 3 : 4;
        const weak = 1 - 0.7 * p.growl;
        gain *= Math.sqrt(order / (1 + (order - 1) * weak * weak));
        if (this.voicedRun % order !== 0) {
          gain *= weak;
          centre += 0.1 * p.growl * hop;
        }
      }
      this.voicedRun++;
      g.hop = hop;
      g.gain = gain * this.voicedGain * this.layerNorm;
      g.panL = 1;
      g.panR = 1;
      if (p.tremor > 0) this.tremble();
      g.time = centre;
      this.emitVoiced(this.main, k);
    } else {
      hop = period;
      // A pulse shrinks or grows with the timbre; a noise grain that did the same would leave gaps
      // between itself and its neighbours (a buzz at the grain rate) or pile up on them. It stays a
      // period long and reads a longer or shorter stretch of noise instead. Resampled, it no longer
      // lines up with its neighbours, hence the window whose overlaps add up in power.
      const resampled = Math.abs(p.formant - 1) > 0.02;
      if (resampled) g.half = Math.min(MAX_HALF_GRAIN, period);
      let gain = hop / g.half; // Window sum normalisation for noise grains.
      let centre = this.positions[k];
      let repeated = false;
      if (k === this.lastMark && p.speed < this.map.stretchAt(k)) {
        // Slowed down, every noise mark is used several times, and the same 5 ms of noise over and
        // over is a buzz at the grain rate: read the repeats from a random spot nearby, with random
        // polarity, so they carry no period. (At full rate a mark only repeats at a voicing edge.)
        // (A whole number of samples: interpolating between samples would dull the noise.)
        centre += Math.round((this.main.random() * RANDOM_UNIT * 2 - 1) * hop);
        if (this.main.random() & 1) gain = -gain;
        repeated = true;
      }
      if (!this.gainsFlat) gain *= this.markGain[k];
      this.voicedRun = 0;
      g.source = centre;
      g.time = c;
      g.gain = gain;
      g.panL = 1;
      g.panR = 1;
      g.tilt = 0;
      if (p.tremor > 0) this.tremble();
      this.writeGrain(repeated || resampled);
      if (this.trace) this.trace({ stream: STREAM.main, time: c, mark: k, sourcePos: pos, f0: 0, gain: g.gain });
    }

    this.lastMark = k;
    this.wPos += hop * p.speed;
    this.nextSynth = c + hop;
    this.resolve();
  }

  /** What every pitched grain goes through after its voice has set pitch, level and tremor (in `grain`): rasp, mark gains, effort. */
  private emitVoiced(v: Voice, k: number): void {
    const p = this.params;
    const g = this.grain;
    let gain = g.gain;
    if (p.rasp > 0) {
      // Jitter moves the grain, never the clock, so mean pitch and duration stay exact.
      g.time += (v.random() * RANDOM_UNIT * 2 - 1) * 0.04 * p.rasp * g.hop;
      gain *= Math.pow(10, ((v.random() * RANDOM_UNIT * 2 - 1) * 2.5 * p.rasp) / 20);
    }
    if (!this.gainsFlat) gain *= this.markGain[k];
    g.gain = gain;
    g.source = this.positions[k];
    g.tilt = 0;
    if (p.effort !== 0) g.tilt = Math.pow(10, (9 * p.effort * this.tables.voicedWeight[k]) / 20) - 1;
    if (gain !== 0) this.writeGrain(false);
    if (this.trace) this.trace({ stream: v.stream, time: g.time, mark: k, sourcePos: g.pos, f0: g.f0, gain });
  }

  /**
   * Overlap-adds the grain described by `grain`: the source around `source`, resampled by the formant
   * ratio, windowed over ± `half` output samples around `time`. `sine` uses the power-complementary
   * window that suits grains which do not line up with their neighbours.
   */
  private writeGrain(sine: boolean): void {
    const g = this.grain;
    const centre = g.source;
    const c = g.time;
    const half = g.half;
    const gainL = g.gain * g.panL;
    const gainR = g.gain * g.panR;
    const tilt = g.tilt;
    const t0 = Math.max(this.outTime, Math.ceil(c - half));
    const t1 = Math.floor(c + half);
    if (!(t1 >= t0)) return;
    const s = this.samples;
    const len = s.length;
    const ringL = this.ringL;
    const ringR = this.ringR;
    const f = this.params.formant;
    // The window is a cosine of the distance from the centre; rotate a phasor instead of calling cos per sample.
    const step = (sine ? Math.PI / 2 : Math.PI) / half;
    const base = sine ? 0 : 0.5;
    const depth = sine ? 1 : 0.5;
    const cs = Math.cos(step);
    const sn = Math.sin(step);
    let wc = Math.cos((t0 - c) * step);
    let ws = Math.sin((t0 - c) * step);
    if (tilt === 0) {
      for (let t = t0; t <= t1; t++) {
        const sp = centre + (t - c) * f;
        const i0 = Math.floor(sp);
        if (i0 >= 0 && i0 + 1 < len) {
          const v = (s[i0] + (s[i0 + 1] - s[i0]) * (sp - i0)) * (base + depth * wc);
          ringL[t & RING_MASK] += v * gainL;
          ringR[t & RING_MASK] += v * gainR;
        }
        const next = wc * cs - ws * sn;
        ws = ws * cs + wc * sn;
        wc = next;
      }
    } else {
      // Effort: a first-order shelf above 1 kHz, then rescaled to the energy the grain had, so the
      // control changes the balance of the voice and not its level, whatever its spectrum.
      const k = this.tiltK;
      const buf = this.scratch;
      let lp = 0;
      let primed = false;
      let before = 0;
      let after = 0;
      for (let t = t0; t <= t1; t++) {
        const sp = centre + (t - c) * f;
        const i0 = Math.floor(sp);
        let v = 0;
        if (i0 >= 0 && i0 + 1 < len) {
          const w = base + depth * wc;
          const x = s[i0] + (s[i0 + 1] - s[i0]) * (sp - i0);
          if (!primed) {
            lp = x;
            primed = true;
          }
          // High-pass as x minus the mean of the low-pass before and after its update: unlike either
          // alone, that passes the top of the band at exactly 1, at any sample rate.
          const was = lp;
          lp += (x - lp) * k;
          v = (x + tilt * (x - 0.5 * (was + lp))) * w;
          before += x * w * (x * w);
        }
        buf[t - t0] = v;
        after += v * v;
        const next = wc * cs - ws * sn;
        ws = ws * cs + wc * sn;
        wc = next;
      }
      if (!(after > 0)) return;
      const scale = Math.sqrt(before / after);
      for (let t = t0; t <= t1; t++) {
        const v = buf[t - t0] * scale;
        ringL[t & RING_MASK] += v * gainL;
        ringR[t & RING_MASK] += v * gainR;
      }
    }
    if (t1 + 1 > this.lastWrite) this.lastWrite = t1 + 1;
  }

  /**
   * Replaces the output time in `found` with the source position of the main voice at that time,
   * from its history. False (and `found` is left alone) for a time before the first grain since the
   * last seek.
   */
  private locate(): boolean {
    const time = this.found;
    const n = this.knots;
    if (n === 0) return false;
    const newest = (n - 1) & HISTORY_MASK;
    if (time >= this.knotTime[newest]) {
      // Between the newest grain and the next one (or the end of the clip).
      const t0 = this.knotTime[newest];
      const p0 = this.knotPos[newest];
      this.found = time >= this.nextSynth || this.nextSynth <= t0 ? this.inPos : p0 + ((this.prePos - p0) * (time - t0)) / (this.nextSynth - t0);
      return true;
    }
    const oldest = Math.max(0, n - HISTORY_SIZE);
    let i = n - 2;
    while (i >= oldest && this.knotTime[i & HISTORY_MASK] > time) i--;
    if (i < oldest) return false;
    const t0 = this.knotTime[i & HISTORY_MASK];
    const t1 = this.knotTime[(i + 1) & HISTORY_MASK];
    const p0 = this.knotPos[i & HISTORY_MASK];
    this.found = t1 > t0 ? p0 + ((this.knotPre[(i + 1) & HISTORY_MASK] - p0) * (time - t0)) / (t1 - t0) : p0;
    return true;
  }

  /** The mark nearest to the source position in `found`, searched from where the voice last was. */
  private markAt(v: Voice): number {
    const cursor = this.cursor;
    cursor.source = this.found;
    cursor.segment = v.hint;
    this.map.atSource(cursor);
    return (v.hint = cursor.segment);
  }

  /**
   * Wakes or parks a layer. A layer that was off starts where the main voice's next grains go, so it
   * fades in over the same grains that make room for it in the mix: no bump in level, no click.
   */
  private wake(v: Voice, on: boolean): boolean {
    if (!on) {
      v.active = false;
      return false;
    }
    if (!v.active) {
      v.active = true;
      v.done = false;
      if (v.next < this.placedUntil) v.next = this.placedUntil;
    }
    return !v.done;
  }

  /** Doubles and harmony: pitched grains only, cut from where the main voice was `delay` ago. */
  private placeLayer(v: Voice, on: boolean, limit: number): void {
    if (!this.wake(v, on)) return;
    const p = this.params;
    const sr = this.sampleRate;
    const idle = LAYER_IDLE_SECONDS * sr;
    while (v.next < limit) {
      const c = v.next;
      // The same sum as layerDelaySeconds, spelled out so that no float crosses a call.
      const drift = smoothNoise(Math.round(c), this.driftPeriod, LAYER_SEEDS[v.stream]) * NOISE_UNIT;
      this.found = c - (LAYER_DELAY[v.stream] + LAYER_DRIFT[v.stream] * drift) * sr;
      if (this.stopped && this.found >= this.endTime) {
        v.done = true;
        return;
      }
      const k = this.locate() ? this.markAt(v) : -1;
      if (k < 0 || this.voicedFlags[k] !== 1) {
        v.next = c + idle;
        continue;
      }
      const period = this.periods[k];
      const half = Math.min(MAX_HALF_GRAIN, period / p.formant);
      if (c - half < this.outTime) {
        // Just woken: move to where a whole grain fits, and look again at what the main voice was doing then.
        v.next = this.outTime + half;
        continue;
      }

      const g = this.grain;
      this.aim(k);
      let target = g.f0;
      let level: number;
      if (v === this.harmony) {
        // A few cents of wander, as between two singers: at an exact interval the two pulse trains
        // would stay locked in whatever phase they started, and the partials they share would add
        // or cancel for the whole word.
        const wanderCents = HARMONY_WANDER_CENTS * smoothNoise(Math.round(c), this.wanderPeriod, HARMONY_WANDER_SEED) * NOISE_UNIT;
        // However low that is: below half the source pitch the grains stop overlapping and the
        // voice turns into separate pulses, as the main voice does there too, but it stays the
        // interval that was asked for.
        target *= Math.pow(2, (this.harmonyInScale ? this.tuneHarmony[k] : p.harmonyInterval) / 12 + wanderCents / 1200);
        level = this.harmonyLevel;
        g.panL = 1;
        g.panR = 1;
      } else {
        const up = v === this.doubleUp;
        target *= up ? this.detune : 1 / this.detune;
        g.panL = up ? this.panNear : this.panFar;
        g.panR = up ? this.panFar : this.panNear;
        level = this.doubleLevel;
      }
      g.f0 = target;
      g.time = c;
      this.wobble();
      const hop = Math.max(2, sr / g.f0);
      g.pos = this.found;
      g.half = half;
      g.hop = hop;
      g.gain = Math.sqrt(hop / period) * Math.sqrt(p.formant) * level * this.voicedGain * this.layerNorm;
      if (p.tremor > 0) this.tremble();
      this.emitVoiced(v, k);
      v.next = c + hop;
    }
  }

  /**
   * The noise voice behind whisper and breath. Wherever the main voice is in voiced speech it scatters
   * short grains of that same speech at random times with random polarity: the result has no pitch
   * but keeps the speaker's formants. Each grain is scaled to the energy of the pitched grain it
   * stands in for, so the level does not depend on pitch or on where in the cycle it was cut.
   */
  private placeAir(on: boolean, limit: number): void {
    const v = this.air;
    const p = this.params;
    const sr = this.sampleRate;
    const idle = LAYER_IDLE_SECONDS * sr;
    // Grains are scattered up to a third of the longest grain around the clock: stay that far inside
    // what the main voice has laid down, so the scatter never reads past its history.
    let horizon = limit - Math.ceil(this.tables.maxPeriod / (6 * MIN_FORMANT)) - 1;
    if (on) {
      if (!this.wake(v, true)) return;
      this.airLevel = this.airGain;
    } else {
      if (!v.active || v.done) {
        v.active = false;
        return;
      }
      // Just switched off: carry on at the old level up to where the main voice's grains at the
      // new balance begin, so the two cross over instead of leaving a dip.
      horizon = this.placedUntil;
      v.active = false;
    }
    while (v.next < horizon) {
      const c = v.next;
      if (this.stopped && c >= this.endTime) {
        v.done = true;
        return;
      }
      this.found = c;
      const k = this.locate() ? this.markAt(v) : -1;
      if (k < 0 || this.voicedFlags[k] !== 1) {
        v.next = c + idle;
        continue;
      }
      const period = this.periods[k];
      // One period long (never two pulses in a grain, so no trace of the pitch), three per period.
      const half = Math.max(8, Math.min(MAX_HALF_GRAIN, period / (2 * p.formant)));
      const hop = (half * 2) / 3;
      let centre = c + (v.random() * RANDOM_UNIT - 0.5) * hop;
      if (centre - half < this.outTime) centre = this.outTime + half;
      // Cut from where the main voice was at the grain's own (scattered) time, anywhere in the cycle.
      const g = this.grain;
      g.pos = this.found;
      this.found = centre;
      if (this.locate()) g.pos = this.found;
      g.source = g.pos + (v.random() * RANDOM_UNIT - 0.5) * period;
      g.time = centre;
      g.half = half;
      let gain = v.random() & 1 ? -this.airLevel : this.airLevel;
      if (!this.gainsFlat) gain *= this.markGain[k];
      g.gain = gain;
      if (p.tremor > 0) this.tremble();
      // Power of the voiced speech here, from the pitched grain: a Hann² window averages 3/8 over its two periods.
      this.measureGrain(k);
      g.energy = (this.energy / (0.75 * period)) * hop;
      this.writeAirGrain();
      if (this.trace) this.trace({ stream: STREAM.air, time: centre, mark: k, sourcePos: g.pos, f0: 0, gain: g.gain });
      v.next = c + hop;
    }
  }

  /** Leaves in `energy` the energy of the two-period Hann grain around mark k, in the source. */
  private measureGrain(k: number): void {
    if (k === this.energyMark) return;
    const period = this.periods[k];
    const s = this.samples;
    const centre = this.positions[k];
    const from = Math.max(0, Math.ceil(centre - period));
    const to = Math.min(s.length - 1, Math.floor(centre + period));
    const w = Math.PI / period;
    let sum = 0;
    for (let i = from; i <= to; i++) {
      const v = s[i] * (0.5 + 0.5 * Math.cos((i - centre) * w));
      sum += v * v;
    }
    this.energyMark = k;
    this.energy = sum;
  }

  /**
   * One noise grain from `grain`: high-passed (a whisper has far less low end than voiced speech),
   * sine-windowed, then scaled so its energy is `energy`. Leaves the gain that took in `grain.gain`.
   */
  private writeAirGrain(): void {
    const g = this.grain;
    const centre = g.source;
    const c = g.time;
    const half = g.half;
    const gain = g.gain;
    const energy = g.energy;
    g.gain = 0;
    const t0 = Math.max(this.outTime, Math.ceil(c - half));
    const t1 = Math.floor(c + half);
    if (!(t1 >= t0) || !(energy > 0)) return;
    const s = this.samples;
    const len = s.length;
    const buf = this.scratch;
    const f = this.params.formant;
    const k = 1 - Math.exp((-2 * Math.PI * 400 * f) / this.sampleRate);
    const step = Math.PI / (2 * half);
    const cs = Math.cos(step);
    const sn = Math.sin(step);
    let wc = Math.cos((t0 - c) * step);
    let ws = Math.sin((t0 - c) * step);
    let lp = 0;
    let lp2 = 0;
    let primed = false;
    let sum = 0;
    for (let t = t0; t <= t1; t++) {
      const sp = centre + (t - c) * f;
      const i0 = Math.floor(sp);
      let v = 0;
      if (i0 >= 0 && i0 + 1 < len) {
        const x = s[i0] + (s[i0 + 1] - s[i0]) * (sp - i0);
        if (!primed) {
          lp = x;
          primed = true;
        }
        lp += (x - lp) * k;
        v = (x - lp) * wc;
      }
      // Once more after the window, whose short span would otherwise smear energy back down.
      lp2 += (v - lp2) * k;
      v -= lp2;
      buf[t - t0] = v;
      sum += v * v;
      const next = wc * cs - ws * sn;
      ws = ws * cs + wc * sn;
      wc = next;
    }
    if (!(sum > 0)) return;
    // A grain cut from a near-silent part of the cycle is not blown up to full level.
    const scale = gain * Math.min(16, Math.sqrt(energy / sum));
    const ringL = this.ringL;
    const ringR = this.ringR;
    for (let t = t0; t <= t1; t++) {
      const v = buf[t - t0] * scale;
      ringL[t & RING_MASK] += v;
      ringR[t & RING_MASK] += v;
    }
    if (t1 + 1 > this.lastWrite) this.lastWrite = t1 + 1;
    g.gain = scale;
  }
}

/** Clamps every field to a safe range; fields that are missing or not finite keep their current value. */
function sanitise(current: ShifterParams, next: Partial<ShifterParams>): ShifterParams {
  const pick = (value: unknown, old: number, min: number, max: number) => (typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : old);
  return {
    pitch: pick(next.pitch, current.pitch, 0.25, 4),
    formant: pick(next.formant, current.formant, MIN_FORMANT, MAX_FORMANT),
    speed: pick(next.speed, current.speed, 0.25, 4),
    intonation: pick(next.intonation, current.intonation, 0, 3),
    vibratoCents: pick(next.vibratoCents, current.vibratoCents, 0, 200),
    vibratoRate: pick(next.vibratoRate, current.vibratoRate, 0.5, 12),
    breath: pick(next.breath, current.breath, 0, 1),
    tremor: pick(next.tremor, current.tremor, 0, 1),
    tune: pick(next.tune, current.tune, 0, 1),
    tuneGlideMs: pick(next.tuneGlideMs, current.tuneGlideMs, 0, 2000),
    tuneKey: Math.round(pick(next.tuneKey, current.tuneKey, 0, 11)),
    tuneScale: Math.round(pick(next.tuneScale, current.tuneScale, 0, TUNE_SCALES.length - 1)),
    pauses: pick(next.pauses, current.pauses, 0.1, 4),
    vowels: pick(next.vowels, current.vowels, 0.5, 3),
    emphasis: pick(next.emphasis, current.emphasis, 0, 3),
    endingSemitones: pick(next.endingSemitones, current.endingSemitones, -12, 12),
    articulationDb: pick(next.articulationDb, current.articulationDb, -12, 12),
    effort: pick(next.effort, current.effort, -1, 1),
    whisper: pick(next.whisper, current.whisper, 0, 1),
    rasp: pick(next.rasp, current.rasp, 0, 1),
    growl: pick(next.growl, current.growl, 0, 1),
    double: pick(next.double, current.double, 0, 1),
    doubleDetuneCents: pick(next.doubleDetuneCents, current.doubleDetuneCents, 0, 100),
    width: pick(next.width, current.width, 0, 1),
    harmony: pick(next.harmony, current.harmony, 0, 1),
    harmonyInterval: Math.round(pick(next.harmonyInterval, current.harmonyInterval, -12, 12)),
    clean: pick(next.clean, current.clean, 0, 1),
    deEssDb: pick(next.deEssDb, current.deEssDb, 0, 24),
    robot: pick(next.robot, current.robot, 0, 1),
    robotFreq: pick(next.robotFreq, current.robotFreq, 1, 5000),
    crush: pick(next.crush, current.crush, 0, 1),
  };
}

/**
 * Smooth noise in -1..1, in units of NOISE_UNIT, as a pure function of a sample time and a seed, with
 * a new random target every `period` samples. Whole numbers in and out: it is asked once per grain on
 * the audio thread, where a float passed to or returned from a function can cost a heap allocation.
 */
function smoothNoise(time: number, period: number, seed: number): number {
  const i = Math.floor(time / period);
  const f = (time - i * period) / period;
  const a = lattice(i, seed);
  return Math.round((a + (lattice(i + 1, seed) - a) * f * f * (3 - 2 * f)) / 4);
}

/** A random whole number in -2^22 .. 2^22 for each lattice point. */
function lattice(i: number, seed: number): number {
  let h = Math.imul(i ^ seed, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 9) - (1 << 22);
}

/**
 * Number of output samples an un-looped render of `source` produces with these parameters:
 * the whole clip, or just `range` (source sample positions). Read off the same time map the engine
 * plays through; a render adds at most its last grain.
 */
export function estimateOutputSamples(
  source: ShifterSource,
  params: Pick<ShifterParams, 'speed' | 'pauses' | 'vowels'>,
  range?: { start: number; end: number },
): number {
  const p = sanitise(NEUTRAL_PARAMS, { speed: params.speed, pauses: params.pauses, vowels: params.vowels });
  const marks = Math.min(source.positions.length, source.periods.length, source.voiced.length);
  const map = sharedTimeMap(marks > 0 ? source : withFallbackMarks(source), p.pauses, p.vowels);
  const len = source.samples.length;
  const start = range ? Math.round(clamp(finite(range.start, 0), 0, len)) : 0;
  const end = range ? Math.round(clamp(finite(range.end, len), 0, len)) : len;
  return end > start ? Math.ceil((map.toWarp(end) - map.toWarp(start)) / p.speed) : 0;
}

const fallbackMarks = new WeakMap<Float32Array, { sampleRate: number; positions: Int32Array; periods: Float32Array; voiced: Uint8Array }>();

/** Evenly spaced unvoiced marks, for sources that arrived without analysis. */
export function withFallbackMarks(source: ShifterSource): ShifterSource {
  let marks = fallbackMarks.get(source.samples);
  if (!marks || marks.sampleRate !== source.sampleRate) {
    const sampleRate = source.sampleRate > 0 && Number.isFinite(source.sampleRate) ? source.sampleRate : 48000;
    const hop = Math.max(16, Math.round(sampleRate * 0.005));
    const count = Math.max(1, Math.ceil(source.samples.length / hop));
    const positions = new Int32Array(count);
    for (let i = 0; i < count; i++) positions[i] = Math.max(0, Math.min(source.samples.length - 1, i * hop + (hop >> 1)));
    // Kept per clip, so the analysis of these marks (pauses, levels) is also done once.
    marks = { sampleRate: source.sampleRate, positions, periods: new Float32Array(count).fill(hop), voiced: new Uint8Array(count) };
    fallbackMarks.set(source.samples, marks);
  }
  return { ...source, positions: marks.positions, periods: marks.periods, voiced: marks.voiced, f0Ref: 0 };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);
