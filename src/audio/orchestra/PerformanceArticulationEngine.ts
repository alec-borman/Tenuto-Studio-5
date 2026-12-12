/**
 * src/audio/orchestra/PerformanceArticulationEngine.ts
 * Pure 5-pass lookahead articulation planner & 256-voice zero-allocation SoA runtime
 * (Tenuto Studio 5 v5.7.2).
 *
 * Implements:
 * - Pass 1: Auto-Divisi (1/sqrt(N) gain compensation + stereo/timing/detune/RR decorrelation)
 * - Pass 2: Lookahead Hybrid Legato (45-110 ms velocity-scaled offset, 30-65 ms equal-power
 *   cos/sin overlap, interval-scaled portamento glide, same-pitch -4..-6 dB re-bow dip + RR swap,
 *   skipping false re-bow on .trem slices)
 * - Pass 3: Neighbor-Borrowing Round-Robin ([0, +1, -1, +2] range-clamped cycle + bilinear
 *   inverse spectral tilt + formantScale + deterministic humanization)
 * - Pass 4: Phase-Matched Note-Head Overlays (.marc, .sfz, .fp, .rfz + zero-crossing alignment + .fp drop)
 * - Pass 5: Delayed Coupled Vibrato (onset delay + smoothstep ramp into coupled FM + AM + body-formant
 *   modulation driven by CC21 Vib(t), strictly bypassed when nonVib === true)
 *
 * ZERO `const enum` declarations (`isolatedModules: true`).
 * ZERO runtime imports from StudioAudioEngine, OrchestralDynamicsDsp, ContinuousSynthEngine, or SoundfontLibrary.
 * ZERO heap allocations inside hot runtime methods (`allocateVoice`, `releaseVoice`, `evaluateBlock`,
 * `processRrTiltBlock`, `accumulateOverlayBlock`).
 */

import type { AtomicEvent, EventPhysics } from '../../parser/ASTSerializer';

// ---------------------------------------------------------------------------
// Public Types & `as const` Code Maps (ZERO `const enum`)
// ---------------------------------------------------------------------------

/** Canonical articulation family classification (distinct from `types.ts`'s `OrchestralFamily`). */
export type ArticulationFamily =
  | 'strings_bowed'
  | 'strings_plucked'
  | 'woodwinds'
  | 'brass_warm'
  | 'brass_bright'
  | 'choir'
  | 'piano_perc';

export const OverlayKind = {
  None: 0,
  Marcato: 1,
  Sforzando: 2,
  FortePiano: 3,
  Rinforzando: 4,
} as const;
export type OverlayKind = (typeof OverlayKind)[keyof typeof OverlayKind];

export const ArticulationFamilyCode = {
  StringsBowed: 0,
  StringsPlucked: 1,
  Woodwinds: 2,
  BrassWarm: 3,
  BrassBright: 4,
  Choir: 5,
  PianoPerc: 6,
} as const;
export type ArticulationFamilyCode =
  (typeof ArticulationFamilyCode)[keyof typeof ArticulationFamilyCode];

/** Backwards-compatible alias for blueprint references. */
export const FamilyCode = ArticulationFamilyCode;
export type FamilyCode = ArticulationFamilyCode;

export interface ArticulationEventInput {
  event: AtomicEvent;
  trackId?: string;
  trackName?: string;
  def?: { id?: string; name?: string };
  patch: string;
  sfInstrument?: string | null;
  style: string;
  startSec: number;
  durSec: number;
  midi: number;
  freq: number;
  amp: number;
  pan: number;
  normalizedVelocity?: number; // 0..1
  isEnsembleSection?: boolean;
  voiceSeed?: number;
  cc21Curve?: ReadonlyArray<{ timeSec: number; value01: number }>;
  /** Set true when the host engine already applies a descending dynamic/expression curve on `.fp`. */
  hasExternalDynamicCurve?: boolean;
}

export interface ArticulationPlan {
  eventIndex: number;
  family: ArticulationFamily;
  familyCode: ArticulationFamilyCode;

  // --- 1. Lookahead Hybrid Legato & Same-Pitch Re-Bow ---
  isLegatoTarget: boolean;
  hasLegatoNext: boolean;
  sampleOffsetSec: number;
  legatoInCrossfadeSec: number;
  legatoOutCrossfadeSec: number;
  plannedDurSec: number;
  portamentoGlideSec: number;
  portamentoStartSemitones: number;
  isSamePitchRebow: boolean;
  rebowDipGain: number;
  rebowDipSec: number;

  // --- 2. Phase-Matched Note-Head Overlays ---
  overlayKind: OverlayKind;
  overlayGain: number;
  overlayDurSec: number;
  fpDropSec: number;
  fpSustainFloor: number;
  /** True when an external dynamic/expression target curve already handles `.fp` decay. */
  fpDropManagedExternally?: boolean;

  // --- 3. Neighbor-Borrowing Round-Robin & Deterministic Humanization ---
  rrSlot: number;
  rrSemitoneOffset: number;
  borrowedMidi: number;
  rrPitchCompensationRatio: number;
  rrFormantTiltDb: number;
  rrTiltPivotHz: number;
  rrFormantShiftRatio: number;
  humanTimingOffsetSec: number;
  humanDetuneCents: number;
  humanGainScalar: number;
  deterministicSeed: number;

  // --- 4. Delayed Coupled Vibrato ---
  vibratoEnabled: boolean;
  vibratoDelaySec: number;
  vibratoRampSec: number;
  vibratoRateHz: number;
  vibratoInitPhase: number;
  vibratoMaxFmCents: number;
  vibratoMaxAmDepth: number;
  vibratoMaxFormantShift: number;
  vibratoCc21Default: number;
  vibratoCc21Points: Float32Array | null;

  // --- 5. Auto-Divisi ---
  isEnsembleSection: boolean;
  divisiCount: number;
  divisiVoiceIndex: number;
  divisiGainScalar: number;
  divisiPanOffset: number;
  divisiTimingOffsetSec: number;
  divisiDetuneCents: number;

  // --- Pre-multiplied Convenience Scalars ---
  combinedPitchRatio: number;
  combinedGainScalar: number;
  plannedStartSec: number;
  plannedPan: number;
}

export interface ArticulationPlannerOptions {
  divisiChordWindowSec?: number;
  enableMicroTiming?: boolean;
  globalSeed?: number;
}

export interface ArticulationBlockOut {
  gainStart: number;
  gainEnd: number;
  pitchRatioStart: number;
  pitchRatioEnd: number;
  formantScaleStart: number;
  formantScaleEnd: number;
  overlayActive: boolean;
  rrTiltActive: boolean;
  finished: boolean;
}

// ---------------------------------------------------------------------------
// Hoisted Module-Scope Constants (Zero Per-Note Allocation)
// ---------------------------------------------------------------------------

/** Deterministic 4-step Neighbor-Borrowing RR semitone cycle. */
export const RR_SEMITONE_CYCLE = new Int8Array([0, 1, -1, 2]);

/**
 * Pitch-tracking 1st-order all-pass corner-frequency ratios (f_ap / f0) per RR slot.
 * H_ap(z) = (a + z^-1) / (1 + a*z^-1) preserves 100% flat magnitude response (|H_ap| === 1)
 * while spacing fundamental phase across RR hits at [0, -90, -45, -135] deg and dispersing
 * harmonic phases nonlinearly so repeated identical-pitch staccato hits stay tonally natural
 * and genuinely decorrelated (|r| < 0.85 even when onset-aligned at the exact same pitch).
 */
const RR_ALLPASS_FREQ_RATIO = new Float32Array([0.0, 1.0, 2.41421356, 0.41421356]);

/** Asymmetric cent detune offsets for Auto-Divisi chord voices (N up to 16). */
export const DIVISI_DETUNE_CENTS = new Float32Array([
  0.0, -3.7, 2.9, -6.1, 5.3, -2.1, 7.4, -4.8,
  3.6, -7.2, 6.2, -1.7, 4.5, -5.6, 8.1, -3.2,
]);

/** Pre-baked 33-point equal-power WebAudio setValueCurveAtTime tables (zero per-note alloc). */
export const COS_FADE_CURVE_33 = new Float32Array(33);
export const SIN_FADE_CURVE_33 = new Float32Array(33);
for (let i = 0; i < 33; i++) {
  const theta = (i / 32) * (Math.PI * 0.5);
  COS_FADE_CURVE_33[i] = Math.cos(theta);
  SIN_FADE_CURVE_33[i] = Math.sin(theta);
}

/** Playable MIDI ranges [minMidi, maxMidi] for RR neighbor-borrowing clamp. */
export const INSTRUMENT_MIDI_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  violin: [55, 103],
  viola: [48, 88],
  cello: [36, 76],
  contrabass: [28, 60],
  string_ensemble_1: [36, 96],
  string_ensemble_2: [36, 96],
  tremolo_strings: [36, 96],
  pizzicato_strings: [36, 91],
  flute: [60, 96],
  piccolo: [74, 108],
  oboe: [58, 91],
  english_horn: [52, 84],
  clarinet: [50, 94],
  bassoon: [34, 75],
  french_horn: [41, 77],
  trumpet: [55, 84],
  trombone: [40, 72],
  tuba: [28, 58],
  brass_section: [34, 84],
  choir_aahs: [45, 84],
  voice_oohs: [45, 84],
  acoustic_grand_piano: [21, 108],
  orchestral_harp: [24, 103],
  timpani: [36, 60],
};

interface FamilyProfile {
  code: ArticulationFamilyCode;
  legatoOffsetMinMs: number;
  legatoOffsetMaxMs: number;
  defaultOffsetMs: number;
  xfadeMinMs: number;
  xfadeMaxMs: number;
  rrTiltPivotHz: number;
  vibDelaySec: number;
  vibRampSec: number;
  vibRateHz: number;
  vibMaxFmCents: number;
  vibMaxAm: number;
  vibMaxFormant: number;
  divisiSpread: number;
  divisiDetuneScale: number;
  largeIntervalThreshold: number;
  fallbackRange: readonly [number, number];
}

const FAMILY_PROFILES: Readonly<Record<ArticulationFamily, FamilyProfile>> = {
  strings_bowed: {
    code: ArticulationFamilyCode.StringsBowed,
    legatoOffsetMinMs: 52,
    legatoOffsetMaxMs: 108,
    defaultOffsetMs: 12,
    xfadeMinMs: 36,
    xfadeMaxMs: 64,
    rrTiltPivotHz: 1100,
    vibDelaySec: 0.22,
    vibRampSec: 0.32,
    vibRateHz: 5.5,
    vibMaxFmCents: 22,
    vibMaxAm: 0.11,
    vibMaxFormant: 0.032,
    divisiSpread: 0.16,
    divisiDetuneScale: 1.0,
    largeIntervalThreshold: 5,
    fallbackRange: [28, 103],
  },
  strings_plucked: {
    code: ArticulationFamilyCode.StringsPlucked,
    legatoOffsetMinMs: 0,
    legatoOffsetMaxMs: 0,
    defaultOffsetMs: 0,
    xfadeMinMs: 0,
    xfadeMaxMs: 0,
    rrTiltPivotHz: 1250,
    vibDelaySec: 0,
    vibRampSec: 0,
    vibRateHz: 0,
    vibMaxFmCents: 0,
    vibMaxAm: 0,
    vibMaxFormant: 0,
    divisiSpread: 0.14,
    divisiDetuneScale: 0.5,
    largeIntervalThreshold: 12,
    fallbackRange: [24, 103],
  },
  woodwinds: {
    code: ArticulationFamilyCode.Woodwinds,
    legatoOffsetMinMs: 48,
    legatoOffsetMaxMs: 95,
    defaultOffsetMs: 8,
    xfadeMinMs: 32,
    xfadeMaxMs: 54,
    rrTiltPivotHz: 1400,
    vibDelaySec: 0.24,
    vibRampSec: 0.3,
    vibRateHz: 5.2,
    vibMaxFmCents: 18,
    vibMaxAm: 0.16,
    vibMaxFormant: 0.022,
    divisiSpread: 0.14,
    divisiDetuneScale: 0.65,
    largeIntervalThreshold: 7,
    fallbackRange: [34, 108],
  },
  brass_warm: {
    code: ArticulationFamilyCode.BrassWarm,
    legatoOffsetMinMs: 46,
    legatoOffsetMaxMs: 92,
    defaultOffsetMs: 10,
    xfadeMinMs: 32,
    xfadeMaxMs: 56,
    rrTiltPivotHz: 900,
    vibDelaySec: 0.34,
    vibRampSec: 0.38,
    vibRateHz: 4.8,
    vibMaxFmCents: 12,
    vibMaxAm: 0.1,
    vibMaxFormant: 0.02,
    divisiSpread: 0.12,
    divisiDetuneScale: 0.75,
    largeIntervalThreshold: 5,
    fallbackRange: [28, 77],
  },
  brass_bright: {
    code: ArticulationFamilyCode.BrassBright,
    legatoOffsetMinMs: 45,
    legatoOffsetMaxMs: 86,
    defaultOffsetMs: 6,
    xfadeMinMs: 30,
    xfadeMaxMs: 48,
    rrTiltPivotHz: 1050,
    vibDelaySec: 0.32,
    vibRampSec: 0.36,
    vibRateHz: 5.1,
    vibMaxFmCents: 14,
    vibMaxAm: 0.11,
    vibMaxFormant: 0.022,
    divisiSpread: 0.12,
    divisiDetuneScale: 0.75,
    largeIntervalThreshold: 7,
    fallbackRange: [34, 88],
  },
  choir: {
    code: ArticulationFamilyCode.Choir,
    legatoOffsetMinMs: 62,
    legatoOffsetMaxMs: 110,
    defaultOffsetMs: 20,
    xfadeMinMs: 42,
    xfadeMaxMs: 65,
    rrTiltPivotHz: 1000,
    vibDelaySec: 0.25,
    vibRampSec: 0.38,
    vibRateHz: 5.6,
    vibMaxFmCents: 30,
    vibMaxAm: 0.15,
    vibMaxFormant: 0.038,
    divisiSpread: 0.18,
    divisiDetuneScale: 1.15,
    largeIntervalThreshold: 5,
    fallbackRange: [40, 88],
  },
  piano_perc: {
    code: ArticulationFamilyCode.PianoPerc,
    legatoOffsetMinMs: 0,
    legatoOffsetMaxMs: 0,
    defaultOffsetMs: 0,
    xfadeMinMs: 0,
    xfadeMaxMs: 0,
    rrTiltPivotHz: 1200,
    vibDelaySec: 0,
    vibRampSec: 0,
    vibRateHz: 0,
    vibMaxFmCents: 0,
    vibMaxAm: 0,
    vibMaxFormant: 0,
    divisiSpread: 0.08,
    divisiDetuneScale: 0.2,
    largeIntervalThreshold: 12,
    fallbackRange: [21, 108],
  },
};

const SECTION_TOKEN_RE =
  /(strings|violins|violas|cellos|basses|double_basses|contrabasses|horns|brass|woodwinds|winds|choir|chorus|satb|string_ensemble|chamber_strings|tremolo_strings|pizzicato_strings|vln1|vln2|violin_section|viola_section|cello_section|brass_section)/i;
const SOLO_TOKEN_RE = /\bsolo\b/i;

const DENORMAL_FLUSH_EPS = 1e-25;

// ---------------------------------------------------------------------------
// Pure Helpers & Zero-Trig Math
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function flushDenormal(v: number): number {
  return v > -DENORMAL_FLUSH_EPS && v < DENORMAL_FLUSH_EPS ? 0.0 : v;
}

/** Refined parabolic sine approximating sin(2*PI*p) for any finite p (< 0.11% max err). */
export function fastSinNorm(p: number): number {
  const pw = p - Math.floor(p);
  const x = pw < 0.5 ? pw * 2.0 : (pw - 1.0) * 2.0;
  const y = 4.0 * x * (1.0 - Math.abs(x));
  return y + 0.225 * (y * Math.abs(y) - y);
}

function hash32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function hashUnit01(seed: number, salt: number): number {
  return hash32(seed ^ Math.imul(salt, 0x9e3779b1)) / 4294967296.0;
}

function hashSigned01(seed: number, salt: number): number {
  return hashUnit01(seed, salt) * 2.0 - 1.0;
}

function hasMod(physics: EventPhysics | undefined, target: string): boolean {
  const mods = physics?.modifiers;
  if (!mods || mods.length === 0) return false;
  for (let i = 0; i < mods.length; i++) {
    if (mods[i].toLowerCase() === target) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Pass 0: Exported Classification & Phase-Matching Helpers
// ---------------------------------------------------------------------------

export function classifyOrchestralFamily(
  sfInstrument?: string | null,
  patch?: string,
  physics?: EventPhysics
): ArticulationFamily {
  const combined = `${sfInstrument || ''} ${patch || ''}`.toLowerCase();
  if (
    physics?.pizz ||
    physics?.bowTechnique === 'pizz' ||
    combined.includes('pizz') ||
    combined.includes('harp')
  ) {
    return 'strings_plucked';
  }
  if (
    /(violin|viola|cello|contrabass|double_bass|string|vln|vla|\bvc\b|\bcb\b)/.test(combined)
  ) {
    return 'strings_bowed';
  }
  if (/(choir|voice|vocal|satb|chorus|aah|ooh|soprano|alto|tenor)/.test(combined)) {
    return 'choir';
  }
  if (/(flute|piccolo|oboe|english_horn|clarinet|bassoon|sax|woodwind|winds)/.test(combined)) {
    return 'woodwinds';
  }
  if (/(horn|trombone|tuba|euphonium|low_brass)/.test(combined)) {
    return 'brass_warm';
  }
  if (/(trumpet|cornet|brass|flugel)/.test(combined)) {
    return 'brass_bright';
  }
  return 'piano_perc';
}

export function isAutoDivisiSectionTrack(
  trackId?: string,
  trackName?: string,
  patch?: string,
  sfInstrument?: string | null,
  explicitFlag?: boolean
): boolean {
  const combined = `${trackId || ''} ${trackName || ''} ${patch || ''} ${sfInstrument || ''}`;
  if (SOLO_TOKEN_RE.test(combined)) return false;
  if (explicitFlag === true) return true;
  return SECTION_TOKEN_RE.test(combined);
}

/**
 * Scans up to one fundamental period forward from `nominalStartSample` to locate the first
 * clean positive-going zero crossing matching the note-head overlay generator's initial phase (0).
 * Accepts both normalized `Float32Array` buffers and 16-bit PCM `Int16Array` SFZ zones.
 */
export function findPhaseMatchedStartSample(
  channelData: Float32Array | Int16Array,
  nominalStartSample: number,
  fundamentalHz: number,
  sampleRate: number
): number {
  const len = channelData.length;
  if (len < 4) return clamp(nominalStartSample | 0, 0, Math.max(0, len - 1));

  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  const f0 = Math.max(20, Number.isFinite(fundamentalHz) ? fundamentalHz : 220);
  const period = clamp(Math.ceil(sr / f0), 16, 2048);
  const clampedNominal = clamp(nominalStartSample | 0, 0, len - 1);
  const start = clamp(Math.max(1, clampedNominal), 1, len - 1);
  const end = Math.min(len - 1, start + period);
  const sampleScale = channelData instanceof Int16Array ? 1.0 / 32768.0 : 1.0;

  let localPeak = 0.0;
  for (let i = start - 1; i <= end; i++) {
    const a = Math.abs(channelData[i] * sampleScale);
    if (a > localPeak) localPeak = a;
  }
  if (localPeak <= 1e-7) return clampedNominal;

  const minSlope = localPeak * ((2.0 * Math.PI * f0) / sr) * 0.15;
  let bestFallbackIdx = -1;
  let bestFallbackSlope = -1.0;

  for (let i = start; i <= end; i++) {
    const prev = channelData[i - 1] * sampleScale;
    const curr = channelData[i] * sampleScale;
    if (prev <= 0.0 && curr > 0.0) {
      const slope = curr - prev;
      if (slope >= minSlope) {
        return i;
      }
      if (slope > bestFallbackSlope) {
        bestFallbackSlope = slope;
        bestFallbackIdx = i;
      }
    }
  }

  return bestFallbackIdx >= 0 ? bestFallbackIdx : clampedNominal;
}

// ---------------------------------------------------------------------------
// Internal Planner Helpers
// ---------------------------------------------------------------------------

function resolveNormalizedVelocity(input: ArticulationEventInput): number {
  if (input.normalizedVelocity !== undefined && Number.isFinite(input.normalizedVelocity)) {
    return clamp(input.normalizedVelocity, 0.0, 1.0);
  }
  const rawVel = input.event.velocity ?? input.event.physics?.velocity ?? 80;
  return clamp(Number.isFinite(rawVel) ? rawVel / 127.0 : 80 / 127.0, 0.0, 1.0);
}

function isDetachedEvent(input: ArticulationEventInput, family: ArticulationFamily): boolean {
  if (family === 'strings_plucked' || family === 'piano_perc') return true;
  const p = input.event.physics;
  if (!p) return false;
  const art = (p.articulation || '').toLowerCase();
  if (
    art === 'stacc' ||
    art === 'staccato' ||
    art === 'spicc' ||
    art === 'spiccato' ||
    art === 'marc' ||
    art === 'marcato' ||
    art === 'accent' ||
    hasMod(p, 'marc') ||
    hasMod(p, 'marcato') ||
    hasMod(p, 'accent')
  ) {
    return true;
  }
  if (
    p.pizz ||
    p.bowTechnique === 'pizz' ||
    p.bowTechnique === 'spicc' ||
    p.bowTechnique === 'col_legno' ||
    p.playingTechnique === 'col_legno'
  ) {
    return true;
  }
  if (
    p.sfz ||
    p.fp ||
    p.rfz ||
    (p.dynamicAccent !== undefined && p.dynamicAccent !== 'none')
  ) {
    return true;
  }
  return false;
}

function detectOverlayKind(physics: EventPhysics | undefined): OverlayKind {
  if (!physics) return OverlayKind.None;
  if (
    physics.fp ||
    physics.dynamicAccent === 'fp' ||
    hasMod(physics, 'fp') ||
    hasMod(physics, 'sfp')
  ) {
    return OverlayKind.FortePiano;
  }
  if (physics.sfz || physics.dynamicAccent === 'sfz' || hasMod(physics, 'sfz')) {
    return OverlayKind.Sforzando;
  }
  if (physics.rfz || physics.dynamicAccent === 'rfz' || hasMod(physics, 'rfz')) {
    return OverlayKind.Rinforzando;
  }
  const art = (physics.articulation || '').toLowerCase();
  if (
    art === 'marc' ||
    art === 'marcato' ||
    art === 'accent' ||
    hasMod(physics, 'marc') ||
    hasMod(physics, 'marcato') ||
    hasMod(physics, 'accent')
  ) {
    return OverlayKind.Marcato;
  }
  return OverlayKind.None;
}

function resolveInstrumentRange(
  input: ArticulationEventInput,
  profile: FamilyProfile
): readonly [number, number] {
  const sf = (input.sfInstrument || '').toLowerCase().trim();
  if (sf && INSTRUMENT_MIDI_RANGES[sf]) {
    return INSTRUMENT_MIDI_RANGES[sf];
  }
  const patch = (input.patch || '').toLowerCase().trim();
  if (patch && INSTRUMENT_MIDI_RANGES[patch]) {
    return INSTRUMENT_MIDI_RANGES[patch];
  }
  for (const key of Object.keys(INSTRUMENT_MIDI_RANGES)) {
    if ((sf && sf.includes(key)) || (patch && patch.includes(key))) {
      return INSTRUMENT_MIDI_RANGES[key];
    }
  }
  return profile.fallbackRange;
}

function extractCc21(
  input: ArticulationEventInput,
  velNorm: number,
  explicitVib: boolean
): { defaultVal: number; points: Float32Array | null } {
  const p = input.event.physics;

  // 1. Check physics.automations for CC21 / vibrato
  if (p?.automations && p.automations.length > 0) {
    for (let i = 0; i < p.automations.length; i++) {
      const auto = p.automations[i];
      if (
        auto.controller === 21 ||
        auto.param === 'cc:21' ||
        auto.param === 'vibrato'
      ) {
        const vals = auto.values;
        if (vals && vals.length >= 2) {
          const pts = new Float32Array(vals.length * 2);
          const invLen = 1.0 / (vals.length - 1);
          for (let j = 0; j < vals.length; j++) {
            const raw = vals[j];
            const v01 = clamp(raw > 1.0 ? raw / 127.0 : raw, 0.0, 1.0);
            pts[j * 2] = j * invLen;
            pts[j * 2 + 1] = v01;
          }
          return { defaultVal: pts[1], points: pts };
        } else if (vals && vals.length === 1) {
          const raw = vals[0];
          return {
            defaultVal: clamp(raw > 1.0 ? raw / 127.0 : raw, 0.0, 1.0),
            points: null,
          };
        }
      }
    }
  }

  // 2. Check track-level cc21Curve sliced to note window
  if (input.cc21Curve && input.cc21Curve.length > 0) {
    const curve = input.cc21Curve;
    const t0 = input.startSec;
    const dur = Math.max(1e-4, input.durSec);
    const t1 = t0 + dur;

    const sampleAt = (t: number): number => {
      if (t <= curve[0].timeSec) return clamp(curve[0].value01, 0.0, 1.0);
      const last = curve[curve.length - 1];
      if (t >= last.timeSec) return clamp(last.value01, 0.0, 1.0);
      for (let i = 1; i < curve.length; i++) {
        if (curve[i].timeSec >= t) {
          const a = curve[i - 1];
          const b = curve[i];
          const span = Math.max(1e-6, b.timeSec - a.timeSec);
          const u = clamp((t - a.timeSec) / span, 0.0, 1.0);
          return clamp(lerp(a.value01, b.value01, u), 0.0, 1.0);
        }
      }
      return clamp(last.value01, 0.0, 1.0);
    };

    const collected: number[] = [0.0, sampleAt(t0)];
    for (let i = 0; i < curve.length; i++) {
      const pt = curve[i];
      if (pt.timeSec > t0 && pt.timeSec < t1) {
        collected.push((pt.timeSec - t0) / dur, clamp(pt.value01, 0.0, 1.0));
      }
    }
    collected.push(1.0, sampleAt(t1));
    const pts = new Float32Array(collected);
    return { defaultVal: pts[1], points: pts };
  }

  // 3. Check physics.cc when controller === 21 (Seam S-06 fix)
  if (p?.cc && p.cc.controller === 21 && p.cc.values && p.cc.values.length > 0) {
    const vals = p.cc.values;
    if (vals.length === 1) {
      const raw = vals[0];
      return {
        defaultVal: clamp(raw > 1.0 ? raw / 127.0 : raw, 0.0, 1.0),
        points: null,
      };
    }
    const pts = new Float32Array(vals.length * 2);
    const invLen = 1.0 / (vals.length - 1);
    for (let j = 0; j < vals.length; j++) {
      const raw = vals[j];
      const v01 = clamp(raw > 1.0 ? raw / 127.0 : raw, 0.0, 1.0);
      pts[j * 2] = j * invLen;
      pts[j * 2 + 1] = v01;
    }
    return { defaultVal: pts[1], points: pts };
  }

  // 4. Default velocity-coupled CC21 baseline
  const baseline = explicitVib ? 0.85 : clamp(0.42 + 0.45 * velNorm, 0.35, 0.9);
  return { defaultVal: baseline, points: null };
}

function createDefaultPlan(
  eventIndex: number,
  input: ArticulationEventInput,
  family: ArticulationFamily,
  profile: FamilyProfile,
  isEnsemble: boolean,
  seed: number
): ArticulationPlan {
  return {
    eventIndex,
    family,
    familyCode: profile.code,
    isLegatoTarget: false,
    hasLegatoNext: false,
    sampleOffsetSec: 0.0,
    legatoInCrossfadeSec: 0.0,
    legatoOutCrossfadeSec: 0.0,
    plannedDurSec: Math.max(0.01, input.durSec),
    portamentoGlideSec: 0.0,
    portamentoStartSemitones: 0.0,
    isSamePitchRebow: false,
    rebowDipGain: 1.0,
    rebowDipSec: 0.0,
    overlayKind: OverlayKind.None,
    overlayGain: 0.0,
    overlayDurSec: 0.0,
    fpDropSec: 0.0,
    fpSustainFloor: 1.0,
    fpDropManagedExternally: false,
    rrSlot: 0,
    rrSemitoneOffset: 0,
    borrowedMidi: input.midi,
    rrPitchCompensationRatio: 1.0,
    rrFormantTiltDb: 0.0,
    rrTiltPivotHz: profile.rrTiltPivotHz,
    rrFormantShiftRatio: 1.0,
    humanTimingOffsetSec: 0.0,
    humanDetuneCents: 0.0,
    humanGainScalar: 1.0,
    deterministicSeed: seed,
    vibratoEnabled: false,
    vibratoDelaySec: 0.0,
    vibratoRampSec: 0.0,
    vibratoRateHz: 0.0,
    vibratoInitPhase: 0.0,
    vibratoMaxFmCents: 0.0,
    vibratoMaxAmDepth: 0.0,
    vibratoMaxFormantShift: 0.0,
    vibratoCc21Default: 0.0,
    vibratoCc21Points: null,
    isEnsembleSection: isEnsemble,
    divisiCount: 1,
    divisiVoiceIndex: 0,
    divisiGainScalar: 1.0,
    divisiPanOffset: 0.0,
    divisiTimingOffsetSec: 0.0,
    divisiDetuneCents: 0.0,
    combinedPitchRatio: 1.0,
    combinedGainScalar: 1.0,
    plannedStartSec: Math.max(0.0, input.startSec),
    plannedPan: clamp(input.pan, -0.92, 0.92),
  };
}

// ---------------------------------------------------------------------------
// 5-Pass Pure Lookahead Planner
// ---------------------------------------------------------------------------

export function planArticulationTimeline(
  events: ReadonlyArray<ArticulationEventInput>,
  options?: ArticulationPlannerOptions
): ArticulationPlan[] {
  const count = events.length;
  const plans = new Array<ArticulationPlan>(count);
  if (count === 0) return plans;

  const chordWindowSec = options?.divisiChordWindowSec ?? 0.025;
  const enableMicroTiming = options?.enableMicroTiming !== false;
  const globalSeed = (options?.globalSeed ?? 0x5720a11c) | 0;

  // Group non-grid event indices by canonical trackId
  const trackGroups = new Map<string, number[]>();

  for (let i = 0; i < count; i++) {
    const item = events[i];
    const tid = item.trackId ?? item.event.trackId ?? item.def?.id ?? 'default';
    const trackHash = hashString32(tid);
    const seed = hash32(
      trackHash ^
        Math.imul(i, 0x9e3779b1) ^
        Math.imul(item.midi | 0, 0x85ebca6b) ^
        ((item.voiceSeed ?? 0) | 0) ^
        globalSeed
    );

    const family = classifyOrchestralFamily(item.sfInstrument, item.patch, item.event.physics);
    const profile = FAMILY_PROFILES[family];
    const isEnsemble = isAutoDivisiSectionTrack(
      tid,
      item.trackName ?? item.def?.name,
      item.patch,
      item.sfInstrument,
      item.isEnsembleSection
    );

    plans[i] = createDefaultPlan(i, item, family, profile, isEnsemble, seed);

    if (item.style === 'grid') continue;
    let bucket = trackGroups.get(tid);
    if (!bucket) {
      bucket = [];
      trackGroups.set(tid, bucket);
    }
    bucket.push(i);
  }

  // Execute 5 deterministic passes per track
  for (const [, indices] of trackGroups) {
    indices.sort((a, b) => {
      const dt = events[a].startSec - events[b].startSec;
      if (Math.abs(dt) > 1e-6) return dt;
      return events[a].midi - events[b].midi;
    });

    // =========================================================================
    // PASS 1: Auto-Divisi Chord Clustering & Polyphony Detection
    // =========================================================================
    const clusters: number[][] = [];
    for (let idx = 0; idx < indices.length; idx++) {
      const evIdx = indices[idx];
      const ev = events[evIdx];
      if (
        clusters.length > 0 &&
        ev.startSec - events[clusters[clusters.length - 1][0]].startSec <= chordWindowSec
      ) {
        clusters[clusters.length - 1].push(evIdx);
      } else {
        clusters.push([evIdx]);
      }
    }

    // Track active prior notes for sustained polyphonic overlap detection
    const activePrior: number[] = [];

    for (let c = 0; c < clusters.length; c++) {
      const cluster = clusters[c];
      // Sort cluster voices low-to-high by MIDI
      cluster.sort((a, b) => events[a].midi - events[b].midi);
      const clusterStart = events[cluster[0]].startSec;

      // Prune completed notes from activePrior
      let writeIdx = 0;
      let nonLegatoOverlap = 0;
      for (let p = 0; p < activePrior.length; p++) {
        const prevIdx = activePrior[p];
        const prev = events[prevIdx];
        const prevEnd = prev.startSec + prev.durSec;
        const coreEnd = prev.startSec + Math.max(0.02, prev.durSec - 0.065);
        if (prevEnd > clusterStart + 0.005) {
          activePrior[writeIdx++] = prevIdx;
          const remainingOverlap = prevEnd - clusterStart;
          const isSingleLegatoTail =
            cluster.length === 1 &&
            clusterStart - prev.startSec > chordWindowSec &&
            remainingOverlap <= 0.085;
          if (!isSingleLegatoTail && coreEnd > clusterStart + 0.015) {
            nonLegatoOverlap++;
          }
        }
      }
      activePrior.length = writeIdx;

      const isSection = plans[cluster[0]].isEnsembleSection;
      const effectiveN = isSection
        ? clamp(Math.max(cluster.length, cluster.length + nonLegatoOverlap), 1, 16)
        : 1;

      for (let k = 0; k < cluster.length; k++) {
        const evIdx = cluster[k];
        const plan = plans[evIdx];
        const profile = FAMILY_PROFILES[plan.family];

        plan.divisiCount = effectiveN;
        plan.divisiVoiceIndex = k;
        plan.divisiGainScalar = 1.0 / Math.sqrt(effectiveN);

        if (effectiveN >= 2) {
          const seatNorm =
            effectiveN > 1 ? (k / Math.max(1, effectiveN - 1)) * 2.0 - 1.0 : 0.0;
          plan.divisiPanOffset = seatNorm * profile.divisiSpread;
          plan.divisiDetuneCents =
            DIVISI_DETUNE_CENTS[k & 15] * profile.divisiDetuneScale;
          if (k === 0) {
            plan.divisiTimingOffsetSec = clamp(
              hashUnit01(plan.deterministicSeed, 11) * 0.0018,
              0.0,
              0.0018
            );
          } else {
            plan.divisiTimingOffsetSec = clamp(
              k * 0.0028 + hashSigned01(plan.deterministicSeed, 11) * 0.0018,
              0.001,
              0.016
            );
          }
        } else {
          plan.divisiPanOffset = 0.0;
          plan.divisiDetuneCents = 0.0;
          plan.divisiTimingOffsetSec = 0.0;
        }
        activePrior.push(evIdx);
      }
    }

    // =========================================================================
    // PASS 2: Lookahead Hybrid Legato, Portamento & Same-Pitch Re-Bow
    // =========================================================================
    const forceRrSwap = new Uint8Array(indices.length);
    const prevPlanIdxByEvent = new Int32Array(count).fill(-1);
    const eventPosInTrack = new Map<number, number>();
    for (let idx = 0; idx < indices.length; idx++) {
      eventPosInTrack.set(indices[idx], idx);
    }

    for (let c = 0; c < clusters.length; c++) {
      const currCluster = clusters[c];
      const prevCluster = c > 0 ? clusters[c - 1] : null;

      for (let k = 0; k < currCluster.length; k++) {
        const currIdx = currCluster[k];
        const curr = events[currIdx];
        const currPlan = plans[currIdx];
        const profile = FAMILY_PROFILES[currPlan.family];
        const velNorm = clamp(resolveNormalizedVelocity(curr), 0.05, 1.0);
        const currDetached = isDetachedEvent(curr, currPlan.family);
        const isTremolo = Boolean(curr.event.physics?.tremolo);

        let isLegatoTarget = false;
        let prevIdx = -1;

        if (prevCluster) {
          prevIdx = prevCluster[Math.min(k, prevCluster.length - 1)];
          const prev = events[prevIdx];
          const prevPlan = plans[prevIdx];
          const prevDetached = isDetachedEvent(prev, prevPlan.family);

          const gap = curr.startSec - (prev.startSec + prev.durSec);
          const cp = curr.event.physics;
          const pp = prev.event.physics;
          const explicitLegato = Boolean(
            cp?.legato ||
              pp?.legato ||
              cp?.articulation === 'legato' ||
              cp?.articulation === 'slur' ||
              cp?.articulation === 'portamento' ||
              cp?.playingTechnique === 'portamento' ||
              pp?.articulation === 'legato' ||
              pp?.articulation === 'slur' ||
              cp?.portamento
          );
          const connectedGap =
            gap >= -0.15 && gap <= 0.08 && curr.startSec - prev.startSec > 0.025;

          isLegatoTarget =
            !prevDetached && !currDetached && (explicitLegato ? gap <= 0.2 : connectedGap);
        }

        currPlan.isLegatoTarget = isLegatoTarget;

        // Velocity-scaled sample offset transient bypass (45-110 ms on legato)
        if (isLegatoTarget) {
          const rawOffsetMs = lerp(
            profile.legatoOffsetMaxMs,
            profile.legatoOffsetMinMs,
            velNorm
          );
          let offsetSec = clamp(rawOffsetMs, 45.0, 110.0) * 0.001;
          // Seam S-10: cap sample offset on rapid tremolo slices
          if (isTremolo) {
            offsetSec = Math.min(offsetSec, 0.15 * Math.max(0.01, curr.durSec));
          }
          currPlan.sampleOffsetSec = offsetSec;
        } else if (currDetached) {
          currPlan.sampleOffsetSec = 0.0;
        } else {
          currPlan.sampleOffsetSec = profile.defaultOffsetMs * 0.001;
        }

        // Equal-power cos/sin crossfade (30-65 ms) + Portamento + Same-Pitch Re-Bow
        if (prevIdx >= 0) {
          const prev = events[prevIdx];
          const prevPlan = plans[prevIdx];
          prevPlanIdxByEvent[currIdx] = prevIdx;

          let xfadeSec = 0.0;
          if (isLegatoTarget) {
            const intervalFactor = clamp(
              0.85 + Math.abs(curr.midi - prev.midi) * 0.025,
              0.85,
              1.15
            );
            const velFactor = 1.12 - 0.24 * velNorm;
            const xfadeMs = clamp(
              lerp(profile.xfadeMinMs, profile.xfadeMaxMs, 0.5) * intervalFactor * velFactor,
              30.0,
              65.0
            );
            const minDur = Math.min(prev.durSec, curr.durSec);
            xfadeSec =
              minDur < 0.09
                ? Math.min(xfadeMs * 0.001, 0.45 * Math.max(0.01, minDur))
                : xfadeMs * 0.001;

            currPlan.legatoInCrossfadeSec = xfadeSec;
            prevPlan.hasLegatoNext = true;
            prevPlan.legatoOutCrossfadeSec = xfadeSec;
            prevPlan.plannedDurSec = Math.max(
              prevPlan.plannedDurSec,
              curr.startSec - prev.startSec + xfadeSec
            );
          }

          // Interval-scaled Portamento Pitch Glide
          const deltaSemi = prev.midi - curr.midi;
          const absSemi = Math.abs(deltaSemi);
          const cp = curr.event.physics;
          const hasExplicitPort = Boolean(
            cp?.portamento ||
              cp?.articulation === 'portamento' ||
              cp?.playingTechnique === 'portamento' ||
              hasMod(cp, 'portamento') ||
              hasMod(cp, 'port')
          );
          const hasExplicitGlideMs =
            cp?.glideMs !== undefined && Number.isFinite(cp.glideMs) && cp.glideMs > 0;
          const implicitLargeSlur =
            isLegatoTarget && absSemi >= profile.largeIntervalThreshold;

          if (absSemi >= 1 && (hasExplicitPort || hasExplicitGlideMs || implicitLargeSlur)) {
            let glideSec: number;
            if (hasExplicitGlideMs) {
              glideSec = clamp((cp!.glideMs as number) * 0.001, 0.025, 0.45);
            } else if (hasExplicitPort) {
              // Bare .portamento / .port (glideMs === undefined): interval-scaled glide
              glideSec = clamp(
                (0.035 + 0.014 * absSemi) * (1.12 - 0.24 * velNorm),
                0.04,
                0.26
              );
            } else {
              glideSec = clamp(
                0.028 + 0.006 * (absSemi - profile.largeIntervalThreshold + 1),
                0.028,
                0.11
              );
            }
            glideSec = Math.min(glideSec, 0.42 * Math.max(0.01, curr.durSec));
            currPlan.portamentoGlideSec = glideSec;
            currPlan.portamentoStartSemitones =
              hasExplicitPort || hasExplicitGlideMs
                ? deltaSemi
                : Math.sign(deltaSemi) * Math.min(absSemi, 4.0);
          }

          // Same-pitch legato re-bow (-4 to -6 dB dip + forced RR swap; EXCLUDE .trem per S-10!)
          if (isLegatoTarget && curr.midi === prev.midi && !isTremolo) {
            currPlan.isSamePitchRebow = true;
            const dipDb = -4.0 - 2.0 * (1.0 - velNorm); // -4 dB @ ff .. -6 dB @ pp
            currPlan.rebowDipGain = Math.pow(10.0, dipDb / 20.0);
            currPlan.rebowDipSec = clamp(xfadeSec, 0.035, 0.06);
            const trackPos = eventPosInTrack.get(currIdx);
            if (trackPos !== undefined) {
              forceRrSwap[trackPos] = 1;
            }
          }
        }
      }
    }

    // =========================================================================
    // PASS 3: Neighbor-Borrowing Round-Robin & Deterministic Humanization
    // =========================================================================
    const lastRrSlotByMidi = new Map<number, number>();

    for (let idx = 0; idx < indices.length; idx++) {
      const evIdx = indices[idx];
      const item = events[evIdx];
      const plan = plans[evIdx];
      const profile = FAMILY_PROFILES[plan.family];
      const detached = isDetachedEvent(item, plan.family);

      const prevSlot = lastRrSlotByMidi.get(item.midi);
      let rrSlot =
        prevSlot === undefined ? plan.divisiVoiceIndex & 3 : (prevSlot + 1) & 3;

      if (forceRrSwap[idx] === 1) {
        const pIdx = prevPlanIdxByEvent[evIdx];
        if (pIdx >= 0 && rrSlot === plans[pIdx].rrSlot) {
          rrSlot = (rrSlot + 1) & 3;
        }
      }
      lastRrSlotByMidi.set(item.midi, rrSlot);

      // Range clamping against playable instrument range
      const [minMidi, maxMidi] = resolveInstrumentRange(item, profile);
      const rawOffset = RR_SEMITONE_CYCLE[rrSlot];
      let offset = rawOffset;
      const cand = item.midi + rawOffset;
      if (cand < minMidi || cand > maxMidi) {
        const reflected = -rawOffset;
        const candRefl = item.midi + reflected;
        if (candRefl >= minMidi && candRefl <= maxMidi) {
          offset = reflected;
        } else {
          offset = clamp(rawOffset, minMidi - item.midi, maxMidi - item.midi);
        }
      }

      plan.rrSlot = rrSlot;
      plan.rrSemitoneOffset = offset;
      plan.borrowedMidi = item.midi + offset;
      plan.rrPitchCompensationRatio = Math.pow(2.0, -offset / 12.0);
      plan.rrFormantTiltDb = clamp(1.35 * offset, -3.0, 3.5);
      plan.rrTiltPivotHz = profile.rrTiltPivotHz;
      plan.rrFormantShiftRatio = Math.pow(2.0, offset / 12.0);

      // Deterministic 3-step LCG humanization (timing, pitch, gain)
      let lcg = plan.deterministicSeed | 0;
      lcg = (Math.imul(lcg, 1664525) + 1013904223) | 0;
      const uTime = ((lcg >>> 16) / 32768.0) - 1.0;
      lcg = (Math.imul(lcg, 1664525) + 1013904223) | 0;
      const uPitch = ((lcg >>> 16) / 32768.0) - 1.0;
      lcg = (Math.imul(lcg, 1664525) + 1013904223) | 0;
      const uGain = ((lcg >>> 16) / 32768.0) - 1.0;

      const maxTimingMs = enableMicroTiming
        ? detached
          ? 2.5
          : plan.family === 'piano_perc'
            ? 1.5
            : 5.0
        : 0.0;
      const maxPitchCents =
        plan.family === 'piano_perc' ? 0.4 : plan.family === 'strings_bowed' ? 2.8 : 1.8;
      const maxGainDb = detached ? 0.85 : 0.55;

      plan.humanTimingOffsetSec = uTime * maxTimingMs * 0.001;
      plan.humanDetuneCents = uPitch * maxPitchCents;
      plan.humanGainScalar = Math.pow(10.0, (uGain * maxGainDb) / 20.0);

      // =======================================================================
      // PASS 4: Phase-Matched Note-Head Overlays (.marc, .sfz, .fp, .rfz)
      // =======================================================================
      const velNorm = clamp(resolveNormalizedVelocity(item), 0.05, 1.0);
      const velCurve = Math.pow(velNorm, 0.85);
      const overlayKind = detectOverlayKind(item.event.physics);
      plan.overlayKind = overlayKind;

      if (overlayKind === OverlayKind.Sforzando) {
        plan.overlayDurSec = lerp(0.085, 0.055, velNorm);
        plan.overlayGain = lerp(0.45, 0.85, velCurve);
      } else if (overlayKind === OverlayKind.FortePiano) {
        const phys = item.event.physics;
        const hasDescendingTarget =
          item.hasExternalDynamicCurve === true ||
          (phys?.startVelocity !== undefined &&
            phys?.endVelocity !== undefined &&
            phys.endVelocity < phys.startVelocity - 1) ||
          (phys?.expression !== undefined &&
            phys.expression.end < phys.expression.start - 0.02);
        plan.overlayDurSec = lerp(0.09, 0.06, velNorm);
        plan.overlayGain = lerp(0.5, 0.9, velCurve);
        plan.fpDropSec = lerp(0.11, 0.065, velNorm);
        plan.fpSustainFloor = lerp(0.32, 0.4, velNorm);
        plan.fpDropManagedExternally = hasDescendingTarget;
      } else if (overlayKind === OverlayKind.Rinforzando) {
        plan.overlayDurSec = lerp(0.11, 0.07, velNorm);
        plan.overlayGain = lerp(0.38, 0.72, velCurve);
      } else if (overlayKind === OverlayKind.Marcato) {
        plan.overlayDurSec = lerp(0.07, 0.04, velNorm);
        plan.overlayGain = lerp(0.3, 0.65, velCurve);
      }

      // =======================================================================
      // PASS 5: Delayed Coupled Vibrato & CC21 Vib(t)
      // =======================================================================
      const p = item.event.physics;
      const explicitNonVib =
        p?.vibrato === false ||
        p?.vibratoMode === 'non_vib' ||
        hasMod(p, 'non_vib');
      const explicitVib =
        !explicitNonVib &&
        (p?.vibrato === true ||
          p?.vibratoMode === 'vib' ||
          hasMod(p, 'vib') ||
          hasMod(p, 'vibrato'));

      const percussiveFamily =
        plan.family === 'strings_plucked' || plan.family === 'piano_perc';
      const tooShort = item.durSec < 0.16 && !explicitVib;

      if (explicitNonVib || (percussiveFamily && !explicitVib) || tooShort) {
        plan.vibratoEnabled = false;
        plan.vibratoDelaySec = 0.0;
        plan.vibratoRampSec = 0.0;
        plan.vibratoRateHz = 0.0;
        plan.vibratoInitPhase = 0.0;
        plan.vibratoMaxFmCents = 0.0;
        plan.vibratoMaxAmDepth = 0.0;
        plan.vibratoMaxFormantShift = 0.0;
        plan.vibratoCc21Default = 0.0;
        plan.vibratoCc21Points = null;
      } else {
        const isClarinet = `${item.sfInstrument || ''} ${item.patch || ''}`
          .toLowerCase()
          .includes('clarinet');
        const isSoloStrings =
          plan.family === 'strings_bowed' && !plan.isEnsembleSection;

        const baseDelay = isClarinet ? 0.32 : profile.vibDelaySec;
        const baseFm = isClarinet
          ? explicitVib
            ? 18.0
            : 8.0
          : isSoloStrings
            ? 28.0
            : profile.vibMaxFmCents;
        const depthBoost = explicitVib ? 1.35 : 1.0;

        plan.vibratoEnabled = true;
        plan.vibratoDelaySec =
          baseDelay * (plan.isLegatoTarget ? 0.55 : 1.0) * (explicitVib ? 0.7 : 1.0);
        plan.vibratoRampSec = profile.vibRampSec * (explicitVib ? 0.8 : 1.0);
        plan.vibratoRateHz =
          Math.max(3.5, profile.vibRateHz || 5.2) +
          hashSigned01(plan.deterministicSeed, 23) * 0.35;
        plan.vibratoInitPhase = fract(
          plan.divisiVoiceIndex * 0.6180339887 +
            hashUnit01(plan.deterministicSeed, 29)
        );
        plan.vibratoMaxFmCents = baseFm * depthBoost;
        plan.vibratoMaxAmDepth = profile.vibMaxAm * depthBoost;
        plan.vibratoMaxFormantShift = profile.vibMaxFormant * depthBoost;

        const cc21 = extractCc21(item, velNorm, explicitVib);
        plan.vibratoCc21Default = cc21.defaultVal;
        plan.vibratoCc21Points = cc21.points;
      }

      // Pre-multiplied convenience scalars
      plan.combinedPitchRatio =
        plan.rrPitchCompensationRatio *
        Math.pow(2.0, (plan.humanDetuneCents + plan.divisiDetuneCents) / 1200.0);
      plan.combinedGainScalar = plan.divisiGainScalar * plan.humanGainScalar;
      plan.plannedStartSec = Math.max(
        0.0,
        item.startSec + plan.humanTimingOffsetSec + plan.divisiTimingOffsetSec
      );
      plan.plannedPan = clamp(item.pan + plan.divisiPanOffset, -0.92, 0.92);
    }
  }

  return plans;
}

// ---------------------------------------------------------------------------
// 256-Voice Fixed-Capacity Zero-Allocation SoA Runtime Engine
// ---------------------------------------------------------------------------

export class PerformanceArticulationEngine {
  public readonly maxVoices: number;

  // O(1) free-list stack
  private readonly freeSlots: Int32Array;
  private freeTop: number;
  private readonly active: Uint8Array;

  // Voice timing & fundamental
  private readonly sampleRate: Float32Array;
  private readonly elapsedSec: Float64Array;
  private readonly durSec: Float64Array;
  private readonly baseFreqHz: Float32Array;
  private readonly familyCode: Uint8Array;

  // Legato crossfade & re-bow dip
  private readonly xfadeInSec: Float32Array;
  private readonly xfadeOutSec: Float32Array;
  private readonly xfadeOutStartSec: Float32Array;
  private readonly isSamePitchRebow: Uint8Array;
  private readonly rebowDipSec: Float32Array;
  private readonly rebowDipGain: Float32Array;

  // Portamento glide
  private readonly glideSec: Float32Array;
  private readonly glideStartSemis: Float32Array;

  // Note-head overlay & .fp drop
  private readonly overlayKind: Uint8Array;
  private readonly overlayDurSec: Float32Array;
  private readonly overlayGain: Float32Array;
  private readonly overlayElapsedSec: Float64Array;
  private readonly overlayPhase: Float64Array;
  private readonly overlayPhaseInc: Float64Array;
  private readonly overlayLcg: Int32Array;
  private readonly overlayLpState: Float32Array;
  private readonly fpDropSec: Float32Array;
  private readonly fpSustainFloor: Float32Array;
  private readonly fpDropSuppressed: Uint8Array;

  // RR inverse spectral tilt + 1st-order all-pass phase-dispersal filter (stereo)
  private readonly rrTiltActive: Uint8Array;
  private readonly rrShelfActive: Uint8Array;
  private readonly rrTiltB0: Float32Array;
  private readonly rrTiltB1: Float32Array;
  private readonly rrTiltA1: Float32Array;
  private readonly rrTiltX1L: Float32Array;
  private readonly rrTiltY1L: Float32Array;
  private readonly rrTiltX1R: Float32Array;
  private readonly rrTiltY1R: Float32Array;
  private readonly rrApActive: Uint8Array;
  private readonly rrApCoeff: Float32Array;
  private readonly rrApX1L: Float32Array;
  private readonly rrApY1L: Float32Array;
  private readonly rrApX1R: Float32Array;
  private readonly rrApY1R: Float32Array;
  private readonly rrFormantShift: Float32Array;

  // Delayed coupled vibrato
  private readonly vibEnabled: Uint8Array;
  private readonly vibDelaySec: Float32Array;
  private readonly vibRampSec: Float32Array;
  private readonly vibRateHz: Float32Array;
  private readonly vibPhase: Float64Array;
  private readonly vibDriftPhase: Float64Array;
  private readonly vibMaxFmCents: Float32Array;
  private readonly vibMaxAmDepth: Float32Array;
  private readonly vibMaxFormantShift: Float32Array;
  private readonly vibCc21Default: Float32Array;
  private readonly vibCc21Smoothed: Float32Array;
  private readonly vibCurveRef: Array<Float32Array | null>;

  // Base scalars & previous-block continuity
  private readonly basePitchRatio: Float32Array;
  private readonly baseGainScalar: Float32Array;
  private readonly prevGain: Float32Array;
  private readonly prevPitchRatio: Float32Array;
  private readonly prevFormantScale: Float32Array;

  // Single pre-allocated scratch output struct
  private readonly scratchOut: ArticulationBlockOut;

  constructor(maxVoices: number = 256) {
    this.maxVoices = Math.max(1, maxVoices | 0);
    const n = this.maxVoices;

    this.freeSlots = new Int32Array(n);
    this.active = new Uint8Array(n);

    this.sampleRate = new Float32Array(n);
    this.elapsedSec = new Float64Array(n);
    this.durSec = new Float64Array(n);
    this.baseFreqHz = new Float32Array(n);
    this.familyCode = new Uint8Array(n);

    this.xfadeInSec = new Float32Array(n);
    this.xfadeOutSec = new Float32Array(n);
    this.xfadeOutStartSec = new Float32Array(n);
    this.isSamePitchRebow = new Uint8Array(n);
    this.rebowDipSec = new Float32Array(n);
    this.rebowDipGain = new Float32Array(n);

    this.glideSec = new Float32Array(n);
    this.glideStartSemis = new Float32Array(n);

    this.overlayKind = new Uint8Array(n);
    this.overlayDurSec = new Float32Array(n);
    this.overlayGain = new Float32Array(n);
    this.overlayElapsedSec = new Float64Array(n);
    this.overlayPhase = new Float64Array(n);
    this.overlayPhaseInc = new Float64Array(n);
    this.overlayLcg = new Int32Array(n);
    this.overlayLpState = new Float32Array(n);
    this.fpDropSec = new Float32Array(n);
    this.fpSustainFloor = new Float32Array(n);
    this.fpDropSuppressed = new Uint8Array(n);

    this.rrTiltActive = new Uint8Array(n);
    this.rrShelfActive = new Uint8Array(n);
    this.rrTiltB0 = new Float32Array(n);
    this.rrTiltB1 = new Float32Array(n);
    this.rrTiltA1 = new Float32Array(n);
    this.rrTiltX1L = new Float32Array(n);
    this.rrTiltY1L = new Float32Array(n);
    this.rrTiltX1R = new Float32Array(n);
    this.rrTiltY1R = new Float32Array(n);
    this.rrApActive = new Uint8Array(n);
    this.rrApCoeff = new Float32Array(n);
    this.rrApX1L = new Float32Array(n);
    this.rrApY1L = new Float32Array(n);
    this.rrApX1R = new Float32Array(n);
    this.rrApY1R = new Float32Array(n);
    this.rrFormantShift = new Float32Array(n);

    this.vibEnabled = new Uint8Array(n);
    this.vibDelaySec = new Float32Array(n);
    this.vibRampSec = new Float32Array(n);
    this.vibRateHz = new Float32Array(n);
    this.vibPhase = new Float64Array(n);
    this.vibDriftPhase = new Float64Array(n);
    this.vibMaxFmCents = new Float32Array(n);
    this.vibMaxAmDepth = new Float32Array(n);
    this.vibMaxFormantShift = new Float32Array(n);
    this.vibCc21Default = new Float32Array(n);
    this.vibCc21Smoothed = new Float32Array(n);
    this.vibCurveRef = new Array<Float32Array | null>(n).fill(null);

    this.basePitchRatio = new Float32Array(n);
    this.baseGainScalar = new Float32Array(n);
    this.prevGain = new Float32Array(n);
    this.prevPitchRatio = new Float32Array(n);
    this.prevFormantScale = new Float32Array(n);

    this.scratchOut = {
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

    this.freeTop = n;
    this.reset();
  }

  public reset(): void {
    const n = this.maxVoices;
    this.active.fill(0);
    this.fpDropSuppressed.fill(0);
    this.rrTiltActive.fill(0);
    this.rrShelfActive.fill(0);
    this.rrApActive.fill(0);
    this.freeTop = n;
    for (let i = 0; i < n; i++) {
      this.freeSlots[i] = n - 1 - i;
      this.vibCurveRef[i] = null;
    }
  }

  public getActiveVoiceCount(): number {
    return this.maxVoices - this.freeTop;
  }

  public allocateVoice(
    plan: ArticulationPlan,
    baseFreqHz: number,
    sampleRate: number,
    externalDynamicCurveActive?: boolean
  ): number {
    if (this.freeTop <= 0) return -1;
    const slot = this.freeSlots[--this.freeTop];
    const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
    const f0 = clamp(Number.isFinite(baseFreqHz) ? baseFreqHz : 440.0, 20.0, sr * 0.45);

    this.active[slot] = 1;
    this.sampleRate[slot] = sr;
    this.elapsedSec[slot] = 0.0;
    this.durSec[slot] = Math.max(0.005, plan.plannedDurSec);
    this.baseFreqHz[slot] = f0;
    this.familyCode[slot] = plan.familyCode;

    // Legato & re-bow
    this.xfadeInSec[slot] = plan.legatoInCrossfadeSec;
    this.xfadeOutSec[slot] = plan.hasLegatoNext ? plan.legatoOutCrossfadeSec : 0.0;
    this.xfadeOutStartSec[slot] = plan.hasLegatoNext
      ? Math.max(0.0, plan.plannedDurSec - plan.legatoOutCrossfadeSec)
      : plan.plannedDurSec;
    this.isSamePitchRebow[slot] = plan.isSamePitchRebow ? 1 : 0;
    this.rebowDipSec[slot] = plan.rebowDipSec;
    this.rebowDipGain[slot] = plan.rebowDipGain;

    // Portamento
    this.glideSec[slot] = plan.portamentoGlideSec;
    this.glideStartSemis[slot] = plan.portamentoStartSemitones;

    // Note-head overlay & .fp
    this.overlayKind[slot] = plan.overlayKind;
    this.overlayDurSec[slot] = plan.overlayDurSec;
    this.overlayGain[slot] = plan.overlayGain;
    this.overlayElapsedSec[slot] = 0.0;
    this.overlayPhase[slot] = 0.0;
    this.overlayPhaseInc[slot] = f0 / sr;
    this.overlayLcg[slot] = (plan.deterministicSeed | 0) || 0x13579bdf;
    this.overlayLpState[slot] = 0.0;
    this.fpDropSec[slot] = Math.max(0.005, plan.fpDropSec);
    this.fpSustainFloor[slot] = clamp(plan.fpSustainFloor, 0.1, 1.0);
    const suppressFp =
      externalDynamicCurveActive !== undefined
        ? externalDynamicCurveActive
        : Boolean(plan.fpDropManagedExternally);
    this.fpDropSuppressed[slot] = suppressFp ? 1 : 0;

    // 1st-order bilinear symmetric inverse spectral tilt filter + 1st-order all-pass phase dispersal
    this.rrTiltX1L[slot] = 0.0;
    this.rrTiltY1L[slot] = 0.0;
    this.rrTiltX1R[slot] = 0.0;
    this.rrTiltY1R[slot] = 0.0;
    this.rrApX1L[slot] = 0.0;
    this.rrApY1L[slot] = 0.0;
    this.rrApX1R[slot] = 0.0;
    this.rrApY1R[slot] = 0.0;
    this.rrFormantShift[slot] = plan.rrFormantShiftRatio;

    const shelfActive = Math.abs(plan.rrFormantTiltDb) > 0.01;
    if (shelfActive) {
      const fc = clamp(plan.rrTiltPivotHz, 200.0, sr * 0.42);
      const K = Math.tan((Math.PI * fc) / sr);
      const gSqrt = Math.pow(10.0, plan.rrFormantTiltDb / 40.0);
      const invA0 = 1.0 / (K * gSqrt + 1.0);
      this.rrShelfActive[slot] = 1;
      this.rrTiltB0[slot] = (K + gSqrt) * invA0;
      this.rrTiltB1[slot] = (K - gSqrt) * invA0;
      this.rrTiltA1[slot] = (K * gSqrt - 1.0) * invA0;
    } else {
      this.rrShelfActive[slot] = 0;
      this.rrTiltB0[slot] = 1.0;
      this.rrTiltB1[slot] = 0.0;
      this.rrTiltA1[slot] = 0.0;
    }

    const rrSlotMasked = plan.rrSlot & 3;
    const apRatio = RR_ALLPASS_FREQ_RATIO[rrSlotMasked];
    if (apRatio > 0.0) {
      const fAp = clamp(f0 * apRatio, 20.0, sr * 0.42);
      const kAp = Math.tan((Math.PI * fAp) / sr);
      this.rrApActive[slot] = 1;
      this.rrApCoeff[slot] = (kAp - 1.0) / (kAp + 1.0);
    } else {
      this.rrApActive[slot] = 0;
      this.rrApCoeff[slot] = 0.0;
    }

    this.rrTiltActive[slot] = shelfActive || apRatio > 0.0 ? 1 : 0;

    // Delayed coupled vibrato
    this.vibEnabled[slot] = plan.vibratoEnabled ? 1 : 0;
    this.vibDelaySec[slot] = plan.vibratoDelaySec;
    this.vibRampSec[slot] = plan.vibratoRampSec;
    this.vibRateHz[slot] = plan.vibratoRateHz;
    this.vibPhase[slot] = plan.vibratoInitPhase;
    this.vibDriftPhase[slot] = fract(plan.vibratoInitPhase * 1.73205);
    this.vibMaxFmCents[slot] = plan.vibratoMaxFmCents;
    this.vibMaxAmDepth[slot] = plan.vibratoMaxAmDepth;
    this.vibMaxFormantShift[slot] = plan.vibratoMaxFormantShift;
    this.vibCc21Default[slot] = plan.vibratoCc21Default;
    // G-02: initialize k-rate smoother to default so there is no cold-start lag
    this.vibCc21Smoothed[slot] = plan.vibratoCc21Default;
    this.vibCurveRef[slot] = plan.vibratoCc21Points;

    // Base scalars & smooth t = 0 continuity
    this.basePitchRatio[slot] = plan.combinedPitchRatio;
    this.baseGainScalar[slot] = plan.combinedGainScalar;
    this.prevGain[slot] = plan.legatoInCrossfadeSec > 0.0 ? 0.0 : plan.combinedGainScalar;
    this.prevPitchRatio[slot] =
      plan.portamentoGlideSec > 0.0
        ? plan.combinedPitchRatio * Math.pow(2.0, plan.portamentoStartSemitones / 12.0)
        : plan.combinedPitchRatio;
    this.prevFormantScale[slot] = plan.rrFormantShiftRatio;

    return slot;
  }

  public releaseVoice(slot: number): void {
    if (slot < 0 || slot >= this.maxVoices || this.active[slot] === 0) return;
    this.active[slot] = 0;
    this.fpDropSuppressed[slot] = 0;
    this.vibCurveRef[slot] = null;
    this.freeSlots[this.freeTop++] = slot;
  }

  /**
   * Coordinates `.fp` sustain drop ownership with `OrchestralEngineCore` (P1-6):
   * pass `true` when the host already evaluates an explicit descending dynamic/expression
   * target curve so `.fp` sustain gain never stacks into a double -38 dB drop.
   */
  public setFpSustainDropSuppressed(slot: number, suppressed: boolean): void {
    if (slot < 0 || slot >= this.maxVoices || this.active[slot] === 0) return;
    this.fpDropSuppressed[slot] = suppressed ? 1 : 0;
  }

  /**
   * Evaluates articulation gain, pitch ratio, and body-formant scale across `blockFrames`.
   * Strictly zero heap allocations.
   */
  public evaluateBlock(
    slot: number,
    blockFrames: number,
    cc21Override?: number,
    out?: ArticulationBlockOut,
    externalDynamicCurveActive?: boolean
  ): ArticulationBlockOut {
    const res = out ?? this.scratchOut;
    if (slot < 0 || slot >= this.maxVoices || this.active[slot] === 0) {
      res.gainStart = 0.0;
      res.gainEnd = 0.0;
      res.pitchRatioStart = 1.0;
      res.pitchRatioEnd = 1.0;
      res.formantScaleStart = 1.0;
      res.formantScaleEnd = 1.0;
      res.overlayActive = false;
      res.rrTiltActive = false;
      res.finished = true;
      return res;
    }

    const sr = this.sampleRate[slot];
    const blockDt = blockFrames / sr;
    const tStart = this.elapsedSec[slot];
    const t = tStart + blockDt;
    const dur = this.durSec[slot];

    // 1. Gain envelope (legato in/out equal-power, same-pitch re-bow dip, .fp drop)
    let g = 1.0;

    const xfIn = this.xfadeInSec[slot];
    if (xfIn > 0.0 && t < xfIn) {
      g *= fastSinNorm((t / xfIn) * 0.25);
    }

    const xfOut = this.xfadeOutSec[slot];
    const xfOutStart = this.xfadeOutStartSec[slot];
    if (xfOut > 0.0 && t > xfOutStart) {
      const uOut = Math.min(1.0, (t - xfOutStart) / xfOut);
      g *= fastSinNorm(0.25 + uOut * 0.25);
    }

    if (this.isSamePitchRebow[slot] === 1) {
      const dipSec = this.rebowDipSec[slot];
      if (dipSec > 0.0 && t < dipSec) {
        const uDip = t / dipSec;
        g *= 1.0 - (1.0 - this.rebowDipGain[slot]) * fastSinNorm(uDip * 0.5);
      }
    }

    const suppressFp =
      externalDynamicCurveActive !== undefined
        ? externalDynamicCurveActive
        : this.fpDropSuppressed[slot] === 1;
    if (this.overlayKind[slot] === OverlayKind.FortePiano && !suppressFp) {
      const attackEnd = this.overlayDurSec[slot] * 0.35;
      if (t > attackEnd) {
        const uDrop = Math.min(1.0, (t - attackEnd) / this.fpDropSec[slot]);
        const floor = this.fpSustainFloor[slot];
        const rem = 1.0 - uDrop;
        g *= floor + (1.0 - floor) * rem * rem;
      }
    }

    // 2. Portamento pitch glide (cubic Hermite ease-in-out)
    let glideCents = 0.0;
    const gSec = this.glideSec[slot];
    if (gSec > 0.0 && t < gSec) {
      const uG = t / gSec;
      const s = 1.0 - uG * uG * (3.0 - 2.0 * uG);
      glideCents = this.glideStartSemis[slot] * 100.0 * s;
    }

    // 3. Delayed Coupled Vibrato (FM + AM + Body Formant, bypassed when vibEnabled === 0)
    let vibFmCents = 0.0;
    let vibAmScalar = 1.0;
    let vibFormantScalar = 1.0;

    if (this.vibEnabled[slot] === 1) {
      let cc21Target: number;
      if (cc21Override !== undefined && Number.isFinite(cc21Override)) {
        cc21Target = clamp(cc21Override, 0.0, 1.0);
      } else {
        const curve = this.vibCurveRef[slot];
        if (curve && curve.length >= 4) {
          const uNote = clamp(t / dur, 0.0, 1.0);
          cc21Target = curve[curve.length - 1];
          if (uNote <= curve[0]) {
            cc21Target = curve[1];
          } else {
            for (let i = 2; i < curve.length; i += 2) {
              if (uNote <= curve[i]) {
                const u0 = curve[i - 2];
                const v0 = curve[i - 1];
                const u1 = curve[i];
                const v1 = curve[i + 1];
                const frac = u1 > u0 ? (uNote - u0) / (u1 - u0) : 0.0;
                cc21Target = v0 + (v1 - v0) * frac;
                break;
              }
            }
          }
        } else {
          cc21Target = this.vibCc21Default[slot];
        }
      }

      // G-02: sample-rate/block-size-invariant 1-pole k-rate smoother (tau = 12 ms)
      const alphaCc = 1.0 - Math.exp(-blockDt / 0.012);
      const cc21 =
        this.vibCc21Smoothed[slot] +
        (cc21Target - this.vibCc21Smoothed[slot]) * alphaCc;
      this.vibCc21Smoothed[slot] = cc21;

      const delay = this.vibDelaySec[slot];
      let envVib = 0.0;
      if (t > delay) {
        const ramp = this.vibRampSec[slot];
        const uR = ramp > 1e-4 ? Math.min(1.0, (t - delay) / ramp) : 1.0;
        envVib = uR * uR * (3.0 - 2.0 * uR);
      }

      // Advance organic drift & vibrato phase
      let driftPh = this.vibDriftPhase[slot] + 0.37 * blockDt;
      if (driftPh >= 1.0) driftPh -= Math.floor(driftPh);
      this.vibDriftPhase[slot] = driftPh;

      const instRate = this.vibRateHz[slot] * (1.0 + 0.03 * fastSinNorm(driftPh));
      let ph = this.vibPhase[slot] + instRate * blockDt;
      if (ph >= 1.0) ph -= Math.floor(ph);
      this.vibPhase[slot] = ph;

      const effDepth = envVib * cc21;
      if (effDepth > 1e-6) {
        vibFmCents = effDepth * this.vibMaxFmCents[slot] * fastSinNorm(ph);
        vibAmScalar =
          1.0 + effDepth * this.vibMaxAmDepth[slot] * fastSinNorm(ph + 0.125);
        vibFormantScalar =
          1.0 +
          effDepth * this.vibMaxFormantShift[slot] * fastSinNorm(ph + 0.9167);
      }
    }

    // G-02: exact Math.pow(2, totalCents / 1200) once per k-rate block
    const totalCents = glideCents + vibFmCents;
    const pitchModRatio =
      totalCents === 0.0 ? 1.0 : Math.pow(2.0, totalCents / 1200.0);

    const endPitchRatio = this.basePitchRatio[slot] * pitchModRatio;
    const endFormantScale = this.rrFormantShift[slot] * vibFormantScalar;
    const endGain = g * vibAmScalar * this.baseGainScalar[slot];

    res.gainStart = this.prevGain[slot];
    res.gainEnd = endGain;
    res.pitchRatioStart = this.prevPitchRatio[slot];
    res.pitchRatioEnd = endPitchRatio;
    res.formantScaleStart = this.prevFormantScale[slot];
    res.formantScaleEnd = endFormantScale;
    res.overlayActive =
      this.overlayKind[slot] !== OverlayKind.None &&
      tStart < this.overlayDurSec[slot];
    res.rrTiltActive = this.rrTiltActive[slot] === 1;
    res.finished = t >= dur;

    this.prevGain[slot] = endGain;
    this.prevPitchRatio[slot] = endPitchRatio;
    this.prevFormantScale[slot] = endFormantScale;
    this.elapsedSec[slot] = t;

    return res;
  }

  /**
   * In-place zero-allocation 1st-order bilinear symmetric spectral tilt filter cascaded with
   * a 1st-order flat-magnitude all-pass phase-dispersal stage `H(z) = (a + z^-1)/(1 + a*z^-1)`
   * for Neighbor-Borrowing Round-Robin formant compensation & phase decorrelation.
   */
  public processRrTiltBlock(
    slot: number,
    bufL: Float32Array,
    bufR: Float32Array | null,
    offset: number,
    blockFrames: number
  ): void {
    if (
      slot < 0 ||
      slot >= this.maxVoices ||
      this.active[slot] === 0 ||
      this.rrTiltActive[slot] === 0 ||
      blockFrames <= 0
    ) {
      return;
    }

    const doShelf = this.rrShelfActive[slot] === 1;
    const doAp = this.rrApActive[slot] === 1;
    const b0 = this.rrTiltB0[slot];
    const b1 = this.rrTiltB1[slot];
    const a1 = this.rrTiltA1[slot];
    const apA = this.rrApCoeff[slot];
    let x1L = this.rrTiltX1L[slot];
    let y1L = this.rrTiltY1L[slot];
    let apX1L = this.rrApX1L[slot];
    let apY1L = this.rrApY1L[slot];
    const end = Math.min(bufL.length, offset + blockFrames);

    if (bufR !== null) {
      let x1R = this.rrTiltX1R[slot];
      let y1R = this.rrTiltY1R[slot];
      let apX1R = this.rrApX1R[slot];
      let apY1R = this.rrApY1R[slot];
      const endStereo = Math.min(end, bufR.length);
      for (let i = offset; i < endStereo; i++) {
        let sL = bufL[i];
        let sR = bufR[i];
        if (doShelf) {
          const yL = b0 * sL + b1 * x1L - a1 * y1L;
          x1L = sL;
          y1L = yL;
          sL = yL;

          const yR = b0 * sR + b1 * x1R - a1 * y1R;
          x1R = sR;
          y1R = yR;
          sR = yR;
        }
        if (doAp) {
          const zL = apA * (sL - apY1L) + apX1L;
          apX1L = sL;
          apY1L = zL;
          sL = zL;

          const zR = apA * (sR - apY1R) + apX1R;
          apX1R = sR;
          apY1R = zR;
          sR = zR;
        }
        bufL[i] = sL;
        bufR[i] = sR;
      }
      if (doShelf) {
        this.rrTiltX1R[slot] = x1R;
        this.rrTiltY1R[slot] = flushDenormal(y1R);
      }
      if (doAp) {
        this.rrApX1R[slot] = apX1R;
        this.rrApY1R[slot] = flushDenormal(apY1R);
      }
    } else {
      for (let i = offset; i < end; i++) {
        let sL = bufL[i];
        if (doShelf) {
          const yL = b0 * sL + b1 * x1L - a1 * y1L;
          x1L = sL;
          y1L = yL;
          sL = yL;
        }
        if (doAp) {
          const zL = apA * (sL - apY1L) + apX1L;
          apX1L = sL;
          apY1L = zL;
          sL = zL;
        }
        bufL[i] = sL;
      }
    }

    if (doShelf) {
      this.rrTiltX1L[slot] = x1L;
      this.rrTiltY1L[slot] = flushDenormal(y1L);
    }
    if (doAp) {
      this.rrApX1L[slot] = apX1L;
      this.rrApY1L[slot] = flushDenormal(apY1L);
    }
  }

  /**
   * Zero-allocation phase-locked note-head transient overlay accumulator for
   * `.marc`, `.sfz`, `.fp`, `.rfz`. Starts at phase = 0 (positive-going zero crossing)
   * to sum constructively with `findPhaseMatchedStartSample`.
   */
  public accumulateOverlayBlock(
    slot: number,
    outL: Float32Array,
    outR: Float32Array | null,
    offset: number,
    blockFrames: number,
    panGainL: number,
    panGainR: number
  ): void {
    if (
      slot < 0 ||
      slot >= this.maxVoices ||
      this.active[slot] === 0 ||
      blockFrames <= 0
    ) {
      return;
    }

    const kind = this.overlayKind[slot];
    if (kind === OverlayKind.None) return;

    const ovDur = this.overlayDurSec[slot];
    let t = this.overlayElapsedSec[slot];
    if (t >= ovDur || ovDur <= 1e-6) return;

    const invSr = 1.0 / this.sampleRate[slot];
    const invDur = 1.0 / ovDur;
    const gain = this.overlayGain[slot];
    const phaseInc = this.overlayPhaseInc[slot];
    const fam = this.familyCode[slot];

    // Family harmonic & noise blend weights
    let w1 = 0.65;
    let w2 = 0.22;
    let w3 = 0.08;
    let wNoise = 0.12;
    if (fam === ArticulationFamilyCode.StringsBowed) {
      w1 = 0.55;
      w2 = 0.25;
      w3 = 0.12;
      wNoise = 0.22;
    } else if (
      fam === ArticulationFamilyCode.BrassWarm ||
      fam === ArticulationFamilyCode.BrassBright
    ) {
      w1 = 0.5;
      w2 = 0.3;
      w3 = 0.22;
      wNoise = 0.18;
    } else if (fam === ArticulationFamilyCode.Woodwinds) {
      w1 = 0.6;
      w2 = 0.2;
      w3 = 0.1;
      wNoise = 0.28;
    }

    const attackFrac =
      kind === OverlayKind.Rinforzando
        ? 0.22
        : kind === OverlayKind.Marcato
          ? 0.1
          : 0.08;
    const invAttack = 1.0 / attackFrac;
    const invDecay = 1.0 / (1.0 - attackFrac);

    let ph = this.overlayPhase[slot];
    let lcg = this.overlayLcg[slot] | 0;
    let lp = this.overlayLpState[slot];

    const end = Math.min(outL.length, offset + blockFrames);
    const hasR = outR !== null;
    const endIdx = hasR ? Math.min(end, outR.length) : end;

    for (let i = offset; i < endIdx; i++) {
      const u = t * invDur;
      if (u >= 1.0) break;

      let env: number;
      if (u < attackFrac) {
        env = u * invAttack;
      } else {
        const rem = 1.0 - (u - attackFrac) * invDecay;
        env = rem * rem;
      }

      const h1 = fastSinNorm(ph);
      const h2 = fastSinNorm(ph * 2.0);
      const h3 = fastSinNorm(ph * 3.0);

      lcg = (Math.imul(lcg, 1664525) + 1013904223) | 0;
      const white = (lcg >> 16) * (1.0 / 32768.0);
      lp += 0.28 * (white - lp);
      const shapedNoise = white - lp; // crisp high-passed rosin/lip/chiff texture

      const sample = (w1 * h1 + w2 * h2 + w3 * h3 + wNoise * shapedNoise) * env * gain;
      outL[i] += sample * panGainL;
      if (hasR) {
        outR[i] += sample * panGainR;
      }

      ph += phaseInc;
      if (ph >= 1.0) ph -= 1.0;
      t += invSr;
    }

    this.overlayElapsedSec[slot] = t;
    this.overlayPhase[slot] = ph;
    this.overlayLcg[slot] = lcg;
    this.overlayLpState[slot] = flushDenormal(lp);
  }
}
