// Mirrors the JSON contracts of the ASP.NET Core API (camelCase).

/** Every voice adjustment. All values are numbers so settings can be stored, compared and morphed uniformly. */
export interface TuningSettings {
  // Shape
  pitch: number;
  formant: number;
  // Melody
  intonation: number;
  ending: number;
  vibrato: number;
  vibratoRate: number;
  tremor: number;
  tune: number;
  tuneGlide: number;
  tuneKey: number;
  tuneScale: number;
  // Delivery
  speed: number;
  pauses: number;
  vowels: number;
  emphasis: number;
  articulation: number;
  // Texture
  breath: number;
  whisper: number;
  rasp: number;
  growl: number;
  effort: number;
  // Layers
  double: number;
  doubleDetune: number;
  width: number;
  harmony: number;
  harmonyInterval: number;
  // Tone
  eq: number[];
  lowCut: number;
  highCut: number;
  deEss: number;
  // Colour & dynamics
  clean: number;
  compress: number;
  drive: number;
  crush: number;
  robot: number;
  robotFreq: number;
  // Space
  reverb: number;
  room: number;
  echo: number;
  echoTime: number;
  echoFeedback: number;
  // Output
  output: number;
}

/** Suggested settings that move one voice toward another (from POST /api/voices/{id}/match). */
export interface VoiceMatchSuggestion {
  targetVoiceId: string;
  targetName: string;
  pitch: number;
  speed: number;
  eq: number[];
}

export type CheckStatus = 'good' | 'warning' | 'problem';

export interface QualityCheck {
  id: string;
  label: string;
  status: CheckStatus;
  message: string;
}

export interface PitchStats {
  medianHz: number;
  meanHz: number;
  lowHz: number;
  highHz: number;
  rangeSemitones: number;
  voicedPercent: number;
  register: string;
  note: string;
}

export interface LevelStats {
  peakDb: number;
  speechLevelDb: number;
  noiseFloorDb: number;
  snrDb: number;
  clippingPercent: number;
}

export interface VoiceSummary {
  durationSeconds: number;
  sampleRate: number;
  pitch: PitchStats;
  levels: LevelStats;
  wordsPerMinute: number | null;
  spectralCentroidHz: number;
  bandLevelsDb: number[];
  normalizationGainDb: number;
  trimmedSeconds: number;
  checks: QualityCheck[];
  overallQuality: 'good' | 'fair' | 'poor';
}

export interface VoiceProfile {
  id: string;
  name: string;
  scriptId: string;
  createdAt: string;
  updatedAt: string;
  consentConfirmed: boolean;
  consentAt: string | null;
  color: string;
  settings: TuningSettings;
  summary: VoiceSummary;
  engineVoiceIds: Record<string, string>;
}

export interface PitchMarks {
  positions: number[];
  periods: number[];
  voiced: number[];
}

export interface VoiceAnalysis {
  sampleRate: number;
  durationSeconds: number;
  summary: VoiceSummary;
  contour: { hopSeconds: number; f0: number[] };
  spectrum: { frequenciesHz: number[]; levelsDb: number[] };
  marks: PitchMarks;
}

export interface ScriptParagraph {
  text: string;
  cue: string | null;
}

export interface VoiceScript {
  id: string;
  title: string;
  description: string;
  length: string;
  paragraphs: ScriptParagraph[];
  tips: string[];
  wordCount: number;
  estimatedSeconds: number;
}

export interface TuningPreset {
  id: string;
  name: string;
  description: string;
  category: string;
  isFactory: boolean;
  /** Sections this preset sets; the rest of the voice is left alone. Null or empty = the whole voice. */
  scope: string[] | null;
  settings: TuningSettings;
}

export interface EngineOption {
  key: string;
  label: string;
  type: 'range' | 'toggle';
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  description: string | null;
  unit: string | null;
}

export interface SpeechEngineInfo {
  id: string;
  name: string;
  description: string;
  clonesVoice: boolean;
  available: boolean;
  statusMessage: string;
  options: EngineOption[];
}

export interface VoiceMatch {
  pitchSemitones: number;
  eq: number[];
}

export interface SpeechClip {
  id: string;
  voiceId: string;
  text: string;
  engineId: string;
  createdAt: string;
  durationSeconds: number;
  match: VoiceMatch | null;
}
