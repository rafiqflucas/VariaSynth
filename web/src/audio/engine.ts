import type { TuningSettings } from '../api/types';
import { createEffectsChain, type EffectsChain } from './chain';
import type { ShifterParams } from './psola';
import { DEFAULT_SETTINGS, semitonesToRatio } from './settings';
import { toShifterSource, type VoiceSource } from './source';
import type { ShifterMessage, ShifterProcessorOptions, ShifterState } from './voice-shifter.worklet';
import shifterUrl from './voice-shifter.worklet.ts?worker&url';

export { shifterUrl };

export interface EngineSnapshot {
  sourceKey: string | null;
  playing: boolean;
  /** Seconds into the source. */
  position: number;
  duration: number;
  loop: boolean;
  /** A/B: true plays the untouched original. */
  bypass: boolean;
}

export function toShifterParams(s: TuningSettings): Partial<ShifterParams> {
  return {
    pitch: semitonesToRatio(s.pitch),
    formant: semitonesToRatio(s.formant),
    speed: s.speed,
    intonation: s.intonation,
    vibratoCents: s.vibrato,
    breath: s.breath,
  };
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
  private snapshot: EngineSnapshot = { sourceKey: null, playing: false, position: 0, duration: 0, loop: false, bypass: false };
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
    const options: ShifterProcessorOptions = {
      source: toShifterSource(source),
      params: toShifterParams(this.settings),
      loop: this.snapshot.loop,
      bypass: this.snapshot.bypass,
    };
    const node = new AudioWorkletNode(ctx, 'voice-shifter', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: options,
    });
    node.port.onmessage = (e: MessageEvent<ShifterState>) => {
      if (node !== this.node) return;
      this.update({ position: e.data.position, playing: e.data.playing });
    };
    node.connect(this.chain!.input);
    node.connect(this.original!);
    this.node = node;
    this.source = source;
    this.update({ sourceKey: source.key, duration: source.duration, position: 0, playing: false });
  }

  unload(): void {
    this.loadToken++;
    this.disconnectNode();
    this.source = null;
    this.update({ sourceKey: null, playing: false, position: 0, duration: 0 });
  }

  isLoaded(key: string): boolean {
    return this.source?.key === key && this.node !== null;
  }

  async play(): Promise<void> {
    const ctx = await this.context();
    if (ctx.state !== 'running') await ctx.resume();
    if (this.snapshot.position >= this.snapshot.duration - 0.01) this.seek(0);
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
    this.seek(0);
  }

  seek(seconds: number): void {
    const position = Math.max(0, Math.min(this.snapshot.duration, seconds));
    this.post({ type: 'seek', seconds: position });
    this.update({ position });
  }

  setLoop(loop: boolean): void {
    this.post({ type: 'loop', enabled: loop });
    this.update({ loop });
  }

  setBypass(bypass: boolean): void {
    this.post({ type: 'bypass', enabled: bypass });
    if (this.ctx && this.tuned && this.original) {
      const t = this.ctx.currentTime;
      this.tuned.gain.setTargetAtTime(bypass ? 0 : 1, t, 0.01);
      this.original.gain.setTargetAtTime(bypass ? 1 : 0, t, 0.01);
    }
    this.update({ bypass });
  }

  setSettings(settings: TuningSettings): void {
    this.settings = settings;
    this.post({ type: 'params', params: toShifterParams(settings) });
    this.chain?.apply(settings);
  }

  private post(message: ShifterMessage): void {
    this.node?.port.postMessage(message);
  }

  private disconnectNode(): void {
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

export const audioEngine = new AudioEngine();
