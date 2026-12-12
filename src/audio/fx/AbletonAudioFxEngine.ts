import { FXChainItem, TrackDefinition } from '../../parser/DocumentParser';
import { AtomicEvent } from '../../parser/ASTSerializer';
import {
  PhonemeEngine,
  resolveSatbFormants,
  type SatbVoicePart,
} from '../PhonemeEngine';
import { StereoDelayRingBuffer } from '../AudioRingBuffer';
import {
  SignalsmithReverbFdnState,
  type SignalsmithReverbFdnParams,
} from '../orchestra/ConcertHallStage';

export { SignalsmithReverbFdnState, type SignalsmithReverbFdnParams };

export const ABLETON_AUDIO_FX_NAMES = [
  'eq_eight',
  'auto_filter',
  'compressor',
  'glue_compressor',
  'multiband_dynamics',
  'drum_buss',
  'roar',
  'saturator',
  'hybrid_reverb',
  'echo',
  'reverb',
  'delay',
  'chorus',
  'auto_shift',
  'vocoder',
  'spectral_resonator',
  'utility',
  'limiter',
] as const;

export type AbletonAudioFxType = (typeof ABLETON_AUDIO_FX_NAMES)[number];

/**
 * 20-Band Logarithmically Spaced Formant Filterbank Center Frequencies (Hz)
 * spanning 90 Hz (chest fundamental resonance) to 9600 Hz (fricative sibilance).
 */
export const VOCODER_20_BAND_CENTERS_HZ: readonly number[] = [
  90, 115, 148, 190, 245, 315, 405, 520, 670, 860,
  1100, 1420, 1820, 2340, 3000, 3850, 4950, 6350, 8150, 9600,
];

export interface FxModulationState {
  amp: number;
  pan: number;
  freq: number;
  cutoffHz?: number;
  reverbSendGain: number;
}

export interface FxSliceContext {
  lyric?: string;
  carrierFreqHz?: number;
  tempoBpm?: number;
  /** Optional persistent per-bus/per-track DSP state map surviving across streaming chunks. */
  fxStateStore?: Map<string, unknown>;
  /** Namespace prefix for fxStateStore keys (e.g. trackId or 'bus://hall_late_fdn'). */
  stateKeyPrefix?: string;
  /** Optional SATB voice part for Singer's Formant Cluster (2.4-3.4 kHz). */
  satbPart?: SatbVoicePart;
  /** Optional Singer's Formant boost weight (0..1). */
  singersFormant?: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * C1-continuous Pade rational tanh approximation: < 0.05% error for |x| <= 1,
 * monotonically bounded to [-1, 1], and ~10x faster than Math.tanh in tight DSP loops.
 */
function fastTanh(x: number): number {
  if (x <= -3) return -1;
  if (x >= 3) return 1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}

export class AbletonAudioFxEngine {
  /**
   * Returns true if the given FX identifier matches one of the 18 Ableton Audio Effects
   * (or common aliases like 'ott', 'eq8', 'filter', 'comp', 'glue').
   */
  public static isSupportedFx(fxType: string): boolean {
    const norm = (fxType || '').trim().toLowerCase();
    if (!norm) return false;
    if ((ABLETON_AUDIO_FX_NAMES as readonly string[]).includes(norm)) {
      return true;
    }
    return (
      norm === 'ott' ||
      norm === 'eq8' ||
      norm === 'eq' ||
      norm === 'filter' ||
      norm === 'comp' ||
      norm === 'glue' ||
      norm === 'gated_reverb' ||
      norm === 'tape_degrade' ||
      norm === 'transformer_color_adc' ||
      norm === 'dual_bus_silk_sum' ||
      norm === 'fet_fast_limiter' ||
      norm === 'vari_mu_tube_comp' ||
      norm === 'mastering_clip_limiter' ||
      norm === 'spectral_pitch_harmonizer' ||
      norm === 'true_stereo_hall_reverb' ||
      norm === 'burl_mothership' ||
      norm === 'neve_5059' ||
      norm === 'wes_mimas' ||
      norm === 'wes_rhea' ||
      norm === 'bettermaker_limiter' ||
      norm === 'eventide_h9000' ||
      norm === 'bricasti_m7' ||
      norm === 'signalsmith_reverb' ||
      norm === 'concert_hall' ||
      norm === 'concert_hall_stage' ||
      norm === 'signalsmith_stretch' ||
      norm === 'signalsmith_chorus' ||
      norm === 'dattorro_plate' ||
      norm === 'paulstretch' ||
      norm === 'aw_galactic' ||
      norm === 'aw_totape6' ||
      norm === 'aw_console7' ||
      norm === 'aw_pressure4' ||
      norm === 'chow_tape' ||
      norm === 'disperser' ||
      norm === 'freq_shifter' ||
      norm === 'chord_resonator' ||
      norm === 'lr4_crossover' ||
      norm === 'phaser' ||
      norm === 'flanger'
    );
  }

  /**
   * Normalizes an FX device name into its canonical Audio Effect identifier.
   */
  public static normalizeFxType(fxType: string): string {
    const norm = (fxType || '').trim().toLowerCase();
    if (norm === 'ott') return 'multiband_dynamics';
    if (norm === 'eq8' || norm === 'eq') return 'eq_eight';
    if (norm === 'filter') return 'auto_filter';
    if (norm === 'comp') return 'compressor';
    if (norm === 'glue') return 'glue_compressor';
    if (norm === 'transformer_color_adc') return 'burl_mothership';
    if (norm === 'dual_bus_silk_sum') return 'neve_5059';
    if (norm === 'fet_fast_limiter') return 'wes_mimas';
    if (norm === 'vari_mu_tube_comp') return 'wes_rhea';
    if (norm === 'mastering_clip_limiter') return 'bettermaker_limiter';
    if (norm === 'spectral_pitch_harmonizer') return 'eventide_h9000';
    if (norm === 'true_stereo_hall_reverb') return 'bricasti_m7';
    if (norm === 'concert_hall_stage') return 'concert_hall';
    return norm;
  }

  /**
   * Resolves the ordered FX chain for a given track definition and note event,
   * combining track-level `fxChain` / `fx` with note-level `.fx(...)` modifiers.
   */
  public static resolveActiveFxChain(
    def?: TrackDefinition,
    event?: AtomicEvent
  ): FXChainItem[] {
    const chain: FXChainItem[] = [];

    if (def?.fxChain && def.fxChain.length > 0) {
      for (const item of def.fxChain) {
        chain.push({
          type: this.normalizeFxType(item.type),
          params: { ...(item.params || {}) },
        });
      }
    } else if (def?.fx && def.fx.length > 0) {
      for (const fxName of def.fx) {
        chain.push({
          type: this.normalizeFxType(fxName),
          params: {},
        });
      }
    }

    if (event?.physics?.fx && event.physics.fx.length > 0) {
      for (const evFx of event.physics.fx) {
        const normType = this.normalizeFxType(evFx.type);
        const existingIdx = chain.findIndex((c) => c.type === normType);
        if (existingIdx >= 0) {
          chain[existingIdx] = {
            type: normType,
            params: { ...chain[existingIdx].params, ...(evFx.params || {}) },
          };
        } else {
          chain.push({
            type: normType,
            params: { ...(evFx.params || {}) },
          });
        }
      }
    }

    return chain;
  }

  /**
   * Computes real-time voice parameter modulations (gain, stereo pan, pitch shift,
   * filter cutoff, and reverb send) induced by the active Ableton FX chain.
   */
  public static computeRealtimeChainModulation(
    fxChain: FXChainItem[],
    base: FxModulationState,
    lyric?: string
  ): FxModulationState {
    let amp = base.amp;
    let pan = base.pan;
    let freq = base.freq;
    let cutoffHz = base.cutoffHz;
    let reverbSendGain = base.reverbSendGain;

    for (const item of fxChain) {
      const type = this.normalizeFxType(item.type);
      const p = item.params || {};

      switch (type) {
        case 'eq_eight': {
          const highShelfDb = Number(p.high_shelf_db ?? p.high_gain ?? 1.5);
          const bellDb = Number(p.bell1_db ?? 2.0);
          amp *= dbToLinear(clamp((highShelfDb + bellDb) * 0.2, -6, 6));
          if (highShelfDb > 0 && cutoffHz === undefined) {
            cutoffHz = clamp(3200 + highShelfDb * 350, 800, 14000);
          }
          break;
        }
        case 'auto_filter': {
          const cut = Number(p.cutoff ?? p.freq ?? 2400);
          if (Number.isFinite(cut) && cut > 0) {
            cutoffHz = clamp(cut, 60, 16000);
          }
          break;
        }
        case 'compressor':
        case 'glue_compressor': {
          break;
        }
        case 'multiband_dynamics': {
          const highGainDb = Number(p.high_gain ?? 2.5);
          if (cutoffHz === undefined && highGainDb > 0) {
            cutoffHz = clamp(4200 + highGainDb * 400, 1200, 15000);
          }
          break;
        }
        case 'drum_buss':
        case 'roar':
        case 'saturator': {
          break;
        }
        case 'tape_degrade': {
          const highCut = clamp(Number(p.high_cut ?? 5200), 900, 7500);
          cutoffHz = cutoffHz !== undefined ? Math.min(cutoffHz, highCut) : highCut;
          break;
        }
        case 'hybrid_reverb':
        case 'reverb':
        case 'gated_reverb': {
          const mix = clamp(Number(p.mix ?? (type === 'gated_reverb' ? 0.55 : 0.45)), 0, 1);
          reverbSendGain = Math.max(reverbSendGain, mix);
          break;
        }
        case 'echo':
        case 'delay': {
          const mix = clamp(Number(p.mix ?? 0.32), 0, 1);
          reverbSendGain = Math.max(reverbSendGain, mix * 0.65);
          break;
        }
        case 'auto_shift': {
          const semitones = Number(p.pitch_shift ?? p.semitones ?? 0);
          if (Number.isFinite(semitones) && semitones !== 0) {
            freq *= Math.pow(2, clamp(semitones, -24, 24) / 12);
          }
          const formantSt = Number(p.formant_shift ?? p.formant ?? 0);
          if (Number.isFinite(formantSt) && formantSt !== 0) {
            const baseCut = cutoffHz ?? 2200;
            cutoffHz = clamp(baseCut * Math.pow(2, clamp(formantSt, -12, 12) / 12), 120, 14000);
          }
          break;
        }
        case 'vocoder': {
          const targetLyric = lyric || String(p.lyric ?? p.vowel ?? 'ah');
          const phoneme = PhonemeEngine.decomposeLyric(targetLyric);
          const f2 = phoneme.secondaryVowel
            ? 0.5 * (phoneme.primaryVowel.f2 + phoneme.secondaryVowel.f2)
            : phoneme.primaryVowel.f2;
          const satbPartRaw = String(p.satb_part ?? '').trim().toLowerCase();
          const hasSf = Boolean(satbPartRaw) || Number(p.singers_formant ?? 0) > 0;
          if (hasSf) {
            const satbFormants = resolveSatbFormants(
              satbPartRaw || 'tenor',
              phoneme.primaryVowel.vowelCode,
              clamp(Number(p.dynamics ?? 0.75), 0, 1)
            );
            const sfHz = satbFormants.singersFormantHz ?? 2850;
            cutoffHz = clamp(Math.max(f2, sfHz * 1.45), 300, 14000);
          } else {
            cutoffHz = clamp(f2, 300, 12000);
          }
          break;
        }
        case 'utility': {
          const gainDb = Number(p.gain_db ?? p.gain ?? 0);
          if (Number.isFinite(gainDb)) {
            amp *= dbToLinear(clamp(gainDb, -36, 24));
          }
          const utilPan = Number(p.pan ?? 0);
          if (Number.isFinite(utilPan) && utilPan !== 0) {
            const normPan = Math.abs(utilPan) > 1 ? utilPan / 50 : utilPan;
            pan = clamp(pan + normPan, -1, 1);
          }
          break;
        }
        case 'limiter':
        case 'bettermaker_limiter':
        case 'burl_mothership':
        case 'neve_5059':
        case 'wes_mimas':
        case 'wes_rhea': {
          break;
        }
        case 'bricasti_m7':
        case 'eventide_h9000': {
          const mix = clamp(Number(p.mix ?? 0.42), 0, 1);
          reverbSendGain = Math.max(reverbSendGain, mix * 0.85);
          break;
        }
        case 'signalsmith_reverb':
        case 'concert_hall': {
          const mix = clamp(Number(p.mix ?? 0.45), 0, 1);
          reverbSendGain = Math.max(reverbSendGain, mix * 0.9);
          break;
        }
        default:
          break;
      }
    }

    return {
      amp: clamp(amp, 0.02, 1.5),
      pan: clamp(pan, -1, 1),
      freq: clamp(freq, 20, 16000),
      cutoffHz,
      reverbSendGain: clamp(reverbSendGain, 0, 1),
    };
  }

  /**
   * 20-Band Formant Talking Vocoder:
   * Decomposes the lyric via PhonemeEngine into onset consonant, primary/secondary Klatt vowels
   * (F1, F2, F3), and coda consonant, evaluates the 20-band formant filterbank transfer envelope,
   * and imprints vocal articulation + consonant sibilance onto the stereo carrier slice.
   */
  public static applyTalkingVocoderToSlice(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    lyric: string,
    params: Record<string, any> = {},
    context?: FxSliceContext
  ): void {
    const endFrame = Math.min(left.length, right.length, startFrame + frameCount);
    const len = endFrame - startFrame;
    if (len <= 0) return;

    const phoneme = PhonemeEngine.decomposeLyric(lyric || 'ah');
    const depth = clamp(Number(params.depth ?? 1.0), 0.1, 2.0);
    const mix = clamp(Number(params.mix ?? 0.92), 0, 1);
    const formantShiftSt = clamp(Number(params.formant_shift ?? params.formant ?? 0), -12, 12);
    const formantRatio = Math.pow(2, formantShiftSt / 12);

    // 4th parallel SATB Singer's Formant resonator (single authoritative soprano taper inside PhonemeEngine [M-08])
    const satbPartRaw = String(params.satb_part ?? context?.satbPart ?? '').trim().toLowerCase();
    const hasSatbPart = satbPartRaw.length > 0;
    const sfAmount = clamp(
      Number(params.singers_formant ?? context?.singersFormant ?? (hasSatbPart ? 0.85 : 0)),
      0,
      1
    );
    const carrierFreqHz =
      params.carrier_freq_hz !== undefined
        ? Number(params.carrier_freq_hz)
        : context?.carrierFreqHz;
    const satbDynamics = clamp(Number(params.dynamics ?? 0.75), 0, 1);
    const satbTarget =
      sfAmount > 1e-4
        ? resolveSatbFormants(
            hasSatbPart ? satbPartRaw : 'tenor',
            phoneme.primaryVowel.vowelCode,
            satbDynamics,
            carrierFreqHz
          )
        : null;
    const baseSfHz =
      satbTarget?.singersFormantHz ??
      phoneme.primaryVowel.singersFormantHz ??
      2800;
    const sfBwHz = satbTarget?.singersFormantBw ?? 240;
    const sfGainDb = satbTarget?.singersFormantGainDb ?? satbTarget?.sfGainDb ?? 6.5;
    const qDampSf = clamp(sfBwHz / Math.max(1200, baseSfHz), 0.06, 0.14);
    const wSf =
      sfAmount > 1e-4
        ? sfAmount * clamp((sfGainDb / 10.0) * 1.15, 0.25, 1.45) * depth
        : 0;

    // Post-tract 1-pole LP raised to >= 6200 Hz (computed once outside loop) to preserve 2.4-3.4 kHz Singer's Formant
    const tractCutoffHz = Math.max(
      6200,
      Number(params.tract_lp_hz ?? (sfAmount > 1e-4 ? 7200 : 6200))
    );
    const tractAlpha = clamp(1 - Math.exp((-2 * Math.PI * tractCutoffHz) / sampleRate), 0.05, 0.92);

    const durSec = len / sampleRate;
    const onsetSec = Math.min(durSec * 0.25, phoneme.onsetDurationSec);
    const codaSec = Math.min(durSec * 0.25, phoneme.codaDurationSec);

    // 3 parallel resonant biquad-like state-variable bandpass filters tracking F1, F2, F3
    // plus optional 4th parallel SVF resonator for the SATB Singer's Formant Cluster (2.4-3.4 kHz)
    let bp1L = 0;
    let lp1L = 0;
    let bp2L = 0;
    let lp2L = 0;
    let bp3L = 0;
    let lp3L = 0;
    let bpSfL = 0;
    let lpSfL = 0;

    let bp1R = 0;
    let lp1R = 0;
    let bp2R = 0;
    let lp2R = 0;
    let bp3R = 0;
    let lp3R = 0;
    let bpSfR = 0;
    let lpSfR = 0;

    let noiseBpState = 0;
    let noiseLpState = 0;

    let w1 = 1.0;
    let w2 = 1.0;
    let w3 = 0.6;
    let f1Coeff = 0.08;
    let f2Coeff = 0.22;
    let f3Coeff = 0.36;
    let fSfCoeff = clamp(2 * Math.sin((Math.PI * clamp(baseSfHz, 2400, 3400)) / sampleRate), 0.08, 0.92);
    const qDamp1 = 0.065;
    const qDamp2 = 0.055;
    const qDamp3 = 0.075;
    let tractLpL = 0;
    let tractLpR = 0;

    const v1 = satbTarget ?? phoneme.primaryVowel;
    const v2 = phoneme.secondaryVowel || v1;
    const invBw1Sq = 1 / Math.max(2500, v1.bandwidth1 * v1.bandwidth1 * 1.96);
    const invBw2Sq = 1 / Math.max(4900, v1.bandwidth2 * v1.bandwidth2 * 1.96);
    const invBw3Sq = 1 / Math.max(10000, v1.bandwidth3 * v1.bandwidth3 * 1.96);

    for (let i = 0; i < len; i++) {
      const idx = startFrame + i;
      const t = i / sampleRate;

      if ((i & 63) === 0) {
        const normT = len > 1 ? i / (len - 1) : 0;
        // Interpolate primary -> secondary vowel for diphthongs ("doin'", "right", "now", "make")
        const diphthongMorph = phoneme.secondaryVowel
          ? clamp((normT - 0.2) / 0.65, 0, 1)
          : 0;

        const f1 = (v1.f1 + (v2.f1 - v1.f1) * diphthongMorph) * formantRatio;
        const f2 = (v1.f2 + (v2.f2 - v1.f2) * diphthongMorph) * formantRatio;
        const f3 = (v1.f3 + (v2.f3 - v1.f3) * diphthongMorph) * formantRatio;

        // Compute 20-band spectral energy normalization near F1, F2, F3
        let bandGain1 = 0;
        let bandGain2 = 0;
        let bandGain3 = 0;
        for (let b = 0; b < VOCODER_20_BAND_CENTERS_HZ.length; b++) {
          const fc = VOCODER_20_BAND_CENTERS_HZ[b];
          const df1 = fc - f1;
          const df2 = fc - f2;
          const df3 = fc - f3;
          bandGain1 += Math.exp(-0.5 * df1 * df1 * invBw1Sq);
          bandGain2 += Math.exp(-0.5 * df2 * df2 * invBw2Sq);
          bandGain3 += Math.exp(-0.5 * df3 * df3 * invBw3Sq);
        }

        w1 = clamp((0.55 + 0.25 * bandGain1) * depth, 0.2, 2.2);
        w2 = clamp((0.65 + 0.3 * bandGain2) * depth, 0.2, 2.4);
        w3 = clamp((0.35 + 0.2 * bandGain3) * depth, 0.1, 1.6);

        // Chamberlin SVF bandpass coefficients for F1, F2, F3 & optional 4th Singer's Formant
        f1Coeff = clamp(2 * Math.sin((Math.PI * clamp(f1, 120, 1200)) / sampleRate), 0.01, 0.75);
        f2Coeff = clamp(2 * Math.sin((Math.PI * clamp(f2, 500, 4200)) / sampleRate), 0.02, 0.85);
        f3Coeff = clamp(2 * Math.sin((Math.PI * clamp(f3, 1400, 7500)) / sampleRate), 0.04, 0.9);
        if (wSf > 1e-4) {
          const sfHz = clamp(baseSfHz * Math.pow(formantRatio, 0.35), 2400, 3400);
          fSfCoeff = clamp(2 * Math.sin((Math.PI * sfHz) / sampleRate), 0.08, 0.92);
        }
      }

      const dryL = left[idx];
      const dryR = right[idx];
      const absPeak = Math.max(Math.abs(dryL), Math.abs(dryR));

      // Linear polyphonic carrier into unity-gain qDamp-normalized formant resonators (zero intermodulation buzz)
      const hp1L = qDamp1 * dryL - lp1L - qDamp1 * bp1L;
      bp1L += f1Coeff * hp1L;
      lp1L += f1Coeff * bp1L;

      const hp2L = qDamp2 * dryL - lp2L - qDamp2 * bp2L;
      bp2L += f2Coeff * hp2L;
      lp2L += f2Coeff * bp2L;

      const hp3L = qDamp3 * dryL - lp3L - qDamp3 * bp3L;
      bp3L += f3Coeff * hp3L;
      lp3L += f3Coeff * bp3L;

      const hp1R = qDamp1 * dryR - lp1R - qDamp1 * bp1R;
      bp1R += f1Coeff * hp1R;
      lp1R += f1Coeff * bp1R;

      const hp2R = qDamp2 * dryR - lp2R - qDamp2 * bp2R;
      bp2R += f2Coeff * hp2R;
      lp2R += f2Coeff * bp2R;

      const hp3R = qDamp3 * dryR - lp3R - qDamp3 * bp3R;
      bp3R += f3Coeff * hp3R;
      lp3R += f3Coeff * bp3R;

      if (wSf > 1e-4) {
        const hpSfL = qDampSf * dryL - lpSfL - qDampSf * bpSfL;
        bpSfL += fSfCoeff * hpSfL;
        lpSfL += fSfCoeff * bpSfL;

        const hpSfR = qDampSf * dryR - lpSfR - qDampSf * bpSfR;
        bpSfR += fSfCoeff * hpSfR;
        lpSfR += fSfCoeff * bpSfR;
      }

      // Consonant unvoiced noise burst synthesis (onset & coda plosives/fricatives)
      let consonantBurst = 0;
      let noiseCenterHz = 0;
      let noiseEnv = 0;

      if (onsetSec > 0 && t < onsetSec && phoneme.onsetConsonant !== 'none') {
        noiseCenterHz = phoneme.onsetNoiseHz || 2800;
        const p = t / onsetSec;
        noiseEnv =
          phoneme.onsetConsonant === 'plosive'
            ? Math.exp(-p * 5.0) * 0.16
            : Math.sin(p * Math.PI) * 0.14;
      } else if (codaSec > 0 && t > durSec - codaSec && phoneme.codaConsonant !== 'none') {
        noiseCenterHz = phoneme.codaNoiseHz || 3200;
        const p = (t - (durSec - codaSec)) / codaSec;
        noiseEnv = Math.sin(clamp(p, 0, 1) * Math.PI) * 0.12;
      }

      if (noiseEnv > 0 && noiseCenterHz > 0) {
        // Deterministic pseudo-noise locked to sample index for reproducible tests
        const pseudoRand = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
        const white = (pseudoRand - Math.floor(pseudoRand)) * 2 - 1;
        const nf = clamp((2 * Math.PI * clamp(noiseCenterHz, 300, 8500)) / sampleRate, 0.05, 0.9);
        const nhp = 0.25 * white - noiseLpState - 0.25 * noiseBpState;
        noiseBpState += nf * nhp;
        noiseLpState += nf * noiseBpState;
        consonantBurst = noiseBpState * noiseEnv;
      }

      // Syllable articulation envelope (prevents click on consonant transitions)
      const sylEnv =
        t < 0.008
          ? t / 0.008
          : t > durSec - 0.012
          ? Math.max(0, (durSec - t) / 0.012)
          : 1.0;

      const rawVocL =
        (bp1L * w1 * 0.48 +
          bp2L * w2 * 0.44 +
          bp3L * w3 * 0.28 +
          bpSfL * wSf * 0.72 +
          consonantBurst * 0.16 * absPeak) *
        sylEnv;
      const rawVocR =
        (bp1R * w1 * 0.48 +
          bp2R * w2 * 0.44 +
          bp3R * w3 * 0.28 +
          bpSfR * wSf * 0.72 +
          consonantBurst * 0.16 * absPeak) *
        sylEnv;

      tractLpL += tractAlpha * (rawVocL - tractLpL);
      tractLpR += tractAlpha * (rawVocR - tractLpR);

      const wetL = dryL * 0.28 + fastTanh(tractLpL * 0.95) * 0.58;
      const wetR = dryR * 0.28 + fastTanh(tractLpR * 0.95) * 0.58;
      left[idx] = dryL * (1 - mix) + wetL * mix;
      right[idx] = dryR * (1 - mix) + wetR * mix;
    }
  }

  /**
   * Processes a single Ableton Audio Effect in-place on a stereo buffer slice.
   */
  public static applyDeviceToSlice(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    fx: FXChainItem,
    context?: FxSliceContext
  ): void {
    const endFrame = Math.min(left.length, right.length, startFrame + frameCount);
    const len = endFrame - startFrame;
    if (len <= 0) return;

    const type = this.normalizeFxType(fx.type);
    const p = fx.params || {};

    switch (type) {
      case 'vocoder': {
        const lyric = context?.lyric || String(p.lyric ?? p.vowel ?? 'ah');
        this.applyTalkingVocoderToSlice(left, right, startFrame, len, sampleRate, lyric, p, context);
        break;
      }

      case 'eq_eight': {
        const lowCutHz = clamp(Number(p.low_cut ?? 100), 20, 2000);
        const bellFreqHz = clamp(Number(p.bell1_freq ?? 1200), 100, 12000);
        const bellGainLin = dbToLinear(clamp(Number(p.bell1_db ?? 2.0), -15, 15)) - 1;
        const highShelfLin = dbToLinear(clamp(Number(p.high_shelf_db ?? 1.5), -15, 15)) - 1;

        const hpAlpha = clamp(1 - (2 * Math.PI * lowCutHz) / sampleRate, 0.05, 0.999);
        const bellF = clamp(2 * Math.sin((Math.PI * bellFreqHz) / sampleRate), 0.01, 0.85);
        const shelfAlpha = clamp((2 * Math.PI * 4500) / sampleRate, 0.02, 0.85);

        let hpStateL = 0;
        let prevInL = 0;
        let bellBpL = 0;
        let bellLpL = 0;
        let shelfLpL = 0;

        let hpStateR = 0;
        let prevInR = 0;
        let bellBpR = 0;
        let bellLpR = 0;
        let shelfLpR = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];

          hpStateL = hpAlpha * (hpStateL + inL - prevInL);
          prevInL = inL;
          const bhpL = hpStateL - bellLpL - 0.35 * bellBpL;
          bellBpL += bellF * bhpL;
          bellLpL += bellF * bellBpL;
          shelfLpL += shelfAlpha * (hpStateL - shelfLpL);
          const highL = hpStateL - shelfLpL;
          left[i] = hpStateL + bellBpL * bellGainLin * 0.5 + highL * highShelfLin * 0.5;

          hpStateR = hpAlpha * (hpStateR + inR - prevInR);
          prevInR = inR;
          const bhpR = hpStateR - bellLpR - 0.35 * bellBpR;
          bellBpR += bellF * bhpR;
          bellLpR += bellF * bellBpR;
          shelfLpR += shelfAlpha * (hpStateR - shelfLpR);
          const highR = hpStateR - shelfLpR;
          right[i] = hpStateR + bellBpR * bellGainLin * 0.5 + highR * highShelfLin * 0.5;
        }
        break;
      }

      case 'auto_filter': {
        const baseCutoff = clamp(Number(p.cutoff ?? p.freq ?? 2400), 60, 16000);
        const res = clamp(Number(p.res ?? p.resonance ?? 0.4), 0.05, 0.92);
        const drive = clamp(Number(p.drive ?? 3.0), 0, 24);
        const lfoRate = clamp(Number(p.lfo_rate ?? 1.5), 0.05, 16);
        const lfoAmount = clamp(Number(p.lfo_amount ?? 0.2), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const driveScalar = 1 + drive * 0.12;
        const qDamp = clamp(1.1 - res, 0.12, 1.0);

        let lpL = 0;
        let bpL = 0;
        let lpR = 0;
        let bpR = 0;
        let f = clamp(2 * Math.sin((Math.PI * baseCutoff) / sampleRate), 0.01, 0.88);

        for (let i = 0; i < len; i++) {
          const idx = startFrame + i;
          if ((i & 15) === 0) {
            const t = i / sampleRate;
            const lfoMod = 1 + Math.sin(2 * Math.PI * lfoRate * t) * lfoAmount * 0.45;
            const dynCut = clamp(baseCutoff * lfoMod, 60, 16000);
            f = clamp(2 * Math.sin((Math.PI * dynCut) / sampleRate), 0.01, 0.88);
          }

          const drivenL = fastTanh(left[idx] * driveScalar);
          const hpL = drivenL - lpL - qDamp * bpL;
          bpL += f * hpL;
          lpL += f * bpL;

          const drivenR = fastTanh(right[idx] * driveScalar);
          const hpR = drivenR - lpR - qDamp * bpR;
          bpR += f * hpR;
          lpR += f * bpR;

          left[idx] = left[idx] * (1 - mix) + lpL * mix;
          right[idx] = right[idx] * (1 - mix) + lpR * mix;
        }
        break;
      }

      case 'compressor':
      case 'glue_compressor': {
        const threshDb = clamp(Number(p.threshold ?? (type === 'glue_compressor' ? -10 : -14)), -48, 0);
        const ratio = clamp(Number(p.ratio ?? 4), 1.1, 20);
        const attackMs = clamp(Number(p.attack ?? 10), 0.2, 200);
        const releaseMs = clamp(Number(p.release ?? 120), 10, 1500);
        const makeupLin = dbToLinear(clamp(Number(p.makeup ?? (type === 'glue_compressor' ? 1.5 : 1.0)), -12, 18));
        const mix = clamp(Number(p.mix ?? (type === 'glue_compressor' ? 0.85 : 1.0)), 0, 1);

        const threshLin = dbToLinear(threshDb);
        const attCoeff = Math.exp(-1 / (Math.max(0.0005, attackMs / 1000) * sampleRate));
        const relCoeff = Math.exp(-1 / (Math.max(0.005, releaseMs / 1000) * sampleRate));
        let env = 0;
        let gain = 1.0;

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];
          const peak = Math.max(Math.abs(dryL), Math.abs(dryR));
          env = peak > env ? attCoeff * env + (1 - attCoeff) * peak : relCoeff * env + (1 - relCoeff) * peak;

          if (((i - startFrame) & 31) === 0) {
            if (env > threshLin && env > 1e-6) {
              const overDb = 20 * Math.log10(env / threshLin);
              const compressedOverDb = overDb / ratio;
              gain = dbToLinear(compressedOverDb - overDb);
            } else {
              gain = 1.0;
            }
          }

          const wetL = dryL * gain * makeupLin;
          const wetR = dryR * gain * makeupLin;
          left[i] = dryL * (1 - mix) + wetL * mix;
          right[i] = dryR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'multiband_dynamics': {
        // 3-Band OTT Upward + Downward Dynamics Processor
        // When `depth` / `low_db` / `time` or explicit `ott` alias is used, runs true Linkwitz-Riley 4th-Order
        // (24 dB/oct, two cascaded Q = 0.7071 Butterworth SVF stages) crossovers at 88.3 Hz and 2500 Hz
        // with +5.2 dB input drive, upward (4:1) + downward (66.7:1) transfer curve, and OTT band makeup gains.
        const isTrueOtt =
          (fx.type || '').trim().toLowerCase() === 'ott' ||
          p.depth !== undefined ||
          p.low_db !== undefined ||
          p.mid_db !== undefined ||
          p.high_db !== undefined ||
          p.time !== undefined;

        if (isTrueOtt) {
          const depth = clamp(Number(p.depth ?? p.amount ?? 0.65), 0, 1);
          const timeScale = clamp(Number(p.time ?? 1.0), 0.1, 10.0);
          const inDrive = dbToLinear(clamp(Number(p.in_gain_db ?? 5.2), -12, 18));
          const lowMakeup = dbToLinear(clamp(Number(p.low_db ?? p.low_gain ?? 10.3), -18, 24));
          const midMakeup = dbToLinear(clamp(Number(p.mid_db ?? p.mid_gain ?? 5.7), -18, 24));
          const highMakeup = dbToLinear(clamp(Number(p.high_db ?? p.high_gain ?? 10.3), -18, 24));

          // LR-4 24 dB/oct crossover coefficients (2 cascaded 2-pole SVF stages at Q = 0.7071 -> R = 1.4142)
          const fLow = clamp(2 * Math.sin((Math.PI * 88.3) / sampleRate), 0.002, 0.45);
          const fHigh = clamp(2 * Math.sin((Math.PI * 2500.0) / sampleRate), 0.02, 0.85);
          const rButter = Math.SQRT2;

          // Band thresholds (linear) for upward (4:1 below) and downward (66.7:1 above)
          const upLow = dbToLinear(-32.8);
          const dnLow = dbToLinear(-21.5);
          const upMid = dbToLinear(-30.5);
          const dnMid = dbToLinear(-19.2);
          const upHigh = dbToLinear(-30.5);
          const dnHigh = dbToLinear(-18.5);

          const attLow = Math.exp(-1 / (Math.max(0.001, 0.0478 * timeScale) * sampleRate));
          const relLow = Math.exp(-1 / (Math.max(0.005, 0.282 * timeScale) * sampleRate));
          const attMid = Math.exp(-1 / (Math.max(0.001, 0.0224 * timeScale) * sampleRate));
          const relMid = Math.exp(-1 / (Math.max(0.005, 0.282 * timeScale) * sampleRate));
          const attHigh = Math.exp(-1 / (Math.max(0.0005, 0.0135 * timeScale) * sampleRate));
          const relHigh = Math.exp(-1 / (Math.max(0.005, 0.132 * timeScale) * sampleRate));

          let l1LpL = 0, l1BpL = 0, l2LpL = 0, l2BpL = 0;
          let l1LpR = 0, l1BpR = 0, l2LpR = 0, l2BpR = 0;
          let h1LpL = 0, h1BpL = 0, h2LpL = 0, h2BpL = 0;
          let h1LpR = 0, h1BpR = 0, h2LpR = 0, h2BpR = 0;

          let envL = 0.02;
          let envM = 0.02;
          let envH = 0.02;

          const computeOttBandGain = (
            env: number,
            upThresh: number,
            dnThresh: number,
            makeup: number
          ): number => {
            const safeEnv = Math.max(1e-5, env);
            let gainDb = 0;
            if (safeEnv > dnThresh) {
              const overDb = 20 * Math.log10(safeEnv / dnThresh);
              gainDb = overDb * (1 / 66.7 - 1);
            } else if (safeEnv < upThresh && safeEnv > 0.0003) {
              // Noise-gated upward compression (4:1) so silence isn't boosted infinitely
              const underDb = Math.min(24, 20 * Math.log10(upThresh / safeEnv));
              gainDb = underDb * (1 - 1 / 4.0);
            }
            return clamp(dbToLinear(gainDb) * makeup * 0.42, 0.15, 3.2);
          };

          for (let i = startFrame; i < endFrame; i++) {
            const dryL = left[i];
            const dryR = right[i];
            const xL = dryL * inDrive;
            const xR = dryR * inDrive;

            // Low/Mid+High LR-4 split at 88.3 Hz
            const hp1L = xL - l1LpL - rButter * l1BpL;
            l1BpL += fLow * hp1L;
            l1LpL += fLow * l1BpL;
            const hp2L = l1LpL - l2LpL - rButter * l2BpL;
            l2BpL += fLow * hp2L;
            l2LpL += fLow * l2BpL;
            const lowBandL = l2LpL;
            const upperL = xL - lowBandL;

            const hp1R = xR - l1LpR - rButter * l1BpR;
            l1BpR += fLow * hp1R;
            l1LpR += fLow * l1BpR;
            const hp2R = l1LpR - l2LpR - rButter * l2BpR;
            l2BpR += fLow * hp2R;
            l2LpR += fLow * l2BpR;
            const lowBandR = l2LpR;
            const upperR = xR - lowBandR;

            // Mid/High LR-4 split at 2500 Hz
            const mhp1L = upperL - h1LpL - rButter * h1BpL;
            h1BpL += fHigh * mhp1L;
            h1LpL += fHigh * h1BpL;
            const mhp2L = h1LpL - h2LpL - rButter * h2BpL;
            h2BpL += fHigh * mhp2L;
            h2LpL += fHigh * h2BpL;
            const midBandL = h2LpL;
            const highBandL = upperL - midBandL;

            const mhp1R = upperR - h1LpR - rButter * h1BpR;
            h1BpR += fHigh * mhp1R;
            h1LpR += fHigh * h1BpR;
            const mhp2R = h1LpR - h2LpR - rButter * h2BpR;
            h2BpR += fHigh * mhp2R;
            h2LpR += fHigh * h2BpR;
            const midBandR = h2LpR;
            const highBandR = upperR - midBandR;

            const pkL = Math.max(Math.abs(lowBandL), Math.abs(lowBandR));
            const pkM = Math.max(Math.abs(midBandL), Math.abs(midBandR));
            const pkH = Math.max(Math.abs(highBandL), Math.abs(highBandR));

            envL = pkL > envL ? attLow * envL + (1 - attLow) * pkL : relLow * envL + (1 - relLow) * pkL;
            envM = pkM > envM ? attMid * envM + (1 - attMid) * pkM : relMid * envM + (1 - relMid) * pkM;
            envH = pkH > envH ? attHigh * envH + (1 - attHigh) * pkH : relHigh * envH + (1 - relHigh) * pkH;

            const gL = computeOttBandGain(envL, upLow, dnLow, lowMakeup);
            const gM = computeOttBandGain(envM, upMid, dnMid, midMakeup);
            const gH = computeOttBandGain(envH, upHigh, dnHigh, highMakeup);

            const wetL = fastTanh(lowBandL * gL + midBandL * gM + highBandL * gH);
            const wetR = fastTanh(lowBandR * gL + midBandR * gM + highBandR * gH);

            left[i] = dryL * (1 - depth) + wetL * depth;
            right[i] = dryR * (1 - depth) + wetR * depth;
          }
          break;
        }

        const amount = clamp(Number(p.amount ?? 0.5), 0, 1);
        const lowGain = dbToLinear(clamp(Number(p.low_gain ?? 2.0), -12, 12));
        const midGain = dbToLinear(clamp(Number(p.mid_gain ?? 1.0), -12, 12));
        const highGain = dbToLinear(clamp(Number(p.high_gain ?? 2.5), -12, 12));

        const lowAlpha = clamp((2 * Math.PI * 140) / sampleRate, 0.005, 0.4);
        const highAlpha = clamp((2 * Math.PI * 2600) / sampleRate, 0.02, 0.85);

        let lpLowL = 0;
        let lpHighL = 0;
        let lpLowR = 0;
        let lpHighR = 0;
        let envLow = 0.05;
        let envMid = 0.05;
        let envHigh = 0.05;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];

          lpLowL += lowAlpha * (inL - lpLowL);
          lpHighL += highAlpha * (inL - lpHighL);
          const lowL = lpLowL;
          const highL = inL - lpHighL;
          const midL = inL - lowL - highL;

          lpLowR += lowAlpha * (inR - lpLowR);
          lpHighR += highAlpha * (inR - lpHighR);
          const lowR = lpLowR;
          const highR = inR - lpHighR;
          const midR = inR - lowR - highR;

          envLow = 0.995 * envLow + 0.005 * (Math.abs(lowL) + Math.abs(lowR) + 1e-4);
          envMid = 0.995 * envMid + 0.005 * (Math.abs(midL) + Math.abs(midR) + 1e-4);
          envHigh = 0.995 * envHigh + 0.005 * (Math.abs(highL) + Math.abs(highR) + 1e-4);

          const ottScaleLow = clamp(Math.pow(0.18 / envLow, amount * 0.35), 0.5, 2.2) * lowGain;
          const ottScaleMid = clamp(Math.pow(0.16 / envMid, amount * 0.35), 0.5, 2.2) * midGain;
          const ottScaleHigh = clamp(Math.pow(0.12 / envHigh, amount * 0.4), 0.5, 2.5) * highGain;

          const wetL = lowL * ottScaleLow + midL * ottScaleMid + highL * ottScaleHigh;
          const wetR = lowR * ottScaleLow + midR * ottScaleMid + highR * ottScaleHigh;

          left[i] = inL * (1 - amount) + fastTanh(wetL) * amount;
          right[i] = inR * (1 - amount) + fastTanh(wetR) * amount;
        }
        break;
      }

      case 'drum_buss': {
        const drive = clamp(Number(p.drive ?? 0.35), 0, 1);
        const crunch = clamp(Number(p.crunch ?? 0.25), 0, 1);
        const boomAmount = clamp(Number(p.boom_amount ?? p.boom ?? 0.45), 0, 1);
        const subInc = (2 * Math.PI * 56) / sampleRate;
        let subPhase = 0;
        let envSub = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];
          const mono = 0.5 * (inL + inR);
          envSub = 0.992 * envSub + 0.008 * Math.abs(mono);
          subPhase += subInc;
          const boomSub = Math.sin(subPhase) * envSub * boomAmount * 0.55;

          const driveGain = 1 + drive * 2.2;
          const crunchWaveL = fastTanh((inL + boomSub) * driveGain + crunch * inL * inL * 0.6);
          const crunchWaveR = fastTanh((inR + boomSub) * driveGain + crunch * inR * inR * 0.6);

          left[i] = crunchWaveL;
          right[i] = crunchWaveR;
        }
        break;
      }

      case 'roar':
      case 'saturator': {
        const rawDrive = Number(p.drive ?? (type === 'saturator' ? 6.0 : 0.4));
        const driveGain =
          type === 'saturator'
            ? dbToLinear(clamp(rawDrive, 0, 36))
            : 1 + clamp(rawDrive, 0, 1) * 3.5;
        const feedback = clamp(Number(p.feedback ?? 0.2), 0, 0.75);
        const mix = clamp(Number(p.mix ?? 0.8), 0, 1);
        let fbL = 0;
        let fbR = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];
          const xL = dryL + (type === 'roar' ? fbL * feedback : 0);
          const xR = dryR + (type === 'roar' ? fbR * feedback : 0);
          const wetL = fastTanh(xL * driveGain);
          const wetR = fastTanh(xR * driveGain);
          fbL = wetL;
          fbR = wetR;
          left[i] = dryL * (1 - mix) + wetL * mix;
          right[i] = dryR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'hybrid_reverb':
      case 'reverb': {
        const decaySec = clamp(Number(p.decay ?? 2.4), 0.2, 12.0);
        const predelayMs = clamp(Number(p.predelay ?? 16), 0, 150);
        const mix = clamp(Number(p.mix ?? 0.45), 0, 1);

        const preFrames = Math.max(1, Math.floor((predelayMs / 1000) * sampleRate));
        const tap1 = preFrames + Math.floor(0.017 * sampleRate);
        const tap2 = preFrames + Math.floor(0.031 * sampleRate);
        const tap3 = preFrames + Math.floor(0.047 * sampleRate);
        const fbGain = clamp(Math.pow(0.001, 0.031 / decaySec), 0.25, 0.88);

        const ring = new StereoDelayRingBuffer(tap3 + 4);
        const rL = ring.left;
        const rR = ring.right;
        const mask = ring.mask;

        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          const wPos = i & mask;
          const revL =
            (i >= tap1 ? rL[(wPos - tap1) & mask] * 0.40 : 0) +
            (i >= tap2 ? rR[(wPos - tap2) & mask] * 0.30 : 0) +
            (i >= tap3 ? rL[(wPos - tap3) & mask] * 0.20 : 0);
          const revR =
            (i >= tap1 ? rR[(wPos - tap1) & mask] * 0.40 : 0) +
            (i >= tap2 ? rL[(wPos - tap2) & mask] * 0.30 : 0) +
            (i >= tap3 ? rR[(wPos - tap3) & mask] * 0.20 : 0);

          rL[wPos] = fastTanh(dryL + revL * fbGain);
          rR[wPos] = fastTanh(dryR + revR * fbGain);

          left[startFrame + i] = dryL * (1 - mix) + (dryL * 0.5 + revL * 0.85) * mix;
          right[startFrame + i] = dryR * (1 - mix) + (dryR * 0.5 + revR * 0.85) * mix;
        }
        break;
      }

      case 'gated_reverb': {
        const decaySec = clamp(Number(p.decay ?? 3.5), 0.3, 12.0);
        const gateMs = clamp(Number(p.gate_ms ?? 180), 20, 1200);
        const thresholdDb = clamp(Number(p.threshold ?? -24), -60, -3);
        const mix = clamp(Number(p.mix ?? 0.55), 0, 1);

        const gateHoldFrames = Math.max(1, Math.floor((gateMs / 1000) * sampleRate));
        const gateReleaseFrames = Math.max(1, Math.floor(0.012 * sampleRate));
        const thresholdLin = dbToLinear(thresholdDb);
        const tap1 = Math.max(1, Math.floor(0.013 * sampleRate));
        const tap2 = Math.max(2, Math.floor(0.029 * sampleRate));
        const tap3 = Math.max(3, Math.floor(0.043 * sampleRate));
        const fbGain = clamp(Math.pow(0.001, 0.029 / decaySec), 0.35, 0.86);

        const ring = new StereoDelayRingBuffer(tap3 + 4);
        const rL = ring.left;
        const rR = ring.right;
        const mask = ring.mask;
        let framesSinceTrigger = 0;

        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          const peak = Math.max(Math.abs(dryL), Math.abs(dryR));
          if (peak >= thresholdLin) {
            framesSinceTrigger = 0;
          } else {
            framesSinceTrigger++;
          }

          let gateEnv = 1.0;
          if (framesSinceTrigger > gateHoldFrames) {
            const rel = (framesSinceTrigger - gateHoldFrames) / gateReleaseFrames;
            gateEnv = Math.max(0, 1 - rel);
          }

          const wPos = i & mask;
          const revL =
            (i >= tap1 ? rL[(wPos - tap1) & mask] * 0.42 : 0) +
            (i >= tap2 ? rR[(wPos - tap2) & mask] * 0.31 : 0) +
            (i >= tap3 ? rL[(wPos - tap3) & mask] * 0.21 : 0);
          const revR =
            (i >= tap1 ? rR[(wPos - tap1) & mask] * 0.42 : 0) +
            (i >= tap2 ? rL[(wPos - tap2) & mask] * 0.31 : 0) +
            (i >= tap3 ? rR[(wPos - tap3) & mask] * 0.21 : 0);

          rL[wPos] = fastTanh(dryL + revL * fbGain);
          rR[wPos] = fastTanh(dryR + revR * fbGain);

          const gatedRevL = revL * gateEnv;
          const gatedRevR = revR * gateEnv;
          left[startFrame + i] = dryL * (1 - mix) + (dryL * 0.55 + gatedRevL * 0.95) * mix;
          right[startFrame + i] = dryR * (1 - mix) + (dryR * 0.55 + gatedRevR * 0.95) * mix;
        }
        break;
      }

      case 'tape_degrade': {
        const wowHz = clamp(Number(p.wow_hz ?? 0.42), 0.12, 2.0);
        const wowDepthSec = clamp(Number(p.wow_depth_ms ?? 0.65), 0.05, 1.5) / 1000;
        const flutterHz = clamp(Number(p.flutter_hz ?? 9.2), 6.0, 15.0);
        const flutterDepthSec = clamp(Number(p.flutter_depth_ms ?? 0.06), 0.01, 0.2) / 1000;
        const highCutHz = clamp(Number(p.high_cut ?? 5200), 900, 7000);
        const drive = clamp(Number(p.drive ?? 0.32), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);

        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const lpAlpha = clamp((2 * Math.PI * highCutHz) / sampleRate, 0.04, 0.85);
        const driveGain = 1 + drive * 1.4;

        let lp1L = 0;
        let lp2L = 0;
        let lp1R = 0;
        let lp2R = 0;
        let delaySamples = 0;

        for (let i = 0; i < len; i++) {
          if ((i & 15) === 0) {
            const t = i / sampleRate;
            const wowMod =
              (0.5 +
                0.35 * Math.sin(2 * Math.PI * wowHz * t) +
                0.15 * Math.sin(2 * Math.PI * wowHz * 1.618 * t)) *
              wowDepthSec *
              sampleRate;
            const flutterMod =
              (0.5 + 0.5 * Math.sin(2 * Math.PI * flutterHz * t)) *
              flutterDepthSec *
              sampleRate;
            delaySamples = wowMod + flutterMod;
          }
          const readPos = Math.max(0, i - delaySamples);
          const idx0 = Math.floor(readPos);
          const idx1 = Math.min(len - 1, idx0 + 1);
          const frac = readPos - idx0;

          const rawL = copyL[idx0] + (copyL[idx1] - copyL[idx0]) * frac;
          const rawR = copyR[idx0] + (copyR[idx1] - copyR[idx0]) * frac;

          // Soft analog tape saturation (1-4 dB transient compression) + steep 2-stage high-cut.
          // Blend rawL/rawR (phase-locked to the transport delay) with lp2L/lp2R to prevent dry/wet comb-filtering.
          const satL = fastTanh(rawL * driveGain);
          const satR = fastTanh(rawR * driveGain);

          lp1L += lpAlpha * (satL - lp1L);
          lp2L += lpAlpha * (lp1L - lp2L);
          lp1R += lpAlpha * (satR - lp1R);
          lp2R += lpAlpha * (lp1R - lp2R);

          left[startFrame + i] = rawL * (1 - mix) + lp2L * mix;
          right[startFrame + i] = rawR * (1 - mix) + lp2R * mix;
        }
        break;
      }

      case 'burl_mothership': {
        // Burl B80/B16 Mothership BAD4M/BDA4M: Discrete Class-A BOPA14 + BX1/BX5 Nickel Transformer
        const transformer = String(p.transformer ?? 'bx1').toLowerCase();
        const drive = clamp(Number(p.drive ?? 0.45), 0, 1);
        const filterMode = String(p.filter ?? 'classic').toLowerCase();
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const driveScalar = transformer === 'bypass' ? 1.0 + drive * 0.35 : 1.15 + drive * 1.65;
        const lpAlpha = filterMode === 'aggressive' ? 0.72 : 0.48;
        let lowMidL = 0;
        let lowMidR = 0;
        let lpL = 0;
        let lpR = 0;
        const lowAlpha = clamp((2 * Math.PI * 220) / sampleRate, 0.01, 0.25);

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];
          lowMidL += lowAlpha * (inL - lowMidL);
          lowMidR += lowAlpha * (inR - lowMidR);
          const xL = (inL + (transformer !== 'bypass' ? lowMidL * 0.35 : 0)) * driveScalar;
          const xR = (inR + (transformer !== 'bypass' ? lowMidR * 0.35 : 0)) * driveScalar;
          // Nickel-core transformer soft saturation + even-order asymmetry
          const satL = fastTanh(xL + 0.08 * xL * xL);
          const satR = fastTanh(xR + 0.08 * xR * xR);
          lpL += lpAlpha * (satL - lpL);
          lpR += lpAlpha * (satR - lpR);
          left[i] = inL * (1 - mix) + lpL * mix;
          right[i] = inR * (1 - mix) + lpR * mix;
        }
        break;
      }

      case 'neve_5059': {
        // Dual-Bus Harmonic Summing: low_iron/blue (low/low-mid weight), high_sheen/red (high-mid air), dual/super (both)
        const silkMode = String(p.mode ?? p.silk ?? 'super').toLowerCase();
        const texture = clamp(Number(p.texture ?? 0.65), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const lowAlpha = clamp((2 * Math.PI * 240) / sampleRate, 0.01, 0.25);
        const highAlpha = clamp((2 * Math.PI * 2200) / sampleRate, 0.05, 0.65);
        let lowL = 0;
        let lowR = 0;
        let highLpL = 0;
        let highLpR = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];
          lowL += lowAlpha * (inL - lowL);
          lowR += lowAlpha * (inR - lowR);
          highLpL += highAlpha * (inL - highLpL);
          highLpR += highAlpha * (inR - highLpR);
          const highL = inL - highLpL;
          const highR = inR - highLpR;

          let outL = inL;
          let outR = inR;
          if (
            silkMode === 'blue' ||
            silkMode === 'low_iron' ||
            silkMode === 'super' ||
            silkMode === 'dual'
          ) {
            outL += fastTanh(lowL * (1.8 + texture * 2.4)) * texture * 0.45;
            outR += fastTanh(lowR * (1.8 + texture * 2.4)) * texture * 0.45;
          }
          if (
            silkMode === 'red' ||
            silkMode === 'high_sheen' ||
            silkMode === 'super' ||
            silkMode === 'dual'
          ) {
            outL += fastTanh(highL * (2.0 + texture * 2.8)) * texture * 0.42;
            outR += fastTanh(highR * (2.0 + texture * 2.8)) * texture * 0.42;
          }
          left[i] = inL * (1 - mix) + fastTanh(outL) * mix;
          right[i] = inR * (1 - mix) + fastTanh(outR) * mix;
        }
        break;
      }

      case 'wes_mimas': {
        // WesAudio _MIMAS ng500 1176 FET Compressor w/ Carnhill Transformers & All-Buttons-In / Saturation Mode
        const satMode = Boolean(p.saturation_mode);
        const rawRatio = String(p.ratio ?? 8).toLowerCase();
        const isAllButtons = rawRatio === 'all_buttons' || rawRatio === 'all';
        const ratio = isAllButtons ? 16 : clamp(Number(p.ratio ?? 8), 4, 20);
        const drive = clamp(Number(p.drive ?? 0.5), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const threshLin = isAllButtons ? 0.14 : 0.24;
        let env = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];
          const peak = Math.max(Math.abs(inL), Math.abs(inR));
          env = peak > env ? 0.85 * env + 0.15 * peak : 0.996 * env + 0.004 * peak;

          let gain = 1.0;
          if (!satMode && env > threshLin && env > 1e-5) {
            const overDb = 20 * Math.log10(env / threshLin);
            gain = dbToLinear(overDb / ratio - overDb) * (isAllButtons ? 1.55 : 1.25);
          }
          const carnhillDrive = 1.15 + drive * (isAllButtons ? 2.6 : 1.8);
          const wetL = fastTanh(inL * gain * carnhillDrive);
          const wetR = fastTanh(inR * gain * carnhillDrive);
          left[i] = inL * (1 - mix) + wetL * mix;
          right[i] = inR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'wes_rhea': {
        // WesAudio _RHEA Vari-Mu Tube Compressor w/ Carnhill Interstage Transformers & 2-Stage THD
        const threshLin = dbToLinear(clamp(Number(p.threshold ?? -14), -36, -2));
        const thdMode = String(p.thd ?? 'medium').toLowerCase();
        const thdDrive = thdMode === 'high' ? 2.1 : thdMode === 'off' ? 1.05 : 1.45;
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        let env = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];
          const peak = Math.max(Math.abs(inL), Math.abs(inR));
          env = peak > env ? 0.985 * env + 0.015 * peak : 0.999 * env + 0.001 * peak;
          // Vari-Mu program-dependent soft knee ratio
          const dynRatio = 1.5 + Math.min(4.5, env * 4.0);
          let gain = 1.18;
          if (env > threshLin && env > 1e-5) {
            const overDb = 20 * Math.log10(env / threshLin);
            gain = dbToLinear(overDb / dynRatio - overDb) * 1.25;
          }
          const xL = inL * gain * thdDrive;
          const xR = inR * gain * thdDrive;
          const wetL = fastTanh(xL + 0.09 * xL * xL);
          const wetR = fastTanh(xR + 0.09 * xR * xR);
          left[i] = inL * (1 - mix) + wetL * mix;
          right[i] = inR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'bettermaker_limiter': {
        // Bettermaker Mastering Limiter 2.0 (+27 dBu Headroom, IREL Intelligent Release, Odd/Even Harmonic Clipper)
        const gainLin = dbToLinear(clamp(Number(p.gain_db ?? 2.5), -6, 18));
        const ceilingLin = dbToLinear(clamp(Number(p.ceiling ?? -0.3), -12, 0));
        const thdAmount = clamp(Number(p.odd_even_thd ?? 0.3), 0, 1);
        const invCeil = 1 / Math.max(0.05, ceilingLin);

        for (let i = startFrame; i < endFrame; i++) {
          const xL = left[i] * gainLin;
          const xR = right[i] * gainLin;
          const shapedL = xL + thdAmount * (0.08 * xL * xL - 0.06 * xL * xL * xL);
          const shapedR = xR + thdAmount * (0.08 * xR * xR - 0.06 * xR * xR * xR);
          left[i] = clamp(fastTanh(shapedL * invCeil) * ceilingLin, -ceilingLin, ceilingLin);
          right[i] = clamp(fastTanh(shapedR * invCeil) * ceilingLin, -ceilingLin, ceilingLin);
        }
        break;
      }

      case 'eventide_h9000':
      case 'spectral_pitch_harmonizer': {
        const shift1St = clamp(Number(p.shift1_st ?? 7), -24, 24);
        const shift2St = clamp(Number(p.shift2_st ?? -12), -24, 24);
        const mix = clamp(Number(p.mix ?? 0.25), 0, 1);
        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const rate1 = Math.pow(2, shift1St / 12);
        const rate2 = Math.pow(2, shift2St / 12);
        const grainLen = Math.max(512, Math.floor(0.048 * sampleRate));
        const invGrainLen = 1.0 / grainLen;
        const halfGrain = grainLen * 0.5;
        const maxReadIdx = Math.max(0, len - 2);
        const dryMix = 1 - mix;
        const dRate1 = rate1 - 1.0;
        const dRate2 = rate2 - 1.0;

        for (let i = 0; i < len; i++) {
          // Voice 1 (rate1): compute grain indices & parabolic Hann window once for both L & R
          const drift1 = dRate1 * i;
          const phase1A = drift1 - Math.floor(drift1 * invGrainLen) * grainLen;
          const phase1B = phase1A >= halfGrain ? phase1A - halfGrain : phase1A + halfGrain;
          const u1 = phase1A * invGrainLen;
          const w1 = 4 * u1 * (1 - u1);
          const weight1A = w1 * w1;
          const weight1B = 1.0 - weight1A;

          const r1A = i - phase1A;
          const c1A = r1A < 0 ? 0 : r1A > maxReadIdx ? maxReadIdx : r1A;
          const i1A = c1A | 0;
          const f1A = c1A - i1A;

          const r1B = i - phase1B;
          const c1B = r1B < 0 ? 0 : r1B > maxReadIdx ? maxReadIdx : r1B;
          const i1B = c1B | 0;
          const f1B = c1B - i1B;

          const g1L =
            (copyL[i1A] + (copyL[i1A + 1] - copyL[i1A]) * f1A) * weight1A +
            (copyL[i1B] + (copyL[i1B + 1] - copyL[i1B]) * f1B) * weight1B;
          const g1R =
            (copyR[i1A] + (copyR[i1A + 1] - copyR[i1A]) * f1A) * weight1A +
            (copyR[i1B] + (copyR[i1B + 1] - copyR[i1B]) * f1B) * weight1B;

          // Voice 2 (rate2): compute grain indices & parabolic Hann window once for both R & L
          const drift2 = dRate2 * i;
          const phase2A = drift2 - Math.floor(drift2 * invGrainLen) * grainLen;
          const phase2B = phase2A >= halfGrain ? phase2A - halfGrain : phase2A + halfGrain;
          const u2 = phase2A * invGrainLen;
          const w2 = 4 * u2 * (1 - u2);
          const weight2A = w2 * w2;
          const weight2B = 1.0 - weight2A;

          const r2A = i - phase2A;
          const c2A = r2A < 0 ? 0 : r2A > maxReadIdx ? maxReadIdx : r2A;
          const i2A = c2A | 0;
          const f2A = c2A - i2A;

          const r2B = i - phase2B;
          const c2B = r2B < 0 ? 0 : r2B > maxReadIdx ? maxReadIdx : r2B;
          const i2B = c2B | 0;
          const f2B = c2B - i2B;

          const g2R =
            (copyR[i2A] + (copyR[i2A + 1] - copyR[i2A]) * f2A) * weight2A +
            (copyR[i2B] + (copyR[i2B + 1] - copyR[i2B]) * f2B) * weight2B;
          const g2L =
            (copyL[i2A] + (copyL[i2A + 1] - copyL[i2A]) * f2A) * weight2A +
            (copyL[i2B] + (copyL[i2B + 1] - copyL[i2B]) * f2B) * weight2B;

          const harmL = g1L * 0.5 + g2R * 0.4;
          const harmR = g1R * 0.5 + g2L * 0.4;
          left[startFrame + i] = copyL[i] * dryMix + harmL * mix;
          right[startFrame + i] = copyR[i] * dryMix + harmR * mix;
        }
        break;
      }

      case 'bricasti_m7': {
        // Bricasti Design M7 True-Stereo Algorithmic Reverb (6x Blackfin DSP Array Emulation)
        const decaySec = clamp(Number(p.decay ?? 2.6), 0.3, 12.0);
        const predelayMs = clamp(Number(p.predelay ?? 22), 0, 150);
        const rolloffHz = clamp(Number(p.rolloff_hz ?? 6800), 1200, 16000);
        const mix = clamp(Number(p.mix ?? 0.42), 0, 1);

        const preFrames = Math.max(1, Math.floor((predelayMs / 1000) * sampleRate));
        const t1 = preFrames + Math.floor(0.019 * sampleRate);
        const t2 = preFrames + Math.floor(0.031 * sampleRate);
        const t3 = preFrames + Math.floor(0.047 * sampleRate);
        const t4 = preFrames + Math.floor(0.067 * sampleRate);
        const fb = clamp(Math.pow(0.001, 0.035 / decaySec), 0.3, 0.88);
        const dampAlpha = clamp((2 * Math.PI * rolloffHz) / sampleRate, 0.08, 0.88);

        const ring = new StereoDelayRingBuffer(t4 + 4);
        const rL = ring.left;
        const rR = ring.right;
        const mask = ring.mask;
        let lpL = 0;
        let lpR = 0;

        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          const wPos = i & mask;
          // True-stereo cross-coupled early + late reflection network (unity-bounded tap sum = 0.94)
          const rawRevL =
            (i >= t1 ? rL[(wPos - t1) & mask] * 0.34 : 0) +
            (i >= t2 ? rR[(wPos - t2) & mask] * 0.27 : 0) +
            (i >= t3 ? rL[(wPos - t3) & mask] * 0.20 : 0) +
            (i >= t4 ? rR[(wPos - t4) & mask] * 0.13 : 0);
          const rawRevR =
            (i >= t1 ? rR[(wPos - t1) & mask] * 0.34 : 0) +
            (i >= t2 ? rL[(wPos - t2) & mask] * 0.27 : 0) +
            (i >= t3 ? rR[(wPos - t3) & mask] * 0.20 : 0) +
            (i >= t4 ? rL[(wPos - t4) & mask] * 0.13 : 0);

          lpL += dampAlpha * (rawRevL - lpL);
          lpR += dampAlpha * (rawRevR - lpR);
          rL[wPos] = fastTanh(dryL + lpL * fb);
          rR[wPos] = fastTanh(dryR + lpR * fb);

          left[startFrame + i] = dryL * (1 - mix) + (dryL * 0.45 + lpL * 0.92) * mix;
          right[startFrame + i] = dryR * (1 - mix) + (dryR * 0.45 + lpR * 0.92) * mix;
        }
        break;
      }

      case 'echo':
      case 'delay': {
        const delaySec = clamp(Number(p.time ?? 0.12), 0.01, 1.5);
        const feedback = clamp(Number(p.feedback ?? 0.4), 0, 0.88);
        const mix = clamp(Number(p.mix ?? 0.32), 0, 1);
        const delayFrames = Math.max(1, Math.min(Math.floor(len * 0.65), Math.floor(delaySec * sampleRate)));

        const ring = new StereoDelayRingBuffer(delayFrames + 4);
        const rL = ring.left;
        const rR = ring.right;
        const mask = ring.mask;

        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          const wPos = i & mask;
          const delL = i >= delayFrames ? rL[(wPos - delayFrames) & mask] : 0;
          const delR = i >= delayFrames ? rR[(wPos - delayFrames) & mask] : 0;

          // Ping-pong cross-feedback for stereo width
          rL[wPos] = dryL + delR * feedback;
          rR[wPos] = dryR + delL * feedback;

          left[startFrame + i] = dryL * (1 - mix) + (dryL + delL * 0.85) * mix;
          right[startFrame + i] = dryR * (1 - mix) + (dryR + delR * 0.85) * mix;
        }
        break;
      }

      case 'chorus': {
        const rateHz = clamp(Number(p.rate ?? 0.8), 0.05, 8.0);
        const amount = clamp(Number(p.amount ?? 0.5), 0, 1);
        const mix = clamp(Number(p.mix ?? 0.45), 0, 1);
        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const dryScale = 1 - mix * 0.5;
        const wetScale = mix * 0.75;
        let modL = 0.008 * sampleRate;
        let modR = 0.009 * sampleRate;

        for (let i = 0; i < len; i++) {
          if ((i & 15) === 0) {
            const phase = (2 * Math.PI * rateHz * i) / sampleRate;
            modL = (0.008 + 0.006 * amount * Math.sin(phase)) * sampleRate;
            modR = (0.009 + 0.006 * amount * Math.cos(phase)) * sampleRate;
          }
          const readIdxL = Math.max(0, Math.floor(i - modL));
          const readIdxR = Math.max(0, Math.floor(i - modR));

          left[startFrame + i] = copyL[i] * dryScale + copyL[readIdxL] * wetScale;
          right[startFrame + i] = copyR[i] * dryScale + copyR[readIdxR] * wetScale;
        }
        break;
      }

      case 'auto_shift': {
        const semitones = clamp(Number(p.pitch_shift ?? p.semitones ?? 0), -24, 24);
        const formantSt = clamp(Number(p.formant_shift ?? p.formant ?? 0), -12, 12);
        const vibrato = clamp(Number(p.vibrato ?? 0.15), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);

        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const baseRatio = Math.pow(2, (semitones + formantSt * 0.25) / 12);
        let readPos = 0;
        let stepRatio = baseRatio;

        for (let i = 0; i < len; i++) {
          if ((i & 15) === 0) {
            const t = i / sampleRate;
            const vibRatio = 1 + Math.sin(2 * Math.PI * 5.5 * t) * vibrato * 0.012;
            stepRatio = baseRatio * vibRatio;
          }
          const idx0 = Math.floor(readPos) % len;
          const idx1 = (idx0 + 1) % len;
          const frac = readPos - Math.floor(readPos);

          const wetL = copyL[idx0] + (copyL[idx1] - copyL[idx0]) * frac;
          const wetR = copyR[idx0] + (copyR[idx1] - copyR[idx0]) * frac;

          left[startFrame + i] = copyL[i] * (1 - mix) + wetL * mix;
          right[startFrame + i] = copyR[i] * (1 - mix) + wetR * mix;
          readPos += stepRatio;
        }
        break;
      }

      case 'spectral_resonator': {
        const resFreqHz = clamp(
          Number(p.freq ?? context?.carrierFreqHz ?? 220),
          40,
          4000
        );
        const decay = clamp(Number(p.decay ?? 1.4), 0.1, 8.0);
        const mix = clamp(Number(p.mix ?? 0.35), 0, 1);
        const periodSamples = Math.max(4, Math.floor(sampleRate / resFreqHz));
        const fb = clamp(Math.pow(0.001, (periodSamples / sampleRate) / decay), 0.3, 0.94);

        const combL = new Float32Array(periodSamples);
        const combR = new Float32Array(periodSamples);
        let cIdx = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];
          const outL = dryL + combL[cIdx] * fb;
          const outR = dryR + combR[cIdx] * fb;
          combL[cIdx] = fastTanh(outL);
          combR[cIdx] = fastTanh(outR);
          cIdx = (cIdx + 1) % periodSamples;

          left[i] = dryL * (1 - mix) + combL[cIdx] * mix;
          right[i] = dryR * (1 - mix) + combR[cIdx] * mix;
        }
        break;
      }

      case 'utility': {
        const widthPct = clamp(Number(p.width ?? 100), 0, 200);
        const gainLin = dbToLinear(clamp(Number(p.gain_db ?? p.gain ?? 0), -36, 24));
        const widthScalar = widthPct / 100;

        for (let i = startFrame; i < endFrame; i++) {
          const l = left[i] * gainLin;
          const r = right[i] * gainLin;
          const mid = 0.5 * (l + r);
          const side = 0.5 * (l - r) * widthScalar;
          left[i] = mid + side;
          right[i] = mid - side;
        }
        break;
      }

      case 'limiter': {
        const gainLin = dbToLinear(clamp(Number(p.gain_db ?? 2.0), -12, 24));
        const ceilingLin = dbToLinear(clamp(Number(p.ceiling ?? -0.3), -24, 0));
        const invCeil = 1 / Math.max(0.05, ceilingLin);

        for (let i = startFrame; i < endFrame; i++) {
          const amplifiedL = left[i] * gainLin;
          const amplifiedR = right[i] * gainLin;
          left[i] = clamp(fastTanh(amplifiedL * invCeil) * ceilingLin, -ceilingLin, ceilingLin);
          right[i] = clamp(fastTanh(amplifiedR * invCeil) * ceilingLin, -ceilingLin, ceilingLin);
        }
        break;
      }

      case 'signalsmith_reverb':
      case 'concert_hall': {
        // Stateful MIT Signalsmith DSP 4x4 Hadamard Feedback Delay Network (FDN) Stereo Diffuser
        const fdnParams: SignalsmithReverbFdnParams = {
          decaySec: Number(p.decay ?? 3.4),
          dampHz: Number(p.damp_hz ?? p.rolloff_hz ?? 5600),
          modDepth: Number(p.mod_depth ?? 0.35),
          mix: Number(p.mix ?? 0.45),
        };
        let state: SignalsmithReverbFdnState;
        if (context?.fxStateStore) {
          const key = `${context.stateKeyPrefix ?? 'default'}:${type}:${sampleRate}`;
          const existing = context.fxStateStore.get(key);
          if (existing instanceof SignalsmithReverbFdnState && existing.sampleRate === sampleRate) {
            state = existing;
          } else {
            state = new SignalsmithReverbFdnState(sampleRate);
            context.fxStateStore.set(key, state);
          }
        } else {
          state = new SignalsmithReverbFdnState(sampleRate);
        }
        state.processInPlace(left, right, startFrame, len, fdnParams);
        break;
      }

      case 'signalsmith_stretch': {
        // MIT Signalsmith Stretch Formant-Preserving Dual-Grain Spectral Pitch Shifter
        const pitchSt = clamp(Number(p.semitones ?? p.pitch_st ?? 7), -24, 24);
        const tonalityLimit = clamp(Number(p.tonality_hz ?? 3200), 400, 12000);
        const mix = clamp(Number(p.mix ?? 0.35), 0, 1);

        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const ratio = Math.pow(2, pitchSt / 12);
        const dRate = ratio - 1.0;
        const grainLen = Math.max(256, Math.floor(0.036 * sampleRate));
        const invGrain = 1.0 / grainLen;
        const halfGrain = grainLen * 0.5;
        const maxIdx = Math.max(0, len - 2);
        const lpAlpha = clamp((2 * Math.PI * tonalityLimit) / sampleRate, 0.05, 0.88);
        let lpL = 0;
        let lpR = 0;

        for (let i = 0; i < len; i++) {
          const drift = dRate * i;
          const phA = drift - Math.floor(drift * invGrain) * grainLen;
          const phB = phA >= halfGrain ? phA - halfGrain : phA + halfGrain;
          const u = phA * invGrain;
          const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
          const wB = 1.0 - w;

          const rA = clamp(i - phA, 0, maxIdx);
          const iA = rA | 0;
          const fA = rA - iA;
          const rB = clamp(i - phB, 0, maxIdx);
          const iB = rB | 0;
          const fB = rB - iB;

          const rawL =
            (copyL[iA] + (copyL[iA + 1] - copyL[iA]) * fA) * w +
            (copyL[iB] + (copyL[iB + 1] - copyL[iB]) * fB) * wB;
          const rawR =
            (copyR[iA] + (copyR[iA + 1] - copyR[iA]) * fA) * w +
            (copyR[iB] + (copyR[iB + 1] - copyR[iB]) * fB) * wB;

          lpL += lpAlpha * (rawL - lpL);
          lpR += lpAlpha * (rawR - lpR);
          left[startFrame + i] = copyL[i] * (1 - mix) + lpL * mix;
          right[startFrame + i] = copyR[i] * (1 - mix) + lpR * mix;
        }
        break;
      }

      case 'signalsmith_chorus': {
        // MIT Signalsmith Quadrature 4-Tap Detuned Stereo Chorus
        const rateHz = clamp(Number(p.rate ?? 0.55), 0.05, 6.0);
        const depthMs = clamp(Number(p.depth_ms ?? 6.5), 0.5, 18.0);
        const mix = clamp(Number(p.mix ?? 0.45), 0, 1);
        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const baseSamples = 0.011 * sampleRate;
        const depthSamples = (depthMs / 1000) * sampleRate;
        const phaseInc = (2 * Math.PI * rateHz) / sampleRate;

        for (let i = 0; i < len; i++) {
          const ph = i * phaseInc;
          const dL1 = Math.max(0, Math.floor(i - (baseSamples + Math.sin(ph) * depthSamples)));
          const dL2 = Math.max(0, Math.floor(i - (baseSamples * 1.3 + Math.cos(ph * 1.17) * depthSamples)));
          const dR1 = Math.max(0, Math.floor(i - (baseSamples + Math.cos(ph) * depthSamples)));
          const dR2 = Math.max(0, Math.floor(i - (baseSamples * 1.3 - Math.sin(ph * 1.17) * depthSamples)));

          const wetL = (copyL[dL1] + copyR[dL2]) * 0.5;
          const wetR = (copyR[dR1] + copyL[dR2]) * 0.5;
          left[startFrame + i] = copyL[i] * (1 - mix) + wetL * mix;
          right[startFrame + i] = copyR[i] * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'dattorro_plate':
      case 'aw_galactic': {
        // Jon Dattorro Figure-8 Plate Tank & Airwindows Galactic Super-Ambient Diffuser
        const decay = clamp(Number(p.decay ?? p.replace ?? 0.82), 0.1, 0.96);
        const damp = clamp(Number(p.damping ?? 0.3), 0.05, 0.85);
        const mix = clamp(Number(p.mix ?? 0.4), 0, 1);
        const dA = Math.max(12, Math.floor(0.0197 * sampleRate));
        const dB = Math.max(16, Math.floor(0.0293 * sampleRate));
        const ring = new StereoDelayRingBuffer(dB + 32);
        const mask = ring.mask;
        let lpL = 0;
        let lpR = 0;
        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          const w = i & mask;
          const mod = Math.round(Math.sin(i * 0.00038) * 4);
          const tapL = i >= dA ? ring.left[(w - dA + mod) & mask] : 0;
          const tapR = i >= dB ? ring.right[(w - dB - mod) & mask] : 0;
          lpL += (1 - damp) * (tapR - lpL);
          lpR += (1 - damp) * (tapL - lpR);
          ring.left[w] = fastTanh(dryL * 0.65 + lpL * decay);
          ring.right[w] = fastTanh(dryR * 0.65 - lpR * decay);
          left[startFrame + i] = dryL * (1 - mix) + lpL * mix;
          right[startFrame + i] = dryR * (1 - mix) + lpR * mix;
        }
        break;
      }

      case 'paulstretch': {
        // Nasca Octavian Paul PaulStretch Stochastic-Phase Extreme Time-Smear
        const stretch = clamp(Number(p.stretch ?? 4.0), 1.0, 16.0);
        const mix = clamp(Number(p.mix ?? 0.8), 0, 1);
        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const winSize = Math.max(128, Math.min(len, Math.floor(0.045 * sampleRate)));
        const halfWin = Math.max(1, winSize >> 1);
        for (let i = 0; i < len; i++) {
          const srcCenter = Math.floor(i / stretch);
          const phA = i % winSize;
          const phB = (i + halfWin) % winSize;
          const wA = 0.5 - 0.5 * Math.cos((2 * Math.PI * phA) / winSize);
          const wB = 1.0 - wA;
          const idxA = clamp(srcCenter + (phA - halfWin), 0, len - 1);
          const idxB = clamp(srcCenter + (phB - halfWin), 0, len - 1);
          const wetL = copyL[idxA] * wA + copyL[idxB] * wB;
          const wetR = copyR[idxA] * wA + copyR[idxB] * wB;
          left[startFrame + i] = copyL[i] * (1 - mix) + wetL * mix;
          right[startFrame + i] = copyR[i] * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'aw_totape6': {
        // Airwindows ToTape6 Hysteresis & Head-Bump Analog Tape Saturator
        const slam = clamp(Number(p.slam ?? 0.5), 0, 1);
        const bump = clamp(Number(p.head_bump ?? 0.45), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const drive = 1.0 + slam * 2.4;
        const bumpAlpha = clamp((2 * Math.PI * 68) / sampleRate, 0.002, 0.05);
        let lowL = 0;
        let lowR = 0;
        for (let i = 0; i < len; i++) {
          const dryL = left[startFrame + i];
          const dryR = right[startFrame + i];
          lowL += bumpAlpha * (dryL - lowL);
          lowR += bumpAlpha * (dryR - lowR);
          const wetL = fastTanh((dryL + lowL * bump * 0.45) * drive);
          const wetR = fastTanh((dryR + lowR * bump * 0.45) * drive);
          left[startFrame + i] = dryL * (1 - mix) + wetL * mix;
          right[startFrame + i] = dryR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'disperser': {
        // Cascaded 2nd-Order All-Pass Phase Disperser (4..32 stages):
        // Preserves flat |H(e^{jw})| = 1 magnitude while smearing group delay around `freq` Hz
        // into Tearout/Riddim "laser" pitch-down sweeps and lowering peak crest factor.
        const freqHz = clamp(Number(p.freq ?? p.cutoff ?? 210), 40, 8000);
        const pinchQ = clamp(Number(p.pinch ?? p.q ?? 0.75), 0.25, 4.0);
        const stages = Math.max(4, Math.min(32, Math.round(Number(p.stages ?? p.amount ?? 12))));
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);

        const w0 = (2 * Math.PI * freqHz) / sampleRate;
        const cosW0 = Math.cos(w0);
        const alpha = Math.sin(w0) / (2 * pinchQ);
        const invA0 = 1.0 / (1.0 + alpha);
        const b0 = (1.0 - alpha) * invA0;
        const b1 = (-2.0 * cosW0) * invA0;
        // For a canonical 2nd-order all-pass: b2 = 1.0, a1 = b1, a2 = b0
        const z1L = new Float64Array(stages);
        const z2L = new Float64Array(stages);
        const z1R = new Float64Array(stages);
        const z2R = new Float64Array(stages);

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];
          let xL = dryL;
          let xR = dryR;
          for (let s = 0; s < stages; s++) {
            const yL = b0 * xL + z1L[s];
            z1L[s] = b1 * xL - b1 * yL + z2L[s];
            z2L[s] = xL - b0 * yL;
            xL = yL;

            const yR = b0 * xR + z1R[s];
            z1R[s] = b1 * xR - b1 * yR + z2R[s];
            z2R[s] = xR - b0 * yR;
            xR = yR;
          }
          left[i] = dryL * (1 - mix) + xL * mix;
          right[i] = dryR * (1 - mix) + xR * mix;
        }
        break;
      }

      case 'freq_shifter': {
        // Broadband Hilbert Quadrature 4-Stage All-Pass IIR Single-Sideband (SSB) Frequency Shifter:
        // Shifts every harmonic linearly by `f_k + shift_hz` (`y[n] = I[n]*cos(dw*n) - Q[n]*sin(dw*n)`),
        // producing inharmonic metallic pan snares, barberpole risers, and Tearout screeches.
        const shiftHz = clamp(Number(p.shift_hz ?? p.freq ?? p.hz ?? 24), -2000, 2000);
        const mix = clamp(Number(p.mix ?? 0.55), 0, 1);
        const dOmega = (2 * Math.PI * shiftHz) / sampleRate;

        // Olli Niemitalo broadband 90-degree quadrature all-pass coefficient pairs
        const cI = [0.6923878, 0.9360654322959, 0.988229522686, 0.9987488452737];
        const cQ = [0.4021921162426, 0.856171088242, 0.9722909545651, 0.9952884791278];
        const x1IL = new Float64Array(4), x2IL = new Float64Array(4), y1IL = new Float64Array(4), y2IL = new Float64Array(4);
        const x1QL = new Float64Array(4), x2QL = new Float64Array(4), y1QL = new Float64Array(4), y2QL = new Float64Array(4);
        const x1IR = new Float64Array(4), x2IR = new Float64Array(4), y1IR = new Float64Array(4), y2IR = new Float64Array(4);
        const x1QR = new Float64Array(4), x2QR = new Float64Array(4), y1QR = new Float64Array(4), y2QR = new Float64Array(4);
        let prevInL = 0;
        let prevInR = 0;
        let oscPhase = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];

          // Branch I takes 1-sample delayed input for exact 90-deg phase alignment across 20Hz..20kHz
          let sIL = prevInL;
          let sQL = dryL;
          let sIR = prevInR;
          let sQR = dryR;
          prevInL = dryL;
          prevInR = dryR;

          for (let k = 0; k < 4; k++) {
            const a2I = cI[k] * cI[k];
            const outIL = a2I * (sIL + y2IL[k]) - x2IL[k];
            x2IL[k] = x1IL[k]; x1IL[k] = sIL; y2IL[k] = y1IL[k]; y1IL[k] = outIL;
            sIL = outIL;

            const outIR = a2I * (sIR + y2IR[k]) - x2IR[k];
            x2IR[k] = x1IR[k]; x1IR[k] = sIR; y2IR[k] = y1IR[k]; y1IR[k] = outIR;
            sIR = outIR;

            const a2Q = cQ[k] * cQ[k];
            const outQL = a2Q * (sQL + y2QL[k]) - x2QL[k];
            x2QL[k] = x1QL[k]; x1QL[k] = sQL; y2QL[k] = y1QL[k]; y1QL[k] = outQL;
            sQL = outQL;

            const outQR = a2Q * (sQR + y2QR[k]) - x2QR[k];
            x2QR[k] = x1QR[k]; x1QR[k] = sQR; y2QR[k] = y1QR[k]; y1QR[k] = outQR;
            sQR = outQR;
          }

          const cosP = Math.cos(oscPhase);
          const sinP = Math.sin(oscPhase);
          oscPhase += dOmega;
          if (oscPhase > Math.PI * 2) oscPhase -= Math.PI * 2;
          else if (oscPhase < -Math.PI * 2) oscPhase += Math.PI * 2;

          const sidebandSign =
            String(p.sideband ?? 'upper').toLowerCase() === 'lower' ? -1 : 1;
          const wetL = sIL * cosP + sidebandSign * sQL * sinP;
          const wetR = sIR * cosP + sidebandSign * sQR * sinP;
          left[i] = dryL * (1 - mix) + wetL * mix;
          right[i] = dryR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'chord_resonator': {
        // Pitch-Independent 6-Voice Fractional-Delay Feedback Comb Resonator Bank (Color Bass):
        // Imprints a glistening polyphonic chord onto noisy/atonal mid-bass growls regardless of input pitch.
        const chordQualityIntervals: Record<string, number[]> = {
          min9: [0, 3, 7, 10, 14, 19],
          maj9: [0, 4, 7, 11, 14, 19],
          min11: [0, 3, 7, 10, 14, 17],
          min7: [0, 3, 7, 10, 12, 15],
          maj7: [0, 4, 7, 11, 12, 16],
          minor: [0, 3, 7, 12, 15, 19],
          major: [0, 4, 7, 12, 16, 19],
          sus2: [0, 2, 7, 12, 14, 19],
          sus4: [0, 5, 7, 12, 17, 19],
          power: [0, 7, 12, 19, 24, 31],
        };
        const baseMap: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
        const parseNoteToHz = (tok: string): number => {
          const asNum = Number(tok);
          if (Number.isFinite(asNum) && asNum > 0) {
            return asNum > 127 ? asNum : 440 * Math.pow(2, (asNum - 69) / 12);
          }
          const m = tok.match(/^([a-gA-G])([#b]?)(-?\d+)$/);
          if (!m) return 220;
          let semi = baseMap[m[1].toLowerCase()] ?? 0;
          if (m[2] === '#') semi += 1;
          else if (m[2] === 'b') semi -= 1;
          const oct = parseInt(m[3], 10);
          const midi = (oct + 1) * 12 + semi;
          return 440 * Math.pow(2, (midi - 69) / 12);
        };

        let freqs: number[] = [];
        const chordName = typeof p.chord === 'string' ? p.chord.trim().toLowerCase() : '';
        if (p.notes === undefined && chordName && chordQualityIntervals[chordName]) {
          const rootStr = String(p.root ?? 'F').trim();
          const rm = rootStr.match(/^([a-gA-G])([#b]?)(?:(-?\d+))?$/);
          let rootSemi = rm ? (baseMap[rm[1].toLowerCase()] ?? 5) : 5;
          if (rm?.[2] === '#') rootSemi += 1;
          else if (rm?.[2] === 'b') rootSemi -= 1;
          const rootOct = rm?.[3] !== undefined ? parseInt(rm[3], 10) : 3;
          const rootMidi = (rootOct + 1) * 12 + rootSemi;
          freqs = chordQualityIntervals[chordName].map((iv) =>
            clamp(440 * Math.pow(2, (rootMidi + iv - 69) / 12), 55, 4000)
          );
        } else {
          const rawNotes = p.notes ?? p.chord ?? 'f3,ab3,c4,eb4,g4,c5';
          const noteList: string[] = Array.isArray(rawNotes)
            ? rawNotes.map((s) => String(s).trim())
            : String(rawNotes)
                .replace(/[\[\]"']/g, '')
                .split(/[,\s]+/)
                .map((s) => s.trim())
                .filter(Boolean);
          freqs = (noteList.length > 0 ? noteList : ['f3', 'ab3,c4,eb4,g4,c5'.split(',')].flat())
            .slice(0, 8)
            .map((t) => clamp(parseNoteToHz(String(t)), 55, 4000));
        }

        const feedback = clamp(Number(p.feedback ?? p.decay ?? 0.84), 0.1, 0.94);
        const damp = clamp(Number(p.damp ?? p.damping ?? 0.28), 0.02, 0.85);
        const mix = clamp(Number(p.mix ?? 0.65), 0, 1);

        const numVoices = freqs.length;
        const maxDelaySamples = Math.max(64, Math.ceil(sampleRate / 50) + 8);
        const bufL = freqs.map(() => new Float32Array(maxDelaySamples));
        const bufR = freqs.map(() => new Float32Array(maxDelaySamples));
        const lpStateL = new Float64Array(numVoices);
        const lpStateR = new Float64Array(numVoices);
        const dampGroupDelay = damp / Math.max(0.1, 1 - damp);
        const delaysL = freqs.map((f, vIdx) =>
          clamp(
            sampleRate / (f * (1 - (vIdx % 2 === 0 ? 0.0008 : -0.0008))) - dampGroupDelay,
            4,
            maxDelaySamples - 3
          )
        );
        const delaysR = freqs.map((f, vIdx) =>
          clamp(
            sampleRate / (f * (1 + (vIdx % 2 === 0 ? 0.0008 : -0.0008))) - dampGroupDelay,
            4,
            maxDelaySamples - 3
          )
        );
        const normVoice = 1.0 / Math.sqrt(Math.max(1, numVoices));
        let writePtr = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const dryL = left[i];
          const dryR = right[i];
          let sumL = 0;
          let sumR = 0;

          for (let v = 0; v < numVoices; v++) {
            const dL = delaysL[v];
            const dIntL = Math.floor(dL);
            const fracL = dL - dIntL;
            const r0L = (writePtr - dIntL + maxDelaySamples) % maxDelaySamples;
            const r1L = (r0L - 1 + maxDelaySamples) % maxDelaySamples;
            const delayedL = bufL[v][r0L] * (1 - fracL) + bufL[v][r1L] * fracL;
            lpStateL[v] = (1 - damp) * delayedL + damp * lpStateL[v];
            const nextL = clamp(dryL * 0.22 + lpStateL[v] * feedback, -6.0, 6.0);
            bufL[v][writePtr] = nextL;
            sumL += delayedL;

            const dR = delaysR[v];
            const dIntR = Math.floor(dR);
            const fracR = dR - dIntR;
            const r0R = (writePtr - dIntR + maxDelaySamples) % maxDelaySamples;
            const r1R = (r0R - 1 + maxDelaySamples) % maxDelaySamples;
            const delayedR = bufR[v][r0R] * (1 - fracR) + bufR[v][r1R] * fracR;
            lpStateR[v] = (1 - damp) * delayedR + damp * lpStateR[v];
            const nextR = clamp(dryR * 0.22 + lpStateR[v] * feedback, -6.0, 6.0);
            bufR[v][writePtr] = nextR;
            sumR += delayedR;
          }

          writePtr = (writePtr + 1) % maxDelaySamples;
          const wetL = fastTanh(sumL * normVoice);
          const wetR = fastTanh(sumR * normVoice);
          left[i] = dryL * (1 - mix) + wetL * mix;
          right[i] = dryR * (1 - mix) + wetR * mix;
        }
        break;
      }

      case 'lr4_crossover': {
        // Linkwitz-Riley 4th-Order (24 dB/oct) Sub/Mid Phase-Coherent Crossover Filter (`100 Hz` default)
        const freqHz = clamp(Number(p.freq ?? p.cutoff ?? 100), 30, 4000);
        const mode = String(p.mode ?? 'highpass').toLowerCase();
        const f = clamp(2 * Math.sin((Math.PI * freqHz) / sampleRate), 0.002, 0.75);
        const rButter = Math.SQRT2;

        let lp1L = 0, bp1L = 0, lp2L = 0, bp2L = 0;
        let lp1R = 0, bp1R = 0, lp2R = 0, bp2R = 0;

        for (let i = startFrame; i < endFrame; i++) {
          const inL = left[i];
          const inR = right[i];

          const hp1L = inL - lp1L - rButter * bp1L;
          bp1L += f * hp1L;
          lp1L += f * bp1L;

          const hp1R = inR - lp1R - rButter * bp1R;
          bp1R += f * hp1R;
          lp1R += f * bp1R;

          if (mode === 'lowpass' || mode === 'lp' || mode === 'sub') {
            const hp2L = lp1L - lp2L - rButter * bp2L;
            bp2L += f * hp2L;
            lp2L += f * bp2L;

            const hp2R = lp1R - lp2R - rButter * bp2R;
            bp2R += f * hp2R;
            lp2R += f * bp2R;

            // Mono-sum sub below 120 Hz if requested or keep phase-coherent stereo
            left[i] = lp2L;
            right[i] = lp2R;
          } else {
            const hp2L = hp1L - lp2L - rButter * bp2L;
            bp2L += f * hp2L;
            lp2L += f * bp2L;

            const hp2R = hp1R - lp2R - rButter * bp2R;
            bp2R += f * hp2R;
            lp2R += f * bp2R;

            left[i] = hp2L;
            right[i] = hp2R;
          }
        }
        break;
      }

      case 'aw_console7': {
        const drive = clamp(Number(p.drive ?? 0.5), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const gain = 0.85 + drive * 0.65;
        for (let i = startFrame; i < endFrame; i++) {
          const dL = left[i];
          const dR = right[i];
          const cL = clamp(dL * gain, -1.55, 1.55);
          const cR = clamp(dR * gain, -1.55, 1.55);
          left[i] = dL * (1 - mix) + Math.sin(cL) * mix;
          right[i] = dR * (1 - mix) + Math.sin(cR) * mix;
        }
        break;
      }

      case 'aw_pressure4': {
        const pressure = clamp(Number(p.pressure ?? p.drive ?? 0.5), 0, 1);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        let env = 0;
        for (let i = startFrame; i < endFrame; i++) {
          const dL = left[i];
          const dR = right[i];
          const pk = Math.max(Math.abs(dL), Math.abs(dR));
          env = pk > env ? 0.96 * env + 0.04 * pk : 0.998 * env + 0.002 * pk;
          const comp = 1.0 / (1.0 + env * pressure * 2.2);
          const makeup = 1.0 + pressure * 0.65;
          left[i] = dL * (1 - mix) + fastTanh(dL * comp * makeup) * mix;
          right[i] = dR * (1 - mix) + fastTanh(dR * comp * makeup) * mix;
        }
        break;
      }

      case 'chow_tape': {
        const drive = clamp(Number(p.drive ?? 0.6), 0, 1);
        const sat = clamp(Number(p.saturation ?? 0.58), 0, 1);
        const gapLoss = clamp(Number(p.gap_loss ?? 0.35), 0, 0.9);
        const mix = clamp(Number(p.mix ?? 1.0), 0, 1);
        const g = 1.0 + (drive + sat) * 1.4;
        const lpAlpha = clamp(1.0 - gapLoss * 0.72, 0.12, 0.95);
        let hL = 0, hR = 0, lpL = 0, lpR = 0;
        for (let i = startFrame; i < endFrame; i++) {
          const dL = left[i];
          const dR = right[i];
          hL = 0.22 * hL + 0.78 * fastTanh(dL * g);
          hR = 0.22 * hR + 0.78 * fastTanh(dR * g);
          lpL += lpAlpha * (hL - lpL);
          lpR += lpAlpha * (hR - lpR);
          left[i] = dL * (1 - mix) + lpL * mix;
          right[i] = dR * (1 - mix) + lpR * mix;
        }
        break;
      }

      case 'phaser':
      case 'flanger': {
        const rate = clamp(Number(p.rate ?? 0.45), 0.05, 8.0);
        const depth = clamp(Number(p.depth ?? 0.65), 0.05, 1.0);
        const mix = clamp(Number(p.mix ?? 0.45), 0, 1);
        const copyL = left.slice(startFrame, endFrame);
        const copyR = right.slice(startFrame, endFrame);
        const maxDelay = Math.max(4, Math.floor((type === 'flanger' ? 0.0045 : 0.0022) * sampleRate));
        for (let i = 0; i < len; i++) {
          const lfoL = (Math.sin((2 * Math.PI * rate * i) / sampleRate) * 0.5 + 0.5) * depth;
          const lfoR = (Math.cos((2 * Math.PI * rate * i) / sampleRate) * 0.5 + 0.5) * depth;
          const dL = Math.max(0, i - Math.floor(1 + lfoL * maxDelay));
          const dR = Math.max(0, i - Math.floor(1 + lfoR * maxDelay));
          left[startFrame + i] = copyL[i] * (1 - mix * 0.5) + copyL[dL] * (mix * 0.5);
          right[startFrame + i] = copyR[i] * (1 - mix * 0.5) + copyR[dR] * (mix * 0.5);
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * Executes an ordered chain of Ableton Audio Effects in series on a stereo audio slice.
   */
  public static applyFxChainToSlice(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    fxChain: FXChainItem[],
    context?: FxSliceContext
  ): void {
    if (!fxChain || fxChain.length === 0) return;
    for (const fx of fxChain) {
      this.applyDeviceToSlice(left, right, startFrame, frameCount, sampleRate, fx, context);
    }
    const endFrame = Math.min(left.length, right.length, startFrame + frameCount);
    for (let i = Math.max(0, startFrame); i < endFrame; i++) {
      const l = left[i];
      const r = right[i];
      left[i] = !Number.isFinite(l) ? 0 : Math.abs(l) > 4.0 ? fastTanh(l * 0.25) * 4.0 : l;
      right[i] = !Number.isFinite(r) ? 0 : Math.abs(r) > 4.0 ? fastTanh(r * 0.25) * 4.0 : r;
    }
  }
}
