import type { RecorderEvent, RecorderMessage } from './recorder.worklet';
import recorderUrl from './recorder.worklet.ts?worker&url';

export interface RecordedTake {
  samples: Float32Array;
  sampleRate: number;
}

/**
 * Microphone capture with browser voice processing disabled (echo cancellation, noise suppression
 * and auto-gain all colour the voice and hurt cloning quality).
 */
export class MicRecorder {
  onLevel: ((peak: number, rms: number) => void) | null = null;

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];
  private stopped: (() => void) | null = null;

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  get isOpen(): boolean {
    return this.ctx !== null;
  }

  static async inputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  }

  async open(deviceId?: string): Promise<void> {
    this.close();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot access a microphone here. Use a modern browser on http://localhost or https.');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    const ctx = new AudioContext();
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(recorderUrl);
    const input = ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(ctx, 'pcm-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = (e: MessageEvent<RecorderEvent>) => {
      const msg = e.data;
      if (msg.type === 'level') this.onLevel?.(msg.peak, msg.rms);
      else if (msg.type === 'chunk') this.chunks.push(msg.samples);
      else if (msg.type === 'stopped') this.stopped?.();
    };
    // The worklet outputs silence; connecting it keeps the graph pulling audio through it.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    input.connect(node).connect(mute).connect(ctx.destination);
    this.node = node;
    if (ctx.state !== 'running') await ctx.resume();
  }

  start(): void {
    this.chunks = [];
    this.node?.port.postMessage({ type: 'start' } satisfies RecorderMessage);
  }

  async stop(): Promise<RecordedTake> {
    if (this.node) {
      await new Promise<void>((resolve) => {
        this.stopped = resolve;
        this.node!.port.postMessage({ type: 'stop' } satisfies RecorderMessage);
      });
      this.stopped = null;
    }
    const length = this.chunks.reduce((n, c) => n + c.length, 0);
    const samples = new Float32Array(length);
    let offset = 0;
    for (const chunk of this.chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    this.chunks = [];
    return { samples, sampleRate: this.sampleRate };
  }

  close(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.node?.disconnect();
    this.node = null;
    void this.ctx?.close();
    this.ctx = null;
  }
}
