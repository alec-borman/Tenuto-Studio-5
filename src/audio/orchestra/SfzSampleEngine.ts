/**
 * src/audio/orchestra/SfzSampleEngine.ts
 * Zero-allocation Struct-of-Arrays (SoA) SFZ-subset sample engine with direct
 * Int16Array * (1/32768) 4-point Hermite / linear interpolation, equal-power
 * cos/sin CC1 dynamic crossfading (smoothed CC1 [V-02]), zero-click crossfaded
 * loop wraparound [V-03/V-04], keyswitches, per-region round-robin [V-06],
 * exclusive choke groups & release triggers [V-07], progressive notesToLoad
 * fetcher with conditional pre-skip trim [V-09], and offline procedural Int16
 * orchestral zone synthesis.
 *
 * ZERO `const enum` declarations [V-01]. ZERO heap allocations on hot paths [MGC-03].
 */

import type { CompiledScore, TrackDefinition } from '../../parser/DocumentParser';
import {
  isEnsembleSectionTrack,
  isSustainingOrchestralInstrument,
  resolveSoundfontInstrument,
} from '../SoundfontLibrary';
import {
  buildSampleCacheKey,
  isHeadlessTestEnv,
  OpfsSampleCache,
  unpackCompactInt16Sample,
} from './OpfsSampleCache';
import {
  CompactInt16Sample,
  createDefaultSfzRegion,
  SFZ_SCHEMA_VERSION,
  SfzInstrumentFamily,
  SfzInstrumentManifest,
  SfzRegion,
} from './SfzManifestTypes';

const INV_INT16 = 1 / 32768;
export const SFZ_INV_INT16 = INV_INT16; // 0.000030517578125
/** Default engine-side pinned Int16 zone budget (96 MiB fits a full 15-track symphony without eviction thrashing). */
export const DEFAULT_SFZ_MAX_ZONE_BYTES = 96 * 1024 * 1024;
const HALF_PI = Math.PI * 0.5;
const MAX_INSTRUMENTS = 64;
const MAX_MATCHED_REGIONS = 64;
const HANDLE_SLOT_MASK = 0xfff; // Up to 4096 voices
const HANDLE_GEN_SHIFT = 12;

const VOICE_FREE = 0;
const VOICE_PLAYING = 1;
const VOICE_RELEASING = 2;
const VOICE_FAST_CHOKE = 3;

export const VoiceActiveState = {
  Free: VOICE_FREE,
  Playing: VOICE_PLAYING,
  Releasing: VOICE_RELEASING,
  FastChoke: VOICE_FAST_CHOKE,
} as const;
export type VoiceActiveState = (typeof VoiceActiveState)[keyof typeof VoiceActiveState];

const STAGE_IDLE = 0;
const STAGE_ATTACK = 1;
const STAGE_HOLD = 2;
const STAGE_DECAY = 3;
const STAGE_SUSTAIN = 4;
const STAGE_RELEASE = 5;
const STAGE_FAST_CHOKE = 6;

export const AmpegStage = {
  Idle: STAGE_IDLE,
  Attack: STAGE_ATTACK,
  Hold: STAGE_HOLD,
  Decay: STAGE_DECAY,
  Sustain: STAGE_SUSTAIN,
  Release: STAGE_RELEASE,
  FastChoke: STAGE_FAST_CHOKE,
} as const;
export type AmpegStage = (typeof AmpegStage)[keyof typeof AmpegStage];

export const LoopModeCode = {
  NoLoop: 0,
  OneShot: 1,
  LoopContinuous: 2,
  LoopSustain: 3,
} as const;
export type LoopModeCode = (typeof LoopModeCode)[keyof typeof LoopModeCode];

export interface SfzVoicePoolSoA {
  readonly capacity: number;
  active: Uint8Array;
  voiceId: Int32Array;
  gen: Uint16Array;
  instIdx: Int16Array;
  batchToken: Int32Array;
  startOrder: Float64Array;
  midiNote: Int16Array;
  velocity: Uint8Array;
  group: Int32Array;
  offBy: Int32Array;
  offModeFast: Uint8Array;
  isReleaseTrigger: Uint8Array;

  // Sample playback kinematics (Float64 playhead prevents drift on long sustains)
  playhead: Float64Array;
  basePhaseStep: Float64Array;
  pitchModRatio: Float64Array;
  frameCount: Int32Array;
  loopMode: Uint8Array;
  loopActive: Uint8Array;
  loopStart: Int32Array;
  loopEnd: Int32Array;
  loopXfadeLen: Int32Array;
  loopXfadePower: Uint8Array;
  isStereo: Uint8Array;

  // Amplitude envelope
  ampegStage: Uint8Array;
  ampegLevel: Float32Array;
  ampegStageLeft: Int32Array;
  ampegHoldSamples: Int32Array;
  ampegAttackInc: Float32Array;
  ampegDecayInc: Float32Array;
  ampegSustainLvl: Float32Array;
  ampegReleaseCoeff: Float32Array;
  chokeStep: Float32Array;
  holdSamples: Int32Array;

  // Gain, pan & CC1 crossfade bounds
  baseGain: Float32Array;
  panL: Float32Array;
  panR: Float32Array;
  xfinLoCc1: Float32Array;
  xfinHiCc1: Float32Array;
  xfoutLoCc1: Float32Array;
  xfoutHiCc1: Float32Array;
  xfCurvePower: Uint8Array;
  /** Smoothed CC1 value [0..127] — evaluated through cos/sin AFTER smoothing [V-02]. */
  smoothedCc1: Float32Array;

  // Pre-sized reference slots (never resized during renderBlock)
  pcmLeft: Array<Int16Array | null>;
  pcmRight: Array<Int16Array | null>;
}

export interface SfzNoteOnOptions {
  /** Sample start offset in seconds (legato transient bypass from PerformanceArticulationEngine). */
  sampleOffset?: number;
  /** Pitch shift in cents (detune / RR micro-humanization). */
  pitchShiftCents?: number;
  /** Linear gain scale (auto-divisi 1/sqrt(N) or overlay transient gain). */
  gainScale?: number;
  /** Additional stereo pan offset in [-1, +1]. */
  panOffset?: number;
  /** Initial CC1 dynamics value in [0..127] (default: engine liveCc1). */
  cc1?: number;
  /** Optional deterministic 1-based RR override. */
  forceRrStep?: number;
}

export interface LoadZonesOptions {
  baseUrl?: string;
  offlineOnly?: boolean;
  concurrency?: number;
  audioContext?: BaseAudioContext | null;
  onProgress?: (p: LoadZonesProgress) => void;
}

export interface LoadZonesProgress {
  loadedZones: number;
  totalZones: number;
  fromCache: number;
  fromNetwork: number;
  fromProcedural: number;
  bytesInRam: number;
  done: boolean;
}

export type SfzZoneEvictedListener = (
  instrumentId: string,
  regionId: string,
  lokey: number,
  hikey: number,
  instIdx: number,
  regionIdx: number
) => void;

export interface SfzSampleEngineOptions {
  sampleRate?: number;
  /** Default 128; OrchestralEngineCore passes `totalSlots * 4` (448/576) [V-11]. */
  maxVoices?: number;
  interpolation?: 'hermite' | 'linear';
  loopXfadeMode?: 'power' | 'linear';
  /** Maximum pinned Int16 zone bytes inside engine (default 96 MiB [MGC-09]). */
  maxZoneBytes?: number;
  /** Optional listener invoked whenever an evicted region sample is nulled out. */
  onZoneEvicted?: SfzZoneEvictedListener;
}

interface RegisteredInstrument {
  instIdx: number;
  instrumentId: string;
  manifest: SfzInstrumentManifest;
  swLo: number;
  swHi: number;
  /** Zero-alloc bitmask (1 = MIDI note matches at least one region's sw_last [B2]). */
  swValidMask: Uint8Array;
  regionIdToIndex: Map<string, number>;
  regionCacheKeys: string[];
  regionSamples: Array<CompactInt16Sample | null>;
}

/**
 * Equal-power cos/sin (or linear) CC1 crossfade gain evaluator.
 * Uses half-open step boundaries when lo === hi so adjacent layers never double-sum [V-02].
 */
export function computeCc1CrossfadeGain(
  cc1: number,
  xfinLo: number,
  xfinHi: number,
  xfoutLo: number,
  xfoutHi: number,
  isPowerCurve: boolean = true
): number {
  const c = cc1 < 0 ? 0 : cc1 > 127 ? 127 : cc1;

  let gIn = 1.0;
  if (xfinHi > xfinLo) {
    if (c <= xfinLo) gIn = 0.0;
    else if (c >= xfinHi) gIn = 1.0;
    else {
      const u = (c - xfinLo) / (xfinHi - xfinLo);
      gIn = isPowerCurve ? Math.sin(u * HALF_PI) : u;
    }
  } else if (xfinLo > 0 && c < xfinLo) {
    gIn = 0.0;
  }

  let gOut = 1.0;
  if (xfoutHi > xfoutLo) {
    if (c <= xfoutLo) gOut = 1.0;
    else if (c >= xfoutHi) gOut = 0.0;
    else {
      const v = (c - xfoutLo) / (xfoutHi - xfoutLo);
      gOut = isPowerCurve ? Math.cos(v * HALF_PI) : 1.0 - v;
    }
  } else if (xfoutLo < 127 && c >= xfoutLo) {
    // Half-open [V-02]: avoids +3.01 dB double-hit when xfinLo === xfoutLo === c
    gOut = 0.0;
  }

  return gIn * gOut;
}

/**
 * Safari-safe decodeAudioData wrapper with buffer copy & callback-form support [SE-09].
 */
function decodeAudioDataSafe(ctx: BaseAudioContext, buf: ArrayBuffer): Promise<AudioBuffer> {
  const copy = buf.slice(0);
  return new Promise((resolve, reject) => {
    try {
      const maybePromise = ctx.decodeAudioData(copy, resolve, reject);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

function fastTanh(x: number): number {
  if (x < -3) return -1;
  if (x > 3) return 1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function classifyFamily(instrumentId: string): SfzInstrumentFamily {
  const id = instrumentId.toLowerCase();
  if (
    id.includes('violin') ||
    id.includes('viola') ||
    id.includes('cello') ||
    id.includes('contrabass') ||
    id.includes('string') ||
    id.includes('pizz') ||
    id.includes('vln') ||
    id.includes('vla') ||
    id.includes('vc') ||
    id.includes('cb')
  ) {
    return 'strings';
  }
  if (
    id.includes('trumpet') ||
    id.includes('horn') ||
    id.includes('trombone') ||
    id.includes('tuba') ||
    id.includes('brass') ||
    id.includes('tpt') ||
    id.includes('tbn') ||
    id.includes('tba')
  ) {
    return 'brass';
  }
  if (
    id.includes('flute') ||
    id.includes('piccolo') ||
    id.includes('oboe') ||
    id.includes('clarinet') ||
    id.includes('bassoon') ||
    id.includes('english_horn') ||
    id.includes('sax')
  ) {
    return 'woodwinds';
  }
  if (
    id.includes('timpani') ||
    id.includes('cymbal') ||
    id.includes('taiko') ||
    id.includes('drum') ||
    id.includes('glock') ||
    id.includes('marimba') ||
    id.includes('xylo') ||
    id.includes('vibra') ||
    id.includes('bell')
  ) {
    return 'percussion';
  }
  if (id.includes('harp')) return 'harp';
  if (
    id.includes('choir') ||
    id.includes('voice') ||
    id.includes('soprano') ||
    id.includes('alto') ||
    id.includes('tenor') ||
    id.includes('vox')
  ) {
    return 'choir';
  }
  return 'keyboard';
}

/**
 * Generates physically plausible, loop-seamless, phase-aligned multi-layer orchestral
 * Int16 PCM completely offline (zero network, deterministic LCG PRNG).
 */
export function synthesizeProceduralZone(
  manifest: SfzInstrumentManifest,
  region: SfzRegion
): CompactInt16Sample {
  const sr = region.sampleRate > 0 ? region.sampleRate : manifest.defaultSampleRate || 48000;
  const f0 = 440 * Math.pow(2, (region.pitch_keycenter - 69) / 12);
  const periodSamples = Math.max(4, sr / Math.max(20, f0));
  const family = manifest.family;
  const layerIdx = region.layerIndex ?? (region.xfin_locc1 >= 60 ? 2 : region.xfout_hicc1 <= 70 ? 0 : 1);
  const dynLevel = layerIdx === 0 ? 0.25 : layerIdx === 1 ? 0.62 : 0.96;
  const isPizz = region.sw_last === 26 || region.articulation === 'pizzicato' || region.articulation === 'pizz';
  const isStacc = region.sw_last === 25 || region.articulation === 'staccato' || region.articulation === 'stacc';
  const isTrem = region.sw_last === 27 || region.articulation === 'tremolo' || region.articulation === 'trem';
  const isRelease = region.trigger === 'release';
  const isLooped =
    !isRelease &&
    !isPizz &&
    !isStacc &&
    (region.loop_mode === 'loop_continuous' || region.loop_mode === 'loop_sustain');

  let loopStart = -1;
  let loopEnd = -1;
  let totalFrames: number;

  if (isRelease) {
    totalFrames = Math.max(512, Math.round(0.14 * sr));
  } else if (isLooped) {
    // Pitch-period-locked loop: exact integer cycles for zero-click wraparound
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
    // Piano / keyboard unlooped decay
    totalFrames = Math.max(4096, Math.round(1.35 * sr));
  }

  const channels: 1 | 2 = region.channels === 2 ? 2 : 1;
  const left = new Int16Array(totalFrames);
  const right = channels === 2 ? new Int16Array(totalFrames) : null;

  const seed = hashString32(`${manifest.instrumentId}:${region.id}:${region.seq_position}`);
  let rng = (seed ^ 0x9e3779b9) | 0;
  const nextRand = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
    return (rng >>> 0) / 4294967296 - 0.5;
  };

  // Determine harmonic spectrum
  const nyquist = sr * 0.45;
  const maxHarmonics = Math.min(20, Math.max(3, Math.floor(nyquist / Math.max(20, f0))));
  const harmAmps = new Float32Array(maxHarmonics + 1);
  const harmPhases = new Float32Array(maxHarmonics + 1);
  const rrPhaseSpread = region.seq_position > 1 ? 0.35 * (region.seq_position - 1) : 0;

  let ampNorm = 0;
  for (let h = 1; h <= maxHarmonics; h++) {
    const fh = f0 * h;
    let a = 0;
    if (family === 'strings') {
      const slope = 1.85 - dynLevel * 0.7;
      a = 1 / Math.pow(h, slope);
      // Fixed-Hz wood body P1 (~460 Hz) & bridge hill (~2400 Hz)
      const bodyBoost = 1 + 0.45 * Math.exp(-Math.pow((fh - 460) / 180, 2)) + 0.35 * Math.exp(-Math.pow((fh - 2400) / 600, 2));
      a *= bodyBoost;
    } else if (family === 'brass') {
      const slope = 2.1 - dynLevel * 1.05;
      a = 1 / Math.pow(h, slope);
      const bellBoost = 1 + 0.55 * dynLevel * Math.exp(-Math.pow((fh - 1400) / 700, 2));
      a *= bellBoost;
    } else if (family === 'woodwinds') {
      const id = manifest.instrumentId.toLowerCase();
      if (id.includes('clarinet')) {
        a = (h % 2 === 1 ? 1.0 : 0.18 + 0.15 * dynLevel) / Math.pow(h, 1.45);
      } else if (id.includes('oboe') || id.includes('bassoon') || id.includes('english_horn')) {
        const f1 = id.includes('bassoon') ? 480 : 1050;
        const f2 = id.includes('bassoon') ? 1150 : 2950;
        a = (1 / Math.pow(h, 1.35)) * (1 + 0.9 * Math.exp(-Math.pow((fh - f1) / 300, 2)) + 0.7 * Math.exp(-Math.pow((fh - f2) / 550, 2)));
      } else {
        // Flute: pure fundamental + soft 2nd/3rd
        a = 1 / Math.pow(h, 2.2 - dynLevel * 0.5);
      }
    } else if (family === 'choir') {
      a = (1 / Math.pow(h, 1.55)) * (1 + 0.8 * Math.exp(-Math.pow((fh - 730) / 220, 2)) + 0.5 * Math.exp(-Math.pow((fh - 2800) / 450, 2)));
    } else if (family === 'percussion') {
      a = 1 / Math.pow(h, 1.6);
    } else if (family === 'harp') {
      a = 1 / Math.pow(h, 1.75 - dynLevel * 0.35);
    } else {
      // Piano / keyboard
      a = 1 / Math.pow(h, 1.5 - dynLevel * 0.35);
    }
    harmAmps[h] = a;
    // Keep phases coherent across dynamic layers (phase-aligned!) and only perturb slightly for RR > 1
    harmPhases[h] = rrPhaseSpread * (h % 3 === 0 ? 0.6 : -0.4);
    ampNorm += a;
  }

  const invNorm = ampNorm > 1e-6 ? 0.62 / ampNorm : 0.5;
  const twoPiF0OverSr = (2 * Math.PI * f0) / sr;
  const exactLoopPeriod = isLooped ? (loopEnd - loopStart) / Math.max(1, Math.round((loopEnd - loopStart) / periodSamples)) : periodSamples;
  const lockedOmega = (2 * Math.PI) / exactLoopPeriod;
  const omega = isLooped ? lockedOmega : twoPiF0OverSr;

  // Percussion membrane ratios for timpani
  const timpRatios = [1.0, 1.504, 1.997, 2.44];
  const timpAmps = [0.55, 0.24, 0.14, 0.07];
  const isTimpani = manifest.instrumentId.toLowerCase().includes('timpani');

  let noiseLp = 0;

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    let sig = 0;

    if (isRelease) {
      // Soft damper thump / key-off release noise
      const env = Math.exp(-t * 28) * Math.min(1, t / 0.004);
      const rawN = nextRand();
      noiseLp = noiseLp * 0.86 + rawN * 0.14;
      sig = (Math.sin(twoPiF0OverSr * 0.5 * i) * 0.18 + noiseLp * 0.55) * env;
    } else if (isTimpani) {
      const pitchDrop = 1 + 0.08 * Math.exp(-t * 32);
      const env = Math.min(1, t / 0.004) * Math.exp(-t * 3.8);
      for (let m = 0; m < timpRatios.length; m++) {
        sig += timpAmps[m] * Math.sin(twoPiF0OverSr * timpRatios[m] * pitchDrop * i) * Math.exp(-t * m * 2.5);
      }
      sig *= env * 0.85;
    } else {
      // Harmonic additive sum
      for (let h = 1; h <= maxHarmonics; h++) {
        let hDecay = 1.0;
        if (!isLooped) {
          const baseDecay = isPizz ? 5.2 : isStacc ? 7.5 : family === 'harp' ? 2.6 : 1.75;
          hDecay = Math.exp(-t * baseDecay * Math.pow(h, 0.65));
        }
        sig += harmAmps[h] * hDecay * Math.sin(omega * h * i + harmPhases[h]);
      }
      sig *= invNorm;

      // Brass nonlinear harmonic enrichment at loud dynamics
      if (family === 'brass' && dynLevel > 0.5) {
        const drive = 1.0 + (dynLevel - 0.5) * 2.4;
        sig = fastTanh(sig * drive) / Math.max(1.0, drive * 0.72);
      }

      // Transient noise burst (bow rosin / flute chiff / mallet) strictly in attack [0..35 ms]
      if (t < 0.038) {
        const nEnv = Math.sin((Math.PI * t) / 0.038) * (0.04 + 0.06 * dynLevel);
        const rawN = nextRand();
        noiseLp = noiseLp * 0.65 + rawN * 0.35;
        sig += (rawN - noiseLp) * nEnv;
      }

      // Attack fade-in (12 ms bowed/blown, 2 ms plucked/struck)
      const atkSec = isPizz || family === 'harp' || family === 'keyboard' ? 0.0025 : 0.014;
      if (t < atkSec) {
        sig *= t / atkSec;
      }

      // Tremolo modulation if sw_last === 27
      if (isTrem) {
        sig *= 0.78 + 0.22 * Math.sin(2 * Math.PI * 10.5 * t);
      }

      // Smooth fade-out at buffer end for non-looped zones
      if (!isLooped && i > totalFrames - 256) {
        sig *= (totalFrames - i) / 256;
      }
    }

    // Quantize to Int16 with symmetric scaling
    let vL = sig;
    if (vL > 0.99) vL = 0.99;
    else if (vL < -0.99) vL = -0.99;
    left[i] = Math.round(vL * 32767);

    if (right) {
      // Subtle stereo decorrelation for stereo sections without breaking phase alignment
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

/**
 * Built-in manifest factory producing valid sparse 3-semitone multi-layer
 * orchestral `SfzInstrumentManifest` instances (pp/mf/ff CC1 crossfaded + 2x RR + keyswitches).
 */
export function createBuiltinOrchestraManifest(
  instrumentId: string,
  sampleRate: number = 48000
): SfzInstrumentManifest {
  const family = classifyFamily(instrumentId);
  const isSustaining = isSustainingOrchestralInstrument(instrumentId, instrumentId);
  const isEnsemble = isEnsembleSectionTrack(instrumentId, instrumentId, instrumentId);
  const loopMode = isSustaining ? 'loop_continuous' : 'no_loop';

  // Instrument-appropriate sparse 3-semitone zone centers
  let lowMidi = 36;
  let highMidi = 96;
  const lower = instrumentId.toLowerCase();
  if (lower.includes('contrabass') || lower.includes('tuba')) {
    lowMidi = 28;
    highMidi = 64;
  } else if (lower.includes('cello') || lower.includes('bassoon') || lower.includes('trombone')) {
    lowMidi = 36;
    highMidi = 76;
  } else if (lower.includes('viola') || lower.includes('horn')) {
    lowMidi = 41;
    highMidi = 81;
  } else if (lower.includes('violin') || lower.includes('flute') || lower.includes('piccolo')) {
    lowMidi = 55;
    highMidi = 103;
  } else if (lower.includes('timpani')) {
    lowMidi = 36;
    highMidi = 60;
  } else if (lower.includes('piano') || lower.includes('harp')) {
    lowMidi = 21;
    highMidi = 108;
  }

  const regions: SfzRegion[] = [];
  const layers = isSustaining
    ? [
        { name: 'pp', idx: 0, xfinLo: 0, xfinHi: 0, xfoutLo: 10, xfoutHi: 64 },
        { name: 'mf', idx: 1, xfinLo: 10, xfinHi: 64, xfoutLo: 64, xfoutHi: 118 },
        { name: 'ff', idx: 2, xfinLo: 64, xfinHi: 118, xfoutLo: 127, xfoutHi: 127 },
      ]
    : [{ name: 'mf', idx: 1, xfinLo: 0, xfinHi: 0, xfoutLo: 127, xfoutHi: 127 }];

  const step = 3;
  for (let root = lowMidi; root <= highMidi; root += step) {
    const lokey = root === lowMidi ? 0 : root - 1;
    const hikey = root + step > highMidi ? 127 : root + 1;

    for (const layer of layers) {
      for (let rr = 1; rr <= 2; rr++) {
        const id = `${instrumentId}_${layer.name}_${root}_rr${rr}`;
        regions.push(
          createDefaultSfzRegion({
            id,
            sample: `procedural://${instrumentId}/${layer.name}/${root}_rr${rr}`,
            codec: 'procedural',
            sha256: `${hashString32(id).toString(16).padStart(8, '0')}`,
            sampleRate,
            channels: isEnsemble ? 2 : 1,
            pre_skip_samples: 0,
            lokey,
            hikey,
            pitch_keycenter: root,
            lovel: 0,
            hivel: 127,
            amp_veltrack: isSustaining ? 35 : 100,
            xfin_locc1: layer.xfinLo,
            xfin_hicc1: layer.xfinHi,
            xfout_locc1: layer.xfoutLo,
            xfout_hicc1: layer.xfoutHi,
            xf_cccurve: 'power',
            layerIndex: layer.idx,
            seq_length: 2,
            seq_position: rr,
            articulation: 'sustain',
            trigger: 'attack',
            loop_mode: loopMode,
            loop_start: isSustaining ? 2048 : undefined,
            loop_end: isSustaining ? 32768 : undefined,
            offset: 0,
            ampeg_attack: isSustaining ? 0.018 : 0.003,
            ampeg_hold: 0,
            ampeg_decay: 0,
            ampeg_sustain: 100,
            ampeg_release: isSustaining ? 0.22 : 0.35,
            ampeg_vel2attack: isSustaining ? -0.01 : 0,
            tune: 0,
            volume: 0,
            pan: 0,
          })
        );
      }
    }
  }

  return {
    schemaVersion: SFZ_SCHEMA_VERSION,
    packVersion: '1.0.0',
    instrumentId,
    displayName: instrumentId.replace(/_/g, ' '),
    family,
    isEnsembleSection: isEnsemble,
    isSustaining,
    defaultSampleRate: sampleRate,
    articulations: {
      sustain: { swKey: 24, label: 'Sustain', defaultLoopMode: loopMode },
      staccato: { swKey: 25, label: 'Staccato', defaultLoopMode: 'no_loop' },
      pizzicato: { swKey: 26, label: 'Pizzicato', defaultLoopMode: 'no_loop' },
      tremolo: { swKey: 27, label: 'Tremolo', defaultLoopMode: loopMode },
    },
    attribution: {
      library: 'Tenuto-Procedural',
      license: 'CC0-1.0',
      author: 'Tenuto Studio 5 Clean-Room Procedural Synthesizer',
      sourceUrl: 'https://tenuto.local/procedural',
      attributionText: 'Tenuto Studio 5 built-in clean-room CC0 procedural orchestral fallback.',
    },
    regions,
    sha256: `${hashString32(instrumentId + ':' + sampleRate).toString(16).padStart(8, '0')}`,
  };
}

function createVoicePool(capacity: number): SfzVoicePoolSoA {
  return {
    capacity,
    active: new Uint8Array(capacity),
    voiceId: new Int32Array(capacity),
    gen: new Uint16Array(capacity),
    instIdx: new Int16Array(capacity).fill(-1),
    batchToken: new Int32Array(capacity),
    startOrder: new Float64Array(capacity),
    midiNote: new Int16Array(capacity),
    velocity: new Uint8Array(capacity),
    group: new Int32Array(capacity).fill(-1),
    offBy: new Int32Array(capacity).fill(-1),
    offModeFast: new Uint8Array(capacity),
    isReleaseTrigger: new Uint8Array(capacity),
    playhead: new Float64Array(capacity),
    basePhaseStep: new Float64Array(capacity),
    pitchModRatio: new Float64Array(capacity).fill(1.0),
    frameCount: new Int32Array(capacity),
    loopMode: new Uint8Array(capacity),
    loopActive: new Uint8Array(capacity),
    loopStart: new Int32Array(capacity),
    loopEnd: new Int32Array(capacity),
    loopXfadeLen: new Int32Array(capacity),
    loopXfadePower: new Uint8Array(capacity),
    isStereo: new Uint8Array(capacity),
    ampegStage: new Uint8Array(capacity),
    ampegLevel: new Float32Array(capacity),
    ampegStageLeft: new Int32Array(capacity),
    ampegHoldSamples: new Int32Array(capacity),
    ampegAttackInc: new Float32Array(capacity),
    ampegDecayInc: new Float32Array(capacity),
    ampegSustainLvl: new Float32Array(capacity),
    ampegReleaseCoeff: new Float32Array(capacity),
    chokeStep: new Float32Array(capacity),
    holdSamples: new Int32Array(capacity),
    baseGain: new Float32Array(capacity),
    panL: new Float32Array(capacity),
    panR: new Float32Array(capacity),
    xfinLoCc1: new Float32Array(capacity),
    xfinHiCc1: new Float32Array(capacity),
    xfoutLoCc1: new Float32Array(capacity),
    xfoutHiCc1: new Float32Array(capacity),
    xfCurvePower: new Uint8Array(capacity),
    smoothedCc1: new Float32Array(capacity),
    pcmLeft: new Array<Int16Array | null>(capacity).fill(null),
    pcmRight: new Array<Int16Array | null>(capacity).fill(null),
  };
}

function loopModeToCode(mode: SfzRegion['loop_mode']): LoopModeCode {
  switch (mode) {
    case 'one_shot':
      return LoopModeCode.OneShot;
    case 'loop_continuous':
      return LoopModeCode.LoopContinuous;
    case 'loop_sustain':
      return LoopModeCode.LoopSustain;
    default:
      return LoopModeCode.NoLoop;
  }
}

const KP_PLAYHEAD = 0;
const KP_STEP = 1;
const KP_STEP_INC = 2;
const KP_GAIN_L = 3;
const KP_GAIN_STEP_L = 4;
const KP_GAIN_R = 5;
const KP_GAIN_STEP_R = 6;
const KP_BASE_GAIN = 7;
const KP_PAN_L = 8;
const KP_PAN_R = 9;
const KP_CC1_GAIN = 10;
const KP_CC1_GAIN_STEP = 11;
const KP_TARGET_CC1 = 12;
const KP_EXPR_GAIN = 13;
const KP_PITCH_START = 14;
const KP_PITCH_INC = 15;

export class SfzSampleEngine {
  private readonly cache: OpfsSampleCache;
  private readonly sampleRate: number;
  private readonly pool: SfzVoicePoolSoA;
  private readonly defaultLinear: boolean;
  private readonly defaultLoopXfadePower: boolean;
  private readonly cc1SmoothAlpha: number;
  private readonly cc1Decay1: number;
  private readonly cc1Decay128: number;
  private readonly maxZoneBytes: number;
  private forceLinearInterp = false;

  // Pre-allocated Float64 scratch so zero Float64 values cross JS call boundaries (0 HeapNumber GC [B5])
  private readonly kernelParams = new Float64Array(16);

  // Eviction listeners [B1]
  private onZoneEvicted?: SfzZoneEvictedListener;
  private onZoneEvictByIndex?: (instIdx: number, regionIdx: number) => void;

  // Dense integer-indexed instrument registry (eliminates string/Map churn in hot paths [MGC-03])
  private instruments: Array<RegisteredInstrument | null> = new Array(MAX_INSTRUMENTS).fill(null);
  private instrumentIndexById = new Map<string, number>();
  private nextInstrumentIdx = 0;

  // Zero-alloc RR & keyswitch tables [MGC-03]
  private readonly rrCounters = new Uint16Array(MAX_INSTRUMENTS * 128);
  private readonly activeKeyswitches = new Int16Array(MAX_INSTRUMENTS).fill(-1);
  private readonly matchedRegionScratch = new Int32Array(MAX_MATCHED_REGIONS);
  private readonly tempVoiceIdScratch = new Int32Array(MAX_MATCHED_REGIONS);

  // Zone RAM tracking & eviction mapping [MGC-09]
  private cacheKeyToZoneRef = new Map<string, { instIdx: number; regionIdx: number }>();
  private zoneLru = new Map<string, { instIdx: number; regionIdx: number; byteLength: number }>();
  private loadedZoneBytes = 0;
  private realRecordedZoneCount = 0;
  private proceduralZoneCount = 0;

  private liveCc1 = 64;
  private orderCounter = 0;
  private batchCounter = 0;

  constructor(cache: OpfsSampleCache, options: SfzSampleEngineOptions = {}) {
    this.cache = cache;
    this.sampleRate = options.sampleRate && options.sampleRate > 0 ? options.sampleRate : 48000;
    const capacity = Math.max(16, Math.min(4096, Math.floor(options.maxVoices ?? 128)));
    this.pool = createVoicePool(capacity);
    this.defaultLinear = options.interpolation === 'linear';
    this.defaultLoopXfadePower = options.loopXfadeMode === 'power';
    this.cc1SmoothAlpha = 1 - Math.exp(-1 / Math.max(1, 0.005 * this.sampleRate));
    this.cc1Decay1 = 1 - this.cc1SmoothAlpha;
    this.cc1Decay128 = Math.pow(this.cc1Decay1, 128);
    this.maxZoneBytes = Math.max(
      1024 * 1024,
      options.maxZoneBytes ?? DEFAULT_SFZ_MAX_ZONE_BYTES
    );
    this.onZoneEvicted = options.onZoneEvicted;

    // Sync cache evictions so engine never dual-pins evicted L1 samples [MGC-09]
    this.cache.setOnEvict((key) => {
      this.handleCacheEvict(key);
    });
  }

  public setZoneEvictedListener(listener: SfzZoneEvictedListener | undefined): void {
    this.onZoneEvicted = listener;
  }

  public setZoneEvictListener(
    listener: ((instIdx: number, regionIdx: number) => void) | undefined
  ): void {
    this.onZoneEvictByIndex = listener;
  }

  public setForceLinearInterp(force: boolean): void {
    this.forceLinearInterp = force;
  }

  public getForceLinearInterp(): boolean {
    return this.forceLinearInterp;
  }

  public getInstrumentIndex(instrumentId: string): number {
    return this.instrumentIndexById.get(instrumentId) ?? -1;
  }

  public getRealRecordedZoneCount(): number {
    return this.realRecordedZoneCount;
  }

  public getProceduralZoneCount(): number {
    return this.proceduralZoneCount;
  }

  public hasRealRecordedSamples(): boolean {
    return this.realRecordedZoneCount > 0;
  }

  public isProceduralOnly(): boolean {
    return this.realRecordedZoneCount === 0;
  }

  public getRegionIndex(instrumentId: string, regionId: string): number {
    const instIdx = this.instrumentIndexById.get(instrumentId);
    if (instIdx === undefined) return -1;
    const inst = this.instruments[instIdx];
    if (!inst) return -1;
    return inst.regionIdToIndex.get(regionId) ?? -1;
  }

  /** Zero-alloc region load state query for OrchestralEngineCore [B1/B3]. */
  public isRegionLoaded(instIdx: number, regionIdx: number): boolean {
    if (instIdx < 0 || instIdx >= MAX_INSTRUMENTS) return false;
    const inst = this.instruments[instIdx];
    if (!inst || regionIdx < 0 || regionIdx >= inst.regionSamples.length) return false;
    return inst.regionSamples[regionIdx] !== null;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public getPoolCapacity(): number {
    return this.pool.capacity;
  }

  public getLoadedZoneCount(): number {
    return this.zoneLru.size;
  }

  public getLoadedZoneBytes(): number {
    return this.loadedZoneBytes;
  }

  public getActiveVoiceCount(): number {
    let count = 0;
    const active = this.pool.active;
    const cap = this.pool.capacity;
    for (let v = 0; v < cap; v++) {
      if (active[v] !== VoiceActiveState.Free) count++;
    }
    return count;
  }

  public registerManifest(manifest: SfzInstrumentManifest): void {
    const existingIdx = this.instrumentIndexById.get(manifest.instrumentId);
    let instIdx: number;
    if (existingIdx !== undefined) {
      this.clearInstrumentZones(manifest.instrumentId);
      instIdx = existingIdx;
    } else {
      if (this.nextInstrumentIdx >= MAX_INSTRUMENTS) {
        throw new Error(`SfzSampleEngine exceeded maximum ${MAX_INSTRUMENTS} registered instruments.`);
      }
      instIdx = this.nextInstrumentIdx++;
      this.instrumentIndexById.set(manifest.instrumentId, instIdx);
    }

    // Derive fallback sw_lokey / sw_hikey and swValidMask from region definitions [V-14, B2]
    let swLo = manifest.sw_lokey ?? 128;
    let swHi = manifest.sw_hikey ?? -1;
    const swValidMask = new Uint8Array(128);
    const regionIdToIndex = new Map<string, number>();
    const regionCacheKeys = new Array<string>(manifest.regions.length);
    const regionSamples = new Array<CompactInt16Sample | null>(manifest.regions.length).fill(null);

    for (let i = 0; i < manifest.regions.length; i++) {
      const r = manifest.regions[i];
      regionIdToIndex.set(r.id, i);
      const cacheKey = buildSampleCacheKey(manifest.packVersion, manifest.instrumentId, r.id, r.sha256);
      regionCacheKeys[i] = cacheKey;
      this.cacheKeyToZoneRef.set(cacheKey, { instIdx, regionIdx: i });
      if (r.sw_lokey !== undefined && r.sw_lokey < swLo) swLo = r.sw_lokey;
      if (r.sw_hikey !== undefined && r.sw_hikey > swHi) swHi = r.sw_hikey;
      if (r.sw_last !== undefined) {
        const swKey = Math.round(r.sw_last);
        if (swKey >= 0 && swKey <= 127) {
          swValidMask[swKey] = 1;
        }
        if (swLo === 128) swLo = r.sw_last;
        if (swHi === -1) swHi = r.sw_last;
      }
    }

    if (swLo === 128) swLo = -1;

    this.instruments[instIdx] = {
      instIdx,
      instrumentId: manifest.instrumentId,
      manifest,
      swLo,
      swHi,
      swValidMask,
      regionIdToIndex,
      regionCacheKeys,
      regionSamples,
    };

    let defaultSw = manifest.sw_default ?? (swLo >= 0 ? swLo : -1);
    if (defaultSw >= 0 && (defaultSw > 127 || swValidMask[defaultSw] === 0)) {
      defaultSw = -1;
      for (let k = 0; k < 128; k++) {
        if (swValidMask[k] === 1) {
          defaultSw = k;
          break;
        }
      }
    }
    this.activeKeyswitches[instIdx] = defaultSw;
  }

  public getManifest(instrumentId: string): SfzInstrumentManifest | undefined {
    const idx = this.instrumentIndexById.get(instrumentId);
    if (idx === undefined) return undefined;
    return this.instruments[idx]?.manifest;
  }

  /**
   * Seam contract for AudioWorklet `TenutoProcessor` / `OrchestralEngineCore` (zero DOM/OPFS).
   */
  public registerZoneDirect(
    instrumentId: string,
    regionId: string,
    sample: CompactInt16Sample
  ): void {
    const instIdx = this.instrumentIndexById.get(instrumentId);
    if (instIdx === undefined) return;
    const inst = this.instruments[instIdx];
    if (!inst) return;
    const regionIdx = inst.regionIdToIndex.get(regionId);
    if (regionIdx === undefined) return;
    this.attachSampleToRegion(inst, regionIdx, sample);
  }

  /**
   * Frees pinned zone references for one instrument or all instruments (used on ORCHESTRA_RESET [MGC-09]).
   */
  public clearInstrumentZones(instrumentId?: string): void {
    const targetIdx = instrumentId !== undefined ? this.instrumentIndexById.get(instrumentId) : undefined;
    for (let idx = 0; idx < this.nextInstrumentIdx; idx++) {
      if (targetIdx !== undefined && idx !== targetIdx) continue;
      const inst = this.instruments[idx];
      if (!inst) continue;
      for (let r = 0; r < inst.regionSamples.length; r++) {
        const s = inst.regionSamples[r];
        if (!s) continue;
        const k = inst.regionCacheKeys[r];
        this.zoneLru.delete(k);
        this.loadedZoneBytes = Math.max(0, this.loadedZoneBytes - s.byteLength);
        if (s.isProcedural) {
          this.proceduralZoneCount = Math.max(0, this.proceduralZoneCount - 1);
        } else {
          this.realRecordedZoneCount = Math.max(0, this.realRecordedZoneCount - 1);
        }
        inst.regionSamples[r] = null;
        this.notifyZoneEvicted(inst, r);
      }
    }
  }

  /**
   * Prunes loaded zones to only keys in `keepKeys`, skipping PCM currently referenced by active voices.
   */
  public pruneZonesToSet(keepKeys: ReadonlySet<string>): number {
    let freed = 0;
    for (const [key, entry] of this.zoneLru.entries()) {
      if (keepKeys.has(key)) continue;
      const inst = this.instruments[entry.instIdx];
      if (!inst) continue;
      const sample = inst.regionSamples[entry.regionIdx];
      if (!sample || this.isSampleInActiveVoice(sample)) continue;
      inst.regionSamples[entry.regionIdx] = null;
      this.zoneLru.delete(key);
      this.loadedZoneBytes = Math.max(0, this.loadedZoneBytes - entry.byteLength);
      if (sample.isProcedural) {
        this.proceduralZoneCount = Math.max(0, this.proceduralZoneCount - 1);
      } else {
        this.realRecordedZoneCount = Math.max(0, this.realRecordedZoneCount - 1);
      }
      this.notifyZoneEvicted(inst, entry.regionIdx);
      freed += entry.byteLength;
    }
    return freed;
  }

  public setKeyswitch(instrumentId: string, swKey: number): void {
    const idx = this.instrumentIndexById.get(instrumentId);
    if (idx === undefined) return;
    this.activeKeyswitches[idx] = swKey;
  }

  public setArticulation(instrumentId: string, articulation: string): boolean {
    const idx = this.instrumentIndexById.get(instrumentId);
    if (idx === undefined) return false;
    const inst = this.instruments[idx];
    if (!inst) return false;
    const def = inst.manifest.articulations[articulation];
    if (def && def.swKey !== undefined) {
      this.activeKeyswitches[idx] = def.swKey;
      return true;
    }
    for (let i = 0; i < inst.manifest.regions.length; i++) {
      const r = inst.manifest.regions[i];
      if (r.articulation === articulation && r.sw_last !== undefined) {
        this.activeKeyswitches[idx] = r.sw_last;
        return true;
      }
    }
    return false;
  }

  public getActiveKeyswitch(instrumentId: string): number {
    const idx = this.instrumentIndexById.get(instrumentId);
    if (idx === undefined) return -1;
    return this.activeKeyswitches[idx];
  }

  /**
   * Extracts score-scoped MIDI pitches (including ±1 RR neighbors and ±2 ensemble desks [V-12]).
   */
  public extractNotesToLoad(score: CompiledScore): Map<string, Set<number>> {
    const defsById = new Map<string, TrackDefinition>();
    for (const d of score.defs) {
      defsById.set(d.id, d);
    }

    const notesByInstrument = new Map<string, Set<number>>();
    for (const ev of score.events) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer) continue;
      const def = defsById.get(ev.trackId || 'pno');
      const sfInst = resolveSoundfontInstrument(
        ev.trackId,
        def?.name,
        ev.patch || def?.patch,
        ev.style || def?.style,
        ev.physics?.pizz
      );
      if (!sfInst) continue;

      let set = notesByInstrument.get(sfInst);
      if (!set) {
        set = new Set<number>();
        notesByInstrument.set(sfInst, set);
      }

      const clamped = Math.max(21, Math.min(108, Math.round(ev.pitch.midi || 60)));
      set.add(clamped);
      // Include ±1 solo RR neighbor keys [V-12]
      if (clamped > 21) set.add(clamped - 1);
      if (clamped < 108) set.add(clamped + 1);
      // Include ±2 ensemble desk neighbor keys [V-12]
      if (isEnsembleSectionTrack(ev.trackId, def?.name, sfInst)) {
        if (clamped >= 23) set.add(clamped - 2);
        if (clamped <= 106) set.add(clamped + 2);
      }
      if (sfInst === 'timpani') {
        set.add(45);
        set.add(48);
        set.add(52);
      }
    }

    return notesByInstrument;
  }

  /**
   * Progressively loads ONLY zones intersecting `notesToLoad` (cache -> network -> procedural fallback).
   * Accepts either an `instrumentId` string or an `SfzInstrumentManifest` [V-12].
   */
  public async loadInstrumentZones(
    instrumentIdOrManifest: string | SfzInstrumentManifest,
    notesToLoad?: ReadonlySet<number>,
    options: LoadZonesOptions = {}
  ): Promise<LoadZonesProgress> {
    let instId: string;
    if (typeof instrumentIdOrManifest === 'string') {
      instId = instrumentIdOrManifest;
      if (!this.instrumentIndexById.has(instId)) {
        this.registerManifest(createBuiltinOrchestraManifest(instId, this.sampleRate));
      }
    } else {
      instId = instrumentIdOrManifest.instrumentId;
      if (!this.instrumentIndexById.has(instId)) {
        this.registerManifest(instrumentIdOrManifest);
      }
    }

    const instIdx = this.instrumentIndexById.get(instId)!;
    const inst = this.instruments[instIdx]!;
    const manifest = inst.manifest;

    const targetRegionIndices: number[] = [];
    const seenKeys = new Set<string>();
    for (let i = 0; i < manifest.regions.length; i++) {
      const r = manifest.regions[i];
      if (notesToLoad && notesToLoad.size > 0) {
        let intersects = false;
        for (const n of notesToLoad) {
          if (n >= r.lokey && n <= r.hikey) {
            intersects = true;
            break;
          }
        }
        if (!intersects) continue;
      }
      const key = inst.regionCacheKeys[i];
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      targetRegionIndices.push(i);
    }

    const totalZones = targetRegionIndices.length;
    let loadedZones = 0;
    let fromCache = 0;
    let fromNetwork = 0;
    let fromProcedural = 0;

    const emit = (done: boolean): LoadZonesProgress => {
      const prog: LoadZonesProgress = {
        loadedZones,
        totalZones,
        fromCache,
        fromNetwork,
        fromProcedural,
        bytesInRam: this.cache.getStats().memoryBytes,
        done,
      };
      options.onProgress?.(prog);
      return prog;
    };

    if (totalZones === 0) {
      return emit(true);
    }

    await this.cache.init();

    const isFileOrigin =
      typeof location !== 'undefined' && typeof location.protocol === 'string' && location.protocol === 'file:';
    const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? 4)));
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < targetRegionIndices.length) {
        const regionIdx = targetRegionIndices[cursor++];
        const region = manifest.regions[regionIdx];
        const cacheKey = inst.regionCacheKeys[regionIdx];

        // Step A: Cache lookup (L1 RAM -> OPFS/CacheStorage/IDB)
        let sample = await this.cache.get(cacheKey, region.sha256 || undefined);
        if (sample) {
          this.attachSampleToRegion(inst, regionIdx, sample);
          fromCache++;
          loadedZones++;
          emit(false);
          continue;
        }

        // Step B: Decide whether network fetch is permitted [SE-09, V-12]
        const fullUrl = options.baseUrl
          ? `${options.baseUrl.replace(/\/+$/, '')}/${region.sample.replace(/^\/+/, '')}`
          : '';
        const isHttpUrl = /^https?:\/\//i.test(fullUrl);
        const allowNetwork =
          !options.offlineOnly &&
          !isHeadlessTestEnv() &&
          region.codec !== 'procedural' &&
          Boolean(fullUrl) &&
          (isHttpUrl || !isFileOrigin);

        if (allowNetwork) {
          try {
            sample = await this.fetchAndDecodeZone(fullUrl, region, options.audioContext ?? null);
            if (sample) {
              await this.cache.put(cacheKey, sample, region.sha256);
              this.attachSampleToRegion(inst, regionIdx, sample);
              fromNetwork++;
              loadedZones++;
              emit(false);
              continue;
            }
          } catch {
            // Graceful fallback to procedural synthesis below
          }
        }

        // Step C: Zero-network procedural orchestral Int16 fallback
        sample = synthesizeProceduralZone(manifest, region);
        await this.cache.put(cacheKey, sample, region.sha256);
        this.attachSampleToRegion(inst, regionIdx, sample);
        fromProcedural++;
        loadedZones++;
        emit(false);
      }
    };

    const workers: Promise<void>[] = [];
    const nWorkers = Math.min(concurrency, targetRegionIndices.length);
    for (let w = 0; w < nWorkers; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    return emit(true);
  }

  /**
   * Zero-allocation `noteOnInto`: triggers matching attack regions (or updates keyswitch)
   * and writes spawned packed voice handles into `outVoiceIds[outOffset..]`.
   * Returns count of spawned voice handles.
   */
  public noteOnInto(
    instrumentId: string,
    midiNote: number,
    velocity: number,
    options: SfzNoteOnOptions | undefined,
    outVoiceIds: Int32Array,
    outOffset: number = 0
  ): number {
    const instIdx = this.instrumentIndexById.get(instrumentId);
    if (instIdx === undefined) return 0;
    const inst = this.instruments[instIdx];
    if (!inst) return 0;

    const note = midiNote < 0 ? 0 : midiNote > 127 ? 127 : Math.round(midiNote);
    const vel = velocity < 0 ? 0 : velocity > 127 ? 127 : Math.round(velocity);

    // Keyswitch interception: only intercept when sw_lokey <= note <= sw_hikey AND note matches a region's sw_last [B2]
    if (
      inst.swLo >= 0 &&
      inst.swHi >= inst.swLo &&
      note >= inst.swLo &&
      note <= inst.swHi &&
      inst.swValidMask[note] === 1
    ) {
      this.activeKeyswitches[instIdx] = note;
      return 0;
    }

    const activeSw = this.activeKeyswitches[instIdx];
    const regions = inst.manifest.regions;
    const rrSlot = instIdx * 128 + note;
    const rrCounter = this.rrCounters[rrSlot];
    const forceRr = options?.forceRrStep;

    // Match regions into pre-allocated scratch (zero allocation [MGC-03, V-06, V-14])
    let matchCount = 0;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (r.trigger !== 'attack') continue;
      if (note < r.lokey || note > r.hikey) continue;
      if (vel < r.lovel || vel > r.hivel) continue;
      if (r.sw_last !== undefined && activeSw >= 0 && r.sw_last !== activeSw) continue;

      // Per-region RR evaluation [V-06]
      const seqLen = r.seq_length > 0 ? r.seq_length : 1;
      const stepIdx = forceRr !== undefined ? Math.max(0, Math.floor(forceRr) - 1) : rrCounter;
      const rrPos = (stepIdx % seqLen) + 1;
      if (r.seq_position !== rrPos) continue;

      if (!inst.regionSamples[i]) continue;
      if (matchCount < MAX_MATCHED_REGIONS) {
        this.matchedRegionScratch[matchCount++] = i;
      }
    }

    if (matchCount === 0) return 0;

    // Increment RR counter once per noteOn so all dynamic layers share the same RR step
    this.rrCounters[rrSlot] = (rrCounter + 1) & 0xffff;
    const batchToken = ++this.batchCounter;

    const initCc1 = options?.cc1 !== undefined ? options.cc1 : this.liveCc1;
    const maxOut = Math.max(0, outVoiceIds.length - outOffset);
    let written = 0;

    for (let m = 0; m < matchCount; m++) {
      const regionIdx = this.matchedRegionScratch[m];
      const r = regions[regionIdx];
      const sample = inst.regionSamples[regionIdx];
      if (!sample || sample.frameCount <= 0) continue;

      // Apply exclusive choke groups before spawning [V-07]
      const rGroup = r.group !== undefined && r.group > 0 ? r.group : -1;
      if (rGroup > 0) {
        this.chokeGroupVoices(instIdx, rGroup, batchToken);
      }

      const handle = this.spawnRegionVoice(
        instIdx,
        r,
        sample,
        note,
        vel,
        batchToken,
        initCc1,
        options,
        1.0
      );
      if (handle !== 0 && written < maxOut) {
        outVoiceIds[outOffset + written] = handle;
        written++;
      }
    }

    return written;
  }

  /**
   * Convenience wrapper returning an array of spawned voice handles.
   * For zero-allocation audio threads, use `noteOnInto(...)`.
   */
  public noteOn(
    instrumentId: string,
    midiNote: number,
    velocity: number,
    options?: SfzNoteOnOptions
  ): number[] {
    const count = this.noteOnInto(instrumentId, midiNote, velocity, options, this.tempVoiceIdScratch, 0);
    if (count === 0) return [];
    const out = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      out[i] = this.tempVoiceIdScratch[i];
    }
    return out;
  }

  /**
   * Releases voices matching `(instrumentId, midiNote)`, skipping `one_shot` [V-05],
   * and spawns `trigger='release'` regions if at least one attack voice matched [V-07].
   */
  public noteOff(instrumentId: string, midiNote: number, _releaseVelocity?: number): number[] {
    const instIdx = this.instrumentIndexById.get(instrumentId);
    if (instIdx === undefined) return [];
    const note = Math.max(0, Math.min(127, Math.round(midiNote)));
    const pool = this.pool;

    let matchedAttack = false;
    let maxHoldSamples = 0;
    let origVel = 100;

    for (let v = 0; v < pool.capacity; v++) {
      if (pool.active[v] !== VoiceActiveState.Playing) continue;
      if (pool.instIdx[v] !== instIdx) continue;
      if (pool.midiNote[v] !== note) continue;
      if (pool.isReleaseTrigger[v] === 1) continue;
      // V-05: one_shot ignores noteOff
      if (pool.loopMode[v] === LoopModeCode.OneShot) continue;

      matchedAttack = true;
      if (pool.holdSamples[v] > maxHoldSamples) maxHoldSamples = pool.holdSamples[v];
      origVel = pool.velocity[v];
      this.transitionVoiceToRelease(v);
    }

    if (!matchedAttack) return [];
    const spawned = this.spawnReleaseTriggersInto(
      instIdx,
      note,
      origVel,
      maxHoldSamples / this.sampleRate,
      this.tempVoiceIdScratch,
      0
    );
    if (spawned === 0) return [];
    const out = new Array<number>(spawned);
    for (let i = 0; i < spawned; i++) {
      out[i] = this.tempVoiceIdScratch[i];
    }
    return out;
  }

  /**
   * Zero-alloc per-voice release for `OrchestralEngineCore`, optionally returning spawned
   * `trigger='release'` voice handles into `outReleaseIds` [V-05, V-07].
   */
  public noteOffByVoiceIds(
    voiceIds: Int32Array,
    offset: number,
    count: number,
    outReleaseIds?: Int32Array,
    releaseOffset: number = 0
  ): number {
    const pool = this.pool;
    let matchedInstIdx = -1;
    let matchedNote = -1;
    let matchedVel = 100;
    let maxHoldSamples = 0;

    for (let i = 0; i < count; i++) {
      const slot = this.resolveSlotFromHandle(voiceIds[offset + i]);
      if (slot < 0) continue;
      if (pool.active[slot] !== VoiceActiveState.Playing) continue;
      if (pool.loopMode[slot] === LoopModeCode.OneShot) continue; // V-05
      if (pool.isReleaseTrigger[slot] === 0) {
        matchedInstIdx = pool.instIdx[slot];
        matchedNote = pool.midiNote[slot];
        matchedVel = pool.velocity[slot];
        if (pool.holdSamples[slot] > maxHoldSamples) {
          maxHoldSamples = pool.holdSamples[slot];
        }
      }
      this.transitionVoiceToRelease(slot);
    }

    if (matchedInstIdx >= 0 && outReleaseIds && releaseOffset < outReleaseIds.length) {
      return this.spawnReleaseTriggersInto(
        matchedInstIdx,
        matchedNote,
        matchedVel,
        maxHoldSamples / this.sampleRate,
        outReleaseIds,
        releaseOffset
      );
    }
    return 0;
  }

  /**
   * Immediately frees slots after a 5 ms steal fade completes (zero-alloc seam for OrchestralEngineCore).
   */
  public forceFreeVoiceIds(voiceIds: Int32Array, offset: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const slot = this.resolveSlotFromHandle(voiceIds[offset + i]);
      if (slot >= 0) {
        this.freeSlot(slot);
      }
    }
  }

  /**
   * Runtime pitch modulation hook (zero-alloc O(1) via packed handle) for portamento / CC21 vibrato.
   */
  public setVoicePitchRatio(voiceId: number, ratio: number): void {
    const slot = this.resolveSlotFromHandle(voiceId);
    if (slot < 0) return;
    if (ratio > 0.125 && ratio < 8.0) {
      this.pool.pitchModRatio[slot] = ratio;
    }
  }

  public allNotesOff(instrumentId?: string): void {
    const targetIdx = instrumentId !== undefined ? this.instrumentIndexById.get(instrumentId) : undefined;
    const pool = this.pool;
    for (let v = 0; v < pool.capacity; v++) {
      if (pool.active[v] === VoiceActiveState.Free) continue;
      if (targetIdx !== undefined && pool.instIdx[v] !== targetIdx) continue;
      this.freeSlot(v);
    }
  }

  /**
   * Zero-allocation single-voice-group renderer for `OrchestralEngineCore`.
   * Renders 1..4 CC1-crossfaded layers of a single logical voice into `outL/outR[0..numFrames-1]`
   * (omits CC11 so `OrchestralDynamicsDsp` owns expression `E(t)` [P-08]).
   * Returns `true` if at least one voice in the group remains active.
   */
  public renderVoiceGroupInto(
    voiceIds: Int32Array,
    offset: number,
    count: number,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number,
    cc1: number,
    pitchRatioStart: number,
    pitchRatioEnd: number,
    useLinearInterp?: boolean
  ): boolean {
    if (numFrames <= 0 || count <= 0) return false;
    const linear = this.forceLinearInterp || (useLinearInterp ?? this.defaultLinear);
    const clampedCc1 = cc1 < 0 ? 0 : cc1 > 127 ? 127 : cc1;
    const invFrames = numFrames > 1 ? 1 / (numFrames - 1) : 0;
    const pitchDelta = (pitchRatioEnd - pitchRatioStart) * invFrames;

    const k = this.kernelParams;
    k[KP_TARGET_CC1] = clampedCc1;
    k[KP_EXPR_GAIN] = 1.0;
    k[KP_PITCH_START] = pitchRatioStart;
    k[KP_PITCH_INC] = pitchDelta;

    let anyAlive = false;
    for (let i = 0; i < count; i++) {
      const slot = this.resolveSlotFromHandle(voiceIds[offset + i]);
      if (slot < 0) continue;
      const alive = this.renderSingleVoiceInto(slot, outL, outR, numFrames, linear);
      if (alive) anyAlive = true;
    }
    return anyAlive;
  }

  /**
   * Zero-allocation standalone audio block renderer.
   * Accumulates into `outLeft/outRight[0..numFrames-1]`.
   * Standalone CC11 curve: `cc11 <= 0 ? 0 : (cc11 / 127)^2` (default 127 -> 1.0) [P-08].
   */
  public renderBlock(
    outLeft: Float32Array,
    outRight: Float32Array,
    numFrames: number,
    cc1?: number,
    cc11?: number
  ): number {
    if (numFrames <= 0) return 0;
    if (cc1 !== undefined) {
      this.liveCc1 = cc1 < 0 ? 0 : cc1 > 127 ? 127 : cc1;
    }
    const targetCc1 = this.liveCc1;

    let exprGain = 1.0;
    if (cc11 !== undefined) {
      if (cc11 <= 0) {
        exprGain = 0.0;
      } else if (cc11 < 127) {
        const norm = cc11 / 127;
        exprGain = norm * norm;
      }
    }

    const linear = this.forceLinearInterp || this.defaultLinear;
    const k = this.kernelParams;
    k[KP_TARGET_CC1] = targetCc1;
    k[KP_EXPR_GAIN] = exprGain;
    k[KP_PITCH_INC] = 0;

    const pool = this.pool;
    const cap = pool.capacity;
    let rendered = 0;

    for (let v = 0; v < cap; v++) {
      if (pool.active[v] === VoiceActiveState.Free) continue;
      k[KP_PITCH_START] = pool.pitchModRatio[v];
      const alive = this.renderSingleVoiceInto(v, outLeft, outRight, numFrames, linear);
      if (alive) rendered++;
    }

    return rendered;
  }

  // --- Internal zero-alloc, zero-HeapNumber voice rendering kernels [B5] ---

  private renderSingleVoiceInto(
    v: number,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number,
    useLinear: boolean
  ): boolean {
    const pool = this.pool;
    const pcmL = pool.pcmLeft[v];
    if (!pcmL) {
      this.freeSlot(v);
      return false;
    }
    const pcmR = pool.isStereo[v] === 1 ? pool.pcmRight[v] : null;
    const k = this.kernelParams;
    const targetCc1 = k[KP_TARGET_CC1];
    const exprGain = k[KP_EXPR_GAIN];
    const pitchRatioStart = k[KP_PITCH_START];
    const pitchRatioInc = k[KP_PITCH_INC];

    const baseGain = pool.baseGain[v] * exprGain;
    const baseStep = pool.basePhaseStep[v];
    const step0 = baseStep * pitchRatioStart;
    const stepInc = baseStep * pitchRatioInc;
    const playhead = pool.playhead[v];

    // 1. Block-rate CC1 smoothing & equal-power crossfade evaluation [V-02, B5]
    const xfinLo = pool.xfinLoCc1[v];
    const xfinHi = pool.xfinHiCc1[v];
    const xfoutLo = pool.xfoutLoCc1[v];
    const xfoutHi = pool.xfoutHiCc1[v];
    const hasCc1Xfade = xfinHi > xfinLo || xfinLo > 0 || xfoutHi > xfoutLo || xfoutLo < 127;

    let cc1Last = targetCc1;
    let cc1GainStart = 1.0;
    let cc1GainEnd = 1.0;
    if (hasCc1Xfade) {
      const smoothCc1 = pool.smoothedCc1[v];
      const oneMinusAlpha = this.cc1Decay1;
      const decayN = numFrames === 128 ? this.cc1Decay128 : Math.pow(oneMinusAlpha, numFrames);
      const cc1First = targetCc1 + (smoothCc1 - targetCc1) * oneMinusAlpha;
      cc1Last = targetCc1 + (smoothCc1 - targetCc1) * decayN;
      const xfCurvePower = pool.xfCurvePower[v] === 1;
      cc1GainStart = computeCc1CrossfadeGain(cc1First, xfinLo, xfinHi, xfoutLo, xfoutHi, xfCurvePower);
      cc1GainEnd =
        Math.abs(cc1Last - cc1First) < 1e-6
          ? cc1GainStart
          : computeCc1CrossfadeGain(cc1Last, xfinLo, xfinHi, xfoutLo, xfoutHi, xfCurvePower);

      // 2. O(1) silent-layer fast skip (cuts 3-layer sustaining CPU by 2-3x while preserving phase lock [B5])
      if (baseGain <= 1e-7 || (cc1GainStart < 1e-4 && cc1GainEnd < 1e-4)) {
        let trulySilent = true;
        if (baseGain > 1e-7 && Math.abs(cc1Last - cc1First) > 10) {
          const midGain = computeCc1CrossfadeGain(
            0.5 * (cc1First + cc1Last),
            xfinLo,
            xfinHi,
            xfoutLo,
            xfoutHi,
            xfCurvePower
          );
          if (midGain >= 1e-4) {
            trulySilent = false;
            cc1GainEnd = midGain;
          }
        }
        if (trulySilent) {
          k[KP_PLAYHEAD] = playhead;
          k[KP_STEP] = step0;
          k[KP_STEP_INC] = stepInc;
          k[KP_CC1_GAIN] = cc1Last;
          return this.advanceSilentVoice(v, numFrames);
        }
      }
    } else if (baseGain <= 1e-7) {
      k[KP_PLAYHEAD] = playhead;
      k[KP_STEP] = step0;
      k[KP_STEP_INC] = stepInc;
      k[KP_CC1_GAIN] = targetCc1;
      return this.advanceSilentVoice(v, numFrames);
    }

    const cc1GainStep = numFrames > 1 ? (cc1GainEnd - cc1GainStart) / (numFrames - 1) : 0;
    const frameCount = pool.frameCount[v];
    const loopActive = pool.loopActive[v] === 1;
    const loopStart = pool.loopStart[v];
    const loopEnd = pool.loopEnd[v];
    const xfLen = loopActive ? pool.loopXfadeLen[v] : 0;
    const stage = pool.ampegStage[v];

    const stepEnd = step0 + stepInc * (numFrames - 1);
    const totalAdvance = numFrames * step0 + stepInc * (numFrames * (numFrames - 1) * 0.5);
    const endPlayhead = playhead + totalAdvance;

    // 3. Fast interior Sustain path: zero envelope branches, zero bounds checks, zero function calls [B5]
    if (stage === STAGE_SUSTAIN && step0 >= 0 && stepEnd >= 0) {
      const marginLo = useLinear ? 0 : 1;
      const marginHi = useLinear ? 1 : 2;
      let interiorSafe = false;
      if (loopActive) {
        if (xfLen > 0) {
          interiorSafe =
            playhead >= marginLo &&
            endPlayhead < loopEnd - xfLen &&
            endPlayhead < frameCount - marginHi;
        } else {
          interiorSafe =
            playhead >= loopStart + marginLo &&
            endPlayhead < loopEnd - marginHi &&
            playhead >= marginLo &&
            endPlayhead < frameCount - marginHi;
        }
      } else {
        interiorSafe = playhead >= marginLo && endPlayhead < frameCount - marginHi;
      }

      if (interiorSafe) {
        const levelScaled = pool.ampegLevel[v] * baseGain * INV_INT16;
        const panL = pool.panL[v];
        const panR = pool.panR[v];
        k[KP_PLAYHEAD] = playhead;
        k[KP_STEP] = step0;
        k[KP_STEP_INC] = stepInc;
        k[KP_GAIN_L] = levelScaled * cc1GainStart * panL;
        k[KP_GAIN_STEP_L] = levelScaled * cc1GainStep * panL;
        k[KP_GAIN_R] = levelScaled * cc1GainStart * panR;
        k[KP_GAIN_STEP_R] = levelScaled * cc1GainStep * panR;

        if (useLinear) {
          if (pcmR) {
            this.renderFastLinearStereo(v, pcmL, pcmR, outL, outR, numFrames);
          } else {
            this.renderFastLinearMono(v, pcmL, outL, outR, numFrames);
          }
        } else {
          if (pcmR) {
            this.renderFastHermiteStereo(v, pcmL, pcmR, outL, outR, numFrames);
          } else {
            this.renderFastHermiteMono(v, pcmL, outL, outR, numFrames);
          }
        }

        pool.smoothedCc1[v] = cc1Last;
        if (pool.active[v] === VOICE_PLAYING) {
          pool.holdSamples[v] += numFrames;
        }
        return true;
      }
    }

    // 4. General / envelope / edge / loop-crossfade paths (flat loops, zero nested calls [B5])
    k[KP_PLAYHEAD] = playhead;
    k[KP_STEP] = step0;
    k[KP_STEP_INC] = stepInc;
    k[KP_BASE_GAIN] = baseGain * INV_INT16;
    k[KP_PAN_L] = pool.panL[v];
    k[KP_PAN_R] = pool.panR[v];
    k[KP_CC1_GAIN] = cc1GainStart;
    k[KP_CC1_GAIN_STEP] = cc1GainStep;

    const touchesXfade =
      loopActive &&
      xfLen > 0 &&
      (playhead >= loopEnd - xfLen || endPlayhead >= loopEnd - xfLen);

    let alive: boolean;
    if (touchesXfade) {
      alive = this.renderLoopXfade(v, pcmL, pcmR, outL, outR, numFrames, useLinear);
    } else if (useLinear) {
      alive = this.renderGeneralLinear(v, pcmL, pcmR, outL, outR, numFrames);
    } else {
      alive = this.renderGeneralHermite(v, pcmL, pcmR, outL, outR, numFrames);
    }

    if (!alive) {
      this.freeSlot(v);
      return false;
    }
    pool.smoothedCc1[v] = cc1Last;
    return true;
  }

  private advanceSilentVoice(v: number, numFrames: number): boolean {
    const pool = this.pool;
    const k = this.kernelParams;
    let stage = pool.ampegStage[v];
    let level = pool.ampegLevel[v];
    let stageLeft = pool.ampegStageLeft[v];
    const ampegHoldCfg = pool.ampegHoldSamples[v];
    const atkInc = pool.ampegAttackInc[v];
    const decInc = pool.ampegDecayInc[v];
    const susLvl = pool.ampegSustainLvl[v];
    const relCoeff = pool.ampegReleaseCoeff[v];
    const chokeStep = pool.chokeStep[v];

    let rem = numFrames;
    if (stage !== STAGE_SUSTAIN) {
      if (stage === STAGE_ATTACK) {
        if (stageLeft > rem && level + atkInc * rem < 1.0) {
          level += atkInc * rem;
          stageLeft -= rem;
          rem = 0;
        } else {
          const stepsToPeak =
            atkInc > 0 ? Math.min(stageLeft, Math.ceil((1.0 - level) / atkInc)) : stageLeft;
          const used = Math.max(1, Math.min(rem, stepsToPeak));
          rem -= used;
          level = 1.0;
          if (ampegHoldCfg > 0) {
            stage = STAGE_HOLD;
            stageLeft = ampegHoldCfg;
          } else if (decInc > 0 && susLvl < 1.0) {
            stage = STAGE_DECAY;
            stageLeft = 0;
          } else {
            level = susLvl;
            stage = STAGE_SUSTAIN;
            stageLeft = 0;
          }
        }
      }
      if (rem > 0 && stage === STAGE_HOLD) {
        if (stageLeft >= rem) {
          stageLeft -= rem;
          rem = 0;
        } else {
          rem -= stageLeft;
          stageLeft = 0;
          if (decInc > 0 && susLvl < 1.0) {
            stage = STAGE_DECAY;
          } else {
            level = susLvl;
            stage = STAGE_SUSTAIN;
          }
        }
      }
      if (rem > 0 && stage === STAGE_DECAY) {
        level -= decInc * rem;
        if (level <= susLvl) {
          level = susLvl;
          stage = STAGE_SUSTAIN;
        }
        rem = 0;
      }
      if (rem > 0 && stage === STAGE_RELEASE) {
        level *= Math.pow(relCoeff, rem);
        if (level < 1e-4) {
          this.freeSlot(v);
          return false;
        }
      } else if (rem > 0 && stage === STAGE_FAST_CHOKE) {
        level -= chokeStep * rem;
        if (level <= 1e-5) {
          this.freeSlot(v);
          return false;
        }
      } else if (stage === STAGE_IDLE) {
        this.freeSlot(v);
        return false;
      }
    }

    const frameCount = pool.frameCount[v];
    const loopActive = pool.loopActive[v] === 1;
    const loopStart = pool.loopStart[v];
    const loopEnd = pool.loopEnd[v];
    const loopLen = loopEnd - loopStart;
    let playhead =
      k[KP_PLAYHEAD] + numFrames * k[KP_STEP] + k[KP_STEP_INC] * (numFrames * (numFrames - 1) * 0.5);

    if (loopActive && loopLen >= 1) {
      if (playhead >= loopEnd) {
        playhead = loopStart + ((playhead - loopStart) % loopLen);
      }
    } else if (playhead >= frameCount - 1) {
      this.freeSlot(v);
      return false;
    }

    pool.playhead[v] = playhead;
    pool.ampegStage[v] = stage;
    pool.ampegLevel[v] = level;
    pool.ampegStageLeft[v] = stageLeft;
    pool.smoothedCc1[v] = k[KP_CC1_GAIN];
    if (pool.active[v] === VOICE_PLAYING) {
      pool.holdSamples[v] += numFrames;
    }
    return true;
  }

  private renderFastLinearMono(
    v: number,
    pcmL: Int16Array,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): void {
    const k = this.kernelParams;
    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    let gL = k[KP_GAIN_L];
    const gStepL = k[KP_GAIN_STEP_L];
    let gR = k[KP_GAIN_R];
    const gStepR = k[KP_GAIN_STEP_R];

    for (let i = 0; i < numFrames; i++) {
      const i1 = playhead | 0;
      const frac = playhead - i1;
      const y1 = pcmL[i1];
      const s = y1 + (pcmL[i1 + 1] - y1) * frac;
      outL[i] += s * gL;
      outR[i] += s * gR;
      gL += gStepL;
      gR += gStepR;
      playhead += step;
      step += stepInc;
    }
    this.pool.playhead[v] = playhead;
  }

  private renderFastLinearStereo(
    v: number,
    pcmL: Int16Array,
    pcmR: Int16Array,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): void {
    const k = this.kernelParams;
    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    let gL = k[KP_GAIN_L];
    const gStepL = k[KP_GAIN_STEP_L];
    let gR = k[KP_GAIN_R];
    const gStepR = k[KP_GAIN_STEP_R];

    for (let i = 0; i < numFrames; i++) {
      const i1 = playhead | 0;
      const frac = playhead - i1;
      const y1L = pcmL[i1];
      const y1R = pcmR[i1];
      outL[i] += (y1L + (pcmL[i1 + 1] - y1L) * frac) * gL;
      outR[i] += (y1R + (pcmR[i1 + 1] - y1R) * frac) * gR;
      gL += gStepL;
      gR += gStepR;
      playhead += step;
      step += stepInc;
    }
    this.pool.playhead[v] = playhead;
  }

  private renderFastHermiteMono(
    v: number,
    pcmL: Int16Array,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): void {
    const k = this.kernelParams;
    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    let gL = k[KP_GAIN_L];
    const gStepL = k[KP_GAIN_STEP_L];
    let gR = k[KP_GAIN_R];
    const gStepR = k[KP_GAIN_STEP_R];

    for (let i = 0; i < numFrames; i++) {
      const i1 = playhead | 0;
      const frac = playhead - i1;
      const y0 = pcmL[i1 - 1];
      const y1 = pcmL[i1];
      const y2 = pcmL[i1 + 1];
      const y3 = pcmL[i1 + 2];
      const c1 = 0.5 * (y2 - y0);
      const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
      const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
      const s = ((c3 * frac + c2) * frac + c1) * frac + y1;
      outL[i] += s * gL;
      outR[i] += s * gR;
      gL += gStepL;
      gR += gStepR;
      playhead += step;
      step += stepInc;
    }
    this.pool.playhead[v] = playhead;
  }

  private renderFastHermiteStereo(
    v: number,
    pcmL: Int16Array,
    pcmR: Int16Array,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): void {
    const k = this.kernelParams;
    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    let gL = k[KP_GAIN_L];
    const gStepL = k[KP_GAIN_STEP_L];
    let gR = k[KP_GAIN_R];
    const gStepR = k[KP_GAIN_STEP_R];

    for (let i = 0; i < numFrames; i++) {
      const i1 = playhead | 0;
      const frac = playhead - i1;
      const y0L = pcmL[i1 - 1];
      const y1L = pcmL[i1];
      const y2L = pcmL[i1 + 1];
      const y3L = pcmL[i1 + 2];
      const c1L = 0.5 * (y2L - y0L);
      const c2L = y0L - 2.5 * y1L + 2.0 * y2L - 0.5 * y3L;
      const c3L = 0.5 * (y3L - y0L) + 1.5 * (y1L - y2L);
      outL[i] += (((c3L * frac + c2L) * frac + c1L) * frac + y1L) * gL;

      const y0R = pcmR[i1 - 1];
      const y1R = pcmR[i1];
      const y2R = pcmR[i1 + 1];
      const y3R = pcmR[i1 + 2];
      const c1R = 0.5 * (y2R - y0R);
      const c2R = y0R - 2.5 * y1R + 2.0 * y2R - 0.5 * y3R;
      const c3R = 0.5 * (y3R - y0R) + 1.5 * (y1R - y2R);
      outR[i] += (((c3R * frac + c2R) * frac + c1R) * frac + y1R) * gR;

      gL += gStepL;
      gR += gStepR;
      playhead += step;
      step += stepInc;
    }
    this.pool.playhead[v] = playhead;
  }

  private renderGeneralLinear(
    v: number,
    pcmL: Int16Array,
    pcmR: Int16Array | null,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): boolean {
    const pool = this.pool;
    const k = this.kernelParams;
    const frameCount = pool.frameCount[v];
    const maxIdx = frameCount - 1;
    const loopActive = pool.loopActive[v] === 1;
    const loopStart = pool.loopStart[v];
    const loopEnd = pool.loopEnd[v];
    const loopLen = loopEnd - loopStart;
    const wrapStencil = loopActive && pool.loopXfadeLen[v] === 0 && loopLen > 0;

    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    const baseGainScaled = k[KP_BASE_GAIN];
    const panL = k[KP_PAN_L];
    const panR = k[KP_PAN_R];
    let cc1Gain = k[KP_CC1_GAIN];
    const cc1GainStep = k[KP_CC1_GAIN_STEP];

    let stage = pool.ampegStage[v];
    let level = pool.ampegLevel[v];
    let stageLeft = pool.ampegStageLeft[v];
    const ampegHoldCfg = pool.ampegHoldSamples[v];
    const atkInc = pool.ampegAttackInc[v];
    const decInc = pool.ampegDecayInc[v];
    const susLvl = pool.ampegSustainLvl[v];
    const relCoeff = pool.ampegReleaseCoeff[v];
    const chokeStep = pool.chokeStep[v];
    let holdSamples = pool.holdSamples[v];
    const isPlaying = pool.active[v] === VOICE_PLAYING;

    for (let i = 0; i < numFrames; i++) {
      if (stage !== STAGE_SUSTAIN) {
        if (stage === STAGE_ATTACK) {
          level += atkInc;
          stageLeft--;
          if (stageLeft <= 0 || level >= 1.0) {
            level = 1.0;
            if (ampegHoldCfg > 0) {
              stage = STAGE_HOLD;
              stageLeft = ampegHoldCfg;
            } else if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              stageLeft = 0;
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
              stageLeft = 0;
            }
          }
        } else if (stage === STAGE_HOLD) {
          if (stageLeft <= 0) {
            if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              level -= decInc;
              if (level <= susLvl) {
                level = susLvl;
                stage = STAGE_SUSTAIN;
              }
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
            }
          } else {
            stageLeft--;
          }
        } else if (stage === STAGE_DECAY) {
          level -= decInc;
          if (level <= susLvl) {
            level = susLvl;
            stage = STAGE_SUSTAIN;
          }
        } else if (stage === STAGE_RELEASE) {
          level *= relCoeff;
          if (level < 1e-4) return false;
        } else if (stage === STAGE_FAST_CHOKE) {
          level -= chokeStep;
          if (level <= 1e-5) return false;
        } else {
          return false;
        }
      }

      if (isPlaying) holdSamples++;

      const totalGain = level * baseGainScaled * cc1Gain;
      if (totalGain > 1e-12) {
        const i1 = playhead >= 0 ? playhead | 0 : Math.floor(playhead);
        const frac = playhead - i1;
        let idx1 = i1 < 0 ? 0 : i1 > maxIdx ? maxIdx : i1;
        let idx2 = i1 + 1;
        if (wrapStencil && i1 >= loopStart && i1 < loopEnd) {
          idx1 = i1;
          idx2 = i1 + 1 < loopEnd ? i1 + 1 : loopStart;
        } else if (idx2 < 0) {
          idx2 = 0;
        } else if (idx2 > maxIdx) {
          idx2 = maxIdx;
        }

        const y1L = pcmL[idx1];
        const sL = y1L + (pcmL[idx2] - y1L) * frac;
        const sR = pcmR ? pcmR[idx1] + (pcmR[idx2] - pcmR[idx1]) * frac : sL;
        outL[i] += sL * totalGain * panL;
        outR[i] += sR * totalGain * panR;
      }

      cc1Gain += cc1GainStep;
      playhead += step;
      step += stepInc;

      if (loopActive && loopLen >= 1) {
        while (playhead >= loopEnd) {
          playhead -= loopLen;
        }
      } else if (playhead >= maxIdx) {
        return false;
      }
    }

    pool.playhead[v] = playhead;
    pool.ampegStage[v] = stage;
    pool.ampegLevel[v] = level;
    pool.ampegStageLeft[v] = stageLeft;
    pool.holdSamples[v] = holdSamples;
    return true;
  }

  private renderGeneralHermite(
    v: number,
    pcmL: Int16Array,
    pcmR: Int16Array | null,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number
  ): boolean {
    const pool = this.pool;
    const k = this.kernelParams;
    const frameCount = pool.frameCount[v];
    const maxIdx = frameCount - 1;
    const loopActive = pool.loopActive[v] === 1;
    const loopStart = pool.loopStart[v];
    const loopEnd = pool.loopEnd[v];
    const loopLen = loopEnd - loopStart;
    const wrapStencil = loopActive && pool.loopXfadeLen[v] === 0 && loopLen > 0;

    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    const baseGainScaled = k[KP_BASE_GAIN];
    const panL = k[KP_PAN_L];
    const panR = k[KP_PAN_R];
    let cc1Gain = k[KP_CC1_GAIN];
    const cc1GainStep = k[KP_CC1_GAIN_STEP];

    let stage = pool.ampegStage[v];
    let level = pool.ampegLevel[v];
    let stageLeft = pool.ampegStageLeft[v];
    const ampegHoldCfg = pool.ampegHoldSamples[v];
    const atkInc = pool.ampegAttackInc[v];
    const decInc = pool.ampegDecayInc[v];
    const susLvl = pool.ampegSustainLvl[v];
    const relCoeff = pool.ampegReleaseCoeff[v];
    const chokeStep = pool.chokeStep[v];
    let holdSamples = pool.holdSamples[v];
    const isPlaying = pool.active[v] === VOICE_PLAYING;

    for (let i = 0; i < numFrames; i++) {
      if (stage !== STAGE_SUSTAIN) {
        if (stage === STAGE_ATTACK) {
          level += atkInc;
          stageLeft--;
          if (stageLeft <= 0 || level >= 1.0) {
            level = 1.0;
            if (ampegHoldCfg > 0) {
              stage = STAGE_HOLD;
              stageLeft = ampegHoldCfg;
            } else if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              stageLeft = 0;
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
              stageLeft = 0;
            }
          }
        } else if (stage === STAGE_HOLD) {
          if (stageLeft <= 0) {
            if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              level -= decInc;
              if (level <= susLvl) {
                level = susLvl;
                stage = STAGE_SUSTAIN;
              }
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
            }
          } else {
            stageLeft--;
          }
        } else if (stage === STAGE_DECAY) {
          level -= decInc;
          if (level <= susLvl) {
            level = susLvl;
            stage = STAGE_SUSTAIN;
          }
        } else if (stage === STAGE_RELEASE) {
          level *= relCoeff;
          if (level < 1e-4) return false;
        } else if (stage === STAGE_FAST_CHOKE) {
          level -= chokeStep;
          if (level <= 1e-5) return false;
        } else {
          return false;
        }
      }

      if (isPlaying) holdSamples++;

      const totalGain = level * baseGainScaled * cc1Gain;
      if (totalGain > 1e-12) {
        const i1 = playhead >= 0 ? playhead | 0 : Math.floor(playhead);
        const frac = playhead - i1;
        let idx0: number;
        let idx1: number;
        let idx2: number;
        let idx3: number;
        if (wrapStencil && i1 >= loopStart && i1 < loopEnd) {
          idx1 = i1;
          idx0 = i1 > loopStart ? i1 - 1 : loopEnd - 1;
          idx2 = i1 + 1 < loopEnd ? i1 + 1 : loopStart;
          idx3 = idx2 + 1 < loopEnd ? idx2 + 1 : loopStart;
        } else {
          idx0 = i1 - 1 < 0 ? 0 : i1 - 1 > maxIdx ? maxIdx : i1 - 1;
          idx1 = i1 < 0 ? 0 : i1 > maxIdx ? maxIdx : i1;
          idx2 = i1 + 1 < 0 ? 0 : i1 + 1 > maxIdx ? maxIdx : i1 + 1;
          idx3 = i1 + 2 < 0 ? 0 : i1 + 2 > maxIdx ? maxIdx : i1 + 2;
        }

        const y0L = pcmL[idx0];
        const y1L = pcmL[idx1];
        const y2L = pcmL[idx2];
        const y3L = pcmL[idx3];
        const c1L = 0.5 * (y2L - y0L);
        const c2L = y0L - 2.5 * y1L + 2.0 * y2L - 0.5 * y3L;
        const c3L = 0.5 * (y3L - y0L) + 1.5 * (y1L - y2L);
        const sL = ((c3L * frac + c2L) * frac + c1L) * frac + y1L;

        let sR = sL;
        if (pcmR) {
          const y0R = pcmR[idx0];
          const y1R = pcmR[idx1];
          const y2R = pcmR[idx2];
          const y3R = pcmR[idx3];
          const c1R = 0.5 * (y2R - y0R);
          const c2R = y0R - 2.5 * y1R + 2.0 * y2R - 0.5 * y3R;
          const c3R = 0.5 * (y3R - y0R) + 1.5 * (y1R - y2R);
          sR = ((c3R * frac + c2R) * frac + c1R) * frac + y1R;
        }
        outL[i] += sL * totalGain * panL;
        outR[i] += sR * totalGain * panR;
      }

      cc1Gain += cc1GainStep;
      playhead += step;
      step += stepInc;

      if (loopActive && loopLen >= 1) {
        while (playhead >= loopEnd) {
          playhead -= loopLen;
        }
      } else if (playhead >= maxIdx) {
        return false;
      }
    }

    pool.playhead[v] = playhead;
    pool.ampegStage[v] = stage;
    pool.ampegLevel[v] = level;
    pool.ampegStageLeft[v] = stageLeft;
    pool.holdSamples[v] = holdSamples;
    return true;
  }

  /**
   * Dedicated zero-click pre-loop crossfade renderer (isolated from main loop to preserve V8 inlining [V-04, B5]).
   */
  private renderLoopXfade(
    v: number,
    pcmL: Int16Array,
    pcmR: Int16Array | null,
    outL: Float32Array,
    outR: Float32Array,
    numFrames: number,
    useLinear: boolean
  ): boolean {
    const pool = this.pool;
    const k = this.kernelParams;
    const maxIdx = pool.frameCount[v] - 1;
    const loopStart = pool.loopStart[v];
    const loopEnd = pool.loopEnd[v];
    const loopLen = loopEnd - loopStart;
    const xfLen = pool.loopXfadeLen[v];
    const xfStart = loopEnd - xfLen;
    const invXfLen = xfLen > 0 ? 1 / xfLen : 0;
    const xfPower = pool.loopXfadePower[v] === 1;

    let playhead = k[KP_PLAYHEAD];
    let step = k[KP_STEP];
    const stepInc = k[KP_STEP_INC];
    const baseGainScaled = k[KP_BASE_GAIN];
    const panL = k[KP_PAN_L];
    const panR = k[KP_PAN_R];
    let cc1Gain = k[KP_CC1_GAIN];
    const cc1GainStep = k[KP_CC1_GAIN_STEP];

    let stage = pool.ampegStage[v];
    let level = pool.ampegLevel[v];
    let stageLeft = pool.ampegStageLeft[v];
    const ampegHoldCfg = pool.ampegHoldSamples[v];
    const atkInc = pool.ampegAttackInc[v];
    const decInc = pool.ampegDecayInc[v];
    const susLvl = pool.ampegSustainLvl[v];
    const relCoeff = pool.ampegReleaseCoeff[v];
    const chokeStep = pool.chokeStep[v];
    let holdSamples = pool.holdSamples[v];
    const isPlaying = pool.active[v] === VOICE_PLAYING;

    for (let i = 0; i < numFrames; i++) {
      if (stage !== STAGE_SUSTAIN) {
        if (stage === STAGE_ATTACK) {
          level += atkInc;
          stageLeft--;
          if (stageLeft <= 0 || level >= 1.0) {
            level = 1.0;
            if (ampegHoldCfg > 0) {
              stage = STAGE_HOLD;
              stageLeft = ampegHoldCfg;
            } else if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              stageLeft = 0;
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
              stageLeft = 0;
            }
          }
        } else if (stage === STAGE_HOLD) {
          if (stageLeft <= 0) {
            if (decInc > 0 && susLvl < 1.0) {
              stage = STAGE_DECAY;
              level -= decInc;
              if (level <= susLvl) {
                level = susLvl;
                stage = STAGE_SUSTAIN;
              }
            } else {
              level = susLvl;
              stage = STAGE_SUSTAIN;
            }
          } else {
            stageLeft--;
          }
        } else if (stage === STAGE_DECAY) {
          level -= decInc;
          if (level <= susLvl) {
            level = susLvl;
            stage = STAGE_SUSTAIN;
          }
        } else if (stage === STAGE_RELEASE) {
          level *= relCoeff;
          if (level < 1e-4) return false;
        } else if (stage === STAGE_FAST_CHOKE) {
          level -= chokeStep;
          if (level <= 1e-5) return false;
        } else {
          return false;
        }
      }

      if (isPlaying) holdSamples++;

      const totalGain = level * baseGainScaled * cc1Gain;
      if (totalGain > 1e-12) {
        const a1 = Math.floor(playhead);
        const af = playhead - a1;
        let sL: number;
        let sR: number;

        if (useLinear) {
          const j1 = a1 < 0 ? 0 : a1 > maxIdx ? maxIdx : a1;
          const j2 = a1 + 1 < 0 ? 0 : a1 + 1 > maxIdx ? maxIdx : a1 + 1;
          const outSampleL = pcmL[j1] + (pcmL[j2] - pcmL[j1]) * af;
          const outSampleR = pcmR ? pcmR[j1] + (pcmR[j2] - pcmR[j1]) * af : outSampleL;

          if (playhead >= xfStart) {
            const dist = playhead - xfStart;
            const u = dist * invXfLen;
            const prePos = loopStart - xfLen + dist;
            const wOut = xfPower ? Math.cos(u * HALF_PI) : 1.0 - u;
            const wIn = xfPower ? Math.sin(u * HALF_PI) : u;
            const b1 = Math.floor(prePos);
            const bf = prePos - b1;
            const k1 = b1 < 0 ? 0 : b1 > maxIdx ? maxIdx : b1;
            const k2 = b1 + 1 < 0 ? 0 : b1 + 1 > maxIdx ? maxIdx : b1 + 1;
            const inSampleL = pcmL[k1] + (pcmL[k2] - pcmL[k1]) * bf;
            sL = outSampleL * wOut + inSampleL * wIn;
            if (pcmR) {
              const inSampleR = pcmR[k1] + (pcmR[k2] - pcmR[k1]) * bf;
              sR = outSampleR * wOut + inSampleR * wIn;
            } else {
              sR = sL;
            }
          } else {
            sL = outSampleL;
            sR = outSampleR;
          }
        } else {
          const j0 = a1 - 1 < 0 ? 0 : a1 - 1 > maxIdx ? maxIdx : a1 - 1;
          const j1 = a1 < 0 ? 0 : a1 > maxIdx ? maxIdx : a1;
          const j2 = a1 + 1 < 0 ? 0 : a1 + 1 > maxIdx ? maxIdx : a1 + 1;
          const j3 = a1 + 2 < 0 ? 0 : a1 + 2 > maxIdx ? maxIdx : a1 + 2;
          const oy0L = pcmL[j0];
          const oy1L = pcmL[j1];
          const oy2L = pcmL[j2];
          const oy3L = pcmL[j3];
          const outSampleL =
            (((0.5 * (oy3L - oy0L) + 1.5 * (oy1L - oy2L)) * af +
              (oy0L - 2.5 * oy1L + 2.0 * oy2L - 0.5 * oy3L)) *
              af +
              0.5 * (oy2L - oy0L)) *
              af +
            oy1L;
          let outSampleR = outSampleL;
          if (pcmR) {
            const oy0R = pcmR[j0];
            const oy1R = pcmR[j1];
            const oy2R = pcmR[j2];
            const oy3R = pcmR[j3];
            outSampleR =
              (((0.5 * (oy3R - oy0R) + 1.5 * (oy1R - oy2R)) * af +
                (oy0R - 2.5 * oy1R + 2.0 * oy2R - 0.5 * oy3R)) *
                af +
                0.5 * (oy2R - oy0R)) *
                af +
              oy1R;
          }

          if (playhead >= xfStart) {
            const dist = playhead - xfStart;
            const u = dist * invXfLen;
            const prePos = loopStart - xfLen + dist;
            const wOut = xfPower ? Math.cos(u * HALF_PI) : 1.0 - u;
            const wIn = xfPower ? Math.sin(u * HALF_PI) : u;
            const b1 = Math.floor(prePos);
            const bf = prePos - b1;
            const k0 = b1 - 1 < 0 ? 0 : b1 - 1 > maxIdx ? maxIdx : b1 - 1;
            const k1 = b1 < 0 ? 0 : b1 > maxIdx ? maxIdx : b1;
            const k2 = b1 + 1 < 0 ? 0 : b1 + 1 > maxIdx ? maxIdx : b1 + 1;
            const k3 = b1 + 2 < 0 ? 0 : b1 + 2 > maxIdx ? maxIdx : b1 + 2;
            const iy0L = pcmL[k0];
            const iy1L = pcmL[k1];
            const iy2L = pcmL[k2];
            const iy3L = pcmL[k3];
            const inSampleL =
              (((0.5 * (iy3L - iy0L) + 1.5 * (iy1L - iy2L)) * bf +
                (iy0L - 2.5 * iy1L + 2.0 * iy2L - 0.5 * iy3L)) *
                bf +
                0.5 * (iy2L - iy0L)) *
                bf +
              iy1L;
            sL = outSampleL * wOut + inSampleL * wIn;
            if (pcmR) {
              const iy0R = pcmR[k0];
              const iy1R = pcmR[k1];
              const iy2R = pcmR[k2];
              const iy3R = pcmR[k3];
              const inSampleR =
                (((0.5 * (iy3R - iy0R) + 1.5 * (iy1R - iy2R)) * bf +
                  (iy0R - 2.5 * iy1R + 2.0 * iy2R - 0.5 * iy3R)) *
                  bf +
                  0.5 * (iy2R - iy0R)) *
                  bf +
                iy1R;
              sR = outSampleR * wOut + inSampleR * wIn;
            } else {
              sR = sL;
            }
          } else {
            sL = outSampleL;
            sR = outSampleR;
          }
        }

        outL[i] += sL * totalGain * panL;
        outR[i] += sR * totalGain * panR;
      }

      cc1Gain += cc1GainStep;
      playhead += step;
      step += stepInc;

      if (loopLen >= 1) {
        while (playhead >= loopEnd) {
          playhead -= loopLen;
        }
      }
    }

    pool.playhead[v] = playhead;
    pool.ampegStage[v] = stage;
    pool.ampegLevel[v] = level;
    pool.ampegStageLeft[v] = stageLeft;
    pool.holdSamples[v] = holdSamples;
    return true;
  }

  // --- Internal voice lifecycle helpers ---

  private resolveSlotFromHandle(handle: number): number {
    if (handle <= 0) return -1;
    const slot = handle & HANDLE_SLOT_MASK;
    if (slot >= this.pool.capacity) return -1;
    if (this.pool.active[slot] === VOICE_FREE) return -1;
    if (this.pool.voiceId[slot] !== handle) return -1;
    return slot;
  }

  private allocateSlot(): number {
    const pool = this.pool;
    const cap = pool.capacity;

    // 1. Free slot
    for (let v = 0; v < cap; v++) {
      if (pool.active[v] === VoiceActiveState.Free) return v;
    }

    // 2. Steal oldest FastChoke / Releasing voice with lowest level
    let bestSlot = 0;
    let bestScore = Infinity;
    for (let v = 0; v < cap; v++) {
      const st = pool.active[v];
      const priorityBias =
        st === VoiceActiveState.FastChoke ? 0 : st === VoiceActiveState.Releasing ? 1 : 2;
      const score = priorityBias * 1e12 + pool.ampegLevel[v] * 1e9 + pool.startOrder[v];
      if (score < bestScore) {
        bestScore = score;
        bestSlot = v;
      }
    }
    this.freeSlot(bestSlot);
    return bestSlot;
  }

  private freeSlot(slot: number): void {
    const pool = this.pool;
    pool.active[slot] = VoiceActiveState.Free;
    pool.ampegStage[slot] = AmpegStage.Idle;
    pool.ampegLevel[slot] = 0;
    pool.ampegStageLeft[slot] = 0;
    pool.ampegHoldSamples[slot] = 0;
    pool.voiceId[slot] = 0;
    pool.instIdx[slot] = -1;
    pool.pcmLeft[slot] = null;
    pool.pcmRight[slot] = null;
  }

  private chokeGroupVoices(instIdx: number, triggerGroup: number, currentBatch: number): void {
    const pool = this.pool;
    const chokeSamples = Math.max(1, Math.round(0.008 * this.sampleRate));
    for (let v = 0; v < pool.capacity; v++) {
      if (pool.active[v] === VoiceActiveState.Free) continue;
      if (pool.instIdx[v] !== instIdx) continue;
      if (pool.offBy[v] !== triggerGroup) continue;
      if (pool.batchToken[v] === currentBatch) continue;

      if (pool.offModeFast[v] === 1) {
        if (pool.ampegLevel[v] <= 1e-5) {
          this.freeSlot(v);
        } else {
          pool.active[v] = VoiceActiveState.FastChoke;
          pool.ampegStage[v] = AmpegStage.FastChoke;
          pool.chokeStep[v] = pool.ampegLevel[v] / chokeSamples;
        }
      } else {
        this.transitionVoiceToRelease(v);
      }
    }
  }

  private transitionVoiceToRelease(slot: number): void {
    const pool = this.pool;
    pool.active[slot] = VoiceActiveState.Releasing;
    pool.ampegStage[slot] = AmpegStage.Release;
    if (pool.loopMode[slot] === LoopModeCode.LoopSustain) {
      pool.loopActive[slot] = 0;
    }
  }

  private spawnReleaseTriggersInto(
    instIdx: number,
    midiNote: number,
    origVel: number,
    holdSec: number,
    outIds: Int32Array,
    outOffset: number
  ): number {
    const inst = this.instruments[instIdx];
    if (!inst) return 0;
    const activeSw = this.activeKeyswitches[instIdx];
    const regions = inst.manifest.regions;
    const batchToken = ++this.batchCounter;
    const maxOut = Math.max(0, outIds.length - outOffset);
    let written = 0;

    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (r.trigger !== 'release') continue;
      if (midiNote < r.lokey || midiNote > r.hikey) continue;
      if (origVel < r.lovel || origVel > r.hivel) continue;
      if (r.sw_last !== undefined && activeSw >= 0 && r.sw_last !== activeSw) continue;
      const sample = inst.regionSamples[i];
      if (!sample || sample.frameCount <= 0) continue;

      const rtDecayDb = (r.rt_decay ?? 0) * Math.max(0, holdSec);
      const rtGain = rtDecayDb > 0 ? Math.pow(10, -rtDecayDb / 20) : 1.0;

      const handle = this.spawnRegionVoice(
        instIdx,
        r,
        sample,
        midiNote,
        origVel,
        batchToken,
        this.liveCc1,
        undefined,
        rtGain
      );
      if (handle !== 0 && written < maxOut) {
        outIds[outOffset + written] = handle;
        written++;
      }
    }
    return written;
  }

  private spawnRegionVoice(
    instIdx: number,
    region: SfzRegion,
    sample: CompactInt16Sample,
    midiNote: number,
    velocity: number,
    batchToken: number,
    initCc1: number,
    options: SfzNoteOnOptions | undefined,
    extraGain: number
  ): number {
    const slot = this.allocateSlot();
    const pool = this.pool;
    const nextGen = ((pool.gen[slot] + 1) & 0x7fff) || 1;
    pool.gen[slot] = nextGen;
    const handle = (nextGen << HANDLE_GEN_SHIFT) | (slot & HANDLE_SLOT_MASK);

    pool.active[slot] = VoiceActiveState.Playing;
    pool.voiceId[slot] = handle;
    pool.instIdx[slot] = instIdx;
    pool.batchToken[slot] = batchToken;
    pool.startOrder[slot] = ++this.orderCounter;
    pool.midiNote[slot] = midiNote;
    pool.velocity[slot] = velocity;
    pool.group[slot] = region.group !== undefined && region.group > 0 ? region.group : -1;
    pool.offBy[slot] = region.off_by !== undefined && region.off_by > 0 ? region.off_by : -1;
    pool.offModeFast[slot] = region.off_mode === 'normal' ? 0 : 1;
    pool.isReleaseTrigger[slot] = region.trigger === 'release' ? 1 : 0;

    // Loop points (prefer sample's post-trim/rescaled bounds when valid, else region's)
    const frameCount = sample.frameCount;
    const lMode = region.trigger === 'release' ? LoopModeCode.NoLoop : loopModeToCode(region.loop_mode);
    const wantsLoop = lMode === LoopModeCode.LoopContinuous || lMode === LoopModeCode.LoopSustain;
    let ls = sample.loopStart >= 0 ? sample.loopStart : region.loop_start ?? -1;
    let le = sample.loopEnd > 0 ? sample.loopEnd : region.loop_end ?? -1;
    if (wantsLoop && ls >= 0 && le > ls) {
      ls = Math.max(0, Math.min(ls, frameCount - 1));
      le = Math.max(ls + 1, Math.min(le, frameCount));
    } else {
      ls = -1;
      le = -1;
    }
    const loopActive = wantsLoop && ls >= 0 && le > ls ? 1 : 0;
    const loopLen = loopActive ? le - ls : 0;
    const desiredXf = region.loop_crossfade_samples ?? 1024;
    const xfLen = loopActive ? Math.max(0, Math.min(desiredXf, Math.floor(loopLen / 4), ls)) : 0;

    // Start frame clamp [V-08]
    const extraOffsetFrames = options?.sampleOffset ? Math.round(options.sampleOffset * sample.sampleRate) : 0;
    const rawStart = Math.max(0, Math.floor(region.offset) + extraOffsetFrames);
    const maxStart = loopActive ? Math.max(0, le - 1) : Math.max(0, frameCount - 64);
    const startFrame = Math.min(rawStart, maxStart);

    // Pitch kinematics including options.pitchShiftCents [V-08]
    const totalSemitones =
      midiNote -
      region.pitch_keycenter +
      (region.transpose ?? 0) +
      (region.tune + (options?.pitchShiftCents ?? 0)) / 100;
    const baseStep = (sample.sampleRate / this.sampleRate) * Math.pow(2, totalSemitones / 12);

    pool.playhead[slot] = startFrame;
    pool.basePhaseStep[slot] = baseStep;
    pool.pitchModRatio[slot] = 1.0;
    pool.frameCount[slot] = frameCount;
    pool.loopMode[slot] = lMode;
    pool.loopActive[slot] = loopActive;
    pool.loopStart[slot] = ls;
    pool.loopEnd[slot] = le;
    pool.loopXfadeLen[slot] = xfLen;
    pool.loopXfadePower[slot] =
      sample.isProcedural || region.phaseAlignOffsetSamples !== undefined
        ? 0
        : this.defaultLoopXfadePower
          ? 1
          : 0;
    pool.isStereo[slot] = sample.channels === 2 && sample.right !== null ? 1 : 0;

    // Amplitude envelope [V-08]
    const velNorm = velocity / 127;
    let effAttack = Math.max(0, region.ampeg_attack + velNorm * region.ampeg_vel2attack);
    if (startFrame > 0 && effAttack < 0.002) {
      effAttack = 0.002; // 2 ms de-click when starting mid-waveform
    }
    const attackSamples = Math.round(effAttack * this.sampleRate);
    const holdSamplesCfg = Math.round(Math.max(0, region.ampeg_hold) * this.sampleRate);
    const decaySamples = Math.round(Math.max(0, region.ampeg_decay) * this.sampleRate);
    const sustainLvl = Math.max(0, Math.min(1, region.ampeg_sustain / 100));
    const releaseSec = Math.max(0.002, region.ampeg_release);

    pool.ampegHoldSamples[slot] = holdSamplesCfg;
    pool.ampegSustainLvl[slot] = sustainLvl;
    pool.ampegDecayInc[slot] = decaySamples > 0 && sustainLvl < 1 ? (1 - sustainLvl) / decaySamples : 0;
    pool.ampegReleaseCoeff[slot] = Math.exp(-9.21034 / Math.max(1, releaseSec * this.sampleRate));
    pool.chokeStep[slot] = 0;
    pool.holdSamples[slot] = 0;

    if (attackSamples <= 0) {
      pool.ampegAttackInc[slot] = 0;
      if (holdSamplesCfg > 0) {
        pool.ampegLevel[slot] = 1.0;
        pool.ampegStage[slot] = AmpegStage.Hold;
        pool.ampegStageLeft[slot] = holdSamplesCfg;
      } else if (decaySamples > 0 && sustainLvl < 1) {
        pool.ampegLevel[slot] = 1.0;
        pool.ampegStage[slot] = AmpegStage.Decay;
        pool.ampegStageLeft[slot] = decaySamples;
      } else {
        pool.ampegLevel[slot] = sustainLvl;
        pool.ampegStage[slot] = AmpegStage.Sustain;
        pool.ampegStageLeft[slot] = 0;
      }
    } else {
      pool.ampegLevel[slot] = 0.0;
      pool.ampegAttackInc[slot] = 1.0 / attackSamples;
      pool.ampegStage[slot] = AmpegStage.Attack;
      pool.ampegStageLeft[slot] = attackSamples;
    }

    // Gain & pan [V-08]
    const vt = Math.max(0, Math.min(100, region.amp_veltrack ?? 100)) / 100;
    const velGain = (1 - vt) + vt * velNorm * velNorm;
    const volLinear = Math.pow(10, region.volume / 20);
    pool.baseGain[slot] = volLinear * velGain * (options?.gainScale ?? 1.0) * extraGain;

    const rawPan = region.pan / 100 + (options?.panOffset ?? 0);
    const panNorm = rawPan < -1 ? -1 : rawPan > 1 ? 1 : rawPan;
    if (pool.isStereo[slot] === 1) {
      // Stereo balance pan (0 dB at center [V-08])
      pool.panL[slot] = panNorm >= 0 ? Math.cos(panNorm * HALF_PI) : 1.0;
      pool.panR[slot] = panNorm <= 0 ? Math.cos(-panNorm * HALF_PI) : 1.0;
    } else {
      // Mono constant-power pan
      const angle = (panNorm + 1) * (Math.PI * 0.25);
      pool.panL[slot] = Math.cos(angle);
      pool.panR[slot] = Math.sin(angle);
    }

    // CC1 crossfade bounds + initialized smoothedCc1 [V-02]
    pool.xfinLoCc1[slot] = region.xfin_locc1;
    pool.xfinHiCc1[slot] = region.xfin_hicc1;
    pool.xfoutLoCc1[slot] = region.xfout_locc1;
    pool.xfoutHiCc1[slot] = region.xfout_hicc1;
    pool.xfCurvePower[slot] = region.xf_cccurve === 'gain' ? 0 : 1;
    pool.smoothedCc1[slot] = initCc1 < 0 ? 0 : initCc1 > 127 ? 127 : initCc1;

    pool.pcmLeft[slot] = sample.left;
    pool.pcmRight[slot] = sample.right;

    return handle;
  }

  private attachSampleToRegion(
    inst: RegisteredInstrument,
    regionIdx: number,
    sample: CompactInt16Sample
  ): void {
    const key = inst.regionCacheKeys[regionIdx];
    const prev = inst.regionSamples[regionIdx];
    if (prev) {
      this.loadedZoneBytes = Math.max(0, this.loadedZoneBytes - prev.byteLength);
      if (prev.isProcedural) {
        this.proceduralZoneCount = Math.max(0, this.proceduralZoneCount - 1);
      } else {
        this.realRecordedZoneCount = Math.max(0, this.realRecordedZoneCount - 1);
      }
      this.zoneLru.delete(key);
    }

    // Enforce engine-side bounded zone RAM ceiling [MGC-09]
    if (sample.byteLength <= this.maxZoneBytes) {
      while (this.loadedZoneBytes + sample.byteLength > this.maxZoneBytes && this.zoneLru.size > 0) {
        let evicted = false;
        for (const [oldKey, entry] of this.zoneLru.entries()) {
          const oldInst = this.instruments[entry.instIdx];
          const oldSample = oldInst?.regionSamples[entry.regionIdx] ?? null;
          if (oldSample && this.isSampleInActiveVoice(oldSample)) continue;
          if (oldSample) {
            if (oldSample.isProcedural) {
              this.proceduralZoneCount = Math.max(0, this.proceduralZoneCount - 1);
            } else {
              this.realRecordedZoneCount = Math.max(0, this.realRecordedZoneCount - 1);
            }
          }
          if (oldInst) {
            oldInst.regionSamples[entry.regionIdx] = null;
            this.notifyZoneEvicted(oldInst, entry.regionIdx);
          }
          this.zoneLru.delete(oldKey);
          this.loadedZoneBytes = Math.max(0, this.loadedZoneBytes - entry.byteLength);
          evicted = true;
          break;
        }
        if (!evicted) break;
      }
    }

    inst.regionSamples[regionIdx] = sample;
    if (sample.isProcedural) {
      this.proceduralZoneCount++;
    } else {
      this.realRecordedZoneCount++;
    }
    this.zoneLru.set(key, { instIdx: inst.instIdx, regionIdx, byteLength: sample.byteLength });
    this.loadedZoneBytes += sample.byteLength;
  }

  private handleCacheEvict(cacheKey: string): void {
    const ref = this.cacheKeyToZoneRef.get(cacheKey);
    if (!ref) return;
    const inst = this.instruments[ref.instIdx];
    if (!inst) return;
    const sample = inst.regionSamples[ref.regionIdx];
    if (!sample || this.isSampleInActiveVoice(sample)) return;
    inst.regionSamples[ref.regionIdx] = null;
    this.zoneLru.delete(cacheKey);
    this.loadedZoneBytes = Math.max(0, this.loadedZoneBytes - sample.byteLength);
    if (sample.isProcedural) {
      this.proceduralZoneCount = Math.max(0, this.proceduralZoneCount - 1);
    } else {
      this.realRecordedZoneCount = Math.max(0, this.realRecordedZoneCount - 1);
    }
    this.notifyZoneEvicted(inst, ref.regionIdx);
  }

  private notifyZoneEvicted(inst: RegisteredInstrument, regionIdx: number): void {
    if (this.onZoneEvictByIndex) {
      this.onZoneEvictByIndex(inst.instIdx, regionIdx);
    }
    if (this.onZoneEvicted) {
      const region = inst.manifest.regions[regionIdx];
      if (region) {
        this.onZoneEvicted(
          inst.instrumentId,
          region.id,
          region.lokey,
          region.hikey,
          inst.instIdx,
          regionIdx
        );
      }
    }
  }

  private isSampleInActiveVoice(sample: CompactInt16Sample): boolean {
    const pool = this.pool;
    for (let v = 0; v < pool.capacity; v++) {
      if (pool.active[v] !== VoiceActiveState.Free && pool.pcmLeft[v] === sample.left) {
        return true;
      }
    }
    return false;
  }

  private async fetchAndDecodeZone(
    url: string,
    region: SfzRegion,
    audioCtx: BaseAudioContext | null
  ): Promise<CompactInt16Sample | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    let arrayBuf: ArrayBuffer;
    try {
      const resp = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      arrayBuf = await resp.arrayBuffer();
    } finally {
      clearTimeout(timeoutId);
    }

    if (region.codec === 'ts5p') {
      return unpackCompactInt16Sample(arrayBuf);
    }

    if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') {
      return null;
    }

    const decoded = await decodeAudioDataSafe(audioCtx, arrayBuf);
    const chCount = Math.min(2, Math.max(1, decoded.numberOfChannels));
    const channels: Float32Array[] = [];
    for (let c = 0; c < chCount; c++) {
      channels.push(decoded.getChannelData(c));
    }

    // Conditional pre-skip detection + sample-rate loop rescaling [V-09]
    const srcRate = region.sampleRate > 0 ? region.sampleRate : decoded.sampleRate;
    const rateRatio = decoded.sampleRate / srcRate;
    const expectedPost = region.frameCount ? Math.round(region.frameCount * rateRatio) : -1;
    const expectedPre = region.frameCount
      ? Math.round((region.frameCount + region.pre_skip_samples) * rateRatio)
      : -1;
    const decoderKeptPreSkip =
      region.pre_skip_samples > 0 &&
      (expectedPost < 0 ||
        Math.abs(decoded.length - expectedPre) < Math.abs(decoded.length - expectedPost));
    const effectivePreSkip = decoderKeptPreSkip ? Math.round(region.pre_skip_samples * rateRatio) : 0;

    const scaledLoopStart =
      region.loop_start !== undefined ? Math.round(region.loop_start * rateRatio) : -1;
    const scaledLoopEnd =
      region.loop_end !== undefined ? Math.round(region.loop_end * rateRatio) : -1;

    return this.cache.decodeAndQuantizeToInt16(channels, decoded.sampleRate, {
      preSkipSamples: effectivePreSkip,
      dither: true,
      loopStart: scaledLoopStart,
      loopEnd: scaledLoopEnd,
      loopIndicesArePreTrim: false,
      isProcedural: false,
    });
  }
}
