import { AtomicEvent } from '../../parser/ASTSerializer';
import { FXChainItem, TrackDefinition } from '../../parser/DocumentParser';

export const ABLETON_AUDIO_FX_NAMES = [
  'eq_eight', 'compressor', 'glue_compressor', 'multiband_dynamics', 'reverb', 'hybrid_reverb',
  'delay', 'echo', 'chorus', 'phaser', 'flanger', 'saturator', 'overdrive', 'pedal', 'redux',
  'erosion', 'auto_filter', 'auto_pan', 'utility', 'limiter', 'gate', 'vocoder', 'vinyl_distortion',
  'resonators', 'corpus', 'spectral_time', 'shifter', 'roar', 'drum_buss',
] as const;

export type AbletonAudioFxType = (typeof ABLETON_AUDIO_FX_NAMES)[number];

export interface FxModulationState {
  cutoffHz: number;
  resonance: number;
  drive: number;
  wetMix: number;
  panOffset: number;
  gainScalar: number;
}

export interface FxSliceContext {
  bpm?: number;
  startSec?: number;
  lyric?: string;
}

const FX_SET = new Set<string>(ABLETON_AUDIO_FX_NAMES);

function num(v: unknown, fb: number): number {
  const n = typeof v === 'string' ? parseFloat(v.replace('%', '')) : Number(v);
  return Number.isFinite(n) ? n : fb;
}

export class AbletonAudioFxEngine {
  public static isSupportedFx(fxType: string): boolean {
    return FX_SET.has(this.normalizeFxType(fxType));
  }

  public static normalizeFxType(fxType: string): string {
    const c = (fxType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (c === 'eq' || c === 'eq8') return 'eq_eight';
    if (c === 'comp' || c === 'ott') return c === 'ott' ? 'multiband_dynamics' : 'compressor';
    if (c === 'distortion' || c === 'drive') return 'saturator';
    if (c === 'filter' || c === 'lowpass') return 'auto_filter';
    if (c === 'bitcrush' || c === 'bitcrusher') return 'redux';
    return c;
  }

  public static resolveActiveFxChain(def?: TrackDefinition, event?: AtomicEvent): FXChainItem[] {
    const out: FXChainItem[] = [];
    if (def?.fxChain?.length) out.push(...def.fxChain);
    if (event?.physics?.fx?.length) {
      for (const f of event.physics.fx) out.push({ type: f.type, params: f.params || {} });
    }
    return out;
  }

  public static computeRealtimeChainModulation(fxChain: FXChainItem[], base: FxModulationState): FxModulationState {
    const state = { ...base };
    for (const fx of fxChain) {
      const t = this.normalizeFxType(fx.type);
      const p = fx.params || {};
      if (t === 'auto_filter') {
        state.cutoffHz = Math.min(state.cutoffHz, num(p.freq ?? p.cutoff, 1800));
        state.resonance = Math.max(state.resonance, num(p.res ?? p.q, 1));
      } else if (t === 'saturator' || t === 'overdrive' || t === 'pedal' || t === 'roar') {
        state.drive = Math.max(state.drive, 1 + num(p.drive ?? p.amount, 20) / 25);
      } else if (t === 'utility') {
        state.gainScalar *= Math.pow(10, num(p.gain_db ?? p.gain, 0) / 20);
      } else if (t === 'reverb' || t === 'hybrid_reverb' || t === 'delay' || t === 'echo') {
        state.wetMix = Math.max(state.wetMix, num(p.wet ?? p.mix, 25) / 100);
      }
    }
    return state;
  }

  public static applyDeviceToSlice(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    fx: FXChainItem,
    context?: FxSliceContext
  ): void {
    const end = Math.min(left.length, startFrame + frameCount);
    if (startFrame >= end) return;
    const t = this.normalizeFxType(fx.type);
    const p = fx.params || {};
    const wet = Math.max(0, Math.min(1, num(p.wet ?? p.mix ?? p.dry_wet, t === 'reverb' || t === 'hybrid_reverb' || t === 'delay' || t === 'echo' ? 28 : 100) / 100));

    if (t === 'saturator' || t === 'overdrive' || t === 'pedal' || t === 'roar' || t === 'drum_buss' || t === 'vinyl_distortion') {
      const drive = 1 + Math.max(0, num(p.drive ?? p.amount, 18)) / 15;
      for (let i = startFrame; i < end; i++) {
        const dl = Math.tanh(left[i] * drive) / Math.tanh(drive);
        const dr = Math.tanh(right[i] * drive) / Math.tanh(drive);
        left[i] = left[i] * (1 - wet) + dl * wet;
        right[i] = right[i] * (1 - wet) + dr * wet;
      }
      return;
    }

    if (t === 'redux' || t === 'erosion') {
      const bits = Math.max(3, Math.min(16, num(p.bits, 8)));
      const step = Math.max(1, Math.round(num(p.downsample ?? p.rate, 4)));
      const levels = Math.pow(2, bits - 1);
      let hl = 0, hr = 0;
      for (let i = startFrame; i < end; i++) {
        if ((i - startFrame) % step === 0) {
          hl = Math.round(left[i] * levels) / levels;
          hr = Math.round(right[i] * levels) / levels;
        }
        left[i] = left[i] * (1 - wet) + hl * wet;
        right[i] = right[i] * (1 - wet) + hr * wet;
      }
      return;
    }

    if (t === 'compressor' || t === 'glue_compressor' || t === 'multiband_dynamics' || t === 'limiter' || t === 'gate') {
      const threshDb = num(p.threshold ?? p.thresh, t === 'limiter' ? -1 : -14);
      const thresh = Math.pow(10, threshDb / 20);
      const ratio = t === 'limiter' ? 20 : Math.max(1, num(p.ratio, 4));
      const makeup = Math.pow(10, num(p.makeup ?? p.gain, t === 'multiband_dynamics' ? 3 : 0) / 20);
      let env = 0;
      for (let i = startFrame; i < end; i++) {
        const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
        env = peak > env ? env * 0.92 + peak * 0.08 : env * 0.998 + peak * 0.002;
        let g = 1;
        if (t === 'gate') {
          g = env < thresh ? 0.05 : 1;
        } else if (env > thresh && env > 1e-6) {
          const over = env / thresh;
          g = Math.pow(over, 1 / ratio - 1);
        }
        const totalGain = g * makeup;
        left[i] = left[i] * (1 - wet) + left[i] * totalGain * wet;
        right[i] = right[i] * (1 - wet) + right[i] * totalGain * wet;
      }
      return;
    }

    if (t === 'auto_filter' || t === 'eq_eight' || t === 'vocoder' || t === 'resonators' || t === 'corpus') {
      const cutoff = Math.max(80, Math.min(sampleRate * 0.45, num(p.freq ?? p.cutoff ?? p.high_cut, 2800)));
      const alpha = Math.min(0.95, (2 * Math.PI * cutoff) / (2 * Math.PI * cutoff + sampleRate));
      const highpass = String(p.mode || p.type || '').toLowerCase().includes('high');
      let yl = 0, yr = 0;
      for (let i = startFrame; i < end; i++) {
        yl += alpha * (left[i] - yl);
        yr += alpha * (right[i] - yr);
        const fl = highpass ? left[i] - yl : yl;
        const fr = highpass ? right[i] - yr : yr;
        left[i] = left[i] * (1 - wet) + fl * wet;
        right[i] = right[i] * (1 - wet) + fr * wet;
      }
      return;
    }

    if (t === 'delay' || t === 'echo' || t === 'spectral_time') {
      const bpm = context?.bpm || 120;
      const delaySec = Math.max(0.02, Math.min(1.5, num(p.time_ms, 0) > 0 ? num(p.time_ms, 250) / 1000 : (60 / bpm) * 0.5));
      const delaySamples = Math.max(1, Math.floor(delaySec * sampleRate));
      const fb = Math.max(0, Math.min(0.82, num(p.feedback, 35) / 100));
      const bufL = new Float32Array(delaySamples);
      const bufR = new Float32Array(delaySamples);
      let idx = 0;
      for (let i = startFrame; i < end; i++) {
        const dl = bufL[idx];
        const dr = bufR[idx];
        bufL[idx] = left[i] + dr * fb;
        bufR[idx] = right[i] + dl * fb;
        idx = (idx + 1) % delaySamples;
        left[i] = left[i] * (1 - wet) + dl * wet;
        right[i] = right[i] * (1 - wet) + dr * wet;
      }
      return;
    }

    if (t === 'reverb' || t === 'hybrid_reverb') {
      const decay = Math.max(0.25, Math.min(0.88, num(p.decay, 2.2) / 4));
      const taps = [Math.floor(0.0297 * sampleRate), Math.floor(0.0371 * sampleRate), Math.floor(0.0411 * sampleRate), Math.floor(0.0437 * sampleRate)];
      const bufsL = taps.map((n) => new Float32Array(n));
      const bufsR = taps.map((n) => new Float32Array(n));
      const ptrs = taps.map(() => 0);
      for (let i = startFrame; i < end; i++) {
        let sumL = 0, sumR = 0;
        for (let k = 0; k < taps.length; k++) {
          const pIdx = ptrs[k];
          const rl = bufsL[k][pIdx];
          const rr = bufsR[k][pIdx];
          bufsL[k][pIdx] = left[i] + rl * decay;
          bufsR[k][pIdx] = right[i] + rr * decay;
          ptrs[k] = (pIdx + 1) % taps[k];
          sumL += rl;
          sumR += rr;
        }
        left[i] = left[i] * (1 - wet) + (sumL * 0.28) * wet;
        right[i] = right[i] * (1 - wet) + (sumR * 0.28) * wet;
      }
      return;
    }

    if (t === 'chorus' || t === 'flanger' || t === 'phaser' || t === 'auto_pan' || t === 'shifter') {
      const rateHz = Math.max(0.1, num(p.rate, 1.4));
      const depth = Math.max(0.05, Math.min(1, num(p.depth ?? p.amount, 50) / 100));
      const invSr = 1 / sampleRate;
      if (t === 'auto_pan') {
        for (let i = startFrame; i < end; i++) {
          const lfo = Math.sin(2 * Math.PI * rateHz * (i - startFrame) * invSr) * depth;
          left[i] *= 1 - Math.max(0, lfo) * 0.7;
          right[i] *= 1 - Math.max(0, -lfo) * 0.7;
        }
      } else {
        const maxD = Math.max(16, Math.floor(0.025 * sampleRate));
        const bufL = new Float32Array(maxD);
        const bufR = new Float32Array(maxD);
        let wp = 0;
        for (let i = startFrame; i < end; i++) {
          bufL[wp] = left[i];
          bufR[wp] = right[i];
          const mod = 0.5 + 0.5 * Math.sin(2 * Math.PI * rateHz * (i - startFrame) * invSr);
          const off = Math.max(1, Math.min(maxD - 1, Math.floor(mod * depth * (maxD - 2))));
          const rp = (wp - off + maxD) % maxD;
          left[i] = left[i] * (1 - wet * 0.5) + bufL[rp] * wet * 0.5;
          right[i] = right[i] * (1 - wet * 0.5) + bufR[rp] * wet * 0.5;
          wp = (wp + 1) % maxD;
        }
      }
      return;
    }

    if (t === 'utility') {
      const gain = Math.pow(10, num(p.gain_db ?? p.gain, 0) / 20);
      const width = Math.max(0, Math.min(2, num(p.width, 100) / 100));
      for (let i = startFrame; i < end; i++) {
        const mid = 0.5 * (left[i] + right[i]);
        const side = 0.5 * (left[i] - right[i]) * width;
        left[i] = (mid + side) * gain;
        right[i] = (mid - side) * gain;
      }
    }
  }

  public static applyFxChainToSlice(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    fxChain: FXChainItem[],
    context?: FxSliceContext
  ): void {
    for (const fx of fxChain) {
      this.applyDeviceToSlice(left, right, startFrame, frameCount, sampleRate, fx, context);
    }
  }
}
