/**
 * Stereo feedback echo in plain TypeScript, so it is unit-testable and renders identically in live
 * playback and offline export. echo.worklet.ts hosts it in the effects chain.
 *
 *   in ──┬───────────────────────────────────→ (+) → out
 *        └→ send → (+) → delay line → tap → × mix ┘
 *                   ↑                  │
 *                   └─ × feedback ← low-pass
 *
 * Each repeat passes the low-pass once more, so repeats get darker as they fade, like a tape echo.
 */

export interface EchoParams {
  /** 0..1 level of the repeats that are added to the dry signal. */
  mix: number;
  /** Gap between repeats, in milliseconds. */
  timeMs: number;
  /** 0..0.95 gain from each repeat to the next. */
  feedback: number;
}

/** Longest echo time the delay line holds. Must cover PARAMS.echoTime.max. */
export const ECHO_MAX_MS = 1000;

const LOWPASS_HZ = 3500;
const SMOOTH_SECONDS = 0.015;
const FADE_SECONDS = 0.05;
const FLUSH_SECONDS = 0.005;
const MAX_FEEDBACK = 0.95;
/** Feedback below this is written as zero, so a dying tail never reaches denormal numbers. */
const TINY = 1e-15;
/** A smoothed value this close to its target snaps onto it (-100 dB: inaudible, and lets "off" be exactly off). */
const SNAP = 1e-5;

/**
 * How long after the input stops the repeats take to fall 60 dB below the first one, in seconds:
 * the first repeat arrives after one echo time and each later one is `feedback` times quieter.
 */
export function echoTailSeconds(timeMs: number, feedback: number): number {
  const seconds = timeMs / 1000;
  if (!(feedback > 0)) return seconds;
  return seconds * (1 + Math.log(0.001) / Math.log(Math.min(feedback, MAX_FEEDBACK)));
}

export class Echo {
  readonly sampleRate: number;

  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private readonly mask: number;
  private write = 0;
  /** True once something has been written to the line since it was last cleared. */
  private dirty = false;

  /** Delay of the tap in use, of the tap being faded in, and of the latest request, in samples. */
  private delay: number;
  private nextDelay: number;
  private wantedDelay: number;
  /** Progress of the tap crossfade, 0 (not fading) to 1. */
  private fade = 0;
  private readonly fadeStep: number;

  private mix = 0;
  private mixTarget = 0;
  private feedback = 0;
  private feedbackTarget = 0;
  /** Gain from the input into the line; closes when the echo is off so nothing stale is left to repeat. */
  private send = 0;
  /** Samples left during which the input is kept out of the line after a reset. */
  private hold = 0;
  /** Gain on the repeats: 1, except while a flush fades them out. */
  private wet = 1;
  private flushing = false;
  private flushHold = 0;
  private readonly flushStep: number;
  private lowL = 0;
  private lowR = 0;

  private readonly smooth: number;
  private readonly lowpass: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    let size = 1;
    while (size < (ECHO_MAX_MS / 1000) * sampleRate + 2) size *= 2;
    this.left = new Float32Array(size);
    this.right = new Float32Array(size);
    this.mask = size - 1;
    this.delay = this.nextDelay = this.wantedDelay = this.toSamples(280);
    this.fadeStep = 1 / Math.max(1, Math.round(FADE_SECONDS * sampleRate));
    this.flushStep = 1 / Math.max(1, Math.round(FLUSH_SECONDS * sampleRate));
    this.smooth = 1 - Math.exp(-1 / (SMOOTH_SECONDS * sampleRate));
    this.lowpass = 1 - Math.exp((-2 * Math.PI * LOWPASS_HZ) / sampleRate);
  }

  /**
   * Level and feedback glide to their new values. A new echo time is reached by crossfading to a
   * second tap, not by sliding the tap, which would bend the pitch of everything in the line.
   * `immediate` jumps instead (before an offline render).
   */
  setParams(params: Partial<EchoParams>, immediate = false): void {
    if (params.mix !== undefined) this.mixTarget = Math.min(1, Math.max(0, params.mix));
    if (params.feedback !== undefined) this.feedbackTarget = Math.min(MAX_FEEDBACK, Math.max(0, params.feedback));
    if (params.timeMs !== undefined) this.wantedDelay = this.toSamples(params.timeMs);
    if (immediate) this.jump();
  }

  /**
   * Empties the line at once. The input is then kept out of it for `holdSamples`: after a seek, that
   * is the audio from before the seek that is still inside the nodes ahead of the echo.
   */
  reset(holdSamples = 0): void {
    this.clear();
    this.jump();
    this.wet = 1;
    this.flushing = false;
    this.hold = Math.max(0, Math.round(holdSamples));
    if (this.hold > 0) this.send = 0;
  }

  /**
   * A reset that does not click: the repeats fade out over 5 ms first, because cutting a loud tail
   * dead is a step in the signal. The line is emptied when the block in which the fade ends is done.
   */
  flush(holdSamples = 0): void {
    this.flushing = true;
    this.flushHold = holdSamples;
  }

  /** Processes one block. The outputs may be the same arrays as the inputs. */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array): void {
    const n = inL.length;
    if (this.mixTarget === 0 && this.mix === 0) {
      // Off: the signal passes untouched and the line stays empty, so switching the echo back on
      // never replays something from minutes ago.
      if (this.dirty) this.clear();
      this.jump();
      this.hold = this.flushing ? Math.max(0, Math.round(this.flushHold) - n) : Math.max(0, this.hold - n);
      this.flushing = false;
      if (outL !== inL) outL.set(inL);
      if (outR !== inR) outR.set(inR);
      return;
    }

    const { left, right, mask, mixTarget, feedbackTarget, smooth, lowpass, fadeStep } = this;
    const sendTarget = mixTarget > 0 ? 1 : 0;
    const wetStep = this.flushing ? this.flushStep : 0;
    let { write, delay, nextDelay, fade, mix, feedback, send, hold, wet, lowL, lowR } = this;

    for (let i = 0; i < n; i++) {
      mix += (mixTarget - mix) * smooth;
      feedback += (feedbackTarget - feedback) * smooth;
      if (hold > 0) hold--;
      else send += (sendTarget - send) * smooth;

      if (fade === 0 && delay !== this.wantedDelay) {
        nextDelay = this.wantedDelay;
        fade = fadeStep;
      }
      let tapL = left[(write - delay) & mask];
      let tapR = right[(write - delay) & mask];
      if (fade > 0) {
        // Equal-gain (not equal-power) crossfade: the mix of the two taps is never louder than the
        // louder tap, so the feedback loop cannot grow while the time is changing.
        const g = 0.5 - 0.5 * Math.cos(Math.PI * fade);
        tapL += (left[(write - nextDelay) & mask] - tapL) * g;
        tapR += (right[(write - nextDelay) & mask] - tapR) * g;
        fade += fadeStep;
        if (fade >= 1) {
          delay = nextDelay;
          fade = 0;
        }
      }

      lowL += (tapL - lowL) * lowpass;
      lowR += (tapR - lowR) * lowpass;
      const xl = inL[i];
      const xr = inR[i];
      const wl = xl * send + lowL * feedback;
      const wr = xr * send + lowR * feedback;
      left[write] = wl < TINY && wl > -TINY ? 0 : wl;
      right[write] = wr < TINY && wr > -TINY ? 0 : wr;
      wet = Math.max(0, wet - wetStep);
      outL[i] = xl + tapL * mix * wet;
      outR[i] = xr + tapR * mix * wet;
      write = (write + 1) & mask;
    }

    this.write = write;
    this.delay = delay;
    this.nextDelay = nextDelay;
    this.fade = fade;
    this.mix = Math.abs(mixTarget - mix) < SNAP ? mixTarget : mix;
    this.feedback = Math.abs(feedbackTarget - feedback) < SNAP ? feedbackTarget : feedback;
    this.send = Math.abs(sendTarget - send) < SNAP ? sendTarget : send;
    this.hold = hold;
    this.wet = wet;
    this.lowL = lowL < TINY && lowL > -TINY ? 0 : lowL;
    this.lowR = lowR < TINY && lowR > -TINY ? 0 : lowR;
    this.dirty = true;
    if (wet === 0) this.reset(this.flushHold);
  }

  private toSamples(timeMs: number): number {
    const samples = Math.round((Math.min(ECHO_MAX_MS, timeMs) / 1000) * this.sampleRate);
    return Math.min(this.mask, Math.max(1, samples));
  }

  /** Puts every smoothed value on its target. */
  private jump(): void {
    this.mix = this.mixTarget;
    this.feedback = this.feedbackTarget;
    this.send = this.mixTarget > 0 ? 1 : 0;
    this.delay = this.nextDelay = this.wantedDelay;
    this.fade = 0;
  }

  private clear(): void {
    this.left.fill(0);
    this.right.fill(0);
    this.lowL = 0;
    this.lowR = 0;
    this.dirty = false;
  }
}
