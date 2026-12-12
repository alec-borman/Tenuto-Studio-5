/**
 * src/utils/IntervalTimeIndex.ts
 * Zero-dependency spatial-temporal interval index (`O(N log N)` build, `O(log N + K)` zero-alloc query)
 * and unified `PlayheadBus` / `PlayheadStore` pub/sub primitive for 60–240 Hz UI isolation.
 *
 * ZERO external imports. ZERO `const enum` (`isolatedModules: true`).
 */

export interface PointQueryOptions {
  /** If true (default), matches `end >= t + endEps`; if false, matches `end > t + endEps`. */
  inclusiveEnd?: boolean;
  /** Tolerance added to upper bound of `start` (`start <= t + startEps`). Default `0`. */
  startEps?: number;
  /** Offset added to lower bound of `end` (`end >= t + endEps` or `> t + endEps`). Default `0`. */
  endEps?: number;
}

const BLOCK_SHIFT = 6; // 64
const BLOCK_SIZE = 1 << BLOCK_SHIFT;
const BLOCK_MASK = BLOCK_SIZE - 1;

const SUPER_BLOCK_SHIFT = 12; // 4096
const SUPER_BLOCK_SIZE = 1 << SUPER_BLOCK_SHIFT;
const SUPER_BLOCK_MASK = SUPER_BLOCK_SIZE - 1;

/**
 * Static, cache-friendly TypedArray interval index using sorted `starts`, monotone `prefixMaxEnd`,
 * and 2-level `blockMaxEnd` (64) / `superBlockMaxEnd` (4096) skipping so even a bar-1 drone
 * spanning `[0, 1000]` never degrades point or range queries to `O(N)`.
 */
export class IntervalTimeIndex<T> {
  private readonly items: T[];
  private readonly starts: Float64Array;
  private readonly ends: Float64Array;
  private readonly prefixMaxEnd: Float64Array;
  private readonly blockMaxEnd: Float64Array;
  private readonly superBlockMaxEnd: Float64Array;

  public readonly length: number;
  public readonly maxEnd: number;

  private static readonly EMPTY_INSTANCE = new IntervalTimeIndex<unknown>(
    [],
    () => 0,
    () => 0
  );

  constructor(
    source: readonly T[],
    getStart: (item: T) => number,
    getEnd: (item: T) => number
  ) {
    const n = source.length;
    this.length = n;

    if (n === 0) {
      this.items = [];
      this.starts = new Float64Array(0);
      this.ends = new Float64Array(0);
      this.prefixMaxEnd = new Float64Array(0);
      this.blockMaxEnd = new Float64Array(0);
      this.superBlockMaxEnd = new Float64Array(0);
      this.maxEnd = 0;
      return;
    }

    const rawStarts = new Float64Array(n);
    const rawEnds = new Float64Array(n);
    const order = new Array<number>(n);

    for (let i = 0; i < n; i++) {
      const item = source[i];
      const sRaw = getStart(item);
      const eRaw = getEnd(item);
      const s = Number.isFinite(sRaw) ? sRaw : 0;
      const e = Number.isFinite(eRaw) && eRaw >= s ? eRaw : s;
      rawStarts[i] = s;
      rawEnds[i] = e;
      order[i] = i;
    }

    // Stable deterministic ascending sort by (start, end, originalIndex)
    order.sort((a, b) => rawStarts[a] - rawStarts[b] || rawEnds[a] - rawEnds[b] || a - b);

    const items = new Array<T>(n);
    const starts = new Float64Array(n);
    const ends = new Float64Array(n);
    const prefixMaxEnd = new Float64Array(n);

    const numBlocks = (n + BLOCK_MASK) >>> BLOCK_SHIFT;
    const blockMaxEnd = new Float64Array(numBlocks);
    blockMaxEnd.fill(-Infinity);

    const numSuperBlocks = (n + SUPER_BLOCK_MASK) >>> SUPER_BLOCK_SHIFT;
    const superBlockMaxEnd = new Float64Array(numSuperBlocks);
    superBlockMaxEnd.fill(-Infinity);

    let runningMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const srcIdx = order[i];
      const s = rawStarts[srcIdx];
      const e = rawEnds[srcIdx];
      items[i] = source[srcIdx];
      starts[i] = s;
      ends[i] = e;

      if (e > runningMax) runningMax = e;
      prefixMaxEnd[i] = runningMax;

      const b = i >>> BLOCK_SHIFT;
      if (e > blockMaxEnd[b]) blockMaxEnd[b] = e;

      const sb = i >>> SUPER_BLOCK_SHIFT;
      if (e > superBlockMaxEnd[sb]) superBlockMaxEnd[sb] = e;
    }

    this.items = items;
    this.starts = starts;
    this.ends = ends;
    this.prefixMaxEnd = prefixMaxEnd;
    this.blockMaxEnd = blockMaxEnd;
    this.superBlockMaxEnd = superBlockMaxEnd;
    this.maxEnd = runningMax;
  }

  public static empty<T>(): IntervalTimeIndex<T> {
    return IntervalTimeIndex.EMPTY_INSTANCE as unknown as IntervalTimeIndex<T>;
  }

  public getSortedItems(): readonly T[] {
    return this.items;
  }

  /** First index `i` where `starts[i] > target` (so all indices `< hi` have `starts[i] <= target`). */
  private upperBoundStart(target: number): number {
    const starts = this.starts;
    let lo = 0;
    let hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= target) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /** First index `i` in `[0, limit)` where `prefixMaxEnd[i] >= threshold` (or `>` if `!inclusiveEnd`). */
  private lowerBoundPrefixMaxEnd(threshold: number, limit: number, inclusiveEnd: boolean): number {
    const pMax = this.prefixMaxEnd;
    let lo = 0;
    let hi = limit;
    if (inclusiveEnd) {
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pMax[mid] < threshold) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
    } else {
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pMax[mid] <= threshold) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
    }
    return lo;
  }

  /**
   * Zero-allocation range overlap query (`start <= maxEnd && end >= minStart`).
   * Clears `out.length = 0`, appends matches in deterministic ascending `start` order, and returns count.
   */
  public queryRangeInto(minStart: number, maxEnd: number, out: T[]): number {
    out.length = 0;
    if (
      this.length === 0 ||
      Number.isNaN(minStart) ||
      Number.isNaN(maxEnd) ||
      maxEnd < minStart
    ) {
      return 0;
    }

    const hi = this.upperBoundStart(maxEnd);
    if (hi === 0 || this.prefixMaxEnd[hi - 1] < minStart) {
      return 0;
    }

    const minIdx = this.lowerBoundPrefixMaxEnd(minStart, hi, true);
    const items = this.items;
    const ends = this.ends;
    let count = 0;

    if (hi - minIdx <= BLOCK_SIZE) {
      for (let i = minIdx; i < hi; i++) {
        if (ends[i] >= minStart) {
          out.push(items[i]);
          count++;
        }
      }
      return count;
    }

    const blockMax = this.blockMaxEnd;
    const superMax = this.superBlockMaxEnd;
    let i = minIdx;
    while (i < hi) {
      if (
        (i & SUPER_BLOCK_MASK) === 0 &&
        i + SUPER_BLOCK_SIZE <= hi &&
        superMax[i >>> SUPER_BLOCK_SHIFT] < minStart
      ) {
        i += SUPER_BLOCK_SIZE;
        continue;
      }
      if (
        (i & BLOCK_MASK) === 0 &&
        i + BLOCK_SIZE <= hi &&
        blockMax[i >>> BLOCK_SHIFT] < minStart
      ) {
        i += BLOCK_SIZE;
        continue;
      }
      if (ends[i] >= minStart) {
        out.push(items[i]);
        count++;
      }
      i++;
    }

    return count;
  }

  /** Convenience wrapper returning `out` (or a newly allocated array if `out` is omitted). */
  public queryRange(minStart: number, maxEnd: number, out?: T[]): T[] {
    const target = out ?? [];
    this.queryRangeInto(minStart, maxEnd, target);
    return target;
  }

  /** Zero-allocation callback range overlap query (`start <= maxEnd && end >= minStart`). */
  public forEachInRange(minStart: number, maxEnd: number, visitor: (item: T) => void): number {
    if (
      this.length === 0 ||
      Number.isNaN(minStart) ||
      Number.isNaN(maxEnd) ||
      maxEnd < minStart
    ) {
      return 0;
    }

    const hi = this.upperBoundStart(maxEnd);
    if (hi === 0 || this.prefixMaxEnd[hi - 1] < minStart) {
      return 0;
    }

    const minIdx = this.lowerBoundPrefixMaxEnd(minStart, hi, true);
    const items = this.items;
    const ends = this.ends;
    let count = 0;

    if (hi - minIdx <= BLOCK_SIZE) {
      for (let i = minIdx; i < hi; i++) {
        if (ends[i] >= minStart) {
          visitor(items[i]);
          count++;
        }
      }
      return count;
    }

    const blockMax = this.blockMaxEnd;
    const superMax = this.superBlockMaxEnd;
    let i = minIdx;
    while (i < hi) {
      if (
        (i & SUPER_BLOCK_MASK) === 0 &&
        i + SUPER_BLOCK_SIZE <= hi &&
        superMax[i >>> SUPER_BLOCK_SHIFT] < minStart
      ) {
        i += SUPER_BLOCK_SIZE;
        continue;
      }
      if (
        (i & BLOCK_MASK) === 0 &&
        i + BLOCK_SIZE <= hi &&
        blockMax[i >>> BLOCK_SHIFT] < minStart
      ) {
        i += BLOCK_SIZE;
        continue;
      }
      if (ends[i] >= minStart) {
        visitor(items[i]);
        count++;
      }
      i++;
    }

    return count;
  }

  /** Zero-allocation point overlap query. Clears `out.length = 0`, returns match count. */
  public queryPointInto(t: number, out: T[], opts?: PointQueryOptions): number {
    out.length = 0;
    if (this.length === 0 || Number.isNaN(t)) {
      return 0;
    }

    const inclusiveEnd = opts?.inclusiveEnd !== false;
    const startLimit = t + (opts?.startEps ?? 0);
    const endThreshold = t + (opts?.endEps ?? 0);

    const hi = this.upperBoundStart(startLimit);
    if (hi === 0) return 0;

    const pMaxHi = this.prefixMaxEnd[hi - 1];
    if (inclusiveEnd ? pMaxHi < endThreshold : pMaxHi <= endThreshold) {
      return 0;
    }

    const minIdx = this.lowerBoundPrefixMaxEnd(endThreshold, hi, inclusiveEnd);
    const items = this.items;
    const ends = this.ends;
    let count = 0;

    if (hi - minIdx <= BLOCK_SIZE) {
      if (inclusiveEnd) {
        for (let i = minIdx; i < hi; i++) {
          if (ends[i] >= endThreshold) {
            out.push(items[i]);
            count++;
          }
        }
      } else {
        for (let i = minIdx; i < hi; i++) {
          if (ends[i] > endThreshold) {
            out.push(items[i]);
            count++;
          }
        }
      }
      return count;
    }

    const blockMax = this.blockMaxEnd;
    const superMax = this.superBlockMaxEnd;
    let i = minIdx;
    if (inclusiveEnd) {
      while (i < hi) {
        if (
          (i & SUPER_BLOCK_MASK) === 0 &&
          i + SUPER_BLOCK_SIZE <= hi &&
          superMax[i >>> SUPER_BLOCK_SHIFT] < endThreshold
        ) {
          i += SUPER_BLOCK_SIZE;
          continue;
        }
        if (
          (i & BLOCK_MASK) === 0 &&
          i + BLOCK_SIZE <= hi &&
          blockMax[i >>> BLOCK_SHIFT] < endThreshold
        ) {
          i += BLOCK_SIZE;
          continue;
        }
        if (ends[i] >= endThreshold) {
          out.push(items[i]);
          count++;
        }
        i++;
      }
    } else {
      while (i < hi) {
        if (
          (i & SUPER_BLOCK_MASK) === 0 &&
          i + SUPER_BLOCK_SIZE <= hi &&
          superMax[i >>> SUPER_BLOCK_SHIFT] <= endThreshold
        ) {
          i += SUPER_BLOCK_SIZE;
          continue;
        }
        if (
          (i & BLOCK_MASK) === 0 &&
          i + BLOCK_SIZE <= hi &&
          blockMax[i >>> BLOCK_SHIFT] <= endThreshold
        ) {
          i += BLOCK_SIZE;
          continue;
        }
        if (ends[i] > endThreshold) {
          out.push(items[i]);
          count++;
        }
        i++;
      }
    }

    return count;
  }

  /** Convenience wrapper returning `out` (or a new array if `out` is omitted). */
  public queryPoint(t: number, opts?: PointQueryOptions, out?: T[]): T[] {
    const target = out ?? [];
    this.queryPointInto(t, target, opts);
    return target;
  }

  /** Zero-allocation callback point overlap query. Returns match count. */
  public forEachAtPoint(
    t: number,
    visitor: (item: T) => void,
    opts?: PointQueryOptions
  ): number {
    if (this.length === 0 || Number.isNaN(t)) {
      return 0;
    }

    const inclusiveEnd = opts?.inclusiveEnd !== false;
    const startLimit = t + (opts?.startEps ?? 0);
    const endThreshold = t + (opts?.endEps ?? 0);

    const hi = this.upperBoundStart(startLimit);
    if (hi === 0) return 0;

    const pMaxHi = this.prefixMaxEnd[hi - 1];
    if (inclusiveEnd ? pMaxHi < endThreshold : pMaxHi <= endThreshold) {
      return 0;
    }

    const minIdx = this.lowerBoundPrefixMaxEnd(endThreshold, hi, inclusiveEnd);
    const items = this.items;
    const ends = this.ends;
    let count = 0;

    if (hi - minIdx <= BLOCK_SIZE) {
      if (inclusiveEnd) {
        for (let i = minIdx; i < hi; i++) {
          if (ends[i] >= endThreshold) {
            visitor(items[i]);
            count++;
          }
        }
      } else {
        for (let i = minIdx; i < hi; i++) {
          if (ends[i] > endThreshold) {
            visitor(items[i]);
            count++;
          }
        }
      }
      return count;
    }

    const blockMax = this.blockMaxEnd;
    const superMax = this.superBlockMaxEnd;
    let i = minIdx;
    if (inclusiveEnd) {
      while (i < hi) {
        if (
          (i & SUPER_BLOCK_MASK) === 0 &&
          i + SUPER_BLOCK_SIZE <= hi &&
          superMax[i >>> SUPER_BLOCK_SHIFT] < endThreshold
        ) {
          i += SUPER_BLOCK_SIZE;
          continue;
        }
        if (
          (i & BLOCK_MASK) === 0 &&
          i + BLOCK_SIZE <= hi &&
          blockMax[i >>> BLOCK_SHIFT] < endThreshold
        ) {
          i += BLOCK_SIZE;
          continue;
        }
        if (ends[i] >= endThreshold) {
          visitor(items[i]);
          count++;
        }
        i++;
      }
    } else {
      while (i < hi) {
        if (
          (i & SUPER_BLOCK_MASK) === 0 &&
          i + SUPER_BLOCK_SIZE <= hi &&
          superMax[i >>> SUPER_BLOCK_SHIFT] <= endThreshold
        ) {
          i += SUPER_BLOCK_SIZE;
          continue;
        }
        if (
          (i & BLOCK_MASK) === 0 &&
          i + BLOCK_SIZE <= hi &&
          blockMax[i >>> BLOCK_SHIFT] <= endThreshold
        ) {
          i += BLOCK_SIZE;
          continue;
        }
        if (ends[i] > endThreshold) {
          visitor(items[i]);
          count++;
        }
        i++;
      }
    }

    return count;
  }
}

/* =========================================================================
 * Unified Zero-Allocation PlayheadBus (aliased as PlayheadStore)
 * ========================================================================= */

export interface PlayheadSnapshot {
  isPlaying: boolean;
  /** Quarter beats (4 = 1 whole note in 4/4) */
  quarterBeat: number;
  /** Whole notes (`quarterBeat * 0.25`) */
  wholeNote: number;
  totalQuarterBeats: number;
  /** Audio timeline position in seconds */
  seconds: number;
  totalDurationSec: number;
  tempoBpm: number;
  /** Hysteresis-stabilized VSync display refresh rate (Hz) */
  refreshRateHz: number;
  /** 1-based measure number: `Math.floor(quarterBeat / 4) + 1` */
  measureNumber: number;
  /** 1-based integer beat in measure (1..4): `Math.floor(quarterBeat % 4) + 1` */
  beatInMeasure: number;
  /** Monotonically incremented on explicit seek / stop / playState flip */
  generation: number;
  /** Monotonic publish counter */
  seq: number;
}

export interface PlayheadPublishInput {
  isPlaying?: boolean;
  quarterBeat?: number;
  /** Compatibility alias for `quarterBeat` */
  currentQuarterBeat?: number;
  totalQuarterBeats?: number;
  seconds?: number;
  /** Compatibility alias for `seconds` */
  currentTimeSec?: number;
  totalDurationSec?: number;
  tempoBpm?: number;
  /** Compatibility alias for `tempoBpm` */
  currentTempoBpm?: number;
  refreshRateHz?: number;
  /** Compatibility alias for `refreshRateHz` */
  currentRefreshRateHz?: number;
  /** Set true on explicit seek/stop/start to notify all listener tiers unconditionally */
  forceNotify?: boolean;
}

export type PlayheadListener = (snapshot: Readonly<PlayheadSnapshot>) => void;

export class PlayheadBus {
  // Single mutable snapshot object: zero per-frame heap allocations at 60–240 Hz
  private readonly state: PlayheadSnapshot = {
    isPlaying: false,
    quarterBeat: 0,
    wholeNote: 0,
    totalQuarterBeats: 4,
    seconds: 0,
    totalDurationSec: 0,
    tempoBpm: 120,
    refreshRateHz: 60,
    measureNumber: 1,
    beatInMeasure: 1,
    generation: 0,
    seq: 0,
  };

  private readonly frameListeners = new Set<PlayheadListener>();
  private readonly beatListeners = new Set<PlayheadListener>();
  private readonly measureListeners = new Set<PlayheadListener>();
  private readonly transportMetaListeners = new Set<PlayheadListener>();

  // Hysteresis state for refresh-rate jitter suppression (e.g. 59 <-> 60 or 119 <-> 120)
  private pendingHzCandidate: number | null = null;
  private pendingHzStreak = 0;

  public getSnapshot(): Readonly<PlayheadSnapshot> {
    return this.state;
  }

  public get listenerCount(): number {
    return (
      this.frameListeners.size +
      this.beatListeners.size +
      this.measureListeners.size +
      this.transportMetaListeners.size
    );
  }

  /** Alias for `subscribeFrame` (60–240 Hz VSync imperative cursors). */
  public subscribe(listener: PlayheadListener, emitImmediate: boolean = false): () => void {
    return this.subscribeFrame(listener, emitImmediate);
  }

  /** 60–240 Hz VSync tier: imperative SVG/DOM playhead cursors & active-note index queries. */
  public subscribeFrame(listener: PlayheadListener, emitImmediate: boolean = false): () => void {
    this.frameListeners.add(listener);
    if (emitImmediate) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors
      }
    }
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  /** ~2–4 Hz: fires ONLY on integer `(measureNumber, beatInMeasure)` change, `isPlaying` flip, or `forceNotify`. */
  public subscribeBeat(listener: PlayheadListener, emitImmediate: boolean = false): () => void {
    this.beatListeners.add(listener);
    if (emitImmediate) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors
      }
    }
    return () => {
      this.beatListeners.delete(listener);
    };
  }

  /** ~0.5–1 Hz: fires ONLY on integer `measureNumber` change, `isPlaying` flip, or `forceNotify`. */
  public subscribeMeasure(listener: PlayheadListener, emitImmediate: boolean = false): () => void {
    this.measureListeners.add(listener);
    if (emitImmediate) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors
      }
    }
    return () => {
      this.measureListeners.delete(listener);
    };
  }

  /** Low-freq: fires ONLY on `isPlaying` flip, `tempoBpm` change, 2-frame hysteresis `refreshRateHz` change, or `forceNotify`. */
  public subscribeTransportMeta(
    listener: PlayheadListener,
    emitImmediate: boolean = false
  ): () => void {
    this.transportMetaListeners.add(listener);
    if (emitImmediate) {
      try {
        listener(this.state);
      } catch {
        // Isolate subscriber errors
      }
    }
    return () => {
      this.transportMetaListeners.delete(listener);
    };
  }

  /** Zero-alloc positional fast path for 60–240 Hz ticks. */
  public publish(
    quarterBeat: number,
    isPlaying: boolean,
    seconds?: number,
    tempoBpm?: number,
    refreshRateHz?: number,
    totalQuarterBeats?: number,
    totalDurationSec?: number
  ): void;
  /** Object overload for low-frequency control transitions (seek/stop/reset/tests). */
  public publish(input: PlayheadPublishInput): void;
  public publish(
    first: number | PlayheadPublishInput,
    isPlayingArg?: boolean,
    secondsArg?: number,
    tempoBpmArg?: number,
    refreshRateHzArg?: number,
    totalQuarterBeatsArg?: number,
    totalDurationSecArg?: number
  ): void {
    const s = this.state;
    const prevPlaying = s.isPlaying;
    const prevMeasure = s.measureNumber;
    const prevBeat = s.beatInMeasure;
    const prevTempo = s.tempoBpm;
    const prevHz = s.refreshRateHz;

    let forced = false;
    let nextHz: number | undefined;

    if (typeof first === 'number') {
      const qb = first > 0 && Number.isFinite(first) ? first : 0;
      s.quarterBeat = qb;
      s.wholeNote = qb * 0.25;
      s.measureNumber = Math.floor(qb / 4) + 1;
      s.beatInMeasure = Math.floor(qb % 4) + 1;
      s.isPlaying = Boolean(isPlayingArg);
      if (secondsArg !== undefined && Number.isFinite(secondsArg)) {
        s.seconds = secondsArg > 0 ? secondsArg : 0;
      }
      if (tempoBpmArg !== undefined && tempoBpmArg > 0 && Number.isFinite(tempoBpmArg)) {
        s.tempoBpm = tempoBpmArg;
      }
      if (
        totalQuarterBeatsArg !== undefined &&
        totalQuarterBeatsArg > 0 &&
        Number.isFinite(totalQuarterBeatsArg)
      ) {
        s.totalQuarterBeats = totalQuarterBeatsArg;
      }
      if (
        totalDurationSecArg !== undefined &&
        totalDurationSecArg >= 0 &&
        Number.isFinite(totalDurationSecArg)
      ) {
        s.totalDurationSec = totalDurationSecArg;
      }
      nextHz = refreshRateHzArg;
    } else if (first) {
      if (first.isPlaying !== undefined) {
        s.isPlaying = first.isPlaying;
      }
      const qbIn = first.quarterBeat ?? first.currentQuarterBeat;
      if (qbIn !== undefined && Number.isFinite(qbIn)) {
        const qb = qbIn > 0 ? qbIn : 0;
        s.quarterBeat = qb;
        s.wholeNote = qb * 0.25;
        s.measureNumber = Math.floor(qb / 4) + 1;
        s.beatInMeasure = Math.floor(qb % 4) + 1;
      }
      if (
        first.totalQuarterBeats !== undefined &&
        first.totalQuarterBeats > 0 &&
        Number.isFinite(first.totalQuarterBeats)
      ) {
        s.totalQuarterBeats = first.totalQuarterBeats;
      }
      const secIn = first.seconds ?? first.currentTimeSec;
      if (secIn !== undefined && Number.isFinite(secIn)) {
        s.seconds = secIn > 0 ? secIn : 0;
      }
      if (
        first.totalDurationSec !== undefined &&
        first.totalDurationSec >= 0 &&
        Number.isFinite(first.totalDurationSec)
      ) {
        s.totalDurationSec = first.totalDurationSec;
      }
      const tempoIn = first.tempoBpm ?? first.currentTempoBpm;
      if (tempoIn !== undefined && tempoIn > 0 && Number.isFinite(tempoIn)) {
        s.tempoBpm = tempoIn;
      }
      nextHz = first.refreshRateHz ?? first.currentRefreshRateHz;
      forced = Boolean(first.forceNotify);
    }

    // 2-frame refresh-rate hysteresis while playing to suppress 59<->60 / 119<->120 jitter
    if (nextHz !== undefined && nextHz > 0 && Number.isFinite(nextHz)) {
      if (!s.isPlaying || forced) {
        s.refreshRateHz = nextHz;
        this.pendingHzCandidate = null;
        this.pendingHzStreak = 0;
      } else if (nextHz !== s.refreshRateHz) {
        if (this.pendingHzCandidate === nextHz) {
          this.pendingHzStreak++;
          if (this.pendingHzStreak >= 2) {
            s.refreshRateHz = nextHz;
            this.pendingHzCandidate = null;
            this.pendingHzStreak = 0;
          }
        } else {
          this.pendingHzCandidate = nextHz;
          this.pendingHzStreak = 1;
        }
      } else {
        this.pendingHzCandidate = null;
        this.pendingHzStreak = 0;
      }
    }

    s.seq++;
    const playStateChanged = s.isPlaying !== prevPlaying;
    if (forced || playStateChanged) {
      s.generation++;
    }

    // 1. Frame listeners (60–240 Hz imperative cursors)
    if (this.frameListeners.size > 0) {
      for (const fn of this.frameListeners) {
        try {
          fn(s);
        } catch {
          // Isolate subscriber errors
        }
      }
    }

    // 2. Integer beat listeners (~2–4 Hz: Transport M:B, Mixer meter tick)
    if (
      this.beatListeners.size > 0 &&
      (forced || playStateChanged || s.measureNumber !== prevMeasure || s.beatInMeasure !== prevBeat)
    ) {
      for (const fn of this.beatListeners) {
        try {
          fn(s);
        } catch {
          // Isolate subscriber errors
        }
      }
    }

    // 3. Integer measure listeners (~0.5–1 Hz: CodeEditor active-measure scroll)
    if (
      this.measureListeners.size > 0 &&
      (forced || playStateChanged || s.measureNumber !== prevMeasure)
    ) {
      for (const fn of this.measureListeners) {
        try {
          fn(s);
        } catch {
          // Isolate subscriber errors
        }
      }
    }

    // 4. Transport metadata listeners (isPlaying flip, tempo change, stabilized Hz change)
    if (
      this.transportMetaListeners.size > 0 &&
      (forced || playStateChanged || s.tempoBpm !== prevTempo || s.refreshRateHz !== prevHz)
    ) {
      for (const fn of this.transportMetaListeners) {
        try {
          fn(s);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  public seek(quarterBeat: number, seconds: number = 0): void {
    this.publish({
      quarterBeat: Math.max(0, quarterBeat),
      seconds: Math.max(0, seconds),
      forceNotify: true,
    });
  }

  public reset(baseTempoBpm?: number): void {
    if (baseTempoBpm && baseTempoBpm > 0) {
      this.publish({
        isPlaying: false,
        quarterBeat: 0,
        seconds: 0,
        tempoBpm: baseTempoBpm,
        forceNotify: true,
      });
    } else {
      this.publish({
        isPlaying: false,
        quarterBeat: 0,
        seconds: 0,
        forceNotify: true,
      });
    }
  }
}

export { PlayheadBus as PlayheadStore };

export const globalPlayheadBus = new PlayheadBus();
