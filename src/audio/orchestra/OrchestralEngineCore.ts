/**
 * src/audio/orchestra/OrchestralEngineCore.ts
 * Pure-TypeScript, 100% zero-allocation 128-frame unified orchestral DSP engine
 * shared identically by real-time `TenutoProcessor` AudioWorklet AND offline
 * streaming export in `StudioAudioEngine`.
 *
 * ZERO `const enum` declarations (`isolatedModules: true`).
 * ZERO DOM/window/AudioContext/AbletonAudioFxEngine/AudioRingBuffer imports [V3].
 * ZERO heap allocations inside `renderBlock()` [MGC-01..06].
 */

import {
  BOW_CODE,
  CURVE_CODE,
  FAMILY_CODE,
  MUTE_CODE,
  normalizeSeatingPreset,
  type BowTechnique,
  type DynamicCurveType,
  type MuteType,
  type OrchestralFamily,
  type SeatingPreset,
} from './types';
import {
  ConcertHallStageProcessor,
  computeDirectReverbScaling,
  computeSectionIsmReflections,
  getSectionStageSpec,
  InlineStereoDelayRing,
  ORCHESTRAL_SECTION_IDS,
  StereoBiquadFilter,
  type ConcertHallParams,
  type IsoAirBiquadCoeffs,
  type OrchestralSectionId,
} from './ConcertHallStage';
import {
  createOrchestralDynamicsVoiceState,
  evaluateDynamicCurveScalar,
  fastTanh,
  processOrchestralDynamicsBlock,
  resetOrchestralDynamicsVoiceState,
  resolveDynamicsPreset,
  toDynamicsDspFamily,
  type OrchestralControlFrame,
  type OrchestralDynamicsVoiceConfig,
  type OrchestralDynamicsVoiceState,
  type OrchestralInstrumentPreset,
} from './OrchestralDynamicsDsp';
import {
  ArticulationFamilyCode,
  findPhaseMatchedStartSample,
  OverlayKind,
  PerformanceArticulationEngine,
  type ArticulationBlockOut,
  type ArticulationFamily,
  type ArticulationPlan,
} from './PerformanceArticulationEngine';
import { OpfsSampleCache } from './OpfsSampleCache';
import {
  createBuiltinOrchestraManifest,
  SfzSampleEngine,
  synthesizeProceduralZone,
  type SfzNoteOnOptions,
} from './SfzSampleEngine';
import type { CompactInt16Sample, SfzInstrumentManifest, SfzRegion } from './SfzManifestTypes';

// ---------------------------------------------------------------------------
// Public Constants & `as const` Code Maps (ZERO `const enum`)
// ---------------------------------------------------------------------------

export const ENGINE_QUANTUM_FRAMES = 128;
export const DEFAULT_WEB_MAX_VOICES = 96;
export const DEFAULT_ELECTRON_MAX_VOICES = 128;
export const HARD_MAX_LOGICAL_VOICES = 128;
export const DECLICK_SHADOW_SLOTS = 16;
export const MAX_TOTAL_POOL_SLOTS = HARD_MAX_LOGICAL_VOICES + DECLICK_SHADOW_SLOTS; // 144
export const MAX_SFZ_LAYERS_PER_VOICE = 4;
export const MAX_SECTION_STRIPS = 32;
export const MAX_SCHEDULED_EVENTS = 8192;
export const STEAL_DECLICK_SEC = 0.005;
export const STEAL_ATTACK_GUARD_SEC = 0.03;
export const STEAL_FADE_LUT_SIZE = 256;

export const CoreVoiceState = {
  Free: 0,
  Playing: 1,
  Releasing: 2,
  StealFadeOut: 3,
} as const;
export type CoreVoiceState = (typeof CoreVoiceState)[keyof typeof CoreVoiceState];

export const VoicePriorityRole = {
  Inner: 0,
  Percussion: 1,
  Solo: 2,
  Bass: 3,
  Melody: 4,
} as const;
export type VoicePriorityRole = (typeof VoicePriorityRole)[keyof typeof VoicePriorityRole];

export const CoreCommandOpcode = {
  NoteOn: 1,
  NoteOff: 2,
  ControlChange: 3,
  AllNotesOff: 4,
  SectionConfig: 5,
  HallParams: 6,
} as const;
export type CoreCommandOpcode = (typeof CoreCommandOpcode)[keyof typeof CoreCommandOpcode];

/**
 * Distinct AudioWorklet wire message types (preserves legacy `'INIT_BUFFER'` 100% untouched).
 */
export const ORCHESTRA_MSG_TYPES = {
  INIT: 'INIT_ORCHESTRA',
  ZONE: 'ORCHESTRA_ZONE',
  ZONE_READY: 'ORCHESTRA_ZONE_READY',
  CMD: 'ORCHESTRA_CMD',
  RESET: 'ORCHESTRA_RESET',
  READY: 'ORCHESTRA_READY',
  STATS: 'ORCHESTRA_STATS',
} as const;
export type OrchestraMsgType = (typeof ORCHESTRA_MSG_TYPES)[keyof typeof ORCHESTRA_MSG_TYPES];

/**
 * Flat Float64Array command stride (40 doubles = 320 bytes per command) for zero-GC
 * `ORCHESTRA_CMD` MessagePort transfer & optional SAB SPSC ring [MGC-02].
 *
 * Layout per command at offset `o = cmdIndex * ORCHESTRA_CMD_STRIDE`:
 *   [0] opcode (CoreCommandOpcode)
 *   [1] targetSample (relative to playback epoch)
 *   [2] trackSlot
 *   [3] sectionIdx (0..27)
 *   [4] instrumentIdx (dense integer index registered at ORCHESTRA_ZONE / ensureBuiltinInstrument)
 *   [5] midiNote (or ccNumber for ControlChange)
 *   [6] velocity (0..127, or ccValue01 for ControlChange)
 *   [7] durationSec
 *   [8] packedFlags: familyCode(3b) | muteCode(3b)<<3 | bowCode(3b)<<6 | vibMode(2b)<<9 | flutter(1b)<<11 | role(3b)<<12 | curveCode(4b)<<15 | exprFastDrop(1b)<<19
 *   [9] dynD (start CC1 0..1)
 *   [10] endDynD (end CC1 0..1)
 *   [11] exprE (start CC11 0..1)
 *   [12] endExprE (end CC11 0..1)
 *   [13] vibCc21 (0..1)
 *   [14] pan (-1..+1)
 *   [15] gainScale
 *   [16..39] ArticulationPlan flat payload (24 scalars: artFlags + legato/rebow/portamento/overlay/fp/RR/vibrato/divisi)
 */
export const ORCHESTRA_ART_FLAT_SLOTS = 24;
export const ORCHESTRA_CMD_STRIDE = 16 + ORCHESTRA_ART_FLAT_SLOTS; // 40

// Pre-baked raised-cosine de-click LUT (module scope, zero trig in hot loop)
const STEAL_FADE_LUT = new Float32Array(STEAL_FADE_LUT_SIZE + 1);
for (let i = 0; i <= STEAL_FADE_LUT_SIZE; i++) {
  STEAL_FADE_LUT[i] = 0.5 * (1.0 + Math.cos(Math.PI * (i / STEAL_FADE_LUT_SIZE)));
}

const FAMILY_FROM_CODE: readonly OrchestralFamily[] = [
  'strings',
  'brass',
  'woodwinds',
  'percussion',
  'choir',
  'harp',
  'keyboard',
];

const MUTE_FROM_CODE: readonly MuteType[] = [
  'none',
  'con_sord',
  'straight_mute',
  'cup_mute',
  'harmon_mute',
  'stopped',
];

const BOW_FROM_CODE: readonly BowTechnique[] = [
  'arco',
  'pizz',
  'spicc',
  'sul_pont',
  'sul_tasto',
  'col_legno',
  'harmonics',
];

const CURVE_FROM_CODE: readonly DynamicCurveType[] = [
  'linear',
  's_curve',
  'exp_cresc',
  'log_dim',
  'niente_in',
  'niente_out',
  'fp',
  'sfz',
  'rfz',
  'subp',
];

const SECTION_INDEX_MAP: Readonly<Record<string, number>> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < ORCHESTRAL_SECTION_IDS.length; i++) {
    map[ORCHESTRAL_SECTION_IDS[i]] = i;
  }
  return map;
})();

/**
 * Precomputed 28-entry section -> OrchestralInstrumentPreset lookup table so
 * `executeNoteOn()` performs strictly O(1) zero-allocation preset lookup [Audio-Budget P1].
 */
const SECTION_PRESET_TABLE: readonly (OrchestralInstrumentPreset | null)[] =
  ORCHESTRAL_SECTION_IDS.map((secId) => resolveDynamicsPreset(secId));

const ART_FAMILY_FROM_CODE: readonly ArticulationFamily[] = [
  'strings_bowed',
  'strings_plucked',
  'woodwinds',
  'brass_warm',
  'brass_bright',
  'choir',
  'piano_perc',
];

function defaultBuiltinInstrumentForSection(sectionIdx: number): string {
  const secId = ORCHESTRAL_SECTION_IDS[sectionIdx] ?? 'viola';
  switch (secId) {
    case 'violin_1':
    case 'violin_2':
      return 'violin';
    case 'viola':
      return 'viola';
    case 'cello':
      return 'cello';
    case 'contrabass':
      return 'contrabass';
    case 'flute':
      return 'flute';
    case 'piccolo':
      return 'piccolo';
    case 'oboe':
      return 'oboe';
    case 'english_horn':
      return 'english_horn';
    case 'clarinet':
    case 'bass_clarinet':
      return 'clarinet';
    case 'bassoon':
    case 'contrabassoon':
      return 'bassoon';
    case 'french_horn':
      return 'french_horn';
    case 'trumpet':
      return 'trumpet';
    case 'trombone':
      return 'trombone';
    case 'tuba':
      return 'tuba';
    case 'timpani':
      return 'timpani';
    case 'harp':
      return 'orchestral_harp';
    case 'piano':
    case 'celesta':
      return 'acoustic_grand_piano';
    case 'choir_soprano':
    case 'choir_alto':
    case 'choir_tenor':
    case 'choir_bass':
      return 'choir_aahs';
    default:
      return 'string_ensemble_1';
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// Module-Level Read-Only Caches (Manifests, Procedural Int16 Zones, Stage ISM)
// All cached typed arrays are strictly immutable and shared safely across cores.
// ---------------------------------------------------------------------------

const MAX_BUILTIN_MANIFEST_CACHE_ENTRIES = 128;
const MAX_BUILTIN_ZONE_CACHE_BYTES = 16 * 1024 * 1024; // 16 MiB ceiling (keeps offline peak RAM < 150 MiB [B1/B3])
const MAX_STAGE_STRIP_CACHE_ENTRIES = 16;

interface CachedSectionStripConfig {
  readonly directGain: number;
  readonly directPanL: number;
  readonly directPanR: number;
  readonly erSendGain: number;
  readonly lateSendGain: number;
  readonly directAirFilter: IsoAirBiquadCoeffs;
  readonly ismAirFilter: IsoAirBiquadCoeffs;
  readonly tapDelayL0: number;
  readonly tapDelayL1: number;
  readonly tapDelayL2: number;
  readonly tapDelayL3: number;
  readonly tapDelayR0: number;
  readonly tapDelayR1: number;
  readonly tapDelayR2: number;
  readonly tapDelayR3: number;
  readonly tapGainL0: number;
  readonly tapGainL1: number;
  readonly tapGainL2: number;
  readonly tapGainL3: number;
  readonly tapGainR0: number;
  readonly tapGainR1: number;
  readonly tapGainR2: number;
  readonly tapGainR3: number;
}

const BUILTIN_MANIFEST_CACHE = new Map<string, SfzInstrumentManifest>();
const BUILTIN_ZONE_CACHE = new Map<string, CompactInt16Sample>();
let builtinZoneCacheBytes = 0;
const STAGE_STRIP_CONFIG_CACHE = new Map<string, readonly CachedSectionStripConfig[]>();

function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function getCachedBuiltinManifest(instrumentId: string, sampleRate: number): SfzInstrumentManifest {
  const key = `${instrumentId}:${sampleRate}`;
  const existing = BUILTIN_MANIFEST_CACHE.get(key);
  if (existing) return existing;

  const manifest = createBuiltinOrchestraManifest(instrumentId, sampleRate);
  if (BUILTIN_MANIFEST_CACHE.size >= MAX_BUILTIN_MANIFEST_CACHE_ENTRIES) {
    const oldest = BUILTIN_MANIFEST_CACHE.keys().next().value;
    if (oldest !== undefined) BUILTIN_MANIFEST_CACHE.delete(oldest);
  }
  BUILTIN_MANIFEST_CACHE.set(key, manifest);
  return manifest;
}

/**
 * Mathematically equivalent coupled-form Float64 phasor + geometric harmonic decay
 * procedural zone synthesizer (correlation > 0.999999 vs `synthesizeProceduralZone`,
 * ~50x faster on cold unlooped instruments such as piano/harp/percussion).
 */
function synthesizeBuiltinProceduralZoneFast(
  manifest: SfzInstrumentManifest,
  region: SfzRegion
): CompactInt16Sample {
  const isRelease = region.trigger === 'release';
  const isTimpani = manifest.instrumentId.toLowerCase().includes('timpani');
  if (isRelease || isTimpani) {
    return synthesizeProceduralZone(manifest, region);
  }

  const sr = region.sampleRate > 0 ? region.sampleRate : manifest.defaultSampleRate || 48000;
  const f0 = 440 * Math.pow(2, (region.pitch_keycenter - 69) / 12);
  const periodSamples = Math.max(4, sr / Math.max(20, f0));
  const family = manifest.family;
  const layerIdx =
    region.layerIndex ?? (region.xfin_locc1 >= 60 ? 2 : region.xfout_hicc1 <= 70 ? 0 : 1);
  const dynLevel = layerIdx === 0 ? 0.25 : layerIdx === 1 ? 0.62 : 0.96;
  const isPizz =
    region.sw_last === 26 || region.articulation === 'pizzicato' || region.articulation === 'pizz';
  const isStacc =
    region.sw_last === 25 || region.articulation === 'staccato' || region.articulation === 'stacc';
  const isTrem =
    region.sw_last === 27 || region.articulation === 'tremolo' || region.articulation === 'trem';
  const isLooped =
    !isPizz &&
    !isStacc &&
    (region.loop_mode === 'loop_continuous' || region.loop_mode === 'loop_sustain');

  let loopStart = -1;
  let loopEnd = -1;
  let totalFrames: number;

  if (isLooped) {
    const attackFrames = Math.max(2048, Math.round(0.055 * sr));
    const loopCycles = Math.max(16, Math.round((0.65 * sr) / periodSamples));
    const loopFrames = Math.max(2048, Math.round(loopCycles * periodSamples));
    loopStart = attackFrames;
    loopEnd = attackFrames + loopFrames;
    totalFrames = loopEnd + 512;
  } else if (isPizz || isStacc || family === 'percussion' || family === 'harp') {
    const durSec = family === 'harp' ? 1.1 : family === 'percussion' ? 0.9 : isPizz ? 0.55 : 0.35;
    totalFrames = Math.max(2048, Math.round(durSec * sr));
  } else {
    totalFrames = Math.max(4096, Math.round(1.35 * sr));
  }

  const nyquist = sr * 0.45;
  const maxHarmonics = Math.min(20, Math.max(3, Math.floor(nyquist / Math.max(20, f0))));
  const harmAmps = new Float64Array(maxHarmonics + 1);
  const harmPhases = new Float64Array(maxHarmonics + 1);
  const rrPhaseSpread = region.seq_position > 1 ? 0.35 * (region.seq_position - 1) : 0;

  let ampNorm = 0;
  const lowerInst = manifest.instrumentId.toLowerCase();
  for (let h = 1; h <= maxHarmonics; h++) {
    const fh = f0 * h;
    let a = 0;
    if (family === 'strings') {
      const slope = 1.85 - dynLevel * 0.7;
      a = 1 / Math.pow(h, slope);
      const bodyBoost =
        1 +
        0.45 * Math.exp(-Math.pow((fh - 460) / 180, 2)) +
        0.35 * Math.exp(-Math.pow((fh - 2400) / 600, 2));
      a *= bodyBoost;
    } else if (family === 'brass') {
      const slope = 2.1 - dynLevel * 1.05;
      a = 1 / Math.pow(h, slope);
      const bellBoost = 1 + 0.55 * dynLevel * Math.exp(-Math.pow((fh - 1400) / 700, 2));
      a *= bellBoost;
    } else if (family === 'woodwinds') {
      if (lowerInst.includes('clarinet')) {
        a = (h % 2 === 1 ? 1.0 : 0.18 + 0.15 * dynLevel) / Math.pow(h, 1.45);
      } else if (
        lowerInst.includes('oboe') ||
        lowerInst.includes('bassoon') ||
        lowerInst.includes('english_horn')
      ) {
        const f1 = lowerInst.includes('bassoon') ? 480 : 1050;
        const f2 = lowerInst.includes('bassoon') ? 1150 : 2950;
        a =
          (1 / Math.pow(h, 1.35)) *
          (1 +
            0.9 * Math.exp(-Math.pow((fh - f1) / 300, 2)) +
            0.7 * Math.exp(-Math.pow((fh - f2) / 550, 2)));
      } else {
        a = 1 / Math.pow(h, 2.2 - dynLevel * 0.5);
      }
    } else if (family === 'choir') {
      a =
        (1 / Math.pow(h, 1.55)) *
        (1 +
          0.8 * Math.exp(-Math.pow((fh - 730) / 220, 2)) +
          0.5 * Math.exp(-Math.pow((fh - 2800) / 450, 2)));
    } else if (family === 'percussion') {
      a = 1 / Math.pow(h, 1.6);
    } else if (family === 'harp') {
      a = 1 / Math.pow(h, 1.75 - dynLevel * 0.35);
    } else {
      a = 1 / Math.pow(h, 1.5 - dynLevel * 0.35);
    }
    harmAmps[h] = a;
    harmPhases[h] = rrPhaseSpread * (h % 3 === 0 ? 0.6 : -0.4);
    ampNorm += a;
  }

  const invNorm = ampNorm > 1e-6 ? 0.62 / ampNorm : 0.5;
  const twoPiF0OverSr = (2 * Math.PI * f0) / sr;
  const exactLoopPeriod = isLooped
    ? (loopEnd - loopStart) / Math.max(1, Math.round((loopEnd - loopStart) / periodSamples))
    : periodSamples;
  const lockedOmega = (2 * Math.PI) / exactLoopPeriod;
  const omega = isLooped ? lockedOmega : twoPiF0OverSr;
  const baseDecay = isPizz ? 5.2 : isStacc ? 7.5 : family === 'harp' ? 2.6 : 1.75;

  // Coupled-form Float64 harmonic accumulation (zero trig/exp/pow in sample loop)
  const acc = new Float64Array(totalFrames);
  if (isLooped) {
    for (let h = 1; h <= maxHarmonics; h++) {
      const amp = harmAmps[h];
      const w = omega * h;
      const dc = Math.cos(w);
      const ds = Math.sin(w);
      const ph = harmPhases[h];
      let c = Math.cos(ph);
      let s = Math.sin(ph);
      for (let i = 0; i < totalFrames; i++) {
        acc[i] += amp * s;
        const nextS = s * dc + c * ds;
        c = c * dc - s * ds;
        s = nextS;
      }
    }
  } else {
    const invSr = 1 / sr;
    for (let h = 1; h <= maxHarmonics; h++) {
      let amp = harmAmps[h];
      const dm = Math.exp(-invSr * baseDecay * Math.pow(h, 0.65));
      const w = omega * h;
      const dc = Math.cos(w);
      const ds = Math.sin(w);
      const ph = harmPhases[h];
      let c = Math.cos(ph);
      let s = Math.sin(ph);
      for (let i = 0; i < totalFrames; i++) {
        acc[i] += amp * s;
        amp *= dm;
        const nextS = s * dc + c * ds;
        c = c * dc - s * ds;
        s = nextS;
      }
    }
  }

  const channels: 1 | 2 = region.channels === 2 ? 2 : 1;
  const left = new Int16Array(totalFrames);
  const right = channels === 2 ? new Int16Array(totalFrames) : null;

  const seed = hashString32(`${manifest.instrumentId}:${region.id}:${region.seq_position}`);
  let rng = (seed ^ 0x9e3779b9) | 0;
  const isBrassDrive = family === 'brass' && dynLevel > 0.5;
  const brassDrive = isBrassDrive ? 1.0 + (dynLevel - 0.5) * 2.4 : 1.0;
  const invBrassScale = isBrassDrive ? 1.0 / Math.max(1.0, brassDrive * 0.72) : 1.0;
  const atkSec = isPizz || family === 'harp' || family === 'keyboard' ? 0.0025 : 0.014;
  const invAtkSec = 1.0 / atkSec;
  const invSr = 1.0 / sr;
  const noiseGain = 0.04 + 0.06 * dynLevel;
  const noisePiOverDur = Math.PI / 0.038;
  const fadeOutStart = totalFrames - 256;
  const inv256 = 1.0 / 256.0;
  let noiseLp = 0;

  for (let i = 0; i < totalFrames; i++) {
    const t = i * invSr;
    let sig = acc[i] * invNorm;

    if (isBrassDrive) {
      sig = fastTanh(sig * brassDrive) * invBrassScale;
    }

    if (t < 0.038) {
      const nEnv = Math.sin(noisePiOverDur * t) * noiseGain;
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      const rawN = (rng >>> 0) / 4294967296 - 0.5;
      noiseLp = noiseLp * 0.65 + rawN * 0.35;
      sig += (rawN - noiseLp) * nEnv;
    }

    if (t < atkSec) {
      sig *= t * invAtkSec;
    }

    if (isTrem) {
      sig *= 0.78 + 0.22 * Math.sin(2 * Math.PI * 10.5 * t);
    }

    if (!isLooped && i > fadeOutStart) {
      sig *= (totalFrames - i) * inv256;
    }

    let vL = sig;
    if (vL > 0.99) vL = 0.99;
    else if (vL < -0.99) vL = -0.99;
    left[i] = Math.round(vL * 32767);

    if (right) {
      const vR = isLooped ? vL * 0.992 : vL * 0.985 + noiseLp * 0.015;
      const clampedR = vR > 0.99 ? 0.99 : vR < -0.99 ? -0.99 : vR;
      right[i] = Math.round(clampedR * 32767);
    }
  }

  return {
    sampleRate: sr,
    channels,
    frameCount: totalFrames,
    left,
    right,
    loopStart,
    loopEnd,
    preSkipTrimmed: true,
    dithered: false,
    isProcedural: true,
    byteLength: left.byteLength + (right ? right.byteLength : 0),
  };
}

function getCachedBuiltinProceduralZone(
  manifest: SfzInstrumentManifest,
  region: SfzRegion,
  sampleRate: number
): CompactInt16Sample {
  const key = `${manifest.instrumentId}:${region.id}:${sampleRate}`;
  const existing = BUILTIN_ZONE_CACHE.get(key);
  if (existing) {
    // Refresh LRU order
    BUILTIN_ZONE_CACHE.delete(key);
    BUILTIN_ZONE_CACHE.set(key, existing);
    return existing;
  }

  const sample = synthesizeBuiltinProceduralZoneFast(manifest, region);
  while (
    builtinZoneCacheBytes + sample.byteLength > MAX_BUILTIN_ZONE_CACHE_BYTES &&
    BUILTIN_ZONE_CACHE.size > 0
  ) {
    const oldestKey = BUILTIN_ZONE_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = BUILTIN_ZONE_CACHE.get(oldestKey);
    BUILTIN_ZONE_CACHE.delete(oldestKey);
    if (evicted) {
      builtinZoneCacheBytes = Math.max(0, builtinZoneCacheBytes - evicted.byteLength);
    }
  }
  BUILTIN_ZONE_CACHE.set(key, sample);
  builtinZoneCacheBytes += sample.byteLength;
  return sample;
}

export interface PreparedBuiltinZoneTransfer {
  regionId: string;
  sampleRate: number;
  frameCount: number;
  leftBuffer: ArrayBuffer;
  rightBuffer: ArrayBuffer | null;
  loopStart: number;
  loopEnd: number;
  preSkipTrimmed: boolean;
  dithered: boolean;
  isProcedural: boolean;
}

/**
 * Main-thread helper that prepares compact built-in procedural Int16 zones for
 * zero-synthesis Transferable transfer into `TenutoProcessor` [B3].
 */
export function prepareBuiltinInstrumentZonesForWorklet(
  instrumentId: string,
  sampleRate: number,
  midiNotes: Iterable<number>,
  alreadySentRegions?: Set<string>
): {
  manifest: SfzInstrumentManifest;
  zones: PreparedBuiltinZoneTransfer[];
  transferables: ArrayBuffer[];
} {
  const clean = instrumentId || 'string_ensemble_1';
  const manifest = getCachedBuiltinManifest(clean, sampleRate);
  const regions = manifest.regions;
  const neededRegionIndices = new Set<number>();

  for (const rawNote of midiNotes) {
    const note = clamp(Math.round(rawNote), 0, 127);
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (note < r.lokey || note > r.hikey) continue;
      if (alreadySentRegions && alreadySentRegions.has(r.id)) continue;
      neededRegionIndices.add(i);
    }
  }

  const zones: PreparedBuiltinZoneTransfer[] = [];
  const transferables: ArrayBuffer[] = [];
  for (const rIdx of neededRegionIndices) {
    const r = regions[rIdx];
    const sample = getCachedBuiltinProceduralZone(manifest, r, sampleRate);
    // Copy Int16Array buffers so transferring does not neuter main-thread BUILTIN_ZONE_CACHE entries
    const leftCopy = sample.left.slice();
    const leftBuffer = leftCopy.buffer;
    transferables.push(leftBuffer);
    let rightBuffer: ArrayBuffer | null = null;
    if (sample.right) {
      const rightCopy = sample.right.slice();
      rightBuffer = rightCopy.buffer;
      transferables.push(rightBuffer);
    }
    zones.push({
      regionId: r.id,
      sampleRate: sample.sampleRate,
      frameCount: sample.frameCount,
      leftBuffer,
      rightBuffer,
      loopStart: sample.loopStart,
      loopEnd: sample.loopEnd,
      preSkipTrimmed: sample.preSkipTrimmed,
      dithered: sample.dithered,
      isProcedural: sample.isProcedural,
    });
    if (alreadySentRegions) {
      alreadySentRegions.add(r.id);
    }
  }

  return { manifest, zones, transferables };
}

function getCachedStageStripConfigs(
  seatingPreset: SeatingPreset,
  sampleRate: number
): readonly CachedSectionStripConfig[] {
  const key = `${seatingPreset}:${sampleRate}`;
  const existing = STAGE_STRIP_CONFIG_CACHE.get(key);
  if (existing) return existing;

  const configs: CachedSectionStripConfig[] = new Array(ORCHESTRAL_SECTION_IDS.length);
  for (let s = 0; s < ORCHESTRAL_SECTION_IDS.length; s++) {
    const secId = ORCHESTRAL_SECTION_IDS[s];
    const spec = getSectionStageSpec(secId, seatingPreset);
    const ism = computeSectionIsmReflections(spec.pos, sampleRate);
    const dr = computeDirectReverbScaling(ism.directDistanceM, spec.diffuseSendBias);
    const angle = (ism.directPan + 1.0) * Math.PI * 0.25;
    const t0 = ism.primaryTaps[0];
    const t1 = ism.primaryTaps[1];
    const t2 = ism.primaryTaps[2];
    const t3 = ism.primaryTaps[3];
    configs[s] = {
      directGain: dr.directGain,
      directPanL: Math.cos(angle),
      directPanR: Math.sin(angle),
      erSendGain: dr.earlyReflectionSend,
      lateSendGain: dr.lateReverbSend,
      directAirFilter: ism.directAirFilter,
      ismAirFilter: t1.airFilter,
      tapDelayL0: t0.delaySamplesL,
      tapDelayL1: t1.delaySamplesL,
      tapDelayL2: t2.delaySamplesL,
      tapDelayL3: t3.delaySamplesL,
      tapDelayR0: t0.delaySamplesR,
      tapDelayR1: t1.delaySamplesR,
      tapDelayR2: t2.delaySamplesR,
      tapDelayR3: t3.delaySamplesR,
      tapGainL0: t0.gainL,
      tapGainL1: t1.gainL,
      tapGainL2: t2.gainL,
      tapGainL3: t3.gainL,
      tapGainR0: t0.gainR,
      tapGainR1: t1.gainR,
      tapGainR2: t2.gainR,
      tapGainR3: t3.gainR,
    };
  }

  if (STAGE_STRIP_CONFIG_CACHE.size >= MAX_STAGE_STRIP_CACHE_ENTRIES) {
    const oldest = STAGE_STRIP_CONFIG_CACHE.keys().next().value;
    if (oldest !== undefined) STAGE_STRIP_CONFIG_CACHE.delete(oldest);
  }
  STAGE_STRIP_CONFIG_CACHE.set(key, configs);
  return configs;
}

export function detectDefaultMaxVoices(): number {
  if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
    if (/Electron/i.test(navigator.userAgent)) {
      return DEFAULT_ELECTRON_MAX_VOICES;
    }
  }
  return DEFAULT_WEB_MAX_VOICES;
}

export function getSectionIndex(sectionId: OrchestralSectionId | string): number {
  const idx = SECTION_INDEX_MAP[sectionId];
  return idx !== undefined ? idx : 2; // fallback 'viola' center stage
}

export function packCommandFlags(
  familyCode: number,
  muteCode: number,
  bowCode: number,
  vibModeCode: number,
  flutterTongue: boolean,
  role: number,
  curveCode: number,
  exprFastDrop: boolean
): number {
  return (
    (familyCode & 0x7) |
    ((muteCode & 0x7) << 3) |
    ((bowCode & 0x7) << 6) |
    ((vibModeCode & 0x3) << 9) |
    ((flutterTongue ? 1 : 0) << 11) |
    ((role & 0x7) << 12) |
    ((curveCode & 0xf) << 15) |
    ((exprFastDrop ? 1 : 0) << 19)
  );
}

export function encodeNoteOnToFlatBuffer(
  buf: Float64Array,
  cmdIndex: number,
  targetSample: number,
  trackSlot: number,
  sectionIdx: number,
  instrumentIdx: number,
  midiNote: number,
  velocity: number,
  durationSec: number,
  packedFlags: number,
  dynD: number,
  endDynD: number,
  exprE: number,
  endExprE: number,
  vibCc21: number,
  pan: number,
  gainScale: number,
  artPlan?: ArticulationPlan | null
): void {
  const o = cmdIndex * ORCHESTRA_CMD_STRIDE;
  buf[o] = CoreCommandOpcode.NoteOn;
  buf[o + 1] = targetSample;
  buf[o + 2] = trackSlot;
  buf[o + 3] = sectionIdx;
  buf[o + 4] = instrumentIdx;
  buf[o + 5] = midiNote;
  buf[o + 6] = velocity;
  buf[o + 7] = durationSec;
  buf[o + 8] = packedFlags;
  buf[o + 9] = dynD;
  buf[o + 10] = endDynD;
  buf[o + 11] = exprE;
  buf[o + 12] = endExprE;
  buf[o + 13] = artPlan ? artPlan.vibratoCc21Default : vibCc21;
  buf[o + 14] = pan;
  buf[o + 15] = gainScale;

  if (artPlan) {
    const borrowed = clamp(Math.round(artPlan.borrowedMidi), 0, 127);
    const rrSemiBiased = clamp(Math.round(artPlan.rrSemitoneOffset) + 16, 0, 31);
    const artFlags =
      1 |
      ((artPlan.familyCode & 0x7) << 1) |
      ((artPlan.hasLegatoNext ? 1 : 0) << 4) |
      ((artPlan.isSamePitchRebow ? 1 : 0) << 5) |
      ((artPlan.overlayKind & 0x7) << 6) |
      ((artPlan.rrSlot & 0x3) << 9) |
      ((artPlan.vibratoEnabled ? 1 : 0) << 11) |
      ((artPlan.fpDropManagedExternally ? 1 : 0) << 12) |
      ((borrowed & 0x7f) << 13) |
      ((rrSemiBiased & 0x1f) << 20) |
      ((artPlan.isLegatoTarget ? 1 : 0) << 25) |
      ((artPlan.isEnsembleSection ? 1 : 0) << 26);

    buf[o + 16] = artFlags;
    buf[o + 17] = artPlan.sampleOffsetSec;
    buf[o + 18] = artPlan.legatoInCrossfadeSec;
    buf[o + 19] = artPlan.legatoOutCrossfadeSec;
    buf[o + 20] = artPlan.rebowDipSec;
    buf[o + 21] = artPlan.rebowDipGain;
    buf[o + 22] = artPlan.portamentoGlideSec;
    buf[o + 23] = artPlan.portamentoStartSemitones;
    buf[o + 24] = artPlan.overlayDurSec;
    buf[o + 25] = artPlan.overlayGain;
    buf[o + 26] = artPlan.fpDropSec;
    buf[o + 27] = artPlan.fpSustainFloor;
    buf[o + 28] = artPlan.rrFormantTiltDb;
    buf[o + 29] = artPlan.rrTiltPivotHz;
    buf[o + 30] = artPlan.rrFormantShiftRatio;
    buf[o + 31] = artPlan.vibratoDelaySec;
    buf[o + 32] = artPlan.vibratoRampSec;
    buf[o + 33] = artPlan.vibratoRateHz;
    buf[o + 34] = artPlan.vibratoInitPhase;
    buf[o + 35] = artPlan.vibratoMaxFmCents;
    buf[o + 36] = artPlan.vibratoMaxAmDepth;
    buf[o + 37] = artPlan.vibratoMaxFormantShift;
    buf[o + 38] = artPlan.combinedPitchRatio;
    buf[o + 39] = artPlan.combinedGainScalar;
  } else {
    buf[o + 16] = 0;
  }
}

export function encodeNoteOffToFlatBuffer(
  buf: Float64Array,
  cmdIndex: number,
  targetSample: number,
  trackSlot: number,
  midiNote: number
): void {
  const o = cmdIndex * ORCHESTRA_CMD_STRIDE;
  buf[o] = CoreCommandOpcode.NoteOff;
  buf[o + 1] = targetSample;
  buf[o + 2] = trackSlot;
  buf[o + 5] = midiNote;
}

export function encodeCcToFlatBuffer(
  buf: Float64Array,
  cmdIndex: number,
  targetSample: number,
  trackSlot: number,
  ccNumber: number,
  value01: number
): void {
  const o = cmdIndex * ORCHESTRA_CMD_STRIDE;
  buf[o] = CoreCommandOpcode.ControlChange;
  buf[o + 1] = targetSample;
  buf[o + 2] = trackSlot;
  buf[o + 5] = ccNumber;
  buf[o + 6] = value01;
}

export function encodeAllNotesOffToFlatBuffer(
  buf: Float64Array,
  cmdIndex: number,
  targetSample: number
): void {
  const o = cmdIndex * ORCHESTRA_CMD_STRIDE;
  buf[o] = CoreCommandOpcode.AllNotesOff;
  buf[o + 1] = targetSample;
}

export function resolveVoicePriorityRole(
  section: OrchestralSectionId,
  midiNote: number,
  isSolo: boolean = false,
  divisiVoiceIndex: number = 0,
  divisiCount: number = 1
): VoicePriorityRole {
  if (isSolo) return VoicePriorityRole.Solo;
  if (
    section === 'contrabass' ||
    section === 'tuba' ||
    section === 'contrabassoon' ||
    (midiNote <= 43 && section === 'cello')
  ) {
    return VoicePriorityRole.Bass;
  }
  if (
    section === 'violin_1' ||
    section === 'flute' ||
    section === 'piccolo' ||
    section === 'oboe' ||
    section === 'trumpet' ||
    section === 'choir_soprano' ||
    (divisiCount > 1 && divisiVoiceIndex === divisiCount - 1)
  ) {
    return VoicePriorityRole.Melody;
  }
  if (section === 'timpani' || section === 'percussion' || section === 'mallet_percussion') {
    return VoicePriorityRole.Percussion;
  }
  return VoicePriorityRole.Inner;
}

// ---------------------------------------------------------------------------
// Public Options, Commands & Telemetry Interfaces
// ---------------------------------------------------------------------------

export interface OrchestralEngineCoreOptions {
  sampleRate?: number;
  maxVoices?: number;
  seatingPreset?: SeatingPreset | string;
  enableTrueStereoIr?: boolean;
  irDurationSec?: number;
  hallParams?: ConcertHallParams;
  sampleCache?: OpfsSampleCache;
  /** When true (AudioWorklet RT thread), control-plane NoteOn NEVER synchronously synthesizes cold zones [B3]. */
  realtimeThread?: boolean;
}

export interface CoreNoteOnCommand {
  targetSample: number;
  instrumentId: string;
  trackSlot: number;
  sectionId: OrchestralSectionId;
  midiNote: number;
  velocity: number; // 0..127
  durationSec: number;
  family: OrchestralFamily;
  mute?: MuteType;
  bowTechnique?: BowTechnique;
  vibratoMode?: 'auto' | 'vib' | 'non_vib';
  flutterTongue?: boolean;
  flutterRateHz?: number;
  dynamicsD: number; // 0..1 (start CC1)
  endDynamicsD?: number; // 0..1 (end CC1)
  expressionE: number; // 0..1 (start CC11; 0.0 -> exact -inf dB .niente)
  endExpressionE?: number; // 0..1 (end CC11)
  vibratoCc21?: number; // 0..1
  curveType?: DynamicCurveType;
  isSolo?: boolean;
  priorityRole?: VoicePriorityRole;
  articulationPlan?: ArticulationPlan;
  pan?: number; // -1..+1
  gainScale?: number;
  exprFastDrop?: boolean;
  seed?: number;
}

export interface CoreEngineStats {
  activeLogicalVoices: number;
  activeStealFadeVoices: number;
  maxLogicalVoices: number;
  totalStolenVoices: number;
  currentSample: number;
  queuedEvents: number;
  loadedSfzZones: number;
  loadedSfzBytes: number;
  lastQuantumMs: number;
  zoneMissCount?: number;
}

// ---------------------------------------------------------------------------
// Internal Pre-Allocated Structures (SoA Voice Pool, Min-Heap Queue, Stage Strips)
// ---------------------------------------------------------------------------

interface SectionStageStrip {
  sectionId: OrchestralSectionId;
  inL: Float32Array;
  inR: Float32Array;
  directGain: number;
  directPanL: number;
  directPanR: number;
  erSendGain: number;
  lateSendGain: number;
  directAirFilter: StereoBiquadFilter;
  ismDelayRing: InlineStereoDelayRing;
  tapDelayL: Int32Array;
  tapDelayR: Int32Array;
  tapGainL: Float32Array;
  tapGainR: Float32Array;
  maxTapDelay: number;
  ismAirFilter: StereoBiquadFilter;
  hasTailEnergy: boolean;
  tailCountdownFrames: number;
}

/**
 * Zero-allocation binary min-heap for sample-accurate event dispatch [V6.3].
 */
class ScheduledCoreEventQueue {
  public readonly capacity: number;
  public size: number = 0;
  private seqCounter: number = 0;

  public readonly targetSample: Float64Array;
  public readonly seq: Uint32Array;
  public readonly opcode: Uint8Array;
  public readonly trackSlot: Int16Array;
  public readonly sectionIdx: Uint8Array;
  public readonly instIdx: Int16Array;
  public readonly midiOrCc: Int16Array;
  public readonly velOrVal: Float32Array;
  public readonly durSec: Float32Array;
  public readonly flags: Int32Array;
  public readonly dynD: Float32Array;
  public readonly endDynD: Float32Array;
  public readonly exprE: Float32Array;
  public readonly endExprE: Float32Array;
  public readonly vibCc21: Float32Array;
  public readonly pan: Float32Array;
  public readonly gainScale: Float32Array;
  public readonly seed: Int32Array;
  public readonly noteToken: Int32Array;
  public readonly hasFlatArt: Uint8Array;
  public readonly artFlat: Float64Array;
  public readonly vibCurves: Array<Float32Array | null>;
  public readonly artPlans: Array<ArticulationPlan | null>;

  constructor(capacity: number = MAX_SCHEDULED_EVENTS) {
    this.capacity = capacity;
    this.targetSample = new Float64Array(capacity);
    this.seq = new Uint32Array(capacity);
    this.opcode = new Uint8Array(capacity);
    this.trackSlot = new Int16Array(capacity);
    this.sectionIdx = new Uint8Array(capacity);
    this.instIdx = new Int16Array(capacity);
    this.midiOrCc = new Int16Array(capacity);
    this.velOrVal = new Float32Array(capacity);
    this.durSec = new Float32Array(capacity);
    this.flags = new Int32Array(capacity);
    this.dynD = new Float32Array(capacity);
    this.endDynD = new Float32Array(capacity);
    this.exprE = new Float32Array(capacity);
    this.endExprE = new Float32Array(capacity);
    this.vibCc21 = new Float32Array(capacity);
    this.pan = new Float32Array(capacity);
    this.gainScale = new Float32Array(capacity);
    this.seed = new Int32Array(capacity);
    this.noteToken = new Int32Array(capacity);
    this.hasFlatArt = new Uint8Array(capacity);
    this.artFlat = new Float64Array(capacity * ORCHESTRA_ART_FLAT_SLOTS);
    this.vibCurves = new Array<Float32Array | null>(capacity).fill(null);
    this.artPlans = new Array<ArticulationPlan | null>(capacity).fill(null);
  }

  public clear(): void {
    this.size = 0;
    this.seqCounter = 0;
    this.hasFlatArt.fill(0);
    this.vibCurves.fill(null);
    this.artPlans.fill(null);
  }

  public peekTargetSample(): number {
    return this.size > 0 ? this.targetSample[0] : Infinity;
  }

  public push(
    targetSample: number,
    opcode: number,
    trackSlot: number,
    sectionIdx: number,
    instIdx: number,
    midiOrCc: number,
    velOrVal: number,
    durSec: number,
    flags: number,
    dynD: number,
    endDynD: number,
    exprE: number,
    endExprE: number,
    vibCc21: number,
    pan: number,
    gainScale: number,
    seed: number,
    artPlan: ArticulationPlan | null,
    noteToken: number = 0,
    flatArtSrc: Float64Array | null = null,
    flatArtSrcOffset: number = 0,
    vibCurve: Float32Array | null = null
  ): boolean {
    if (this.size >= this.capacity) return false;
    let i = this.size++;
    const seq = ++this.seqCounter;

    this.targetSample[i] = targetSample;
    this.seq[i] = seq;
    this.opcode[i] = opcode;
    this.trackSlot[i] = trackSlot;
    this.sectionIdx[i] = sectionIdx;
    this.instIdx[i] = instIdx;
    this.midiOrCc[i] = midiOrCc;
    this.velOrVal[i] = velOrVal;
    this.durSec[i] = durSec;
    this.flags[i] = flags;
    this.dynD[i] = dynD;
    this.endDynD[i] = endDynD;
    this.exprE[i] = exprE;
    this.endExprE[i] = endExprE;
    this.vibCc21[i] = vibCc21;
    this.pan[i] = pan;
    this.gainScale[i] = gainScale;
    this.seed[i] = seed;
    this.noteToken[i] = noteToken;
    this.artPlans[i] = artPlan;
    this.vibCurves[i] = vibCurve;

    if (flatArtSrc !== null && (flatArtSrc[flatArtSrcOffset] & 1) === 1) {
      this.hasFlatArt[i] = 1;
      const dstOff = i * ORCHESTRA_ART_FLAT_SLOTS;
      for (let k = 0; k < ORCHESTRA_ART_FLAT_SLOTS; k++) {
        this.artFlat[dstOff + k] = flatArtSrc[flatArtSrcOffset + k];
      }
    } else {
      this.hasFlatArt[i] = 0;
    }

    // Sift up
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.isLess(i, p)) {
        this.swap(i, p);
        i = p;
      } else {
        break;
      }
    }
    return true;
  }

  /**
   * Zero-HeapNumber flat-buffer push reading float64 fields directly from `buf` [B3/MGC-02].
   */
  public pushNoteOnFromFlat(
    targetSample: number,
    buf: Float64Array,
    o: number,
    trackSlot: number,
    sectionIdx: number,
    instIdx: number,
    midiNote: number,
    velocity: number,
    durSec: number,
    flags: number,
    seed: number,
    noteToken: number,
    vibCurve: Float32Array | null
  ): boolean {
    if (this.size >= this.capacity) return false;
    let i = this.size++;
    const seq = ++this.seqCounter;

    const dynD = clamp(buf[o + 9], 0.0, 1.0);
    const endDynD = clamp(buf[o + 10], 0.0, 1.0);
    const exprE = clamp(buf[o + 11], 0.0, 1.0);
    const endExprE = clamp(buf[o + 12], 0.0, 1.0);
    const vibCc21 = clamp(buf[o + 13], 0.0, 1.0);
    const pan = clamp(buf[o + 14], -1.0, 1.0);
    const gainScale = clamp(buf[o + 15], 0.0, 4.0);

    this.targetSample[i] = targetSample;
    this.seq[i] = seq;
    this.opcode[i] = CoreCommandOpcode.NoteOn;
    this.trackSlot[i] = trackSlot;
    this.sectionIdx[i] = sectionIdx;
    this.instIdx[i] = instIdx;
    this.midiOrCc[i] = midiNote;
    this.velOrVal[i] = velocity;
    this.durSec[i] = durSec;
    this.flags[i] = flags;
    this.dynD[i] = dynD;
    this.endDynD[i] = endDynD;
    this.exprE[i] = exprE;
    this.endExprE[i] = endExprE;
    this.vibCc21[i] = vibCc21;
    this.pan[i] = pan;
    this.gainScale[i] = gainScale;
    this.seed[i] = seed;
    this.noteToken[i] = noteToken;
    this.artPlans[i] = null;
    this.vibCurves[i] = vibCurve;

    const flatArtOff = o + 16;
    if ((buf[flatArtOff] & 1) === 1) {
      this.hasFlatArt[i] = 1;
      const dstOff = i * ORCHESTRA_ART_FLAT_SLOTS;
      for (let k = 0; k < ORCHESTRA_ART_FLAT_SLOTS; k++) {
        this.artFlat[dstOff + k] = buf[flatArtOff + k];
      }
    } else {
      this.hasFlatArt[i] = 0;
    }

    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.isLess(i, p)) {
        this.swap(i, p);
        i = p;
      } else {
        break;
      }
    }
    return true;
  }

  public pushNoteOffFast(
    targetSample: number,
    trackSlot: number,
    sectionIdx: number,
    instIdx: number,
    midiNote: number,
    noteToken: number
  ): boolean {
    if (this.size >= this.capacity) return false;
    let i = this.size++;
    const seq = ++this.seqCounter;

    this.targetSample[i] = targetSample;
    this.seq[i] = seq;
    this.opcode[i] = CoreCommandOpcode.NoteOff;
    this.trackSlot[i] = trackSlot;
    this.sectionIdx[i] = sectionIdx;
    this.instIdx[i] = instIdx;
    this.midiOrCc[i] = midiNote;
    this.velOrVal[i] = 0;
    this.durSec[i] = 0;
    this.flags[i] = 0;
    this.dynD[i] = 0;
    this.endDynD[i] = 0;
    this.exprE[i] = 0;
    this.endExprE[i] = 0;
    this.vibCc21[i] = 0;
    this.pan[i] = 0;
    this.gainScale[i] = 0;
    this.seed[i] = 0;
    this.noteToken[i] = noteToken;
    this.artPlans[i] = null;
    this.vibCurves[i] = null;
    this.hasFlatArt[i] = 0;

    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.isLess(i, p)) {
        this.swap(i, p);
        i = p;
      } else {
        break;
      }
    }
    return true;
  }

  public popTop(): void {
    if (this.size <= 0) return;
    const last = --this.size;
    if (last === 0) {
      this.artPlans[0] = null;
      this.vibCurves[0] = null;
      this.hasFlatArt[0] = 0;
      return;
    }
    this.copySlot(last, 0);
    this.artPlans[last] = null;
    this.vibCurves[last] = null;
    this.hasFlatArt[last] = 0;

    // Sift down
    let i = 0;
    const n = this.size;
    while (true) {
      const left = (i << 1) + 1;
      if (left >= n) break;
      const right = left + 1;
      let smallest = left;
      if (right < n && this.isLess(right, left)) {
        smallest = right;
      }
      if (this.isLess(smallest, i)) {
        this.swap(i, smallest);
        i = smallest;
      } else {
        break;
      }
    }
  }

  private isLess(a: number, b: number): boolean {
    const ta = this.targetSample[a];
    const tb = this.targetSample[b];
    if (ta !== tb) return ta < tb;
    return this.seq[a] < this.seq[b];
  }

  private copySlot(src: number, dst: number): void {
    this.targetSample[dst] = this.targetSample[src];
    this.seq[dst] = this.seq[src];
    this.opcode[dst] = this.opcode[src];
    this.trackSlot[dst] = this.trackSlot[src];
    this.sectionIdx[dst] = this.sectionIdx[src];
    this.instIdx[dst] = this.instIdx[src];
    this.midiOrCc[dst] = this.midiOrCc[src];
    this.velOrVal[dst] = this.velOrVal[src];
    this.durSec[dst] = this.durSec[src];
    this.flags[dst] = this.flags[src];
    this.dynD[dst] = this.dynD[src];
    this.endDynD[dst] = this.endDynD[src];
    this.exprE[dst] = this.exprE[src];
    this.endExprE[dst] = this.endExprE[src];
    this.vibCc21[dst] = this.vibCc21[src];
    this.pan[dst] = this.pan[src];
    this.gainScale[dst] = this.gainScale[src];
    this.seed[dst] = this.seed[src];
    this.noteToken[dst] = this.noteToken[src];
    this.hasFlatArt[dst] = this.hasFlatArt[src];
    if (this.hasFlatArt[src] === 1) {
      const sOff = src * ORCHESTRA_ART_FLAT_SLOTS;
      const dOff = dst * ORCHESTRA_ART_FLAT_SLOTS;
      for (let k = 0; k < ORCHESTRA_ART_FLAT_SLOTS; k++) {
        this.artFlat[dOff + k] = this.artFlat[sOff + k];
      }
    }
    this.vibCurves[dst] = this.vibCurves[src];
    this.artPlans[dst] = this.artPlans[src];
  }

  private swap(a: number, b: number): void {
    const ts = this.targetSample[a];
    this.targetSample[a] = this.targetSample[b];
    this.targetSample[b] = ts;

    const sq = this.seq[a];
    this.seq[a] = this.seq[b];
    this.seq[b] = sq;

    const op = this.opcode[a];
    this.opcode[a] = this.opcode[b];
    this.opcode[b] = op;

    const tr = this.trackSlot[a];
    this.trackSlot[a] = this.trackSlot[b];
    this.trackSlot[b] = tr;

    const sc = this.sectionIdx[a];
    this.sectionIdx[a] = this.sectionIdx[b];
    this.sectionIdx[b] = sc;

    const ii = this.instIdx[a];
    this.instIdx[a] = this.instIdx[b];
    this.instIdx[b] = ii;

    const mc = this.midiOrCc[a];
    this.midiOrCc[a] = this.midiOrCc[b];
    this.midiOrCc[b] = mc;

    const vv = this.velOrVal[a];
    this.velOrVal[a] = this.velOrVal[b];
    this.velOrVal[b] = vv;

    const ds = this.durSec[a];
    this.durSec[a] = this.durSec[b];
    this.durSec[b] = ds;

    const fl = this.flags[a];
    this.flags[a] = this.flags[b];
    this.flags[b] = fl;

    const dd = this.dynD[a];
    this.dynD[a] = this.dynD[b];
    this.dynD[b] = dd;

    const edd = this.endDynD[a];
    this.endDynD[a] = this.endDynD[b];
    this.endDynD[b] = edd;

    const ee = this.exprE[a];
    this.exprE[a] = this.exprE[b];
    this.exprE[b] = ee;

    const eee = this.endExprE[a];
    this.endExprE[a] = this.endExprE[b];
    this.endExprE[b] = eee;

    const vb = this.vibCc21[a];
    this.vibCc21[a] = this.vibCc21[b];
    this.vibCc21[b] = vb;

    const pn = this.pan[a];
    this.pan[a] = this.pan[b];
    this.pan[b] = pn;

    const gs = this.gainScale[a];
    this.gainScale[a] = this.gainScale[b];
    this.gainScale[b] = gs;

    const sd = this.seed[a];
    this.seed[a] = this.seed[b];
    this.seed[b] = sd;

    const nt = this.noteToken[a];
    this.noteToken[a] = this.noteToken[b];
    this.noteToken[b] = nt;

    const hfa = this.hasFlatArt[a];
    const hfb = this.hasFlatArt[b];
    this.hasFlatArt[a] = hfb;
    this.hasFlatArt[b] = hfa;
    if (hfa === 1 || hfb === 1) {
      const aOff = a * ORCHESTRA_ART_FLAT_SLOTS;
      const bOff = b * ORCHESTRA_ART_FLAT_SLOTS;
      for (let k = 0; k < ORCHESTRA_ART_FLAT_SLOTS; k++) {
        const tmp = this.artFlat[aOff + k];
        this.artFlat[aOff + k] = this.artFlat[bOff + k];
        this.artFlat[bOff + k] = tmp;
      }
    }

    const vc = this.vibCurves[a];
    this.vibCurves[a] = this.vibCurves[b];
    this.vibCurves[b] = vc;

    const ap = this.artPlans[a];
    this.artPlans[a] = this.artPlans[b];
    this.artPlans[b] = ap;
  }
}

// ---------------------------------------------------------------------------
// Main Engine Class: OrchestralEngineCore
// ---------------------------------------------------------------------------

export class OrchestralEngineCore {
  public readonly sampleRate: number;
  public readonly maxLogicalVoices: number;
  public readonly totalSlots: number;

  private readonly sfzCache: OpfsSampleCache;
  private readonly sfzEngine: SfzSampleEngine;
  private readonly articulationEngine: PerformanceArticulationEngine;
  private readonly hallProcessor: ConcertHallStageProcessor;
  private readonly eventQueue: ScheduledCoreEventQueue;

  private seatingPreset: SeatingPreset;
  private hallParams: ConcertHallParams;
  private readonly realtimeThread: boolean;
  private currentSample: number = 0;
  private nextVoiceHandle: number = 1;
  private nextNoteToken: number = 1;
  private totalStolenVoices: number = 0;
  private zoneMissCount: number = 0;
  private lastQuantumMs: number = 0;

  private readonly stealFadeSamples: number;
  private readonly attackGuardSamples: number;

  // Dense integer -> instrumentId / cached preset / sample-ref / zero-alloc hydration bitmaps [B1/B3]
  private readonly instrumentIdList: string[] = [];
  private readonly instrumentPresetList: Array<OrchestralInstrumentPreset | null> = [];
  private readonly instrumentManifestList: Array<SfzInstrumentManifest | null> = [];
  private readonly instNoteSampleRef: Array<Array<CompactInt16Sample | null>> = [];
  private readonly hydratedMidiMask: Uint8Array[] = [];
  private readonly loadedRegionMask: Array<Uint8Array | null> = [];
  private readonly sfzInstToCoreInst: Int32Array = new Int32Array(128).fill(-1);
  private readonly instrumentIdToIdx: Map<string, number> = new Map();

  // Per-track live CC overrides (up to 64 tracks)
  private readonly trackCc1: Float32Array = new Float32Array(64).fill(-1);
  private readonly trackCc11: Float32Array = new Float32Array(64).fill(-1);
  private readonly trackCc21: Float32Array = new Float32Array(64).fill(-1);

  // Pre-allocated SoA Voice Pool
  private readonly freeStack: Int32Array;
  private freeTop: number;
  private activeLogicalCount: number = 0;
  private activeStealFadeCount: number = 0;

  private readonly vState: Uint8Array;
  private readonly vHandle: Int32Array;
  private readonly vNoteToken: Int32Array;
  private readonly vBirthSample: Float64Array;
  private readonly vDurSamples: Float64Array;
  private readonly vRole: Uint8Array;
  private readonly vRmsSmoothed: Float32Array;
  private readonly vStealTotal: Int32Array;
  private readonly vStealRem: Int32Array;

  private readonly vTrackSlot: Int16Array;
  private readonly vSectionIdx: Uint8Array;
  private readonly vMidiNote: Int16Array;
  private readonly vVelocity: Uint8Array;
  private readonly vDynStart: Float32Array;
  private readonly vDynEnd: Float32Array;
  private readonly vExprStart: Float32Array;
  private readonly vExprEnd: Float32Array;
  private readonly vVibCc21: Float32Array;
  private readonly vVibCc21Override: Uint8Array;
  private readonly vCurveCode: Uint8Array;
  private readonly vExprFastDrop: Uint8Array;
  private readonly vSeed: Int32Array;
  private readonly vPanL: Float32Array;
  private readonly vPanR: Float32Array;
  private readonly vBaseGain: Float32Array;
  private readonly vIsStereoSource: Uint8Array;

  private readonly vSfzVoiceIds: Int32Array;
  private readonly vSfzLayerCount: Uint8Array;
  private readonly vArtSlot: Int32Array;
  private readonly vDynStates: OrchestralDynamicsVoiceState[];
  private readonly vDynConfigs: OrchestralDynamicsVoiceConfig[];

  // Per-section LTI Stage Strips (28 sections)
  private readonly sectionStrips: SectionStageStrip[];
  private readonly activeSectionCount: number;

  // Pre-allocated 128-frame scratch buses (ZERO allocations in renderBlock)
  private readonly voiceBufL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly voiceBufR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly directBusL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly directBusR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly sectionIsmBusL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly sectionIsmBusR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly erSendBusL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly erSendBusR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly lateSendBusL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly lateSendBusR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly hallOutL: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly hallOutR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);

  // Reusable scratch structs (ZERO per-block / per-note object allocations)
  private readonly artBlockOut: ArticulationBlockOut = {
    gainStart: 1.0,
    gainEnd: 1.0,
    pitchRatioStart: 1.0,
    pitchRatioEnd: 1.0,
    formantScaleStart: 1.0,
    formantScaleEnd: 1.0,
    overlayActive: false,
    rrTiltActive: false,
    finished: false,
  };
  private readonly dynCtrlFrame: OrchestralControlFrame = {
    dynamics: 0.6,
    expression: 1.0,
    vibrato: 0.0,
    expressionFastDrop: false,
    formantScale: 1.0,
  };
  private readonly sfzNoteOnScratch: SfzNoteOnOptions = {
    sampleOffset: 0,
    pitchShiftCents: 0,
    gainScale: 1.0,
    panOffset: 0,
    cc1: 64,
    forceRrStep: undefined,
  };
  private readonly scratchArtPlan: ArticulationPlan = {
    eventIndex: 0,
    family: 'strings_bowed',
    familyCode: ArticulationFamilyCode.StringsBowed,
    isLegatoTarget: false,
    hasLegatoNext: false,
    sampleOffsetSec: 0,
    legatoInCrossfadeSec: 0,
    legatoOutCrossfadeSec: 0,
    plannedDurSec: 0.5,
    portamentoGlideSec: 0,
    portamentoStartSemitones: 0,
    isSamePitchRebow: false,
    rebowDipGain: 1.0,
    rebowDipSec: 0,
    overlayKind: OverlayKind.None,
    overlayGain: 0,
    overlayDurSec: 0,
    fpDropSec: 0.08,
    fpSustainFloor: 0.35,
    fpDropManagedExternally: false,
    rrSlot: 0,
    rrSemitoneOffset: 0,
    borrowedMidi: 60,
    rrPitchCompensationRatio: 1.0,
    rrFormantTiltDb: 0,
    rrTiltPivotHz: 1200,
    rrFormantShiftRatio: 1.0,
    humanTimingOffsetSec: 0,
    humanDetuneCents: 0,
    humanGainScalar: 1.0,
    deterministicSeed: 1,
    vibratoEnabled: false,
    vibratoDelaySec: 0.2,
    vibratoRampSec: 0.2,
    vibratoRateHz: 5.4,
    vibratoInitPhase: 0,
    vibratoMaxFmCents: 20,
    vibratoMaxAmDepth: 0.12,
    vibratoMaxFormantShift: 0.02,
    vibratoCc21Default: 0.45,
    vibratoCc21Points: null,
    isEnsembleSection: false,
    divisiCount: 1,
    divisiVoiceIndex: 0,
    divisiGainScalar: 1.0,
    divisiPanOffset: 0,
    divisiTimingOffsetSec: 0,
    divisiDetuneCents: 0,
    combinedPitchRatio: 1.0,
    combinedGainScalar: 1.0,
    plannedStartSec: 0,
    plannedPan: 0,
  };

  // Master 1st-order DC Blocker (unified R = 0.9985 [Convolver #10])
  private dcX1L: number = 0.0;
  private dcY1L: number = 0.0;
  private dcX1R: number = 0.0;
  private dcY1R: number = 0.0;

  constructor(options: OrchestralEngineCoreOptions = {}) {
    const sr = Math.max(8000, Number.isFinite(options.sampleRate ?? 48000) ? (options.sampleRate ?? 48000) : 48000);
    this.sampleRate = sr;

    const reqVoices = options.maxVoices ?? detectDefaultMaxVoices();
    this.maxLogicalVoices = Math.max(8, Math.min(HARD_MAX_LOGICAL_VOICES, Math.floor(reqVoices)));
    this.totalSlots = this.maxLogicalVoices + DECLICK_SHADOW_SLOTS;

    this.stealFadeSamples = Math.max(1, Math.round(STEAL_DECLICK_SEC * sr));
    this.attackGuardSamples = Math.max(1, Math.round(STEAL_ATTACK_GUARD_SEC * sr));

    this.seatingPreset = normalizeSeatingPreset(options.seatingPreset ?? 'american');
    this.realtimeThread = Boolean(options.realtimeThread);
    // Live AudioWorklet playback defaults enableTrueStereoIr to false to bypass pure-JS OLA FFT
    // on the audio thread; offline WAV export (realtimeThread === false) defaults to true.
    const defaultOla = !this.realtimeThread;
    const requestedOla =
      options.enableTrueStereoIr ?? options.hallParams?.enableTrueStereoIr ?? defaultOla;
    this.hallParams = {
      dryGain: options.hallParams?.dryGain ?? 0.88,
      erGain: options.hallParams?.erGain ?? 0.42,
      lateGain: options.hallParams?.lateGain ?? 0.34,
      decaySec: options.hallParams?.decaySec ?? 2.8,
      dampHz: options.hallParams?.dampHz ?? 5400,
      modDepth: options.hallParams?.modDepth ?? 0.3,
      enableTrueStereoIr: Boolean(requestedOla),
    };

    // Sub-engines: SfzSampleEngine strictly constructed with totalSlots * 4 [V-11] & 96 MiB zone budget [B1]
    this.sfzCache =
      options.sampleCache ??
      new OpfsSampleCache({
        packVersion: '1.0.0',
        useWorker: false,
      });
    this.sfzEngine = new SfzSampleEngine(this.sfzCache, {
      sampleRate: sr,
      maxVoices: this.totalSlots * MAX_SFZ_LAYERS_PER_VOICE,
      interpolation: 'hermite',
      loopXfadeMode: 'power',
      maxZoneBytes: 96 * 1024 * 1024,
    });
    this.sfzEngine.setZoneEvictedListener((instrumentId, _regionId, lokey, hikey, sfzInstIdx, regionIdx) => {
      const coreInstIdx =
        sfzInstIdx >= 0 && sfzInstIdx < this.sfzInstToCoreInst.length && this.sfzInstToCoreInst[sfzInstIdx] >= 0
          ? this.sfzInstToCoreInst[sfzInstIdx]
          : (this.instrumentIdToIdx.get(instrumentId) ?? -1);
      if (coreInstIdx < 0) return;
      const regMask = this.loadedRegionMask[coreInstIdx];
      if (regMask && regionIdx >= 0 && regionIdx < regMask.length) {
        regMask[regionIdx] = 0;
      }
      const midiMask = this.hydratedMidiMask[coreInstIdx];
      const noteRefs = this.instNoteSampleRef[coreInstIdx];
      const lo = clamp(lokey | 0, 0, 127);
      const hi = clamp(hikey | 0, 0, 127);
      for (let m = lo; m <= hi; m++) {
        if (midiMask) midiMask[m] = 0;
        if (noteRefs) noteRefs[m] = null;
      }
    });
    this.articulationEngine = new PerformanceArticulationEngine(this.totalSlots);
    this.hallProcessor = new ConcertHallStageProcessor({
      sampleRate: sr,
      partitionSize: ENGINE_QUANTUM_FRAMES,
      irDurationSec: options.irDurationSec ?? 0.085,
      normalize: false,
      maxBlockFrames: ENGINE_QUANTUM_FRAMES,
    });
    this.eventQueue = new ScheduledCoreEventQueue(MAX_SCHEDULED_EVENTS);

    // Pre-allocate SoA Voice Pool
    const n = this.totalSlots;
    this.freeStack = new Int32Array(n);
    this.freeTop = n;
    for (let i = 0; i < n; i++) {
      this.freeStack[i] = n - 1 - i;
    }

    this.vState = new Uint8Array(n);
    this.vHandle = new Int32Array(n);
    this.vNoteToken = new Int32Array(n);
    this.vBirthSample = new Float64Array(n);
    this.vDurSamples = new Float64Array(n);
    this.vRole = new Uint8Array(n);
    this.vRmsSmoothed = new Float32Array(n);
    this.vStealTotal = new Int32Array(n);
    this.vStealRem = new Int32Array(n);

    this.vTrackSlot = new Int16Array(n);
    this.vSectionIdx = new Uint8Array(n);
    this.vMidiNote = new Int16Array(n);
    this.vVelocity = new Uint8Array(n);
    this.vDynStart = new Float32Array(n);
    this.vDynEnd = new Float32Array(n);
    this.vExprStart = new Float32Array(n);
    this.vExprEnd = new Float32Array(n);
    this.vVibCc21 = new Float32Array(n);
    this.vVibCc21Override = new Uint8Array(n);
    this.vCurveCode = new Uint8Array(n);
    this.vExprFastDrop = new Uint8Array(n);
    this.vSeed = new Int32Array(n);
    this.vPanL = new Float32Array(n);
    this.vPanR = new Float32Array(n);
    this.vBaseGain = new Float32Array(n);
    this.vIsStereoSource = new Uint8Array(n);

    this.vSfzVoiceIds = new Int32Array(n * MAX_SFZ_LAYERS_PER_VOICE);
    this.vSfzLayerCount = new Uint8Array(n);
    this.vArtSlot = new Int32Array(n).fill(-1);

    this.vDynStates = new Array<OrchestralDynamicsVoiceState>(n);
    this.vDynConfigs = new Array<OrchestralDynamicsVoiceConfig>(n);
    for (let i = 0; i < n; i++) {
      this.vDynStates[i] = createOrchestralDynamicsVoiceState(sr, 0x57210001 + i);
      this.vDynConfigs[i] = {
        family: 'bowed_strings',
        preset: 'violin',
        f0Hz: 440,
        velocity: 0.7,
        bowPosition: 'normal',
        mute: 'none',
        flutterTongue: false,
        flutterRateHz: 20,
        flutterDepth: 0.72,
        nonVib: false,
        vibRateHz: 5.4,
        harpResonance: 0,
        includeDynamicGain: false,
      };
    }

    // Pre-allocate 28 LTI Section Stage Strips
    this.activeSectionCount = ORCHESTRAL_SECTION_IDS.length;
    this.sectionStrips = new Array<SectionStageStrip>(this.activeSectionCount);
    for (let s = 0; s < this.activeSectionCount; s++) {
      const secId = ORCHESTRAL_SECTION_IDS[s];
      this.sectionStrips[s] = {
        sectionId: secId,
        inL: new Float32Array(ENGINE_QUANTUM_FRAMES),
        inR: new Float32Array(ENGINE_QUANTUM_FRAMES),
        directGain: 1.0,
        directPanL: 0.7071,
        directPanR: 0.7071,
        erSendGain: 0.38,
        lateSendGain: 0.28,
        directAirFilter: new StereoBiquadFilter(),
        ismDelayRing: new InlineStereoDelayRing(4096),
        tapDelayL: new Int32Array(4),
        tapDelayR: new Int32Array(4),
        tapGainL: new Float32Array(4),
        tapGainR: new Float32Array(4),
        maxTapDelay: 128,
        ismAirFilter: new StereoBiquadFilter(),
        hasTailEnergy: false,
        tailCountdownFrames: 0,
      };
    }
    this.reconfigureStageStrips();
  }

  public getSfzEngine(): SfzSampleEngine {
    return this.sfzEngine;
  }

  public getHallProcessor(): ConcertHallStageProcessor {
    return this.hallProcessor;
  }

  public getOrRegisterInstrumentIndex(instrumentId: string): number {
    const clean = instrumentId || 'string_ensemble_1';
    const existing = this.instrumentIdToIdx.get(clean);
    if (existing !== undefined) return existing;
    const idx = this.instrumentIdList.length;
    this.instrumentIdList.push(clean);
    this.instrumentPresetList.push(resolveDynamicsPreset(clean));
    this.instrumentManifestList.push(null);
    this.instNoteSampleRef.push(new Array<CompactInt16Sample | null>(128).fill(null));
    this.hydratedMidiMask.push(new Uint8Array(128));
    this.loadedRegionMask.push(null);
    this.instrumentIdToIdx.set(clean, idx);
    return idx;
  }

  private bindManifestForCoreIndex(instIdx: number, manifest: SfzInstrumentManifest): void {
    this.instrumentManifestList[instIdx] = manifest;
    const sfzIdx = this.sfzEngine.getInstrumentIndex(manifest.instrumentId);
    if (sfzIdx >= 0 && sfzIdx < this.sfzInstToCoreInst.length) {
      this.sfzInstToCoreInst[sfzIdx] = instIdx;
    }
    const curRegMask = this.loadedRegionMask[instIdx];
    if (!curRegMask || curRegMask.length !== manifest.regions.length) {
      this.loadedRegionMask[instIdx] = new Uint8Array(manifest.regions.length);
    }
  }

  public registerManifest(manifest: SfzInstrumentManifest): number {
    this.sfzEngine.registerManifest(manifest);
    const instIdx = this.getOrRegisterInstrumentIndex(manifest.instrumentId);
    this.hydratedMidiMask[instIdx].fill(0);
    this.instNoteSampleRef[instIdx].fill(null);
    this.loadedRegionMask[instIdx] = new Uint8Array(manifest.regions.length);
    this.bindManifestForCoreIndex(instIdx, manifest);
    return instIdx;
  }

  public registerZone(
    instrumentId: string,
    regionId: string,
    sample: CompactInt16Sample
  ): void {
    const instIdx = this.getOrRegisterInstrumentIndex(instrumentId);
    let manifest = this.instrumentManifestList[instIdx] ?? this.sfzEngine.getManifest(instrumentId);
    if (!manifest) {
      manifest = getCachedBuiltinManifest(instrumentId, this.sampleRate);
      this.sfzEngine.registerManifest(manifest);
    }
    this.bindManifestForCoreIndex(instIdx, manifest);
    this.sfzEngine.registerZoneDirect(instrumentId, regionId, sample);

    const regMask = this.loadedRegionMask[instIdx];
    const regionIdx = this.sfzEngine.getRegionIndex(instrumentId, regionId);
    if (regMask && regionIdx >= 0 && regionIdx < regMask.length) {
      regMask[regionIdx] = 1;
      const r = manifest.regions[regionIdx];
      if (r) {
        const lo = clamp(r.lokey | 0, 0, 127);
        const hi = clamp(r.hikey | 0, 0, 127);
        const noteRefs = this.instNoteSampleRef[instIdx];
        if (noteRefs && r.trigger === 'attack') {
          for (let m = lo; m <= hi; m++) {
            if (noteRefs[m] === null) noteRefs[m] = sample;
          }
        }
        const midiMask = this.hydratedMidiMask[instIdx];
        if (midiMask) {
          const regions = manifest.regions;
          for (let m = lo; m <= hi; m++) {
            let allLoaded = true;
            for (let j = 0; j < regions.length; j++) {
              const rj = regions[j];
              if (m >= rj.lokey && m <= rj.hikey && regMask[j] !== 1) {
                allLoaded = false;
                break;
              }
            }
            if (allLoaded) midiMask[m] = 1;
          }
        }
      }
    }
  }

  /**
   * Ensures a built-in clean-room procedural orchestral instrument manifest and
   * Int16 zones for the requested MIDI notes (or a compact default range) are loaded.
   */
  public ensureBuiltinInstrument(
    instrumentId: string,
    midiNotes?: Iterable<number>
  ): number {
    const clean = instrumentId || 'string_ensemble_1';
    const instIdx = this.getOrRegisterInstrumentIndex(clean);
    let manifest = this.instrumentManifestList[instIdx] ?? this.sfzEngine.getManifest(clean);
    if (!manifest) {
      manifest = getCachedBuiltinManifest(clean, this.sampleRate);
      this.sfzEngine.registerManifest(manifest);
    }
    this.bindManifestForCoreIndex(instIdx, manifest);

    if (midiNotes) {
      for (const rawNote of midiNotes) {
        this.ensureBuiltinRegionsForNote(instIdx, clean, manifest, rawNote);
      }
    } else {
      // Pre-populate representative sparse regions (C2..C7) so hot noteOn needs 0 allocs
      for (let m = 36; m <= 96; m += 3) {
        this.ensureBuiltinRegionsForNote(instIdx, clean, manifest, m);
      }
    }
    return instIdx;
  }

  private ensureBuiltinRegionsForNote(
    instIdx: number,
    instrumentId: string,
    manifest: SfzInstrumentManifest,
    midiNote: number
  ): void {
    const note = midiNote < 0 ? 0 : midiNote > 127 ? 127 : (midiNote + 0.5) | 0;
    const midiMask = this.hydratedMidiMask[instIdx];
    if (midiMask && midiMask[note] === 1) return;

    let regMask = this.loadedRegionMask[instIdx];
    const regions = manifest.regions;
    if (!regMask || regMask.length !== regions.length) {
      regMask = new Uint8Array(regions.length);
      this.loadedRegionMask[instIdx] = regMask;
    }
    const sfzInstIdx = this.sfzEngine.getInstrumentIndex(instrumentId);
    const noteRefs = this.instNoteSampleRef[instIdx];

    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (note < r.lokey || note > r.hikey) continue;
      if (regMask[i] === 1 && (sfzInstIdx < 0 || this.sfzEngine.isRegionLoaded(sfzInstIdx, i))) {
        continue;
      }
      const sample = getCachedBuiltinProceduralZone(manifest, r, this.sampleRate);
      this.sfzEngine.registerZoneDirect(instrumentId, r.id, sample);
      regMask[i] = 1;
      if (noteRefs && r.trigger === 'attack') {
        const lo = clamp(r.lokey | 0, 0, 127);
        const hi = clamp(r.hikey | 0, 0, 127);
        for (let m = lo; m <= hi; m++) {
          if (noteRefs[m] === null) noteRefs[m] = sample;
        }
      }
    }

    if (midiMask) {
      let allLoaded = true;
      for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        if (note >= r.lokey && note <= r.hikey && regMask[i] !== 1) {
          allLoaded = false;
          break;
        }
      }
      if (allLoaded) {
        midiMask[note] = 1;
      }
    }
  }

  private allocateNoteToken(): number {
    const tok = this.nextNoteToken++;
    if (this.nextNoteToken >= 0x7fffffff) {
      this.nextNoteToken = 1;
    }
    return tok;
  }

  public setSeatingPreset(preset: SeatingPreset | string): void {
    const norm = normalizeSeatingPreset(preset);
    if (norm === this.seatingPreset) return;
    this.seatingPreset = norm;
    this.reconfigureStageStrips();
  }

  public getSeatingPreset(): SeatingPreset {
    return this.seatingPreset;
  }

  public setHallParams(params: ConcertHallParams): void {
    if (params.dryGain !== undefined) this.hallParams.dryGain = params.dryGain;
    if (params.erGain !== undefined) this.hallParams.erGain = params.erGain;
    if (params.lateGain !== undefined) this.hallParams.lateGain = params.lateGain;
    if (params.decaySec !== undefined) this.hallParams.decaySec = params.decaySec;
    if (params.dampHz !== undefined) this.hallParams.dampHz = params.dampHz;
    if (params.modDepth !== undefined) this.hallParams.modDepth = params.modDepth;
    if (params.enableTrueStereoIr !== undefined) {
      this.hallParams.enableTrueStereoIr = Boolean(params.enableTrueStereoIr);
    }
  }

  public isTrueStereoOlaActive(): boolean {
    return Boolean(this.hallParams.enableTrueStereoIr);
  }

  public hasRealRecordedSamples(): boolean {
    return this.sfzEngine.hasRealRecordedSamples();
  }

  public isProceduralOnly(): boolean {
    return this.sfzEngine.isProceduralOnly();
  }

  private reconfigureStageStrips(): void {
    const configs = getCachedStageStripConfigs(this.seatingPreset, this.sampleRate);
    for (let s = 0; s < this.activeSectionCount; s++) {
      const strip = this.sectionStrips[s];
      const cfg = configs[s];

      strip.directGain = cfg.directGain;
      strip.directPanL = cfg.directPanL;
      strip.directPanR = cfg.directPanR;
      strip.erSendGain = cfg.erSendGain;
      strip.lateSendGain = cfg.lateSendGain;
      strip.directAirFilter.setCoeffs(cfg.directAirFilter);

      const maxRingDelay = strip.ismDelayRing.size - 4;
      const d0L = clamp(cfg.tapDelayL0, 1, maxRingDelay);
      const d1L = clamp(cfg.tapDelayL1, 1, maxRingDelay);
      const d2L = clamp(cfg.tapDelayL2, 1, maxRingDelay);
      const d3L = clamp(cfg.tapDelayL3, 1, maxRingDelay);
      const d0R = clamp(cfg.tapDelayR0, 1, maxRingDelay);
      const d1R = clamp(cfg.tapDelayR1, 1, maxRingDelay);
      const d2R = clamp(cfg.tapDelayR2, 1, maxRingDelay);
      const d3R = clamp(cfg.tapDelayR3, 1, maxRingDelay);

      strip.tapDelayL[0] = d0L;
      strip.tapDelayL[1] = d1L;
      strip.tapDelayL[2] = d2L;
      strip.tapDelayL[3] = d3L;
      strip.tapDelayR[0] = d0R;
      strip.tapDelayR[1] = d1R;
      strip.tapDelayR[2] = d2R;
      strip.tapDelayR[3] = d3R;
      strip.tapGainL[0] = cfg.tapGainL0;
      strip.tapGainL[1] = cfg.tapGainL1;
      strip.tapGainL[2] = cfg.tapGainL2;
      strip.tapGainL[3] = cfg.tapGainL3;
      strip.tapGainR[0] = cfg.tapGainR0;
      strip.tapGainR[1] = cfg.tapGainR1;
      strip.tapGainR[2] = cfg.tapGainR2;
      strip.tapGainR[3] = cfg.tapGainR3;

      let maxD = 16;
      if (d0L > maxD) maxD = d0L;
      if (d1L > maxD) maxD = d1L;
      if (d2L > maxD) maxD = d2L;
      if (d3L > maxD) maxD = d3L;
      if (d0R > maxD) maxD = d0R;
      if (d1R > maxD) maxD = d1R;
      if (d2R > maxD) maxD = d2R;
      if (d3R > maxD) maxD = d3R;
      strip.maxTapDelay = maxD;
      // Use rear/side mean-path air shelf for the section's 4 ISM taps
      strip.ismAirFilter.setCoeffs(cfg.ismAirFilter);
    }
  }

  // -------------------------------------------------------------------------
  // Control Plane & Sample-Accurate Command Queue
  // -------------------------------------------------------------------------

  public enqueueNoteOn(cmd: CoreNoteOnCommand): boolean {
    const instIdx = this.getOrRegisterInstrumentIndex(cmd.instrumentId);
    if (!this.realtimeThread) {
      const borrowedMidi = clamp(Math.round(cmd.articulationPlan?.borrowedMidi ?? cmd.midiNote), 0, 127);
      const clampedMidi = clamp(Math.round(cmd.midiNote), 0, 127);
      const midiMask = this.hydratedMidiMask[instIdx];
      if (
        !midiMask ||
        midiMask[borrowedMidi] !== 1 ||
        (borrowedMidi !== clampedMidi && midiMask[clampedMidi] !== 1)
      ) {
        let manifest = this.instrumentManifestList[instIdx] ?? this.sfzEngine.getManifest(cmd.instrumentId);
        if (!manifest) {
          manifest = getCachedBuiltinManifest(cmd.instrumentId, this.sampleRate);
          this.sfzEngine.registerManifest(manifest);
        }
        this.bindManifestForCoreIndex(instIdx, manifest);
        this.ensureBuiltinRegionsForNote(instIdx, cmd.instrumentId, manifest, borrowedMidi);
        if (borrowedMidi !== clampedMidi) {
          this.ensureBuiltinRegionsForNote(instIdx, cmd.instrumentId, manifest, clampedMidi);
        }
      }
    }

    const secIdx = getSectionIndex(cmd.sectionId);
    const familyCode = FAMILY_CODE[cmd.family] ?? FAMILY_CODE.strings;
    const muteCode = cmd.mute ? (MUTE_CODE[cmd.mute] ?? 0) : 0;
    const bowCode = cmd.bowTechnique ? (BOW_CODE[cmd.bowTechnique] ?? 0) : 0;
    const vibModeCode = cmd.vibratoMode === 'non_vib' ? 2 : cmd.vibratoMode === 'vib' ? 1 : 0;
    const curveCode = cmd.curveType ? (CURVE_CODE[cmd.curveType] ?? 0) : 0;
    const role =
      cmd.priorityRole ??
      resolveVoicePriorityRole(
        cmd.sectionId,
        cmd.midiNote,
        Boolean(cmd.isSolo),
        cmd.articulationPlan?.divisiVoiceIndex ?? 0,
        cmd.articulationPlan?.divisiCount ?? 1
      );

    const flags = packCommandFlags(
      familyCode,
      muteCode,
      bowCode,
      vibModeCode,
      Boolean(cmd.flutterTongue),
      role,
      curveCode,
      Boolean(cmd.exprFastDrop)
    );

    const durSec = Math.max(0.015, Number.isFinite(cmd.durationSec) ? cmd.durationSec : 0.5);
    const startSample = Math.max(this.currentSample, Math.round(cmd.targetSample));
    const dynD = clamp(cmd.dynamicsD, 0.0, 1.0);
    const endDynD = cmd.endDynamicsD !== undefined ? clamp(cmd.endDynamicsD, 0.0, 1.0) : dynD;
    const exprE = clamp(cmd.expressionE, 0.0, 1.0);
    const endExprE = cmd.endExpressionE !== undefined ? clamp(cmd.endExpressionE, 0.0, 1.0) : exprE;
    const vibCc21 = clamp(cmd.vibratoCc21 ?? 0.5, 0.0, 1.0);
    const noteToken = this.allocateNoteToken();

    const ok = this.eventQueue.push(
      startSample,
      CoreCommandOpcode.NoteOn,
      cmd.trackSlot | 0,
      secIdx,
      instIdx,
      clamp(Math.round(cmd.midiNote), 0, 127),
      clamp(Math.round(cmd.velocity), 0, 127),
      durSec,
      flags,
      dynD,
      endDynD,
      exprE,
      endExprE,
      vibCc21,
      clamp(cmd.pan ?? 0.0, -1.0, 1.0),
      clamp(cmd.gainScale ?? 1.0, 0.0, 4.0),
      (cmd.seed ?? ((startSample ^ (cmd.midiNote << 8)) | 1)) | 0,
      cmd.articulationPlan ?? null,
      noteToken
    );

    // Schedule matching automatic noteOff tagged with noteToken so same-pitch legato re-bow
    // releases ONLY this outgoing voice and NEVER kills an overlapping incoming voice [P0-2]
    if (ok) {
      const offSample = startSample + Math.max(1, Math.round(durSec * this.sampleRate));
      this.eventQueue.push(
        offSample,
        CoreCommandOpcode.NoteOff,
        cmd.trackSlot | 0,
        secIdx,
        instIdx,
        clamp(Math.round(cmd.midiNote), 0, 127),
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        null,
        noteToken
      );
    }

    return ok;
  }

  /**
   * Zero-allocation scalar enqueue for Worklet `ORCHESTRA_CMD` flat Float64 buffers & SAB ring [MGC-02].
   */
  public enqueueNoteOnFlat(
    targetSample: number,
    trackSlot: number,
    sectionIdx: number,
    instIdx: number,
    midiNote: number,
    velocity: number,
    durationSec: number,
    packedFlags: number,
    dynD: number,
    endDynD: number,
    exprE: number,
    endExprE: number,
    vibCc21: number,
    pan: number,
    gainScale: number,
    seed: number = 0x57201,
    flatArtSrc: Float64Array | null = null,
    flatArtSrcOffset: number = 0,
    vibCurve: Float32Array | null = null
  ): boolean {
    const safeSec = clamp(sectionIdx | 0, 0, this.activeSectionCount - 1);
    const clampedMidi = clamp(Math.round(midiNote), 0, 127);
    const hasArt = flatArtSrc !== null && (flatArtSrc[flatArtSrcOffset] & 1) === 1;
    const borrowedMidi = hasArt
      ? clamp((flatArtSrc[flatArtSrcOffset] >> 13) & 0x7f, 0, 127)
      : clampedMidi;

    // Zero-alloc instrument resolution; NEVER synchronously synthesize cold zones on RT audio thread [B1/B3]
    let resolvedInstIdx = instIdx | 0;
    if (resolvedInstIdx < 0 || resolvedInstIdx >= this.instrumentIdList.length) {
      const fallbackInstId = defaultBuiltinInstrumentForSection(safeSec);
      resolvedInstIdx = this.getOrRegisterInstrumentIndex(fallbackInstId);
    }
    if (!this.realtimeThread) {
      const midiMask = this.hydratedMidiMask[resolvedInstIdx];
      if (
        !midiMask ||
        midiMask[borrowedMidi] !== 1 ||
        (borrowedMidi !== clampedMidi && midiMask[clampedMidi] !== 1)
      ) {
        const instId = this.instrumentIdList[resolvedInstIdx];
        let manifest = this.instrumentManifestList[resolvedInstIdx] ?? this.sfzEngine.getManifest(instId);
        if (!manifest) {
          manifest = getCachedBuiltinManifest(instId, this.sampleRate);
          this.sfzEngine.registerManifest(manifest);
        }
        this.bindManifestForCoreIndex(resolvedInstIdx, manifest);
        this.ensureBuiltinRegionsForNote(resolvedInstIdx, instId, manifest, borrowedMidi);
        if (borrowedMidi !== clampedMidi) {
          this.ensureBuiltinRegionsForNote(resolvedInstIdx, instId, manifest, clampedMidi);
        }
      }
    }

    const startSample = Math.max(this.currentSample, Math.round(targetSample));
    const dur = Math.max(0.015, durationSec);
    const noteToken = this.allocateNoteToken();

    const ok = this.eventQueue.push(
      startSample,
      CoreCommandOpcode.NoteOn,
      trackSlot | 0,
      safeSec,
      resolvedInstIdx,
      clampedMidi,
      clamp(Math.round(velocity), 0, 127),
      dur,
      packedFlags | 0,
      clamp(dynD, 0.0, 1.0),
      clamp(endDynD, 0.0, 1.0),
      clamp(exprE, 0.0, 1.0),
      clamp(endExprE, 0.0, 1.0),
      clamp(vibCc21, 0.0, 1.0),
      clamp(pan, -1.0, 1.0),
      clamp(gainScale, 0.0, 4.0),
      seed | 0,
      null,
      noteToken,
      flatArtSrc,
      flatArtSrcOffset,
      vibCurve
    );
    if (ok && dur > 0) {
      const offSample = startSample + Math.max(1, Math.round(dur * this.sampleRate));
      this.eventQueue.push(
        offSample,
        CoreCommandOpcode.NoteOff,
        trackSlot | 0,
        safeSec,
        resolvedInstIdx,
        clampedMidi,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        null,
        noteToken
      );
    }
    return ok;
  }

  public enqueueNoteOff(targetSample: number, trackSlot: number, midiNote: number): boolean {
    return this.eventQueue.push(
      Math.max(this.currentSample, Math.round(targetSample)),
      CoreCommandOpcode.NoteOff,
      trackSlot | 0,
      0,
      -1,
      clamp(Math.round(midiNote), 0, 127),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      null
    );
  }

  public enqueueControlChange(
    targetSample: number,
    trackSlot: number,
    ccNumber: number,
    value01: number
  ): boolean {
    return this.eventQueue.push(
      Math.max(this.currentSample, Math.round(targetSample)),
      CoreCommandOpcode.ControlChange,
      trackSlot | 0,
      0,
      -1,
      ccNumber | 0,
      clamp(value01, 0.0, 1.0),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      null
    );
  }

  public enqueueAllNotesOff(targetSample: number): boolean {
    return this.eventQueue.push(
      Math.max(this.currentSample, Math.round(targetSample)),
      CoreCommandOpcode.AllNotesOff,
      0,
      0,
      -1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      null
    );
  }

  /**
   * Decodes a flat `Float64Array` command batch (stride = `ORCHESTRA_CMD_STRIDE`) with ZERO allocations [MGC-02].
   */
  public enqueueFlatCommandBatch(
    buffer: Float64Array,
    count: number,
    epochOffsetSamples: number = 0,
    vibCurve: Float32Array | null = null
  ): number {
    const maxCmds = Math.min(count, Math.floor(buffer.length / ORCHESTRA_CMD_STRIDE));
    let accepted = 0;
    for (let i = 0; i < maxCmds; i++) {
      const o = i * ORCHESTRA_CMD_STRIDE;
      const op = buffer[o] | 0;
      const target = Math.max(this.currentSample, Math.floor(buffer[o + 1] - epochOffsetSamples));
      if (op === CoreCommandOpcode.NoteOn) {
        const trackSlot = buffer[o + 2] | 0;
        const safeSec = clamp(buffer[o + 3] | 0, 0, this.activeSectionCount - 1);
        let resolvedInstIdx = buffer[o + 4] | 0;
        const clampedMidi = clamp(Math.round(buffer[o + 5]), 0, 127);
        const clampedVel = clamp(Math.round(buffer[o + 6]), 0, 127);
        const rawDur = buffer[o + 7];
        const dur = rawDur > 0.015 ? rawDur : 0.015;
        const packedFlags = buffer[o + 8] | 0;
        const artFlags = buffer[o + 16] | 0;
        const borrowedMidi = (artFlags & 1) === 1 ? clamp((artFlags >> 13) & 0x7f, 0, 127) : clampedMidi;

        if (resolvedInstIdx < 0 || resolvedInstIdx >= this.instrumentIdList.length) {
          const fallbackInstId = defaultBuiltinInstrumentForSection(safeSec);
          resolvedInstIdx = this.getOrRegisterInstrumentIndex(fallbackInstId);
        }
        if (!this.realtimeThread) {
          const midiMask = this.hydratedMidiMask[resolvedInstIdx];
          if (
            !midiMask ||
            midiMask[borrowedMidi] !== 1 ||
            (borrowedMidi !== clampedMidi && midiMask[clampedMidi] !== 1)
          ) {
            const instId = this.instrumentIdList[resolvedInstIdx];
            let manifest = this.instrumentManifestList[resolvedInstIdx] ?? this.sfzEngine.getManifest(instId);
            if (!manifest) {
              manifest = getCachedBuiltinManifest(instId, this.sampleRate);
              this.sfzEngine.registerManifest(manifest);
            }
            this.bindManifestForCoreIndex(resolvedInstIdx, manifest);
            this.ensureBuiltinRegionsForNote(resolvedInstIdx, instId, manifest, borrowedMidi);
            if (borrowedMidi !== clampedMidi) {
              this.ensureBuiltinRegionsForNote(resolvedInstIdx, instId, manifest, clampedMidi);
            }
          }
        }

        const noteToken = this.allocateNoteToken();
        const seed = (target ^ (clampedMidi << 7)) | 1;
        const ok = this.eventQueue.pushNoteOnFromFlat(
          target,
          buffer,
          o,
          trackSlot,
          safeSec,
          resolvedInstIdx,
          clampedMidi,
          clampedVel,
          dur,
          packedFlags,
          seed,
          noteToken,
          maxCmds === 1 ? vibCurve : null
        );
        if (ok) {
          const offSample = target + Math.max(1, Math.round(dur * this.sampleRate));
          this.eventQueue.pushNoteOffFast(
            offSample,
            trackSlot,
            safeSec,
            resolvedInstIdx,
            clampedMidi,
            noteToken
          );
          accepted++;
        }
      } else if (op === CoreCommandOpcode.NoteOff) {
        if (this.enqueueNoteOff(target, buffer[o + 2] | 0, buffer[o + 5] | 0)) accepted++;
      } else if (op === CoreCommandOpcode.ControlChange) {
        if (this.enqueueControlChange(target, buffer[o + 2] | 0, buffer[o + 5] | 0, buffer[o + 6])) {
          accepted++;
        }
      } else if (op === CoreCommandOpcode.AllNotesOff) {
        if (this.enqueueAllNotesOff(target)) accepted++;
      }
    }
    return accepted;
  }

  public triggerNoteOnImmediate(cmd: Omit<CoreNoteOnCommand, 'targetSample'>): number {
    const instIdx = this.getOrRegisterInstrumentIndex(cmd.instrumentId);
    if (!this.realtimeThread) {
      const borrowedMidi = clamp(Math.round(cmd.articulationPlan?.borrowedMidi ?? cmd.midiNote), 0, 127);
      const clampedMidi = clamp(Math.round(cmd.midiNote), 0, 127);
      const midiMask = this.hydratedMidiMask[instIdx];
      if (
        !midiMask ||
        midiMask[borrowedMidi] !== 1 ||
        (borrowedMidi !== clampedMidi && midiMask[clampedMidi] !== 1)
      ) {
        let manifest = this.instrumentManifestList[instIdx] ?? this.sfzEngine.getManifest(cmd.instrumentId);
        if (!manifest) {
          manifest = getCachedBuiltinManifest(cmd.instrumentId, this.sampleRate);
          this.sfzEngine.registerManifest(manifest);
        }
        this.bindManifestForCoreIndex(instIdx, manifest);
        this.ensureBuiltinRegionsForNote(instIdx, cmd.instrumentId, manifest, borrowedMidi);
        if (borrowedMidi !== clampedMidi) {
          this.ensureBuiltinRegionsForNote(instIdx, cmd.instrumentId, manifest, clampedMidi);
        }
      }
    }

    const secIdx = getSectionIndex(cmd.sectionId);
    const familyCode = FAMILY_CODE[cmd.family] ?? FAMILY_CODE.strings;
    const muteCode = cmd.mute ? (MUTE_CODE[cmd.mute] ?? 0) : 0;
    const bowCode = cmd.bowTechnique ? (BOW_CODE[cmd.bowTechnique] ?? 0) : 0;
    const vibModeCode = cmd.vibratoMode === 'non_vib' ? 2 : cmd.vibratoMode === 'vib' ? 1 : 0;
    const curveCode = cmd.curveType ? (CURVE_CODE[cmd.curveType] ?? 0) : 0;
    const role =
      cmd.priorityRole ??
      resolveVoicePriorityRole(
        cmd.sectionId,
        cmd.midiNote,
        Boolean(cmd.isSolo),
        cmd.articulationPlan?.divisiVoiceIndex ?? 0,
        cmd.articulationPlan?.divisiCount ?? 1
      );
    const flags = packCommandFlags(
      familyCode,
      muteCode,
      bowCode,
      vibModeCode,
      Boolean(cmd.flutterTongue),
      role,
      curveCode,
      Boolean(cmd.exprFastDrop)
    );

    const dynD = clamp(cmd.dynamicsD, 0.0, 1.0);
    const endDynD = cmd.endDynamicsD !== undefined ? clamp(cmd.endDynamicsD, 0.0, 1.0) : dynD;
    const exprE = clamp(cmd.expressionE, 0.0, 1.0);
    const endExprE = cmd.endExpressionE !== undefined ? clamp(cmd.endExpressionE, 0.0, 1.0) : exprE;

    return this.executeNoteOn(
      this.currentSample,
      cmd.trackSlot | 0,
      secIdx,
      instIdx,
      clamp(Math.round(cmd.midiNote), 0, 127),
      clamp(Math.round(cmd.velocity), 0, 127),
      Math.max(0.015, cmd.durationSec),
      flags,
      dynD,
      endDynD,
      exprE,
      endExprE,
      clamp(cmd.vibratoCc21 ?? 0.5, 0.0, 1.0),
      clamp(cmd.pan ?? 0.0, -1.0, 1.0),
      clamp(cmd.gainScale ?? 1.0, 0.0, 4.0),
      (cmd.seed ?? ((this.currentSample ^ (cmd.midiNote << 8)) | 1)) | 0,
      cmd.articulationPlan ?? null
    );
  }

  public triggerNoteOffImmediate(trackSlot: number, midiNote: number): void {
    this.executeNoteOff(trackSlot | 0, clamp(Math.round(midiNote), 0, 127));
  }

  // -------------------------------------------------------------------------
  // Priority Voice Stealing & Lifecycle (Zero Heap Allocations)
  // -------------------------------------------------------------------------

  private selectStealVictim(nowSample: number): number {
    const total = this.totalSlots;
    const state = this.vState;
    const role = this.vRole;
    const rms = this.vRmsSmoothed;
    const birth = this.vBirthSample;
    const attackGuard = this.attackGuardSamples;

    let t1Idx = -1;
    let t1Rms = Infinity;
    let t1Birth = Infinity;

    let t2Idx = -1;
    let t2Rms = Infinity;
    let t2Birth = Infinity;

    let t3Idx = -1;
    let t3Birth = Infinity;

    let t4Idx = -1;
    let t4Birth = Infinity;

    for (let v = 0; v < total; v++) {
      const st = state[v];
      if (st === CoreVoiceState.Free || st === CoreVoiceState.StealFadeOut) continue;

      const r = rms[v];
      const b = birth[v];

      // Tier 1: Releasing voices -> lowest RMS (tie-break oldest)
      if (st === CoreVoiceState.Releasing) {
        if (r < t1Rms - 1e-5 || (Math.abs(r - t1Rms) <= 1e-5 && b < t1Birth)) {
          t1Idx = v;
          t1Rms = r;
          t1Birth = b;
        }
        continue;
      }

      // Playing voices
      const isProtected = role[v] === VoicePriorityRole.Melody || role[v] === VoicePriorityRole.Bass;
      if (!isProtected) {
        // Tier 2: Active non-Melody/Bass past 30ms attack guard -> lowest RMS
        if (nowSample - b >= attackGuard) {
          if (r < t2Rms - 1e-5 || (Math.abs(r - t2Rms) <= 1e-5 && b < t2Birth)) {
            t2Idx = v;
            t2Rms = r;
            t2Birth = b;
          }
        }
        // Tier 3: Oldest active non-Melody/Bass
        if (b < t3Birth) {
          t3Idx = v;
          t3Birth = b;
        }
      } else if (b < t4Birth) {
        // Emergency fallback only when 100% of pool is Melody/Bass
        t4Idx = v;
        t4Birth = b;
      }
    }

    if (t1Idx !== -1) return t1Idx;
    if (t2Idx !== -1) return t2Idx;
    if (t3Idx !== -1) return t3Idx;
    return t4Idx;
  }

  private beginStealFadeOut(victimIdx: number): void {
    const prevState = this.vState[victimIdx];
    if (prevState === CoreVoiceState.Playing || prevState === CoreVoiceState.Releasing) {
      if (this.activeLogicalCount > 0) this.activeLogicalCount--;
    }
    this.vState[victimIdx] = CoreVoiceState.StealFadeOut;
    this.activeStealFadeCount++;
    this.totalStolenVoices++;
    this.vStealTotal[victimIdx] = this.stealFadeSamples;
    this.vStealRem[victimIdx] = this.stealFadeSamples;
  }

  private recycleVoiceSlot(v: number): void {
    const st = this.vState[v];
    if (st === CoreVoiceState.Free) return;

    if (st === CoreVoiceState.StealFadeOut) {
      if (this.activeStealFadeCount > 0) this.activeStealFadeCount--;
    } else {
      if (this.activeLogicalCount > 0) this.activeLogicalCount--;
    }

    const sfzCount = this.vSfzLayerCount[v];
    if (sfzCount > 0) {
      this.sfzEngine.forceFreeVoiceIds(this.vSfzVoiceIds, v * MAX_SFZ_LAYERS_PER_VOICE, sfzCount);
      this.vSfzLayerCount[v] = 0;
    }

    const artSlot = this.vArtSlot[v];
    if (artSlot >= 0) {
      this.articulationEngine.releaseVoice(artSlot);
      this.vArtSlot[v] = -1;
    }

    this.vState[v] = CoreVoiceState.Free;
    this.vRmsSmoothed[v] = 0.0;
    this.freeStack[this.freeTop++] = v;
  }

  private acquireVoiceSlot(nowSample: number): number {
    if (this.activeLogicalCount >= this.maxLogicalVoices) {
      const victim = this.selectStealVictim(nowSample);
      if (victim >= 0) {
        this.beginStealFadeOut(victim);
      }
    }

    // Shadow reserve saturation guard: reclaim StealFadeOut with lowest remaining fade gain (most-faded; tie-break quietest RMS) [T4]
    if (this.freeTop <= 0) {
      let bestIdx = -1;
      let minRem = Infinity;
      let minRms = Infinity;
      for (let v = 0; v < this.totalSlots; v++) {
        if (this.vState[v] !== CoreVoiceState.StealFadeOut) continue;
        const rem = this.vStealRem[v];
        const rms = this.vRmsSmoothed[v];
        if (rem < minRem || (rem === minRem && rms < minRms)) {
          minRem = rem;
          minRms = rms;
          bestIdx = v;
        }
      }
      if (bestIdx >= 0) {
        this.recycleVoiceSlot(bestIdx);
      } else {
        const victim = this.selectStealVictim(nowSample);
        if (victim >= 0) {
          this.recycleVoiceSlot(victim);
        }
      }
    }

    if (this.freeTop <= 0) return -1;
    return this.freeStack[--this.freeTop];
  }

  private executeNoteOn(
    nowSample: number,
    trackSlot: number,
    sectionIdx: number,
    instIdx: number,
    midiNote: number,
    velocity: number,
    durSec: number,
    packedFlags: number,
    dynD: number,
    endDynD: number,
    exprE: number,
    endExprE: number,
    vibCc21: number,
    pan: number,
    gainScale: number,
    seed: number,
    artPlan: ArticulationPlan | null,
    noteToken: number = 0
  ): number {
    const instId =
      instIdx >= 0 && instIdx < this.instrumentIdList.length
        ? this.instrumentIdList[instIdx]
        : 'string_ensemble_1';

    const slot = this.acquireVoiceSlot(nowSample);
    if (slot < 0) return -1;

    const familyCode = packedFlags & 0x7;
    const muteCode = (packedFlags >> 3) & 0x7;
    const bowCode = (packedFlags >> 6) & 0x7;
    const vibModeCode = (packedFlags >> 9) & 0x3;
    const flutterTongue = ((packedFlags >> 11) & 0x1) === 1;
    const role = (packedFlags >> 12) & 0x7;
    const curveCode = (packedFlags >> 15) & 0xf;
    const exprFastDrop = ((packedFlags >> 19) & 0x1) === 1;

    const family = FAMILY_FROM_CODE[familyCode] ?? 'strings';
    const mute = MUTE_FROM_CODE[muteCode] ?? 'none';
    const bow = BOW_FROM_CODE[bowCode] ?? 'arco';
    const isNonVib = vibModeCode === 2;

    const borrowedMidi = artPlan ? clamp(Math.round(artPlan.borrowedMidi), 0, 127) : midiNote;
    const f0Hz = 440.0 * Math.pow(2.0, (midiNote - 69) / 12.0);

    // Phase-matched start-sample alignment for legato offsets & note-head overlays (zero alloc [P1-1])
    let sampleOffsetSec = artPlan ? artPlan.sampleOffsetSec : 0.0;
    if (artPlan && (sampleOffsetSec > 0.0 || artPlan.overlayKind !== OverlayKind.None)) {
      const noteRefs =
        instIdx >= 0 && instIdx < this.instNoteSampleRef.length
          ? this.instNoteSampleRef[instIdx]
          : null;
      const refSample = noteRefs ? (noteRefs[borrowedMidi] ?? noteRefs[midiNote & 127]) : null;
      if (refSample && refSample.left.length >= 4) {
        const refSr = refSample.sampleRate > 0 ? refSample.sampleRate : this.sampleRate;
        const nominalIdx = Math.round(sampleOffsetSec * refSr);
        const borrowedF0Hz = 440.0 * Math.pow(2.0, (borrowedMidi - 69) / 12.0);
        const matchedIdx = findPhaseMatchedStartSample(
          refSample.left,
          nominalIdx,
          borrowedF0Hz,
          refSr
        );
        sampleOffsetSec = matchedIdx / refSr;
      }
    }

    // Trigger SFZ sample layers directly into pre-allocated SoA voice ID buffer (zero alloc)
    this.sfzNoteOnScratch.sampleOffset = sampleOffsetSec;
    this.sfzNoteOnScratch.pitchShiftCents = 0.0;
    this.sfzNoteOnScratch.gainScale = 1.0;
    this.sfzNoteOnScratch.panOffset = 0.0;
    this.sfzNoteOnScratch.cc1 = clamp(dynD * 127.0, 0.0, 127.0);
    this.sfzNoteOnScratch.forceRrStep = artPlan ? (artPlan.rrSlot & 1) + 1 : undefined;

    const sfzOffset = slot * MAX_SFZ_LAYERS_PER_VOICE;
    let sfzCount = this.sfzEngine.noteOnInto(
      instId,
      borrowedMidi,
      velocity,
      this.sfzNoteOnScratch,
      this.vSfzVoiceIds,
      sfzOffset
    );
    if (sfzCount <= 0 && borrowedMidi !== midiNote) {
      sfzCount = this.sfzEngine.noteOnInto(
        instId,
        midiNote,
        velocity,
        this.sfzNoteOnScratch,
        this.vSfzVoiceIds,
        sfzOffset
      );
    }
    if (sfzCount <= 0) {
      this.zoneMissCount++;
      this.freeStack[this.freeTop++] = slot;
      return -1;
    }

    const handle = this.nextVoiceHandle++;
    this.vState[slot] = CoreVoiceState.Playing;
    this.vHandle[slot] = handle;
    this.vNoteToken[slot] = noteToken;
    this.vBirthSample[slot] = nowSample;
    this.vDurSamples[slot] = Math.max(1, durSec * this.sampleRate);
    this.vRole[slot] = role;
    this.vRmsSmoothed[slot] = 0.1;
    this.vStealTotal[slot] = 0;
    this.vStealRem[slot] = 0;

    this.vTrackSlot[slot] = trackSlot;
    const safeSec = clamp(sectionIdx, 0, this.activeSectionCount - 1);
    this.vSectionIdx[slot] = safeSec;
    this.vMidiNote[slot] = midiNote;
    this.vVelocity[slot] = velocity;
    this.vDynStart[slot] = dynD;
    this.vDynEnd[slot] = endDynD;
    this.vExprStart[slot] = exprE;
    this.vExprEnd[slot] = endExprE;
    this.vVibCc21[slot] = isNonVib ? 0.0 : vibCc21;
    this.vVibCc21Override[slot] = 0;
    this.vCurveCode[slot] = curveCode;
    this.vExprFastDrop[slot] = exprFastDrop ? 1 : 0;
    this.vSeed[slot] = seed;

    const panAngle = (clamp(pan, -1.0, 1.0) + 1.0) * Math.PI * 0.25;
    this.vPanL[slot] = Math.cos(panAngle);
    this.vPanR[slot] = Math.sin(panAngle);
    this.vBaseGain[slot] = gainScale;
    this.vSfzLayerCount[slot] = sfzCount;

    const manifest = this.sfzEngine.getManifest(instId);
    this.vIsStereoSource[slot] = manifest?.isEnsembleSection ? 1 : 0;

    // Bind optional PerformanceArticulationEngine voice slot.
    // Coordinate .fp sustain drop ownership so explicit descending endDynamicsD/endExpressionE
    // never stacks into a double -38 dB drop [P1-6].
    const hasExternalDynamicDrop =
      endDynD < dynD - 1e-4 || endExprE < exprE - 1e-4;
    const suppressFpDrop =
      hasExternalDynamicDrop || Boolean(artPlan?.fpDropManagedExternally);
    this.vArtSlot[slot] = artPlan
      ? this.articulationEngine.allocateVoice(artPlan, f0Hz, this.sampleRate, suppressFpDrop)
      : -1;

    // Configure pre-allocated OrchestralDynamicsVoiceConfig IN-PLACE (zero alloc [Audio-Budget P1])
    const dynCfg = this.vDynConfigs[slot];
    const dspFamily = toDynamicsDspFamily(family, bow === 'pizz');
    const preset: OrchestralInstrumentPreset =
      SECTION_PRESET_TABLE[safeSec] ??
      (instIdx >= 0 && instIdx < this.instrumentPresetList.length
        ? this.instrumentPresetList[instIdx]
        : null) ??
      'violin';

    dynCfg.family = dspFamily;
    dynCfg.preset = preset;
    dynCfg.f0Hz = f0Hz;
    dynCfg.velocity = clamp(velocity / 127.0, 0.0, 1.0);
    dynCfg.bowPosition = bow;
    dynCfg.bowTechnique = bow;
    dynCfg.mute = mute;
    dynCfg.flutterTongue = flutterTongue;
    dynCfg.flutterRateHz = 20.0;
    dynCfg.flutterDepth = 0.72;
    // Single vibrato ownership: whenever PerformanceArticulationEngine is attached (even when
    // vibratoEnabled === false on short/pizz/non_vib notes), disable DynamicsDsp AM [P1-3]
    dynCfg.nonVib = isNonVib || artPlan !== null;
    dynCfg.vibRateHz = 5.4;
    dynCfg.harpResonance = family === 'harp' ? 0.65 : 0.0;
    dynCfg.includeDynamicGain = false; // SFZ CC1 crossfade + baseGain already scale dynamic loudness

    resetOrchestralDynamicsVoiceState(this.vDynStates[slot], seed);
    this.activeLogicalCount++;
    return handle;
  }

  private executeNoteOff(trackSlot: number, midiNote: number, noteToken: number = 0): void {
    const total = this.totalSlots;
    if (noteToken === 0) {
      // Manual release without a specific noteToken: release only the oldest matching playing voice
      // so same-pitch legato overlaps never prematurely cut off a newer incoming voice.
      let oldestVoice = -1;
      let oldestBirth = Infinity;
      for (let v = 0; v < total; v++) {
        if (this.vState[v] !== CoreVoiceState.Playing) continue;
        if (this.vTrackSlot[v] !== trackSlot || this.vMidiNote[v] !== midiNote) continue;
        if (this.vBirthSample[v] < oldestBirth) {
          oldestBirth = this.vBirthSample[v];
          oldestVoice = v;
        }
      }
      if (oldestVoice >= 0) {
        this.vState[oldestVoice] = CoreVoiceState.Releasing;
        const count = this.vSfzLayerCount[oldestVoice];
        if (count > 0) {
          this.sfzEngine.noteOffByVoiceIds(
            this.vSfzVoiceIds,
            oldestVoice * MAX_SFZ_LAYERS_PER_VOICE,
            count
          );
        }
      }
      return;
    }

    for (let v = 0; v < total; v++) {
      if (this.vState[v] !== CoreVoiceState.Playing) continue;
      if (this.vTrackSlot[v] !== trackSlot || this.vMidiNote[v] !== midiNote) continue;
      if (this.vNoteToken[v] !== noteToken) continue;
      this.vState[v] = CoreVoiceState.Releasing;
      const count = this.vSfzLayerCount[v];
      if (count > 0) {
        this.sfzEngine.noteOffByVoiceIds(this.vSfzVoiceIds, v * MAX_SFZ_LAYERS_PER_VOICE, count);
      }
    }
  }

  private executeControlChange(trackSlot: number, ccNumber: number, value01: number): void {
    const t = trackSlot & 63;
    const val = clamp(value01, 0.0, 1.0);
    if (ccNumber === 1) {
      this.trackCc1[t] = val;
      for (let v = 0; v < this.totalSlots; v++) {
        if (this.vState[v] !== CoreVoiceState.Free && this.vTrackSlot[v] === trackSlot) {
          this.vDynStart[v] = val;
          this.vDynEnd[v] = val;
        }
      }
    } else if (ccNumber === 11) {
      this.trackCc11[t] = val;
      for (let v = 0; v < this.totalSlots; v++) {
        if (this.vState[v] !== CoreVoiceState.Free && this.vTrackSlot[v] === trackSlot) {
          this.vExprStart[v] = val;
          this.vExprEnd[v] = val;
        }
      }
    } else if (ccNumber === 21) {
      this.trackCc21[t] = val;
      for (let v = 0; v < this.totalSlots; v++) {
        if (this.vState[v] !== CoreVoiceState.Free && this.vTrackSlot[v] === trackSlot) {
          this.vVibCc21[v] = val;
          this.vVibCc21Override[v] = 1;
        }
      }
    }
  }

  private executeAllNotesOff(): void {
    for (let v = 0; v < this.totalSlots; v++) {
      if (this.vState[v] === CoreVoiceState.Playing) {
        this.vState[v] = CoreVoiceState.Releasing;
        const count = this.vSfzLayerCount[v];
        if (count > 0) {
          this.sfzEngine.noteOffByVoiceIds(this.vSfzVoiceIds, v * MAX_SFZ_LAYERS_PER_VOICE, count);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Unified 100% Zero-Allocation Audio Kernel (RT Worklet AND Offline Export)
  // -------------------------------------------------------------------------

  /**
   * Renders `numFrames` stereo samples into `outL/outR` starting at `outOffset`.
   * Automatically slices `numFrames > 128` into 128-frame quanta with ZERO heap
   * allocations and ZERO `.subarray()` calls [V7 / MGC-01].
   * Returns current active logical voice count.
   */
  public renderBlock(
    outL: Float32Array,
    outR: Float32Array | null,
    numFrames: number,
    outOffset: number = 0
  ): number {
    if (numFrames <= 0) return this.activeLogicalCount;

    const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;

    let offset = 0;
    while (offset < numFrames) {
      const qFrames = Math.min(ENGINE_QUANTUM_FRAMES, numFrames - offset);
      this.renderQuantum(outL, outR, outOffset + offset, qFrames);
      offset += qFrames;
    }

    if (t0 > 0) {
      this.lastQuantumMs = performance.now() - t0;
    }
    return this.activeLogicalCount;
  }

  private renderQuantum(
    outL: Float32Array,
    outR: Float32Array | null,
    outOffset: number,
    numFrames: number
  ): void {
    const directBusL = this.directBusL;
    const directBusR = this.directBusR;
    const sectionIsmBusL = this.sectionIsmBusL;
    const sectionIsmBusR = this.sectionIsmBusR;
    const erSendBusL = this.erSendBusL;
    const erSendBusR = this.erSendBusR;
    const lateSendBusL = this.lateSendBusL;
    const lateSendBusR = this.lateSendBusR;

    for (let i = 0; i < numFrames; i++) {
      directBusL[i] = 0.0;
      directBusR[i] = 0.0;
      sectionIsmBusL[i] = 0.0;
      sectionIsmBusR[i] = 0.0;
      erSendBusL[i] = 0.0;
      erSendBusR[i] = 0.0;
      lateSendBusL[i] = 0.0;
      lateSendBusR[i] = 0.0;
    }

    let sectionDirtyMask = 0;
    const qStartSample = this.currentSample;
    const qEndSample = qStartSample + numFrames;
    const eq = this.eventQueue;

    // Step 1: Sample-accurate sub-block event dispatch & voice rendering
    let pos = 0;
    while (pos < numFrames) {
      const nowSample = qStartSample + pos;

      // Dispatch all queued events due at or before nowSample
      while (eq.size > 0 && eq.peekTargetSample() <= nowSample) {
        const op = eq.opcode[0];
        const ts = eq.targetSample[0];
        const tr = eq.trackSlot[0];
        const sc = eq.sectionIdx[0];
        const ii = eq.instIdx[0];
        const mc = eq.midiOrCc[0];
        const vv = eq.velOrVal[0];
        const ds = eq.durSec[0];
        const fl = eq.flags[0];
        const dd = eq.dynD[0];
        const edd = eq.endDynD[0];
        const ee = eq.exprE[0];
        const eee = eq.endExprE[0];
        const vb = eq.vibCc21[0];
        const pn = eq.pan[0];
        const gs = eq.gainScale[0];
        const sd = eq.seed[0];
        const nt = eq.noteToken[0];
        let ap = eq.artPlans[0];

        if (ap === null && op === CoreCommandOpcode.NoteOn && eq.hasFlatArt[0] === 1) {
          // Zero-alloc unpack of flat ArticulationPlan payload into reusable scratch struct [P0-1]
          const af = eq.artFlat;
          const artFlags = af[0] | 0;
          const famCode = ((artFlags >> 1) & 0x7) as ArticulationFamilyCode;
          const sap = this.scratchArtPlan;
          sap.familyCode = famCode;
          sap.family = ART_FAMILY_FROM_CODE[famCode] ?? 'strings_bowed';
          sap.isLegatoTarget = ((artFlags >> 25) & 1) === 1;
          sap.hasLegatoNext = ((artFlags >> 4) & 1) === 1;
          sap.isSamePitchRebow = ((artFlags >> 5) & 1) === 1;
          sap.overlayKind = ((artFlags >> 6) & 0x7) as OverlayKind;
          sap.rrSlot = (artFlags >> 9) & 0x3;
          sap.vibratoEnabled = ((artFlags >> 11) & 1) === 1;
          sap.fpDropManagedExternally = ((artFlags >> 12) & 1) === 1;
          sap.borrowedMidi = (artFlags >> 13) & 0x7f;
          sap.rrSemitoneOffset = ((artFlags >> 20) & 0x1f) - 16;
          sap.isEnsembleSection = ((artFlags >> 26) & 1) === 1;

          sap.plannedDurSec = ds;
          sap.sampleOffsetSec = af[1];
          sap.legatoInCrossfadeSec = af[2];
          sap.legatoOutCrossfadeSec = af[3];
          sap.rebowDipSec = af[4];
          sap.rebowDipGain = af[5];
          sap.portamentoGlideSec = af[6];
          sap.portamentoStartSemitones = af[7];
          sap.overlayDurSec = af[8];
          sap.overlayGain = af[9];
          sap.fpDropSec = af[10];
          sap.fpSustainFloor = af[11];
          sap.rrFormantTiltDb = af[12];
          sap.rrTiltPivotHz = af[13];
          sap.rrFormantShiftRatio = af[14];
          sap.vibratoDelaySec = af[15];
          sap.vibratoRampSec = af[16];
          sap.vibratoRateHz = af[17];
          sap.vibratoInitPhase = af[18];
          sap.vibratoMaxFmCents = af[19];
          sap.vibratoMaxAmDepth = af[20];
          sap.vibratoMaxFormantShift = af[21];
          sap.vibratoCc21Default = vb;
          sap.vibratoCc21Points = eq.vibCurves[0];
          sap.combinedPitchRatio = af[22];
          sap.combinedGainScalar = af[23];
          sap.divisiGainScalar = af[23];
          sap.deterministicSeed = sd;
          ap = sap;
        }
        eq.popTop();

        if (op === CoreCommandOpcode.NoteOn) {
          this.executeNoteOn(
            ts,
            tr,
            sc,
            ii,
            mc,
            vv,
            ds,
            fl,
            dd,
            edd,
            ee,
            eee,
            vb,
            pn,
            gs,
            sd,
            ap,
            nt
          );
        } else if (op === CoreCommandOpcode.NoteOff) {
          this.executeNoteOff(tr, mc, nt);
        } else if (op === CoreCommandOpcode.ControlChange) {
          this.executeControlChange(tr, mc, vv);
        } else if (op === CoreCommandOpcode.AllNotesOff) {
          this.executeAllNotesOff();
        }
      }

      const nextEvt = eq.peekTargetSample();
      const subEnd = nextEvt < qEndSample ? Math.min(numFrames, Math.floor(nextEvt - qStartSample)) : numFrames;
      const subLen = subEnd > pos ? subEnd - pos : numFrames - pos;
      if (subLen <= 0) break;

      // Render active voices into section strip buses
      const total = this.totalSlots;
      const vState = this.vState;
      const vBufL = this.voiceBufL;
      const vBufR = this.voiceBufR;
      const denseTutti = this.activeLogicalCount > 32;
      const ultraDenseTutti = this.activeLogicalCount > 64;
      this.sfzEngine.setForceLinearInterp(ultraDenseTutti);
      const artOut = this.artBlockOut;
      const dynCtrl = this.dynCtrlFrame;

      for (let v = 0; v < total; v++) {
        const st = vState[v];
        if (st === CoreVoiceState.Free) continue;

        for (let i = 0; i < subLen; i++) {
          vBufL[i] = 0.0;
          vBufR[i] = 0.0;
        }

        // Dynamic curve evaluation over note duration (zero-alloc scalar [MGC-04])
        const ageSamples = Math.max(0.0, nowSample - this.vBirthSample[v]);
        const uNote = clamp(ageSamples / this.vDurSamples[v], 0.0, 1.0);
        const curve = CURVE_FROM_CODE[this.vCurveCode[v]] ?? 'linear';
        const dynStart = this.vDynStart[v];
        const dynEnd = this.vDynEnd[v];
        const curDynD =
          dynStart === dynEnd
            ? dynStart
            : evaluateDynamicCurveScalar(uNote, dynStart, dynEnd, curve, undefined, this.vSeed[v], 0);
        const exprStart = this.vExprStart[v];
        const exprEnd = this.vExprEnd[v];
        const curExprE =
          exprStart === exprEnd
            ? exprStart
            : evaluateDynamicCurveScalar(uNote, exprStart, exprEnd, curve, undefined, this.vSeed[v], 0);

        // Articulation block evaluation
        const artSlot = this.vArtSlot[v];
        let gStart = 1.0;
        let gEnd = 1.0;
        let pStart = 1.0;
        let pEnd = 1.0;
        let fScale = 1.0;
        let overlayActive = false;
        let rrTiltActive = false;

        if (artSlot >= 0) {
          // Only pass cc21Override when live CC21 has explicitly overridden this voice;
          // otherwise let plan.vibratoCc21Points / vibratoCc21Default drive Vib(t) [P1-2].
          const cc21Override = this.vVibCc21Override[v] === 1 ? this.vVibCc21[v] : undefined;
          this.articulationEngine.evaluateBlock(artSlot, subLen, cc21Override, artOut);
          gStart = artOut.gainStart;
          gEnd = artOut.gainEnd;
          pStart = artOut.pitchRatioStart;
          pEnd = artOut.pitchRatioEnd;
          fScale = artOut.formantScaleEnd;
          overlayActive = artOut.overlayActive;
          rrTiltActive = artOut.rrTiltActive;
        }

        // Adaptive interpolation: linear above 64 active voices (and Inner voices > 32) [V6, B5]
        const useLinear = ultraDenseTutti || (denseTutti && this.vRole[v] === VoicePriorityRole.Inner);
        const sfzAlive = this.sfzEngine.renderVoiceGroupInto(
          this.vSfzVoiceIds,
          v * MAX_SFZ_LAYERS_PER_VOICE,
          this.vSfzLayerCount[v],
          vBufL,
          vBufR,
          subLen,
          curDynD * 127.0,
          pStart,
          pEnd,
          useLinear
        );

        if (!sfzAlive && !overlayActive && st !== CoreVoiceState.StealFadeOut) {
          this.recycleVoiceSlot(v);
          continue;
        }

        // Mono pre-pan optimization for mono zones & dense tutti Inner voices [V6]
        const runMonoDyn = this.vIsStereoSource[v] === 0 || denseTutti;
        if (runMonoDyn && this.vIsStereoSource[v] === 1) {
          for (let i = 0; i < subLen; i++) {
            vBufL[i] = 0.5 * (vBufL[i] + vBufR[i]);
          }
        }

        if (artSlot >= 0 && rrTiltActive) {
          this.articulationEngine.processRrTiltBlock(
            artSlot,
            vBufL,
            runMonoDyn ? null : vBufR,
            0,
            subLen
          );
        }
        if (artSlot >= 0 && overlayActive) {
          this.articulationEngine.accumulateOverlayBlock(
            artSlot,
            vBufL,
            runMonoDyn ? null : vBufR,
            0,
            subLen,
            1.0,
            1.0
          );
        }

        // Stage 5: OrchestralDynamicsDsp (mono pre-pan when runMonoDyn === true)
        dynCtrl.dynamics = curDynD;
        dynCtrl.expression = curExprE;
        dynCtrl.vibrato = this.vVibCc21[v];
        dynCtrl.expressionFastDrop = this.vExprFastDrop[v] === 1;
        dynCtrl.formantScale = fScale;

        processOrchestralDynamicsBlock(
          this.vDynStates[v],
          vBufL,
          runMonoDyn ? null : vBufR,
          0,
          subLen,
          this.vDynConfigs[v],
          dynCtrl
        );

        // Stage 6: Gain ramp, 5ms raised-cosine steal de-click LUT, EWMA RMS, section pan-add
        const secIdx = this.vSectionIdx[v];
        const strip = this.sectionStrips[secIdx];
        const dstL = strip.inL;
        const dstR = strip.inR;
        const baseG = this.vBaseGain[v];
        const panL = this.vPanL[v];
        const panR = this.vPanR[v];
        const invSub = subLen > 1 ? 1.0 / (subLen - 1) : 0.0;
        const gInc = (gEnd - gStart) * invSub;
        let gCur = gStart;
        let sumSq = 0.0;

        if (st === CoreVoiceState.StealFadeOut) {
          const fadeTotal = this.vStealTotal[v];
          let fadeRem = this.vStealRem[v];
          const invFadeTotal = 1.0 / Math.max(1, fadeTotal);

          for (let i = 0; i < subLen; i++) {
            let fadeGain = 0.0;
            if (fadeRem > 0) {
              const prog = (fadeTotal - fadeRem) * invFadeTotal;
              const lutPos = prog * STEAL_FADE_LUT_SIZE;
              const li = lutPos | 0;
              const frac = lutPos - li;
              fadeGain = STEAL_FADE_LUT[li] + (STEAL_FADE_LUT[li + 1] - STEAL_FADE_LUT[li]) * frac;
              fadeRem--;
            }
            const mul = baseG * gCur * fadeGain;
            const sL = vBufL[i] * mul;
            const sR = (runMonoDyn ? vBufL[i] : vBufR[i]) * mul;
            const outSampleL = sL * panL;
            const outSampleR = sR * panR;
            dstL[pos + i] += outSampleL;
            dstR[pos + i] += outSampleR;
            sumSq += outSampleL * outSampleL + outSampleR * outSampleR;
            gCur += gInc;
          }
          this.vStealRem[v] = fadeRem;
          if (fadeRem <= 0) {
            this.recycleVoiceSlot(v);
          }
        } else {
          for (let i = 0; i < subLen; i++) {
            const mul = baseG * gCur;
            const sL = vBufL[i] * mul;
            const sR = (runMonoDyn ? vBufL[i] : vBufR[i]) * mul;
            const outSampleL = sL * panL;
            const outSampleR = sR * panR;
            dstL[pos + i] += outSampleL;
            dstR[pos + i] += outSampleR;
            sumSq += outSampleL * outSampleL + outSampleR * outSampleR;
            gCur += gInc;
          }
        }

        const blockRms = Math.sqrt(sumSq / (2 * subLen));
        this.vRmsSmoothed[v] = this.vRmsSmoothed[v] * 0.72 + blockRms * 0.28;
        sectionDirtyMask |= 1 << secIdx;
      }

      pos += subLen;
    }

    // Step 2: Per-Section LTI Stage Strips (Direct ISO air + 4-Tap ISM + Dry Hall Sends)
    // Separate dry sends (erSendBus, lateSendBus) from section ISM (sectionIsmBus) so OLA runs in PARALLEL [Convolver #2]!
    for (let s = 0; s < this.activeSectionCount; s++) {
      const strip = this.sectionStrips[s];
      const isDirty = (sectionDirtyMask & (1 << s)) !== 0;
      if (!isDirty && !strip.hasTailEnergy) continue;

      const inL = strip.inL;
      const inR = strip.inR;
      const ring = strip.ismDelayRing;
      const rL = ring.left;
      const rR = ring.right;
      const rMask = ring.mask;
      let wCur = ring.writeCursor;

      const d0L = strip.tapDelayL[0];
      const d1L = strip.tapDelayL[1];
      const d2L = strip.tapDelayL[2];
      const d3L = strip.tapDelayL[3];
      const d0R = strip.tapDelayR[0];
      const d1R = strip.tapDelayR[1];
      const d2R = strip.tapDelayR[2];
      const d3R = strip.tapDelayR[3];

      const g0L = strip.tapGainL[0];
      const g1L = strip.tapGainL[1];
      const g2L = strip.tapGainL[2];
      const g3L = strip.tapGainL[3];
      const g0R = strip.tapGainR[0];
      const g1R = strip.tapGainR[1];
      const g2R = strip.tapGainR[2];
      const g3R = strip.tapGainR[3];

      const erSend = strip.erSendGain;
      const lateSend = strip.lateSendGain;
      const dirGain = strip.directGain;
      const dirPanL = strip.directPanL;
      const dirPanR = strip.directPanR;

      // Write dry section audio into ISM ring + accumulate dry hall sends BEFORE directAirFilter
      for (let i = 0; i < numFrames; i++) {
        const dryL = inL[i];
        const dryR = inR[i];
        const dryMono = 0.5 * (dryL + dryR);

        // Dry distance-scaled sends to OLA True Stereo & Late FDN [Convolver #2]
        erSendBusL[i] += dryL * erSend;
        erSendBusR[i] += dryR * erSend;
        lateSendBusL[i] += dryL * lateSend;
        lateSendBusR[i] += dryR * lateSend;

        // 4-Tap ISM delay ring (mono excitation per section -> stereo ITD/ILD taps)
        rL[wCur] = dryMono;
        rR[wCur] = dryMono;

        const ismL =
          rL[(wCur - d0L) & rMask] * g0L +
          rL[(wCur - d1L) & rMask] * g1L +
          rL[(wCur - d2L) & rMask] * g2L +
          rL[(wCur - d3L) & rMask] * g3L;
        const ismR =
          rR[(wCur - d0R) & rMask] * g0R +
          rR[(wCur - d1R) & rMask] * g1R +
          rR[(wCur - d2R) & rMask] * g2R +
          rR[(wCur - d3R) & rMask] * g3R;

        this.voiceBufL[i] = ismL;
        this.voiceBufR[i] = ismR;
        wCur = (wCur + 1) & rMask;
      }
      ring.writeCursor = wCur;

      // Filter 4-tap ISM output through section ISO 9613-1 air shelf and accumulate into sectionIsmBus
      strip.ismAirFilter.processInPlace(this.voiceBufL, this.voiceBufR, 0, numFrames);
      for (let i = 0; i < numFrames; i++) {
        sectionIsmBusL[i] += this.voiceBufL[i] * erSend;
        sectionIsmBusR[i] += this.voiceBufR[i] * erSend;
      }

      // Filter direct path through ISO 9613-1 air shelf and accumulate into directBus
      if (isDirty) {
        strip.directAirFilter.processInPlace(inL, inR, 0, numFrames);
        for (let i = 0; i < numFrames; i++) {
          const mid = 0.5 * (inL[i] + inR[i]);
          const side = 0.5 * (inL[i] - inR[i]);
          directBusL[i] += (mid * dirPanL + side * 0.5) * dirGain;
          directBusR[i] += (mid * dirPanR - side * 0.5) * dirGain;
          inL[i] = 0.0;
          inR[i] = 0.0;
        }
        strip.hasTailEnergy = true;
        strip.tailCountdownFrames = strip.maxTapDelay + 64;
      } else {
        strip.tailCountdownFrames -= numFrames;
        if (strip.tailCountdownFrames <= 0) {
          strip.hasTailEnergy = false;
          strip.tailCountdownFrames = 0;
        }
      }
    }

    // Step 3: Shared Concert Hall Stage (Parallel ISM + OLA ER + Stateful FDN mix=1.0)
    const hallOutL = this.hallOutL;
    const hallOutR = this.hallOutR;
    this.hallProcessor.processSeparateBuses(
      directBusL,
      directBusR,
      sectionIsmBusL,
      sectionIsmBusR,
      erSendBusL,
      erSendBusR,
      lateSendBusL,
      lateSendBusR,
      hallOutL,
      hallOutR,
      numFrames,
      0,
      this.hallParams
    );

    // Step 4: Unified 1st-Order DC Blocker (R = 0.9985 [Convolver #10]) + Safety Soft-Limiter
    const R_DC = 0.9985;
    let x1L = this.dcX1L;
    let y1L = this.dcY1L;
    let x1R = this.dcX1R;
    let y1R = this.dcY1R;

    for (let i = 0; i < numFrames; i++) {
      const inRawL = hallOutL[i];
      const rawL = Number.isFinite(inRawL) ? inRawL : 0.0;
      const dcL = rawL - x1L + R_DC * y1L;
      x1L = rawL;
      y1L = Number.isFinite(dcL) ? dcL : 0.0;

      const inRawR = hallOutR[i];
      const rawR = Number.isFinite(inRawR) ? inRawR : 0.0;
      const dcR = rawR - x1R + R_DC * y1R;
      x1R = rawR;
      y1R = Number.isFinite(dcR) ? dcR : 0.0;

      // Transparent linear below 0.92 (-0.72 dBFS), smooth bounded [-1, +1] above
      let finL = y1L;
      if (finL > 0.92) finL = 0.92 + 0.08 * fastTanh((finL - 0.92) / 0.08);
      else if (finL < -0.92) finL = -0.92 + 0.08 * fastTanh((finL + 0.92) / 0.08);

      let finR = y1R;
      if (finR > 0.92) finR = 0.92 + 0.08 * fastTanh((finR - 0.92) / 0.08);
      else if (finR < -0.92) finR = -0.92 + 0.08 * fastTanh((finR + 0.92) / 0.08);

      outL[outOffset + i] = Number.isFinite(finL) ? finL : 0.0;
      if (outR !== null) {
        outR[outOffset + i] = Number.isFinite(finR) ? finR : 0.0;
      }
    }

    this.dcX1L = Number.isFinite(x1L) ? x1L : 0.0;
    this.dcY1L = !Number.isFinite(y1L) || Math.abs(y1L) < 1e-25 ? 0.0 : y1L;
    this.dcX1R = Number.isFinite(x1R) ? x1R : 0.0;
    this.dcY1R = !Number.isFinite(y1R) || Math.abs(y1R) < 1e-25 ? 0.0 : y1R;
    this.currentSample += numFrames;
  }

  // -------------------------------------------------------------------------
  // Lifecycle & Telemetry
  // -------------------------------------------------------------------------

  public reset(clearZones: boolean = false): void {
    this.eventQueue.clear();
    this.sfzEngine.allNotesOff();
    this.articulationEngine.reset();
    this.hallProcessor.reset();

    if (clearZones) {
      this.sfzEngine.clearInstrumentZones();
      for (let i = 0; i < this.hydratedMidiMask.length; i++) {
        this.hydratedMidiMask[i].fill(0);
      }
      for (let i = 0; i < this.loadedRegionMask.length; i++) {
        this.loadedRegionMask[i]?.fill(0);
      }
      for (let i = 0; i < this.instNoteSampleRef.length; i++) {
        this.instNoteSampleRef[i].fill(null);
      }
    }

    const n = this.totalSlots;
    this.vState.fill(CoreVoiceState.Free);
    this.vNoteToken.fill(0);
    this.vVibCc21Override.fill(0);
    this.vSfzLayerCount.fill(0);
    this.vArtSlot.fill(-1);
    this.vRmsSmoothed.fill(0);
    this.freeTop = n;
    for (let i = 0; i < n; i++) {
      this.freeStack[i] = n - 1 - i;
    }

    for (let s = 0; s < this.activeSectionCount; s++) {
      const strip = this.sectionStrips[s];
      strip.inL.fill(0);
      strip.inR.fill(0);
      strip.directAirFilter.reset();
      strip.ismAirFilter.reset();
      strip.ismDelayRing.reset();
      strip.hasTailEnergy = false;
      strip.tailCountdownFrames = 0;
    }

    this.trackCc1.fill(-1);
    this.trackCc11.fill(-1);
    this.trackCc21.fill(-1);

    this.activeLogicalCount = 0;
    this.activeStealFadeCount = 0;
    this.zoneMissCount = 0;
    this.currentSample = 0;
    this.dcX1L = 0;
    this.dcY1L = 0;
    this.dcX1R = 0;
    this.dcY1R = 0;
  }

  public getActiveVoiceCount(): number {
    return this.activeLogicalCount;
  }

  public getCurrentSample(): number {
    return this.currentSample;
  }

  public getStats(out?: CoreEngineStats): CoreEngineStats {
    const target: CoreEngineStats = out ?? {
      activeLogicalVoices: 0,
      activeStealFadeVoices: 0,
      maxLogicalVoices: this.maxLogicalVoices,
      totalStolenVoices: 0,
      currentSample: 0,
      queuedEvents: 0,
      loadedSfzZones: 0,
      loadedSfzBytes: 0,
      lastQuantumMs: 0,
      zoneMissCount: 0,
    };
    target.activeLogicalVoices = this.activeLogicalCount;
    target.activeStealFadeVoices = this.activeStealFadeCount;
    target.maxLogicalVoices = this.maxLogicalVoices;
    target.totalStolenVoices = this.totalStolenVoices;
    target.currentSample = this.currentSample;
    target.queuedEvents = this.eventQueue.size;
    target.loadedSfzZones = this.sfzEngine.getLoadedZoneCount();
    target.loadedSfzBytes = this.sfzEngine.getLoadedZoneBytes();
    target.lastQuantumMs = this.lastQuantumMs;
    target.zoneMissCount = this.zoneMissCount;
    return target;
  }
}
