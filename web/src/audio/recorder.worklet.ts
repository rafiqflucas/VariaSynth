// Captures microphone PCM losslessly (MediaRecorder would re-encode to Opus) and reports input levels.

export type RecorderMessage = { type: 'start' } | { type: 'stop' };

export type RecorderEvent =
  | { type: 'level'; peak: number; rms: number }
  | { type: 'chunk'; samples: Float32Array }
  | { type: 'stopped' };

const CHUNK = 8192;

class PcmRecorderProcessor extends AudioWorkletProcessor {
  private recording = false;
  private buffer = new Float32Array(CHUNK);
  private filled = 0;
  private peak = 0;
  private sumSquares = 0;
  private levelFrames = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<RecorderMessage>) => {
      if (e.data.type === 'start') {
        this.recording = true;
        this.filled = 0;
      } else {
        this.flush();
        this.recording = false;
        this.port.postMessage({ type: 'stopped' } satisfies RecorderEvent);
      }
    };
  }

  private flush(): void {
    if (this.filled === 0) return;
    const samples = this.buffer.slice(0, this.filled);
    this.port.postMessage({ type: 'chunk', samples } satisfies RecorderEvent, [samples.buffer]);
    this.filled = 0;
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channels = input.length;
    const frames = input[0].length;

    for (let i = 0; i < frames; i++) {
      let v = 0;
      for (let c = 0; c < channels; c++) v += input[c][i];
      v /= channels;

      const a = Math.abs(v);
      if (a > this.peak) this.peak = a;
      this.sumSquares += v * v;

      if (this.recording) {
        this.buffer[this.filled++] = v;
        if (this.filled === CHUNK) this.flush();
      }
    }

    this.levelFrames += frames;
    if (this.levelFrames >= sampleRate / 20) {
      this.port.postMessage({ type: 'level', peak: this.peak, rms: Math.sqrt(this.sumSquares / this.levelFrames) } satisfies RecorderEvent);
      this.peak = 0;
      this.sumSquares = 0;
      this.levelFrames = 0;
    }
    return true;
  }
}

registerProcessor('pcm-recorder', PcmRecorderProcessor);
