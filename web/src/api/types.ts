// Mirrors the JSON contracts of the ASP.NET Core API (camelCase).

export interface TuningSettings {
  pitch: number;
  formant: number;
  speed: number;
  intonation: number;
  vibrato: number;
  breath: number;
  eq: number[];
  drive: number;
  compress: number;
  reverb: number;
  room: number;
  output: number;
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
