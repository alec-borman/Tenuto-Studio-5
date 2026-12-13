export type TemporalTimebase = 'beats' | 'beats_pos' | 'seconds';

export interface TemporalResult {
  numerator: number;
  denominator: number;
  isGrace?: boolean;
  timebase?: TemporalTimebase;
  chronoSeconds?: { numerator: number; denominator: number };
  isOpen?: boolean;
}

export const DECAFLICKS_PER_SECOND = 7_056_000_000n;
export const DECAFLICKS_PER_MILLISECOND = 7_056_000n;
export const DECAFLICKS_PER_MICROSECOND = 7_056n;
export const DECAFLICKS_PER_MIDI2_JR_TICK = 225_792n; // 7,056,000,000 / 31,250

export function secondsToDecaflicks(seconds: number): bigint {
  if (!Number.isFinite(seconds)) return 0n;
  const wholeSec = Math.trunc(seconds);
  const fracSec = seconds - wholeSec;
  return (
    BigInt(wholeSec) * DECAFLICKS_PER_SECOND +
    BigInt(Math.round(fracSec * Number(DECAFLICKS_PER_SECOND)))
  );
}

export function rationalSecondsToDecaflicks(num: number, den: number): bigint {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return 0n;
  return (BigInt(Math.round(num * 1000)) * DECAFLICKS_PER_MILLISECOND) / BigInt(Math.round(den));
}

export function decaflicksToSeconds(ticks: bigint): number {
  const whole = ticks / DECAFLICKS_PER_SECOND;
  const rem = ticks % DECAFLICKS_PER_SECOND;
  return Number(whole) + Number(rem) / Number(DECAFLICKS_PER_SECOND);
}

export function decaflicksToSampleFrame(ticks: bigint, sampleRate: number): number {
  const sr = BigInt(Math.max(1, Math.round(sampleRate)));
  const ticksPerFrame = DECAFLICKS_PER_SECOND / sr;
  if (ticksPerFrame <= 0n) return 0;
  return Number((ticks + ticksPerFrame / 2n) / ticksPerFrame);
}

export function decaflicksToMidi2JrTicks(ticks: bigint): bigint {
  return (ticks + DECAFLICKS_PER_MIDI2_JR_TICK / 2n) / DECAFLICKS_PER_MIDI2_JR_TICK;
}

export function integrateLinearTempoRampSeconds(
  w: number,
  b0: number,
  b1: number,
  spanW: number
): number {
  const clampedW = Math.max(0, w);
  if (clampedW <= 0) return 0;
  const safeB0 = Math.max(1, b0);
  const safeB1 = Math.max(1, b1);
  const safeSpan = Math.max(1e-9, spanW);

  if (Math.abs(safeB1 - safeB0) < 1e-6) {
    return clampedW * (240 / safeB0);
  }

  const activeW = Math.min(clampedW, safeSpan);
  const bAtW = safeB0 + ((safeB1 - safeB0) * activeW) / safeSpan;
  const rampSec = ((240 * safeSpan) / (safeB1 - safeB0)) * Math.log(bAtW / safeB0);

  if (clampedW > safeSpan) {
    return rampSec + (clampedW - safeSpan) * (240 / safeB1);
  }
  return rampSec;
}

export function invertLinearTempoRampWhole(
  tSec: number,
  b0: number,
  b1: number,
  spanW: number
): number {
  if (!Number.isFinite(tSec) || tSec <= 0) return 0;
  const safeB0 = Math.max(1, b0);
  const safeB1 = Math.max(1, b1);
  const safeSpan = Math.max(1e-9, spanW);

  if (Math.abs(safeB1 - safeB0) < 1e-6) {
    return tSec / (240 / safeB0);
  }

  const totalRampSec = integrateLinearTempoRampSeconds(safeSpan, safeB0, safeB1, safeSpan);
  if (tSec <= totalRampSec) {
    const k = (safeB1 - safeB0) / (240 * safeSpan);
    return (safeSpan / (safeB1 - safeB0)) * safeB0 * (Math.exp(k * tSec) - 1);
  }

  return safeSpan + (tSec - totalRampSec) / (240 / safeB1);
}

export function parseChronometricLiteralToSeconds(raw: string): number | null {
  const clean = (raw || '').trim().replace(/^:/, '');
  const m = clean.match(/^([+-]?\d+(?:\.\d+)?)(us|ms|s|m)$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;
  const unit = m[2].toLowerCase();
  if (unit === 'us') return val / 1_000_000;
  if (unit === 'ms') return val / 1_000;
  if (unit === 'm') return val * 60;
  return val;
}

export class TemporalEngine {
  private lastDuration: TemporalResult = { numerator: 1, denominator: 4 };
  private referenceTempoBpm: number = 120;

  public setReferenceTempo(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) {
      this.referenceTempoBpm = bpm;
    }
  }

  public getReferenceTempo(): number {
    return this.referenceTempoBpm;
  }

  private gcd(a: number, b: number): number {
    let x = Math.abs(Math.round(a));
    let y = Math.abs(Math.round(b));
    while (y !== 0) {
      const t = y;
      y = x % y;
      x = t;
    }
    return x || 1;
  }

  public reset(): void {
    this.lastDuration = { numerator: 1, denominator: 4 };
  }

  public getLastDuration(): TemporalResult {
    return {
      ...this.lastDuration,
      chronoSeconds: this.lastDuration.chronoSeconds
        ? { ...this.lastDuration.chronoSeconds }
        : undefined,
    };
  }

  public setLastDuration(duration: TemporalResult): void {
    if (!duration.isGrace && duration.numerator > 0 && duration.denominator > 0) {
      this.lastDuration = {
        numerator: duration.numerator,
        denominator: duration.denominator,
        timebase: duration.timebase,
        chronoSeconds: duration.chronoSeconds ? { ...duration.chronoSeconds } : undefined,
        isOpen: duration.isOpen,
      };
    }
  }

  public secondsToWholeFraction(seconds: number, bpm: number = this.referenceTempoBpm): {
    numerator: number;
    denominator: number;
  } {
    const secPerWhole = 240 / Math.max(20, bpm || 120);
    const whole = Math.max(1 / 256, seconds / secPerWhole);
    const scale = 1920;
    const rawNum = Math.max(1, Math.round(whole * scale));
    const div = this.gcd(rawNum, scale);
    return { numerator: rawNum / div, denominator: scale / div };
  }

  public parseDuration(token: string): TemporalResult {
    if (token === ':grace') {
      return { numerator: 0, denominator: 1, isGrace: true };
    }

    if (/^:open$/i.test(token)) {
      const wf = this.secondsToWholeFraction(4.0);
      const result: TemporalResult = {
        numerator: wf.numerator,
        denominator: wf.denominator,
        timebase: 'seconds',
        chronoSeconds: { numerator: 4, denominator: 1 },
        isOpen: true,
      };
      this.setLastDuration(result);
      return result;
    }

    const chronoMatch = token.match(/^:([0-9]+(?:\.[0-9]+)?)(us|ms|s|m)(?:\*([0-9]+))?$/i);
    if (chronoMatch) {
      const val = parseFloat(chronoMatch[1]);
      const unit = chronoMatch[2].toLowerCase();
      const mult = chronoMatch[3] ? parseInt(chronoMatch[3], 10) : 1;
      if (!Number.isFinite(val) || val <= 0 || mult <= 0) {
        throw new Error(`Invalid duration token: ${token}`);
      }
      const totalSec =
        (unit === 'us' ? val / 1_000_000 : unit === 'ms' ? val / 1_000 : unit === 'm' ? val * 60 : val) *
        mult;
      const cScale = 1_000_000;
      const cNum = Math.max(1, Math.round(totalSec * cScale));
      const cDiv = this.gcd(cNum, cScale);
      const wf = this.secondsToWholeFraction(totalSec);
      const result: TemporalResult = {
        numerator: wf.numerator,
        denominator: wf.denominator,
        timebase: 'seconds',
        chronoSeconds: { numerator: cNum / cDiv, denominator: cScale / cDiv },
      };
      this.setLastDuration(result);
      return result;
    }

    const rationalMatch = token.match(/^:([0-9]+)\/([0-9]+)$/);
    if (rationalMatch) {
      const num = parseInt(rationalMatch[1], 10);
      const den = parseInt(rationalMatch[2], 10);
      if (num <= 0 || den <= 0) {
        throw new Error(`Invalid duration token: ${token}`);
      }
      const div = this.gcd(num, den);
      const result: TemporalResult = {
        numerator: num / div,
        denominator: den / div,
        timebase: 'beats',
      };
      this.setLastDuration(result);
      return result;
    }

    const match = token.match(/^:([0-9]+)(\.+)?(?:\*([0-9]+))?$/);
    if (!match) {
      throw new Error(`Invalid duration token: ${token}`);
    }

    const baseDenominator = parseInt(match[1], 10);
    if (baseDenominator <= 0) {
      throw new Error(`Invalid duration token: ${token}`);
    }

    const dots = match[2] ? match[2].length : 0;
    const multiplier = match[3] ? parseInt(match[3], 10) : 1;

    let numerator = 1;
    let denominator = baseDenominator;

    if (dots === 1) {
      numerator = 3;
      denominator = baseDenominator * 2;
    } else if (dots >= 2) {
      const factor = Math.pow(2, dots);
      numerator = factor * 2 - 1;
      denominator = baseDenominator * factor;
    }

    numerator *= multiplier;
    const divisor = this.gcd(numerator, denominator);
    const result: TemporalResult = {
      numerator: numerator / divisor,
      denominator: denominator / divisor,
      timebase: 'beats',
    };

    this.setLastDuration(result);
    return result;
  }
}
