/**
 * src/audio/orchestra/OpfsSampleCache.ts
 * Multi-tier compact Int16 PCM sample cache:
 *   L1 Bounded RAM LRU (default 48 MiB Int16 = 50% RAM cut vs Float32 [MGC-09])
 *   -> Tier 1: OPFS (Safari `createWritable` guard + `finally` probe cleanup [SE-05])
 *   -> Tier 2a: CacheStorage (`https://tenuto.local/sfz-pcm/` synthetic key [SE-05])
 *   -> Tier 2b: IndexedDB (getter try/catch + timeout/onblocked guard [SE-05, SE-07])
 *   -> Tier 3: Memory-LRU only (Electron file://, Safari private, jsdom/Node)
 *
 * Includes TS5P 32-byte binary codec, pre-skip trimmer, and off-thread Blob Worker
 * Float32 -> Int16 TPDF dither quantizer (`>>> 0` unsigned LCG [V-10]) with sync fallback.
 */

import {
  CompactInt16Sample,
  TS5P_FLAG,
  TS5P_FORMAT_VERSION,
  TS5P_HEADER_BYTES,
  TS5P_MAGIC,
} from './SfzManifestTypes';

export type CacheTier = 'opfs' | 'cache-storage' | 'indexeddb' | 'memory-lru';

export interface OpfsSampleCacheConfig {
  packVersion: string;
  /** Default 48 MiB Int16 PCM cap (MGC-09). */
  maxMemoryBytes?: number;
  /** Default 512 MiB persistent disk cap. */
  maxDiskBytes?: number;
  /** Enable Blob Web Worker for off-thread Float32->Int16 quantization (auto-falls back in jsdom/Node). */
  useWorker?: boolean;
  /** Optional override for testing tier fallback behavior. */
  preferredTier?: CacheTier;
  /** Optional hook invoked when an entry is evicted from L1 RAM (prevents engine dual-pinning [MGC-09]). */
  onEvict?: (key: string) => void;
}

export interface OpfsSampleCacheStats {
  activeTier: CacheTier;
  memoryBytes: number;
  maxMemoryBytes: number;
  memoryEntries: number;
  diskBytes: number;
  hits: number;
  misses: number;
  evictions: number;
  workerActive: boolean;
}

export interface QuantizeOptions {
  preSkipSamples?: number;
  dither?: boolean;
  ditherSeed?: number;
  /** Loop start frame index (-1 if none). */
  loopStart?: number;
  /** Exclusive loop end frame index (-1 if none). */
  loopEnd?: number;
  /**
   * If true, `loopStart`/`loopEnd` are in pre-trim coordinates and will be shifted by `-skip`.
   * Default `false` (post-trim coordinates per SfzRegion spec [V-09]).
   */
  loopIndicesArePreTrim?: boolean;
  isProcedural?: boolean;
}

export const DEFAULT_OPFS_MAX_MEMORY_BYTES = 48 * 1024 * 1024; // 48 MiB Int16 cap (MGC-09)
export const DEFAULT_OPFS_MAX_DISK_BYTES = 512 * 1024 * 1024;  // 512 MiB persistent cap

const OPFS_DIR_NAME = 'tenuto-sfz-pcm-v1';
const OPFS_META_FILE = '_meta.json';
const CACHE_STORAGE_PREFIX = 'tenuto-sfz-pcm-';
const CACHE_SYNTHETIC_ORIGIN = 'https://tenuto.local/sfz-pcm/';
const IDB_NAME = 'tenuto-sfz-pcm-db';
const IDB_STORE = 'samples';

/**
 * Safe headless / test environment detector (ZERO bare `process.env` [SE-02]).
 */
export function isHeadlessTestEnv(): boolean {
  const hasNodeTestEnv =
    typeof process !== 'undefined' &&
    typeof process.env !== 'undefined' &&
    Boolean(process.env.VITEST || process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test');
  const isJsdom =
    typeof navigator !== 'undefined' &&
    typeof navigator.userAgent === 'string' &&
    /jsdom/i.test(navigator.userAgent);
  return hasNodeTestEnv || isJsdom || typeof window === 'undefined';
}

function dualFnv1a64Hex(raw: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x84222325 >>> 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ Math.imul(i + 1, 0x9e3779b1);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b) >>> 0;
  h1 = (h1 ^ (h1 >>> 13)) >>> 0;
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0xc2b2ae35) >>> 0;
  h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function sanitizeSegment(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_') || 'x';
  if (clean.length <= 60) return clean;
  return `${clean.slice(0, 44)}_${dualFnv1a64Hex(raw)}`;
}

function toOpfsFilename(key: string): string {
  const clean = key.replace(/[^a-zA-Z0-9_-]/g, '_') || 'x';
  if (clean.length <= 60 && clean === key) {
    return `${clean}.ts5p`;
  }
  return `${clean.slice(0, 44)}_${dualFnv1a64Hex(key)}.ts5p`;
}

export function buildSampleCacheKey(
  packVersion: string,
  instrumentId: string,
  regionId: string,
  sha256: string
): string {
  const shortHash = sanitizeSegment((sha256 || '0000000000000000').slice(0, 16));
  return `${sanitizeSegment(packVersion)}__${sanitizeSegment(instrumentId)}__${sanitizeSegment(regionId)}__${shortHash}`;
}

/**
 * Trims leading codec pre-skip frames from planar Float32 channels safely.
 */
export function trimPreSkip(
  channelsFloat32: readonly Float32Array[],
  preSkipSamples: number
): Float32Array[] {
  if (!channelsFloat32 || channelsFloat32.length === 0) return [];
  const srcLen = channelsFloat32[0].length;
  const skip = Math.max(0, Math.min(Math.floor(preSkipSamples || 0), Math.max(0, srcLen - 1)));
  if (skip === 0) {
    return channelsFloat32.map((ch) => ch);
  }
  return channelsFloat32.map((ch) => ch.subarray(skip));
}

/**
 * Deterministic Float32 -> Int16 PCM quantizer with 1-LSB TPDF dither (`>>> 0` unsigned LCG [V-10])
 * and optional pre-skip trimming & loop bound clamping [V-09].
 */
export function quantizeFloat32ToInt16Sync(
  channelsFloat32: readonly Float32Array[],
  sampleRate: number,
  options: QuantizeOptions = {}
): CompactInt16Sample {
  const chCount: 1 | 2 = channelsFloat32.length >= 2 ? 2 : 1;
  const srcL = channelsFloat32[0] ?? new Float32Array(0);
  const srcR = chCount === 2 ? channelsFloat32[1] : null;
  const srcLen = srcR ? Math.min(srcL.length, srcR.length) : srcL.length;

  const rawSkip = Math.max(0, Math.floor(options.preSkipSamples ?? 0));
  const skip = srcLen > 0 ? Math.min(rawSkip, Math.max(0, srcLen - 1)) : 0;
  const outFrames = Math.max(0, srcLen - skip);

  const left = new Int16Array(outFrames);
  const right = chCount === 2 ? new Int16Array(outFrames) : null;
  const useDither = options.dither !== false;

  let rng = (options.ditherSeed ?? 0x9e3779b9) | 0;
  const INV_32768 = 1 / 32768;

  for (let i = 0; i < outFrames; i++) {
    let vL = srcL[skip + i];
    if (!Number.isFinite(vL)) vL = 0;
    if (useDither) {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      const u1 = (rng >>> 0) / 4294967296 - 0.5;
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      const u2 = (rng >>> 0) / 4294967296 - 0.5;
      vL += (u1 + u2) * INV_32768;
    }
    if (vL > 1) vL = 1;
    else if (vL < -1) vL = -1;
    let qL = Math.round(vL * 32768);
    if (qL > 32767) qL = 32767;
    else if (qL < -32768) qL = -32768;
    left[i] = qL;

    if (right && srcR) {
      let vR = srcR[skip + i];
      if (!Number.isFinite(vR)) vR = 0;
      if (useDither) {
        rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
        const u1 = (rng >>> 0) / 4294967296 - 0.5;
        rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
        const u2 = (rng >>> 0) / 4294967296 - 0.5;
        vR += (u1 + u2) * INV_32768;
      }
      if (vR > 1) vR = 1;
      else if (vR < -1) vR = -1;
      let qR = Math.round(vR * 32768);
      if (qR > 32767) qR = 32767;
      else if (qR < -32768) qR = -32768;
      right[i] = qR;
    }
  }

  let loopStart = options.loopStart !== undefined ? Math.floor(options.loopStart) : -1;
  let loopEnd = options.loopEnd !== undefined ? Math.floor(options.loopEnd) : -1;
  if (options.loopIndicesArePreTrim && skip > 0) {
    if (loopStart >= 0) loopStart -= skip;
    if (loopEnd >= 0) loopEnd -= skip;
  }
  if (loopStart >= 0 && loopEnd > 0 && outFrames > 0) {
    loopStart = Math.max(0, Math.min(loopStart, outFrames - 1));
    loopEnd = Math.max(0, Math.min(loopEnd, outFrames));
    if (loopEnd <= loopStart) {
      loopStart = -1;
      loopEnd = -1;
    }
  } else {
    loopStart = -1;
    loopEnd = -1;
  }

  return {
    sampleRate: sampleRate > 0 ? sampleRate : 48000,
    channels: chCount,
    frameCount: outFrames,
    left,
    right,
    loopStart,
    loopEnd,
    preSkipTrimmed: rawSkip > 0,
    dithered: useDither,
    isProcedural: Boolean(options.isProcedural),
    byteLength: left.byteLength + (right ? right.byteLength : 0),
  };
}

/**
 * Serializes a `CompactInt16Sample` into the 32-byte header + planar Int16 `TS5P` binary wire format.
 */
export function packCompactInt16Sample(sample: CompactInt16Sample): ArrayBuffer {
  const frameCount = sample.frameCount;
  const channels: 1 | 2 = sample.channels === 2 && sample.right ? 2 : 1;
  const totalBytes = TS5P_HEADER_BYTES + frameCount * channels * 2;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);

  view.setUint32(0, TS5P_MAGIC, true);
  view.setUint32(4, TS5P_FORMAT_VERSION, true);
  view.setUint32(8, Math.max(1, Math.round(sample.sampleRate)), true);
  view.setUint32(12, frameCount, true);
  view.setUint32(16, channels, true);
  view.setInt32(20, sample.loopStart, true);
  view.setInt32(24, sample.loopEnd, true);

  let flags = 0;
  if (sample.preSkipTrimmed) flags |= TS5P_FLAG.PRE_SKIP_TRIMMED;
  if (sample.dithered) flags |= TS5P_FLAG.DITHERED;
  if (sample.isProcedural) flags |= TS5P_FLAG.IS_PROCEDURAL;
  view.setUint32(28, flags, true);

  const leftDst = new Int16Array(buf, TS5P_HEADER_BYTES, frameCount);
  leftDst.set(sample.left.subarray(0, frameCount));
  if (channels === 2 && sample.right) {
    const rightDst = new Int16Array(buf, TS5P_HEADER_BYTES + frameCount * 2, frameCount);
    rightDst.set(sample.right.subarray(0, frameCount));
  }

  return buf;
}

/**
 * Deserializes and validates a `TS5P` binary buffer into a `CompactInt16Sample`.
 */
export function unpackCompactInt16Sample(buffer: ArrayBuffer): CompactInt16Sample {
  if (!buffer || buffer.byteLength < TS5P_HEADER_BYTES) {
    throw new Error(`Invalid TS5P buffer: byteLength ${buffer?.byteLength ?? 0} < ${TS5P_HEADER_BYTES}.`);
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== TS5P_MAGIC) {
    throw new Error(`Invalid TS5P magic: 0x${magic.toString(16)}.`);
  }
  const version = view.getUint32(4, true);
  if (version !== TS5P_FORMAT_VERSION) {
    throw new Error(`Unsupported TS5P version: ${version}.`);
  }
  const sampleRate = view.getUint32(8, true);
  const frameCount = view.getUint32(12, true);
  const rawChannels = view.getUint32(16, true);
  if (rawChannels !== 1 && rawChannels !== 2) {
    throw new Error(`Invalid TS5P channel count: ${rawChannels}.`);
  }
  const channels: 1 | 2 = rawChannels;
  if (sampleRate <= 0) {
    throw new Error(`Invalid TS5P sampleRate: ${sampleRate}.`);
  }
  const expectedBytes = TS5P_HEADER_BYTES + frameCount * channels * 2;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(`Invalid TS5P byteLength: got ${buffer.byteLength}, expected ${expectedBytes}.`);
  }

  let loopStart = view.getInt32(20, true);
  let loopEnd = view.getInt32(24, true);
  if (loopStart >= 0 && loopEnd > 0 && frameCount > 0) {
    loopStart = Math.max(0, Math.min(loopStart, frameCount - 1));
    loopEnd = Math.max(0, Math.min(loopEnd, frameCount));
    if (loopEnd <= loopStart) {
      loopStart = -1;
      loopEnd = -1;
    }
  } else {
    loopStart = -1;
    loopEnd = -1;
  }

  const flags = view.getUint32(28, true);

  // Copy into clean standalone Int16Arrays so callers can safely retain/evict independently
  const left = new Int16Array(frameCount);
  left.set(new Int16Array(buffer, TS5P_HEADER_BYTES, frameCount));
  let right: Int16Array | null = null;
  if (channels === 2) {
    right = new Int16Array(frameCount);
    right.set(new Int16Array(buffer, TS5P_HEADER_BYTES + frameCount * 2, frameCount));
  }

  return {
    sampleRate,
    channels,
    frameCount,
    left,
    right,
    loopStart,
    loopEnd,
    preSkipTrimmed: (flags & TS5P_FLAG.PRE_SKIP_TRIMMED) !== 0,
    dithered: (flags & TS5P_FLAG.DITHERED) !== 0,
    isProcedural: (flags & TS5P_FLAG.IS_PROCEDURAL) !== 0,
    byteLength: left.byteLength + (right ? right.byteLength : 0),
  };
}

const QUANTIZE_WORKER_SOURCE = `
self.onmessage = function(e) {
  var d = e.data;
  var srcL = new Float32Array(d.leftBuf);
  var srcR = d.rightBuf ? new Float32Array(d.rightBuf) : null;
  var srcLen = srcR ? Math.min(srcL.length, srcR.length) : srcL.length;
  var rawSkip = Math.max(0, Math.floor(d.preSkipSamples || 0));
  var skip = srcLen > 0 ? Math.min(rawSkip, Math.max(0, srcLen - 1)) : 0;
  var outFrames = Math.max(0, srcLen - skip);
  var left = new Int16Array(outFrames);
  var right = srcR ? new Int16Array(outFrames) : null;
  var useDither = d.dither !== false;
  var rng = (d.ditherSeed || 0x9e3779b9) | 0;
  var INV = 1 / 32768;

  for (var i = 0; i < outFrames; i++) {
    var vL = srcL[skip + i];
    if (!Number.isFinite(vL)) vL = 0;
    if (useDither) {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      var u1 = ((rng >>> 0) / 4294967296) - 0.5;
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      var u2 = ((rng >>> 0) / 4294967296) - 0.5;
      vL += (u1 + u2) * INV;
    }
    if (vL > 1) vL = 1; else if (vL < -1) vL = -1;
    var qL = Math.round(vL * 32768);
    if (qL > 32767) qL = 32767; else if (qL < -32768) qL = -32768;
    left[i] = qL;

    if (right && srcR) {
      var vR = srcR[skip + i];
      if (!Number.isFinite(vR)) vR = 0;
      if (useDither) {
        rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
        var r1 = ((rng >>> 0) / 4294967296) - 0.5;
        rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
        var r2 = ((rng >>> 0) / 4294967296) - 0.5;
        vR += (r1 + r2) * INV;
      }
      if (vR > 1) vR = 1; else if (vR < -1) vR = -1;
      var qR = Math.round(vR * 32768);
      if (qR > 32767) qR = 32767; else if (qR < -32768) qR = -32768;
      right[i] = qR;
    }
  }

  var loopStart = typeof d.loopStart === 'number' ? Math.floor(d.loopStart) : -1;
  var loopEnd = typeof d.loopEnd === 'number' ? Math.floor(d.loopEnd) : -1;
  if (d.loopIndicesArePreTrim && skip > 0) {
    if (loopStart >= 0) loopStart -= skip;
    if (loopEnd >= 0) loopEnd -= skip;
  }
  if (loopStart >= 0 && loopEnd > 0 && outFrames > 0) {
    loopStart = Math.max(0, Math.min(loopStart, outFrames - 1));
    loopEnd = Math.max(0, Math.min(loopEnd, outFrames));
    if (loopEnd <= loopStart) { loopStart = -1; loopEnd = -1; }
  } else {
    loopStart = -1; loopEnd = -1;
  }

  var xfer = right ? [left.buffer, right.buffer] : [left.buffer];
  self.postMessage({
    id: d.id,
    outFrames: outFrames,
    leftBuf: left.buffer,
    rightBuf: right ? right.buffer : null,
    loopStart: loopStart,
    loopEnd: loopEnd,
    preSkipTrimmed: rawSkip > 0,
    dithered: useDither
  }, xfer);
};
`;

class PcmQuantizeWorkerBridge {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private failed = false;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (sample: CompactInt16Sample) => void;
      reject: (err: unknown) => void;
      sampleRate: number;
      isProcedural: boolean;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  public isActive(): boolean {
    return this.worker !== null && !this.failed;
  }

  private ensureWorker(): Worker | null {
    if (this.failed || isHeadlessTestEnv()) return null;
    if (this.worker) return this.worker;
    if (
      typeof Worker === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      this.failed = true;
      return null;
    }
    try {
      this.blobUrl = URL.createObjectURL(
        new Blob([QUANTIZE_WORKER_SOURCE], { type: 'application/javascript' })
      );
      const w = new Worker(this.blobUrl);
      w.onmessage = (ev: MessageEvent) => {
        const data = ev.data as {
          id: number;
          outFrames: number;
          leftBuf: ArrayBuffer;
          rightBuf: ArrayBuffer | null;
          loopStart: number;
          loopEnd: number;
          preSkipTrimmed: boolean;
          dithered: boolean;
        };
        const req = this.pending.get(data.id);
        if (!req) return;
        this.pending.delete(data.id);
        clearTimeout(req.timer);
        const left = new Int16Array(data.leftBuf);
        const right = data.rightBuf ? new Int16Array(data.rightBuf) : null;
        req.resolve({
          sampleRate: req.sampleRate,
          channels: right ? 2 : 1,
          frameCount: data.outFrames,
          left,
          right,
          loopStart: data.loopStart,
          loopEnd: data.loopEnd,
          preSkipTrimmed: data.preSkipTrimmed,
          dithered: data.dithered,
          isProcedural: req.isProcedural,
          byteLength: left.byteLength + (right ? right.byteLength : 0),
        });
      };
      w.onerror = () => {
        this.failAll(new Error('PcmQuantizeWorker failed'));
      };
      this.worker = w;
      return w;
    } catch {
      this.failed = true;
      return null;
    }
  }

  private failAll(err: Error): void {
    this.failed = true;
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pending.clear();
    this.dispose();
  }

  public async quantize(
    channelsFloat32: readonly Float32Array[],
    sampleRate: number,
    options: QuantizeOptions = {}
  ): Promise<CompactInt16Sample> {
    const w = this.ensureWorker();
    if (!w) {
      return quantizeFloat32ToInt16Sync(channelsFloat32, sampleRate, options);
    }
    try {
      // Always copy inputs before transfer so caller AudioBuffer views are NEVER detached [V-10, MGC-17]
      const leftCopy = (channelsFloat32[0] ?? new Float32Array(0)).slice();
      const rightCopy = channelsFloat32.length >= 2 ? channelsFloat32[1].slice() : null;
      const id = this.nextId++;

      return await new Promise<CompactInt16Sample>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('PcmQuantizeWorker timeout'));
        }, 10000);
        this.pending.set(id, {
          resolve,
          reject,
          sampleRate: sampleRate > 0 ? sampleRate : 48000,
          isProcedural: Boolean(options.isProcedural),
          timer,
        });
        const xfer: Transferable[] = rightCopy
          ? [leftCopy.buffer, rightCopy.buffer]
          : [leftCopy.buffer];
        w.postMessage(
          {
            id,
            leftBuf: leftCopy.buffer,
            rightBuf: rightCopy ? rightCopy.buffer : null,
            preSkipSamples: options.preSkipSamples ?? 0,
            dither: options.dither !== false,
            ditherSeed: options.ditherSeed ?? 0x9e3779b9,
            loopStart: options.loopStart,
            loopEnd: options.loopEnd,
            loopIndicesArePreTrim: Boolean(options.loopIndicesArePreTrim),
          },
          xfer
        );
      });
    } catch {
      return quantizeFloat32ToInt16Sync(channelsFloat32, sampleRate, options);
    }
  }

  public dispose(): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
    }
    this.pending.clear();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore
      }
      this.worker = null;
    }
    if (this.blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(this.blobUrl);
      } catch {
        // Ignore
      }
      this.blobUrl = null;
    }
  }
}

interface OpfsMetaIndex {
  packVersion: string;
  entries: Record<string, { sha256: string; byteLength: number; lastAccessMs: number }>;
}

interface IdbSampleRecord {
  key: string;
  packVersion: string;
  sha256: string;
  byteLength: number;
  lastAccessMs: number;
  payload: ArrayBuffer;
}

interface LruRamEntry {
  sample: CompactInt16Sample;
  sha256: string;
  byteLength: number;
}

async function probeOpfsDirectory(dirName: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.getDirectory !== 'function'
    ) {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(dirName, { create: true });
    const probeName = '__tenuto_opfs_probe__';
    let created = false;
    try {
      const fh = await dir.getFileHandle(probeName, { create: true });
      created = true;
      // CRITICAL SAFARI GUARD [SE-05]: Safari exposes getFileHandle on main thread, but createWritable is undefined
      if (typeof (fh as unknown as { createWritable?: unknown }).createWritable !== 'function') {
        return null;
      }
      const writable = await fh.createWritable();
      await writable.write(new Uint8Array([1]));
      await writable.close();
      return dir;
    } finally {
      if (created) {
        await dir.removeEntry(probeName).catch(() => {});
      }
    }
  } catch {
    return null;
  }
}

async function probeCacheStorage(cacheName: string): Promise<Cache | null> {
  try {
    // Getter itself can throw SecurityError in Safari Private / sandboxed iframes [SE-05]
    const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
    if (!cs || typeof cs.open !== 'function') return null;
    const cache = await cs.open(cacheName);
    const probeUrl = `${CACHE_SYNTHETIC_ORIGIN}__probe__`;
    await cache.put(probeUrl, new Response(new Uint8Array([1])));
    await cache.delete(probeUrl);
    return cache;
  } catch {
    return null;
  }
}

async function probeIndexedDb(
  dbName: string,
  storeName: string,
  timeoutMs = 1500
): Promise<IDBDatabase | null> {
  try {
    const idb = (globalThis as unknown as { indexedDB?: IDBFactory }).indexedDB;
    if (!idb || typeof idb.open !== 'function') return null;
    return await new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      const done = (db: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(db);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      const req = idb.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => done(req.result);
      req.onerror = () => done(null);
      req.onblocked = () => done(null);
    });
  } catch {
    return null;
  }
}

export class OpfsSampleCache {
  private packVersion: string;
  private maxMemoryBytes: number;
  private maxDiskBytes: number;
  private useWorker: boolean;
  private preferredTier?: CacheTier;
  private onEvictCallback?: (key: string) => void;

  private activeTier: CacheTier = 'memory-lru';
  private initialized = false;

  // L1 Bounded RAM LRU (insertion order = least recently used first)
  private l1Ram = new Map<string, LruRamEntry>();
  private memoryBytes = 0;

  // Persistent tier handles
  private opfsDir: FileSystemDirectoryHandle | null = null;
  private opfsMeta: OpfsMetaIndex = { packVersion: '', entries: {} };
  private cacheHandle: Cache | null = null;
  private idbHandle: IDBDatabase | null = null;
  private diskBytes = 0;

  // Telemetry
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  private workerBridge: PcmQuantizeWorkerBridge | null = null;

  constructor(config: OpfsSampleCacheConfig) {
    this.packVersion = config.packVersion || '1.0.0';
    this.maxMemoryBytes = Math.max(
      1024,
      config.maxMemoryBytes ?? DEFAULT_OPFS_MAX_MEMORY_BYTES
    );
    this.maxDiskBytes = Math.max(
      1024 * 1024,
      config.maxDiskBytes ?? DEFAULT_OPFS_MAX_DISK_BYTES
    );
    this.useWorker = config.useWorker !== false;
    this.preferredTier = config.preferredTier;
    this.onEvictCallback = config.onEvict;
    if (this.useWorker) {
      this.workerBridge = new PcmQuantizeWorkerBridge();
    }
  }

  public setOnEvict(cb: ((key: string) => void) | undefined): void {
    this.onEvictCallback = cb;
  }

  public getActiveTier(): CacheTier {
    return this.activeTier;
  }

  public async init(): Promise<CacheTier> {
    if (this.initialized) return this.activeTier;
    this.initialized = true;

    const order: CacheTier[] = this.preferredTier
      ? [this.preferredTier, 'opfs', 'cache-storage', 'indexeddb', 'memory-lru']
      : ['opfs', 'cache-storage', 'indexeddb', 'memory-lru'];
    const tried = new Set<CacheTier>();

    for (const tier of order) {
      if (tried.has(tier)) continue;
      tried.add(tier);

      if (tier === 'memory-lru') {
        this.activeTier = 'memory-lru';
        return this.activeTier;
      }

      if (tier === 'opfs') {
        const dir = await probeOpfsDirectory(OPFS_DIR_NAME);
        if (dir) {
          this.opfsDir = dir;
          try {
            await this.loadOrSweepOpfsMeta();
            this.activeTier = 'opfs';
            return this.activeTier;
          } catch {
            // QuotaExceededError / SecurityError writing _meta.json -> fall through to next tier [P1-2]
            this.opfsDir = null;
            this.opfsMeta = { packVersion: this.packVersion, entries: {} };
            this.diskBytes = 0;
            continue;
          }
        }
      }

      if (tier === 'cache-storage') {
        const cacheName = `${CACHE_STORAGE_PREFIX}${this.packVersion}`;
        const cache = await probeCacheStorage(cacheName);
        if (cache) {
          this.cacheHandle = cache;
          this.activeTier = 'cache-storage';
          await this.sweepOldCacheStorageVersions(cacheName);
          return this.activeTier;
        }
      }

      if (tier === 'indexeddb') {
        const db = await probeIndexedDb(IDB_NAME, IDB_STORE);
        if (db) {
          this.idbHandle = db;
          this.activeTier = 'indexeddb';
          await this.sweepOldIdbVersions();
          return this.activeTier;
        }
      }
    }

    this.activeTier = 'memory-lru';
    return this.activeTier;
  }

  /**
   * Synchronous L1 RAM lookup (zero async latency on audio scheduling path).
   */
  public getSync(key: string, expectedSha256?: string): CompactInt16Sample | null {
    const entry = this.l1Ram.get(key);
    if (!entry) return null;
    if (expectedSha256 && entry.sha256 && entry.sha256 !== expectedSha256) {
      this.evictFromL1(key);
      return null;
    }
    // Promote LRU
    this.l1Ram.delete(key);
    this.l1Ram.set(key, entry);
    this.hits++;
    return entry.sample;
  }

  /**
   * Async lookup: L1 RAM -> active persistent tier (OPFS / CacheStorage / IndexedDB),
   * validating SHA-256 and evicting corrupted or mismatched entries.
   */
  public async get(key: string, expectedSha256?: string): Promise<CompactInt16Sample | null> {
    if (!this.initialized) {
      await this.init();
    }

    const syncHit = this.getSync(key, expectedSha256);
    if (syncHit) return syncHit;

    let loaded: { sample: CompactInt16Sample; sha256: string } | null = null;
    try {
      if (this.activeTier === 'opfs' && this.opfsDir) {
        loaded = await this.readFromOpfs(key, expectedSha256);
      } else if (this.activeTier === 'cache-storage' && this.cacheHandle) {
        loaded = await this.readFromCacheStorage(key, expectedSha256);
      } else if (this.activeTier === 'indexeddb' && this.idbHandle) {
        loaded = await this.readFromIdb(key, expectedSha256);
      }
    } catch {
      loaded = null;
    }

    if (!loaded) {
      this.misses++;
      return null;
    }

    this.putIntoL1(key, loaded.sample, loaded.sha256);
    this.hits++;
    return loaded.sample;
  }

  /**
   * Stores into L1 RAM LRU + write-through to active persistent tier.
   * Downgrades cleanly to `memory-lru` on `QuotaExceededError` or `SecurityError` [SE-05].
   */
  public async put(key: string, sample: CompactInt16Sample, sha256: string): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }

    this.putIntoL1(key, sample, sha256);

    if (this.activeTier === 'memory-lru') return;

    const binary = packCompactInt16Sample(sample);
    try {
      if (this.activeTier === 'opfs' && this.opfsDir) {
        await this.writeToOpfs(key, binary, sha256);
      } else if (this.activeTier === 'cache-storage' && this.cacheHandle) {
        await this.writeToCacheStorage(key, binary, sha256);
      } else if (this.activeTier === 'indexeddb' && this.idbHandle) {
        await this.writeToIdb(key, binary, sha256);
      }
    } catch (err) {
      const errName = (err as { name?: string })?.name ?? '';
      if (
        errName === 'QuotaExceededError' ||
        errName === 'SecurityError' ||
        errName === 'NotAllowedError' ||
        errName === 'AbortError' ||
        errName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        errName === 'UnknownError'
      ) {
        this.downgradeToMemoryOnly();
      }
    }
  }

  public async delete(key: string): Promise<void> {
    this.evictFromL1(key);
    try {
      if (this.activeTier === 'opfs' && this.opfsDir) {
        await this.opfsDir.removeEntry(toOpfsFilename(key)).catch(() => {});
        const metaEntry = this.opfsMeta.entries[key];
        if (metaEntry) {
          this.diskBytes = Math.max(0, this.diskBytes - metaEntry.byteLength);
          delete this.opfsMeta.entries[key];
          await this.saveOpfsMeta();
        }
      } else if (this.activeTier === 'cache-storage' && this.cacheHandle) {
        await this.cacheHandle.delete(`${CACHE_SYNTHETIC_ORIGIN}${encodeURIComponent(key)}`);
      } else if (this.activeTier === 'indexeddb' && this.idbHandle) {
        await this.deleteFromIdb(key);
      }
    } catch {
      // Ignore storage deletion failures
    }
  }

  public async invalidateByVersion(newPackVersion: string): Promise<void> {
    if (newPackVersion === this.packVersion) return;
    this.packVersion = newPackVersion;
    this.clearL1();

    if (this.activeTier === 'opfs' && this.opfsDir) {
      try {
        await this.sweepOpfsEntries();
        this.opfsMeta = { packVersion: this.packVersion, entries: {} };
        this.diskBytes = 0;
        await this.saveOpfsMeta();
      } catch {
        this.downgradeToMemoryOnly();
      }
    } else if (this.activeTier === 'cache-storage') {
      const nextName = `${CACHE_STORAGE_PREFIX}${this.packVersion}`;
      this.cacheHandle = await probeCacheStorage(nextName);
      if (this.cacheHandle) {
        await this.sweepOldCacheStorageVersions(nextName);
      } else {
        this.downgradeToMemoryOnly();
      }
    } else if (this.activeTier === 'indexeddb' && this.idbHandle) {
      await this.sweepOldIdbVersions();
    }
  }

  public async clear(): Promise<void> {
    this.clearL1();
    this.diskBytes = 0;
    try {
      if (this.activeTier === 'opfs' && this.opfsDir) {
        await this.sweepOpfsEntries();
        this.opfsMeta = { packVersion: this.packVersion, entries: {} };
        await this.saveOpfsMeta();
      } else if (this.activeTier === 'cache-storage') {
        const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
        if (cs && typeof cs.delete === 'function') {
          const cacheName = `${CACHE_STORAGE_PREFIX}${this.packVersion}`;
          await cs.delete(cacheName);
          this.cacheHandle = await cs.open(cacheName);
        }
      } else if (this.activeTier === 'indexeddb' && this.idbHandle) {
        await this.clearIdb();
      }
    } catch {
      // Ignore clear errors
    }
  }

  public async decodeAndQuantizeToInt16(
    channelsFloat32: readonly Float32Array[],
    sampleRate: number,
    options?: QuantizeOptions
  ): Promise<CompactInt16Sample> {
    if (this.useWorker && this.workerBridge && !isHeadlessTestEnv()) {
      return this.workerBridge.quantize(channelsFloat32, sampleRate, options);
    }
    return quantizeFloat32ToInt16Sync(channelsFloat32, sampleRate, options);
  }

  public getStats(): OpfsSampleCacheStats {
    return {
      activeTier: this.activeTier,
      memoryBytes: this.memoryBytes,
      maxMemoryBytes: this.maxMemoryBytes,
      memoryEntries: this.l1Ram.size,
      diskBytes: this.diskBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      workerActive: Boolean(this.workerBridge?.isActive()),
    };
  }

  public dispose(): void {
    this.workerBridge?.dispose();
    this.workerBridge = null;
    if (this.idbHandle) {
      try {
        this.idbHandle.close();
      } catch {
        // Ignore
      }
      this.idbHandle = null;
    }
  }

  // --- Internal L1 LRU management ---

  private putIntoL1(key: string, sample: CompactInt16Sample, sha256: string): void {
    const byteLength = sample.byteLength;
    if (byteLength > this.maxMemoryBytes) {
      // Reject oversized single entry from RAM cache rather than thrashing everything
      return;
    }
    if (this.l1Ram.has(key)) {
      const existing = this.l1Ram.get(key)!;
      this.memoryBytes = Math.max(0, this.memoryBytes - existing.byteLength);
      this.l1Ram.delete(key);
    }
    while (this.memoryBytes + byteLength > this.maxMemoryBytes && this.l1Ram.size > 0) {
      const oldestKey = this.l1Ram.keys().next().value;
      if (oldestKey === undefined) break;
      this.evictFromL1(oldestKey);
    }
    this.l1Ram.set(key, { sample, sha256, byteLength });
    this.memoryBytes += byteLength;
  }

  private evictFromL1(key: string): void {
    const existing = this.l1Ram.get(key);
    if (!existing) return;
    this.l1Ram.delete(key);
    this.memoryBytes = Math.max(0, this.memoryBytes - existing.byteLength);
    this.evictions++;
    this.onEvictCallback?.(key);
  }

  private clearL1(): void {
    if (this.onEvictCallback) {
      for (const k of this.l1Ram.keys()) {
        this.onEvictCallback(k);
      }
    }
    this.l1Ram.clear();
    this.memoryBytes = 0;
  }

  private downgradeToMemoryOnly(): void {
    this.activeTier = 'memory-lru';
    this.opfsDir = null;
    this.cacheHandle = null;
    if (this.idbHandle) {
      try {
        this.idbHandle.close();
      } catch {
        // Ignore
      }
      this.idbHandle = null;
    }
  }

  // --- OPFS Tier ---

  private async loadOrSweepOpfsMeta(): Promise<void> {
    if (!this.opfsDir) return;
    try {
      const fh = await this.opfsDir.getFileHandle(OPFS_META_FILE);
      const file = await fh.getFile();
      const parsed = JSON.parse(await file.text()) as OpfsMetaIndex;
      if (parsed && parsed.packVersion === this.packVersion && parsed.entries) {
        this.opfsMeta = parsed;
        let total = 0;
        for (const e of Object.values(parsed.entries)) {
          total += e.byteLength || 0;
        }
        this.diskBytes = total;
        return;
      }
    } catch {
      // Missing or invalid _meta.json
    }
    await this.sweepOpfsEntries();
    this.opfsMeta = { packVersion: this.packVersion, entries: {} };
    this.diskBytes = 0;
    await this.saveOpfsMeta();
  }

  private async sweepOpfsEntries(): Promise<void> {
    if (!this.opfsDir) return;
    const dirAny = this.opfsDir as unknown as {
      keys?: () => AsyncIterableIterator<string>;
      entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    const names: string[] = [];
    try {
      if (typeof dirAny.keys === 'function') {
        for await (const name of dirAny.keys()) {
          if (name.endsWith('.ts5p')) names.push(name);
        }
      } else if (typeof dirAny.entries === 'function') {
        for await (const [name] of dirAny.entries()) {
          if (name.endsWith('.ts5p')) names.push(name);
        }
      }
    } catch {
      // Ignore iteration error
    }
    for (const name of names) {
      await this.opfsDir.removeEntry(name).catch(() => {});
    }
  }

  private async saveOpfsMeta(): Promise<void> {
    if (!this.opfsDir) return;
    const fh = await this.opfsDir.getFileHandle(OPFS_META_FILE, { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(this.opfsMeta));
    await w.close();
  }

  private async readFromOpfs(
    key: string,
    expectedSha256?: string
  ): Promise<{ sample: CompactInt16Sample; sha256: string } | null> {
    if (!this.opfsDir) return null;
    const meta = this.opfsMeta.entries[key];
    if (expectedSha256 && meta && meta.sha256 && meta.sha256 !== expectedSha256) {
      await this.delete(key);
      return null;
    }
    try {
      const fh = await this.opfsDir.getFileHandle(toOpfsFilename(key));
      const file = await fh.getFile();
      const buf = await file.arrayBuffer();
      const sample = unpackCompactInt16Sample(buf);
      if (meta) {
        meta.lastAccessMs = Date.now();
      }
      return { sample, sha256: meta?.sha256 ?? expectedSha256 ?? '' };
    } catch {
      return null;
    }
  }

  private async writeToOpfs(key: string, binary: ArrayBuffer, sha256: string): Promise<void> {
    if (!this.opfsDir) return;
    const byteLength = binary.byteLength;
    // Evict oldest disk entries if exceeding maxDiskBytes
    while (this.diskBytes + byteLength > this.maxDiskBytes) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of Object.entries(this.opfsMeta.entries)) {
        if (v.lastAccessMs < oldestTs) {
          oldestTs = v.lastAccessMs;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const removed = this.opfsMeta.entries[oldestKey];
      delete this.opfsMeta.entries[oldestKey];
      this.diskBytes = Math.max(0, this.diskBytes - (removed?.byteLength ?? 0));
      await this.opfsDir.removeEntry(toOpfsFilename(oldestKey)).catch(() => {});
    }

    const fh = await this.opfsDir.getFileHandle(toOpfsFilename(key), { create: true });
    const w = await fh.createWritable();
    await w.write(binary);
    await w.close();

    const prev = this.opfsMeta.entries[key];
    if (prev) {
      this.diskBytes = Math.max(0, this.diskBytes - prev.byteLength);
    }
    this.opfsMeta.entries[key] = { sha256, byteLength, lastAccessMs: Date.now() };
    this.diskBytes += byteLength;
    await this.saveOpfsMeta();
  }

  // --- CacheStorage Tier ---

  private async sweepOldCacheStorageVersions(currentCacheName: string): Promise<void> {
    try {
      const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
      if (!cs || typeof cs.keys !== 'function') return;
      const names = await cs.keys();
      for (const name of names) {
        if (name.startsWith(CACHE_STORAGE_PREFIX) && name !== currentCacheName) {
          await cs.delete(name).catch(() => {});
        }
      }
    } catch {
      // Ignore
    }
  }

  private async readFromCacheStorage(
    key: string,
    expectedSha256?: string
  ): Promise<{ sample: CompactInt16Sample; sha256: string } | null> {
    if (!this.cacheHandle) return null;
    const url = `${CACHE_SYNTHETIC_ORIGIN}${encodeURIComponent(key)}`;
    const resp = await this.cacheHandle.match(url);
    if (!resp || !resp.ok) return null;
    const storedSha = resp.headers.get('X-TS5-SHA256') ?? '';
    const storedVer = resp.headers.get('X-TS5-Pack-Version') ?? '';
    if (
      (storedVer && storedVer !== this.packVersion) ||
      (expectedSha256 && storedSha && storedSha !== expectedSha256)
    ) {
      await this.cacheHandle.delete(url).catch(() => {});
      return null;
    }
    const buf = await resp.arrayBuffer();
    const sample = unpackCompactInt16Sample(buf);
    return { sample, sha256: storedSha };
  }

  private async writeToCacheStorage(key: string, binary: ArrayBuffer, sha256: string): Promise<void> {
    if (!this.cacheHandle) return;
    const url = `${CACHE_SYNTHETIC_ORIGIN}${encodeURIComponent(key)}`;
    const resp = new Response(binary, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-TS5-SHA256': sha256,
        'X-TS5-Pack-Version': this.packVersion,
      },
    });
    await this.cacheHandle.put(url, resp);
    this.diskBytes += binary.byteLength;
  }

  // --- IndexedDB Tier ---

  private async sweepOldIdbVersions(): Promise<void> {
    if (!this.idbHandle) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = this.idbHandle!.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const rec = cursor.value as IdbSampleRecord;
          if (rec && rec.packVersion !== this.packVersion) {
            cursor.delete();
          } else if (rec) {
            this.diskBytes += rec.byteLength || 0;
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async readFromIdb(
    key: string,
    expectedSha256?: string
  ): Promise<{ sample: CompactInt16Sample; sha256: string } | null> {
    if (!this.idbHandle) return null;
    const rec = await new Promise<IdbSampleRecord | null>((resolve) => {
      try {
        const tx = this.idbHandle!.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve((req.result as IdbSampleRecord) ?? null);
        req.onerror = () => resolve(null);
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!rec) return null;
    if (
      rec.packVersion !== this.packVersion ||
      (expectedSha256 && rec.sha256 && rec.sha256 !== expectedSha256)
    ) {
      await this.deleteFromIdb(key);
      return null;
    }
    const sample = unpackCompactInt16Sample(rec.payload);
    return { sample, sha256: rec.sha256 };
  }

  private async writeToIdb(key: string, binary: ArrayBuffer, sha256: string): Promise<void> {
    if (!this.idbHandle) return;
    const rec: IdbSampleRecord = {
      key,
      packVersion: this.packVersion,
      sha256,
      byteLength: binary.byteLength,
      lastAccessMs: Date.now(),
      payload: binary,
    };
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = this.idbHandle!.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(rec);
        tx.oncomplete = () => {
          this.diskBytes += binary.byteLength;
          resolve();
        };
        tx.onerror = () =>
          reject(
            tx.error ??
              (typeof DOMException !== 'undefined'
                ? new DOMException('IDB write failed', 'QuotaExceededError')
                : Object.assign(new Error('IDB write failed'), { name: 'QuotaExceededError' }))
          );
        tx.onabort = () =>
          reject(
            tx.error ??
              (typeof DOMException !== 'undefined'
                ? new DOMException('IDB transaction aborted', 'AbortError')
                : Object.assign(new Error('IDB transaction aborted'), { name: 'AbortError' }))
          );
      } catch (err) {
        reject(err);
      }
    });
  }

  private async deleteFromIdb(key: string): Promise<void> {
    if (!this.idbHandle) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = this.idbHandle!.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async clearIdb(): Promise<void> {
    if (!this.idbHandle) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = this.idbHandle!.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
