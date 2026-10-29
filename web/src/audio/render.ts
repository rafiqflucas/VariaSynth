import type { TuningSettings } from '../api/types';
import { createEffectsChain, reverbSeconds } from './chain';
import { shifterUrl, toShifterParams } from './engine';
import { toShifterSource, type VoiceSource } from './source';
import type { ShifterProcessorOptions } from './voice-shifter.worklet';
import { downloadBlob, encodeWav } from './wav';

/** Renders the whole source through the shifter and effects chain, faster than real time. */
export async function renderTuned(source: VoiceSource, settings: TuningSettings): Promise<AudioBuffer> {
  const tail = settings.reverb > 0 ? reverbSeconds(settings.room) + 0.2 : 0.3;
  const length = Math.ceil((source.samples.length / settings.speed) + (tail + 0.2) * source.sampleRate);
  const ctx = new OfflineAudioContext(2, length, source.sampleRate);
  await ctx.audioWorklet.addModule(shifterUrl);

  const options: ShifterProcessorOptions = {
    source: toShifterSource(source),
    params: toShifterParams(settings),
    playing: true,
    loop: false,
    reportInterval: 0,
  };
  const node = new AudioWorkletNode(ctx, 'voice-shifter', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: options,
  });
  const chain = createEffectsChain(ctx);
  chain.apply(settings, true);
  node.connect(chain.input);
  chain.output.connect(ctx.destination);

  return trimSilence(await ctx.startRendering());
}

export async function exportTunedWav(source: VoiceSource, settings: TuningSettings, filename: string): Promise<void> {
  const rendered = await renderTuned(source, settings);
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
