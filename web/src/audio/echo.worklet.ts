import { Echo, type EchoParams } from './echo';

// Hosts the echo of the effects chain (chain.ts). It is a worklet rather than a DelayNode loop
// because a DelayNode glides when its time changes, which bends the pitch of the repeats.

export interface EchoProcessorOptions {
  /** What the echo starts with, without any glide. */
  params?: Partial<EchoParams>;
}

export type EchoMessage =
  | { type: 'params'; params: EchoParams; immediate?: boolean }
  /** Fades the repeats out and empties the line; the input stays out of it for `holdSeconds` (see Echo.flush). */
  | { type: 'reset'; holdSeconds?: number }
  /** The node is no longer used: stop processing so it can be collected. */
  | { type: 'close' };

class EchoProcessor extends AudioWorkletProcessor {
  private readonly echo = new Echo(sampleRate);
  /** Stands in for an input that is not connected, so a tail keeps ringing out. */
  private silence = new Float32Array(128);
  private closed = false;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    this.echo.setParams((options.processorOptions as EchoProcessorOptions | undefined)?.params ?? {}, true);
    this.port.onmessage = (e: MessageEvent<EchoMessage>) => {
      const msg = e.data;
      if (msg.type === 'params') this.echo.setParams(msg.params, msg.immediate);
      else if (msg.type === 'reset') this.echo.flush((msg.holdSeconds ?? 0) * sampleRate);
      else this.closed = true;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    if (this.silence.length !== frames) this.silence = new Float32Array(frames);
    const inL = input[0] ?? this.silence;
    const inR = input[1] ?? inL;
    this.echo.process(inL, inR, output[0], output[1] ?? output[0]);
    // Alive without input too, for the tail.
    return !this.closed;
  }
}

registerProcessor('echo', EchoProcessor);
