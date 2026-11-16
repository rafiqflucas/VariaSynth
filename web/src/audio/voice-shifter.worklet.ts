import { PsolaEngine, type ShifterParams, type ShifterSource } from './psola';

export interface ShifterProcessorOptions {
  source: ShifterSource;
  params?: Partial<ShifterParams>;
  playing?: boolean;
  /**
   * With `playing`: stay silent for this many seconds first (rounded up to whole render blocks).
   * Offline export uses it so the effects chain has settled before the first word.
   */
  startDelay?: number;
  loop?: boolean;
  /** Loop region in seconds; omitted or empty means the whole clip. */
  loopStart?: number;
  loopEnd?: number;
  bypass?: boolean;
  startAt?: number;
  /** Seconds between position reports to the main thread (0 disables reporting). */
  reportInterval?: number;
}

export type ShifterMessage =
  | { type: 'params'; params: Partial<ShifterParams> }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; seconds: number }
  | { type: 'loop'; enabled: boolean; start?: number; end?: number }
  | { type: 'bypass'; enabled: boolean }
  /** The node is being thrown away: stop processing so the browser can free it and its copy of the recording. */
  | { type: 'close' };

export interface ShifterState {
  type: 'state';
  position: number;
  playing: boolean;
  ended: boolean;
}

/** Frames per AudioWorklet process() call. */
export const RENDER_QUANTUM = 128;

class VoiceShifterProcessor extends AudioWorkletProcessor {
  private readonly engine: PsolaEngine;
  private readonly reportEvery: number;
  private sinceReport = 0;
  private lastPlaying = false;
  /** Blocks of silence left before a delayed start; -1 when no start is pending. */
  private startInBlocks = -1;
  private closed = false;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    const o = options.processorOptions as ShifterProcessorOptions;
    this.engine = new PsolaEngine(o.source);
    this.engine.setParams(o.params ?? {});
    this.engine.loop = !!o.loop;
    this.engine.setLoopRegion((o.loopStart ?? 0) * o.source.sampleRate, (o.loopEnd ?? 0) * o.source.sampleRate);
    this.engine.setBypass(!!o.bypass);
    if (o.startAt) this.engine.seek(o.startAt * o.source.sampleRate);
    if (o.playing && o.startDelay && o.startDelay > 0) this.startInBlocks = Math.ceil((o.startDelay * o.source.sampleRate) / RENDER_QUANTUM);
    else if (o.playing) this.engine.play();
    this.reportEvery = (o.reportInterval ?? 1 / 30) * o.source.sampleRate;
    this.port.onmessage = (e: MessageEvent<ShifterMessage>) => this.handle(e.data);
  }

  private handle(msg: ShifterMessage): void {
    const engine = this.engine;
    switch (msg.type) {
      case 'params':
        engine.setParams(msg.params);
        break;
      case 'play':
        engine.play();
        break;
      case 'pause':
        engine.pause();
        break;
      case 'seek':
        engine.seek(msg.seconds * engine.sampleRate);
        break;
      case 'loop':
        engine.loop = msg.enabled;
        engine.setLoopRegion((msg.start ?? 0) * engine.sampleRate, (msg.end ?? 0) * engine.sampleRate);
        break;
      case 'bypass':
        engine.setBypass(msg.enabled);
        break;
      case 'close':
        this.closed = true;
        return;
    }
    this.report();
  }

  private report(): void {
    const state: ShifterState = {
      type: 'state',
      position: this.engine.position / this.engine.sampleRate,
      playing: this.engine.playing,
      ended: this.engine.ended,
    };
    this.port.postMessage(state);
    this.sinceReport = 0;
    this.lastPlaying = this.engine.playing;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    // A processor that keeps returning true is never collected, even with its node disconnected.
    if (this.closed) return false;
    const output = outputs[0];
    const first = output[0];
    // Counted down before rendering: the voice starts with the block after the last silent one.
    if (this.startInBlocks >= 0 && this.startInBlocks-- === 0) this.engine.play();
    this.engine.render(first, output[1]);
    for (let c = 2; c < output.length; c++) output[c].set(first);

    if (this.reportEvery > 0) {
      this.sinceReport += first.length;
      if (this.sinceReport >= this.reportEvery || this.engine.playing !== this.lastPlaying) this.report();
    }
    return true;
  }
}

registerProcessor('voice-shifter', VoiceShifterProcessor);
