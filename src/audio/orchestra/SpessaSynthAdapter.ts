/**
 * src/audio/orchestra/SpessaSynthAdapter.ts
 * Tier 1 SoundFont2 / SoundFont3 orchestral engine powered by Apache-2.0
 * `spessasynth_core` (deterministic offline/core PCM + full SF2.01 modulators)
 * and optional lazy `spessasynth_lib` `WorkletSynthesizer` (off-thread live audio),
 * with automatic `core-offline` fallback in jsdom/Node/Electron `file://` [SE-01/SE-02].
 *
 * Includes MIT `MS Basic.sf3` default + GeneralUser GS v2.0.3 catalog,
 * RIFF/`sfbk` validation, atomic hot-swap with buffer release [MGC-10],
 * and chunked split-channel offline rendering (zero 15 GiB stem OOM [MGC-10]).
 */

import {
  type BasicSoundBank,
  type MIDIController,
  SoundBankLoader,
  SpessaSynthProcessor,
} from 'spessasynth_core';
import type { WorkletSynthesizer } from 'spessasynth_lib';
import { isHeadlessTestEnv } from './OpfsSampleCache';

export type BuiltinSoundBankId = 'ms_basic' | 'generaluser_gs';
export type SoundBankSourceKind = 'builtin' | 'url' | 'file' | 'buffer';

export interface SoundBankDescriptor {
  id: string;
  name: string;
  version: string;
  format: 'sf3' | 'sf2';
  license: string;
  approxBytes: number;
  urls: readonly string[];
  isDefault?: boolean;
}

export const TIER1_SF3_MIRRORS: readonly string[] = [
  '/orchestra-pack/MS_Basic.sf3',
  '/orchestra-pack/MuseScore_General.sf3',
  'https://huggingface.co/MuScriptor/assets/resolve/main/MuseScore_General.sf3',
  'https://raw.githubusercontent.com/musescore/MuseScore/master/share/sound/MS%20Basic.sf3',
];

export const MIN_REMOTE_SF3_BYTES = 1_000_000;

export const BUILTIN_SOUNDBANKS: Record<BuiltinSoundBankId, SoundBankDescriptor> = {
  ms_basic: {
    id: 'ms_basic',
    name: 'MS Basic (MuseScore Orchestral GM)',
    version: '4.4.4',
    format: 'sf3',
    license: 'MIT',
    approxBytes: 51_500_000,
    isDefault: true,
    urls: TIER1_SF3_MIRRORS,
  },
  generaluser_gs: {
    id: 'generaluser_gs',
    name: 'GeneralUser GS',
    version: '2.0.3',
    format: 'sf2',
    license: 'GeneralUser GS License v2.0 (Permissive)',
    approxBytes: 31_400_000,
    urls: [
      'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
    ],
  },
};

export const GM_PROGRAM_BY_INSTRUMENT: Readonly<Record<string, number>> = {
  acoustic_grand_piano: 0,
  bright_acoustic_piano: 1,
  electric_grand_piano: 2,
  honkytonk_piano: 3,
  electric_piano_1: 4,
  electric_piano_2: 5,
  harpsichord: 6,
  clavinet: 7,
  celesta: 8,
  glockenspiel: 9,
  music_box: 10,
  vibraphone: 11,
  marimba: 12,
  xylophone: 13,
  tubular_bells: 14,
  dulcimer: 15,
  drawbar_organ: 16,
  percussive_organ: 17,
  rock_organ: 18,
  church_organ: 19,
  reed_organ: 20,
  accordion: 21,
  harmonica: 22,
  tango_accordion: 23,
  acoustic_guitar_nylon: 24,
  acoustic_guitar_steel: 25,
  electric_guitar_jazz: 26,
  electric_guitar_clean: 27,
  electric_guitar_muted: 28,
  overdriven_guitar: 29,
  distortion_guitar: 30,
  guitar_harmonics: 31,
  acoustic_bass: 32,
  electric_bass_finger: 33,
  electric_bass_pick: 34,
  fretless_bass: 35,
  slap_bass_1: 36,
  slap_bass_2: 37,
  synth_bass_1: 38,
  synth_bass_2: 39,
  violin: 40,
  viola: 41,
  cello: 42,
  contrabass: 43,
  tremolo_strings: 44,
  pizzicato_strings: 45,
  orchestral_harp: 46,
  timpani: 47,
  string_ensemble_1: 48,
  string_ensemble_2: 49,
  synth_strings_1: 50,
  synth_strings_2: 51,
  choir_aahs: 52,
  voice_oohs: 53,
  synth_choir: 54,
  orchestra_hit: 55,
  trumpet: 56,
  trombone: 57,
  tuba: 58,
  muted_trumpet: 59,
  french_horn: 60,
  brass_section: 61,
  synth_brass_1: 62,
  synth_brass_2: 63,
  soprano_sax: 64,
  alto_sax: 65,
  tenor_sax: 66,
  baritone_sax: 67,
  oboe: 68,
  english_horn: 69,
  bassoon: 70,
  clarinet: 71,
  piccolo: 72,
  flute: 73,
  recorder: 74,
  pan_flute: 75,
  blown_bottle: 76,
  shakuhachi: 77,
  whistle: 78,
  ocarina: 79,
  lead_1_square: 80,
  lead_2_sawtooth: 81,
  lead_3_calliope: 82,
  lead_4_chiff: 83,
  lead_5_charang: 84,
  lead_6_voice: 85,
  lead_7_fifths: 86,
  lead_8_bass_lead: 87,
  pad_1_new_age: 88,
  pad_2_warm: 89,
  pad_3_polysynth: 90,
  pad_4_choir: 91,
  pad_5_bowed: 92,
  pad_6_metallic: 93,
  pad_7_halo: 94,
  pad_8_sweep: 95,
  sitar: 104,
  banjo: 105,
  shamisen: 106,
  koto: 107,
  kalimba: 108,
  bagpipe: 109,
  fiddle: 110,
  shanai: 111,
  steel_drums: 114,
  taiko_drum: 116,
  melodic_tom: 117,
  // Common Tenuto orchestral & piano patch aliases
  salamander_grand: 0,
  grand_piano: 0,
  piano: 0,
  double_bass: 43,
  harp: 46,
  strings: 48,
  choir: 52,
  voice: 52,
  horn: 60,
};

export interface SoundBankValidationResult {
  valid: boolean;
  format: 'sf2' | 'sf3' | 'unknown';
  byteLength: number;
  riffChunkSize?: number;
  error?: string;
}

export interface SpessaPresetInfo {
  bank: number;
  program: number;
  name: string;
  isPercussion: boolean;
  bankId: string;
}

export interface LoadedSoundBankInfo {
  id: string;
  name: string;
  source: SoundBankSourceKind;
  format: 'sf2' | 'sf3';
  byteLength: number;
  license?: string;
  presets: SpessaPresetInfo[];
  loadedAtMs: number;
}

export type SpessaAdapterMode = 'worklet' | 'core-offline' | 'uninitialized';

export interface SpessaAdapterOptions {
  sampleRate?: number;
  maxBankBytes?: number;
  enableWorklet?: boolean;
  workletModuleUrl?: string;
  dryOnly?: boolean;
  initialVoicesCap?: number;
  /** Maximum decoded PCM bytes kept by spessasynth_core (default 48 MiB). */
  decodedSampleBudgetBytes?: number;
  /** Optional factory override for WorkletSynthesizer instantiation (e.g. offline test harness). */
  workletSynthFactory?: (
    ctx: BaseAudioContext,
    config: {
      eventsEnabled: boolean;
      convolverMode: boolean;
      decodedSampleBudget: number;
    }
  ) => WorkletSynthesizer;
}

export type SpessaMidiEvent =
  | { timeSec: number; channel: number; type: 'programChange'; program: number; bank?: number }
  | { timeSec: number; channel: number; type: 'noteOn'; midi: number; velocity: number }
  | { timeSec: number; channel: number; type: 'noteOff'; midi: number }
  | { timeSec: number; channel: number; type: 'controller'; controller: number; value: number }
  | { timeSec: number; channel: number; type: 'pitchBend'; lsb: number; msb: number }
  | { timeSec: number; channel: number; type: 'allNotesOff' };

export interface SpessaOfflineRenderResult {
  sampleRate: number;
  frameCount: number;
  left: Float32Array;
  right: Float32Array;
  channelStems?: Map<number, { left: Float32Array; right: Float32Array }>;
}

export interface SpessaRenderChunk {
  chunkIndex: number;
  totalChunks: number;
  startFrame: number;
  frameCount: number;
  sampleRate: number;
  left: Float32Array;
  right: Float32Array;
  channelStems?: Map<number, { left: Float32Array; right: Float32Array }>;
}

export const MAX_SOUNDBANK_BYTES_DEFAULT = 512 * 1024 * 1024; // 512 MiB safety cap
const MAX_VAULT_MEMORY_BYTES = 64 * 1024 * 1024;              // 64 MiB Tier-4 cap [MGC-10]
const MAX_PENDING_WORKLET_RAW_BYTES = 256 * 1024 * 1024;      // 256 MiB pre-attach worklet handoff cap
const MAX_MONOLITHIC_OFFLINE_BYTES = 128 * 1024 * 1024;       // Guard monolithic splitChannels OOM [MGC-10]
const DEFAULT_DECODED_BUDGET_BYTES = 48 * 1024 * 1024;
const DEFAULT_VOICE_CAP = 350;

function clampFiniteInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/**
 * Pure validator for `.sf2` / `.sf3` RIFF/`sfbk` binary buffers (zero AudioContext or network).
 */
export function validateSoundBankBuffer(
  buffer: ArrayBuffer | Uint8Array,
  maxBytes: number = MAX_SOUNDBANK_BYTES_DEFAULT,
  filenameHint?: string
): SoundBankValidationResult {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const byteLength = bytes.byteLength;

  if (byteLength < 24) {
    return {
      valid: false,
      format: 'unknown',
      byteLength,
      error: 'SoundFont file is too small (< 24 bytes).',
    };
  }
  if (byteLength > maxBytes) {
    return {
      valid: false,
      format: 'unknown',
      byteLength,
      error: `SoundFont exceeds maximum allowed size (${maxBytes} bytes).`,
    };
  }

  // ASCII 'RIFF' at 0..3 and 'sfbk' at 8..11
  const isRiff =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isSfbk =
    bytes[8] === 0x73 && bytes[9] === 0x66 && bytes[10] === 0x62 && bytes[11] === 0x6b;
  if (!isRiff || !isSfbk) {
    return {
      valid: false,
      format: 'unknown',
      byteLength,
      error: 'Invalid RIFF/sfbk header: expected .sf2 or .sf3 SoundFont file.',
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, byteLength);
  const riffChunkSize = view.getUint32(4, true);
  if (riffChunkSize === 0 || riffChunkSize + 8 > byteLength + 16) {
    return {
      valid: false,
      format: 'unknown',
      byteLength,
      riffChunkSize,
      error: `Truncated or corrupt RIFF chunk size (${riffChunkSize} vs ${byteLength} bytes).`,
    };
  }

  // Heuristic SF3 detection: filename .sf3, ifil major >= 3, or 'OggS' magic in first 64 KiB
  let format: 'sf2' | 'sf3' =
    filenameHint && /\.sf3$/i.test(filenameHint.trim()) ? 'sf3' : 'sf2';
  const scanLimit = Math.min(byteLength - 8, 65536);
  if (format === 'sf2') {
    for (let i = 12; i < scanLimit; i++) {
      // 'ifil' chunk: [0x69, 0x66, 0x69, 0x6C], size(4), major(u16 LE), minor(u16 LE)
      if (
        bytes[i] === 0x69 &&
        bytes[i + 1] === 0x66 &&
        bytes[i + 2] === 0x69 &&
        bytes[i + 3] === 0x6c &&
        i + 10 <= byteLength
      ) {
        const major = view.getUint16(i + 8, true);
        if (major >= 3) {
          format = 'sf3';
          break;
        }
      }
      // 'OggS' Vorbis stream magic
      if (
        bytes[i] === 0x4f &&
        bytes[i + 1] === 0x67 &&
        bytes[i + 2] === 0x67 &&
        bytes[i + 3] === 0x53
      ) {
        format = 'sf3';
        break;
      }
    }
  }

  return {
    valid: true,
    format,
    byteLength,
    riffChunkSize,
  };
}

/**
 * 4-tier persistent soundbank cache (OPFS -> CacheStorage -> IndexedDB -> capped 64 MiB memory map)
 * with Safari `createWritable` guard & private-mode getter protection [SE-05, MGC-10].
 */
class SoundBankVault {
  private static readonly OPFS_DIR = 'tenuto-soundbanks-v1';
  private static readonly CACHE_NAME = 'tenuto-soundbanks-v1';
  private static readonly CACHE_ORIGIN = 'https://tenuto.local/soundbanks/';
  private static readonly IDB_NAME = 'tenuto-sf2-idb-v1';
  private static readonly IDB_STORE = 'banks';

  private memoryFallback = new Map<string, ArrayBuffer>();
  private memoryBytes = 0;

  private async openOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
    try {
      if (
        typeof navigator === 'undefined' ||
        !navigator.storage ||
        typeof navigator.storage.getDirectory !== 'function'
      ) {
        return null;
      }
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(SoundBankVault.OPFS_DIR, { create: true });
      const probeName = '__tenuto_sf_probe__';
      let created = false;
      try {
        const fh = await dir.getFileHandle(probeName, { create: true });
        created = true;
        if (typeof (fh as unknown as { createWritable?: unknown }).createWritable !== 'function') {
          return null;
        }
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

  private async openCache(): Promise<Cache | null> {
    try {
      const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
      if (!cs || typeof cs.open !== 'function') return null;
      return await cs.open(SoundBankVault.CACHE_NAME);
    } catch {
      return null;
    }
  }

  private async openIdb(timeoutMs = 1500): Promise<IDBDatabase | null> {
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
        const req = idb.open(SoundBankVault.IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(SoundBankVault.IDB_STORE)) {
            db.createObjectStore(SoundBankVault.IDB_STORE);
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

  public async get(id: string): Promise<ArrayBuffer | null> {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');

    // Tier 1: OPFS
    const dir = await this.openOpfsDir();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(`${safeId}.sfbin`);
        const file = await fh.getFile();
        return await file.arrayBuffer();
      } catch {
        // Fall through
      }
    }

    // Tier 2: CacheStorage
    const cache = await this.openCache();
    if (cache) {
      try {
        const resp = await cache.match(`${SoundBankVault.CACHE_ORIGIN}${encodeURIComponent(safeId)}`);
        if (resp && resp.ok) {
          return await resp.arrayBuffer();
        }
      } catch {
        // Fall through
      }
    }

    // Tier 3: IndexedDB
    const db = await this.openIdb();
    if (db) {
      try {
        const result = await new Promise<ArrayBuffer | null>((resolve) => {
          const tx = db.transaction(SoundBankVault.IDB_STORE, 'readonly');
          const req = tx.objectStore(SoundBankVault.IDB_STORE).get(safeId);
          req.onsuccess = () =>
            resolve(req.result instanceof ArrayBuffer ? req.result : null);
          req.onerror = () => resolve(null);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        });
        db.close();
        if (result) return result;
      } catch {
        try {
          db.close();
        } catch {
          // Ignore
        }
      }
    }

    // Tier 4: Capped in-memory fallback
    const mem = this.memoryFallback.get(safeId);
    return mem ? mem.slice(0) : null;
  }

  public async put(id: string, buffer: ArrayBuffer): Promise<void> {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');

    // Tier 1: OPFS
    const dir = await this.openOpfsDir();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(`${safeId}.sfbin`, { create: true });
        const w = await fh.createWritable();
        await w.write(buffer);
        await w.close();
        return; // Never duplicate in Tier-4 RAM if persistent tier succeeded [MGC-10]
      } catch {
        // Fall through
      }
    }

    // Tier 2: CacheStorage
    const cache = await this.openCache();
    if (cache) {
      try {
        await cache.put(
          `${SoundBankVault.CACHE_ORIGIN}${encodeURIComponent(safeId)}`,
          new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } })
        );
        return;
      } catch {
        // Fall through
      }
    }

    // Tier 3: IndexedDB
    const db = await this.openIdb();
    if (db) {
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(SoundBankVault.IDB_STORE, 'readwrite');
          tx.objectStore(SoundBankVault.IDB_STORE).put(buffer, safeId);
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(
              tx.error ??
                (typeof DOMException !== 'undefined'
                  ? new DOMException('IDB transaction error', 'QuotaExceededError')
                  : Object.assign(new Error('IDB transaction error'), { name: 'QuotaExceededError' }))
            );
          tx.onabort = () =>
            reject(
              tx.error ??
                (typeof DOMException !== 'undefined'
                  ? new DOMException('IDB transaction aborted', 'AbortError')
                  : Object.assign(new Error('IDB transaction aborted'), { name: 'AbortError' }))
            );
        });
        db.close();
        return;
      } catch {
        try {
          db.close();
        } catch {
          // Ignore
        }
      }
    }

    // Tier 4: Strictly capped <= 64 MiB [MGC-10]
    if (buffer.byteLength > MAX_VAULT_MEMORY_BYTES) return;
    if (this.memoryFallback.has(safeId)) {
      this.memoryBytes = Math.max(0, this.memoryBytes - this.memoryFallback.get(safeId)!.byteLength);
      this.memoryFallback.delete(safeId);
    }
    while (this.memoryBytes + buffer.byteLength > MAX_VAULT_MEMORY_BYTES && this.memoryFallback.size > 0) {
      const oldest = this.memoryFallback.keys().next().value;
      if (!oldest) break;
      const buf = this.memoryFallback.get(oldest)!;
      this.memoryFallback.delete(oldest);
      this.memoryBytes = Math.max(0, this.memoryBytes - buf.byteLength);
    }
    this.memoryFallback.set(safeId, buffer.slice(0));
    this.memoryBytes += buffer.byteLength;
  }

  public clearMemory(): void {
    this.memoryFallback.clear();
    this.memoryBytes = 0;
  }
}

interface SortedScheduledEvent {
  frame: number;
  order: number;
  event: SpessaMidiEvent;
}

function eventOrderPriority(ev: SpessaMidiEvent): number {
  switch (ev.type) {
    case 'programChange':
      return 0;
    case 'controller':
      return 1;
    case 'pitchBend':
      return 2;
    case 'noteOff':
      return 3;
    case 'allNotesOff':
      return 4;
    case 'noteOn':
      return 5;
  }
}

function dispatchMidiEvent(
  processor: SpessaSynthProcessor,
  ev: SpessaMidiEvent,
  dryOnly: boolean
): void {
  const ch = clampFiniteInt(ev.channel, 0, 255, 0);
  while (processor.midiChannels.length <= ch) {
    processor.createMIDIChannel();
  }
  switch (ev.type) {
    case 'programChange': {
      const isDrum = ev.bank === 128 || ch === 9;
      if (isDrum) {
        if (ch !== 9) {
          processor.midiChannels[ch]?.setDrums?.(true);
        }
        processor.controllerChange(ch, 0 as MIDIController, 0);
        processor.controllerChange(ch, 32 as MIDIController, 0);
      } else {
        const bnk = ev.bank !== undefined ? clampFiniteInt(ev.bank, 0, 127, 0) : 0;
        processor.controllerChange(ch, 0 as MIDIController, bnk);
        processor.controllerChange(ch, 32 as MIDIController, 0);
      }
      processor.programChange(ch, clampFiniteInt(ev.program, 0, 127, 0));
      if (dryOnly) {
        processor.controllerChange(ch, 91 as MIDIController, 0);
        processor.controllerChange(ch, 93 as MIDIController, 0);
      }
      break;
    }
    case 'noteOn': {
      processor.noteOn(
        ch,
        clampFiniteInt(ev.midi, 0, 127, 60),
        clampFiniteInt(ev.velocity, 1, 127, 80)
      );
      break;
    }
    case 'noteOff': {
      processor.noteOff(ch, clampFiniteInt(ev.midi, 0, 127, 60));
      break;
    }
    case 'controller': {
      const cc = clampFiniteInt(ev.controller, 0, 127, 0);
      const val =
        dryOnly && (cc === 91 || cc === 93) ? 0 : clampFiniteInt(ev.value, 0, 127, 0);
      processor.controllerChange(ch, cc as MIDIController, val);
      break;
    }
    case 'pitchBend': {
      const lsb = clampFiniteInt(ev.lsb, 0, 127, 0);
      const msb = clampFiniteInt(ev.msb, 0, 127, 64);
      const value14 = ((msb & 0x7f) << 7) | (lsb & 0x7f);
      processor.pitchWheel(ch, value14);
      break;
    }
    case 'allNotesOff': {
      processor.controllerChange(ch, 123 as MIDIController, 0);
      break;
    }
  }
}

export class SpessaSynthAdapter {
  private readonly options: {
    sampleRate: number;
    maxBankBytes: number;
    enableWorklet: boolean;
    workletModuleUrl?: string;
    dryOnly: boolean;
    initialVoicesCap: number;
    decodedSampleBudgetBytes: number;
    workletSynthFactory?: SpessaAdapterOptions['workletSynthFactory'];
  };
  private mode: SpessaAdapterMode = 'uninitialized';
  private sampleRate: number;

  private coreProcessor: SpessaSynthProcessor | null = null;
  private activeSoundBank: BasicSoundBank | null = null;
  /** Held transiently only until uploaded to WorkletSynthesizer, then nulled [MGC-10]. */
  private pendingWorkletRawBuffer: ArrayBuffer | null = null;
  private activeBankInfo: LoadedSoundBankInfo | null = null;

  private audioCtx: BaseAudioContext | null = null;
  private workletSynth: WorkletSynthesizer | null = null;
  private workletBankLoaded = false;
  private workletChannelCount = 16;
  private connectedDestination: AudioNode | null = null;
  private static registeredContexts = new WeakSet<BaseAudioContext>();
  private static cachedWorkletBlobUrl: string | null = null;

  private readonly vault = new SoundBankVault();
  private channelPrograms = new Map<number, { bank: number; program: number; isPercussion: boolean }>();
  private trackChannels = new Map<string, number>();
  private allocatedChannels = new Set<number>();
  private channelCc7 = new Map<number, number>();
  private channelCc11 = new Map<number, number>();
  private channelNienteActive = new Map<number, boolean>();
  private bankIdCounter = 0;
  private currentBankKey: string | null = null;
  private tier1LoadPromise: Promise<LoadedSoundBankInfo | null> | null = null;

  constructor(options: SpessaAdapterOptions = {}) {
    this.sampleRate = options.sampleRate && options.sampleRate > 0 ? options.sampleRate : 48000;
    this.options = {
      sampleRate: this.sampleRate,
      maxBankBytes: options.maxBankBytes ?? MAX_SOUNDBANK_BYTES_DEFAULT,
      enableWorklet: options.enableWorklet !== false,
      workletModuleUrl: options.workletModuleUrl,
      dryOnly: options.dryOnly !== false,
      initialVoicesCap: clampFiniteInt(options.initialVoicesCap ?? DEFAULT_VOICE_CAP, 32, 512, DEFAULT_VOICE_CAP),
      decodedSampleBudgetBytes: options.decodedSampleBudgetBytes ?? DEFAULT_DECODED_BUDGET_BYTES,
      workletSynthFactory: options.workletSynthFactory,
    };
  }

  public static isWorkletSupported(ctx?: BaseAudioContext | null): boolean {
    if (isHeadlessTestEnv()) return false;
    if (!ctx) return false;
    const worklet = (ctx as AudioContext).audioWorklet;
    if (!worklet || typeof worklet.addModule !== 'function') return false;
    if (typeof AudioWorkletNode === 'undefined') return false;
    return true;
  }

  public static resolveGmProgramForInstrument(sfInstrument: string): {
    program: number;
    bank: number;
    isPercussion: boolean;
  } {
    const clean = (sfInstrument || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (
      clean === 'drums' ||
      clean === 'drum_kit' ||
      clean === 'percussion' ||
      clean.includes('drum_kit') ||
      clean.includes('percussion') ||
      clean.includes('cymbal') ||
      clean.includes('snare') ||
      clean.includes('bass_drum') ||
      clean.includes('tam_tam') ||
      clean.includes('gong')
    ) {
      return { program: 0, bank: 128, isPercussion: true };
    }
    if (GM_PROGRAM_BY_INSTRUMENT[clean] !== undefined) {
      return { program: GM_PROGRAM_BY_INSTRUMENT[clean], bank: 0, isPercussion: false };
    }
    const stripped = clean.replace(/(_?(?:section|solo|divisi|ens|ensemble|part)?_?\d+)$/, '');
    if (GM_PROGRAM_BY_INSTRUMENT[stripped] !== undefined) {
      return { program: GM_PROGRAM_BY_INSTRUMENT[stripped], bank: 0, isPercussion: false };
    }
    if (clean.includes('piccolo') || clean.startsWith('picc')) return { program: 72, bank: 0, isPercussion: false };
    if (clean.includes('flute') || clean.startsWith('fl')) return { program: 73, bank: 0, isPercussion: false };
    if (clean.includes('english_horn') || clean.includes('cor_anglais')) return { program: 69, bank: 0, isPercussion: false };
    if (clean.includes('oboe') || clean.startsWith('ob')) return { program: 68, bank: 0, isPercussion: false };
    if (clean.includes('clarinet') || clean.startsWith('cl')) return { program: 71, bank: 0, isPercussion: false };
    if (clean.includes('bassoon') || clean.startsWith('bsn') || clean.includes('fagott')) return { program: 70, bank: 0, isPercussion: false };
    if (clean.includes('horn') || clean.startsWith('hn')) return { program: 60, bank: 0, isPercussion: false };
    if (clean.includes('muted_trumpet')) return { program: 59, bank: 0, isPercussion: false };
    if (clean.includes('trumpet') || clean.startsWith('tpt')) return { program: 56, bank: 0, isPercussion: false };
    if (clean.includes('trombone') || clean.startsWith('tbn')) return { program: 57, bank: 0, isPercussion: false };
    if (clean.includes('tuba') || clean.startsWith('tba')) return { program: 58, bank: 0, isPercussion: false };
    if (clean.includes('timpani') || clean.startsWith('timp')) return { program: 47, bank: 0, isPercussion: false };
    if (clean.includes('celesta')) return { program: 8, bank: 0, isPercussion: false };
    if (clean.includes('glock')) return { program: 9, bank: 0, isPercussion: false };
    if (clean.includes('vibraphone') || clean.includes('vibes')) return { program: 11, bank: 0, isPercussion: false };
    if (clean.includes('marimba')) return { program: 12, bank: 0, isPercussion: false };
    if (clean.includes('xylophone')) return { program: 13, bank: 0, isPercussion: false };
    if (clean.includes('tubular') || clean.includes('chime') || clean.includes('bell')) return { program: 14, bank: 0, isPercussion: false };
    if (clean.includes('harp') || clean.startsWith('hp')) return { program: 46, bank: 0, isPercussion: false };
    if (clean.includes('pizz')) return { program: 45, bank: 0, isPercussion: false };
    if (clean.includes('tremolo')) return { program: 44, bank: 0, isPercussion: false };
    if (clean.includes('violin') || clean.startsWith('vln')) return { program: 40, bank: 0, isPercussion: false };
    if (clean.includes('viola') || clean.startsWith('vla')) return { program: 41, bank: 0, isPercussion: false };
    if (clean.includes('cello') || clean.startsWith('vc')) return { program: 42, bank: 0, isPercussion: false };
    if (clean.includes('contrabass') || clean.includes('double_bass') || clean.startsWith('cb')) return { program: 43, bank: 0, isPercussion: false };
    if (clean.includes('string')) return { program: 48, bank: 0, isPercussion: false };
    if (clean.includes('choir') || clean.includes('soprano') || clean.includes('alto') || clean.includes('tenor') || clean.includes('vox') || clean.includes('voice')) {
      return { program: 52, bank: 0, isPercussion: false };
    }
    if (clean.includes('organ')) return { program: 19, bank: 0, isPercussion: false };
    if (clean.includes('piano') || clean.includes('grand')) return { program: 0, bank: 0, isPercussion: false };
    return { program: 0, bank: 0, isPercussion: false };
  }

  public getMode(): SpessaAdapterMode {
    return this.mode;
  }

  public getLoadedBankInfo(): LoadedSoundBankInfo | null {
    return this.activeBankInfo;
  }

  public isLiveBankReady(): boolean {
    if (!this.activeBankInfo) return false;
    if (this.workletSynth) return this.workletBankLoaded;
    return Boolean(this.coreProcessor);
  }

  public getAllocatedChannelCount(): number {
    if (this.workletSynth) {
      return Math.max(
        this.workletChannelCount,
        Array.isArray(this.workletSynth.midiChannels) ? this.workletSynth.midiChannels.length : 16
      );
    }
    if (this.coreProcessor) {
      return this.coreProcessor.midiChannels.length;
    }
    return Math.max(16, this.allocatedChannels.size);
  }

  public getPresetCount(): number {
    if (this.workletSynth && Array.isArray(this.workletSynth.presetList) && this.workletSynth.presetList.length > 0) {
      return this.workletSynth.presetList.length;
    }
    return this.activeBankInfo?.presets.length ?? 0;
  }

  public getVoiceCap(): number {
    return this.options.initialVoicesCap;
  }

  /** Exposes parsed BasicSoundBank for chunked offline export (W4.4 seam [MGC-10]). */
  public getActiveSoundBank(): BasicSoundBank | null {
    return this.activeSoundBank;
  }

  public listPresets(): SpessaPresetInfo[] {
    return this.activeBankInfo ? [...this.activeBankInfo.presets] : [];
  }

  public findPreset(program: number, bank: number = 0): SpessaPresetInfo | null {
    if (!this.activeBankInfo) return null;
    const exact = this.activeBankInfo.presets.find(
      (p) => p.program === program && p.bank === bank
    );
    if (exact) return exact;
    return this.activeBankInfo.presets.find((p) => p.program === program) ?? null;
  }

  /**
   * Attaches an AudioContext, attempting lazy `spessasynth_lib` `WorkletSynthesizer`
   * and degrading gracefully to `'core-offline'` in jsdom/Node/Electron `file://` [SE-01/SE-02].
   */
  public async attachAudioContext(
    ctx: BaseAudioContext,
    destination?: AudioNode
  ): Promise<SpessaAdapterMode> {
    this.sampleRate = ctx.sampleRate || 48000;
    this.audioCtx = ctx;

    const customFactory = this.options.workletSynthFactory;
    if (!customFactory && (!this.options.enableWorklet || !SpessaSynthAdapter.isWorkletSupported(ctx))) {
      this.mode = 'core-offline';
      return 'core-offline';
    }

    try {
      if (!customFactory && !SpessaSynthAdapter.registeredContexts.has(ctx)) {
        const audioWorklet = (ctx as AudioContext).audioWorklet;
        let loaded = false;
        const primaryUrl =
          this.options.workletModuleUrl ??
          (typeof window !== 'undefined' && window.location?.protocol !== 'file:'
            ? '/spessasynth_processor.min.js'
            : null);

        if (primaryUrl) {
          try {
            await audioWorklet.addModule(primaryUrl);
            loaded = true;
          } catch {
            loaded = false;
          }
        }

        if (!loaded) {
          const fallbackUrl = await this.resolveWorkletModuleUrl();
          if (!fallbackUrl) {
            this.mode = 'core-offline';
            return 'core-offline';
          }
          await audioWorklet.addModule(fallbackUrl);
        }
        SpessaSynthAdapter.registeredContexts.add(ctx);
      }

      const synthConfig = {
        eventsEnabled: false,
        convolverMode: false,
        decodedSampleBudget: this.options.decodedSampleBudgetBytes,
      };
      const synth = customFactory
        ? customFactory(ctx, synthConfig)
        : new (await import('spessasynth_lib')).WorkletSynthesizer(ctx, synthConfig);

      const dest = destination ?? ctx.destination;
      synth.connect(dest);
      this.workletSynth = synth;
      this.workletBankLoaded = false;
      this.workletChannelCount = Math.max(
        16,
        Array.isArray(synth.midiChannels) ? synth.midiChannels.length : 16
      );
      this.connectedDestination = dest;

      await synth.isReady;
      try {
        synth.setSystemParameter('voiceCap', this.options.initialVoicesCap);
      } catch {
        // Ignore if mock or older synth lacks voiceCap system parameter
      }

      // Upload a cloned copy of the raw bank buffer so transfer never detaches active buffers [MGC-10]
      if (this.pendingWorkletRawBuffer && this.currentBankKey) {
        const rawCopy = this.pendingWorkletRawBuffer.slice(0);
        await synth.soundBankManager.addSoundBank(rawCopy, this.currentBankKey, 0);
        await synth.isReady;
        this.workletBankLoaded = true;
        this.pendingWorkletRawBuffer = null;
        this.reapplyChannelPrograms();
      } else if (this.activeBankInfo && customFactory) {
        // Custom test harness bank already loaded
        this.workletBankLoaded = true;
        this.reapplyChannelPrograms();
      }

      this.mode = 'worklet';
      return 'worklet';
    } catch {
      if (this.pendingWorkletRawBuffer && this.pendingWorkletRawBuffer.byteLength === 0) {
        this.pendingWorkletRawBuffer = null;
      }
      this.workletSynth = null;
      this.workletBankLoaded = false;
      this.workletChannelCount = 16;
      this.connectedDestination = null;
      this.mode = 'core-offline';
      return 'core-offline';
    }
  }

  private async resolveWorkletModuleUrl(): Promise<string | null> {
    if (this.options.workletModuleUrl) {
      return this.options.workletModuleUrl;
    }
    if (SpessaSynthAdapter.cachedWorkletBlobUrl) {
      return SpessaSynthAdapter.cachedWorkletBlobUrl;
    }
    if (
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return null;
    }
    try {
      // Wrapped dynamic ?raw import: works in Vite dev/prod + Electron file:// Blob URL,
      // and never crashes Node/Vitest if unsupported [SE-01].
      const rawMod = (await import(
        'spessasynth_lib/dist/spessasynth_processor.min.js?raw'
      )) as { default?: string };
      const code = typeof rawMod?.default === 'string' ? rawMod.default : '';
      if (code.length === 0) return null;
      const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      SpessaSynthAdapter.cachedWorkletBlobUrl = url;
      return url;
    } catch {
      return null;
    }
  }

  /**
   * Validates, parses, lists presets, and atomically hot-swaps a `.sf2` or `.sf3` ArrayBuffer.
   * Releases raw buffers post-parse/post-handoff to minimize RAM [MGC-10].
   */
  public async loadSoundBankFromArrayBuffer(
    buffer: ArrayBuffer,
    meta: { id?: string; name: string; source: SoundBankSourceKind; license?: string }
  ): Promise<LoadedSoundBankInfo> {
    const validation = validateSoundBankBuffer(buffer, this.options.maxBankBytes, meta.name);
    if (!validation.valid) {
      throw new Error(validation.error ?? 'Invalid SoundFont buffer.');
    }

    // Parse clone so original buffer remains intact if worklet transfer is needed
    const parsedBank = SoundBankLoader.fromArrayBuffer(buffer.slice(0));
    const nextId = meta.id ?? `user_${Date.now()}_${this.bankIdCounter + 1}`;

    const rawPresets = parsedBank.presets ?? [];
    const presets: SpessaPresetInfo[] = rawPresets
      .map((p) => {
        const isDrum = Boolean(p.isDrum || p.isGMGSDrum);
        const bankNum = isDrum ? 128 : (p.bankMSB ?? 0);
        return {
          bank: bankNum,
          program: p.program ?? 0,
          name: String(p.name ?? `Program ${p.program ?? 0}`).trim(),
          isPercussion: isDrum,
          bankId: nextId,
        };
      })
      .sort((a, b) => a.bank - b.bank || a.program - b.program);

    if (presets.length === 0) {
      throw new Error('SoundFont contains zero valid presets.');
    }

    // Atomic hot-swap: initialize processor if needed, delete previous bank FIRST to avoid 2x RAM spike [MGC-10]
    if (!this.coreProcessor) {
      this.coreProcessor = new SpessaSynthProcessor(this.sampleRate, {
        eventsEnabled: false,
        effectsEnabled: !this.options.dryOnly,
        decodedSampleBudget: this.options.decodedSampleBudgetBytes,
      });
      this.coreProcessor.setSystemParameter('voiceCap', this.options.initialVoicesCap);
    }

    this.stopAll(true);

    const prevKey = this.currentBankKey;
    const nextBankKey = `tenuto_bank_${++this.bankIdCounter}`;

    if (prevKey) {
      try {
        this.coreProcessor.soundBankManager.deleteSoundBank(prevKey, false);
      } catch {
        // Ignore if already removed
      }
    }
    this.coreProcessor.soundBankManager.addSoundBank(parsedBank, nextBankKey, 0, false);
    await this.coreProcessor.ready;

    if (this.workletSynth) {
      this.workletBankLoaded = false;
      if (prevKey) {
        try {
          await this.workletSynth.soundBankManager.deleteSoundBank(prevKey);
        } catch {
          // Ignore
        }
      }
      await this.workletSynth.soundBankManager.addSoundBank(buffer.slice(0), nextBankKey, 0);
      await this.workletSynth.isReady;
      this.workletBankLoaded = true;
      // Worklet already owns its copy — release raw buffer immediately [MGC-10]
      this.pendingWorkletRawBuffer = null;
    } else if (
      this.options.enableWorklet &&
      (!isHeadlessTestEnv() || Boolean(this.options.workletSynthFactory)) &&
      buffer.byteLength <= Math.min(this.options.maxBankBytes, MAX_PENDING_WORKLET_RAW_BYTES)
    ) {
      // Keep transient raw copy until attachAudioContext() hands it off (cleared on worklet load or dispose)
      this.pendingWorkletRawBuffer = buffer.slice(0);
    } else {
      this.pendingWorkletRawBuffer = null;
    }

    this.currentBankKey = nextBankKey;
    this.activeSoundBank = parsedBank;
    const info: LoadedSoundBankInfo = {
      id: nextId,
      name: meta.name,
      source: meta.source,
      format: validation.format === 'sf3' ? 'sf3' : 'sf2',
      byteLength: validation.byteLength,
      license: meta.license,
      presets,
      loadedAtMs: Date.now(),
    };
    this.activeBankInfo = info;

    this.reapplyChannelPrograms();
    if (this.mode === 'uninitialized') {
      this.mode = 'core-offline';
    }

    return info;
  }

  public async loadSoundBankFromFile(file: File): Promise<LoadedSoundBankInfo> {
    const buf = await file.arrayBuffer();
    return this.loadSoundBankFromArrayBuffer(buf, {
      id: `file_${file.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      name: file.name,
      source: 'file',
    });
  }

  public async loadBuiltinSoundBank(
    bankId: BuiltinSoundBankId = 'ms_basic',
    options?: {
      urls?: readonly string[];
      signal?: AbortSignal;
      onProgress?: (loadedBytes: number, totalBytes: number) => void;
      bypassCache?: boolean;
      fetchImpl?: typeof fetch;
      minRemoteBytes?: number;
    }
  ): Promise<LoadedSoundBankInfo> {
    const desc = BUILTIN_SOUNDBANKS[bankId];
    if (!desc) {
      throw new Error(`Unknown builtin soundbank: ${String(bankId)}`);
    }

    const usingDefaultMirrors = !(options?.urls && options.urls.length > 0);
    const minBytesRequired =
      options?.minRemoteBytes ??
      (usingDefaultMirrors && !options?.fetchImpl && desc.format === 'sf3'
        ? MIN_REMOTE_SF3_BYTES
        : 24);

    if (!options?.bypassCache) {
      const cached = await this.vault.get(desc.id);
      if (cached) {
        const cachedCheck = validateSoundBankBuffer(cached, this.options.maxBankBytes, `${desc.id}.${desc.format}`);
        if (cachedCheck.valid && cached.byteLength >= minBytesRequired) {
          options?.onProgress?.(cached.byteLength, cached.byteLength);
          return this.loadSoundBankFromArrayBuffer(cached, {
            id: desc.id,
            name: desc.name,
            source: 'builtin',
            license: desc.license,
          });
        }
      }
    }

    if (isHeadlessTestEnv() && usingDefaultMirrors && !options?.fetchImpl) {
      throw new Error(
        `Skipping external SoundBank fetch for '${desc.name}' in headless test environment.`
      );
    }

    const fetcher = options?.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) {
      throw new Error(`No fetch implementation available to load '${desc.name}'.`);
    }

    const urls = options?.urls && options.urls.length > 0 ? options.urls : desc.urls;
    let lastErr: unknown = null;

    for (const url of urls) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      const onExternalAbort = () => controller.abort();
      options?.signal?.addEventListener('abort', onExternalAbort, { once: true });

      try {
        const resp = await fetcher(url, {
          mode: 'cors',
          credentials: 'omit',
          signal: controller.signal,
        });
        if (!resp.ok) {
          lastErr = new Error(`HTTP ${resp.status} fetching ${url}`);
          continue;
        }
        const buf = await resp.arrayBuffer();
        const check = validateSoundBankBuffer(buf, this.options.maxBankBytes, url);
        if (!check.valid) {
          lastErr = new Error(check.error ?? `Invalid RIFF/sfbk payload from ${url}`);
          continue;
        }
        if (buf.byteLength < minBytesRequired) {
          lastErr = new Error(
            `SoundBank payload from ${url} too small (${buf.byteLength} bytes < ${minBytesRequired} bytes)`
          );
          continue;
        }
        options?.onProgress?.(buf.byteLength, buf.byteLength);
        await this.vault.put(desc.id, buf);
        return await this.loadSoundBankFromArrayBuffer(buf, {
          id: desc.id,
          name: desc.name,
          source: 'builtin',
          license: desc.license,
        });
      } catch (err) {
        lastErr = err;
        if (options?.signal?.aborted) break;
      } finally {
        clearTimeout(timeoutId);
        options?.signal?.removeEventListener('abort', onExternalAbort);
      }
    }

    throw new Error(
      `Failed to download builtin SoundBank '${desc.name}': ${
        lastErr instanceof Error ? lastErr.message : String(lastErr)
      }`
    );
  }

  /**
   * Ensures the default MIT Tier 1 `.sf3` SoundBank is loaded (Memory -> OPFS/CacheStorage -> remote mirrors).
   * Never performs external network fetches in headless Vitest/jsdom environments unless a custom `fetchImpl` is provided.
   */
  public async ensureTier1Sf3Loaded(options?: {
    urls?: readonly string[];
    signal?: AbortSignal;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
    fetchImpl?: typeof fetch;
    minRemoteBytes?: number;
  }): Promise<LoadedSoundBankInfo | null> {
    if (this.activeBankInfo) {
      return this.activeBankInfo;
    }
    if (this.tier1LoadPromise) {
      return this.tier1LoadPromise;
    }

    const loadTask = (async (): Promise<LoadedSoundBankInfo | null> => {
      try {
        if (isHeadlessTestEnv() && !options?.fetchImpl && !(options?.urls && options.urls.length > 0)) {
          const cached = await this.vault.get('ms_basic');
          if (cached && validateSoundBankBuffer(cached, this.options.maxBankBytes, 'MS_Basic.sf3').valid) {
            return await this.loadSoundBankFromArrayBuffer(cached, {
              id: BUILTIN_SOUNDBANKS.ms_basic.id,
              name: BUILTIN_SOUNDBANKS.ms_basic.name,
              source: 'builtin',
              license: BUILTIN_SOUNDBANKS.ms_basic.license,
            });
          }
          return null;
        }
        return await this.loadBuiltinSoundBank('ms_basic', options);
      } catch {
        return null;
      } finally {
        this.tier1LoadPromise = null;
      }
    })();

    this.tier1LoadPromise = loadTask;
    return loadTask;
  }

  // --- Dynamic multi-channel allocation & real-time MIDI control surface ---

  /**
   * Ensures both the offline coreProcessor and live WorkletSynthesizer have allocated
   * MIDI channels up through `channel` (calling `addNewChannel()` beyond channel 15).
   */
  public ensureChannelAllocated(channel: number): number {
    const ch = clampFiniteInt(channel, 0, 255, 0);
    if (this.coreProcessor) {
      while (this.coreProcessor.midiChannels.length <= ch) {
        this.coreProcessor.createMIDIChannel();
      }
    }
    if (this.workletSynth) {
      if (Array.isArray(this.workletSynth.midiChannels)) {
        this.workletChannelCount = Math.max(
          this.workletChannelCount,
          this.workletSynth.midiChannels.length
        );
      }
      while (this.workletChannelCount <= ch) {
        this.workletSynth.addNewChannel();
        this.workletChannelCount++;
      }
    }
    return ch;
  }

  /**
   * Deterministically maps a score track ID to a dedicated non-colliding MIDI channel:
   * - Melodic tracks skip channel 9 and dynamically expand beyond 16 via `addNewChannel()`.
   * - Percussion tracks claim channel 9 first, then dedicated drum channels beyond 15 if needed.
   */
  public allocateChannelForTrack(trackId: string, isPercussion: boolean = false): number {
    const key = trackId || 'orch';
    const existing = this.trackChannels.get(key);
    if (existing !== undefined) {
      return this.ensureChannelAllocated(existing);
    }

    let ch: number;
    if (isPercussion && !this.allocatedChannels.has(9)) {
      ch = 9;
    } else {
      ch = 0;
      while (this.allocatedChannels.has(ch) || (!isPercussion && ch === 9)) {
        ch++;
      }
    }

    this.ensureChannelAllocated(ch);
    this.trackChannels.set(key, ch);
    this.allocatedChannels.add(ch);
    this.channelNienteActive.set(ch, false);

    // Initialize clean audible defaults on freshly claimed channel
    this.controlChange(ch, 7, 100);
    this.controlChange(ch, 11, 127);
    this.controlChange(ch, 10, 64);
    if (this.options.dryOnly) {
      this.controlChange(ch, 91, 0);
      this.controlChange(ch, 93, 0);
    }
    return ch;
  }

  public getTrackChannel(trackId: string): number | undefined {
    return this.trackChannels.get(trackId);
  }

  public resetTrackChannelAssignments(): void {
    this.trackChannels.clear();
    this.allocatedChannels.clear();
    this.channelCc7.clear();
    this.channelCc11.clear();
    this.channelNienteActive.clear();
  }

  public setChannelProgram(
    channel: number,
    program: number,
    bank: number = 0,
    isPercussion?: boolean
  ): void {
    const ch = this.ensureChannelAllocated(channel);
    const prog = clampFiniteInt(program, 0, 127, 0);
    const drum = Boolean(isPercussion || bank === 128 || ch === 9);
    let resolvedBank = drum ? 0 : clampFiniteInt(bank, 0, 127, 0);

    // Verify requested bank exists in loaded presets; fall back to GM Bank 0 to avoid empty banks
    if (!drum && resolvedBank !== 0 && this.activeBankInfo) {
      const exact = this.activeBankInfo.presets.some(
        (p) => !p.isPercussion && p.bank === resolvedBank && p.program === prog
      );
      if (!exact) {
        resolvedBank = 0;
      }
    }

    this.channelPrograms.set(ch, { bank: resolvedBank, program: prog, isPercussion: drum });

    if (this.coreProcessor) {
      if (drum && ch !== 9) {
        this.coreProcessor.midiChannels[ch]?.setDrums?.(true);
      }
      this.coreProcessor.controllerChange(ch, 0 as MIDIController, resolvedBank);
      this.coreProcessor.controllerChange(ch, 32 as MIDIController, 0);
      this.coreProcessor.programChange(ch, prog);
      if (this.options.dryOnly) {
        this.coreProcessor.controllerChange(ch, 91 as MIDIController, 0);
        this.coreProcessor.controllerChange(ch, 93 as MIDIController, 0);
      }
    }
    if (this.workletSynth) {
      if (drum && ch !== 9) {
        this.workletSynth.midiChannels?.[ch]?.setDrums?.(true);
      }
      this.workletSynth.controllerChange(ch, 0 as MIDIController, resolvedBank);
      this.workletSynth.controllerChange(ch, 32 as MIDIController, 0);
      this.workletSynth.programChange(ch, prog);
      if (this.options.dryOnly) {
        this.workletSynth.controllerChange(ch, 91 as MIDIController, 0);
        this.workletSynth.controllerChange(ch, 93 as MIDIController, 0);
      }
    }
  }

  public noteOn(
    channel: number,
    midi: number,
    velocity: number,
    options?: { isNiente?: boolean }
  ): void {
    const ch = this.ensureChannelAllocated(channel);
    const note = clampFiniteInt(midi, 0, 127, 60);
    const vel = clampFiniteInt(velocity, 1, 127, 80);

    // Protect non-niente notes from inheriting a muted CC7 or CC11=0 state from a preceding .niente passage
    if (!options?.isNiente) {
      if ((this.channelCc7.get(ch) ?? 100) <= 0) {
        this.controlChange(ch, 7, 100);
      }
      if ((this.channelCc11.get(ch) ?? 127) <= 0 || this.channelNienteActive.get(ch)) {
        this.controlChange(ch, 11, 127);
      }
      this.channelNienteActive.set(ch, false);
    } else {
      this.channelNienteActive.set(ch, true);
    }

    if (this.workletSynth) {
      this.workletSynth.noteOn(ch, note, vel);
    } else if (this.coreProcessor) {
      this.coreProcessor.noteOn(ch, note, vel);
    }
  }

  public noteOff(channel: number, midi: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const note = clampFiniteInt(midi, 0, 127, 60);
    if (this.workletSynth) {
      this.workletSynth.noteOff(ch, note);
    } else if (this.coreProcessor) {
      this.coreProcessor.noteOff(ch, note);
    }
  }

  public controlChange(channel: number, cc: number, value: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const c = clampFiniteInt(cc, 0, 127, 0);
    const v =
      this.options.dryOnly && (c === 91 || c === 93)
        ? 0
        : clampFiniteInt(value, 0, 127, 0);

    if (c === 7) {
      this.channelCc7.set(ch, v);
    } else if (c === 11) {
      this.channelCc11.set(ch, v);
      if (v > 0) {
        this.channelNienteActive.set(ch, false);
      }
    }

    if (this.workletSynth) {
      this.workletSynth.controllerChange(ch, c as MIDIController, v);
    } else if (this.coreProcessor) {
      this.coreProcessor.controllerChange(ch, c as MIDIController, v);
    }
  }

  public pitchBend(channel: number, value14Bit: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const val = clampFiniteInt(value14Bit, 0, 16383, 8192);
    if (this.workletSynth) {
      this.workletSynth.pitchWheel(ch, val);
    } else if (this.coreProcessor) {
      this.coreProcessor.pitchWheel(ch, val);
    }
  }

  public stopAll(force: boolean = false): void {
    this.coreProcessor?.stopAll(force);
    this.workletSynth?.stopAll(force);
  }

  /**
   * Streaming chunked offline renderer with optional split-channel stems.
   * Allocates strictly ONE quantum-aligned chunk buffer at a time (eliminates 15 GiB OOM [MGC-10]).
   */
  public async renderEventsInChunks(
    events: readonly SpessaMidiEvent[],
    durationSec: number,
    onChunk: (chunk: SpessaRenderChunk) => void | Promise<void>,
    options?: {
      sampleRate?: number;
      splitChannels?: boolean;
      dryOnly?: boolean;
      tailSec?: number;
      chunkFrames?: number;
      signal?: AbortSignal;
    }
  ): Promise<{ sampleRate: number; totalFrames: number; totalChunks: number }> {
    if (!this.activeSoundBank) {
      throw new Error('Cannot render offline: no SoundFont bank is currently loaded.');
    }

    const sr = options?.sampleRate && options.sampleRate > 0 ? options.sampleRate : this.sampleRate;
    const dryOnly = options?.dryOnly ?? this.options.dryOnly;
    const splitChannels = Boolean(options?.splitChannels);
    const tailSec = Math.max(0, options?.tailSec ?? 0.75);
    const totalFrames = Math.max(128, Math.ceil((Math.max(0, durationSec) + tailSec) * sr));
    const defaultChunkFrames = Math.max(128, Math.floor((sr * 4) / 128) * 128);
    const chunkFrames = Math.max(
      128,
      Math.floor((options?.chunkFrames ?? defaultChunkFrames) / 128) * 128
    );

    // Fresh isolated SpessaSynthProcessor guarantees deterministic output without mutating live voices
    const processor = new SpessaSynthProcessor(sr, {
      eventsEnabled: false,
      effectsEnabled: !dryOnly,
      maxBufferSize: 128,
      decodedSampleBudget: this.options.decodedSampleBudgetBytes,
    });
    processor.setSystemParameter('voiceCap', this.options.initialVoicesCap);
    processor.soundBankManager.addSoundBank(this.activeSoundBank, 'offline_render', 0, false);

    try {
      await processor.ready;

      // Determine max channel & sort events stably by sample frame
      let maxChannel = 15;
      const usedChannels = new Set<number>();
      const sorted: SortedScheduledEvent[] = events.map((event, idx) => {
        const ch = Math.max(0, Math.floor(event.channel));
        if (ch > maxChannel) maxChannel = ch;
        usedChannels.add(ch);
        return {
          frame: Math.max(0, Math.round(event.timeSec * sr)),
          order: eventOrderPriority(event) * 1_000_000 + idx,
          event,
        };
      });
      sorted.sort((a, b) => a.frame - b.frame || a.order - b.order);

      while (processor.midiChannels.length <= maxChannel) {
        processor.createMIDIChannel();
      }

      // Apply cached channel programs as initial defaults before score events
      for (const [ch, cfg] of this.channelPrograms.entries()) {
        while (processor.midiChannels.length <= ch) {
          processor.createMIDIChannel();
        }
        processor.controllerChange(ch, 0 as MIDIController, cfg.bank);
        processor.programChange(ch, cfg.program);
        if (dryOnly) {
          processor.controllerChange(ch, 91 as MIDIController, 0);
          processor.controllerChange(ch, 93 as MIDIController, 0);
        }
      }

      const totalChunks = Math.ceil(totalFrames / chunkFrames);
      const leftBuf = new Float32Array(chunkFrames);
      const rightBuf = new Float32Array(chunkFrames);

      // Reusable per-chunk channel stems if splitChannels is enabled
      let channelOutputs: Float32Array[][] | undefined;
      let channelStemsMap: Map<number, { left: Float32Array; right: Float32Array }> | undefined;
      if (splitChannels) {
        const chCount = processor.midiChannels.length;
        channelOutputs = new Array<Float32Array[]>(chCount);
        channelStemsMap = new Map();
        const dummyL = new Float32Array(chunkFrames);
        const dummyR = new Float32Array(chunkFrames);
        for (let c = 0; c < chCount; c++) {
          if (usedChannels.has(c)) {
            const chL = new Float32Array(chunkFrames);
            const chR = new Float32Array(chunkFrames);
            channelOutputs[c] = [chL, chR];
            channelStemsMap.set(c, { left: chL, right: chR });
          } else {
            channelOutputs[c] = [dummyL, dummyR];
          }
        }
      }

      const QUANTUM = 128;
      let evIdx = 0;
      let absCursor = 0;

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        if (options?.signal?.aborted) {
          throw new Error('Offline SoundFont render aborted.');
        }

        const startFrame = chunkIndex * chunkFrames;
        const frameCount = Math.min(chunkFrames, totalFrames - startFrame);
        leftBuf.fill(0, 0, frameCount);
        rightBuf.fill(0, 0, frameCount);
        if (channelStemsMap) {
          for (const pair of channelStemsMap.values()) {
            pair.left.fill(0, 0, frameCount);
            pair.right.fill(0, 0, frameCount);
          }
        }

        let localCursor = 0;
        while (localCursor < frameCount) {
          while (evIdx < sorted.length && sorted[evIdx].frame <= absCursor) {
            dispatchMidiEvent(processor, sorted[evIdx].event, dryOnly);
            evIdx++;
          }
          const nextEvFrame = evIdx < sorted.length ? sorted[evIdx].frame : totalFrames;
          const step = Math.min(
            QUANTUM,
            frameCount - localCursor,
            Math.max(1, nextEvFrame - absCursor)
          );

          processor.process(leftBuf, rightBuf, localCursor, step, channelOutputs);

          localCursor += step;
          absCursor += step;
        }

        // Scrub any non-finite samples
        for (let i = 0; i < frameCount; i++) {
          if (!Number.isFinite(leftBuf[i])) leftBuf[i] = 0;
          if (!Number.isFinite(rightBuf[i])) rightBuf[i] = 0;
        }
        if (channelStemsMap) {
          for (const pair of channelStemsMap.values()) {
            for (let i = 0; i < frameCount; i++) {
              if (!Number.isFinite(pair.left[i])) pair.left[i] = 0;
              if (!Number.isFinite(pair.right[i])) pair.right[i] = 0;
            }
          }
        }

        await onChunk({
          chunkIndex,
          totalChunks,
          startFrame,
          frameCount,
          sampleRate: sr,
          left: frameCount === chunkFrames ? leftBuf : leftBuf.subarray(0, frameCount),
          right: frameCount === chunkFrames ? rightBuf : rightBuf.subarray(0, frameCount),
          channelStems: channelStemsMap,
        });
      }

      return { sampleRate: sr, totalFrames, totalChunks };
    } finally {
      // Detach shared BasicSoundBank BEFORE processor.destroy() so destroySoundBank() never wipes activeSoundBank [B6]
      try {
        processor.soundBankManager.deleteSoundBank('offline_render', false);
      } catch {
        // Ignore if already detached
      }
      try {
        processor.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  /**
   * Convenience offline render returning contiguous buffers for short/medium durations.
   * Guards against monolithic OOM on long symphonies with splitChannels [MGC-10].
   */
  public async renderEventsOffline(
    events: readonly SpessaMidiEvent[],
    durationSec: number,
    options?: {
      sampleRate?: number;
      splitChannels?: boolean;
      dryOnly?: boolean;
      tailSec?: number;
    }
  ): Promise<SpessaOfflineRenderResult> {
    const sr = options?.sampleRate && options.sampleRate > 0 ? options.sampleRate : this.sampleRate;
    const tailSec = Math.max(0, options?.tailSec ?? 0.75);
    const totalFrames = Math.max(128, Math.ceil((Math.max(0, durationSec) + tailSec) * sr));
    const usedChannels = new Set<number>();
    for (const ev of events) {
      usedChannels.add(Math.max(0, Math.floor(ev.channel)));
    }

    const totalChannelPairs = 1 + (options?.splitChannels ? usedChannels.size : 0);
    const estimatedBytes = totalFrames * totalChannelPairs * 2 * 4;
    if (estimatedBytes > MAX_MONOLITHIC_OFFLINE_BYTES) {
      throw new Error(
        `Monolithic renderEventsOffline would allocate ${(estimatedBytes / (1024 * 1024)).toFixed(1)} MiB (> 128 MiB limit). Use renderEventsInChunks() for long or split-channel renders.`
      );
    }

    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);
    let channelStems: Map<number, { left: Float32Array; right: Float32Array }> | undefined;
    if (options?.splitChannels) {
      channelStems = new Map();
      for (const ch of usedChannels) {
        channelStems.set(ch, {
          left: new Float32Array(totalFrames),
          right: new Float32Array(totalFrames),
        });
      }
    }

    await this.renderEventsInChunks(
      events,
      durationSec,
      (chunk) => {
        left.set(chunk.left.subarray(0, chunk.frameCount), chunk.startFrame);
        right.set(chunk.right.subarray(0, chunk.frameCount), chunk.startFrame);
        if (channelStems && chunk.channelStems) {
          for (const [ch, pair] of chunk.channelStems.entries()) {
            const dst = channelStems.get(ch);
            if (dst) {
              dst.left.set(pair.left.subarray(0, chunk.frameCount), chunk.startFrame);
              dst.right.set(pair.right.subarray(0, chunk.frameCount), chunk.startFrame);
            }
          }
        }
      },
      options
    );

    return {
      sampleRate: sr,
      frameCount: totalFrames,
      left,
      right,
      channelStems,
    };
  }

  public dispose(): void {
    this.stopAll(true);
    if (this.workletSynth && this.connectedDestination) {
      try {
        this.workletSynth.disconnect(this.connectedDestination);
      } catch {
        // Ignore
      }
    }
    this.workletSynth = null;
    this.workletBankLoaded = false;
    this.workletChannelCount = 16;
    this.connectedDestination = null;
    if (this.coreProcessor) {
      try {
        this.coreProcessor.destroy();
      } catch {
        // Ignore
      }
      this.coreProcessor = null;
    }
    this.activeSoundBank = null;
    this.pendingWorkletRawBuffer = null;
    this.activeBankInfo = null;
    this.currentBankKey = null;
    this.audioCtx = null;
    this.channelPrograms.clear();
    this.resetTrackChannelAssignments();
    this.vault.clearMemory();
    this.mode = 'uninitialized';
  }

  private reapplyChannelPrograms(): void {
    for (const [ch, cfg] of this.channelPrograms.entries()) {
      this.setChannelProgram(ch, cfg.program, cfg.bank, cfg.isPercussion);
      const savedVol = this.channelCc7.get(ch) ?? 100;
      const savedExpr = this.channelCc11.get(ch) ?? 127;
      this.controlChange(ch, 7, savedVol > 0 ? savedVol : 100);
      this.controlChange(ch, 11, savedExpr > 0 ? savedExpr : 127);
    }
  }
}
