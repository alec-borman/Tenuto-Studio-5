/// <reference types="vite/client" />

export type OrchestralFamily = 'strings' | 'brass' | 'woodwinds' | 'percussion' | 'choir' | 'harp' | 'keyboard';
export type OrchestralTier = 'auto' | 'sfz' | 'spessasynth' | 'procedural';
export type ResolvedOrchestralTier = 'sfz' | 'spessasynth' | 'procedural';
export type AudioTierStatus = 'tier2_sfz' | 'tier1_sf3' | 'loading_sf3' | 'fallback_procedural';
export type MuteType = 'none' | 'con_sord' | 'straight_mute' | 'cup_mute' | 'harmon_mute' | 'stopped';
export type BowTechnique = 'arco' | 'pizz' | 'spicc' | 'sul_pont' | 'sul_tasto' | 'col_legno' | 'harmonics';
export type DynamicAccentType = 'none' | 'fp' | 'sfz' | 'rfz' | 'subp';
export type DynamicCurveType = 'linear' | 's_curve' | 'exp_cresc' | 'log_dim' | 'niente_in' | 'niente_out' | 'fp' | 'sfz' | 'rfz' | 'subp';
export type VibratoMode = 'auto' | 'vib' | 'non_vib';
export type SeatingPreset = 'american' | 'european';

export interface StagePosition3D {
  x: number;
  y: number;
  z: number;
}
export type StagePoint3D = StagePosition3D;

export interface StageCoordinates extends StagePosition3D {
  section?: string;
  preset?: SeatingPreset;
}

export type PlayheadTickListener = (
  beat: number,
  seconds: number,
  measure: number,
  beatInMeasure: number,
  isPlaying: boolean,
  bpm: number
) => void;

export interface OrchestralTelemetrySnapshot {
  activeTier: ResolvedOrchestralTier;
  requestedTier: OrchestralTier;
  activeVoices: number;
  maxVoices: number;
  sfzZonesLoaded: number;
  sfzCacheRamBytes: number;
  soundfontRamBytes: number;
  loadedBankName: string;
  seating: SeatingPreset;
  lastQuantumMs: number;
  workletActive: boolean;
}

export function normalizeSeatingPreset(raw?: string | null): SeatingPreset {
  const c = (raw || '').trim().toLowerCase();
  return c === 'european' || c === 'german' || c === 'antiphonal' || c === 'romantic' ? 'european' : 'american';
}

export function normalizeOrchestralTier(raw?: string | null): OrchestralTier {
  const c = (raw || '').trim().toLowerCase();
  if (c === 'sfz' || c === 'tier2_cdn' || c === 'samples') return 'sfz';
  if (c === 'spessasynth' || c === 'tier1_sf2' || c === 'sf2' || c === 'sf3') return 'spessasynth';
  if (c === 'procedural' || c === 'tier3_synth' || c === 'synth') return 'procedural';
  return 'auto';
}

const MUTE_MAP: Record<string, MuteType> = {
  con_sord: 'con_sord', con_sordino: 'con_sord', sordino: 'con_sord',
  straight: 'straight_mute', straight_mute: 'straight_mute',
  cup: 'cup_mute', cup_mute: 'cup_mute',
  harmon: 'harmon_mute', harmon_mute: 'harmon_mute',
  stopped: 'stopped', gestopft: 'stopped',
};

export function normalizeMuteType(raw?: string | null): MuteType {
  return MUTE_MAP[(raw || '').trim().toLowerCase()] ?? 'none';
}

const BOW_MAP: Record<string, BowTechnique> = {
  pizz: 'pizz', pizzicato: 'pizz',
  spicc: 'spicc', spiccato: 'spicc',
  sul_pont: 'sul_pont', sul_ponticello: 'sul_pont',
  sul_tasto: 'sul_tasto', tasto: 'sul_tasto', flautando: 'sul_tasto',
  col_legno: 'col_legno', col_legno_battuto: 'col_legno', col_legno_tratto: 'col_legno',
  harmonics: 'harmonics', harmonic: 'harmonics', flageolet: 'harmonics',
};

export function normalizeBowTechnique(raw?: string | null): BowTechnique {
  return BOW_MAP[(raw || '').trim().toLowerCase()] ?? 'arco';
}
