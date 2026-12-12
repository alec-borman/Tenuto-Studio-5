/**
 * src/audio/orchestra/OrchestralDynamicsDsp.ts
 * Zero-allocation per-voice orchestral acoustic dynamics DSP (Tenuto Studio 5 v5.7.2).
 *
 * Implements:
 * - 10-stage RBJ TDF-II biquad bank with 64-sample sub-block Schur-Cohn convex linear ramping
 * - Strict 4-axis decoupling: Dynamics D(t), Expression E(t) down to exact 0.0 (-inf dB),
 *   Note Velocity V (attack transients), and Vibrato Vib(t) (bypassed on nonVib)
 * - Deterministically seeded evaluateDynamicCurve (+ scalar zero-alloc overload)
 * - Brass Burgers-equation wave-steepener + 10 Hz DC blocker + dynamic bell LPF
 * - Bowed strings rosin burst, fixed-Hz P1/P2/Bridge Hill formants & bow-position tilt
 * - Woodwinds flute air chiff, oboe/bassoon formants & wrapped zero-trig 16-24 Hz flutter LFO
 * - 5-Mute orthogonal filter bank (con_sord, straight_mute, cup_mute, harmon_mute, stopped)
 * - 6-line independent harp sympathetic string resonance comb shimmer bank (6 x 4096 ring)
 * - Exact analytical evaluateBiquadBankMagnitudeDb helper
 *
 * ZERO `const enum` declarations (`isolatedModules: true`).
 * ZERO per-block/per-sample heap allocations inside DSP kernels.
 */

import {
  normalizeBowTechnique,
  normalizeMuteType,
  type BowTechnique,
  type DynamicCurveType,
  type MuteType,
  type OrchestralFamily,
} from './types';

// ---------------------------------------------------------------------------
// Fixed Constants & Flat Typed-Array Layout
// ---------------------------------------------------------------------------

export const BIQUAD_STAGE_COUNT = 10; // Stages 0..8 signal cascade, Stage 9 excitation noise BPF
export const BIQUAD_COEFF_STRIDE = 5; // [b0, b1, b2, a1, a2]
export const BIQUAD_STATE_STRIDE = 2; // [z1, z2] TDF-II delay states

// Veto M-01: 6 independent per-tap delay lines (4096 samples each -> C1 @ 96 kHz safe)
export const HARP_TAP_COUNT = 6;
export const HARP_LINE_SIZE = 4096;
export const HARP_LINE_MASK = HARP_LINE_SIZE - 1;
export const HARP_RING_SIZE = HARP_TAP_COUNT * HARP_LINE_SIZE;
export const HARP_RING_MASK = HARP_LINE_MASK;

export const DSP_CONTROL_SUBBLOCK = 64;
export const DENORMAL_FLUSH_EPS = 1e-25;

// Scalar state indices inside Float64Array(20) `scalars`
export const SCALAR_D_SMOOTH = 0;
export const SCALAR_E_SMOOTH = 1;
export const SCALAR_VIB_SMOOTH = 2;
export const SCALAR_BRASS_B_SMOOTH = 3;
export const SCALAR_PREV_IN_L = 4;
export const SCALAR_PREV_IN_R = 5;
export const SCALAR_BRASS_SQ_AVG_L = 6;
export const SCALAR_BRASS_SQ_AVG_R = 7;
export const SCALAR_DC_X1_L = 8;
export const SCALAR_DC_Y1_L = 9;
export const SCALAR_DC_X1_R = 10;
export const SCALAR_DC_Y1_R = 11;
export const SCALAR_NOISE_ENV = 12;
export const SCALAR_NOISE_ATTACK = 13;
export const SCALAR_COL_LEGNO_ENV = 14;
export const SCALAR_FLUTTER_PHASE = 15;
export const SCALAR_VIB_PHASE = 16;
export const SCALAR_SAMPLE_AGE = 17;
export const SCALAR_LAST_F0_HZ = 18;
export const SCALAR_LAST_D_COEFF = 19;

// Internal dirty-check cache slots inside `scalars` (indices 0..19 preserved)
const SCALAR_CACHE_D = 20;
const SCALAR_CACHE_FORMANT_SCALE = 21;
const SCALAR_CACHE_F0_HZ = 22;
const SCALAR_CACHE_CUT_MOD = 23;

const SCALAR_SLOT_COUNT = 24;
const LAYER_WEIGHT_COUNT = 4;
const FILTER_DIRTY_EPS = 1e-4;

// Pre-allocated scratch for zero-HeapNumber float64 parameter passing into biquad/weight writers:
// [0]=sampleRate (or D), [1]=fcRaw, [2]=qOrSRaw, [3]=gainDbRaw
const BIQUAD_PARAM_SCRATCH = new Float64Array(4);

// Hoisted module-scope typed constants (zero per-call allocation)
const LAYER_KNOTS = new Float32Array([0.12, 0.40, 0.70, 0.95]);
const HARP_RATIOS = new Float32Array([1.0, 1.5, 2.0, 2.5, 3.0, 4.0]);
const HARP_BASE_DECAY_SEC = new Float32Array([1.10, 0.95, 0.85, 0.72, 0.62, 0.52]);

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export type DynamicsDspFamily =
  | 'brass'
  | 'bowed_strings'
  | 'woodwinds'
  | 'harp'
  | 'percussion'
  | 'choir';

export type OrchestralInstrumentFamily = DynamicsDspFamily;

export type OrchestralInstrumentPreset =
  | 'trumpet'
  | 'horn'
  | 'trombone'
  | 'bass_trombone'
  | 'tuba'
  | 'violin'
  | 'viola'
  | 'cello'
  | 'contrabass'
  | 'flute'
  | 'piccolo'
  | 'oboe'
  | 'clarinet'
  | 'bassoon'
  | 'harp';

export type OrchestralBowPosition =
  | 'normal'
  | 'arco'
  | 'pizz'
  | 'spicc'
  | 'sul_pont'
  | 'sul_tasto'
  | 'col_legno'
  | 'harmonics';

export type OrchestralMuteType = MuteType;

export interface OrchestralDynamicsVoiceConfig {
  family: OrchestralFamily | DynamicsDspFamily;
  preset: OrchestralInstrumentPreset;
  f0Hz: number;
  velocity: number; // V in [0..1]
  bowPosition?: OrchestralBowPosition;
  bowTechnique?: BowTechnique | 'normal';
  mute: MuteType | string;
  flutterTongue: boolean;
  flutterRateHz: number;
  flutterDepth: number;
  nonVib: boolean;
  vibRateHz: number;
  harpResonance: number;
  includeDynamicGain: boolean;
}

export interface OrchestralControlFrame {
  dynamics: number; // D(t) CC1 [0..1]
  expression: number; // E(t) CC11 / .niente [0..1]
  vibrato: number; // Vib(t) CC21 [0..1] (0 when nonVib or owned by PerformanceArticulationEngine)
  expressionFastDrop?: boolean;
  formantScale?: number; // Veto M-08: [0.80, 1.25] RR tilt + coupled vibrato body-formant multiplier
}

export interface DynamicCurveOptions {
  steepness?: number;
  seed?: number;
  microDriftAmount?: number;
}

export interface OrchestralDynamicsVoiceState {
  sampleRate: number;
  invSampleRate: number;
  coeffsCurr: Float64Array; // length 50 (10 * 5)
  coeffsTarget: Float64Array; // length 50
  coeffsStep: Float64Array; // length 50
  zStateL: Float64Array; // length 20 (10 * 2)
  zStateR: Float64Array; // length 20 (10 * 2)
  scalars: Float64Array; // length 20
  layerWeights: Float32Array; // length 4
  harpRing: Float32Array; // length HARP_TAP_COUNT * HARP_LINE_SIZE (6 * 4096)
  harpCombLp: Float32Array; // length HARP_TAP_COUNT (6)
  harpTapDelays: Float32Array; // length HARP_TAP_COUNT (6)
  harpTapGains: Float32Array; // length HARP_TAP_COUNT (6)
  harpWriteIdx: number;
  noiseSeed: number;
  activeStageMask: number;
  coeffsInitialized: boolean;
  noiseTriggered: boolean;
  lastFilterConfigKey: number;
  filterRampRemaining: number;
  coeffsDirty: boolean;
}

// ---------------------------------------------------------------------------
// Calibration Tables (Frozen Module-Scope Constants)
// ---------------------------------------------------------------------------

export const DYNAMIC_MARK_TO_D: Readonly<Record<string, number>> = {
  niente: 0.0,
  ppp: 0.06,
  pp: 0.16,
  p: 0.28,
  subp: 0.22,
  mp: 0.42,
  mf: 0.58,
  f: 0.74,
  ff: 0.88,
  fff: 1.0,
  sfz: 0.94,
  rfz: 0.86,
  fp: 0.90,
};

interface BrassPresetSpec {
  betaInst: number;
  fMin: number;
  fMax: number;
  bellFlareHz: number;
  bellFlareMaxDb: number;
  tonguingHz: number;
}

const BRASS_PRESET_TABLE: Readonly<Record<string, BrassPresetSpec>> = {
  trumpet: { betaInst: 0.90, fMin: 1350, fMax: 11800, bellFlareHz: 3200, bellFlareMaxDb: 3.5, tonguingHz: 2100 },
  horn: { betaInst: 0.78, fMin: 780, fMax: 6800, bellFlareHz: 2100, bellFlareMaxDb: 2.5, tonguingHz: 1350 },
  trombone: { betaInst: 1.00, fMin: 920, fMax: 8600, bellFlareHz: 2400, bellFlareMaxDb: 3.2, tonguingHz: 1600 },
  bass_trombone: { betaInst: 0.95, fMin: 680, fMax: 6400, bellFlareHz: 1800, bellFlareMaxDb: 2.8, tonguingHz: 1200 },
  tuba: { betaInst: 0.65, fMin: 480, fMax: 4200, bellFlareHz: 1150, bellFlareMaxDb: 2.0, tonguingHz: 900 },
};

interface StringBodySpec {
  p1Hz: number;
  p1Q: number;
  p1Db: number;
  p2Hz: number;
  p2Q: number;
  p2Db: number;
  bhHz: number;
  bhQ: number;
  bhDb: number;
  rosinHz: number;
  rosinQ: number;
  fMin: number;
  fMax: number;
  hasWarmShelf: boolean;
}

const STRING_BODY_TABLE: Readonly<Record<string, StringBodySpec>> = {
  violin: {
    p1Hz: 440, p1Q: 3.8, p1Db: 4.5,
    p2Hz: 545, p2Q: 4.2, p2Db: 5.0,
    bhHz: 2550, bhQ: 1.6, bhDb: 5.5,
    rosinHz: 3200, rosinQ: 1.1,
    fMin: 3400, fMax: 13800,
    hasWarmShelf: false,
  },
  viola: {
    p1Hz: 405, p1Q: 3.5, p1Db: 4.2,
    p2Hz: 495, p2Q: 3.8, p2Db: 4.5,
    bhHz: 2150, bhQ: 1.6, bhDb: 4.5,
    rosinHz: 2600, rosinQ: 1.1,
    fMin: 2800, fMax: 11500,
    hasWarmShelf: false,
  },
  cello: {
    p1Hz: 415, p1Q: 3.2, p1Db: 4.0,
    p2Hz: 520, p2Q: 3.6, p2Db: 3.8,
    bhHz: 2050, bhQ: 1.5, bhDb: 4.2,
    rosinHz: 2100, rosinQ: 1.0,
    fMin: 2200, fMax: 9200,
    hasWarmShelf: true,
  },
  contrabass: {
    p1Hz: 405, p1Q: 3.0, p1Db: 3.5,
    p2Hz: 510, p2Q: 3.2, p2Db: 3.2,
    bhHz: 1950, bhQ: 1.4, bhDb: 3.5,
    rosinHz: 1650, rosinQ: 1.0,
    fMin: 1600, fMax: 6800,
    hasWarmShelf: false,
  },
};

interface WoodwindPresetSpec {
  f1Hz: number;
  f1Q: number;
  f1Db: number;
  f2Hz: number;
  f2Q: number;
  f2Db: number;
  s2Mode: 'bypass' | 'hpf' | 'peak';
  s2Hz: number;
  s2Q: number;
  s2Db: number;
  s3Mode: 'bypass' | 'hpf' | 'lowshelf';
  s3Hz: number;
  s3Q: number;
  s3Db: number;
  chiffHz: number;
  chiffQ: number;
  fMin: number;
  fMax: number;
  isFluteFamily: boolean;
}

const WOODWIND_PRESET_TABLE: Readonly<Record<string, WoodwindPresetSpec>> = {
  flute: {
    f1Hz: 750, f1Q: 1.8, f1Db: 2.0,
    f2Hz: 0, f2Q: 1.0, f2Db: 0,
    s2Mode: 'bypass', s2Hz: 0, s2Q: 0.707, s2Db: 0,
    s3Mode: 'bypass', s3Hz: 0, s3Q: 0.707, s3Db: 0,
    chiffHz: 3800, chiffQ: 1.1,
    fMin: 2200, fMax: 9800,
    isFluteFamily: true,
  },
  piccolo: {
    f1Hz: 1400, f1Q: 1.8, f1Db: 2.5,
    f2Hz: 0, f2Q: 1.0, f2Db: 0,
    s2Mode: 'hpf', s2Hz: 450, s2Q: 0.707, s2Db: 0,
    s3Mode: 'bypass', s3Hz: 0, s3Q: 0.707, s3Db: 0,
    chiffHz: 4900, chiffQ: 1.2,
    fMin: 3400, fMax: 14500,
    isFluteFamily: true,
  },
  oboe: {
    f1Hz: 1000, f1Q: 3.2, f1Db: 6.5,
    f2Hz: 3000, f2Q: 3.0, f2Db: 7.0,
    s2Mode: 'bypass', s2Hz: 0, s2Q: 0.707, s2Db: 0,
    s3Mode: 'hpf', s3Hz: 220, s3Q: 0.707, s3Db: 0,
    chiffHz: 3200, chiffQ: 1.4,
    fMin: 2600, fMax: 10500,
    isFluteFamily: false,
  },
  clarinet: {
    f1Hz: 360, f1Q: 2.0, f1Db: 2.5,
    f2Hz: 1550, f2Q: 2.4, f2Db: 3.5,
    s2Mode: 'peak', s2Hz: 3200, s2Q: 2.6, s2Db: 2.0,
    s3Mode: 'bypass', s3Hz: 0, s3Q: 0.707, s3Db: 0,
    chiffHz: 2900, chiffQ: 1.3,
    fMin: 1800, fMax: 8500,
    isFluteFamily: false,
  },
  bassoon: {
    f1Hz: 466, f1Q: 3.4, f1Db: 7.5,
    f2Hz: 1180, f2Q: 2.4, f2Db: 3.5,
    s2Mode: 'bypass', s2Hz: 0, s2Q: 0.707, s2Db: 0,
    s3Mode: 'lowshelf', s3Hz: 180, s3Q: 0.8, s3Db: 2.0,
    chiffHz: 2600, chiffQ: 1.2,
    fMin: 1500, fMax: 5800,
    isFluteFamily: false,
  },
};

// ---------------------------------------------------------------------------
// Internal Math & Normalization Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Padé [3/2] fast hyperbolic tangent (C1-smooth at ±3.0, zero-alloc). */
export function fastTanh(x: number): number {
  if (x <= -3.0) return -1.0;
  if (x >= 3.0) return 1.0;
  const x2 = x * x;
  return (x * (27.0 + x2)) / (27.0 + 9.0 * x2);
}

/**
 * Veto M-04: Wrapped zero-trig parabolic cosine approximating cos(2*pi*p)
 * for any finite p (fastCosNorm(0) === +1.0, fastCosNorm(0.5) === -1.0, max err < 0.0011).
 */
export function fastCosNorm(p: number): number {
  const q = p + 0.25 - Math.floor(p + 0.25);
  const u = q < 0.5 ? q * 2.0 : (q - 1.0) * 2.0;
  const s = 4.0 * u * (1.0 - Math.abs(u));
  return s + 0.225 * (s * Math.abs(s) - s);
}

export function toDynamicsDspFamily(
  family: OrchestralFamily | DynamicsDspFamily,
  isPlucked?: boolean
): DynamicsDspFamily {
  if (family === 'strings' || family === 'bowed_strings') {
    return isPlucked ? 'harp' : 'bowed_strings';
  }
  if (family === 'brass') return 'brass';
  if (family === 'woodwinds') return 'woodwinds';
  if (family === 'harp') return 'harp';
  if (family === 'choir') return 'choir';
  return 'percussion';
}

export function resolveDynamicsPreset(
  sectionOrInstrument: string
): OrchestralInstrumentPreset | null {
  const s = (sectionOrInstrument || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('bass_trombone') || s.includes('bass trombone')) return 'bass_trombone';
  if (s.includes('trombone')) return 'trombone';
  if (s.includes('trumpet') || s.includes('cornet') || s.includes('flugel')) return 'trumpet';
  if (s.includes('horn') && !s.includes('english')) return 'horn';
  if (s.includes('tuba') || s.includes('euphonium')) return 'tuba';
  if (s.includes('brass')) return 'trombone';
  if (s.includes('violin') || s.includes('vln')) return 'violin';
  if (s.includes('viola') || s.includes('vla')) return 'viola';
  if (s.includes('cello') || s.includes('vc')) return 'cello';
  if (s.includes('contrabass') || s.includes('double_bass') || s.includes('basses') || s === 'cb') {
    return 'contrabass';
  }
  if (s.includes('string')) return 'violin';
  if (s.includes('piccolo')) return 'piccolo';
  if (s.includes('flute')) return 'flute';
  if (s.includes('oboe') || s.includes('english_horn') || s.includes('cor_anglais')) return 'oboe';
  if (s.includes('clarinet')) return 'clarinet';
  if (s.includes('bassoon') || s.includes('contrabassoon')) return 'bassoon';
  if (s.includes('woodwind') || s.includes('winds')) return 'flute';
  if (s.includes('harp')) return 'harp';
  return null;
}

function resolveEffectiveBowPosition(config: OrchestralDynamicsVoiceConfig): OrchestralBowPosition {
  const raw = config.bowPosition ?? config.bowTechnique ?? 'normal';
  if (raw === 'normal' || raw === 'arco' || raw === 'pizz' || raw === 'spicc') {
    return 'normal';
  }
  if (
    raw === 'sul_pont' ||
    raw === 'sul_tasto' ||
    raw === 'col_legno' ||
    raw === 'harmonics'
  ) {
    return raw;
  }
  const normalized = normalizeBowTechnique(raw);
  return normalized === 'arco' || normalized === 'pizz' || normalized === 'spicc'
    ? 'normal'
    : normalized;
}

function encodeFamilyCode(family: DynamicsDspFamily): number {
  switch (family) {
    case 'brass':
      return 0;
    case 'bowed_strings':
      return 1;
    case 'woodwinds':
      return 2;
    case 'harp':
      return 3;
    case 'choir':
      return 4;
    default:
      return 5;
  }
}

function encodeMuteCode(mute: MuteType): number {
  switch (mute) {
    case 'none':
      return 0;
    case 'con_sord':
      return 1;
    case 'straight_mute':
      return 2;
    case 'cup_mute':
      return 3;
    case 'harmon_mute':
      return 4;
    case 'stopped':
      return 5;
    default:
      return 0;
  }
}

function encodeBowCode(bowPos: OrchestralBowPosition): number {
  switch (bowPos) {
    case 'normal':
      return 0;
    case 'sul_pont':
      return 1;
    case 'sul_tasto':
      return 2;
    case 'col_legno':
      return 3;
    case 'harmonics':
      return 4;
    default:
      return 0;
  }
}

function encodePresetCode(preset: OrchestralInstrumentPreset | string): number {
  switch (preset) {
    case 'trumpet':
      return 1;
    case 'horn':
      return 2;
    case 'trombone':
      return 3;
    case 'bass_trombone':
      return 4;
    case 'tuba':
      return 5;
    case 'violin':
      return 6;
    case 'viola':
      return 7;
    case 'cello':
      return 8;
    case 'contrabass':
      return 9;
    case 'flute':
      return 10;
    case 'piccolo':
      return 11;
    case 'oboe':
      return 12;
    case 'clarinet':
      return 13;
    case 'bassoon':
      return 14;
    case 'harp':
      return 15;
    default:
      return 0;
  }
}

function resolveEffectiveMute(mute: MuteType | string | undefined): MuteType {
  if (!mute || mute === 'none') return 'none';
  if (
    mute === 'con_sord' ||
    mute === 'straight_mute' ||
    mute === 'cup_mute' ||
    mute === 'harmon_mute' ||
    mute === 'stopped'
  ) {
    return mute;
  }
  return normalizeMuteType(mute);
}

// ---------------------------------------------------------------------------
// Decoupled Expression Gain, Dynamic Layer Weights & Dynamic Curves
// ---------------------------------------------------------------------------

/** Pure post-timbre expression gain law reaching exact 0.0 (-inf dB) for .niente. */
export function evaluateExpressionGain(expr: number): number {
  if (!Number.isFinite(expr) || expr <= 1e-6) return 0.0;
  if (expr >= 1.0) return 1.0;
  return expr * Math.pow(10, -1.8 * (1.0 - expr));
}

/**
 * Internal zero-HeapNumber dynamic layer weights writer reading `D` from `BIQUAD_PARAM_SCRATCH[0]`.
 */
function computeDynamicLayerWeightsFromScratch(outWeights: Float32Array): void {
  const rawD = BIQUAD_PARAM_SCRATCH[0];
  const d0 = Number.isFinite(rawD) ? rawD : 0.5;
  const d = d0 < 0.0 ? 0.0 : d0 > 1.0 ? 1.0 : d0;
  outWeights[0] = 0.0;
  outWeights[1] = 0.0;
  outWeights[2] = 0.0;
  outWeights[3] = 0.0;

  if (d <= LAYER_KNOTS[0]) {
    outWeights[0] = 1.0;
    return;
  }
  if (d >= LAYER_KNOTS[3]) {
    outWeights[3] = 1.0;
    return;
  }

  let k = 0;
  if (d >= LAYER_KNOTS[2]) {
    k = 2;
  } else if (d >= LAYER_KNOTS[1]) {
    k = 1;
  }
  const tRaw = (d - LAYER_KNOTS[k]) / (LAYER_KNOTS[k + 1] - LAYER_KNOTS[k]);
  const t = tRaw < 0.0 ? 0.0 : tRaw > 1.0 ? 1.0 : tRaw;
  const theta = t * (Math.PI * 0.5);
  outWeights[k] = Math.cos(theta);
  outWeights[k + 1] = Math.sin(theta);
}

/**
 * Computes 4 equal-power dynamic layer crossfade weights [w_pp, w_mp, w_mf, w_ff]
 * into pre-allocated `outWeights` (sum of squares === 1.0 across D in [0, 1]).
 */
export function computeDynamicLayerWeights(D: number, outWeights: Float32Array): void {
  BIQUAD_PARAM_SCRATCH[0] = D;
  computeDynamicLayerWeightsFromScratch(outWeights);
}

const FP_NORM = 1.0 / (1.0 - Math.exp(-18.0));
const SFZ_NORM = 1.0 / (1.0 - Math.exp(-0.92 * 9.0));
const RFZ_NORM = 1.0 / (1.0 - Math.exp(-5.0));

/**
 * Pure zero-allocation scalar dynamic curve evaluator.
 * Guarantees exact endpoints: val(0) === startVal and val(1) === endVal.
 */
export function evaluateDynamicCurveScalar(
  uRaw: number,
  startVal: number,
  endVal: number,
  curveType: DynamicCurveType,
  steepness?: number,
  seed: number = 0,
  microDriftAmount: number = 0
): number {
  const u = clamp(Number.isFinite(uRaw) ? uRaw : 0.0, 0.0, 1.0);
  if (u <= 0.0) return startVal;
  if (u >= 1.0) return endVal;

  let val: number;

  switch (curveType) {
    case 's_curve': {
      const p = clamp(steepness !== undefined ? steepness : 2.4, 1.2, 6.0);
      const s =
        u < 0.5
          ? 0.5 * Math.pow(2.0 * u, p)
          : 1.0 - 0.5 * Math.pow(2.0 * (1.0 - u), p);
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'exp_cresc':
    case 'niente_in': {
      const k = clamp(
        steepness !== undefined ? steepness : curveType === 'niente_in' ? 3.2 : 2.8,
        0.25,
        8.0
      );
      const s = (Math.exp(k * u) - 1.0) / (Math.exp(k) - 1.0);
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'log_dim':
    case 'niente_out': {
      const k = clamp(
        steepness !== undefined ? steepness : curveType === 'niente_out' ? 3.2 : 2.8,
        0.25,
        8.0
      );
      const s = Math.log(1.0 + (Math.exp(k) - 1.0) * u) / k;
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'fp': {
      const s = (1.0 - Math.exp(-u * 18.0)) * FP_NORM;
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'sfz': {
      // Veto M-05: normalized so s(1) === 1.0 exactly
      const s = u < 0.08 ? 0.0 : (1.0 - Math.exp(-(u - 0.08) * 9.0)) * SFZ_NORM;
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'rfz': {
      // Veto M-05: reinforced surge peaking near u = 0.22 and settling cleanly to val(1) === endVal
      const sSettle =
        u <= 0.22
          ? 0.15 * (1.0 - Math.cos((Math.PI * u) / 0.22)) * 0.5
          : 0.15 + 0.85 * ((1.0 - Math.exp(-((u - 0.22) / 0.78) * 5.0)) * RFZ_NORM);
      const surge =
        startVal > endVal
          ? (startVal - endVal) * 0.20 * Math.sin(Math.PI * Math.min(1.0, u / 0.44))
          : 0.0;
      val = startVal + (endVal - startVal) * sSettle + surge;
      break;
    }
    case 'subp': {
      const s = Math.min(1.0, u / 0.02);
      val = startVal + (endVal - startVal) * s;
      break;
    }
    case 'linear':
    default: {
      val = startVal + (endVal - startVal) * u;
      break;
    }
  }

  if (microDriftAmount > 0.0) {
    const h1 = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    const h2 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35) >>> 0;
    const phi1 = (h1 / 4294967296.0) * (Math.PI * 2.0);
    const phi2 = (h2 / 4294967296.0) * (Math.PI * 2.0);
    const win = Math.sin(Math.PI * u);
    const drift =
      clamp(microDriftAmount, 0.0, 0.04) *
      win *
      (0.65 * Math.sin(2.0 * Math.PI * u + phi1) + 0.35 * Math.sin(4.0 * Math.PI * u + phi2));
    val += drift;
  }

  // Clamp to [0, 1] when endpoints lie in normalized control space
  if (startVal >= 0.0 && startVal <= 1.0 && endVal >= 0.0 && endVal <= 1.0) {
    return clamp(val, 0.0, 1.0);
  }
  return val;
}

/**
 * Deterministically seeded dynamic curve evaluator supporting BOTH canonical argument orders:
 * - Blueprint order: `evaluateDynamicCurve(u, startVal, endVal, curveType, optionsOrSeed?)`
 * - Constitution order: `evaluateDynamicCurve(curveType, t, startVal, endVal, seedOrOptions?)`
 */
export function evaluateDynamicCurve(
  uRaw: number,
  startVal: number,
  endVal: number,
  curveType: DynamicCurveType,
  options?: DynamicCurveOptions | number
): number;
export function evaluateDynamicCurve(
  curveType: DynamicCurveType,
  uRaw: number,
  startVal: number,
  endVal: number,
  seedOrOptions?: number | DynamicCurveOptions
): number;
export function evaluateDynamicCurve(
  arg0: number | DynamicCurveType,
  arg1: number,
  arg2: number,
  arg3: DynamicCurveType | number,
  arg4?: DynamicCurveOptions | number
): number {
  let uRaw: number;
  let startVal: number;
  let endVal: number;
  let curveType: DynamicCurveType;

  if (typeof arg0 === 'string') {
    curveType = arg0;
    uRaw = arg1;
    startVal = arg2;
    endVal = arg3 as number;
  } else {
    uRaw = arg0;
    startVal = arg1;
    endVal = arg2;
    curveType = arg3 as DynamicCurveType;
  }

  let steepness: number | undefined;
  let seed = 0;
  let microDriftAmount = 0.0;

  if (typeof arg4 === 'number') {
    seed = arg4 | 0;
  } else if (arg4 !== undefined) {
    steepness = arg4.steepness;
    seed = (arg4.seed ?? 0) | 0;
    microDriftAmount = arg4.microDriftAmount ?? 0.0;
  }

  return evaluateDynamicCurveScalar(
    uRaw,
    startVal,
    endVal,
    curveType,
    steepness,
    seed,
    microDriftAmount
  );
}

// ---------------------------------------------------------------------------
// Zero-Allocation RBJ Biquad Writers (Veto M-06 hardened)
// ---------------------------------------------------------------------------

export function writeBiquadBypass(buf: Float64Array, stage: number): void {
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = 1.0;
  buf[o + 1] = 0.0;
  buf[o + 2] = 0.0;
  buf[o + 3] = 0.0;
  buf[o + 4] = 0.0;
}

function writeBiquadLowpassFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const qRaw = BIQUAD_PARAM_SCRATCH[2];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 1000;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  const q0 = Number.isFinite(qRaw) ? qRaw : 0.707;
  const Q = q0 < 0.25 ? 0.25 : q0 > 24.0 ? 24.0 : q0;
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * Q);
  const b0 = (1.0 - cosW0) * 0.5;
  const b1 = 1.0 - cosW0;
  const invA0 = 1.0 / (1.0 + alpha);
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = b0 * invA0;
  buf[o + 1] = b1 * invA0;
  buf[o + 2] = b0 * invA0;
  buf[o + 3] = -2.0 * cosW0 * invA0;
  buf[o + 4] = (1.0 - alpha) * invA0;
}

export function writeBiquadLowpass(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  qRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = qRaw;
  writeBiquadLowpassFromScratch(buf, stage);
}

function writeBiquadHighpassFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const qRaw = BIQUAD_PARAM_SCRATCH[2];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 100;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  const q0 = Number.isFinite(qRaw) ? qRaw : 0.707;
  const Q = q0 < 0.25 ? 0.25 : q0 > 24.0 ? 24.0 : q0;
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * Q);
  const b0 = (1.0 + cosW0) * 0.5;
  const b1 = -(1.0 + cosW0);
  const invA0 = 1.0 / (1.0 + alpha);
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = b0 * invA0;
  buf[o + 1] = b1 * invA0;
  buf[o + 2] = b0 * invA0;
  buf[o + 3] = -2.0 * cosW0 * invA0;
  buf[o + 4] = (1.0 - alpha) * invA0;
}

export function writeBiquadHighpass(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  qRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = qRaw;
  writeBiquadHighpassFromScratch(buf, stage);
}

function writeBiquadBandpassPeakFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const qRaw = BIQUAD_PARAM_SCRATCH[2];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 1000;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  const q0 = Number.isFinite(qRaw) ? qRaw : 1.0;
  const Q = q0 < 0.25 ? 0.25 : q0 > 24.0 ? 24.0 : q0;
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * Q);
  const invA0 = 1.0 / (1.0 + alpha);
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = alpha * invA0;
  buf[o + 1] = 0.0;
  buf[o + 2] = -alpha * invA0;
  buf[o + 3] = -2.0 * cosW0 * invA0;
  buf[o + 4] = (1.0 - alpha) * invA0;
}

export function writeBiquadBandpassPeak(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  qRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = qRaw;
  writeBiquadBandpassPeakFromScratch(buf, stage);
}

function writeBiquadPeakingEqFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const qRaw = BIQUAD_PARAM_SCRATCH[2];
  const gainDbRaw = BIQUAD_PARAM_SCRATCH[3];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 1000;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  const q0 = Number.isFinite(qRaw) ? qRaw : 1.5;
  const Q = q0 < 0.25 ? 0.25 : q0 > 24.0 ? 24.0 : q0;
  const g0 = Number.isFinite(gainDbRaw) ? gainDbRaw : 0;
  const gainDb = g0 < -36.0 ? -36.0 : g0 > 36.0 ? 36.0 : g0;
  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * Q);
  const alphaMulA = alpha * A;
  const alphaDivA = alpha / A;
  const invA0 = 1.0 / (1.0 + alphaDivA);
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = (1.0 + alphaMulA) * invA0;
  buf[o + 1] = -2.0 * cosW0 * invA0;
  buf[o + 2] = (1.0 - alphaMulA) * invA0;
  buf[o + 3] = -2.0 * cosW0 * invA0;
  buf[o + 4] = (1.0 - alphaDivA) * invA0;
}

export function writeBiquadPeakingEq(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  qRaw: number,
  gainDbRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = qRaw;
  BIQUAD_PARAM_SCRATCH[3] = gainDbRaw;
  writeBiquadPeakingEqFromScratch(buf, stage);
}

function writeBiquadNotchFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const qRaw = BIQUAD_PARAM_SCRATCH[2];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 1000;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  const q0 = Number.isFinite(qRaw) ? qRaw : 4.0;
  const Q = q0 < 0.25 ? 0.25 : q0 > 24.0 ? 24.0 : q0;
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2.0 * Q);
  const invA0 = 1.0 / (1.0 + alpha);
  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = invA0;
  buf[o + 1] = -2.0 * cosW0 * invA0;
  buf[o + 2] = invA0;
  buf[o + 3] = -2.0 * cosW0 * invA0;
  buf[o + 4] = (1.0 - alpha) * invA0;
}

export function writeBiquadNotch(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  qRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = qRaw;
  writeBiquadNotchFromScratch(buf, stage);
}

function writeBiquadLowShelfFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const sRaw = BIQUAD_PARAM_SCRATCH[2];
  const gainDbRaw = BIQUAD_PARAM_SCRATCH[3];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 300;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  // Veto M-06: strict S in [0.1, 1.0] and Math.max(0, ...) inside sqrt
  const s0 = Number.isFinite(sRaw) ? sRaw : 0.75;
  const S = s0 < 0.1 ? 0.1 : s0 > 1.0 ? 1.0 : s0;
  const g0 = Number.isFinite(gainDbRaw) ? gainDbRaw : 0;
  const gainDb = g0 < -36.0 ? -36.0 : g0 > 36.0 ? 36.0 : g0;
  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const radicand = Math.max(0.0, (A + 1.0 / A) * (1.0 / S - 1.0) + 2.0);
  const alpha = sinW0 * 0.5 * Math.sqrt(radicand);
  const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
  const aPlus = A + 1.0;
  const aMinus = A - 1.0;

  const b0 = A * (aPlus - aMinus * cosW0 + twoSqrtAAlpha);
  const b1 = 2.0 * A * (aMinus - aPlus * cosW0);
  const b2 = A * (aPlus - aMinus * cosW0 - twoSqrtAAlpha);
  const a0 = aPlus + aMinus * cosW0 + twoSqrtAAlpha;
  const a1 = -2.0 * (aMinus + aPlus * cosW0);
  const a2 = aPlus + aMinus * cosW0 - twoSqrtAAlpha;
  const invA0 = 1.0 / a0;

  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = b0 * invA0;
  buf[o + 1] = b1 * invA0;
  buf[o + 2] = b2 * invA0;
  buf[o + 3] = a1 * invA0;
  buf[o + 4] = a2 * invA0;
}

export function writeBiquadLowShelf(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  sRaw: number,
  gainDbRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = sRaw;
  BIQUAD_PARAM_SCRATCH[3] = gainDbRaw;
  writeBiquadLowShelfFromScratch(buf, stage);
}

function writeBiquadHighShelfFromScratch(buf: Float64Array, stage: number): void {
  const srRaw = BIQUAD_PARAM_SCRATCH[0];
  const fcRaw = BIQUAD_PARAM_SCRATCH[1];
  const sRaw = BIQUAD_PARAM_SCRATCH[2];
  const gainDbRaw = BIQUAD_PARAM_SCRATCH[3];
  const sr = srRaw > 8000 ? srRaw : 8000;
  const maxFc = sr * 0.46;
  const fc0 = Number.isFinite(fcRaw) ? fcRaw : 2500;
  const fc = fc0 < 20 ? 20 : fc0 > maxFc ? maxFc : fc0;
  // Veto M-06: strict S in [0.1, 1.0] and Math.max(0, ...) inside sqrt
  const s0 = Number.isFinite(sRaw) ? sRaw : 0.75;
  const S = s0 < 0.1 ? 0.1 : s0 > 1.0 ? 1.0 : s0;
  const g0 = Number.isFinite(gainDbRaw) ? gainDbRaw : 0;
  const gainDb = g0 < -36.0 ? -36.0 : g0 > 36.0 ? 36.0 : g0;
  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (2.0 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const radicand = Math.max(0.0, (A + 1.0 / A) * (1.0 / S - 1.0) + 2.0);
  const alpha = sinW0 * 0.5 * Math.sqrt(radicand);
  const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
  const aPlus = A + 1.0;
  const aMinus = A - 1.0;

  const b0 = A * (aPlus + aMinus * cosW0 + twoSqrtAAlpha);
  const b1 = -2.0 * A * (aMinus + aPlus * cosW0);
  const b2 = A * (aPlus + aMinus * cosW0 - twoSqrtAAlpha);
  const a0 = aPlus - aMinus * cosW0 + twoSqrtAAlpha;
  const a1 = 2.0 * (aMinus - aPlus * cosW0);
  const a2 = aPlus - aMinus * cosW0 - twoSqrtAAlpha;
  const invA0 = 1.0 / a0;

  const o = stage * BIQUAD_COEFF_STRIDE;
  buf[o] = b0 * invA0;
  buf[o + 1] = b1 * invA0;
  buf[o + 2] = b2 * invA0;
  buf[o + 3] = a1 * invA0;
  buf[o + 4] = a2 * invA0;
}

export function writeBiquadHighShelf(
  buf: Float64Array,
  stage: number,
  sampleRate: number,
  fcRaw: number,
  sRaw: number,
  gainDbRaw: number
): void {
  BIQUAD_PARAM_SCRATCH[0] = sampleRate;
  BIQUAD_PARAM_SCRATCH[1] = fcRaw;
  BIQUAD_PARAM_SCRATCH[2] = sRaw;
  BIQUAD_PARAM_SCRATCH[3] = gainDbRaw;
  writeBiquadHighShelfFromScratch(buf, stage);
}

/**
 * Exact closed-form analytical transfer magnitude (dB) of active signal stages 0..8
 * in `state.coeffsCurr` at frequency `freqHz`.
 */
export function evaluateBiquadBankMagnitudeDb(
  state: OrchestralDynamicsVoiceState,
  freqHz: number,
  sampleRate: number
): number {
  const sr = Math.max(8000, sampleRate);
  const w = (2.0 * Math.PI * freqHz) / sr;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2.0 * w);
  const s2 = Math.sin(2.0 * w);
  const coeffs = state.coeffsInitialized ? state.coeffsCurr : state.coeffsTarget;
  const mask = state.activeStageMask;
  let totalDb = 0.0;

  for (let m = 0; m < 9; m++) {
    if ((mask & (1 << m)) === 0) continue;
    const o = m * BIQUAD_COEFF_STRIDE;
    const b0 = coeffs[o];
    const b1 = coeffs[o + 1];
    const b2 = coeffs[o + 2];
    const a1 = coeffs[o + 3];
    const a2 = coeffs[o + 4];
    const numRe = b0 + b1 * c1 + b2 * c2;
    const numIm = -b1 * s1 - b2 * s2;
    const denRe = 1.0 + a1 * c1 + a2 * c2;
    const denIm = -a1 * s1 - a2 * s2;
    const magSq = (numRe * numRe + numIm * numIm) / (denRe * denRe + denIm * denIm + 1e-30);
    totalDb += 10.0 * Math.log10(magSq + 1e-24);
  }
  return totalDb;
}

// ---------------------------------------------------------------------------
// Pre-Allocated Voice State & Pool
// ---------------------------------------------------------------------------

export function createOrchestralDynamicsVoiceState(
  sampleRate: number,
  seed: number = 0x12345678
): OrchestralDynamicsVoiceState {
  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  const state: OrchestralDynamicsVoiceState = {
    sampleRate: sr,
    invSampleRate: 1.0 / sr,
    coeffsCurr: new Float64Array(BIQUAD_STAGE_COUNT * BIQUAD_COEFF_STRIDE),
    coeffsTarget: new Float64Array(BIQUAD_STAGE_COUNT * BIQUAD_COEFF_STRIDE),
    coeffsStep: new Float64Array(BIQUAD_STAGE_COUNT * BIQUAD_COEFF_STRIDE),
    zStateL: new Float64Array(BIQUAD_STAGE_COUNT * BIQUAD_STATE_STRIDE),
    zStateR: new Float64Array(BIQUAD_STAGE_COUNT * BIQUAD_STATE_STRIDE),
    scalars: new Float64Array(SCALAR_SLOT_COUNT),
    layerWeights: new Float32Array(LAYER_WEIGHT_COUNT),
    harpRing: new Float32Array(HARP_RING_SIZE),
    harpCombLp: new Float32Array(HARP_TAP_COUNT),
    harpTapDelays: new Float32Array(HARP_TAP_COUNT),
    harpTapGains: new Float32Array(HARP_TAP_COUNT),
    harpWriteIdx: 0,
    noiseSeed: (seed | 0) || 0x13579bdf,
    activeStageMask: 0,
    coeffsInitialized: false,
    noiseTriggered: false,
    lastFilterConfigKey: -1,
    filterRampRemaining: 0,
    coeffsDirty: true,
  };
  resetOrchestralDynamicsVoiceState(state, seed);
  return state;
}

/** Resets all voice state in-place with ZERO heap allocations (Veto M-06 unity bypass init). */
export function resetOrchestralDynamicsVoiceState(
  state: OrchestralDynamicsVoiceState,
  seed: number = 0x12345678
): void {
  for (let s = 0; s < BIQUAD_STAGE_COUNT; s++) {
    writeBiquadBypass(state.coeffsCurr, s);
    writeBiquadBypass(state.coeffsTarget, s);
  }
  state.coeffsStep.fill(0);
  state.zStateL.fill(0);
  state.zStateR.fill(0);
  state.scalars.fill(0);
  state.scalars[SCALAR_COL_LEGNO_ENV] = 1.0;
  state.scalars[SCALAR_LAST_F0_HZ] = -1.0;
  state.scalars[SCALAR_LAST_D_COEFF] = -1.0;
  state.scalars[SCALAR_CACHE_D] = -1.0;
  state.scalars[SCALAR_CACHE_FORMANT_SCALE] = -1.0;
  state.scalars[SCALAR_CACHE_F0_HZ] = -1.0;
  state.scalars[SCALAR_CACHE_CUT_MOD] = -1.0;
  state.layerWeights.fill(0);
  state.layerWeights[0] = 1.0;
  state.harpRing.fill(0);
  state.harpCombLp.fill(0);
  state.harpTapDelays.fill(64.0);
  state.harpTapGains.fill(0.85);
  state.harpWriteIdx = 0;
  state.noiseSeed = (seed | 0) || 0x13579bdf;
  state.activeStageMask = 0;
  state.coeffsInitialized = false;
  state.noiseTriggered = false;
  state.lastFilterConfigKey = -1;
  state.filterRampRemaining = 0;
  state.coeffsDirty = true;
}

export class OrchestralDynamicsVoicePool {
  public readonly capacity: number;
  public readonly sampleRate: number;
  private readonly states: OrchestralDynamicsVoiceState[];
  private readonly freeSlots: Int32Array;
  private readonly inUse: Uint8Array;
  private freeTop: number;

  constructor(capacity: number = 128, sampleRate: number = 48000) {
    this.capacity = Math.max(1, capacity | 0);
    this.sampleRate = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
    this.states = new Array<OrchestralDynamicsVoiceState>(this.capacity);
    this.freeSlots = new Int32Array(this.capacity);
    this.inUse = new Uint8Array(this.capacity);
    this.freeTop = this.capacity;
    for (let i = 0; i < this.capacity; i++) {
      this.states[i] = createOrchestralDynamicsVoiceState(this.sampleRate, 0x57200001 + i);
      this.freeSlots[i] = this.capacity - 1 - i;
    }
  }

  public acquire(seed: number = 0x12345678): number {
    if (this.freeTop <= 0) return -1;
    const slot = this.freeSlots[--this.freeTop];
    this.inUse[slot] = 1;
    resetOrchestralDynamicsVoiceState(this.states[slot], seed);
    return slot;
  }

  public getState(slot: number): OrchestralDynamicsVoiceState {
    return this.states[slot];
  }

  public release(slot: number): void {
    if (slot < 0 || slot >= this.capacity || this.inUse[slot] === 0) return;
    this.inUse[slot] = 0;
    this.freeSlots[this.freeTop++] = slot;
  }

  public getActiveCount(): number {
    return this.capacity - this.freeTop;
  }

  public resetAll(): void {
    this.freeTop = this.capacity;
    this.inUse.fill(0);
    for (let i = 0; i < this.capacity; i++) {
      this.freeSlots[i] = this.capacity - 1 - i;
      resetOrchestralDynamicsVoiceState(this.states[i], 0x57200001 + i);
    }
  }
}

// ---------------------------------------------------------------------------
// Zero-Allocation Filter Target Updater
// ---------------------------------------------------------------------------

/**
 * Recomputes target RBJ coefficients for all 10 stages (0..8 signal, 9 excitation noise)
 * and updates harp sympathetic delay/gain taps. Strictly zero heap allocations.
 */
export function updateVoiceFilterTargets(
  state: OrchestralDynamicsVoiceState,
  config: OrchestralDynamicsVoiceConfig,
  control: OrchestralControlFrame,
  subBlockFrames: number = DSP_CONTROL_SUBBLOCK
): void {
  const sr = state.sampleRate;
  const maxFc = sr * 0.46;
  const maxF0 = sr * 0.45;
  const scalars = state.scalars;
  const family = toDynamicsDspFamily(config.family);
  const mute = resolveEffectiveMute(config.mute);
  const bowPos = resolveEffectiveBowPosition(config);

  const dRaw = state.coeffsInitialized
    ? scalars[SCALAR_D_SMOOTH]
    : Number.isFinite(control.dynamics)
      ? control.dynamics
      : 0.5;
  const dSmooth = dRaw < 0.0 ? 0.0 : dRaw > 1.0 ? 1.0 : dRaw;

  const f0Raw = Number.isFinite(config.f0Hz) ? config.f0Hz : 440.0;
  const f0 = f0Raw < 20.0 ? 20.0 : f0Raw > maxF0 ? maxF0 : f0Raw;

  // Veto M-08: formantScale clamped [0.80, 1.25] for RR tilt & coupled vibrato body-formant modulation
  const fsRaw =
    control.formantScale !== undefined && Number.isFinite(control.formantScale)
      ? control.formantScale
      : 1.0;
  const formantScale = fsRaw < 0.80 ? 0.80 : fsRaw > 1.25 ? 1.25 : fsRaw;

  // Vibrato Stage 5 shimmer factor (bypassed when nonVib === true)
  let vibAmt = 0.0;
  if (!config.nonVib) {
    const vRaw = state.coeffsInitialized ? scalars[SCALAR_VIB_SMOOTH] : control.vibrato;
    vibAmt = vRaw < 0.0 ? 0.0 : vRaw > 1.0 ? 1.0 : vRaw;
  }
  let vibShimmer = 1.0;
  if (vibAmt > 1e-4) {
    const p = scalars[SCALAR_VIB_PHASE];
    const q = p + 0.25 - Math.floor(p + 0.25);
    const u = q < 0.5 ? q * 2.0 : (q - 1.0) * 2.0;
    const cs = 4.0 * u * (1.0 - (u < 0.0 ? -u : u));
    const cosVal = cs + 0.225 * (cs * (cs < 0.0 ? -cs : cs) - cs);
    vibShimmer = 1.0 + 0.035 * vibAmt * cosVal;
  }

  // Flutter-tongue Stage 5 cutoff modulation evaluated at sub-block midpoint
  let flutterCutMod = 1.0;
  if (config.flutterTongue) {
    const frRaw =
      Number.isFinite(config.flutterRateHz) && config.flutterRateHz > 0
        ? config.flutterRateHz
        : 20.0;
    const fRate = frRaw < 16.0 ? 16.0 : frRaw > 24.0 ? 24.0 : frRaw;
    const midPhase =
      scalars[SCALAR_FLUTTER_PHASE] + fRate * state.invSampleRate * (subBlockFrames * 0.5);
    const q = midPhase + 0.25 - Math.floor(midPhase + 0.25);
    const u = q < 0.5 ? q * 2.0 : (q - 1.0) * 2.0;
    const cs = 4.0 * u * (1.0 - (u < 0.0 ? -u : u));
    const mMid = 0.5 * (1.0 + (cs + 0.225 * (cs * (cs < 0.0 ? -cs : cs) - cs)));
    const fdRaw = Number.isFinite(config.flutterDepth) ? config.flutterDepth : 0.72;
    const fDepth = fdRaw < 0.0 ? 0.0 : fdRaw > 1.0 ? 1.0 : fdRaw;
    flutterCutMod = 1.0 - fDepth * 0.42 * (1.0 - mMid);
  }

  const cutMod = family === 'harp' ? vibShimmer : flutterCutMod * vibShimmer;
  const hrRaw = Number.isFinite(config.harpResonance) ? config.harpResonance : 0.0;
  const harpRes = hrRaw < 0.0 ? 0.0 : hrRaw > 1.0 ? 1.0 : hrRaw;
  const harpActive = family === 'harp' || harpRes > 0.0;

  const configKey =
    (encodeFamilyCode(family) & 7) |
    ((encodePresetCode(config.preset) & 31) << 3) |
    ((encodeMuteCode(mute) & 7) << 8) |
    ((encodeBowCode(bowPos) & 7) << 11) |
    (harpActive ? 1 << 14 : 0);

  // Per-voice dirty-check: skip all 10 RBJ biquad recomputations when inputs are steady within 1e-4
  if (
    state.filterRampRemaining === 0 &&
    state.lastFilterConfigKey === configKey &&
    Math.abs(dSmooth - scalars[SCALAR_CACHE_D]) <= FILTER_DIRTY_EPS &&
    Math.abs(formantScale - scalars[SCALAR_CACHE_FORMANT_SCALE]) <= FILTER_DIRTY_EPS &&
    Math.abs(f0 - scalars[SCALAR_CACHE_F0_HZ]) <= FILTER_DIRTY_EPS &&
    Math.abs(cutMod - scalars[SCALAR_CACHE_CUT_MOD]) <= FILTER_DIRTY_EPS
  ) {
    state.coeffsDirty = false;
    return;
  }

  const targets = state.coeffsTarget;
  const curr = state.coeffsCurr;
  const prevMask = state.activeStageMask;
  const scratch = BIQUAD_PARAM_SCRATCH;
  scratch[0] = sr;

  let mask = 0;

  // Initialize Stages 0..5 to bypass first (Veto M-06)
  for (let s = 0; s < 6; s++) {
    writeBiquadBypass(targets, s);
  }

  // ---- Family-Specific Stages 0..5 & Stage 9 (Excitation Noise BPF) ----
  if (family === 'brass') {
    const spec = BRASS_PRESET_TABLE[config.preset] ?? BRASS_PRESET_TABLE.trombone;
    const B =
      spec.betaInst * Math.pow(dSmooth, 1.65) + (mute === 'stopped' ? 0.28 : 0.0);

    // Stage 0: Bell Flare Presence High-Shelf
    const flareDb = spec.bellFlareMaxDb * Math.min(1.35, B);
    if (Math.abs(flareDb) > 0.02) {
      scratch[1] = spec.bellFlareHz * formantScale;
      scratch[2] = 0.75;
      scratch[3] = flareDb;
      writeBiquadHighShelfFromScratch(targets, 0);
      mask |= 1 << 0;
    }

    // Stage 5: Dynamic Bell Cutoff LPF
    let fBell = spec.fMin * Math.pow(spec.fMax / spec.fMin, Math.pow(dSmooth, 0.85));
    // Veto M-03: Hand-stopped horn opens high-frequency metallic radiation so 6.8 kHz peak >= +6 dB
    if (mute === 'stopped') {
      fBell = Math.min(maxFc, Math.max(fBell * 2.2, 11500.0));
    }
    const fBellMod = fBell * cutMod;
    fBell = fBellMod < 180.0 ? 180.0 : fBellMod > maxFc ? maxFc : fBellMod;
    const qBell = 0.72 + 0.30 * dSmooth;
    scratch[1] = fBell;
    scratch[2] = qBell;
    writeBiquadLowpassFromScratch(targets, 5);
    mask |= 1 << 5;

    // Stage 9: Lip-buzz tonguing transient BPF
    scratch[1] = spec.tonguingHz;
    scratch[2] = 1.3;
    writeBiquadBandpassPeakFromScratch(targets, 9);
  } else if (family === 'bowed_strings') {
    const spec = STRING_BODY_TABLE[config.preset] ?? STRING_BODY_TABLE.violin;
    const bodyScale = bowPos === 'harmonics' ? 0.30 : 1.0;
    const bhOffsetDb =
      bowPos === 'sul_pont' ? 2.5 : bowPos === 'sul_tasto' ? -3.0 : 0.0;

    // Stages 0..2: Fixed-Hz Instrument Body Formants (scaled by formantScale for RR/vib)
    scratch[1] = spec.p1Hz * formantScale;
    scratch[2] = spec.p1Q;
    scratch[3] = spec.p1Db * bodyScale;
    writeBiquadPeakingEqFromScratch(targets, 0);

    scratch[1] = spec.p2Hz * formantScale;
    scratch[2] = spec.p2Q;
    scratch[3] = spec.p2Db * bodyScale;
    writeBiquadPeakingEqFromScratch(targets, 1);

    scratch[1] = spec.bhHz * formantScale;
    scratch[2] = spec.bhQ;
    scratch[3] = (spec.bhDb + bhOffsetDb) * bodyScale;
    writeBiquadPeakingEqFromScratch(targets, 2);
    mask |= (1 << 0) | (1 << 1) | (1 << 2);

    // Stages 3..4: Bow-Position Spectral Tilt / Techniques
    let rosinHz = spec.rosinHz;
    let rosinQ = spec.rosinQ;
    let lpfCut = spec.fMin * Math.pow(spec.fMax / spec.fMin, Math.pow(dSmooth, 0.85));

    if (bowPos === 'sul_pont') {
      scratch[1] = 360.0;
      scratch[2] = 0.8;
      scratch[3] = -6.5;
      writeBiquadLowShelfFromScratch(targets, 3);
      scratch[1] = 2200.0;
      scratch[2] = 0.7;
      scratch[3] = 7.5;
      writeBiquadHighShelfFromScratch(targets, 4);
      mask |= (1 << 3) | (1 << 4);
      lpfCut = Math.min(16000.0, lpfCut * 1.25);
      rosinHz = Math.min(4400.0, rosinHz + 600.0);
    } else if (bowPos === 'sul_tasto') {
      scratch[1] = 320.0;
      scratch[2] = 0.8;
      scratch[3] = 3.0;
      writeBiquadLowShelfFromScratch(targets, 3);
      scratch[1] = 1350.0;
      scratch[2] = 0.7;
      scratch[3] = -8.5;
      writeBiquadHighShelfFromScratch(targets, 4);
      mask |= (1 << 3) | (1 << 4);
      lpfCut = Math.min(3200.0, lpfCut);
      rosinHz = Math.max(1500.0, rosinHz - 450.0);
    } else if (bowPos === 'col_legno') {
      scratch[1] = 260.0;
      scratch[2] = 0.8;
      writeBiquadHighpassFromScratch(targets, 3);
      scratch[1] = 1850.0;
      scratch[2] = 2.4;
      scratch[3] = 6.5;
      writeBiquadPeakingEqFromScratch(targets, 4);
      mask |= (1 << 3) | (1 << 4);
      rosinHz = 1850.0;
      rosinQ = 2.2;
    } else if (bowPos === 'harmonics') {
      // Veto M-08: lower clamp floor to 220/260 Hz so f0=220 Hz achieves >= 10 dB upper-harmonic cut
      const h1Raw = f0 * 1.55;
      const hCut1 = h1Raw < 220.0 ? 220.0 : h1Raw > 4800.0 ? 4800.0 : h1Raw;
      const h2Raw = f0 * 1.75;
      const hCut2 = h2Raw < 260.0 ? 260.0 : h2Raw > 5200.0 ? 5200.0 : h2Raw;
      scratch[1] = hCut1;
      scratch[2] = 0.72;
      writeBiquadLowpassFromScratch(targets, 3);
      scratch[1] = hCut2;
      scratch[2] = 0.72;
      writeBiquadLowpassFromScratch(targets, 4);
      mask |= (1 << 3) | (1 << 4);
      rosinHz = 4100.0;
    } else if (spec.hasWarmShelf) {
      // G-03: Cello warm shelf in Stage 3 ONLY on normal arco bowing
      scratch[1] = 175.0;
      scratch[2] = 0.75;
      scratch[3] = 2.5;
      writeBiquadLowShelfFromScratch(targets, 3);
      mask |= 1 << 3;
    }

    // Stage 5: Dynamic Timbre LPF
    const lpfMod = lpfCut * cutMod;
    lpfCut = lpfMod < 220.0 ? 220.0 : lpfMod > maxFc ? maxFc : lpfMod;
    scratch[1] = lpfCut;
    scratch[2] = 0.707;
    writeBiquadLowpassFromScratch(targets, 5);
    mask |= 1 << 5;

    // Stage 9: Velocity-scaled rosin / wood-tap BPF
    scratch[1] = rosinHz;
    scratch[2] = rosinQ;
    writeBiquadBandpassPeakFromScratch(targets, 9);
  } else if (family === 'woodwinds') {
    const spec = WOODWIND_PRESET_TABLE[config.preset] ?? WOODWIND_PRESET_TABLE.flute;

    if (spec.f1Hz > 0) {
      scratch[1] = spec.f1Hz * formantScale;
      scratch[2] = spec.f1Q;
      scratch[3] = spec.f1Db;
      writeBiquadPeakingEqFromScratch(targets, 0);
      mask |= 1 << 0;
    }
    if (spec.f2Hz > 0) {
      scratch[1] = spec.f2Hz * formantScale;
      scratch[2] = spec.f2Q;
      scratch[3] = spec.f2Db;
      writeBiquadPeakingEqFromScratch(targets, 1);
      mask |= 1 << 1;
    }
    if (spec.s2Mode === 'hpf') {
      scratch[1] = spec.s2Hz;
      scratch[2] = spec.s2Q;
      writeBiquadHighpassFromScratch(targets, 2);
      mask |= 1 << 2;
    } else if (spec.s2Mode === 'peak') {
      scratch[1] = spec.s2Hz * formantScale;
      scratch[2] = spec.s2Q;
      scratch[3] = spec.s2Db;
      writeBiquadPeakingEqFromScratch(targets, 2);
      mask |= 1 << 2;
    }
    if (spec.s3Mode === 'hpf') {
      scratch[1] = spec.s3Hz;
      scratch[2] = spec.s3Q;
      writeBiquadHighpassFromScratch(targets, 3);
      mask |= 1 << 3;
    } else if (spec.s3Mode === 'lowshelf') {
      scratch[1] = spec.s3Hz;
      scratch[2] = spec.s3Q;
      scratch[3] = spec.s3Db;
      writeBiquadLowShelfFromScratch(targets, 3);
      mask |= 1 << 3;
    }

    // Stage 5: Dynamic Timbre LPF (+ flutter-tongue cutoff modulation)
    const lpfRaw =
      spec.fMin * Math.pow(spec.fMax / spec.fMin, Math.pow(dSmooth, 0.85)) * cutMod;
    const lpfCut = lpfRaw < 250.0 ? 250.0 : lpfRaw > maxFc ? maxFc : lpfRaw;
    scratch[1] = lpfCut;
    scratch[2] = 0.72;
    writeBiquadLowpassFromScratch(targets, 5);
    mask |= 1 << 5;

    // Stage 9: Flute air chiff / double-reed tonguing BPF
    scratch[1] = spec.chiffHz;
    scratch[2] = spec.chiffQ;
    writeBiquadBandpassPeakFromScratch(targets, 9);
  } else if (family === 'harp') {
    // Gentle harp soundboard warmth + dynamic LPF
    scratch[1] = 260.0 * formantScale;
    scratch[2] = 1.4;
    scratch[3] = 2.0;
    writeBiquadPeakingEqFromScratch(targets, 0);
    const lpfRaw =
      2400.0 * Math.pow(13500.0 / 2400.0, Math.pow(dSmooth, 0.85)) * cutMod;
    const lpfCut = lpfRaw < 300.0 ? 300.0 : lpfRaw > maxFc ? maxFc : lpfRaw;
    scratch[1] = lpfCut;
    scratch[2] = 0.707;
    writeBiquadLowpassFromScratch(targets, 5);
    mask |= (1 << 0) | (1 << 5);
    scratch[1] = 2800.0;
    scratch[2] = 1.2;
    writeBiquadBandpassPeakFromScratch(targets, 9);
  } else {
    // Percussion / Choir / Keyboard: gentle dynamic timbre LPF only
    const lpfRaw =
      1800.0 * Math.pow(14000.0 / 1800.0, Math.pow(dSmooth, 0.85)) * cutMod;
    const lpfCut = lpfRaw < 250.0 ? 250.0 : lpfRaw > maxFc ? maxFc : lpfRaw;
    scratch[1] = lpfCut;
    scratch[2] = 0.707;
    writeBiquadLowpassFromScratch(targets, 5);
    mask |= 1 << 5;
    scratch[1] = 2500.0;
    scratch[2] = 1.2;
    writeBiquadBandpassPeakFromScratch(targets, 9);
  }

  // ---- Stages 6..8: Orthogonal 5-Mute Filter Bank ----
  writeBiquadBypass(targets, 6);
  writeBiquadBypass(targets, 7);
  writeBiquadBypass(targets, 8);

  if (mute === 'con_sord') {
    scratch[1] = 350.0;
    scratch[2] = 0.65;
    scratch[3] = -6.5;
    writeBiquadHighShelfFromScratch(targets, 6);
    scratch[1] = 690.0;
    scratch[2] = 2.6;
    scratch[3] = 5.5;
    writeBiquadPeakingEqFromScratch(targets, 7);
    scratch[1] = 4600.0;
    scratch[2] = 0.707;
    writeBiquadLowpassFromScratch(targets, 8);
    mask |= (1 << 6) | (1 << 7) | (1 << 8);
  } else if (mute === 'straight_mute') {
    scratch[1] = 400.0;
    scratch[2] = 0.75;
    writeBiquadHighpassFromScratch(targets, 6);
    scratch[1] = 2400.0;
    scratch[2] = 2.2;
    scratch[3] = 9.0;
    writeBiquadPeakingEqFromScratch(targets, 7);
    scratch[1] = 3150.0;
    scratch[2] = 3.0;
    scratch[3] = 4.0;
    writeBiquadPeakingEqFromScratch(targets, 8);
    mask |= (1 << 6) | (1 << 7) | (1 << 8);
  } else if (mute === 'cup_mute') {
    scratch[1] = 380.0;
    scratch[2] = 0.8;
    scratch[3] = -5.0;
    writeBiquadLowShelfFromScratch(targets, 6);
    scratch[1] = 1200.0;
    scratch[2] = 2.2;
    scratch[3] = 6.5;
    writeBiquadPeakingEqFromScratch(targets, 7);
    scratch[1] = 2100.0;
    scratch[2] = 0.78;
    writeBiquadLowpassFromScratch(targets, 8);
    mask |= (1 << 6) | (1 << 7) | (1 << 8);
  } else if (mute === 'harmon_mute') {
    scratch[1] = 820.0;
    scratch[2] = 0.85;
    writeBiquadHighpassFromScratch(targets, 6);
    scratch[1] = 2250.0;
    scratch[2] = 4.2;
    scratch[3] = 10.5;
    writeBiquadPeakingEqFromScratch(targets, 7);
    scratch[1] = 3500.0;
    scratch[2] = 0.85;
    writeBiquadLowpassFromScratch(targets, 8);
    mask |= (1 << 6) | (1 << 7) | (1 << 8);
  } else if (mute === 'stopped') {
    const fnRaw = f0 > 20 ? 2.0 * f0 : 520.0;
    const fNotch = fnRaw < 220.0 ? 220.0 : fnRaw > 2400.0 ? 2400.0 : fnRaw;
    scratch[1] = fNotch;
    scratch[2] = 4.5;
    scratch[3] = -11.5;
    writeBiquadPeakingEqFromScratch(targets, 6);
    scratch[1] = 6800.0;
    scratch[2] = 3.5;
    scratch[3] = 9.5;
    writeBiquadPeakingEqFromScratch(targets, 7);
    scratch[1] = 320.0;
    scratch[2] = 0.8;
    scratch[3] = -4.0;
    writeBiquadLowShelfFromScratch(targets, 8);
    mask |= (1 << 6) | (1 << 7) | (1 << 8);
  }

  // Veto M-06: clear delay states & snap to bypass on 0 -> 1 stage activation
  if (state.coeffsInitialized) {
    const newlyEnabled = mask & ~prevMask;
    if (newlyEnabled !== 0) {
      for (let s = 0; s < 9; s++) {
        if ((newlyEnabled & (1 << s)) !== 0) {
          writeBiquadBypass(curr, s);
          const zo = s * BIQUAD_STATE_STRIDE;
          state.zStateL[zo] = 0.0;
          state.zStateL[zo + 1] = 0.0;
          state.zStateR[zo] = 0.0;
          state.zStateR[zo + 1] = 0.0;
        }
      }
    }
  }
  state.activeStageMask = mask;

  // ---- Harp 6-Line Sympathetic Resonance Taps (Veto M-01) ----
  if (harpActive) {
    const f0Changed = Math.abs(f0 - scalars[SCALAR_LAST_F0_HZ]) > 0.05;
    const dChanged = Math.abs(dSmooth - scalars[SCALAR_LAST_D_COEFF]) > 0.02;
    if (f0Changed || dChanged) {
      const decayScale = 0.85 + 0.30 * dSmooth;
      const maxDelay = HARP_LINE_SIZE - 4;
      for (let k = 0; k < HARP_TAP_COUNT; k++) {
        const dkRaw = sr / (f0 * HARP_RATIOS[k]);
        const dk = dkRaw < 16.0 ? 16.0 : dkRaw > maxDelay ? maxDelay : dkRaw;
        state.harpTapDelays[k] = dk;
        const rt60Sec = HARP_BASE_DECAY_SEC[k] * decayScale;
        const gkRaw = Math.pow(0.001, dk / (sr * rt60Sec));
        state.harpTapGains[k] = gkRaw < 0.70 ? 0.70 : gkRaw > 0.996 ? 0.996 : gkRaw;
      }
      scalars[SCALAR_LAST_F0_HZ] = f0;
      scalars[SCALAR_LAST_D_COEFF] = dSmooth;
    }
  }

  // Update dynamic layer weights in-place (zero float64 call-boundary boxing)
  scratch[0] = dSmooth;
  computeDynamicLayerWeightsFromScratch(state.layerWeights);

  state.lastFilterConfigKey = configKey;
  scalars[SCALAR_CACHE_D] = dSmooth;
  scalars[SCALAR_CACHE_FORMANT_SCALE] = formantScale;
  scalars[SCALAR_CACHE_F0_HZ] = f0;
  scalars[SCALAR_CACHE_CUT_MOD] = cutMod;
  state.coeffsDirty = true;
  if (state.coeffsInitialized) {
    state.filterRampRemaining = subBlockFrames > 0 ? subBlockFrames | 0 : DSP_CONTROL_SUBBLOCK;
  }
}

// ---------------------------------------------------------------------------
// Main Zero-Allocation Block DSP Kernel
// ---------------------------------------------------------------------------

/**
 * Processes an audio block in-place through the 10-stage orchestral dynamics DSP chain.
 * Supports stereo (`right !== null`) and mono (`right === null`).
 * Strictly ZERO heap allocations.
 */
export function processOrchestralDynamicsBlock(
  state: OrchestralDynamicsVoiceState,
  left: Float32Array,
  right: Float32Array | null,
  startFrame: number,
  frameCount: number,
  config: OrchestralDynamicsVoiceConfig,
  control: OrchestralControlFrame
): void {
  if (frameCount <= 0) return;

  const sr = state.sampleRate;
  const invSr = state.invSampleRate;
  const isStereo = right !== null;
  const family = toDynamicsDspFamily(config.family);
  const mute = resolveEffectiveMute(config.mute);
  const bowPos = resolveEffectiveBowPosition(config);

  // G-01: Clamp all control inputs cleanly to prevent NaN/Infinity (inlined: zero float64 boxing)
  const td0 = Number.isFinite(control.dynamics) ? control.dynamics : 0.5;
  const targetD = td0 < 0.0 ? 0.0 : td0 > 1.0 ? 1.0 : td0;
  const re0 = Number.isFinite(control.expression) ? control.expression : 1.0;
  const rawExpr = re0 < 0.0 ? 0.0 : re0 > 1.0 ? 1.0 : re0;
  const targetExprGain =
    rawExpr <= 1e-6 ? 0.0 : rawExpr >= 1.0 ? 1.0 : rawExpr * Math.pow(10, -1.8 * (1.0 - rawExpr));
  let targetVib = 0.0;
  if (!config.nonVib) {
    const tv0 = Number.isFinite(control.vibrato) ? control.vibrato : 0.0;
    targetVib = tv0 < 0.0 ? 0.0 : tv0 > 1.0 ? 1.0 : tv0;
  }
  const vel0 = Number.isFinite(config.velocity) ? config.velocity : 0.7;
  const vel = vel0 < 0.0 ? 0.0 : vel0 > 1.0 ? 1.0 : vel0;

  // Brassiness Potential B(D) target
  let targetBrassB = 0.0;
  let brassSpec: BrassPresetSpec | null = null;
  if (family === 'brass') {
    brassSpec = BRASS_PRESET_TABLE[config.preset] ?? BRASS_PRESET_TABLE.trombone;
    targetBrassB =
      brassSpec.betaInst * Math.pow(targetD, 1.65) + (mute === 'stopped' ? 0.28 : 0.0);
  }

  // Cold-start initialization of 1-pole smoothers so block 0 has zero unwanted ramp-from-0
  const scalars = state.scalars;
  if (!state.coeffsInitialized) {
    scalars[SCALAR_D_SMOOTH] = targetD;
    scalars[SCALAR_E_SMOOTH] = targetExprGain;
    scalars[SCALAR_VIB_SMOOTH] = targetVib;
    scalars[SCALAR_BRASS_B_SMOOTH] = targetBrassB;
  }

  // One-shot note-on excitation noise burst arming (V-scaled attack transient)
  let noiseDecayMul = 1.0;
  let noiseAttackInc = 1.0 / (0.003 * sr);
  let noiseFloor = 0.0;
  let colLegnoDecayMul = 1.0;
  let hasNoiseExcitation = false;

  if (vel <= 1e-6) {
    // Silent velocity (e.g. linear impulse response verification): disable stochastic noise floor
    hasNoiseExcitation = false;
    if (!state.noiseTriggered) {
      scalars[SCALAR_NOISE_ENV] = 0.0;
      scalars[SCALAR_NOISE_ATTACK] = 1.0;
      state.noiseTriggered = true;
    }
  } else if (family === 'bowed_strings') {
    hasNoiseExcitation = true;
    const bowRosinScale =
      bowPos === 'sul_pont'
        ? 1.6
        : bowPos === 'sul_tasto'
          ? 0.45
          : bowPos === 'harmonics'
            ? 0.22
            : 1.0;
    if (bowPos === 'col_legno') {
      const decaySec = 0.016;
      noiseDecayMul = Math.exp(-invSr / decaySec);
      noiseFloor = 0.0;
      colLegnoDecayMul = Math.exp(-invSr / 0.038);
      if (!state.noiseTriggered) {
        scalars[SCALAR_NOISE_ENV] = 0.55 * Math.pow(vel, 1.2);
        scalars[SCALAR_NOISE_ATTACK] = 0.0;
        scalars[SCALAR_COL_LEGNO_ENV] = 1.0;
        state.noiseTriggered = true;
      }
    } else {
      const decaySec = 0.068 - 0.036 * vel;
      noiseDecayMul = Math.exp(-invSr / decaySec);
      noiseFloor =
        bowPos === 'harmonics'
          ? 0.005
          : 0.012 * (0.35 + 0.65 * targetD) * bowRosinScale;
      if (!state.noiseTriggered) {
        scalars[SCALAR_NOISE_ENV] = (0.015 + 0.38 * Math.pow(vel, 1.45)) * bowRosinScale;
        scalars[SCALAR_NOISE_ATTACK] = 0.0;
        state.noiseTriggered = true;
      }
    }
  } else if (family === 'woodwinds') {
    hasNoiseExcitation = true;
    const wwSpec = WOODWIND_PRESET_TABLE[config.preset] ?? WOODWIND_PRESET_TABLE.flute;
    if (wwSpec.isFluteFamily) {
      const decaySec = 0.075 - 0.035 * vel;
      noiseDecayMul = Math.exp(-invSr / decaySec);
      noiseFloor = 0.022 * (0.45 + 0.55 * targetD);
      if (!state.noiseTriggered) {
        scalars[SCALAR_NOISE_ENV] = 0.02 + 0.45 * Math.pow(vel, 1.45);
        scalars[SCALAR_NOISE_ATTACK] = 0.0;
        state.noiseTriggered = true;
      }
    } else {
      const decaySec = 0.018;
      noiseDecayMul = Math.exp(-invSr / decaySec);
      noiseFloor = 0.004;
      if (!state.noiseTriggered) {
        scalars[SCALAR_NOISE_ENV] = 0.015 + 0.22 * Math.pow(vel, 1.35);
        scalars[SCALAR_NOISE_ATTACK] = 0.0;
        state.noiseTriggered = true;
      }
    }
  } else if (family === 'brass') {
    hasNoiseExcitation = true;
    const decaySec = 0.022;
    noiseDecayMul = Math.exp(-invSr / decaySec);
    noiseFloor = 0.0;
    if (!state.noiseTriggered) {
      scalars[SCALAR_NOISE_ENV] = 0.01 + 0.14 * Math.pow(vel, 1.4);
      scalars[SCALAR_NOISE_ATTACK] = 0.0;
      state.noiseTriggered = true;
    }
  } else if (!state.noiseTriggered) {
    state.noiseTriggered = true;
  }

  // Per-sample 1-pole smoother alphas
  const alphaD = 1.0 - Math.exp(-invSr / 0.012);
  const alphaE = 1.0 - Math.exp(-invSr / (control.expressionFastDrop ? 0.0035 : 0.008));
  const alphaVib = 1.0 - Math.exp(-invSr / 0.015);
  const alphaB = 1.0 - Math.exp(-invSr / 0.010);

  // Brass DC blocker pole at 10 Hz (Veto M-02) & sample-rate slope scale
  const rDc = Math.exp((-2.0 * Math.PI * 10.0) / sr);
  const srSlopeScale = sr / 44100.0;

  // Flutter-tongue LFO params
  const flutterActive = Boolean(config.flutterTongue);
  let flutterInc = 0.0;
  let flutterDepth = 0.0;
  if (flutterActive) {
    const fr0 =
      Number.isFinite(config.flutterRateHz) && config.flutterRateHz > 0
        ? config.flutterRateHz
        : 20.0;
    flutterInc = (fr0 < 16.0 ? 16.0 : fr0 > 24.0 ? 24.0 : fr0) * invSr;
    const fd0 = Number.isFinite(config.flutterDepth) ? config.flutterDepth : 0.72;
    flutterDepth = fd0 < 0.0 ? 0.0 : fd0 > 1.0 ? 1.0 : fd0;
  }

  // Vibrato LFO increment (bypassed when nonVib === true)
  let vibInc = 0.0;
  if (!config.nonVib) {
    const vr0 =
      Number.isFinite(config.vibRateHz) && config.vibRateHz > 0 ? config.vibRateHz : 5.4;
    vibInc = (vr0 < 0.5 ? 0.5 : vr0 > 12.0 ? 12.0 : vr0) * invSr;
  }

  // Harp sympathetic shimmer params (Veto M-01)
  const hr0 = Number.isFinite(config.harpResonance) ? config.harpResonance : 0.0;
  const harpRes = hr0 < 0.0 ? 0.0 : hr0 > 1.0 ? 1.0 : hr0;
  const harpActive = family === 'harp' || harpRes > 0.0;
  let harpDampAlpha = 0.0;
  if (harpActive) {
    const hd0 = 1.0 - Math.exp((-2.0 * Math.PI * 5500.0) / sr);
    harpDampAlpha = hd0 < 0.08 ? 0.08 : hd0 > 0.85 ? 0.85 : hd0;
  }

  const includeDynamicGain = config.includeDynamicGain !== false;
  const isColLegno = family === 'bowed_strings' && bowPos === 'col_legno';
  const isBrass = family === 'brass';

  const coeffsCurr = state.coeffsCurr;
  const coeffsTarget = state.coeffsTarget;
  const coeffsStep = state.coeffsStep;
  const zStateL = state.zStateL;
  const zStateR = state.zStateR;
  const harpRing = state.harpRing;
  const harpCombLp = state.harpCombLp;
  const harpTapDelays = state.harpTapDelays;
  const harpTapGains = state.harpTapGains;

  let smoothD = scalars[SCALAR_D_SMOOTH];
  let smoothE = scalars[SCALAR_E_SMOOTH];
  let smoothVib = scalars[SCALAR_VIB_SMOOTH];
  let smoothB = scalars[SCALAR_BRASS_B_SMOOTH];
  let prevInL = scalars[SCALAR_PREV_IN_L];
  let prevInR = scalars[SCALAR_PREV_IN_R];
  let sqAvgL = scalars[SCALAR_BRASS_SQ_AVG_L];
  let sqAvgR = scalars[SCALAR_BRASS_SQ_AVG_R];
  let dcX1L = scalars[SCALAR_DC_X1_L];
  let dcY1L = scalars[SCALAR_DC_Y1_L];
  let dcX1R = scalars[SCALAR_DC_X1_R];
  let dcY1R = scalars[SCALAR_DC_Y1_R];
  let noiseEnv = scalars[SCALAR_NOISE_ENV];
  let noiseAttack = scalars[SCALAR_NOISE_ATTACK];
  let colLegnoEnv = scalars[SCALAR_COL_LEGNO_ENV];
  let flutterPhase = scalars[SCALAR_FLUTTER_PHASE];
  let vibPhase = scalars[SCALAR_VIB_PHASE];
  let sampleAge = scalars[SCALAR_SAMPLE_AGE];
  let seed = state.noiseSeed | 0;
  let harpW = state.harpWriteIdx & HARP_LINE_MASK;

  let processed = 0;
  while (processed < frameCount) {
    const subLen = Math.min(DSP_CONTROL_SUBBLOCK, frameCount - processed);
    const invSubLen = 1.0 / subLen;

    // Sync scalar state before target update
    scalars[SCALAR_D_SMOOTH] = smoothD;
    scalars[SCALAR_VIB_SMOOTH] = smoothVib;
    scalars[SCALAR_FLUTTER_PHASE] = flutterPhase;
    scalars[SCALAR_VIB_PHASE] = vibPhase;

    updateVoiceFilterTargets(state, config, control, subLen);

    const activeMask = state.activeStageMask;
    let isRamping = false;
    if (!state.coeffsInitialized) {
      for (let i = 0; i < BIQUAD_STAGE_COUNT * BIQUAD_COEFF_STRIDE; i++) {
        coeffsCurr[i] = coeffsTarget[i];
        coeffsStep[i] = 0.0;
      }
      state.coeffsInitialized = true;
      state.coeffsDirty = false;
      state.filterRampRemaining = 0;
    } else if (state.coeffsDirty || state.filterRampRemaining > 0) {
      isRamping = true;
      for (let s = 0; s < BIQUAD_STAGE_COUNT; s++) {
        const o = s * BIQUAD_COEFF_STRIDE;
        if (s < 9 && (activeMask & (1 << s)) === 0) {
          coeffsStep[o] = 0.0;
          coeffsStep[o + 1] = 0.0;
          coeffsStep[o + 2] = 0.0;
          coeffsStep[o + 3] = 0.0;
          coeffsStep[o + 4] = 0.0;
        } else {
          coeffsStep[o] = (coeffsTarget[o] - coeffsCurr[o]) * invSubLen;
          coeffsStep[o + 1] = (coeffsTarget[o + 1] - coeffsCurr[o + 1]) * invSubLen;
          coeffsStep[o + 2] = (coeffsTarget[o + 2] - coeffsCurr[o + 2]) * invSubLen;
          coeffsStep[o + 3] = (coeffsTarget[o + 3] - coeffsCurr[o + 3]) * invSubLen;
          coeffsStep[o + 4] = (coeffsTarget[o + 4] - coeffsCurr[o + 4]) * invSubLen;
        }
      }
    }

    // Hoist Stage 9 (excitation noise BPF) coeffs into local scalars
    const o9 = 9 * BIQUAD_COEFF_STRIDE;
    let nB0 = coeffsCurr[o9];
    let nB1 = coeffsCurr[o9 + 1];
    let nB2 = coeffsCurr[o9 + 2];
    let nA1 = coeffsCurr[o9 + 3];
    let nA2 = coeffsCurr[o9 + 4];
    const dnB0 = isRamping ? coeffsStep[o9] : 0.0;
    const dnB1 = isRamping ? coeffsStep[o9 + 1] : 0.0;
    const dnB2 = isRamping ? coeffsStep[o9 + 2] : 0.0;
    const dnA1 = isRamping ? coeffsStep[o9 + 3] : 0.0;
    const dnA2 = isRamping ? coeffsStep[o9 + 4] : 0.0;
    let nZ1 = zStateL[9 * BIQUAD_STATE_STRIDE];
    let nZ2 = zStateL[9 * BIQUAD_STATE_STRIDE + 1];

    const subStart = startFrame + processed;
    const subEnd = subStart + subLen;

    for (let i = subStart; i < subEnd; i++) {
      // 1-pole control smoothers
      smoothD += alphaD * (targetD - smoothD);
      smoothE += alphaE * (targetExprGain - smoothE);
      if (targetExprGain === 0.0 && smoothE < 1e-7) {
        smoothE = 0.0;
      }
      smoothVib += alphaVib * (targetVib - smoothVib);
      smoothB += alphaB * (targetBrassB - smoothB);

      let sL = left[i];
      let sR = isStereo ? right[i] : sL;

      // [Stage 1] Brass Burgers-Equation Nonlinear Wave-Steepener + 10 Hz DC Blocker (Veto M-02)
      if (isBrass && smoothB > 1e-5) {
        const cCuivre = smoothD > 0.78 ? (smoothD - 0.78) / 0.22 : 0.0;
        const g = 1.0 + smoothB * (4.2 + 2.6 * cCuivre);
        const tanhG =
          g <= -3.0 ? -1.0 : g >= 3.0 ? 1.0 : (g * (27.0 + g * g)) / (27.0 + 9.0 * g * g);
        const invTanhG = 1.0 / tanhG;
        const shockGain = 0.85 * smoothB * (1.0 + 0.8 * cCuivre);
        const quadGain = 0.55 * smoothB;

        const dxL = (sL - prevInL) * srSlopeScale;
        prevInL = sL;
        sqAvgL += 0.002 * (sL * sL - sqAvgL);
        const dxL22 = dxL * 22.0;
        const tanhDxL =
          dxL22 <= -3.0
            ? -1.0
            : dxL22 >= 3.0
              ? 1.0
              : (dxL22 * (27.0 + dxL22 * dxL22)) / (27.0 + 9.0 * dxL22 * dxL22);
        const uL = g * sL + quadGain * (sL * sL - sqAvgL) + shockGain * sL * tanhDxL;
        const tanhUL =
          uL <= -3.0 ? -1.0 : uL >= 3.0 ? 1.0 : (uL * (27.0 + uL * uL)) / (27.0 + 9.0 * uL * uL);
        const yRawL = tanhUL * invTanhG;
        const dcL = yRawL - dcX1L + rDc * dcY1L;
        dcX1L = yRawL;
        dcY1L = dcL;
        sL = dcL;

        if (isStereo) {
          const dxR = (sR - prevInR) * srSlopeScale;
          prevInR = sR;
          sqAvgR += 0.002 * (sR * sR - sqAvgR);
          const dxR22 = dxR * 22.0;
          const tanhDxR =
            dxR22 <= -3.0
              ? -1.0
              : dxR22 >= 3.0
                ? 1.0
                : (dxR22 * (27.0 + dxR22 * dxR22)) / (27.0 + 9.0 * dxR22 * dxR22);
          const uR = g * sR + quadGain * (sR * sR - sqAvgR) + shockGain * sR * tanhDxR;
          const tanhUR =
            uR <= -3.0 ? -1.0 : uR >= 3.0 ? 1.0 : (uR * (27.0 + uR * uR)) / (27.0 + 9.0 * uR * uR);
          const yRawR = tanhUR * invTanhG;
          const dcR = yRawR - dcX1R + rDc * dcY1R;
          dcX1R = yRawR;
          dcY1R = dcR;
          sR = dcR;
        }
      }

      // [Stage 2] Stages 0..2: Body Formants / Woodwind Formants / Brass Bell Shelf
      for (let st = 0; st < 3; st++) {
        if ((activeMask & (1 << st)) === 0) continue;
        const co = st * BIQUAD_COEFF_STRIDE;
        const zo = st * BIQUAD_STATE_STRIDE;
        let b0: number;
        let b1: number;
        let b2: number;
        let a1: number;
        let a2: number;
        if (isRamping) {
          b0 = coeffsCurr[co] += coeffsStep[co];
          b1 = coeffsCurr[co + 1] += coeffsStep[co + 1];
          b2 = coeffsCurr[co + 2] += coeffsStep[co + 2];
          a1 = coeffsCurr[co + 3] += coeffsStep[co + 3];
          a2 = coeffsCurr[co + 4] += coeffsStep[co + 4];
        } else {
          b0 = coeffsCurr[co];
          b1 = coeffsCurr[co + 1];
          b2 = coeffsCurr[co + 2];
          a1 = coeffsCurr[co + 3];
          a2 = coeffsCurr[co + 4];
        }

        const yL = b0 * sL + zStateL[zo];
        zStateL[zo] = b1 * sL - a1 * yL + zStateL[zo + 1];
        zStateL[zo + 1] = b2 * sL - a2 * yL;
        sL = yL;

        if (isStereo) {
          const yR = b0 * sR + zStateR[zo];
          zStateR[zo] = b1 * sR - a1 * yR + zStateR[zo + 1];
          zStateR[zo + 1] = b2 * sR - a2 * yR;
          sR = yR;
        }
      }

      // Col legno pitched sustain body decay (decays pitched body to 0.14 = -17 dB over 38 ms)
      if (isColLegno) {
        const bodyMul = 0.14 + 0.86 * colLegnoEnv;
        sL *= bodyMul;
        if (isStereo) sR *= bodyMul;
        colLegnoEnv *= colLegnoDecayMul;
      }

      // Flutter-tongue LFO (16-24 Hz wrapped parabolic cosine, Veto M-04)
      let gFlutter = 1.0;
      let flutterNoiseBoost = 0.0;
      if (flutterActive) {
        const fq = flutterPhase + 0.25 - Math.floor(flutterPhase + 0.25);
        const fu = fq < 0.5 ? fq * 2.0 : (fq - 1.0) * 2.0;
        const fs = 4.0 * fu * (1.0 - (fu < 0.0 ? -fu : fu));
        const m = 0.5 * (1.0 + (fs + 0.225 * (fs * (fs < 0.0 ? -fs : fs) - fs)));
        gFlutter = 1.0 - flutterDepth * 0.46 * (1.0 - m);
        flutterNoiseBoost = 0.018 * flutterDepth * m;
        flutterPhase += flutterInc;
        if (flutterPhase >= 1.0) flutterPhase -= 1.0;
      }

      // Excitation Noise Burst (Rosin / Flute Air Chiff / Lip-Buzz) injected before Stages 3..8
      if (hasNoiseExcitation || flutterNoiseBoost > 0.0) {
        if (isRamping) {
          nB0 += dnB0;
          nB1 += dnB1;
          nB2 += dnB2;
          nA1 += dnA1;
          nA2 += dnA2;
        }

        if (noiseAttack < 1.0) {
          noiseAttack += noiseAttackInc;
          if (noiseAttack > 1.0) noiseAttack = 1.0;
        }
        const envNow = (noiseEnv + noiseFloor) * noiseAttack + flutterNoiseBoost;
        noiseEnv *= noiseDecayMul;

        if (envNow > 1e-6) {
          seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
          const white = (seed >> 16) * (1.0 / 32768.0);
          const bpNoise = nB0 * white + nZ1;
          nZ1 = nB1 * white - nA1 * bpNoise + nZ2;
          nZ2 = nB2 * white - nA2 * bpNoise;
          const exc = bpNoise * envNow;
          sL += exc;
          if (isStereo) sR += exc;
        }
      }

      // [Stages 3..8] Bow Tilt + Dynamic Timbre LPF + 5-Mute Filter Bank
      for (let st = 3; st < 9; st++) {
        if ((activeMask & (1 << st)) === 0) continue;
        const co = st * BIQUAD_COEFF_STRIDE;
        const zo = st * BIQUAD_STATE_STRIDE;
        let b0: number;
        let b1: number;
        let b2: number;
        let a1: number;
        let a2: number;
        if (isRamping) {
          b0 = coeffsCurr[co] += coeffsStep[co];
          b1 = coeffsCurr[co + 1] += coeffsStep[co + 1];
          b2 = coeffsCurr[co + 2] += coeffsStep[co + 2];
          a1 = coeffsCurr[co + 3] += coeffsStep[co + 3];
          a2 = coeffsCurr[co + 4] += coeffsStep[co + 4];
        } else {
          b0 = coeffsCurr[co];
          b1 = coeffsCurr[co + 1];
          b2 = coeffsCurr[co + 2];
          a1 = coeffsCurr[co + 3];
          a2 = coeffsCurr[co + 4];
        }

        const yL = b0 * sL + zStateL[zo];
        zStateL[zo] = b1 * sL - a1 * yL + zStateL[zo + 1];
        zStateL[zo + 1] = b2 * sL - a2 * yL;
        sL = yL;

        if (isStereo) {
          const yR = b0 * sR + zStateR[zo];
          zStateR[zo] = b1 * sR - a1 * yR + zStateR[zo + 1];
          zStateR[zo + 1] = b2 * sR - a2 * yR;
          sR = yR;
        }
      }

      // [Stage 6] Harp Sympathetic String Resonance 6-Line Comb Shimmer Bank (Veto M-01)
      if (harpActive && harpRes > 1e-5) {
        const monoIn = isStereo ? 0.5 * (sL + sR) : sL;
        let symL = 0.0;
        let symR = 0.0;

        for (let k = 0; k < HARP_TAP_COUNT; k++) {
          const base = k * HARP_LINE_SIZE;
          const rPos = harpW - harpTapDelays[k];
          const i0 = Math.floor(rPos);
          const frac = rPos - i0;
          const s0 = harpRing[base + (i0 & HARP_LINE_MASK)];
          const s1 = harpRing[base + ((i0 + 1) & HARP_LINE_MASK)];
          const tapRaw = s0 + (s1 - s0) * frac;
          const lp = harpCombLp[k] + harpDampAlpha * (tapRaw - harpCombLp[k]);
          harpCombLp[k] = lp;
          const tapOut = lp * harpTapGains[k];
          const hx = 0.50 * monoIn + tapOut;
          harpRing[base + harpW] =
            hx <= -3.0 ? -1.0 : hx >= 3.0 ? 1.0 : (hx * (27.0 + hx * hx)) / (27.0 + 9.0 * hx * hx);
          if ((k & 1) === 0) {
            symL += tapOut;
          } else {
            symR += tapOut;
          }
        }

        harpW = (harpW + 1) & HARP_LINE_MASK;
        const outSymL = (symL * 0.85 + symR * 0.15) * 0.40;
        const outSymR = (symR * 0.85 + symL * 0.15) * 0.40;
        sL += harpRes * outSymL;
        if (isStereo) {
          sR += harpRes * outSymR;
        }
      }

      // Vibrato AM (bypassed when nonVib === true or smoothVib === 0)
      let gVib = 1.0;
      if (!config.nonVib && smoothVib > 1e-5) {
        const vq = vibPhase + 0.25 - Math.floor(vibPhase + 0.25);
        const vu = vq < 0.5 ? vq * 2.0 : (vq - 1.0) * 2.0;
        const vs = 4.0 * vu * (1.0 - (vu < 0.0 ? -vu : vu));
        gVib = 1.0 + 0.035 * smoothVib * (vs + 0.225 * (vs * (vs < 0.0 ? -vs : vs) - vs));
        vibPhase += vibInc;
        if (vibPhase >= 1.0) vibPhase -= 1.0;
      }

      // [Stage 7] Pure Post-Timbre Gain Stage (Veto M-08 explicit g_dyn + exact .niente 0.0)
      const gDyn = includeDynamicGain ? Math.pow(10.0, (-18.0 * (1.0 - smoothD)) / 20.0) : 1.0;
      const totalGain = smoothE * gDyn * gFlutter * gVib;

      left[i] = totalGain === 0.0 ? 0.0 : sL * totalGain;
      if (isStereo) {
        right[i] = totalGain === 0.0 ? 0.0 : sR * totalGain;
      }
      sampleAge += 1.0;
    }

    // Store Stage 9 state & snap coeffsCurr = coeffsTarget to eliminate FP drift when ramping
    if (isRamping) {
      coeffsCurr[o9] = coeffsTarget[o9];
      coeffsCurr[o9 + 1] = coeffsTarget[o9 + 1];
      coeffsCurr[o9 + 2] = coeffsTarget[o9 + 2];
      coeffsCurr[o9 + 3] = coeffsTarget[o9 + 3];
      coeffsCurr[o9 + 4] = coeffsTarget[o9 + 4];
      for (let s = 0; s < 9; s++) {
        const co = s * BIQUAD_COEFF_STRIDE;
        coeffsCurr[co] = coeffsTarget[co];
        coeffsCurr[co + 1] = coeffsTarget[co + 1];
        coeffsCurr[co + 2] = coeffsTarget[co + 2];
        coeffsCurr[co + 3] = coeffsTarget[co + 3];
        coeffsCurr[co + 4] = coeffsTarget[co + 4];
      }
      state.coeffsDirty = false;
      state.filterRampRemaining = 0;
    }

    zStateL[9 * BIQUAD_STATE_STRIDE] =
      nZ1 > -DENORMAL_FLUSH_EPS && nZ1 < DENORMAL_FLUSH_EPS ? 0.0 : nZ1;
    zStateL[9 * BIQUAD_STATE_STRIDE + 1] =
      nZ2 > -DENORMAL_FLUSH_EPS && nZ2 < DENORMAL_FLUSH_EPS ? 0.0 : nZ2;

    for (let s = 0; s < 9; s++) {
      const zo = s * BIQUAD_STATE_STRIDE;
      const zl0 = zStateL[zo];
      const zl1 = zStateL[zo + 1];
      if (zl0 > -DENORMAL_FLUSH_EPS && zl0 < DENORMAL_FLUSH_EPS) zStateL[zo] = 0.0;
      if (zl1 > -DENORMAL_FLUSH_EPS && zl1 < DENORMAL_FLUSH_EPS) zStateL[zo + 1] = 0.0;
      if (isStereo) {
        const zr0 = zStateR[zo];
        const zr1 = zStateR[zo + 1];
        if (zr0 > -DENORMAL_FLUSH_EPS && zr0 < DENORMAL_FLUSH_EPS) zStateR[zo] = 0.0;
        if (zr1 > -DENORMAL_FLUSH_EPS && zr1 < DENORMAL_FLUSH_EPS) zStateR[zo + 1] = 0.0;
      }
    }

    processed += subLen;
  }

  // G-01: Flush all remaining IIR scalar/Float32 states at block boundary (inlined: zero boxing)
  scalars[SCALAR_D_SMOOTH] = smoothD;
  scalars[SCALAR_E_SMOOTH] = smoothE;
  scalars[SCALAR_VIB_SMOOTH] = smoothVib;
  scalars[SCALAR_BRASS_B_SMOOTH] = smoothB;
  scalars[SCALAR_PREV_IN_L] = prevInL;
  scalars[SCALAR_PREV_IN_R] = prevInR;
  scalars[SCALAR_BRASS_SQ_AVG_L] =
    sqAvgL > -DENORMAL_FLUSH_EPS && sqAvgL < DENORMAL_FLUSH_EPS ? 0.0 : sqAvgL;
  scalars[SCALAR_BRASS_SQ_AVG_R] =
    sqAvgR > -DENORMAL_FLUSH_EPS && sqAvgR < DENORMAL_FLUSH_EPS ? 0.0 : sqAvgR;
  scalars[SCALAR_DC_X1_L] = dcX1L;
  scalars[SCALAR_DC_Y1_L] =
    dcY1L > -DENORMAL_FLUSH_EPS && dcY1L < DENORMAL_FLUSH_EPS ? 0.0 : dcY1L;
  scalars[SCALAR_DC_X1_R] = dcX1R;
  scalars[SCALAR_DC_Y1_R] =
    dcY1R > -DENORMAL_FLUSH_EPS && dcY1R < DENORMAL_FLUSH_EPS ? 0.0 : dcY1R;
  scalars[SCALAR_NOISE_ENV] =
    noiseEnv > -DENORMAL_FLUSH_EPS && noiseEnv < DENORMAL_FLUSH_EPS ? 0.0 : noiseEnv;
  scalars[SCALAR_NOISE_ATTACK] = noiseAttack;
  scalars[SCALAR_COL_LEGNO_ENV] =
    colLegnoEnv > -DENORMAL_FLUSH_EPS && colLegnoEnv < DENORMAL_FLUSH_EPS ? 0.0 : colLegnoEnv;
  scalars[SCALAR_FLUTTER_PHASE] = flutterPhase;
  scalars[SCALAR_VIB_PHASE] = vibPhase;
  scalars[SCALAR_SAMPLE_AGE] = sampleAge;
  state.noiseSeed = seed | 0;
  state.harpWriteIdx = harpW;

  if (harpActive) {
    for (let k = 0; k < HARP_TAP_COUNT; k++) {
      const lp = harpCombLp[k];
      if (lp > -DENORMAL_FLUSH_EPS && lp < DENORMAL_FLUSH_EPS) harpCombLp[k] = 0.0;
    }
  }
}
