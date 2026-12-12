/// <reference types="vite/client" />
/**
 * src/audio/orchestra/types.ts
 * Frozen v5.7.2 leaf contract for the Tenuto Orchestral Engine & UI Playhead Seam.
 * ZERO runtime imports. ZERO `const enum` declarations (`isolatedModules: true`).
 */

export type OrchestralFamily =
  | 'strings'
  | 'brass'
  | 'woodwinds'
  | 'percussion'
  | 'choir'
  | 'harp'
  | 'keyboard';

export type OrchestralSubFamily =
  | 'violin'
  | 'viola'
  | 'cello'
  | 'contrabass'
  | 'strings_ensemble'
  | 'trumpet'
  | 'horn'
  | 'trombone'
  | 'tuba'
  | 'brass_ensemble'
  | 'flute'
  | 'oboe'
  | 'clarinet'
  | 'bassoon'
  | 'woodwinds_ensemble'
  | 'timpani'
  | 'percussion_pitched'
  | 'percussion_unpitched'
  | 'soprano'
  | 'alto'
  | 'tenor'
  | 'bass_choir'
  | 'choir_ensemble'
  | 'harp'
  | 'piano'
  | 'celesta'
  | 'organ';

export type OrchestralTier = 'auto' | 'sfz' | 'spessasynth' | 'procedural';

export type ResolvedOrchestralTier = 'sfz' | 'spessasynth' | 'procedural';

export type AudioTierStatus =
  | 'tier2_sfz'
  | 'tier1_sf3'
  | 'loading_sf3'
  | 'fallback_procedural';

export type MuteType =
  | 'none'
  | 'con_sord'
  | 'straight_mute'
  | 'cup_mute'
  | 'harmon_mute'
  | 'stopped';

export type BowTechnique =
  | 'arco'
  | 'pizz'
  | 'spicc'
  | 'sul_pont'
  | 'sul_tasto'
  | 'col_legno'
  | 'harmonics';

export type OrchestralArticulation =
  | 'normal'
  | 'legato'
  | 'stacc'
  | 'spicc'
  | 'marc'
  | 'tenuto'
  | 'pizz'
  | 'trem'
  | 'portamento'
  | 'harmonics'
  | 'flutter_tongue';

export type DynamicAccentType = 'none' | 'fp' | 'sfz' | 'rfz' | 'subp';

export type DynamicCurveType =
  | 'linear'
  | 's_curve'
  | 'exp_cresc'
  | 'log_dim'
  | 'niente_in'
  | 'niente_out'
  | 'fp'
  | 'sfz'
  | 'rfz'
  | 'subp';

export type VibratoMode = 'auto' | 'vib' | 'non_vib';

export type SeatingPreset = 'american' | 'european';

/**
 * Unified Z-up architectural acoustics stage coordinates in meters on a
 * 20m (x in [-10, 10] L->R) x 13m (y in [0, 13] front->rear) x 11m (z in [0, 11] floor->canopy)
 * shoebox stage. Main stereo mic pair / conductor sits at (0, 0.8, 3.2).
 */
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

export const STAGE_DIMENSIONS_M = {
  width: 20,
  depth: 13,
  height: 11,
  micX: 0,
  micY: 0.8,
  micZ: 3.2,
} as const;

/**
 * All dynamic/expression/velocity/vibrato controls are normalized [0, 1] at
 * the parser/scheduler boundary before entering DSP.
 */
export interface DynamicsControlState {
  dynamics: number;
  expression: number;
  velocity: number;
  vibrato: number;
  vibratoRateHz?: number;
  nonVib: boolean;
  curveType?: DynamicCurveType;
  accent?: DynamicAccentType;
  niente?: boolean;
  formantScale?: number;
}

export interface SfzZoneSpec {
  id: string;
  instrument: string;
  lokey: number;
  hikey: number;
  pitchKeycenter: number;
  lovel: number;
  hivel: number;
  xfinLocc1?: number;
  xfoutLocc1?: number;
  seqLength?: number;
  seqPosition?: number;
  swLokey?: number;
  swHikey?: number;
  swLast?: number;
  group?: number;
  offBy?: number;
  trigger: 'attack' | 'release';
  loopMode: 'no_loop' | 'one_shot' | 'loop_continuous' | 'loop_sustain';
  loopStart?: number;
  loopEnd?: number;
  offset?: number;
  preSkipSamples?: number;
  ampegAttack: number;
  ampegHold?: number;
  ampegDecay: number;
  ampegSustain: number;
  ampegRelease: number;
  tuneCents: number;
  volumeDb: number;
  pan: number;
  sampleRate: number;
  channels: 1 | 2;
}

export interface OrchestralTrackConfig {
  trackId: string;
  patch: string;
  family: OrchestralFamily;
  subFamily: OrchestralSubFamily;
  tier: OrchestralTier;
  sectionKey: string;
  seating: SeatingPreset;
  stagePosition: StagePosition3D;
  isEnsembleSection: boolean;
  defaultMute: MuteType;
  defaultBow: BowTechnique;
  pan: number;
  volume: number;
  hallSendGain: number;
}

export const FAMILY_CODE = {
  strings: 0,
  brass: 1,
  woodwinds: 2,
  percussion: 3,
  choir: 4,
  harp: 5,
  keyboard: 6,
} as const;
export type FamilyCode = (typeof FAMILY_CODE)[keyof typeof FAMILY_CODE];

export const MUTE_CODE = {
  none: 0,
  con_sord: 1,
  straight_mute: 2,
  cup_mute: 3,
  harmon_mute: 4,
  stopped: 5,
} as const;
export type MuteCode = (typeof MUTE_CODE)[keyof typeof MUTE_CODE];

export const BOW_CODE = {
  arco: 0,
  pizz: 1,
  spicc: 2,
  sul_pont: 3,
  sul_tasto: 4,
  col_legno: 5,
  harmonics: 6,
} as const;
export type BowCode = (typeof BOW_CODE)[keyof typeof BOW_CODE];

export const ARTICULATION_CODE = {
  normal: 0,
  legato: 1,
  stacc: 2,
  spicc: 3,
  marc: 4,
  tenuto: 5,
  pizz: 6,
  trem: 7,
  portamento: 8,
  harmonics: 9,
  flutter_tongue: 10,
} as const;
export type ArticulationCode = (typeof ARTICULATION_CODE)[keyof typeof ARTICULATION_CODE];

export const ACCENT_CODE = {
  none: 0,
  fp: 1,
  sfz: 2,
  rfz: 3,
  subp: 4,
} as const;
export type AccentCode = (typeof ACCENT_CODE)[keyof typeof ACCENT_CODE];

export const CURVE_CODE = {
  linear: 0,
  s_curve: 1,
  exp_cresc: 2,
  log_dim: 3,
  niente_in: 4,
  niente_out: 5,
  fp: 6,
  sfz: 7,
  rfz: 8,
  subp: 9,
} as const;
export type CurveCode = (typeof CURVE_CODE)[keyof typeof CURVE_CODE];

export interface OrchestralVoiceCommand {
  startSample: number;
  durationSamples: number;
  trackIndex: number;
  sectionIndex: number;
  midi: number;
  velocity01: number;
  dynamics01: number;
  expression01: number;
  vibrato01: number;
  articulationCode: ArticulationCode;
  muteCode: MuteCode;
  bowCode: BowCode;
  accentCode: AccentCode;
  curveCode: CurveCode;
  nonVib: boolean;
  flutterTongue: boolean;
  portamentoFromMidi: number;
  portamentoSec: number;
  legatoFromVoiceId: number;
  legatoOffsetSec: number;
  legatoXfadeSec: number;
  isSamePitchRebow: boolean;
  rrSemitoneOffset: number;
  divisiCount: number;
  divisiIndex: number;
  gainScale: number;
  pan: number;
  endDynamics01: number;
  endExpression01: number;
  seed: number;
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
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'european' || clean === 'german' || clean === 'antiphonal' || clean === 'romantic') {
    return 'european';
  }
  return 'american';
}

export function normalizeOrchestralTier(raw?: string | null): OrchestralTier {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'sfz' || clean === 'tier2_cdn' || clean === 'samples') return 'sfz';
  if (clean === 'spessasynth' || clean === 'tier1_sf2' || clean === 'sf2' || clean === 'sf3') {
    return 'spessasynth';
  }
  if (clean === 'procedural' || clean === 'tier3_synth' || clean === 'synth') return 'procedural';
  return 'auto';
}

export function normalizeMuteType(raw?: string | null): MuteType {
  const clean = (raw || '').trim().toLowerCase();
  switch (clean) {
    case 'con_sord':
    case 'con_sordino':
    case 'sordino':
      return 'con_sord';
    case 'straight':
    case 'straight_mute':
      return 'straight_mute';
    case 'cup':
    case 'cup_mute':
      return 'cup_mute';
    case 'harmon':
    case 'harmon_mute':
      return 'harmon_mute';
    case 'stopped':
    case 'gestopft':
      return 'stopped';
    default:
      return 'none';
  }
}

export function normalizeBowTechnique(raw?: string | null): BowTechnique {
  const clean = (raw || '').trim().toLowerCase();
  switch (clean) {
    case 'pizz':
    case 'pizzicato':
      return 'pizz';
    case 'spicc':
    case 'spiccato':
      return 'spicc';
    case 'sul_pont':
    case 'sul_ponticello':
      return 'sul_pont';
    case 'sul_tasto':
    case 'tasto':
    case 'flautando':
      return 'sul_tasto';
    case 'col_legno':
    case 'col_legno_battuto':
    case 'col_legno_tratto':
      return 'col_legno';
    case 'harmonics':
    case 'harmonic':
    case 'flageolet':
      return 'harmonics';
    default:
      return 'arco';
  }
}
