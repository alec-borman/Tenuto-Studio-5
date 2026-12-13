export interface PointQueryOptions {
  inclusiveEnd?: boolean;
  startEps?: number;
  endEps?: number;
}

export class IntervalTimeIndex<T> {
  private readonly items: T[];
  private readonly starts: Float64Array;
  private readonly ends: Float64Array;
  private readonly prefixMaxEnd: Float64Array;
  public readonly length: number;
  public readonly maxEnd: number;

  constructor(source: readonly T[], getStart: (item: T) => number, getEnd: (item: T) => number) {
    const decorated = source.map((item) => {
      const s = getStart(item);
      const e = Math.max(s, getEnd(item));
      return { item, s: Number.isFinite(s) ? s : 0, e: Number.isFinite(e) ? e : 0 };
    });
    decorated.sort((a, b) => a.s - b.s || a.e - b.e);
    const n = decorated.length;
    this.length = n;
    this.items = new Array(n);
    this.starts = new Float64Array(n);
    this.ends = new Float64Array(n);
    this.prefixMaxEnd = new Float64Array(n);
    let maxE = 0;
    for (let i = 0; i < n; i++) {
      this.items[i] = decorated[i].item;
      this.starts[i] = decorated[i].s;
      this.ends[i] = decorated[i].e;
      if (decorated[i].e > maxE) maxE = decorated[i].e;
      this.prefixMaxEnd[i] = maxE;
    }
    this.maxEnd = maxE;
  }

  public static fromEvents<E extends { startTime?: { numerator: number; denominator: number }; duration?: { numerator: number; denominator: number } }>(
    events: readonly E[]
  ): IntervalTimeIndex<{ event: E; startWhole: number; endWhole: number }> {
    const wrapped = events.map((event) => {
      const st = event.startTime ? event.startTime.numerator / Math.max(1, event.startTime.denominator) : 0;
      const dur = event.duration ? event.duration.numerator / Math.max(1, event.duration.denominator) : 0.25;
      return { event, startWhole: st, endWhole: st + dur };
    });
    return new IntervalTimeIndex(wrapped, (w) => w.startWhole, (w) => w.endWhole);
  }

  public getSortedItems(): readonly T[] { return this.items; }

  private upperBoundStart(target: number): number {
    let lo = 0, hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.starts[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  public queryRangeInto(minStart: number, maxEnd: number, out: T[]): T[] {
    out.length = 0;
    if (this.length === 0 || maxEnd < this.starts[0] || minStart > this.maxEnd) return out;
    const upper = this.upperBoundStart(maxEnd);
    for (let i = upper - 1; i >= 0; i--) {
      if (this.prefixMaxEnd[i] < minStart) break;
      if (this.ends[i] >= minStart) out.push(this.items[i]);
    }
    out.reverse();
    return out;
  }

  public queryRange(minStart: number, maxEnd: number, out: T[] = []): T[] {
    return this.queryRangeInto(minStart, maxEnd, out);
  }

  public forEachInRange(minStart: number, maxEnd: number, visitor: (item: T) => void): void {
    for (const item of this.queryRange(minStart, maxEnd)) visitor(item);
  }

  public queryPointInto(t: number, out: T[], opts?: PointQueryOptions): T[] {
    const sEps = opts?.startEps ?? 0;
    const eEps = opts?.endEps ?? 0;
    const inc = opts?.inclusiveEnd !== false;
    out.length = 0;
    if (this.length === 0) return out;
    const upper = this.upperBoundStart(t + sEps);
    for (let i = upper - 1; i >= 0; i--) {
      if (this.prefixMaxEnd[i] < t - eEps) break;
      const e = this.ends[i];
      if (inc ? e >= t - eEps : e > t - eEps) out.push(this.items[i]);
    }
    out.reverse();
    return out;
  }

  public queryPoint(t: number, opts?: PointQueryOptions, out: T[] = []): T[] {
    return this.queryPointInto(t, out, opts);
  }

  public forEachAtPoint(t: number, visitor: (item: T) => void, opts?: PointQueryOptions): void {
    for (const item of this.queryPoint(t, opts)) visitor(item);
  }
}

export interface PlayheadSnapshot {
  quarterBeat: number;
  isPlaying: boolean;
  seconds: number;
  tempoBpm: number;
  refreshRateHz: number;
  totalQuarterBeats: number;
  totalDurationSec: number;
  measureIndex: number;
  beatIndex: number;
}

export interface PlayheadPublishInput {
  quarterBeat: number;
  isPlaying: boolean;
  seconds?: number;
  tempoBpm?: number;
  refreshRateHz?: number;
  totalQuarterBeats?: number;
  totalDurationSec?: number;
}

export type PlayheadListener = (snapshot: Readonly<PlayheadSnapshot>) => void;

export class PlayheadBus {
  private snap: PlayheadSnapshot = {
    quarterBeat: 0, isPlaying: false, seconds: 0, tempoBpm: 120,
    refreshRateHz: 60, totalQuarterBeats: 0, totalDurationSec: 0,
    measureIndex: 0, beatIndex: 0,
  };
  private frameListeners = new Set<PlayheadListener>();
  private beatListeners = new Set<PlayheadListener>();
  private measureListeners = new Set<PlayheadListener>();
  private metaListeners = new Set<PlayheadListener>();

  public getSnapshot(): Readonly<PlayheadSnapshot> { return this.snap; }

  private add(set: Set<PlayheadListener>, fn: PlayheadListener, immediate: boolean): () => void {
    set.add(fn);
    if (immediate) fn(this.snap);
    return () => { set.delete(fn); };
  }

  public subscribe(listener: PlayheadListener, emitImmediate = false): () => void {
    return this.add(this.frameListeners, listener, emitImmediate);
  }
  public subscribeFrame(listener: PlayheadListener, emitImmediate = false): () => void {
    return this.add(this.frameListeners, listener, emitImmediate);
  }
  public subscribeBeat(listener: PlayheadListener, emitImmediate = false): () => void {
    return this.add(this.beatListeners, listener, emitImmediate);
  }
  public subscribeMeasure(listener: PlayheadListener, emitImmediate = false): () => void {
    return this.add(this.measureListeners, listener, emitImmediate);
  }
  public subscribeTransportMeta(listener: PlayheadListener, emitImmediate = false): () => void {
    return this.add(this.metaListeners, listener, emitImmediate);
  }

  public publish(
    first: number | PlayheadPublishInput,
    isPlayingArg?: boolean,
    secondsArg?: number,
    tempoBpmArg?: number,
    refreshRateHzArg?: number,
    totalQuarterBeatsArg?: number,
    totalDurationSecArg?: number
  ): void {
    const prev = this.snap;
    const inp: PlayheadPublishInput = typeof first === 'number'
      ? {
          quarterBeat: first,
          isPlaying: Boolean(isPlayingArg),
          seconds: secondsArg,
          tempoBpm: tempoBpmArg,
          refreshRateHz: refreshRateHzArg,
          totalQuarterBeats: totalQuarterBeatsArg,
          totalDurationSec: totalDurationSecArg,
        }
      : first;

    const qb = Math.max(0, Number.isFinite(inp.quarterBeat) ? inp.quarterBeat : 0);
    const next: PlayheadSnapshot = {
      quarterBeat: qb,
      isPlaying: Boolean(inp.isPlaying),
      seconds: inp.seconds ?? prev.seconds,
      tempoBpm: inp.tempoBpm ?? prev.tempoBpm,
      refreshRateHz: inp.refreshRateHz ?? prev.refreshRateHz,
      totalQuarterBeats: inp.totalQuarterBeats ?? prev.totalQuarterBeats,
      totalDurationSec: inp.totalDurationSec ?? prev.totalDurationSec,
      measureIndex: Math.floor(qb / 4),
      beatIndex: Math.floor(qb),
    };
    this.snap = next;
    for (const fn of this.frameListeners) fn(next);
    if (next.beatIndex !== prev.beatIndex || next.isPlaying !== prev.isPlaying) {
      for (const fn of this.beatListeners) fn(next);
    }
    if (next.measureIndex !== prev.measureIndex || next.isPlaying !== prev.isPlaying) {
      for (const fn of this.measureListeners) fn(next);
    }
    if (next.isPlaying !== prev.isPlaying || next.tempoBpm !== prev.tempoBpm || next.refreshRateHz !== prev.refreshRateHz) {
      for (const fn of this.metaListeners) fn(next);
    }
  }

  public seek(quarterBeat: number, seconds = 0): void {
    this.publish({ quarterBeat, seconds, isPlaying: this.snap.isPlaying });
  }

  public reset(baseTempoBpm = 120): void {
    this.publish({ quarterBeat: 0, seconds: 0, isPlaying: false, tempoBpm: baseTempoBpm });
  }
}
