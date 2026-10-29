import { PsolaEngine, type ShifterParams, type ShifterSource } from './psola';

export interface ShifterProcessorOptions {
  source: ShifterSource;
  params?: Partial<ShifterParams>;
  playing?: boolean;
  loop?: boolean;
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
  | { type: 'loop'; enabled: boolean }
  | { type: 'bypass'; enabled: boolean };

export interface ShifterState {
  type: 'state';
  position: number;
  playing: boolean;
  ended: boolean;
}

class VoiceShifterProcessor extends AudioWorkletProcessor {
  private readonly engine: PsolaEngine;
  private readonly reportEvery: number;
  private sinceReport = 0;
  private lastPlaying = false;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    const o = options.processorOptions as ShifterProcessorOptions;
    this.engine = new PsolaEngine(o.source);
    this.engine.setParams(o.params ?? {});
    this.engine.loop = !!o.loop;
    this.engine.setBypass(!!o.bypass);
    if (o.startAt) this.engine.seek(o.startAt * o.source.sampleRate);
    if (o.playing) this.engine.play();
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
        break;
      case 'bypass':
        engine.setBypass(msg.enabled);
        break;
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
    const output = outputs[0];
    const first = output[0];
    this.engine.render(first);
    for (let c = 1; c < output.length; c++) output[c].set(first);

    if (this.reportEvery > 0) {
      this.sinceReport += first.length;
      if (this.sinceReport >= this.reportEvery || this.engine.playing !== this.lastPlaying) this.report();
    }
    return true;
  }
}

registerProcessor('voice-shifter', VoiceShifterProcessor);
