import { api } from '../api/client';
import type { VoiceAnalysis } from '../api/types';
import type { ShifterSource } from './psola';
import { mixToMono } from './wav';

/** Decoded audio plus the analysis the shifter needs, at the playback context's sample rate. */
export interface VoiceSource extends ShifterSource {
  key: string;
  duration: number;
  analysis: VoiceAnalysis;
}

const cache = new Map<string, Promise<VoiceSource>>();

/**
 * Fetches and decodes a recording and rescales its pitch marks to `ctx.sampleRate`
 * (decodeAudioData resamples to the context rate, while marks are in the file's own rate).
 */
export function loadVoiceSource(ctx: BaseAudioContext, key: string, audioUrl: string, analysis: VoiceAnalysis): Promise<VoiceSource> {
  const cacheKey = `${key}@${ctx.sampleRate}`;
  let pending = cache.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(audioUrl);
      if (!response.ok) throw new Error(`Could not load audio (${response.status}).`);
      const decoded = await ctx.decodeAudioData(await response.arrayBuffer());
      return buildSource(key, mixToMono(decoded), decoded.sampleRate, analysis);
    })();
    pending.catch(() => cache.delete(cacheKey));
    cache.set(cacheKey, pending);
    if (cache.size > 12) cache.delete(cache.keys().next().value!);
  }
  return pending;
}

export function buildSource(key: string, samples: Float32Array, sampleRate: number, analysis: VoiceAnalysis): VoiceSource {
  const scale = sampleRate / analysis.sampleRate;
  const { positions, periods, voiced } = analysis.marks;
  return {
    key,
    samples,
    sampleRate,
    duration: samples.length / sampleRate,
    positions: Int32Array.from(positions, (p) => Math.min(samples.length - 1, Math.round(p * scale))),
    periods: Float32Array.from(periods, (p) => p * scale),
    voiced: Uint8Array.from(voiced),
    f0Ref: analysis.summary.pitch.medianHz,
    analysis,
  };
}

export function forgetSource(key: string): void {
  for (const k of [...cache.keys()]) if (k.startsWith(`${key}@`)) cache.delete(k);
}

/** Copy of the fields the AudioWorklet needs (structured-cloned into the audio thread). */
export function toShifterSource(source: VoiceSource): ShifterSource {
  return {
    samples: source.samples,
    sampleRate: source.sampleRate,
    positions: source.positions,
    periods: source.periods,
    voiced: source.voiced,
    f0Ref: source.f0Ref,
  };
}

const analyses = new Map<string, Promise<VoiceAnalysis>>();

function cachedAnalysis(key: string, load: () => Promise<VoiceAnalysis>): Promise<VoiceAnalysis> {
  let pending = analyses.get(key);
  if (!pending) {
    pending = load();
    pending.catch(() => analyses.delete(key));
    analyses.set(key, pending);
  }
  return pending;
}

/** The reference recording of a voice, ready for the shifter. */
export async function loadRecording(ctx: BaseAudioContext, voiceId: string): Promise<VoiceSource> {
  const key = `voice:${voiceId}`;
  const analysis = await cachedAnalysis(key, () => api.analysis(voiceId));
  return loadVoiceSource(ctx, key, api.audioUrl(voiceId), analysis);
}

/** A generated speech clip, ready for the shifter. */
export async function loadClip(ctx: BaseAudioContext, voiceId: string, clipId: string): Promise<VoiceSource> {
  const key = `clip:${clipId}`;
  const analysis = await cachedAnalysis(key, () => api.clipAnalysis(voiceId, clipId));
  return loadVoiceSource(ctx, key, api.clipAudioUrl(voiceId, clipId), analysis);
}

export function getRecordingAnalysis(voiceId: string): Promise<VoiceAnalysis> {
  return cachedAnalysis(`voice:${voiceId}`, () => api.analysis(voiceId));
}
