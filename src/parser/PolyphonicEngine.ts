import { ASTSerializer, AtomicEvent } from './ASTSerializer';

export type VoiceSyncPolicy = 'strict' | 'pad_rest' | 'free_phase' | 'cue_bound';

export interface VoiceResult {
  events: AtomicEvent[];
  totalDuration: number;
}

export interface PolyphonicResult {
  voices: VoiceResult[];
  policy?: VoiceSyncPolicy;
  totalDuration?: number;
}

export interface PolyphonicOptions {
  strict?: boolean;
  autoPadVoices?: boolean;
  /**
   * 4-Tier Polyphonic Synchronization Policy (`v5.7.0`):
   * - `'strict'`: Throws `E3002` if parallel voices have unequal duration (unless `autoPadVoices` is true).
   * - `'pad_rest'`: Automatically pads shorter voices with exact rational rest tokens (`r:<den>`) up to `maxDuration`.
   * - `'free_phase'`: Leaves parallel voices unpadded at their independent durations (for Eno phasing `loop` / unmetered `flow`).
   * - `'cue_bound'`: Unrolls or truncates voices against `cueWholeDuration` (for Lutoslawski controlled-aleatoric `box` blocks).
   */
  policy?: VoiceSyncPolicy;
  cueWholeDuration?: number;
}

export class PolyphonicEngine {
  constructor(private __baseSerializer?: ASTSerializer) {}

  public resolvePolicy(options?: PolyphonicOptions): VoiceSyncPolicy {
    if (options?.policy) return options.policy;
    if (options?.strict) {
      return options.autoPadVoices ? 'pad_rest' : 'strict';
    }
    return 'free_phase';
  }

  private approximateFraction(diff: number): { num: number; den: number } {
    let bestNum = 1;
    let bestDen = 1;
    let minError = Infinity;

    for (let den = 1; den <= 256; den++) {
      const num = Math.max(1, Math.round(diff * den));
      const error = Math.abs(diff - num / den);
      if (error < minError) {
        minError = error;
        bestNum = num;
        bestDen = den;
      }
    }
    return { num: bestNum, den: bestDen };
  }

  public parseVoices(voices: string[][], options?: PolyphonicOptions): PolyphonicResult {
    const resultVoices: VoiceResult[] = [];
    let maxDuration = 0;

    // Pass 1: Parse and structurally evaluate max bounding volume metrics
    for (const voiceTokens of voices) {
      const localSerializer = new ASTSerializer();
      const events: AtomicEvent[] = [];
      let totalVoiceDuration = 0;

      for (const token of voiceTokens) {
        const event = localSerializer.parseToken(token);
        events.push(event);

        if (!event.duration.isGrace) {
          totalVoiceDuration += event.duration.numerator / event.duration.denominator;
        }
      }

      if (totalVoiceDuration > maxDuration) {
        maxDuration = totalVoiceDuration;
      }

      resultVoices.push({
        events,
        totalDuration: totalVoiceDuration,
      });
    }

    const policy = this.resolvePolicy(options);

    // Pass 2: 4-Tier VoiceSyncPolicy Evaluation
    if (policy === 'strict' || policy === 'pad_rest') {
      for (const voice of resultVoices) {
        const diff = maxDuration - voice.totalDuration;

        if (diff > 1e-9) {
          if (policy === 'pad_rest') {
            const { num: bestNum, den: bestDen } = this.approximateFraction(diff);
            voice.events.push({
              pitch: { midi: 0, frequency: 0, isRest: true },
              duration: { numerator: bestNum, denominator: bestDen },
              rawToken: bestNum === 1 ? `r:${bestDen}` : `r:${bestNum}/${bestDen}`,
            } as AtomicEvent);
            voice.totalDuration = maxDuration;
          } else {
            throw new Error(
              'E3002: Voice Sync Failure. Parallel voices must have identical durations in strict mode.'
            );
          }
        }
      }
    } else if (policy === 'cue_bound' && options?.cueWholeDuration && options.cueWholeDuration > 0) {
      const targetWhole = options.cueWholeDuration;
      maxDuration = targetWhole;
      for (const voice of resultVoices) {
        if (voice.events.length === 0 || voice.totalDuration <= 1e-9) continue;
        const unrolled: AtomicEvent[] = [];
        let cursor = 0;
        let idx = 0;
        while (cursor < targetWhole - 1e-6 && idx < 512) {
          const src = voice.events[idx % voice.events.length];
          const durW = src.duration.isGrace
            ? 0
            : src.duration.numerator / src.duration.denominator;
          const remaining = targetWhole - cursor;
          if (durW <= remaining + 1e-6) {
            unrolled.push({ ...src, duration: { ...src.duration } });
            cursor += durW;
          } else {
            const { num, den } = this.approximateFraction(remaining);
            unrolled.push({
              ...src,
              duration: { ...src.duration, numerator: num, denominator: den },
            });
            cursor = targetWhole;
          }
          idx++;
        }
        voice.events = unrolled;
        voice.totalDuration = targetWhole;
      }
    }
    // `'free_phase'` leaves each voice at its natural independent duration without padding or throwing.

    return {
      voices: Object.assign(resultVoices, { totalDuration: maxDuration }),
      policy,
      totalDuration: maxDuration,
    } as any;
  }
}
