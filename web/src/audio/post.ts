/**
 * Per-sample effects that run inside the voice-shifter worklet, after the grain engine and before the
 * Web Audio effects chain. They live here (rather than as audio nodes) so they are unit-testable and
 * render identically in live playback and offline export.
 */

export interface PostParams {
  /** Maximum cut in dB (>= 0) applied to the band above ~5 kHz while it dominates ("s", "sh"). */
  deEssDb: number;
  /** 0..1 ring-modulator mix. */
  robot: number;
  /** Ring-modulator carrier frequency in Hz. */
  robotFreq: number;
  /** 0..1 bit-depth and sample-rate reduction. */
  crush: number;
}

export const NEUTRAL_POST: PostParams = { deEssDb: 0, robot: 0, robotFreq: 60, crush: 0 };

export class PostProcessor {
  readonly sampleRate: number;
  params: PostParams = { ...NEUTRAL_POST };

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  setParams(params: Partial<PostParams>): void {
    this.params = { ...this.params, ...params };
  }

  /** Clears filter and oscillator state (call on seek so renders are repeatable). */
  reset(): void {}

  /** Processes one block in place. `right` is absent for mono. */
  process(_left: Float32Array, _right?: Float32Array): void {}
}
