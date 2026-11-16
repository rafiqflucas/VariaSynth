import type {
  SpeechClip,
  SpeechEngineInfo,
  TuningPreset,
  TuningSettings,
  VoiceAnalysis,
  VoiceMatchSuggestion,
  VoiceProfile,
  VoiceScript,
} from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { Accept: 'application/json' } };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError('Cannot reach the VariaSynth server. Is it running?', 0);
  }

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const problem = await response.json();
      message = problem.detail || problem.title || message;
    } catch {
      // Not a problem+json body.
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const voiceUrl = (id: string) => `/api/voices/${encodeURIComponent(id)}`;

export const api = {
  scripts: () => request<VoiceScript[]>('GET', '/api/scripts'),
  presets: () => request<TuningPreset[]>('GET', '/api/presets'),
  createPreset: (name: string, settings: TuningSettings, description?: string) =>
    request<TuningPreset>('POST', '/api/presets', { name, description, settings }),
  deletePreset: (id: string) => request<void>('DELETE', `/api/presets/${encodeURIComponent(id)}`),
  engines: () => request<SpeechEngineInfo[]>('GET', '/api/engines'),

  voices: () => request<VoiceProfile[]>('GET', '/api/voices'),
  voice: (id: string) => request<VoiceProfile>('GET', voiceUrl(id)),
  createVoice: (form: { name: string; scriptId: string; consent: boolean; audio: Blob }) => {
    const data = new FormData();
    data.set('name', form.name);
    data.set('scriptId', form.scriptId);
    data.set('consent', String(form.consent));
    data.set('audio', form.audio, 'recording.wav');
    return request<VoiceProfile>('POST', '/api/voices', data);
  },
  updateVoice: (id: string, patch: { name?: string; settings?: TuningSettings }) =>
    request<VoiceProfile>('PATCH', voiceUrl(id), patch),
  deleteVoice: (id: string) => request<void>('DELETE', voiceUrl(id)),
  analysis: (id: string) => request<VoiceAnalysis>('GET', `${voiceUrl(id)}/analysis`),
  /** Settings that move this voice toward another voice in the library. */
  matchVoice: (id: string, targetVoiceId: string) => request<VoiceMatchSuggestion>('POST', `${voiceUrl(id)}/match`, { targetVoiceId }),
  audioUrl: (id: string, variant: 'processed' | 'original' = 'processed') =>
    `${voiceUrl(id)}/audio${variant === 'original' ? '?variant=original' : ''}`,

  speak: (id: string, body: { text: string; engine?: string; options?: Record<string, number>; matchVoice?: boolean }) =>
    request<SpeechClip>('POST', `${voiceUrl(id)}/speak`, body),
  clips: (id: string) => request<SpeechClip[]>('GET', `${voiceUrl(id)}/clips`),
  clipAnalysis: (id: string, clipId: string) =>
    request<VoiceAnalysis>('GET', `${voiceUrl(id)}/clips/${encodeURIComponent(clipId)}/analysis`),
  clipAudioUrl: (id: string, clipId: string) => `${voiceUrl(id)}/clips/${encodeURIComponent(clipId)}/audio`,
  deleteClip: (id: string, clipId: string) =>
    request<void>('DELETE', `${voiceUrl(id)}/clips/${encodeURIComponent(clipId)}`),
};
