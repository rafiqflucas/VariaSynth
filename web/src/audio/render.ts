import type { TuningSettings } from '../api/types';
import { chainLatencySeconds, chainTailSeconds, createEffectsChain, loadChainModules } from './chain';
import { shifterNodeOptions, shifterUrl, toShifterParams } from './engine';
import { estimateOutputSamples } from './psola';
import { toShifterSource, type VoiceSource } from './source';
import { downloadBlob, encodeWav } from './wav';

/** A part of the source in seconds. */
export interface RenderRange {
  start: number;
  end: number;
}

/** Longest reverb/echo tail an export keeps; longer tails are faded out. */
const MAX_TAIL_SECONDS = 6;

/**
 * Silence rendered before the voice starts. The chain's compressor and limiter open with a short gain
 * dip, which would otherwise fade in the first word; the pre-roll is cut off again afterwards.
 */
const PRE_ROLL_SECONDS = 0.25;
const RENDER_QUANTUM = 128;

/**
 * Renders the source (or just `range` of it) through the shifter and effects chain, faster than real
 * time, with the same code that plays it live.
 */
export async function renderTuned(source: VoiceSource, settings: TuningSettings, range?: RenderRange): Promise<AudioBuffer> {
  const params = toShifterParams(settings);
  const shifterSource = toShifterSource(source);
  const sr = source.sampleRate;
  const sampleRange = range && range.end > range.start ? { start: range.start * sr, end: range.end * sr } : undefined;
  const voiceSamples = estimateOutputSamples(shifterSource, params, sampleRange);
  const fullTail = chainTailSeconds(settings);
  const tail = Math.min(fullTail, MAX_TAIL_SECONDS);
  const preRoll = Math.ceil((PRE_ROLL_SECONDS * sr) / RENDER_QUANTUM) * RENDER_QUANTUM;
  const lead = preRoll + Math.round(chainLatencySeconds(sr) * sr);
  // A little slack: an export that ends early would cut the last word, a late one is trimmed below.
  const length = lead + Math.ceil(voiceSamples * 1.01 + (tail + 0.5) * sr);
  const ctx = new OfflineAudioContext(2, length, sr);
  await ctx.audioWorklet.addModule(shifterUrl);
  await loadChainModules(ctx);

  const node = new AudioWorkletNode(
    ctx,
    'voice-shifter',
    shifterNodeOptions({
      source: shifterSource,
      params,
      playing: true,
      startDelay: preRoll / sr,
      loop: false,
      loopStart: range?.start,
      loopEnd: range?.end,
      startAt: sampleRange ? range!.start : 0,
      reportInterval: 0,
    }),
  );
  const chain = createEffectsChain(ctx);
  chain.apply(settings, true);
  node.connect(chain.input);
  chain.output.connect(ctx.destination);

  const rendered = trimSilence(dropLead(await ctx.startRendering(), lead));
  if (fullTail > MAX_TAIL_SECONDS) fadeOut(rendered, 0.4);
  return rendered;
}

/** Removes the first `frames` frames (the pre-roll and the chain's fixed delay). */
function dropLead(buffer: AudioBuffer, frames: number): AudioBuffer {
  const length = Math.max(1, buffer.length - frames);
  const out = new AudioBuffer({ length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).subarray(frames, frames + length), c);
  return out;
}

function fadeOut(buffer: AudioBuffer, seconds: number): void {
  const n = Math.min(buffer.length, Math.floor(seconds * buffer.sampleRate));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) data[data.length - 1 - i] *= i / n;
  }
}

export async function exportTunedWav(source: VoiceSource, settings: TuningSettings, filename: string, range?: RenderRange): Promise<void> {
  const rendered = await renderTuned(source, settings, range);
  const channels = Array.from({ length: rendered.numberOfChannels }, (_, c) => rendered.getChannelData(c));
  downloadBlob(encodeWav(channels, rendered.sampleRate), filename);
}

/** Drops trailing samples below -80 dBFS, keeping a short fade-out margin. */
function trimSilence(buffer: AudioBuffer): AudioBuffer {
  const threshold = 1e-4;
  let last = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = data.length - 1; i > last; i--) {
      if (Math.abs(data[i]) > threshold) {
        last = i;
        break;
      }
    }
  }
  const length = Math.min(buffer.length, last + Math.floor(buffer.sampleRate * 0.05) + 1);
  if (length >= buffer.length) return buffer;
  const trimmed = new AudioBuffer({ length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let c = 0; c < buffer.numberOfChannels; c++) trimmed.copyToChannel(buffer.getChannelData(c).subarray(0, length), c);
  return trimmed;
}
