import { describe, expect, it } from 'vitest';
import { MARK_CONSONANT, MARK_PAUSE, MARK_VOWEL, annotateMarks, quietThresholdDb } from './marks';
import { noise, silence, speech, voiced } from './psola-testkit';

const SR = 16000;
/** Room noise about 55 dB below the voice. */
const QUIET = 0.0001;

/** Sample range covered by the marks of one kind, as [first, last] positions. */
function span(positions: Int32Array, kind: Uint8Array, wanted: number, from = 0, to = Infinity): [number, number] {
  let first = -1;
  let last = -1;
  for (let k = 0; k < positions.length; k++) {
    if (kind[k] !== wanted || positions[k] < from || positions[k] >= to) continue;
    if (first < 0) first = positions[k];
    last = positions[k];
  }
  return [first, last];
}

describe('annotateMarks', () => {
  it('finds the pause between two phrases, its edges and both phrases', () => {
    const src = speech(SR, [voiced(0.8, 150), noise(0.4, QUIET), voiced(0.8, 150)]);
    const info = annotateMarks(src);
    const [first, last] = span(src.positions, info.kind, MARK_PAUSE);

    // Edges within 20 ms of the true gap (0.8 s .. 1.2 s).
    expect(Math.abs(first / SR - 0.8)).toBeLessThan(0.02);
    expect(Math.abs(last / SR - 1.2)).toBeLessThan(0.02);

    // 1 in the core, ramping to 0 across the 50 ms guard at each edge.
    for (let k = 0; k < src.positions.length; k++) {
      const t = src.positions[k] / SR;
      const w = info.pauseWeight[k];
      if (t > 0.86 && t < 1.14) expect(w).toBe(1);
      if (t < 0.8 || t > 1.2) expect(w).toBe(0);
      if (t > 0.81 && t < 0.84) expect(Math.abs(w - (t - 0.8) / 0.05)).toBeLessThan(0.2);
      if (t > 1.16 && t < 1.19) expect(Math.abs(w - (1.2 - t) / 0.05)).toBeLessThan(0.2);
      expect(info.kind[k]).toBe(src.voiced[k] ? MARK_VOWEL : w > 0 ? MARK_PAUSE : MARK_CONSONANT);
    }

    expect(info.phrases).toHaveLength(2);
    expect(info.phrases[0].start).toBe(0);
    expect(Math.abs(info.phrases[0].end / SR - 0.8)).toBeLessThan(0.02);
    expect(Math.abs(info.phrases[1].start / SR - 1.2)).toBeLessThan(0.02);
    expect(info.phrases[1].end).toBe(src.samples.length);

    expect(info.referenceDb).toBeGreaterThan(-35);
    expect(info.noiseDb).toBeLessThan(-70);
    expect(quietThresholdDb(info)).toBeCloseTo(info.referenceDb - 40, 5);
  });

  it('measures the distance of every mark to the end of its phrase', () => {
    const src = speech(SR, [voiced(0.8, 150), noise(0.4, QUIET), voiced(0.8, 150), noise(0.1, 0.02)]);
    const info = annotateMarks(src);
    let lastVoicedA = 0;
    let lastVoicedB = 0;
    for (let k = 0; k < src.positions.length; k++) {
      if (!src.voiced[k]) continue;
      if (src.positions[k] < 0.8 * SR) lastVoicedA = src.positions[k];
      else lastVoicedB = src.positions[k];
    }
    for (let k = 0; k < src.positions.length; k++) {
      const pos = src.positions[k];
      const w = info.toPhraseEnd[k];
      if (info.kind[k] === MARK_PAUSE) expect(w).toBe(1e9);
      else if (pos <= lastVoicedA) expect(w).toBeCloseTo((lastVoicedA - pos) / SR, 4);
      else if (pos > 1.25 * SR && pos <= lastVoicedB) expect(w).toBeCloseTo((lastVoicedB - pos) / SR, 4);
      // The trailing consonant belongs to the second phrase but comes after its last voiced mark.
      else if (pos > lastVoicedB) expect(w).toBe(0);
    }
    expect(info.phrases).toHaveLength(2);
  });

  it('does not take a 100 ms stop closure for a pause', () => {
    const src = speech(SR, [voiced(0.5, 150), silence(0.1), voiced(0.5, 150)]);
    const info = annotateMarks(src);
    expect(Array.from(info.kind).filter((k) => k === MARK_PAUSE)).toHaveLength(0);
    expect(Array.from(info.pauseWeight).every((w) => w === 0)).toBe(true);
    expect(info.phrases).toEqual([{ start: 0, end: src.samples.length }]);

    // The same gap at 200 ms is one.
    const longer = annotateMarks(speech(SR, [voiced(0.5, 150), silence(0.2), voiced(0.5, 150)]));
    expect(Array.from(longer.kind).filter((k) => k === MARK_PAUSE).length).toBeGreaterThan(30);
    expect(longer.phrases).toHaveLength(2);
  });

  it('treats silence at the start and end of the clip as pauses without an outer guard', () => {
    const src = speech(SR, [silence(0.3), voiced(0.5, 150), silence(0.3)]);
    const info = annotateMarks(src);
    expect(info.pauseWeight[0]).toBe(1);
    expect(info.pauseWeight[info.pauseWeight.length - 1]).toBe(1);
    const [, lastLead] = span(src.positions, info.kind, MARK_PAUSE, 0, 0.4 * SR);
    expect(Math.abs(lastLead / SR - 0.3)).toBeLessThan(0.02);
    expect(info.phrases).toHaveLength(1);
    expect(Math.abs(info.phrases[0].start / SR - 0.3)).toBeLessThan(0.02);
    expect(Math.abs(info.phrases[0].end / SR - 0.8)).toBeLessThan(0.02);
  });

  it('finds no pauses when the floor is loud', () => {
    // A gap only 10 dB under the voice is part of the performance, not a pause.
    const probe = speech(SR, [voiced(0.8, 150)]);
    const voiceRms = Math.sqrt(probe.samples.reduce((s, v) => s + v * v, 0) / probe.samples.length);
    const floor = voiceRms * Math.sqrt(3) * Math.pow(10, -10 / 20);
    const src = speech(SR, [voiced(0.8, 150), noise(0.4, floor), voiced(0.8, 150)]);
    const info = annotateMarks(src);
    expect(info.referenceDb - info.noiseDb).toBeLessThan(15);
    expect(Array.from(info.kind).filter((k) => k === MARK_PAUSE)).toHaveLength(0);
    expect(info.phrases).toEqual([{ start: 0, end: src.samples.length }]);
  });

  it('caches the result per source', () => {
    const src = speech(SR, [voiced(0.3, 150), noise(0.3, QUIET)]);
    expect(annotateMarks(src)).toBe(annotateMarks(src));
    // Same marks over different audio is a different source.
    const other = { ...src, samples: new Float32Array(src.samples.length) };
    const silent = annotateMarks(other);
    expect(silent).not.toBe(annotateMarks(src));
    expect(silent.levelDb[0]).toBe(-120);
  });

  it('survives empty, unmarked and all-unvoiced sources', () => {
    const none = { samples: new Float32Array(0), sampleRate: SR, positions: new Int32Array(0), periods: new Float32Array(0), voiced: new Uint8Array(0), f0Ref: 0 };
    expect(annotateMarks(none).phrases).toEqual([]);
    expect(annotateMarks(none).kind).toHaveLength(0);

    const unmarked = { ...none, samples: new Float32Array(SR).fill(0.1) };
    expect(annotateMarks(unmarked).levelDb).toHaveLength(0);

    const hiss = speech(SR, [noise(1, 0.05)]);
    const info = annotateMarks(hiss);
    expect(info.phrases).toEqual([]);
    expect(Array.from(info.toPhraseEnd).every((v) => v === 1e9)).toBe(true);
    expect(Array.from(info.kind).every((k) => k === MARK_CONSONANT)).toBe(true);

    const ragged = { ...hiss, periods: hiss.periods.subarray(0, 5), voiced: hiss.voiced.subarray(0, 3) };
    expect(annotateMarks(ragged).kind).toHaveLength(3);
  });
});
