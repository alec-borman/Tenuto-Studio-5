/**
 * src/audio/orchestra/ConcertHallStage.ts
 * Concertgebouw / Musikverein-class 20m x 13m x 11m Z-up orchestral stage,
 * 28-section American/European seating tables, 4-tap Image Source Method (ISM),
 * ISO 9613-1 air-absorption variable-slope RBJ high-shelf biquad,
 * 4-channel True Stereo convolution (Blink parity + Hermitian zero-latency OLA FFT),
 * and pure zero-DOM stateful Signalsmith 4x4 Hadamard FDN late reverb.
 *
 * ZERO imports from AbletonAudioFxEngine.ts or AudioRingBuffer.ts so the
 * AudioWorklet IIFE bundle stays 100% DOM-free [V3 / Seam Lock #5].
 * ZERO `const enum` declarations (`isolatedModules: true`).
 * ZERO heap allocations in per-block DSP paths [MGC-05, MGC-06].
 */

import {
  normalizeSeatingPreset,
  type SeatingPreset,
  type StagePoint3D,
  type StagePosition3D,
} from './types';

export { normalizeSeatingPreset, type SeatingPreset, type StagePoint3D, type StagePosition3D };

// ---------------------------------------------------------------------------
// Stage Geometry & Physical Constants (20m x 13m x 11m Z-up Shoebox)
// ---------------------------------------------------------------------------

export const STAGE_WIDTH_M = 20.0; // x in [-10, +10] (L -> R)
export const STAGE_DEPTH_M = 13.0; // y in [0, 13] (front -> rear)
export const STAGE_HEIGHT_M = 11.0; // z in [0, 11] (floor -> canopy)
export const SPEED_OF_SOUND_M_S = 343.4; // 20 C, 50% RH, 101.325 kPa

export const MAIN_MIC_CENTER: Readonly<StagePoint3D> = Object.freeze({ x: 0.0, y: 0.8, z: 3.2 });
export const MIC_HALF_SPACING_M = 0.2;
export const MAIN_MIC_LEFT: Readonly<StagePoint3D> = Object.freeze({
  x: -MIC_HALF_SPACING_M,
  y: MAIN_MIC_CENTER.y,
  z: MAIN_MIC_CENTER.z,
});
export const MAIN_MIC_RIGHT: Readonly<StagePoint3D> = Object.freeze({
  x: MIC_HALF_SPACING_M,
  y: MAIN_MIC_CENTER.y,
  z: MAIN_MIC_CENTER.z,
});

// Boundary broadband reflection coefficients
export const R_FLOOR = 0.82;
export const R_REAR_WALL = 0.76;
export const R_SIDE_WALL = 0.78;
export const R_CANOPY = 0.74;

// Exact Chromium Blink ConvolverNode calibration constants (third_party/blink/renderer/platform/audio/reverb.cc)
export const BLINK_GAIN_CALIBRATION = 0.00125;
export const BLINK_GAIN_CALIBRATION_SAMPLE_RATE = 44100;
export const BLINK_MIN_POWER = 0.000125;

// Exact ISO 9613-1 reference attenuation constants at 20 C / 50% RH / 101.325 kPa (dB/m)
export const ALPHA_4KHZ_DB_PER_M = 0.029666;
export const ALPHA_8KHZ_DB_PER_M = 0.105291;
export const ALPHA_16KHZ_DB_PER_M = 0.364541;

const LEGACY_FDN_NORM_REF = 0.414608; // sqrt(1 - 0.91^2)
const DENORMAL_EPS = 1e-25;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function fastTanh(x: number): number {
  if (x <= -3.0) return -1.0;
  if (x >= 3.0) return 1.0;
  const x2 = x * x;
  return (x * (27.0 + x2)) / (27.0 + 9.0 * x2);
}

function flushDenormal(v: number): number {
  return v > -DENORMAL_EPS && v < DENORMAL_EPS ? 0.0 : v;
}

function dist3(a: StagePoint3D, b: StagePoint3D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Module-scope linear fractional ring reader (zero closure allocation per block [MGC-05]). */
function readRingLerp(buf: Float32Array, mask: number, pos: number): number {
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  const s0 = buf[i0 & mask];
  const s1 = buf[(i0 + 1) & mask];
  return s0 + (s1 - s0) * frac;
}

// ---------------------------------------------------------------------------
// Zero-DOM Inline Stereo Delay Ring & Stateful Signalsmith 4x4 Hadamard FDN
// ---------------------------------------------------------------------------

/**
 * Pure zero-DOM power-of-two circular stereo delay buffer for AudioWorklet & offline DSP.
 */
export class InlineStereoDelayRing {
  public readonly size: number;
  public readonly mask: number;
  public readonly left: Float32Array;
  public readonly right: Float32Array;
  public writeCursor: number = 0;

  constructor(minCapacity: number) {
    let cap = 16;
    const req = Math.max(16, Math.ceil(minCapacity));
    while (cap < req) cap <<= 1;
    this.size = cap;
    this.mask = cap - 1;
    this.left = new Float32Array(cap);
    this.right = new Float32Array(cap);
  }

  public reset(): void {
    this.left.fill(0);
    this.right.fill(0);
    this.writeCursor = 0;
  }
}

export interface SignalsmithReverbFdnParams {
  decaySec?: number; // default 3.4, clamped [0.25, 16.0]
  dampHz?: number; // default 5600, clamped [800, 16000]
  modDepth?: number; // default 0.35, clamped [0, 1]
  mix?: number; // default 0.45, clamped [0, 1]
}

const DEFAULT_FDN_PARAMS: Readonly<SignalsmithReverbFdnParams> = Object.freeze({});

/**
 * Stateful 4x4 Hadamard Feedback Delay Network (FDN) stereo late diffuser.
 * Survives arbitrarily sized streaming chunks with zero chunk-start mute gates,
 * fractional linear delay interpolation, per-line RT60 feedback (<= 0.992),
 * pre-fastTanh steady-state energy normalization [Convolver #5], and ZERO heap
 * allocations per block [MGC-05].
 */
export class SignalsmithReverbFdnState {
  public readonly sampleRate: number;
  private readonly d0: number;
  private readonly d1: number;
  private readonly d2: number;
  private readonly d3: number;
  private readonly ringAB: InlineStereoDelayRing;
  private readonly ringCD: InlineStereoDelayRing;
  private writeCursor: number = 0;
  private lp0: number = 0;
  private lp1: number = 0;
  private lp2: number = 0;
  private lp3: number = 0;
  private lfoPhase: number = 0;

  constructor(sampleRate: number) {
    const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
    this.sampleRate = sr;
    this.d0 = Math.max(4, Math.floor(0.0173 * sr));
    this.d1 = Math.max(8, Math.floor(0.0241 * sr));
    this.d2 = Math.max(12, Math.floor(0.0317 * sr));
    this.d3 = Math.max(16, Math.floor(0.0439 * sr));
    this.ringAB = new InlineStereoDelayRing(this.d1 + 32);
    this.ringCD = new InlineStereoDelayRing(this.d3 + 32);
  }

  public reset(): void {
    this.ringAB.reset();
    this.ringCD.reset();
    this.writeCursor = 0;
    this.lp0 = 0;
    this.lp1 = 0;
    this.lp2 = 0;
    this.lp3 = 0;
    this.lfoPhase = 0;
  }

  public processInto(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    startFrame: number,
    frameCount: number,
    params: SignalsmithReverbFdnParams = DEFAULT_FDN_PARAMS
  ): void {
    if (frameCount <= 0) return;
    const endFrame = Math.min(inL.length, inR.length, outL.length, outR.length, startFrame + frameCount);
    const len = endFrame - startFrame;
    if (len <= 0) return;

    const sr = this.sampleRate;
    const decaySec = clamp(params.decaySec !== undefined ? params.decaySec : 3.4, 0.25, 16.0);
    const dampHz = clamp(params.dampHz !== undefined ? params.dampHz : 5600, 800, 16000);
    const modDepth = clamp(params.modDepth !== undefined ? params.modDepth : 0.35, 0.0, 1.0);
    const mix = clamp(params.mix !== undefined ? params.mix : 0.45, 0.0, 1.0);
    const dryMix = 1.0 - mix;

    const d0 = this.d0;
    const d1 = this.d1;
    const d2 = this.d2;
    const d3 = this.d3;

    // Per-line physical RT60 decay coefficients (up to 0.992 for concert hall tails)
    const invSrDecay = 1.0 / (sr * decaySec);
    const fb0 = clamp(Math.pow(0.001, d0 * invSrDecay), 0.25, 0.992);
    const fb1 = clamp(Math.pow(0.001, d1 * invSrDecay), 0.25, 0.992);
    const fb2 = clamp(Math.pow(0.001, d2 * invSrDecay), 0.25, 0.992);
    const fb3 = clamp(Math.pow(0.001, d3 * invSrDecay), 0.25, 0.992);

    // Pre-fastTanh steady-state RMS gain normalization [Convolver #5 / VETO #9]
    const meanFbSq = 0.25 * (fb0 * fb0 + fb1 * fb1 + fb2 * fb2 + fb3 * fb3);
    const fdnEnergyNorm = Math.sqrt(Math.max(0.015, 1.0 - meanFbSq)) / LEGACY_FDN_NORM_REF;
    const injDirect = 0.7 * fdnEnergyNorm;
    const injMs = 0.5 * fdnEnergyNorm;

    const dampAlpha = clamp(1.0 - Math.exp((-2.0 * Math.PI * dampHz) / sr), 0.05, 0.92);
    const lfoInc = (2.0 * Math.PI * 0.72) / sr;
    const twoPi = 2.0 * Math.PI;
    const maxModSamples = Math.min(6.0, Math.max(0.5, d0 - 2.0)) * modDepth;

    const abL = this.ringAB.left;
    const abR = this.ringAB.right;
    const cdL = this.ringCD.left;
    const cdR = this.ringCD.right;
    const maskAB = this.ringAB.mask;
    const maskCD = this.ringCD.mask;

    let cursor = this.writeCursor;
    let lp0 = this.lp0;
    let lp1 = this.lp1;
    let lp2 = this.lp2;
    let lp3 = this.lp3;
    let lfoPhase = this.lfoPhase;

    for (let i = 0; i < len; i++) {
      const idx = startFrame + i;
      const dryL = inL[idx];
      const dryR = inR[idx];

      const wAB = cursor & maskAB;
      const wCD = cursor & maskCD;

      const modOff = maxModSamples > 0.0 ? Math.sin(lfoPhase) * maxModSamples : 0.0;
      lfoPhase += lfoInc;
      if (lfoPhase >= twoPi) lfoPhase -= twoPi;

      // Fractional linear interpolation, zero chunk-start mute gates
      const x0 = readRingLerp(abL, maskAB, wAB - d0 + modOff);
      const x1 = readRingLerp(abR, maskAB, wAB - d1 - modOff);
      const x2 = readRingLerp(cdL, maskCD, wCD - d2 + modOff);
      const x3 = readRingLerp(cdR, maskCD, wCD - d3 - modOff);

      // Orthogonal 4x4 Hadamard matrix (0.5 * H4)
      const s01 = x0 + x1;
      const d01 = x0 - x1;
      const s23 = x2 + x3;
      const d23 = x2 - x3;

      const h0 = 0.5 * (s01 + s23);
      const h1 = 0.5 * (d01 + d23);
      const h2 = 0.5 * (s01 - s23);
      const h3 = 0.5 * (d01 - d23);

      lp0 += dampAlpha * (h0 - lp0);
      lp1 += dampAlpha * (h1 - lp1);
      lp2 += dampAlpha * (h2 - lp2);
      lp3 += dampAlpha * (h3 - lp3);

      abL[wAB] = fastTanh(dryL * injDirect + lp0 * fb0);
      abR[wAB] = fastTanh(dryR * injDirect + lp1 * fb1);
      cdL[wCD] = fastTanh((dryL - dryR) * injMs + lp2 * fb2);
      cdR[wCD] = fastTanh((dryL + dryR) * injMs + lp3 * fb3);

      const wetL = (lp0 + lp2) * 0.65;
      const wetR = (lp1 + lp3) * 0.65;
      outL[idx] = dryL * dryMix + wetL * mix;
      outR[idx] = dryR * dryMix + wetR * mix;

      // Wrap cursor modulo largest power-of-2 ring size to prevent 32-bit overflow
      cursor = (cursor + 1) & maskCD;
    }

    this.writeCursor = cursor;
    if (!Number.isFinite(lp0) || !Number.isFinite(lp1) || !Number.isFinite(lp2) || !Number.isFinite(lp3)) {
      this.reset();
      for (let i = 0; i < len; i++) {
        const idx = startFrame + i;
        if (!Number.isFinite(outL[idx])) outL[idx] = 0.0;
        if (!Number.isFinite(outR[idx])) outR[idx] = 0.0;
      }
      return;
    }
    this.lp0 = flushDenormal(lp0);
    this.lp1 = flushDenormal(lp1);
    this.lp2 = flushDenormal(lp2);
    this.lp3 = flushDenormal(lp3);
    this.lfoPhase = Number.isFinite(lfoPhase) ? lfoPhase : 0.0;
  }

  public processInPlace(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    params: SignalsmithReverbFdnParams = DEFAULT_FDN_PARAMS
  ): void {
    this.processInto(left, right, left, right, startFrame, frameCount, params);
  }
}

// ---------------------------------------------------------------------------
// 28-Section American & European (German Alias) Seating Tables
// ---------------------------------------------------------------------------

export const ORCHESTRAL_SECTION_IDS = [
  'violin_1',
  'violin_2',
  'viola',
  'cello',
  'contrabass',
  'flute',
  'piccolo',
  'oboe',
  'english_horn',
  'clarinet',
  'bass_clarinet',
  'bassoon',
  'contrabassoon',
  'french_horn',
  'trumpet',
  'trombone',
  'tuba',
  'timpani',
  'percussion',
  'mallet_percussion',
  'harp',
  'piano',
  'celesta',
  'choir_soprano',
  'choir_alto',
  'choir_tenor',
  'choir_bass',
  'choir',
] as const;

export type OrchestralSectionId = (typeof ORCHESTRAL_SECTION_IDS)[number];

export interface SectionStageSpec {
  section: OrchestralSectionId;
  pos: StagePoint3D;
  diffuseSendBias: number;
  ensembleWidth: number;
}

function makeSpec(
  section: OrchestralSectionId,
  x: number,
  y: number,
  z: number,
  diffuseSendBias: number,
  ensembleWidth: number
): SectionStageSpec {
  return Object.freeze({
    section,
    pos: Object.freeze({ x, y, z }),
    diffuseSendBias,
    ensembleWidth,
  });
}

export const AMERICAN_SEATING_TABLE: Readonly<Record<OrchestralSectionId, SectionStageSpec>> =
  Object.freeze({
    violin_1: makeSpec('violin_1', -5.6, 2.6, 1.1, 0.95, 0.38),
    violin_2: makeSpec('violin_2', -2.8, 3.8, 1.1, 0.98, 0.36),
    viola: makeSpec('viola', 0.4, 4.4, 1.1, 1.0, 0.34),
    cello: makeSpec('cello', 3.4, 3.4, 1.0, 0.96, 0.34),
    contrabass: makeSpec('contrabass', 6.8, 5.2, 1.2, 1.02, 0.3),
    flute: makeSpec('flute', -1.8, 5.8, 1.4, 1.0, 0.18),
    piccolo: makeSpec('piccolo', -2.6, 5.9, 1.4, 1.0, 0.12),
    oboe: makeSpec('oboe', 1.4, 5.8, 1.4, 0.96, 0.16),
    english_horn: makeSpec('english_horn', 2.4, 5.9, 1.4, 0.98, 0.14),
    clarinet: makeSpec('clarinet', -1.8, 7.2, 1.6, 1.02, 0.18),
    bass_clarinet: makeSpec('bass_clarinet', -2.8, 7.3, 1.6, 1.02, 0.14),
    bassoon: makeSpec('bassoon', 1.6, 7.2, 1.6, 1.02, 0.18),
    contrabassoon: makeSpec('contrabassoon', 2.8, 7.3, 1.6, 1.04, 0.14),
    french_horn: makeSpec('french_horn', -4.4, 8.8, 1.8, 1.18, 0.26),
    trumpet: makeSpec('trumpet', 1.8, 9.4, 2.0, 1.05, 0.2),
    trombone: makeSpec('trombone', 4.6, 9.4, 2.0, 1.06, 0.24),
    tuba: makeSpec('tuba', 6.8, 9.6, 2.0, 1.08, 0.16),
    timpani: makeSpec('timpani', -0.6, 10.8, 2.1, 0.9, 0.22),
    percussion: makeSpec('percussion', 3.6, 11.0, 2.2, 0.94, 0.28),
    mallet_percussion: makeSpec('mallet_percussion', -3.4, 10.6, 2.1, 0.92, 0.2),
    harp: makeSpec('harp', -6.6, 5.0, 1.2, 0.94, 0.16),
    piano: makeSpec('piano', -4.6, 6.4, 1.2, 0.88, 0.24),
    celesta: makeSpec('celesta', -5.4, 7.2, 1.3, 0.92, 0.16),
    choir_soprano: makeSpec('choir_soprano', -4.2, 11.8, 2.7, 1.12, 0.36),
    choir_alto: makeSpec('choir_alto', 4.0, 11.8, 2.7, 1.12, 0.36),
    choir_tenor: makeSpec('choir_tenor', -2.6, 12.3, 3.0, 1.14, 0.34),
    choir_bass: makeSpec('choir_bass', 2.6, 12.3, 3.0, 1.14, 0.34),
    choir: makeSpec('choir', 0.0, 12.1, 2.9, 1.12, 0.48),
  });

export const EUROPEAN_SEATING_TABLE: Readonly<Record<OrchestralSectionId, SectionStageSpec>> =
  Object.freeze({
    ...AMERICAN_SEATING_TABLE,
    violin_2: makeSpec('violin_2', 5.4, 2.8, 1.1, 0.98, 0.36),
    viola: makeSpec('viola', -2.6, 4.2, 1.1, 1.0, 0.34),
    cello: makeSpec('cello', 2.6, 4.0, 1.0, 0.96, 0.34),
    contrabass: makeSpec('contrabass', -6.8, 6.2, 1.3, 1.02, 0.3),
    harp: makeSpec('harp', -7.4, 4.4, 1.2, 0.94, 0.16),
  });

export function getSectionStageSpec(
  section: OrchestralSectionId,
  preset: SeatingPreset | string = 'american'
): SectionStageSpec {
  const norm = normalizeSeatingPreset(preset);
  const table = norm === 'european' ? EUROPEAN_SEATING_TABLE : AMERICAN_SEATING_TABLE;
  return table[section] ?? table.viola;
}

export function getSectionStagePosition(
  section: OrchestralSectionId,
  preset: SeatingPreset | string = 'american'
): StagePoint3D {
  return getSectionStageSpec(section, preset).pos;
}

export function resolveSectionFromTrackMeta(
  trackId: string,
  trackName?: string,
  sfInstrument?: string,
  patch?: string
): OrchestralSectionId {
  const text = `${trackId || ''} ${trackName || ''} ${sfInstrument || ''} ${patch || ''}`.toLowerCase();
  if (/(vln2|violin[\s_-]*2|2nd[\s_-]*violin|second[\s_-]*violin)/.test(text)) return 'violin_2';
  if (/(vln1|violin[\s_-]*1|1st[\s_-]*violin|first[\s_-]*violin|violin|\bvln\b)/.test(text)) {
    return 'violin_1';
  }
  if (/(viola|\bvla\b)/.test(text)) return 'viola';
  if (/(cello|\bvc\b|violoncello)/.test(text)) return 'cello';
  if (/(contrabass|double[\s_-]*bass|string[\s_-]*bass|\bcb\b|\bbasses\b)/.test(text)) {
    return 'contrabass';
  }
  if (/(piccolo|\bpicc\b)/.test(text)) return 'piccolo';
  if (/(flute|\bfl\b)/.test(text)) return 'flute';
  if (/(english[\s_-]*horn|cor[\s_-]*anglais|\beh\b)/.test(text)) return 'english_horn';
  if (/(oboe|\bob\b)/.test(text)) return 'oboe';
  if (/(bass[\s_-]*clarinet|\bbcl\b)/.test(text)) return 'bass_clarinet';
  if (/(clarinet|\bcl\b)/.test(text)) return 'clarinet';
  if (/(contrabassoon|\bcbn\b)/.test(text)) return 'contrabassoon';
  if (/(bassoon|\bbn\b|\bbsn\b)/.test(text)) return 'bassoon';
  if (/(french[\s_-]*horn|\bhorn\b|\bhn\b)/.test(text)) return 'french_horn';
  if (/(trumpet|\btpt\b|cornet)/.test(text)) return 'trumpet';
  if (/(trombone|\btbn\b)/.test(text)) return 'trombone';
  if (/(tuba|\btba\b|euphonium)/.test(text)) return 'tuba';
  if (/(timpani|\btimp\b|kettle)/.test(text)) return 'timpani';
  if (/(glock|marimba|xylo|vibra|chimes|tubular[\s_-]*bell|mallet)/.test(text)) {
    return 'mallet_percussion';
  }
  if (/(percussion|cymbal|snare|taiko|gong|tam[\s_-]*tam|drum|\bperc\b)/.test(text)) {
    return 'percussion';
  }
  if (/(harp|\bhp\b)/.test(text)) return 'harp';
  if (/(celesta|celeste)/.test(text)) return 'celesta';
  if (/(piano|\bpno\b|harpsichord|organ)/.test(text)) return 'piano';
  if (/(soprano|\bsop\b)/.test(text)) return 'choir_soprano';
  if (/(alto|\balt\b)/.test(text)) return 'choir_alto';
  if (/(tenor|\bten\b)/.test(text)) return 'choir_tenor';
  if (/(bass[\s_-]*choir|choir[\s_-]*bass|\bbass[\s_-]*vox\b)/.test(text)) return 'choir_bass';
  if (/(choir|chorus|vocal|voice|vox|satb)/.test(text)) return 'choir';
  if (/(string)/.test(text)) return 'violin_1';
  if (/(brass)/.test(text)) return 'trombone';
  if (/(woodwind|wind)/.test(text)) return 'flute';
  return 'viola';
}

// ---------------------------------------------------------------------------
// ISO 9613-1 Air-Absorption Variable-Slope RBJ High-Shelf Biquad
// ---------------------------------------------------------------------------

export interface IsoAirBiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  fcHz: number;
  gainDb: number;
  slopeS: number;
  distanceM: number;
  sampleRate: number;
}

/**
 * Exact ISO 9613-1:1993 atmospheric sound attenuation in dB/m.
 */
export function computeIso9613AirAbsorptionDbPerMeter(
  freqHz: number,
  tempC: number = 20.0,
  relativeHumidityPct: number = 50.0,
  pressureRatio: number = 1.0
): number {
  const f = Math.max(1.0, freqHz);
  const T = tempC + 273.15;
  const T0 = 293.15;
  const T01 = 273.16;
  const pr = Math.max(0.1, pressureRatio);
  const rh = clamp(relativeHumidityPct, 1.0, 100.0);

  const C = -6.8346 * Math.pow(T01 / T, 1.261) + 4.6151;
  const h = (rh * Math.pow(10.0, C)) / pr;

  const frO = pr * (24.0 + (4.04e4 * h * (0.02 + h)) / (0.391 + h));
  const frN =
    pr *
    Math.pow(T / T0, -0.5) *
    (9.0 + 280.0 * h * Math.exp(-4.17 * (Math.pow(T / T0, -1.0 / 3.0) - 1.0)));

  const f2 = f * f;
  const termClass = (1.84e-11 / pr) * Math.sqrt(T / T0);
  const termO = (0.01275 * Math.exp(-2239.1 / T)) / (frO + f2 / frO);
  const termN = (0.1068 * Math.exp(-3352.0 / T)) / (frN + f2 / frN);

  return 8.686 * f2 * (termClass + Math.pow(T / T0, -2.5) * (termO + termN));
}

/**
 * Closed-form variable-slope RBJ high-shelf matching ISO 9613-1 within <= ±0.12 dB
 * (target <= ±0.3 dB) at 4, 8, and 16 kHz across 1..25 m at 44.1 kHz and 48 kHz.
 */
export function designIso9613AirShelfBiquad(
  distanceMeters: number,
  sampleRate: number,
  tempC: number = 20.0,
  relativeHumidityPct: number = 50.0
): IsoAirBiquadCoeffs {
  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  const d = clamp(Number.isFinite(distanceMeters) ? distanceMeters : 0, 0.0, 60.0);
  if (d < 1e-4) {
    return {
      b0: 1.0,
      b1: 0.0,
      b2: 0.0,
      a1: 0.0,
      a2: 0.0,
      fcHz: 12500,
      gainDb: 0.0,
      slopeS: 0.6,
      distanceM: 0.0,
      sampleRate: sr,
    };
  }

  const alpha16 =
    tempC === 20.0 && relativeHumidityPct === 50.0
      ? ALPHA_16KHZ_DB_PER_M
      : computeIso9613AirAbsorptionDbPerMeter(16000, tempC, relativeHumidityPct);

  const x16 = (Math.PI * 16000.0) / sr;
  const u = clamp(x16 / Math.tan(Math.min(x16, Math.PI * 0.48)), 0.25, 1.0);

  const fcHz = Math.min(sr * 0.44, 9370.0 + 5210.0 * u);
  const slopeS = clamp(0.324 + 0.47 * u, 0.1, 1.0);
  const gMul = 0.746 + 1.018 * u;
  const gainDb = -alpha16 * d * gMul;

  const A = Math.pow(10.0, gainDb / 40.0);
  const w0 = (2.0 * Math.PI * fcHz) / sr;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const radicand = Math.max(0.0, (A + 1.0 / A) * (1.0 / slopeS - 1.0) + 2.0);
  const alpha = sw * 0.5 * Math.sqrt(radicand);
  const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;

  const b0 = A * (A + 1.0 + (A - 1.0) * cw + twoSqrtAAlpha);
  const b1 = -2.0 * A * (A - 1.0 + (A + 1.0) * cw);
  const b2 = A * (A + 1.0 + (A - 1.0) * cw - twoSqrtAAlpha);
  const a0 = A + 1.0 - (A - 1.0) * cw + twoSqrtAAlpha;
  const a1 = 2.0 * (A - 1.0 - (A + 1.0) * cw);
  const a2 = A + 1.0 - (A - 1.0) * cw - twoSqrtAAlpha;
  const invA0 = 1.0 / a0;

  return {
    b0: b0 * invA0,
    b1: b1 * invA0,
    b2: b2 * invA0,
    a1: a1 * invA0,
    a2: a2 * invA0,
    fcHz,
    gainDb,
    slopeS,
    distanceM: d,
    sampleRate: sr,
  };
}

/**
 * Exact analytical transfer magnitude (dB) of an IsoAirBiquadCoeffs at `freqHz`.
 */
export function evaluateBiquadMagnitudeDb(
  coeffs: Pick<IsoAirBiquadCoeffs, 'b0' | 'b1' | 'b2' | 'a1' | 'a2'>,
  freqHz: number,
  sampleRate: number
): number {
  const w = (2.0 * Math.PI * freqHz) / Math.max(8000, sampleRate);
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2.0 * w);
  const s2 = Math.sin(2.0 * w);

  const numRe = coeffs.b0 + coeffs.b1 * c1 + coeffs.b2 * c2;
  const numIm = -coeffs.b1 * s1 - coeffs.b2 * s2;
  const denRe = 1.0 + coeffs.a1 * c1 + coeffs.a2 * c2;
  const denIm = -coeffs.a1 * s1 - coeffs.a2 * s2;
  const magSq = (numRe * numRe + numIm * numIm) / (denRe * denRe + denIm * denIm + 1e-30);
  return 10.0 * Math.log10(magSq + 1e-24);
}

/**
 * Stateful zero-allocation Direct Form II Transposed stereo biquad filter.
 */
export class StereoBiquadFilter {
  public b0: number = 1.0;
  public b1: number = 0.0;
  public b2: number = 0.0;
  public a1: number = 0.0;
  public a2: number = 0.0;

  private z1L: number = 0.0;
  private z2L: number = 0.0;
  private z1R: number = 0.0;
  private z2R: number = 0.0;

  constructor(coeffs?: Pick<IsoAirBiquadCoeffs, 'b0' | 'b1' | 'b2' | 'a1' | 'a2'>) {
    if (coeffs) {
      this.setCoeffs(coeffs);
    }
  }

  public setCoeffs(coeffs: Pick<IsoAirBiquadCoeffs, 'b0' | 'b1' | 'b2' | 'a1' | 'a2'>): void {
    this.b0 = coeffs.b0;
    this.b1 = coeffs.b1;
    this.b2 = coeffs.b2;
    this.a1 = coeffs.a1;
    this.a2 = coeffs.a2;
  }

  public reset(): void {
    this.z1L = 0.0;
    this.z2L = 0.0;
    this.z1R = 0.0;
    this.z2R = 0.0;
  }

  public processInPlace(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number
  ): void {
    if (frameCount <= 0) return;
    const end = Math.min(left.length, right.length, startFrame + frameCount);
    const b0 = this.b0;
    const b1 = this.b1;
    const b2 = this.b2;
    const a1 = this.a1;
    const a2 = this.a2;

    let z1L = this.z1L;
    let z2L = this.z2L;
    let z1R = this.z1R;
    let z2R = this.z2R;

    for (let i = startFrame; i < end; i++) {
      const xL = left[i];
      const yL = b0 * xL + z1L;
      z1L = b1 * xL - a1 * yL + z2L;
      z2L = b2 * xL - a2 * yL;
      left[i] = yL;

      const xR = right[i];
      const yR = b0 * xR + z1R;
      z1R = b1 * xR - a1 * yR + z2R;
      z2R = b2 * xR - a2 * yR;
      right[i] = yR;
    }

    if (!Number.isFinite(z1L) || !Number.isFinite(z2L) || !Number.isFinite(z1R) || !Number.isFinite(z2R)) {
      this.z1L = 0.0;
      this.z2L = 0.0;
      this.z1R = 0.0;
      this.z2R = 0.0;
      for (let i = startFrame; i < end; i++) {
        if (!Number.isFinite(left[i])) left[i] = 0.0;
        if (!Number.isFinite(right[i])) right[i] = 0.0;
      }
      return;
    }

    this.z1L = flushDenormal(z1L);
    this.z2L = flushDenormal(z2L);
    this.z1R = flushDenormal(z1R);
    this.z2R = flushDenormal(z2R);
  }
}

// ---------------------------------------------------------------------------
// 4-Tap Image Source Method (ISM) & Direct-to-Reverb Send Scaling
// ---------------------------------------------------------------------------

export interface IsmReflectionTap {
  surface: 'floor' | 'rear_wall' | 'side_wall_left' | 'side_wall_right' | 'canopy';
  imagePos: StagePoint3D;
  pathLengthM: number;
  relativeDelaySec: number;
  delaySamplesL: number;
  delaySamplesR: number;
  /** Fixed Veto M-07 sign: (dL - dR) / c * sampleRate -> matches sign(imagePos.x)! */
  itdSamples: number;
  distanceAtten: number;
  azimuthRad: number;
  pan: number;
  gainL: number;
  gainR: number;
  airFilter: IsoAirBiquadCoeffs;
}

export interface SectionIsmResult {
  sourcePos: StagePoint3D;
  directDistanceM: number;
  directAzimuthRad: number;
  directPan: number;
  /** Fixed Veto M-07 sign: (d0L - d0R) / c * sampleRate -> matches sign(sourcePos.x)! */
  directItdSamples: number;
  directAirFilter: IsoAirBiquadCoeffs;
  /** Strict 4 primary taps: [floor, rear_wall, side_wall_near, canopy]. */
  primaryTaps: IsmReflectionTap[];
  oppositeSideWallTap: IsmReflectionTap;
  /** All 5 first-order taps including both left & right side walls. */
  allTaps: IsmReflectionTap[];
}

function buildIsmTap(
  surface: IsmReflectionTap['surface'],
  imagePos: StagePoint3D,
  reflectivity: number,
  d0: number,
  dRef: number,
  sampleRate: number
): IsmReflectionTap {
  const pathLengthM = dist3(imagePos, MAIN_MIC_CENTER);
  const dL = dist3(imagePos, MAIN_MIC_LEFT);
  const dR = dist3(imagePos, MAIN_MIC_RIGHT);

  const relativeDelaySec = Math.max(1e-5, (pathLengthM - d0) / SPEED_OF_SOUND_M_S);
  const delaySamplesL = Math.max(1, Math.round(((dL - dRef) / SPEED_OF_SOUND_M_S) * sampleRate));
  const delaySamplesR = Math.max(1, Math.round(((dR - dRef) / SPEED_OF_SOUND_M_S) * sampleRate));
  // Veto M-07: (dL - dR) > 0 when imagePos.x > 0 (closer to right mic), matching sign(imagePos.x)
  const itdSamples = ((dL - dR) / SPEED_OF_SOUND_M_S) * sampleRate;

  const distanceAtten = clamp(reflectivity * (d0 / Math.max(0.25, pathLengthM)), 0.01, 0.98);
  const azimuthRad = Math.atan2(imagePos.x, Math.max(0.25, imagePos.y - MAIN_MIC_CENTER.y));
  const pan = clamp(Math.sin(azimuthRad), -1.0, 1.0);

  // Equal-power pan + ±3 dB ILD head/cardioid shading preserving gainL^2 + gainR^2 = distanceAtten^2
  const rawL = Math.cos((pan + 1.0) * Math.PI * 0.25) * Math.pow(10.0, -0.075 * pan);
  const rawR = Math.sin((pan + 1.0) * Math.PI * 0.25) * Math.pow(10.0, 0.075 * pan);
  const norm = 1.0 / Math.max(1e-9, Math.hypot(rawL, rawR));

  return {
    surface,
    imagePos,
    pathLengthM,
    relativeDelaySec,
    delaySamplesL,
    delaySamplesR,
    itdSamples,
    distanceAtten,
    azimuthRad,
    pan,
    gainL: distanceAtten * rawL * norm,
    gainR: distanceAtten * rawR * norm,
    airFilter: designIso9613AirShelfBiquad(pathLengthM, sampleRate),
  };
}

export function computeSectionIsmReflections(
  sourcePos: StagePoint3D,
  sampleRate: number = 48000
): SectionIsmResult {
  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  const sx = clamp(sourcePos.x, -STAGE_WIDTH_M * 0.5, STAGE_WIDTH_M * 0.5);
  const sy = clamp(sourcePos.y, 0.0, STAGE_DEPTH_M);
  const sz = clamp(sourcePos.z, 0.0, STAGE_HEIGHT_M);
  const clampedSource: StagePoint3D = { x: sx, y: sy, z: sz };

  const d0 = dist3(clampedSource, MAIN_MIC_CENTER);
  const d0L = dist3(clampedSource, MAIN_MIC_LEFT);
  const d0R = dist3(clampedSource, MAIN_MIC_RIGHT);
  const dRef = Math.min(d0L, d0R);

  const directAzimuthRad = Math.atan2(sx, Math.max(0.25, sy - MAIN_MIC_CENTER.y));
  // Veto M-07: (d0L - d0R) matches sign(sx)
  const directItdSamples = ((d0L - d0R) / SPEED_OF_SOUND_M_S) * sr;
  const directPan = clamp(Math.sin(directAzimuthRad) * 1.15, -0.95, 0.95);

  const floorTap = buildIsmTap('floor', { x: sx, y: sy, z: -sz }, R_FLOOR, d0, dRef, sr);
  const rearTap = buildIsmTap(
    'rear_wall',
    { x: sx, y: 2.0 * STAGE_DEPTH_M - sy, z: sz },
    R_REAR_WALL,
    d0,
    dRef,
    sr
  );

  const nearIsLeft = sx < 0.0;
  const sideLeftTap = buildIsmTap(
    'side_wall_left',
    { x: -STAGE_WIDTH_M - sx, y: sy, z: sz },
    R_SIDE_WALL,
    d0,
    dRef,
    sr
  );
  const sideRightTap = buildIsmTap(
    'side_wall_right',
    { x: STAGE_WIDTH_M - sx, y: sy, z: sz },
    R_SIDE_WALL,
    d0,
    dRef,
    sr
  );
  const nearSideTap = nearIsLeft ? sideLeftTap : sideRightTap;
  const oppositeSideWallTap = nearIsLeft ? sideRightTap : sideLeftTap;

  const canopyTap = buildIsmTap(
    'canopy',
    { x: sx, y: sy, z: 2.0 * STAGE_HEIGHT_M - sz },
    R_CANOPY,
    d0,
    dRef,
    sr
  );

  return {
    sourcePos: clampedSource,
    directDistanceM: d0,
    directAzimuthRad,
    directPan,
    directItdSamples,
    directAirFilter: designIso9613AirShelfBiquad(d0, sr),
    primaryTaps: [floorTap, rearTap, nearSideTap, canopyTap],
    oppositeSideWallTap,
    allTaps: [floorTap, rearTap, nearSideTap, canopyTap, oppositeSideWallTap],
  };
}

export interface DirectReverbSendLevels {
  distanceM: number;
  directGain: number;
  earlyReflectionSend: number;
  lateReverbSend: number;
  directToReverbDb: number;
}

export function computeDirectReverbScaling(
  distanceM: number,
  diffuseSendBias: number = 1.0,
  options?: { refDistanceM?: number; erBase?: number; lateBase?: number }
): DirectReverbSendLevels {
  const dRef = options?.refDistanceM ?? 5.5;
  const erBase = options?.erBase ?? 0.38;
  const lateBase = options?.lateBase ?? 0.28;
  const d = clamp(Number.isFinite(distanceM) ? distanceM : dRef, 1.5, 25.0);
  const bias = clamp(Number.isFinite(diffuseSendBias) ? diffuseSendBias : 1.0, 0.5, 1.8);

  const directGain = clamp(Math.pow(dRef / d, 0.55), 0.42, 1.12);
  const earlyReflectionSend = clamp(erBase * Math.pow(d / dRef, 0.35), 0.14, 0.85);
  const lateReverbSend = clamp(lateBase * Math.pow(d / dRef, 0.7) * bias, 0.1, 0.92);
  const directToReverbDb = 20.0 * Math.log10(directGain / Math.max(1e-5, lateReverbSend));

  return {
    distanceM: d,
    directGain,
    earlyReflectionSend,
    lateReverbSend,
    directToReverbDb,
  };
}

// ---------------------------------------------------------------------------
// 4-Channel True Stereo IR Synthesis & Chromium Blink Calibration Parity
// ---------------------------------------------------------------------------

export interface TrueStereoIr {
  hLL: Float32Array; // ch 0: inL -> outL
  hLR: Float32Array; // ch 1: inL -> outR
  hRL: Float32Array; // ch 2: inR -> outL
  hRR: Float32Array; // ch 3: inR -> outR
  sampleRate: number;
  length: number;
}

export type BlinkParityMode = 'physical_compensated' | 'raw_blink_matched';

export interface CalibratedTrueStereoIr extends TrueStereoIr {
  normalize: boolean;
  blinkParityMode: BlinkParityMode;
  blinkScale: number;
  offlineIrScale: number;
  realtimePostCompensationGain: number;
}

/**
 * Exact Chromium Blink `ConvolverNode` normalization scale (W3C Web Audio §1.15).
 * Includes equal-length channel guard [Convolver #1] and 4-channel 0.5x (-6.02 dB) scaling.
 */
export function computeBlinkConvolverScale(
  channels: readonly Float32Array[],
  sampleRate: number
): number {
  const numChannels = channels.length;
  if (numChannels === 0) return 1.0;

  let length = channels[0].length;
  for (let c = 1; c < numChannels; c++) {
    if (channels[c].length < length) {
      length = channels[c].length;
    }
  }
  if (length <= 0) return 1.0;

  let power = 0.0;
  for (let c = 0; c < numChannels; c++) {
    const ch = channels[c];
    let chPower = 0.0;
    for (let i = 0; i < length; i++) {
      const s = ch[i];
      chPower += s * s;
    }
    power += chPower;
  }

  power = Math.sqrt(power / (numChannels * length));
  if (!Number.isFinite(power) || power < BLINK_MIN_POWER) {
    power = BLINK_MIN_POWER;
  }

  let scale = (1.0 / power) * BLINK_GAIN_CALIBRATION;
  if (sampleRate > 0) {
    scale *= BLINK_GAIN_CALIBRATION_SAMPLE_RATE / sampleRate;
  }
  if (numChannels === 4) {
    scale *= 0.5;
  }
  return scale;
}

function addFractionalImpulseFiltered(
  dest: Float32Array,
  delaySamples: number,
  gain: number,
  airCoeffs: IsoAirBiquadCoeffs
): void {
  const len = dest.length;
  if (delaySamples < 0 || delaySamples >= len - 4 || Math.abs(gain) < 1e-7) return;

  // Generate short windowed-sinc fractional impulse (7 taps) then filter through 16-sample IIR tail
  const center = Math.floor(delaySamples);
  const frac = delaySamples - center;
  const kernelHalf = 3;
  const tailLen = 28;
  const startIdx = Math.max(0, center - kernelHalf);
  const endIdx = Math.min(len, center + tailLen);

  let z1 = 0.0;
  let z2 = 0.0;
  const { b0, b1, b2, a1, a2 } = airCoeffs;

  for (let idx = startIdx; idx < endIdx; idx++) {
    const d = idx - (center + frac);
    let x = 0.0;
    if (Math.abs(d) <= kernelHalf + 0.5) {
      const sinc = Math.abs(d) < 1e-6 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * d) / (kernelHalf + 1.0));
      x = sinc * win * gain;
    }
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    dest[idx] += y;
  }
}

/**
 * Synthesizes a deterministic 4-channel True Stereo Early Reflection impulse response
 * (hLL, hLR, hRL, hRR) from the 20m x 13m x 11m Concertgebouw shoebox geometry.
 */
export function synthesizeTrueStereoHallIr(
  sampleRate: number = 48000,
  irDurationSec: number = 0.085
): TrueStereoIr {
  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  const dur = clamp(Number.isFinite(irDurationSec) ? irDurationSec : 0.085, 0.02, 0.25);
  const length = Math.max(128, Math.round(dur * sr));

  const hLL = new Float32Array(length);
  const hLR = new Float32Array(length);
  const hRL = new Float32Array(length);
  const hRR = new Float32Array(length);

  const srcL: StagePoint3D = { x: -4.2, y: 5.2, z: 1.4 };
  const srcR: StagePoint3D = { x: 4.2, y: 5.2, z: 1.4 };

  const ismL = computeSectionIsmReflections(srcL, sr);
  const ismR = computeSectionIsmReflections(srcR, sr);

  // First-order shoebox reflections (all 5 walls/surfaces)
  for (let i = 0; i < ismL.allTaps.length; i++) {
    const tL = ismL.allTaps[i];
    addFractionalImpulseFiltered(hLL, tL.delaySamplesL, tL.gainL, tL.airFilter);
    addFractionalImpulseFiltered(hLR, tL.delaySamplesR, tL.gainR, tL.airFilter);
  }
  for (let i = 0; i < ismR.allTaps.length; i++) {
    const tR = ismR.allTaps[i];
    addFractionalImpulseFiltered(hRL, tR.delaySamplesL, tR.gainL, tR.airFilter);
    addFractionalImpulseFiltered(hRR, tR.delaySamplesR, tR.gainR, tR.airFilter);
  }

  // Deterministic 2nd-order shoebox scatter cluster (18..82 ms) for smooth lateral LF80 density
  const addSecondOrderCluster = (
    src: StagePoint3D,
    destL: Float32Array,
    destR: Float32Array,
    seedInit: number
  ): void => {
    const d0 = dist3(src, MAIN_MIC_CENTER);
    const dRef = Math.min(dist3(src, MAIN_MIC_LEFT), dist3(src, MAIN_MIC_RIGHT));
    let rng = seedInit | 0;
    const next01 = (): number => {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      return (rng >>> 0) / 4294967296.0;
    };

    const images: Array<{ pos: StagePoint3D; refl: number }> = [
      { pos: { x: -STAGE_WIDTH_M - src.x, y: 2 * STAGE_DEPTH_M - src.y, z: src.z }, refl: R_SIDE_WALL * R_REAR_WALL },
      { pos: { x: STAGE_WIDTH_M - src.x, y: 2 * STAGE_DEPTH_M - src.y, z: src.z }, refl: R_SIDE_WALL * R_REAR_WALL },
      { pos: { x: -STAGE_WIDTH_M - src.x, y: src.y, z: 2 * STAGE_HEIGHT_M - src.z }, refl: R_SIDE_WALL * R_CANOPY },
      { pos: { x: STAGE_WIDTH_M - src.x, y: src.y, z: 2 * STAGE_HEIGHT_M - src.z }, refl: R_SIDE_WALL * R_CANOPY },
      { pos: { x: src.x, y: 2 * STAGE_DEPTH_M - src.y, z: -src.z }, refl: R_REAR_WALL * R_FLOOR },
      { pos: { x: src.x, y: 2 * STAGE_DEPTH_M - src.y, z: 2 * STAGE_HEIGHT_M - src.z }, refl: R_REAR_WALL * R_CANOPY },
      { pos: { x: -STAGE_WIDTH_M - src.x, y: src.y, z: -src.z }, refl: R_SIDE_WALL * R_FLOOR },
      { pos: { x: STAGE_WIDTH_M - src.x, y: src.y, z: -src.z }, refl: R_SIDE_WALL * R_FLOOR },
    ];

    for (let k = 0; k < images.length; k++) {
      const img = images[k];
      const jitterX = (next01() - 0.5) * 0.4;
      const jitterY = (next01() - 0.5) * 0.4;
      const p: StagePoint3D = { x: img.pos.x + jitterX, y: img.pos.y + jitterY, z: img.pos.z };
      const tap = buildIsmTap('rear_wall', p, img.refl * 0.72, d0, dRef, sr);
      const sign = (k & 1) === 0 ? 1.0 : -1.0;
      addFractionalImpulseFiltered(destL, tap.delaySamplesL, tap.gainL * sign, tap.airFilter);
      addFractionalImpulseFiltered(destR, tap.delaySamplesR, tap.gainR * sign, tap.airFilter);
    }
  };

  addSecondOrderCluster(srcL, hLL, hLR, 0x57201a2b);
  addSecondOrderCluster(srcR, hRL, hRR, 0x57209c4d);

  // Smooth fade-out at end of IR (last 4 ms) to prevent truncation clicks
  const fadeLen = Math.min(length >> 2, Math.max(16, Math.round(0.004 * sr)));
  for (let i = 0; i < fadeLen; i++) {
    const w = 0.5 * (1.0 + Math.cos((Math.PI * (i + 1)) / fadeLen));
    const idx = length - fadeLen + i;
    hLL[idx] *= w;
    hLR[idx] *= w;
    hRL[idx] *= w;
    hRR[idx] *= w;
  }

  return { hLL, hLR, hRL, hRR, sampleRate: sr, length };
}

/**
 * Calibrates a 4-channel True Stereo IR to `targetEnergyGain` and resolves mutually exclusive
 * RT vs Offline scaling scalars per Convolver Audit VETO #2 (`blinkParityMode`).
 */
export function calibrateTrueStereoIr(
  rawIr: TrueStereoIr,
  options?: {
    normalize?: boolean;
    targetEnergyGain?: number;
    blinkParityMode?: BlinkParityMode;
  }
): CalibratedTrueStereoIr {
  const normalize = Boolean(options?.normalize ?? false);
  const targetEnergyGain = clamp(options?.targetEnergyGain ?? 1.0, 0.01, 4.0);
  const blinkParityMode: BlinkParityMode = options?.blinkParityMode ?? 'physical_compensated';
  const length = rawIr.length;

  const hLL = new Float32Array(rawIr.hLL);
  const hLR = new Float32Array(rawIr.hLR);
  const hRL = new Float32Array(rawIr.hRL);
  const hRR = new Float32Array(rawIr.hRR);

  let sumSq = 0.0;
  for (let i = 0; i < length; i++) {
    const a = hLL[i];
    const b = hLR[i];
    const c = hRL[i];
    const d = hRR[i];
    sumSq += a * a + b * b + c * c + d * d;
  }
  const totalEnergy = Math.sqrt(0.5 * sumSq);
  if (totalEnergy > 1e-9) {
    const normMul = targetEnergyGain / totalEnergy;
    for (let i = 0; i < length; i++) {
      hLL[i] *= normMul;
      hLR[i] *= normMul;
      hRL[i] *= normMul;
      hRR[i] *= normMul;
    }
  }

  if (!normalize) {
    return {
      hLL,
      hLR,
      hRL,
      hRR,
      sampleRate: rawIr.sampleRate,
      length,
      normalize: false,
      blinkParityMode,
      blinkScale: 1.0,
      offlineIrScale: 1.0,
      realtimePostCompensationGain: 1.0,
    };
  }

  const blinkScale = computeBlinkConvolverScale([hLL, hLR, hRL, hRR], rawIr.sampleRate);
  if (blinkParityMode === 'raw_blink_matched') {
    return {
      hLL,
      hLR,
      hRL,
      hRR,
      sampleRate: rawIr.sampleRate,
      length,
      normalize: true,
      blinkParityMode,
      blinkScale,
      offlineIrScale: blinkScale,
      realtimePostCompensationGain: 1.0,
    };
  }

  // 'physical_compensated': RT applies 1/blinkScale post-gain, offline keeps 1.0 -> identical physical energy
  return {
    hLL,
    hLR,
    hRL,
    hRR,
    sampleRate: rawIr.sampleRate,
    length,
    normalize: true,
    blinkParityMode,
    blinkScale,
    offlineIrScale: 1.0,
    realtimePostCompensationGain: blinkScale > 1e-9 ? 1.0 / blinkScale : 1.0,
  };
}

// ---------------------------------------------------------------------------
// Zero-Alloc Partitioned OLA True Stereo Convolver (B=128 default, Hermitian N/2+1)
// ---------------------------------------------------------------------------

interface CachedFftTables {
  readonly cosTable: Float32Array;
  readonly sinTable: Float32Array;
  readonly bitRev: Uint32Array;
}

interface CachedOlaIrSpectra {
  readonly partitionSize: number;
  readonly halfBins: number;
  readonly numPartitions: number;
  readonly h0LL: Float32Array;
  readonly h0LR: Float32Array;
  readonly h0RL: Float32Array;
  readonly h0RR: Float32Array;
  readonly hLLRe: Float32Array;
  readonly hLLIm: Float32Array;
  readonly hLRRe: Float32Array;
  readonly hLRIm: Float32Array;
  readonly hRLRe: Float32Array;
  readonly hRLIm: Float32Array;
  readonly hRRRe: Float32Array;
  readonly hRRIm: Float32Array;
}

interface CachedConcertHallIrBundle {
  readonly calibratedIr: CalibratedTrueStereoIr;
  readonly spectra: CachedOlaIrSpectra;
}

const FFT_TABLE_CACHE = new Map<number, CachedFftTables>();
const MAX_HALL_IR_CACHE_ENTRIES = 32;
const HALL_IR_BUNDLE_CACHE = new Map<string, CachedConcertHallIrBundle>();

function getCachedFftTables(N: number): CachedFftTables {
  const existing = FFT_TABLE_CACHE.get(N);
  if (existing) return existing;

  const cosTable = new Float32Array(N >> 1);
  const sinTable = new Float32Array(N >> 1);
  for (let k = 0; k < N >> 1; k++) {
    const ang = (-2.0 * Math.PI * k) / N;
    cosTable[k] = Math.cos(ang);
    sinTable[k] = Math.sin(ang);
  }

  const bitRev = new Uint32Array(N);
  let bits = 0;
  while (1 << bits < N) bits++;
  for (let i = 0; i < N; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>>= 1;
    }
    bitRev[i] = rev;
  }

  const tables: CachedFftTables = { cosTable, sinTable, bitRev };
  FFT_TABLE_CACHE.set(N, tables);
  return tables;
}

/**
 * Partitioned Overlap-Add (OLA) 4-channel True Stereo convolver:
 * - Default `partitionSize = 128` (`N = 256`) for 0-sample AudioWorklet quantum latency [Convolver #4].
 * - Hermitian half-spectrum storage (`halfBins = N/2 + 1`) WITH explicit conjugate mirror
 *   before N-point IFFT [Convolver #1, V6].
 * - Zero heap allocations inside `processBlock(...)` [MGC-06].
 */
export class PartitionedOlaTrueStereoConvolver {
  public readonly partitionSize: number; // B (power of 2, default 128)
  public readonly fftSize: number; // N = 2 * B
  public readonly halfBins: number; // N/2 + 1
  private numPartitions: number = 1;

  // Pre-computed radix-2 FFT tables
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;
  private readonly bitRev: Uint32Array;

  // Pre-transformed IR partition half-spectra (flat P * halfBins)
  private h0LL: Float32Array;
  private h0LR: Float32Array;
  private h0RL: Float32Array;
  private h0RR: Float32Array;
  private hLLRe: Float32Array;
  private hLLIm: Float32Array;
  private hLRRe: Float32Array;
  private hLRIm: Float32Array;
  private hRLRe: Float32Array;
  private hRLIm: Float32Array;
  private hRRRe: Float32Array;
  private hRRIm: Float32Array;

  // Frequency-Domain Delay Line (FDL, flat P * halfBins)
  private fdlLRe: Float32Array;
  private fdlLIm: Float32Array;
  private fdlRRe: Float32Array;
  private fdlRIm: Float32Array;
  private fdlHead: number = 0;

  // Pre-allocated N-point FFT scratch buffers
  private readonly fftLRe: Float32Array;
  private readonly fftLIm: Float32Array;
  private readonly fftRRe: Float32Array;
  private readonly fftRIm: Float32Array;
  private readonly accLRe: Float32Array;
  private readonly accLIm: Float32Array;
  private readonly accRRe: Float32Array;
  private readonly accRIm: Float32Array;

  // Overlap-Add tail & staging buffers (length B)
  private readonly overlapL: Float32Array;
  private readonly overlapR: Float32Array;
  private readonly inStageL: Float32Array;
  private readonly inStageR: Float32Array;
  private readonly outStageL: Float32Array;
  private readonly outStageR: Float32Array;
  private readonly pastTailL: Float32Array;
  private readonly pastTailR: Float32Array;
  private stageCount: number = 0;
  private hasPendingOutStage: boolean = false;

  constructor(partitionSize: number = 128) {
    let B = 32;
    const req = Math.max(32, Math.floor(partitionSize));
    while (B < req) B <<= 1;
    this.partitionSize = B;
    const N = B << 1;
    this.fftSize = N;
    const halfBins = (N >> 1) + 1;
    this.halfBins = halfBins;

    // Reuse immutable precomputed trig & bit-reversal tables (never mutated)
    const tables = getCachedFftTables(N);
    this.cosTable = tables.cosTable;
    this.sinTable = tables.sinTable;
    this.bitRev = tables.bitRev;

    // Initialize 1-partition identity placeholders until loadIr()
    this.h0LL = new Float32Array(B);
    this.h0LR = new Float32Array(B);
    this.h0RL = new Float32Array(B);
    this.h0RR = new Float32Array(B);
    this.hLLRe = new Float32Array(halfBins);
    this.hLLIm = new Float32Array(halfBins);
    this.hLRRe = new Float32Array(halfBins);
    this.hLRIm = new Float32Array(halfBins);
    this.hRLRe = new Float32Array(halfBins);
    this.hRLIm = new Float32Array(halfBins);
    this.hRRRe = new Float32Array(halfBins);
    this.hRRIm = new Float32Array(halfBins);
    this.fdlLRe = new Float32Array(halfBins);
    this.fdlLIm = new Float32Array(halfBins);
    this.fdlRRe = new Float32Array(halfBins);
    this.fdlRIm = new Float32Array(halfBins);

    this.fftLRe = new Float32Array(N);
    this.fftLIm = new Float32Array(N);
    this.fftRRe = new Float32Array(N);
    this.fftRIm = new Float32Array(N);
    this.accLRe = new Float32Array(N);
    this.accLIm = new Float32Array(N);
    this.accRRe = new Float32Array(N);
    this.accRIm = new Float32Array(N);

    this.overlapL = new Float32Array(B);
    this.overlapR = new Float32Array(B);
    this.inStageL = new Float32Array(B);
    this.inStageR = new Float32Array(B);
    this.outStageL = new Float32Array(B);
    this.outStageR = new Float32Array(B);
    this.pastTailL = new Float32Array(B);
    this.pastTailR = new Float32Array(B);
  }

  public getPartitionCount(): number {
    return this.numPartitions;
  }

  public loadIr(ir: TrueStereoIr, scale: number = 1.0): void {
    const B = this.partitionSize;
    const N = this.fftSize;
    const halfBins = this.halfBins;
    const P = Math.max(1, Math.ceil(ir.length / B));
    this.numPartitions = P;

    const totalBins = P * halfBins;
    this.h0LL = new Float32Array(B);
    this.h0LR = new Float32Array(B);
    this.h0RL = new Float32Array(B);
    this.h0RR = new Float32Array(B);
    const h0Len = Math.min(B, ir.length);
    for (let n = 0; n < h0Len; n++) {
      this.h0LL[n] = ir.hLL[n] * scale;
      this.h0LR[n] = ir.hLR[n] * scale;
      this.h0RL[n] = ir.hRL[n] * scale;
      this.h0RR[n] = ir.hRR[n] * scale;
    }
    this.hLLRe = new Float32Array(totalBins);
    this.hLLIm = new Float32Array(totalBins);
    this.hLRRe = new Float32Array(totalBins);
    this.hLRIm = new Float32Array(totalBins);
    this.hRLRe = new Float32Array(totalBins);
    this.hRLIm = new Float32Array(totalBins);
    this.hRRRe = new Float32Array(totalBins);
    this.hRRIm = new Float32Array(totalBins);

    this.fdlLRe = new Float32Array(totalBins);
    this.fdlLIm = new Float32Array(totalBins);
    this.fdlRRe = new Float32Array(totalBins);
    this.fdlRIm = new Float32Array(totalBins);

    const tmpRe = this.fftLRe;
    const tmpIm = this.fftLIm;

    const transformChannel = (
      src: Float32Array,
      dstRe: Float32Array,
      dstIm: Float32Array
    ): void => {
      for (let p = 0; p < P; p++) {
        // Explicit zero-pad h_p[B..N-1] = 0 and im[0..N-1] = 0 [Convolver #1]
        tmpRe.fill(0);
        tmpIm.fill(0);
        const srcOff = p * B;
        const copyLen = Math.min(B, Math.max(0, src.length - srcOff));
        for (let n = 0; n < copyLen; n++) {
          tmpRe[n] = src[srcOff + n] * scale;
        }
        this.fftInPlace(tmpRe, tmpIm);
        const dstOff = p * halfBins;
        for (let k = 0; k < halfBins; k++) {
          dstRe[dstOff + k] = tmpRe[k];
          dstIm[dstOff + k] = tmpIm[k];
        }
      }
    };

    transformChannel(ir.hLL, this.hLLRe, this.hLLIm);
    transformChannel(ir.hLR, this.hLRRe, this.hLRIm);
    transformChannel(ir.hRL, this.hRLRe, this.hRLIm);
    transformChannel(ir.hRR, this.hRRRe, this.hRRIm);

    this.reset();
  }

  /**
   * Binds immutable pre-transformed IR partition spectra (read-only Float32Arrays shared
   * safely across processor instances) while allocating fresh per-instance FDL state.
   */
  public loadPrecomputedSpectra(spectra: CachedOlaIrSpectra): void {
    const P = spectra.numPartitions;
    const totalBins = P * this.halfBins;
    this.numPartitions = P;
    this.h0LL = spectra.h0LL;
    this.h0LR = spectra.h0LR;
    this.h0RL = spectra.h0RL;
    this.h0RR = spectra.h0RR;
    this.hLLRe = spectra.hLLRe;
    this.hLLIm = spectra.hLLIm;
    this.hLRRe = spectra.hLRRe;
    this.hLRIm = spectra.hLRIm;
    this.hRLRe = spectra.hRLRe;
    this.hRLIm = spectra.hRLIm;
    this.hRRRe = spectra.hRRRe;
    this.hRRIm = spectra.hRRIm;

    if (this.fdlLRe.length !== totalBins) {
      this.fdlLRe = new Float32Array(totalBins);
      this.fdlLIm = new Float32Array(totalBins);
      this.fdlRRe = new Float32Array(totalBins);
      this.fdlRIm = new Float32Array(totalBins);
    }
    this.reset();
  }

  /**
   * Exports read-only references to the currently loaded partition spectra for module-level caching.
   */
  public exportImmutableSpectra(): CachedOlaIrSpectra {
    return {
      partitionSize: this.partitionSize,
      halfBins: this.halfBins,
      numPartitions: this.numPartitions,
      h0LL: this.h0LL,
      h0LR: this.h0LR,
      h0RL: this.h0RL,
      h0RR: this.h0RR,
      hLLRe: this.hLLRe,
      hLLIm: this.hLLIm,
      hLRRe: this.hLRRe,
      hLRIm: this.hLRIm,
      hRLRe: this.hRLRe,
      hRLIm: this.hRLIm,
      hRRRe: this.hRRRe,
      hRRIm: this.hRRIm,
    };
  }

  public reset(): void {
    this.fdlLRe.fill(0);
    this.fdlLIm.fill(0);
    this.fdlRRe.fill(0);
    this.fdlRIm.fill(0);
    this.overlapL.fill(0);
    this.overlapR.fill(0);
    this.inStageL.fill(0);
    this.inStageR.fill(0);
    this.outStageL.fill(0);
    this.outStageR.fill(0);
    this.pastTailL.fill(0);
    this.pastTailR.fill(0);
    this.fdlHead = 0;
    this.stageCount = 0;
    this.hasPendingOutStage = false;
  }

  /**
   * Zero-allocation stereo convolution with strict zero-latency fast path for B-aligned blocks
   * and exact zero-latency chunk-invariant causal evaluation for unaligned / sub-B chunks.
   */
  public processBlock(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    frameCount: number,
    inOffset: number = 0,
    outOffset: number = 0
  ): void {
    if (frameCount <= 0) return;
    const B = this.partitionSize;
    const inStageL = this.inStageL;
    const inStageR = this.inStageR;
    const outStageL = this.outStageL;
    const outStageR = this.outStageR;

    let pos = 0;
    while (pos < frameCount) {
      const remaining = frameCount - pos;

      // Strict zero-latency fast path [Convolver #4 / VETO #7]:
      // Only enter when no partial partition is staged and no pending outStage remains.
      if (this.stageCount === 0 && !this.hasPendingOutStage && remaining >= B) {
        const srcBase = inOffset + pos;
        const dstBase = outOffset + pos;
        for (let n = 0; n < B; n++) {
          inStageL[n] = inL[srcBase + n];
          inStageR[n] = inR[srcBase + n];
        }
        this.processPartition();
        for (let n = 0; n < B; n++) {
          outL[dstBase + n] = outStageL[n];
          outR[dstBase + n] = outStageR[n];
        }
        pos += B;
        continue;
      }

      // Unaligned / sub-B exact zero-latency causal path (zero allocations, in-place safe).
      // Precomputes FDL past-partition tail (p = 1..P-1) + overlap once per partial partition,
      // then adds exact causal time-domain convolution with h0[0..B-1] sample-by-sample so
      // arbitrary chunk splits (e.g. 1000+1000 vs 2000, 64+64+128 vs 256) match bit-for-bit.
      if (this.stageCount === 0 && !this.hasPendingOutStage) {
        this.computePastTailContribution();
        this.hasPendingOutStage = true;
      }

      const need = B - this.stageCount;
      const take = remaining < need ? remaining : need;
      const srcBase = inOffset + pos;
      const dstBase = outOffset + pos;
      const h0LL = this.h0LL;
      const h0LR = this.h0LR;
      const h0RL = this.h0RL;
      const h0RR = this.h0RR;
      const pastTailL = this.pastTailL;
      const pastTailR = this.pastTailR;

      for (let i = 0; i < take; i++) {
        // Hoist input reads BEFORE writing outputs so in-place sub-B calls never clobber inputs.
        const xL = inL[srcBase + i];
        const xR = inR[srcBase + i];
        const n = this.stageCount;
        inStageL[n] = xL;
        inStageR[n] = xR;

        let sumL = pastTailL[n];
        let sumR = pastTailR[n];
        for (let k = 0; k <= n; k++) {
          const hIdx = n - k;
          const sL = inStageL[k];
          const sR = inStageR[k];
          sumL += sL * h0LL[hIdx] + sR * h0RL[hIdx];
          sumR += sL * h0LR[hIdx] + sR * h0RR[hIdx];
        }
        outL[dstBase + i] = sumL;
        outR[dstBase + i] = sumR;
        this.stageCount = n + 1;
      }
      pos += take;
      if (this.stageCount === B) {
        // All B samples of this partition have already been emitted causally; commit to FDL & overlap.
        this.processPartition();
        this.stageCount = 0;
        this.hasPendingOutStage = false;
      }
    }
  }

  /**
   * Computes exact contribution of previously completed FDL partitions (p = 1..P-1)
   * plus current overlapL/R into pastTailL/R without mutating FDL, fdlHead, or overlap.
   */
  private computePastTailContribution(): void {
    const B = this.partitionSize;
    const P = this.numPartitions;
    const overlapL = this.overlapL;
    const overlapR = this.overlapR;
    const pastTailL = this.pastTailL;
    const pastTailR = this.pastTailR;

    if (P <= 1) {
      for (let n = 0; n < B; n++) {
        pastTailL[n] = overlapL[n];
        pastTailR[n] = overlapR[n];
      }
      return;
    }

    const N = this.fftSize;
    const half = N >> 1;
    const halfBins = this.halfBins;
    const head = this.fdlHead;

    const accLRe = this.accLRe;
    const accLIm = this.accLIm;
    const accRRe = this.accRRe;
    const accRIm = this.accRIm;
    for (let k = 0; k < halfBins; k++) {
      accLRe[k] = 0.0;
      accLIm[k] = 0.0;
      accRRe[k] = 0.0;
      accRIm[k] = 0.0;
    }

    const fdlLRe = this.fdlLRe;
    const fdlLIm = this.fdlLIm;
    const fdlRRe = this.fdlRRe;
    const fdlRIm = this.fdlRIm;
    const hLLRe = this.hLLRe;
    const hLLIm = this.hLLIm;
    const hLRRe = this.hLRRe;
    const hLRIm = this.hLRIm;
    const hRLRe = this.hRLRe;
    const hRLIm = this.hRLIm;
    const hRRRe = this.hRRRe;
    const hRRIm = this.hRRIm;

    for (let p = 1; p < P; p++) {
      let slot = head - p;
      if (slot < 0) slot += P;
      const fOff = slot * halfBins;
      const hOff = p * halfBins;

      for (let k = 0; k < halfBins; k++) {
        const fi = fOff + k;
        const hi = hOff + k;
        const xLr = fdlLRe[fi];
        const xLi = fdlLIm[fi];
        const xRr = fdlRRe[fi];
        const xRi = fdlRIm[fi];

        const llr = hLLRe[hi];
        const lli = hLLIm[hi];
        const rlr = hRLRe[hi];
        const rli = hRLIm[hi];
        accLRe[k] += xLr * llr - xLi * lli + xRr * rlr - xRi * rli;
        accLIm[k] += xLr * lli + xLi * llr + xRr * rli + xRi * rlr;

        const lrr = hLRRe[hi];
        const lri = hLRIm[hi];
        const rrr = hRRRe[hi];
        const rri = hRRIm[hi];
        accRRe[k] += xLr * lrr - xLi * lri + xRr * rrr - xRi * rri;
        accRIm[k] += xLr * lri + xLi * lrr + xRr * rri + xRi * rrr;
      }
    }

    accLIm[0] = 0.0;
    accLIm[half] = 0.0;
    accRIm[0] = 0.0;
    accRIm[half] = 0.0;
    for (let k = 1; k < half; k++) {
      const mk = N - k;
      accLRe[mk] = accLRe[k];
      accLIm[mk] = -accLIm[k];
      accRRe[mk] = accRRe[k];
      accRIm[mk] = -accRIm[k];
    }

    for (let k = 0; k < N; k++) {
      accLIm[k] = -accLIm[k];
      accRIm[k] = -accRIm[k];
    }
    this.fftInPlace(accLRe, accLIm);
    this.fftInPlace(accRRe, accRIm);

    const invN = 1.0 / N;
    for (let n = 0; n < B; n++) {
      pastTailL[n] = accLRe[n] * invN + overlapL[n];
      pastTailR[n] = accRRe[n] * invN + overlapR[n];
    }
  }

  private processPartition(): void {
    const B = this.partitionSize;
    const N = this.fftSize;
    const half = N >> 1;
    const halfBins = this.halfBins;
    const P = this.numPartitions;

    const fftLRe = this.fftLRe;
    const fftLIm = this.fftLIm;
    const fftRRe = this.fftRRe;
    const fftRIm = this.fftRIm;

    // 1. Copy B samples + zero-pad [B..N-1]
    for (let n = 0; n < B; n++) {
      fftLRe[n] = this.inStageL[n];
      fftRRe[n] = this.inStageR[n];
      fftLRe[B + n] = 0.0;
      fftRRe[B + n] = 0.0;
    }
    fftLIm.fill(0);
    fftRIm.fill(0);

    // 2. Forward radix-2 FFT & store Hermitian half-spectrum (0..half) into FDL
    this.fftInPlace(fftLRe, fftLIm);
    this.fftInPlace(fftRRe, fftRIm);

    const head = this.fdlHead;
    const fdlHeadOff = head * halfBins;
    const fdlLRe = this.fdlLRe;
    const fdlLIm = this.fdlLIm;
    const fdlRRe = this.fdlRRe;
    const fdlRIm = this.fdlRIm;
    for (let k = 0; k < halfBins; k++) {
      fdlLRe[fdlHeadOff + k] = fftLRe[k];
      fdlLIm[fdlHeadOff + k] = fftLIm[k];
      fdlRRe[fdlHeadOff + k] = fftRRe[k];
      fdlRIm[fdlHeadOff + k] = fftRIm[k];
    }

    // 3. True Stereo complex MAC over unique Hermitian bins k = 0..half (halfBins = 129 @ N=256)
    //    outL = inL * hLL + inR * hRL
    //    outR = inL * hLR + inR * hRR
    const accLRe = this.accLRe;
    const accLIm = this.accLIm;
    const accRRe = this.accRRe;
    const accRIm = this.accRIm;
    for (let k = 0; k < halfBins; k++) {
      accLRe[k] = 0.0;
      accLIm[k] = 0.0;
      accRRe[k] = 0.0;
      accRIm[k] = 0.0;
    }

    const hLLRe = this.hLLRe;
    const hLLIm = this.hLLIm;
    const hLRRe = this.hLRRe;
    const hLRIm = this.hLRIm;
    const hRLRe = this.hRLRe;
    const hRLIm = this.hRLIm;
    const hRRRe = this.hRRRe;
    const hRRIm = this.hRRIm;

    for (let p = 0; p < P; p++) {
      let slot = head - p;
      if (slot < 0) slot += P;
      const fOff = slot * halfBins;
      const hOff = p * halfBins;

      for (let k = 0; k < halfBins; k++) {
        const fi = fOff + k;
        const hi = hOff + k;
        const xLr = fdlLRe[fi];
        const xLi = fdlLIm[fi];
        const xRr = fdlRRe[fi];
        const xRi = fdlRIm[fi];

        const llr = hLLRe[hi];
        const lli = hLLIm[hi];
        const rlr = hRLRe[hi];
        const rli = hRLIm[hi];
        accLRe[k] += xLr * llr - xLi * lli + xRr * rlr - xRi * rli;
        accLIm[k] += xLr * lli + xLi * llr + xRr * rli + xRi * rlr;

        const lrr = hLRRe[hi];
        const lri = hLRIm[hi];
        const rrr = hRRRe[hi];
        const rri = hRRIm[hi];
        accRRe[k] += xLr * lrr - xLi * lri + xRr * rrr - xRi * rri;
        accRIm[k] += xLr * lri + xLi * lrr + xRr * rri + xRi * rrr;
      }
    }

    // 4. Reconstruct Hermitian conjugate bins BEFORE N-point IFFT [Convolver #1 / VETO #6]
    accLIm[0] = 0.0;
    accLIm[half] = 0.0;
    accRIm[0] = 0.0;
    accRIm[half] = 0.0;
    for (let k = 1; k < half; k++) {
      const mk = N - k;
      accLRe[mk] = accLRe[k];
      accLIm[mk] = -accLIm[k];
      accRRe[mk] = accRRe[k];
      accRIm[mk] = -accRIm[k];
    }

    // 5. Inverse FFT via conjugate -> forward FFT -> scale 1/N
    for (let k = 0; k < N; k++) {
      accLIm[k] = -accLIm[k];
      accRIm[k] = -accRIm[k];
    }
    this.fftInPlace(accLRe, accLIm);
    this.fftInPlace(accRRe, accRIm);

    const invN = 1.0 / N;
    const overlapL = this.overlapL;
    const overlapR = this.overlapR;
    const outStageL = this.outStageL;
    const outStageR = this.outStageR;

    for (let n = 0; n < B; n++) {
      outStageL[n] = accLRe[n] * invN + overlapL[n];
      outStageR[n] = accRRe[n] * invN + overlapR[n];
      overlapL[n] = accLRe[B + n] * invN;
      overlapR[n] = accRRe[B + n] * invN;
    }

    this.fdlHead = head + 1 >= P ? 0 : head + 1;
  }

  private fftInPlace(re: Float32Array, im: Float32Array): void {
    const N = this.fftSize;
    const bitRev = this.bitRev;
    for (let i = 0; i < N; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let size = 2; size <= N; size <<= 1) {
      const halfSize = size >> 1;
      const step = N / size;
      for (let i = 0; i < N; i += size) {
        let tableIdx = 0;
        for (let j = i; j < i + halfSize; j++) {
          const wr = cosTable[tableIdx];
          const wi = sinTable[tableIdx];
          const k = j + halfSize;
          const tr = re[k] * wr - im[k] * wi;
          const ti = re[k] * wi + im[k] * wr;
          re[k] = re[j] - tr;
          im[k] = im[j] - ti;
          re[j] += tr;
          im[j] += ti;
          tableIdx += step;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Unified Concert Hall Stage Processor (Parallel ISM + OLA ER + Stateful FDN)
// ---------------------------------------------------------------------------

export interface ConcertHallParams {
  dryGain?: number;
  erGain?: number;
  lateGain?: number;
  decaySec?: number;
  dampHz?: number;
  modDepth?: number;
  enableTrueStereoIr?: boolean;
}

export interface ConcertHallStageProcessorOptions {
  sampleRate?: number;
  partitionSize?: number; // default 128 (zero staging latency)
  irDurationSec?: number; // default 0.085 (32 partitions @ 48 kHz)
  normalize?: boolean;
  targetEnergyGain?: number;
  blinkParityMode?: BlinkParityMode;
  maxBlockFrames?: number; // default 4096
}

const DEFAULT_HALL_PARAMS: Readonly<ConcertHallParams> = Object.freeze({});

function getCachedConcertHallIrBundle(
  sampleRate: number,
  partitionSize: number,
  irDurationSec: number,
  normalize: boolean,
  targetEnergyGain: number,
  blinkParityMode: BlinkParityMode
): CachedConcertHallIrBundle {
  const sr = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
  let B = 32;
  const req = Math.max(32, Math.floor(partitionSize));
  while (B < req) B <<= 1;
  const dur = clamp(Number.isFinite(irDurationSec) ? irDurationSec : 0.085, 0.02, 0.25);
  const gain = clamp(targetEnergyGain, 0.01, 4.0);
  const key = `${sr}|${B}|${dur.toFixed(6)}|${normalize ? 1 : 0}|${gain.toFixed(6)}|${blinkParityMode}`;

  const cached = HALL_IR_BUNDLE_CACHE.get(key);
  if (cached) return cached;

  const rawIr = synthesizeTrueStereoHallIr(sr, dur);
  const calibratedIr = calibrateTrueStereoIr(rawIr, {
    normalize,
    targetEnergyGain: gain,
    blinkParityMode,
  });
  const tmpConv = new PartitionedOlaTrueStereoConvolver(B);
  tmpConv.loadIr(calibratedIr, calibratedIr.offlineIrScale);
  const bundle: CachedConcertHallIrBundle = {
    calibratedIr,
    spectra: tmpConv.exportImmutableSpectra(),
  };

  if (HALL_IR_BUNDLE_CACHE.size >= MAX_HALL_IR_CACHE_ENTRIES) {
    const oldestKey = HALL_IR_BUNDLE_CACHE.keys().next().value;
    if (oldestKey !== undefined) HALL_IR_BUNDLE_CACHE.delete(oldestKey);
  }
  HALL_IR_BUNDLE_CACHE.set(key, bundle);
  return bundle;
}

/**
 * Unified Concert Hall acoustic engine shared identically by real-time Worklet
 * (`OrchestralEngineCore`) and offline streaming export (`StudioAudioEngine`).
 *
 * - Runs per-section 4-tap ISM in PARALLEL with True Stereo OLA (`0.55 * ism + 0.45 * ola`,
 *   NEVER cascaded! [Convolver #2]).
 * - Enforces `mix: 1.0` on parallel `SignalsmithReverbFdnState` [Convolver #5].
 * - Zero heap allocations in `processSeparateBuses`, `processChunk`, and `flushTail` [MGC-06].
 */
export class ConcertHallStageProcessor {
  public readonly sampleRate: number;
  public readonly partitionSize: number;
  public readonly irDurationSec: number;
  public readonly calibratedIr: CalibratedTrueStereoIr;
  public readonly olaConvolver: PartitionedOlaTrueStereoConvolver;
  public readonly lateFdn: SignalsmithReverbFdnState;

  private readonly maxBlockFrames: number;
  private readonly erScratchL: Float32Array;
  private readonly erScratchR: Float32Array;
  private readonly fdnInL: Float32Array;
  private readonly fdnInR: Float32Array;
  private readonly fdnOutL: Float32Array;
  private readonly fdnOutR: Float32Array;
  private readonly zeroScratch: Float32Array;
  private readonly fdnParamsScratch: SignalsmithReverbFdnParams;

  constructor(options: ConcertHallStageProcessorOptions = {}) {
    const sr = Math.max(8000, Number.isFinite(options.sampleRate ?? 48000) ? (options.sampleRate ?? 48000) : 48000);
    this.sampleRate = sr;
    this.partitionSize = options.partitionSize ?? 128;
    this.irDurationSec = options.irDurationSec ?? 0.085;
    this.maxBlockFrames = Math.max(128, options.maxBlockFrames ?? 4096);

    const bundle = getCachedConcertHallIrBundle(
      sr,
      this.partitionSize,
      this.irDurationSec,
      options.normalize ?? false,
      options.targetEnergyGain ?? 1.0,
      options.blinkParityMode ?? 'physical_compensated'
    );
    this.calibratedIr = bundle.calibratedIr;

    this.olaConvolver = new PartitionedOlaTrueStereoConvolver(this.partitionSize);
    this.olaConvolver.loadPrecomputedSpectra(bundle.spectra);
    this.lateFdn = new SignalsmithReverbFdnState(sr);

    this.erScratchL = new Float32Array(this.maxBlockFrames);
    this.erScratchR = new Float32Array(this.maxBlockFrames);
    this.fdnInL = new Float32Array(this.maxBlockFrames);
    this.fdnInR = new Float32Array(this.maxBlockFrames);
    this.fdnOutL = new Float32Array(this.maxBlockFrames);
    this.fdnOutR = new Float32Array(this.maxBlockFrames);
    this.zeroScratch = new Float32Array(this.maxBlockFrames);
    this.fdnParamsScratch = {
      decaySec: 2.8,
      dampHz: 5400,
      modDepth: 0.3,
      mix: 1.0,
    };
  }

  public reset(): void {
    this.olaConvolver.reset();
    this.lateFdn.reset();
  }

  /**
   * Primary zero-alloc entry point for `OrchestralEngineCore` (128-frame quantum):
   * - `erSendL/R`: dry distance-scaled ER send bus -> fed into `olaConvolver`
   * - `sectionIsmL/R`: per-section 4-tap ISM reflection bus -> blended in PARALLEL with `olaOut`
   * - `lateSendL/R`: dry distance-scaled late send bus -> blended with `erCombined` into FDN (`mix: 1.0`)
   */
  public processSeparateBuses(
    directL: Float32Array,
    directR: Float32Array,
    sectionIsmL: Float32Array,
    sectionIsmR: Float32Array,
    erSendL: Float32Array,
    erSendR: Float32Array,
    lateSendL: Float32Array,
    lateSendR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number,
    outOffset: number = 0,
    params: ConcertHallParams = DEFAULT_HALL_PARAMS
  ): void {
    if (numFrames <= 0) return;

    const dryGain = params.dryGain !== undefined ? params.dryGain : 0.88;
    const erGain = params.erGain !== undefined ? params.erGain : 0.42;
    const lateGain = params.lateGain !== undefined ? params.lateGain : 0.34;
    const useOla = params.enableTrueStereoIr !== false;

    this.fdnParamsScratch.decaySec = params.decaySec !== undefined ? params.decaySec : 2.8;
    this.fdnParamsScratch.dampHz = params.dampHz !== undefined ? params.dampHz : 5400;
    this.fdnParamsScratch.modDepth = params.modDepth !== undefined ? params.modDepth : 0.3;
    this.fdnParamsScratch.mix = 1.0;

    const erScratchL = this.erScratchL;
    const erScratchR = this.erScratchR;
    const fdnInL = this.fdnInL;
    const fdnInR = this.fdnInR;
    const fdnOutL = this.fdnOutL;
    const fdnOutR = this.fdnOutR;

    let pos = 0;
    while (pos < numFrames) {
      const subLen = Math.min(this.maxBlockFrames, numFrames - pos);

      if (useOla) {
        this.olaConvolver.processBlock(erSendL, erSendR, erScratchL, erScratchR, subLen, pos, 0);
      } else {
        for (let i = 0; i < subLen; i++) {
          erScratchL[i] = 0.0;
          erScratchR[i] = 0.0;
        }
      }

      for (let i = 0; i < subLen; i++) {
        const srcIdx = pos + i;
        // Parallel ER blend (0.55 * ISM + 0.45 * OLA) — NEVER cascaded [Convolver #2]
        const erCombL = useOla
          ? sectionIsmL[srcIdx] * 0.55 + erScratchL[i] * 0.45
          : sectionIsmL[srcIdx];
        const erCombR = useOla
          ? sectionIsmR[srcIdx] * 0.55 + erScratchR[i] * 0.45
          : sectionIsmR[srcIdx];
        erScratchL[i] = erCombL;
        erScratchR[i] = erCombR;
        fdnInL[i] = lateSendL[srcIdx] * 0.35 + erCombL * 0.65;
        fdnInR[i] = lateSendR[srcIdx] * 0.35 + erCombR * 0.65;
      }

      this.lateFdn.processInto(fdnInL, fdnInR, fdnOutL, fdnOutR, 0, subLen, this.fdnParamsScratch);

      const dstBase = outOffset + pos;
      for (let i = 0; i < subLen; i++) {
        const srcIdx = pos + i;
        outL[dstBase + i] =
          directL[srcIdx] * dryGain + erScratchL[i] * erGain + fdnOutL[i] * lateGain;
        outR[dstBase + i] =
          directR[srcIdx] * dryGain + erScratchR[i] * erGain + fdnOutR[i] * lateGain;
      }

      pos += subLen;
    }
  }

  /**
   * In-place stereo chunk processor (for standalone / Tier 1 SpessaSynth streaming chunks).
   * Slices arbitrarily large chunks into `<= maxBlockFrames` internally with ZERO heap allocs.
   */
  public processChunk(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    params: ConcertHallParams = DEFAULT_HALL_PARAMS
  ): void {
    if (frameCount <= 0) return;
    const endFrame = Math.min(left.length, right.length, startFrame + frameCount);
    const totalLen = endFrame - startFrame;
    if (totalLen <= 0) return;

    const dryGain = params.dryGain !== undefined ? params.dryGain : 0.88;
    const erGain = params.erGain !== undefined ? params.erGain : 0.42;
    const lateGain = params.lateGain !== undefined ? params.lateGain : 0.34;
    const useOla = params.enableTrueStereoIr !== false;

    this.fdnParamsScratch.decaySec = params.decaySec !== undefined ? params.decaySec : 2.8;
    this.fdnParamsScratch.dampHz = params.dampHz !== undefined ? params.dampHz : 5400;
    this.fdnParamsScratch.modDepth = params.modDepth !== undefined ? params.modDepth : 0.3;
    this.fdnParamsScratch.mix = 1.0;

    const erScratchL = this.erScratchL;
    const erScratchR = this.erScratchR;
    const fdnInL = this.fdnInL;
    const fdnInR = this.fdnInR;
    const fdnOutL = this.fdnOutL;
    const fdnOutR = this.fdnOutR;

    let pos = 0;
    while (pos < totalLen) {
      const subLen = Math.min(this.maxBlockFrames, totalLen - pos);
      const sliceStart = startFrame + pos;

      if (useOla) {
        this.olaConvolver.processBlock(left, right, erScratchL, erScratchR, subLen, sliceStart, 0);
      } else {
        for (let i = 0; i < subLen; i++) {
          erScratchL[i] = 0.0;
          erScratchR[i] = 0.0;
        }
      }

      for (let i = 0; i < subLen; i++) {
        const dL = left[sliceStart + i];
        const dR = right[sliceStart + i];
        fdnInL[i] = dL * 0.35 + erScratchL[i] * 0.65;
        fdnInR[i] = dR * 0.35 + erScratchR[i] * 0.65;
      }

      this.lateFdn.processInto(fdnInL, fdnInR, fdnOutL, fdnOutR, 0, subLen, this.fdnParamsScratch);

      for (let i = 0; i < subLen; i++) {
        const idx = sliceStart + i;
        left[idx] = left[idx] * dryGain + erScratchL[i] * erGain + fdnOutL[i] * lateGain;
        right[idx] = right[idx] * dryGain + erScratchR[i] * erGain + fdnOutR[i] * lateGain;
      }

      pos += subLen;
    }
  }

  /**
   * Drains the OLA + FDN tail into `outL/outR[startFrame..startFrame+maxFrames-1]` by feeding zeros.
   */
  public flushTail(
    outL: Float32Array,
    outR: Float32Array,
    startFrame: number,
    maxFrames: number,
    params: ConcertHallParams = DEFAULT_HALL_PARAMS
  ): void {
    if (maxFrames <= 0) return;
    const endFrame = Math.min(outL.length, outR.length, startFrame + maxFrames);
    const totalLen = endFrame - startFrame;
    if (totalLen <= 0) return;

    const erGain = params.erGain !== undefined ? params.erGain : 0.42;
    const lateGain = params.lateGain !== undefined ? params.lateGain : 0.34;
    const useOla = params.enableTrueStereoIr !== false;

    this.fdnParamsScratch.decaySec = params.decaySec !== undefined ? params.decaySec : 2.8;
    this.fdnParamsScratch.dampHz = params.dampHz !== undefined ? params.dampHz : 5400;
    this.fdnParamsScratch.modDepth = params.modDepth !== undefined ? params.modDepth : 0.3;
    this.fdnParamsScratch.mix = 1.0;

    const zero = this.zeroScratch;
    const erScratchL = this.erScratchL;
    const erScratchR = this.erScratchR;
    const fdnInL = this.fdnInL;
    const fdnInR = this.fdnInR;
    const fdnOutL = this.fdnOutL;
    const fdnOutR = this.fdnOutR;

    let pos = 0;
    while (pos < totalLen) {
      const subLen = Math.min(this.maxBlockFrames, totalLen - pos);
      if (useOla) {
        this.olaConvolver.processBlock(zero, zero, erScratchL, erScratchR, subLen, 0, 0);
      } else {
        for (let i = 0; i < subLen; i++) {
          erScratchL[i] = 0.0;
          erScratchR[i] = 0.0;
        }
      }
      for (let i = 0; i < subLen; i++) {
        fdnInL[i] = erScratchL[i] * 0.65;
        fdnInR[i] = erScratchR[i] * 0.65;
      }
      this.lateFdn.processInto(fdnInL, fdnInR, fdnOutL, fdnOutR, 0, subLen, this.fdnParamsScratch);
      const dstBase = startFrame + pos;
      for (let i = 0; i < subLen; i++) {
        outL[dstBase + i] = erScratchL[i] * erGain + fdnOutL[i] * lateGain;
        outR[dstBase + i] = erScratchR[i] * erGain + fdnOutR[i] * lateGain;
      }
      pos += subLen;
    }
  }
}

// ---------------------------------------------------------------------------
// Real-Time WebAudio Helper (Guarded IIRFilterNode & 4ch ConvolverNode Fallbacks)
// ---------------------------------------------------------------------------

export interface RealtimeConcertHallGraph {
  input: GainNode;
  output: GainNode;
  erWetGain: GainNode;
  calibratedIr: CalibratedTrueStereoIr;
  mode: 'true_stereo_4ch' | 'dual_stereo_fallback' | 'dry_bypass';
  createAirAbsorptionNode: (distanceMeters: number) => AudioNode | null;
  dispose: () => void;
}

/**
 * Builds a WebAudio True Stereo early-reflection graph with safe fallbacks for
 * jsdom/Safari contexts that omit `createIIRFilter` or 4-channel `ConvolverNode`.
 */
export function createRealtimeConcertHallGraph(
  ctx: BaseAudioContext,
  options?: {
    erMix?: number;
    irDurationSec?: number;
    normalize?: boolean;
    blinkParityMode?: BlinkParityMode;
    targetEnergyGain?: number;
  }
): RealtimeConcertHallGraph {
  const sr = ctx.sampleRate || 48000;
  const erMix = clamp(options?.erMix ?? 0.42, 0.0, 2.0);
  const calibratedIr = getCachedConcertHallIrBundle(
    sr,
    128,
    options?.irDurationSec ?? 0.085,
    options?.normalize ?? false,
    options?.targetEnergyGain ?? 1.0,
    options?.blinkParityMode ?? 'physical_compensated'
  ).calibratedIr;

  const input = ctx.createGain();
  const output = ctx.createGain();
  const erWetGain = ctx.createGain();
  const nodesToDisconnect: AudioNode[] = [input, output, erWetGain];

  const createAirAbsorptionNode = (distanceMeters: number): AudioNode | null => {
    const coeffs = designIso9613AirShelfBiquad(distanceMeters, sr);
    const anyCtx = ctx as unknown as {
      createIIRFilter?: (ff: number[], fb: number[]) => AudioNode;
    };
    if (typeof anyCtx.createIIRFilter === 'function') {
      try {
        return anyCtx.createIIRFilter(
          [coeffs.b0, coeffs.b1, coeffs.b2],
          [1.0, coeffs.a1, coeffs.a2]
        );
      } catch {
        // Fall through to BiquadFilterNode fallback
      }
    }
    if (typeof ctx.createBiquadFilter === 'function') {
      try {
        const bq = ctx.createBiquadFilter();
        bq.type = 'highshelf';
        bq.frequency.value = coeffs.fcHz;
        bq.gain.value = coeffs.gainDb;
        return bq;
      } catch {
        return null;
      }
    }
    return null;
  };

  let mode: RealtimeConcertHallGraph['mode'] = 'dry_bypass';

  // Primary Path: W3C 4-channel ConvolverNode (ch0=hLL, ch1=hLR, ch2=hRL, ch3=hRR)
  if (typeof ctx.createConvolver === 'function' && typeof ctx.createBuffer === 'function') {
    try {
      const conv = ctx.createConvolver();
      const irBuf = ctx.createBuffer(4, calibratedIr.length, sr);
      irBuf.getChannelData(0).set(calibratedIr.hLL);
      irBuf.getChannelData(1).set(calibratedIr.hLR);
      irBuf.getChannelData(2).set(calibratedIr.hRL);
      irBuf.getChannelData(3).set(calibratedIr.hRR);
      // MUST assign normalize BEFORE buffer per W3C Web Audio spec
      conv.normalize = calibratedIr.normalize;
      conv.buffer = irBuf;

      erWetGain.gain.value = erMix * calibratedIr.realtimePostCompensationGain;
      input.connect(conv);
      conv.connect(erWetGain);
      erWetGain.connect(output);
      nodesToDisconnect.push(conv);
      mode = 'true_stereo_4ch';
    } catch {
      // Fallback Path: Dual-Stereo Matrix (forced normalize=false + explicit channelCount=1 [Convolver #3])
      try {
        if (typeof ctx.createChannelSplitter === 'function') {
          const splitter = ctx.createChannelSplitter(2);
          const convL = ctx.createConvolver();
          const convR = ctx.createConvolver();
          convL.normalize = false;
          convR.normalize = false;
          convL.channelCount = 1;
          convR.channelCount = 1;
          convL.channelCountMode = 'explicit';
          convR.channelCountMode = 'explicit';

          const irL = ctx.createBuffer(2, calibratedIr.length, sr);
          irL.getChannelData(0).set(calibratedIr.hLL);
          irL.getChannelData(1).set(calibratedIr.hLR);
          convL.buffer = irL;

          const irR = ctx.createBuffer(2, calibratedIr.length, sr);
          irR.getChannelData(0).set(calibratedIr.hRL);
          irR.getChannelData(1).set(calibratedIr.hRR);
          convR.buffer = irR;

          const fallbackScale =
            calibratedIr.normalize && calibratedIr.blinkParityMode === 'raw_blink_matched'
              ? calibratedIr.blinkScale
              : 1.0;
          erWetGain.gain.value = erMix * fallbackScale;

          input.connect(splitter);
          splitter.connect(convL, 0);
          splitter.connect(convR, 1);
          convL.connect(erWetGain);
          convR.connect(erWetGain);
          erWetGain.connect(output);
          nodesToDisconnect.push(splitter, convL, convR);
          mode = 'dual_stereo_fallback';
        }
      } catch {
        mode = 'dry_bypass';
      }
    }
  }

  return {
    input,
    output,
    erWetGain,
    calibratedIr,
    mode,
    createAirAbsorptionNode,
    dispose: () => {
      for (const node of nodesToDisconnect) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors on torn-down mock nodes
        }
      }
    },
  };
}
