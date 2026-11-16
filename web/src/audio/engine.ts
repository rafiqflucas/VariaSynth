import type { TuningSettings } from '../api/types';
import { createEffectsChain, loadChainModules, type EffectsChain } from './chain';
import { DEFAULT_SETTINGS, toShifterParams } from './settings';
import { toShifterSource, type VoiceSource } from './source';
import type { ShifterMessage, ShifterProcessorOptions, ShifterState } from './voice-shifter.worklet';
import shifterUrl from './voice-shifter.worklet.ts?worker&url';

export { shifterUrl, toShifterParams };

export interface EngineSnapshot {
  sourceKey: string | null;
  playing: boolean;
  /** Seconds into the source. */
  position: number;
  duration: number;
  loop: boolean;
  /** Loop region in seconds; `loopEnd <= loopStart` means the whole clip. */
  loopStart: number;
  loopEnd: number;
  /** A/B: true plays the untouched original. */
  bypass: boolean;
  /** Play the original at the tuned version's loudness, so the comparison is about character, not level. */
  matchLoudness: boolean;
}

/** Options for the stereo voice-shifter worklet node, shared by live playback and offline export. */
export function shifterNodeOptions(processorOptions: ShifterProcessorOptions): AudioWorkletNodeOptions {
  return { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions };
}

/**
 * Live playback: one AudioWorklet voice shifter feeding the effects chain, with an A/B path that
 * skips both. A single shared instance drives every player in the app.
 */
export class AudioEngine {
  analyser: AnalyserNode | null = null;

  private ready: Promise<AudioContext> | null = null;
  private ctx: AudioContext | null = null;
  private chain: EffectsChain | null = null;
  private tuned: GainNode | null = null;
  private original: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private source: VoiceSource | null = null;
  private settings: TuningSettings = DEFAULT_SETTINGS;
  private loadToken = 0;
  private meterBuffer: Float32Array | null = null;
  /** Running mean square of the tuned output and the fixed mean square of the source, both gated. */
  private tunedPower = 0;
  private originalPower = 0;
  private originalPeak = 1;
  private snapshot: EngineSnapshot = { sourceKey: null, playing: false, position: 0, duration: 0, loop: false, loopStart: 0, loopEnd: 0, bypass: false, matchLoudness: true };
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = () => this.snapshot;

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  context(): Promise<AudioContext> {
    this.ready ??= (async () => {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule(shifterUrl);
      await loadChainModules(ctx);
      const chain = createEffectsChain(ctx);
      const tuned = ctx.createGain();
      const original = ctx.createGain();
      original.gain.value = 0;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0.75;
      chain.output.connect(tuned).connect(analyser);
      original.connect(analyser);
      analyser.connect(ctx.destination);
      chain.apply(this.settings, true);
      this.ctx = ctx;
      this.chain = chain;
      this.tuned = tuned;
      this.original = original;
      this.analyser = analyser;
      return ctx;
    })();
    return this.ready;
  }

  /** Makes `source` the active player source. No-op if it is already loaded. */
  async load(source: VoiceSource): Promise<void> {
    const token = ++this.loadToken;
    const ctx = await this.context();
    if (token !== this.loadToken || (this.source?.key === source.key && this.node)) return;

    this.disconnectNode();
    // Looping belongs to the clip it was set on: a new clip starts un-looped.
    if (this.source?.key !== source.key) this.snapshot = { ...this.snapshot, loop: false, loopStart: 0, loopEnd: 0 };
    const node = new AudioWorkletNode(
      ctx,
      'voice-shifter',
      shifterNodeOptions({
        source: toShifterSource(source),
        params: toShifterParams(this.settings),
        loop: this.snapshot.loop,
        bypass: this.snapshot.bypass,
      }),
    );
    node.port.onmessage = (e: MessageEvent<ShifterState>) => {
      if (node !== this.node) return;
      this.update({ position: e.data.position, playing: e.data.playing });
    };
    node.connect(this.chain!.input);
    node.connect(this.original!);
    this.node = node;
    this.source = source;
    this.tunedPower = 0;
    ({ power: this.originalPower, peak: this.originalPeak } = gatedPower(source.samples, source.sampleRate));
    this.applyCompareGains();
    this.update({ sourceKey: source.key, duration: source.duration, position: 0, playing: false, loopStart: 0, loopEnd: 0 });
  }

  unload(): void {
    this.loadToken++;
    this.disconnectNode();
    this.source = null;
    this.update({ sourceKey: null, playing: false, position: 0, duration: 0, loopStart: 0, loopEnd: 0 });
  }

  isLoaded(key: string): boolean {
    return this.source?.key === key && this.node !== null;
  }

  async play(): Promise<void> {
    const ctx = await this.context();
    if (ctx.state !== 'running') await ctx.resume();
    const { position, duration, loop, loopStart, loopEnd } = this.snapshot;
    const hasRegion = loop && loopEnd > loopStart;
    if (hasRegion && (position < loopStart || position >= loopEnd)) this.seek(loopStart);
    else if (position >= duration - 0.01) this.seek(0);
    this.post({ type: 'play' });
    this.update({ playing: true });
  }

  pause(): void {
    this.post({ type: 'pause' });
    this.update({ playing: false });
  }

  toggle(): void {
    if (this.snapshot.playing) this.pause();
    else void this.play();
  }

  stop(): void {
    this.pause();
    const { loop, loopStart, loopEnd } = this.snapshot;
    this.seek(loop && loopEnd > loopStart ? loopStart : 0);
  }

  seek(seconds: number): void {
    const position = Math.max(0, Math.min(this.snapshot.duration, seconds));
    this.post({ type: 'seek', seconds: position });
    this.chain?.flush();
    this.update({ position });
  }

  setLoop(loop: boolean): void {
    this.update({ loop });
    this.postLoop();
  }

  /** Selects the phrase to loop (seconds) and turns looping on. An empty range clears the selection. */
  setLoopRegion(start: number, end: number): void {
    const duration = this.snapshot.duration;
    const loopStart = Math.max(0, Math.min(duration, Math.min(start, end)));
    const loopEnd = Math.max(0, Math.min(duration, Math.max(start, end)));
    if (loopEnd - loopStart < 0.05) {
      // Clearing the phrase also stops looping, so the next clip does not loop forever by surprise.
      this.update({ loop: false, loopStart: 0, loopEnd: 0 });
    } else {
      this.update({ loop: true, loopStart, loopEnd });
      if (this.snapshot.position < loopStart || this.snapshot.position >= loopEnd) this.seek(loopStart);
    }
    this.postLoop();
  }

  setBypass(bypass: boolean): void {
    this.post({ type: 'bypass', enabled: bypass });
    this.update({ bypass });
    this.applyCompareGains();
  }

  setMatchLoudness(matchLoudness: boolean): void {
    this.update({ matchLoudness });
    this.applyCompareGains();
  }

  /** Gain applied to the original while comparing, in dB (0 when loudness matching is off or not measured yet). */
  compareTrimDb(): number {
    return 20 * Math.log10(this.originalGain());
  }

  private originalGain(): number {
    if (!this.snapshot.matchLoudness || this.tunedPower <= 0 || this.originalPower <= 0) return 1;
    const wanted = Math.sqrt(this.tunedPower / this.originalPower);
    // Stay within ±12 dB and never push the original's own peaks past full scale.
    return Math.min(4, Math.max(0.25, wanted), 0.98 / Math.max(this.originalPeak, 1e-3));
  }

  private applyCompareGains(): void {
    if (!this.ctx || !this.tuned || !this.original) return;
    const t = this.ctx.currentTime;
    const { bypass } = this.snapshot;
    this.tuned.gain.setTargetAtTime(bypass ? 0 : 1, t, 0.01);
    this.original.gain.setTargetAtTime(bypass ? this.originalGain() : 0, t, 0.01);
  }

  setSettings(settings: TuningSettings): void {
    this.settings = settings;
    this.post({ type: 'params', params: toShifterParams(settings) });
    this.chain?.apply(settings);
  }

  /**
   * Peak level of what is currently playing, in dBFS (-Infinity when silent). Call once per animation
   * frame while a meter is visible; it also keeps the tuned loudness estimate used by the compare switch.
   */
  outputPeakDb(): number {
    const analyser = this.analyser;
    if (!analyser) return -Infinity;
    if (!this.meterBuffer || this.meterBuffer.length !== analyser.fftSize) this.meterBuffer = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(this.meterBuffer);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < this.meterBuffer.length; i++) {
      const v = this.meterBuffer[i];
      sum += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const power = sum / this.meterBuffer.length;
    if (this.snapshot.playing && !this.snapshot.bypass && power > LOUDNESS_GATE) {
      this.tunedPower = this.tunedPower > 0 ? this.tunedPower + (power - this.tunedPower) * 0.02 : power;
    }
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  }

  /** How hard the output limiter is working right now, in dB (0 or negative). */
  limiterReductionDb(): number {
    // A limiter that has just started reports a reduction of some 17 dB that takes two seconds to
    // decay, although it is not turning anything down (its meter starts at the bottom).
    if (!this.ctx || this.ctx.currentTime < LIMITER_METER_SETTLE_SECONDS) return 0;
    return this.chain?.limiterReductionDb() ?? 0;
  }

  private postLoop(): void {
    const { loop, loopStart, loopEnd } = this.snapshot;
    this.post({ type: 'loop', enabled: loop, start: loopStart, end: loopEnd });
  }

  private post(message: ShifterMessage): void {
    this.node?.port.postMessage(message);
  }

  private disconnectNode(): void {
    this.chain?.flush();
    if (!this.node) return;
    this.node.port.postMessage({ type: 'pause' } satisfies ShifterMessage);
    this.node.port.onmessage = null;
    this.node.disconnect();
    this.node = null;
  }

  private update(patch: Partial<EngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/** Audio-clock time after which the limiter's own read-out can be believed. */
const LIMITER_METER_SETTLE_SECONDS = 2.5;

/** Frames quieter than this (-50 dBFS) are pauses and do not count toward loudness. */
const LOUDNESS_GATE = 1e-5;

/** Mean square of the 50 ms frames of `samples` that contain speech, and the overall peak. */
function gatedPower(samples: Float32Array, sampleRate: number): { power: number; peak: number } {
  const frame = Math.max(1, Math.round(sampleRate * 0.05));
  let total = 0;
  let frames = 0;
  let peak = 0;
  for (let start = 0; start + frame <= samples.length; start += frame) {
    let sum = 0;
    for (let i = start; i < start + frame; i++) {
      const v = samples[i];
      sum += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const power = sum / frame;
    if (power > LOUDNESS_GATE) {
      total += power;
      frames++;
    }
  }
  return { power: frames > 0 ? total / frames : 0, peak: peak || 1 };
}

export const audioEngine = new AudioEngine();
