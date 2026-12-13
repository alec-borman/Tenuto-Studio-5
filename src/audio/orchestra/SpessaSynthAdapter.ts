import {
  type BasicSoundBank,
  type MIDIController,
  SoundBankLoader,
  SpessaSynthProcessor,
} from 'spessasynth_core';
import type { WorkletSynthesizer } from 'spessasynth_lib';

export function isHeadlessTestEnv(): boolean {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> }; navigator?: { userAgent?: string } };
  if (g.process?.env && (g.process.env.VITEST || g.process.env.NODE_ENV === 'test')) return true;
  return typeof g.navigator?.userAgent === 'string' && /jsdom|happy-dom/i.test(g.navigator.userAgent);
}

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
  'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
];

export const MIN_REMOTE_SF3_BYTES = 1_000_000;

export const BUILTIN_SOUNDBANKS: Record<BuiltinSoundBankId, SoundBankDescriptor> = {
  ms_basic: {
    id: 'ms_basic', name: 'MS Basic (MuseScore Orchestral GM)', version: '4.4.4', format: 'sf3',
    license: 'MIT', approxBytes: 51_500_000, isDefault: true, urls: TIER1_SF3_MIRRORS,
  },
  generaluser_gs: {
    id: 'generaluser_gs', name: 'GeneralUser GS', version: '2.0.3', format: 'sf2',
    license: 'GeneralUser GS License v2.0 (Permissive)', approxBytes: 31_400_000,
    urls: ['https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2'],
  },
};

export const GM_PROGRAM_BY_INSTRUMENT: Readonly<Record<string, number>> = {
  acoustic_grand_piano: 0, bright_acoustic_piano: 1, electric_grand_piano: 2, honkytonk_piano: 3,
  electric_piano_1: 4, electric_piano_2: 5, harpsichord: 6, clavinet: 7, celesta: 8, glockenspiel: 9,
  music_box: 10, vibraphone: 11, marimba: 12, xylophone: 13, tubular_bells: 14, dulcimer: 15,
  drawbar_organ: 16, percussive_organ: 17, rock_organ: 18, church_organ: 19, reed_organ: 20,
  accordion: 21, harmonica: 22, tango_accordion: 23, acoustic_guitar_nylon: 24, acoustic_guitar_steel: 25,
  electric_guitar_jazz: 26, electric_guitar_clean: 27, electric_guitar_muted: 28, overdriven_guitar: 29,
  distortion_guitar: 30, guitar_harmonics: 31, acoustic_bass: 32, electric_bass_finger: 33,
  electric_bass_pick: 34, fretless_bass: 35, slap_bass_1: 36, slap_bass_2: 37, synth_bass_1: 38,
  synth_bass_2: 39, violin: 40, viola: 41, cello: 42, contrabass: 43, tremolo_strings: 44,
  pizzicato_strings: 45, orchestral_harp: 46, timpani: 47, string_ensemble_1: 48, string_ensemble_2: 49,
  synth_strings_1: 50, synth_strings_2: 51, choir_aahs: 52, voice_oohs: 53, synth_choir: 54,
  orchestra_hit: 55, trumpet: 56, trombone: 57, tuba: 58, muted_trumpet: 59, french_horn: 60,
  brass_section: 61, synth_brass_1: 62, synth_brass_2: 63, soprano_sax: 64, alto_sax: 65,
  tenor_sax: 66, baritone_sax: 67, oboe: 68, english_horn: 69, bassoon: 70, clarinet: 71,
  piccolo: 72, flute: 73, recorder: 74, pan_flute: 75, blown_bottle: 76, shakuhachi: 77,
  whistle: 78, ocarina: 79, lead_1_square: 80, lead_2_sawtooth: 81, lead_3_calliope: 82,
  lead_4_chiff: 83, lead_5_charang: 84, lead_6_voice: 85, lead_7_fifths: 86, lead_8_bass_lead: 87,
  pad_1_new_age: 88, pad_2_warm: 89, pad_3_polysynth: 90, pad_4_choir: 91, pad_5_bowed: 92,
  pad_6_metallic: 93, pad_7_halo: 94, pad_8_sweep: 95, sitar: 104, banjo: 105, shamisen: 106,
  koto: 107, kalimba: 108, bagpipe: 109, fiddle: 110, shanai: 111, steel_drums: 114,
  taiko_drum: 116, melodic_tom: 117, salamander_grand: 0, grand_piano: 0, piano: 0,
  double_bass: 43, harp: 46, strings: 48, choir: 52, voice: 52, horn: 60,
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
  decodedSampleBudgetBytes?: number;
  workletSynthFactory?: (
    ctx: BaseAudioContext,
    config: { eventsEnabled: boolean; convolverMode: boolean; decodedSampleBudget: number }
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

export const MAX_SOUNDBANK_BYTES_DEFAULT = 512 * 1024 * 1024;
const MAX_VAULT_MEMORY_BYTES = 64 * 1024 * 1024;
const MAX_PENDING_WORKLET_RAW_BYTES = 256 * 1024 * 1024;
const MAX_MONOLITHIC_OFFLINE_BYTES = 128 * 1024 * 1024;
const DEFAULT_DECODED_BUDGET_BYTES = 48 * 1024 * 1024;
const DEFAULT_VOICE_CAP = 350;

const clampInt = (v: number, min: number, max: number, fb: number): number =>
  Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fb;

export function validateSoundBankBuffer(
  buffer: ArrayBuffer | Uint8Array,
  maxBytes: number = MAX_SOUNDBANK_BYTES_DEFAULT,
  filenameHint?: string
): SoundBankValidationResult {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const byteLength = bytes.byteLength;
  if (byteLength < 24) return { valid: false, format: 'unknown', byteLength, error: 'SoundFont file is too small (< 24 bytes).' };
  if (byteLength > maxBytes) return { valid: false, format: 'unknown', byteLength, error: `SoundFont exceeds max size (${maxBytes} bytes).` };
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x73 || bytes[9] !== 0x66 || bytes[10] !== 0x62 || bytes[11] !== 0x6b) {
    return { valid: false, format: 'unknown', byteLength, error: 'Invalid RIFF/sfbk header: expected .sf2 or .sf3 SoundFont file.' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, byteLength);
  const riffChunkSize = view.getUint32(4, true);
  if (riffChunkSize === 0 || riffChunkSize + 8 > byteLength + 16) {
    return { valid: false, format: 'unknown', byteLength, riffChunkSize, error: `Truncated RIFF chunk size (${riffChunkSize} vs ${byteLength}).` };
  }
  let format: 'sf2' | 'sf3' = filenameHint && /\.sf3$/i.test(filenameHint.trim()) ? 'sf3' : 'sf2';
  if (format === 'sf2') {
    const lim = Math.min(byteLength - 8, 65536);
    for (let i = 12; i < lim; i++) {
      if (bytes[i] === 0x69 && bytes[i + 1] === 0x66 && bytes[i + 2] === 0x69 && bytes[i + 3] === 0x6c && i + 10 <= byteLength && view.getUint16(i + 8, true) >= 3) {
        format = 'sf3';
        break;
      }
      if (bytes[i] === 0x4f && bytes[i + 1] === 0x67 && bytes[i + 2] === 0x67 && bytes[i + 3] === 0x53) {
        format = 'sf3';
        break;
      }
    }
  }
  return { valid: true, format, byteLength, riffChunkSize };
}

class SoundBankVault {
  private static readonly OPFS_DIR = 'tenuto-soundbanks-v1';
  private static readonly CACHE_NAME = 'tenuto-soundbanks-v1';
  private static readonly CACHE_ORIGIN = 'https://tenuto.local/soundbanks/';
  private static readonly IDB_NAME = 'tenuto-sf2-idb-v1';
  private static readonly IDB_STORE = 'banks';
  private memory = new Map<string, ArrayBuffer>();
  private memoryBytes = 0;

  private async openOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(SoundBankVault.OPFS_DIR, { create: true });
      const probe = '__tenuto_sf_probe__';
      let created = false;
      try {
        const fh = await dir.getFileHandle(probe, { create: true });
        created = true;
        return typeof (fh as unknown as { createWritable?: unknown }).createWritable === 'function' ? dir : null;
      } finally {
        if (created) await dir.removeEntry(probe).catch(() => {});
      }
    } catch { return null; }
  }

  private async openCache(): Promise<Cache | null> {
    try {
      const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
      return cs && typeof cs.open === 'function' ? await cs.open(SoundBankVault.CACHE_NAME) : null;
    } catch { return null; }
  }

  private async openIdb(timeoutMs = 1500): Promise<IDBDatabase | null> {
    try {
      const idb = (globalThis as unknown as { indexedDB?: IDBFactory }).indexedDB;
      if (!idb || typeof idb.open !== 'function') return null;
      return await new Promise<IDBDatabase | null>((resolve) => {
        let doneFlag = false;
        const done = (db: IDBDatabase | null) => { if (!doneFlag) { doneFlag = true; clearTimeout(t); resolve(db); } };
        const t = setTimeout(() => done(null), timeoutMs);
        const req = idb.open(SoundBankVault.IDB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(SoundBankVault.IDB_STORE)) req.result.createObjectStore(SoundBankVault.IDB_STORE);
        };
        req.onsuccess = () => done(req.result);
        req.onerror = req.onblocked = () => done(null);
      });
    } catch { return null; }
  }

  public async get(id: string): Promise<ArrayBuffer | null> {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = await this.openOpfsDir();
    if (dir) {
      try { return await (await (await dir.getFileHandle(`${safeId}.sfbin`)).getFile()).arrayBuffer(); } catch {}
    }
    const cache = await this.openCache();
    if (cache) {
      try {
        const r = await cache.match(`${SoundBankVault.CACHE_ORIGIN}${encodeURIComponent(safeId)}`);
        if (r?.ok) return await r.arrayBuffer();
      } catch {}
    }
    const db = await this.openIdb();
    if (db) {
      try {
        const res = await new Promise<ArrayBuffer | null>((resolve) => {
          const tx = db.transaction(SoundBankVault.IDB_STORE, 'readonly');
          const req = tx.objectStore(SoundBankVault.IDB_STORE).get(safeId);
          req.onsuccess = () => resolve(req.result instanceof ArrayBuffer ? req.result : null);
          req.onerror = tx.onerror = tx.onabort = () => resolve(null);
        });
        db.close();
        if (res) return res;
      } catch { try { db.close(); } catch {} }
    }
    const mem = this.memory.get(safeId);
    return mem ? mem.slice(0) : null;
  }

  public async put(id: string, buffer: ArrayBuffer): Promise<void> {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = await this.openOpfsDir();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(`${safeId}.sfbin`, { create: true });
        const w = await fh.createWritable();
        await w.write(buffer);
        await w.close();
        return;
      } catch {}
    }
    const cache = await this.openCache();
    if (cache) {
      try {
        await cache.put(`${SoundBankVault.CACHE_ORIGIN}${encodeURIComponent(safeId)}`, new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } }));
        return;
      } catch {}
    }
    const db = await this.openIdb();
    if (db) {
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(SoundBankVault.IDB_STORE, 'readwrite');
          tx.objectStore(SoundBankVault.IDB_STORE).put(buffer, safeId);
          tx.oncomplete = () => resolve();
          tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IDB error'));
        });
        db.close();
        return;
      } catch { try { db.close(); } catch {} }
    }
    if (buffer.byteLength > MAX_VAULT_MEMORY_BYTES) return;
    if (this.memory.has(safeId)) {
      this.memoryBytes = Math.max(0, this.memoryBytes - this.memory.get(safeId)!.byteLength);
      this.memory.delete(safeId);
    }
    while (this.memoryBytes + buffer.byteLength > MAX_VAULT_MEMORY_BYTES && this.memory.size > 0) {
      const oldest = this.memory.keys().next().value;
      if (!oldest) break;
      this.memoryBytes = Math.max(0, this.memoryBytes - this.memory.get(oldest)!.byteLength);
      this.memory.delete(oldest);
    }
    this.memory.set(safeId, buffer.slice(0));
    this.memoryBytes += buffer.byteLength;
  }

  public clearMemory(): void {
    this.memory.clear();
    this.memoryBytes = 0;
  }
}

const EV_PRIO: Record<SpessaMidiEvent['type'], number> = {
  programChange: 0, controller: 1, pitchBend: 2, noteOff: 3, allNotesOff: 4, noteOn: 5,
};

function dispatchMidiEvent(proc: SpessaSynthProcessor, ev: SpessaMidiEvent, dryOnly: boolean): void {
  const ch = clampInt(ev.channel, 0, 255, 0);
  while (proc.midiChannels.length <= ch) proc.createMIDIChannel();
  if (ev.type === 'programChange') {
    const isDrum = ev.bank === 128 || ch === 9;
    if (isDrum && ch !== 9) proc.midiChannels[ch]?.setDrums?.(true);
    proc.controllerChange(ch, 0 as MIDIController, isDrum ? 0 : clampInt(ev.bank ?? 0, 0, 127, 0));
    proc.controllerChange(ch, 32 as MIDIController, 0);
    proc.programChange(ch, clampInt(ev.program, 0, 127, 0));
    if (dryOnly) {
      proc.controllerChange(ch, 91 as MIDIController, 0);
      proc.controllerChange(ch, 93 as MIDIController, 0);
    }
  } else if (ev.type === 'noteOn') {
    proc.noteOn(ch, clampInt(ev.midi, 0, 127, 60), clampInt(ev.velocity, 1, 127, 80));
  } else if (ev.type === 'noteOff') {
    proc.noteOff(ch, clampInt(ev.midi, 0, 127, 60));
  } else if (ev.type === 'controller') {
    const cc = clampInt(ev.controller, 0, 127, 0);
    proc.controllerChange(ch, cc as MIDIController, dryOnly && (cc === 91 || cc === 93) ? 0 : clampInt(ev.value, 0, 127, 0));
  } else if (ev.type === 'pitchBend') {
    proc.pitchWheel(ch, ((clampInt(ev.msb, 0, 127, 64) & 0x7f) << 7) | (clampInt(ev.lsb, 0, 127, 0) & 0x7f));
  } else {
    proc.controllerChange(ch, 123 as MIDIController, 0);
  }
}

const KEYWORD_PROGRAMS: ReadonlyArray<[RegExp, number]> = [
  [/piccolo|^picc/, 72], [/flute|^fl/, 73], [/english_horn|cor_anglais/, 69], [/oboe|^ob/, 68],
  [/clarinet|^cl|^bcl/, 71], [/bassoon|^bsn|^cbsn|fagott/, 70], [/horn|^hn/, 60],
  [/muted_trumpet/, 59], [/trumpet|^tpt/, 56], [/trombone|^tbn/, 57], [/tuba|^tba/, 58],
  [/timpani|^timp/, 47], [/celesta/, 8], [/glock/, 9], [/vibraphone|vibes/, 11], [/marimba/, 12],
  [/xylophone/, 13], [/tubular|chime|bell/, 14], [/harp|^hp/, 46], [/pizz/, 45], [/tremolo/, 44],
  [/violin|^vln/, 40], [/viola|^vla/, 41], [/cello|^vc/, 42], [/contrabass|double_bass|^cb/, 43],
  [/string/, 48], [/choir|soprano|alto|tenor|vox|voice/, 52], [/organ/, 19], [/piano|grand/, 0],
];

const PERC_RE = /^(drums|drum_kit|percussion|perc|bd|sd)$|^perc|drum_kit|percussion|cymbal|snare|bass_drum|tam_tam|gong|triangle|tambourine|woodblock|castanet|crash/;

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
      initialVoicesCap: clampInt(options.initialVoicesCap ?? DEFAULT_VOICE_CAP, 32, 512, DEFAULT_VOICE_CAP),
      decodedSampleBudgetBytes: options.decodedSampleBudgetBytes ?? DEFAULT_DECODED_BUDGET_BYTES,
      workletSynthFactory: options.workletSynthFactory,
    };
  }

  public static isWorkletSupported(ctx?: BaseAudioContext | null): boolean {
    if (isHeadlessTestEnv() || !ctx) return false;
    return typeof (ctx as AudioContext).audioWorklet?.addModule === 'function' && typeof AudioWorkletNode !== 'undefined';
  }

  public static resolveGmProgramForInstrument(sfInstrument: string): { program: number; bank: number; isPercussion: boolean } {
    const clean = (sfInstrument || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (PERC_RE.test(clean)) return { program: 0, bank: 128, isPercussion: true };
    if (GM_PROGRAM_BY_INSTRUMENT[clean] !== undefined) return { program: GM_PROGRAM_BY_INSTRUMENT[clean], bank: 0, isPercussion: false };
    const stripped = clean.replace(/(_?(?:section|solo|divisi|ens|ensemble|part)?_?\d+)$/, '');
    if (GM_PROGRAM_BY_INSTRUMENT[stripped] !== undefined) return { program: GM_PROGRAM_BY_INSTRUMENT[stripped], bank: 0, isPercussion: false };
    for (const [re, program] of KEYWORD_PROGRAMS) {
      if (re.test(clean)) return { program, bank: 0, isPercussion: false };
    }
    return { program: 0, bank: 0, isPercussion: false };
  }

  public getMode(): SpessaAdapterMode { return this.mode; }
  public getLoadedBankInfo(): LoadedSoundBankInfo | null { return this.activeBankInfo; }
  public isLiveBankReady(): boolean {
    return Boolean(this.activeBankInfo && this.mode === 'worklet' && this.workletSynth && this.workletBankLoaded);
  }
  public getAllocatedChannelCount(): number {
    if (this.workletSynth) {
      return Math.max(this.workletChannelCount, Array.isArray(this.workletSynth.midiChannels) ? this.workletSynth.midiChannels.length : 16);
    }
    return this.coreProcessor ? this.coreProcessor.midiChannels.length : Math.max(16, this.allocatedChannels.size);
  }
  public getPresetCount(): number {
    if (this.workletSynth && Array.isArray(this.workletSynth.presetList) && this.workletSynth.presetList.length > 0) {
      return this.workletSynth.presetList.length;
    }
    return this.activeBankInfo?.presets.length ?? 0;
  }
  public getVoiceCap(): number { return this.options.initialVoicesCap; }
  public getActiveSoundBank(): BasicSoundBank | null { return this.activeSoundBank; }
  public listPresets(): SpessaPresetInfo[] { return this.activeBankInfo ? [...this.activeBankInfo.presets] : []; }
  public findPreset(program: number, bank: number = 0): SpessaPresetInfo | null {
    if (!this.activeBankInfo) return null;
    return this.activeBankInfo.presets.find((p) => p.program === program && p.bank === bank)
      ?? this.activeBankInfo.presets.find((p) => p.program === program) ?? null;
  }

  public async attachAudioContext(ctx: BaseAudioContext, destination?: AudioNode): Promise<SpessaAdapterMode> {
    this.sampleRate = ctx.sampleRate || 48000;
    if (this.audioCtx === ctx && this.mode === 'worklet' && this.workletSynth && this.workletBankLoaded) {
      const dest = destination ?? ctx.destination;
      if (this.connectedDestination !== dest) {
        try { if (this.connectedDestination) this.workletSynth.disconnect(this.connectedDestination); } catch {}
        try { this.workletSynth.connect(dest); this.connectedDestination = dest; } catch {}
      }
      return 'worklet';
    }
    this.audioCtx = ctx;
    const customFactory = this.options.workletSynthFactory;
    if (!customFactory && (!this.options.enableWorklet || !SpessaSynthAdapter.isWorkletSupported(ctx))) {
      this.mode = 'core-offline';
      return 'core-offline';
    }
    try {
      if (!customFactory && !SpessaSynthAdapter.registeredContexts.has(ctx)) {
        const aw = (ctx as AudioContext).audioWorklet;
        const primaryUrl = this.options.workletModuleUrl ?? (typeof window !== 'undefined' && window.location?.protocol !== 'file:' ? '/spessasynth_processor.min.js' : null);
        let loaded = false;
        if (primaryUrl) {
          try { await aw.addModule(primaryUrl); loaded = true; } catch { loaded = false; }
        }
        if (!loaded) {
          const fb = await this.resolveWorkletModuleUrl();
          if (!fb) { this.mode = 'core-offline'; return 'core-offline'; }
          await aw.addModule(fb);
        }
        SpessaSynthAdapter.registeredContexts.add(ctx);
      }
      const synthConfig = { eventsEnabled: false, convolverMode: false, decodedSampleBudget: this.options.decodedSampleBudgetBytes };
      const synth = customFactory
        ? customFactory(ctx, synthConfig)
        : new (await import('spessasynth_lib')).WorkletSynthesizer(ctx, synthConfig);
      const dest = destination ?? ctx.destination;
      synth.connect(dest);
      this.workletSynth = synth;
      this.workletBankLoaded = false;
      this.workletChannelCount = Math.max(16, Array.isArray(synth.midiChannels) ? synth.midiChannels.length : 16);
      this.connectedDestination = dest;
      await synth.isReady;
      try { synth.setSystemParameter('voiceCap', this.options.initialVoicesCap); } catch {}

      let uploadBuf = this.pendingWorkletRawBuffer;
      if (!uploadBuf && this.activeBankInfo && !customFactory) uploadBuf = await this.vault.get(this.activeBankInfo.id);
      if (uploadBuf && (this.currentBankKey || this.activeBankInfo)) {
        const bankKey = this.currentBankKey ?? `tenuto_bank_${++this.bankIdCounter}`;
        this.currentBankKey = bankKey;
        await synth.soundBankManager.addSoundBank(uploadBuf.slice(0), bankKey, 0);
        await synth.isReady;
        this.workletBankLoaded = true;
        this.pendingWorkletRawBuffer = null;
        this.reapplyChannelPrograms();
      } else if (this.activeBankInfo && customFactory) {
        this.workletBankLoaded = true;
        this.reapplyChannelPrograms();
      }
      this.mode = 'worklet';
      return 'worklet';
    } catch {
      this.workletSynth = null;
      this.workletBankLoaded = false;
      this.workletChannelCount = 16;
      this.connectedDestination = null;
      this.mode = 'core-offline';
      return 'core-offline';
    }
  }

  private async resolveWorkletModuleUrl(): Promise<string | null> {
    if (this.options.workletModuleUrl) return this.options.workletModuleUrl;
    if (SpessaSynthAdapter.cachedWorkletBlobUrl) return SpessaSynthAdapter.cachedWorkletBlobUrl;
    if (typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') return null;
    try {
      const rawMod = (await import('spessasynth_lib/dist/spessasynth_processor.min.js?raw')) as { default?: string };
      if (!rawMod?.default) return null;
      SpessaSynthAdapter.cachedWorkletBlobUrl = URL.createObjectURL(new Blob([rawMod.default], { type: 'application/javascript' }));
      return SpessaSynthAdapter.cachedWorkletBlobUrl;
    } catch { return null; }
  }

  public async loadSoundBankFromArrayBuffer(
    buffer: ArrayBuffer,
    meta: { id?: string; name: string; source: SoundBankSourceKind; license?: string }
  ): Promise<LoadedSoundBankInfo> {
    const validation = validateSoundBankBuffer(buffer, this.options.maxBankBytes, meta.name);
    if (!validation.valid) throw new Error(validation.error ?? 'Invalid SoundFont buffer.');
    const parsedBank = SoundBankLoader.fromArrayBuffer(buffer.slice(0));
    const nextId = meta.id ?? `user_${Date.now()}_${this.bankIdCounter + 1}`;
    const presets: SpessaPresetInfo[] = (parsedBank.presets ?? [])
      .map((p) => {
        const isPercussion = Boolean(p.isDrum || p.isGMGSDrum);
        return {
          bank: isPercussion ? 128 : (p.bankMSB ?? 0),
          program: p.program ?? 0,
          name: String(p.name ?? `Program ${p.program ?? 0}`).trim(),
          isPercussion,
          bankId: nextId,
        };
      })
      .sort((a, b) => a.bank - b.bank || a.program - b.program);
    if (presets.length === 0) throw new Error('SoundFont contains zero valid presets.');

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
    if (prevKey) { try { this.coreProcessor.soundBankManager.deleteSoundBank(prevKey, false); } catch {} }
    this.coreProcessor.soundBankManager.addSoundBank(parsedBank, nextBankKey, 0, false);
    await this.coreProcessor.ready;

    if (this.workletSynth) {
      this.workletBankLoaded = false;
      if (prevKey) { try { await this.workletSynth.soundBankManager.deleteSoundBank(prevKey); } catch {} }
      await this.workletSynth.soundBankManager.addSoundBank(buffer.slice(0), nextBankKey, 0);
      await this.workletSynth.isReady;
      this.workletBankLoaded = true;
      this.pendingWorkletRawBuffer = null;
    } else if (
      this.options.enableWorklet &&
      (!isHeadlessTestEnv() || Boolean(this.options.workletSynthFactory)) &&
      buffer.byteLength <= Math.min(this.options.maxBankBytes, MAX_PENDING_WORKLET_RAW_BYTES)
    ) {
      this.pendingWorkletRawBuffer = buffer.slice(0);
    } else {
      this.pendingWorkletRawBuffer = null;
    }

    this.currentBankKey = nextBankKey;
    this.activeSoundBank = parsedBank;
    this.activeBankInfo = {
      id: nextId, name: meta.name, source: meta.source, format: validation.format === 'sf3' ? 'sf3' : 'sf2',
      byteLength: validation.byteLength, license: meta.license, presets, loadedAtMs: Date.now(),
    };
    this.reapplyChannelPrograms();
    if (this.mode === 'uninitialized') this.mode = 'core-offline';
    return this.activeBankInfo;
  }

  public async loadSoundBankFromFile(file: File): Promise<LoadedSoundBankInfo> {
    return this.loadSoundBankFromArrayBuffer(await file.arrayBuffer(), {
      id: `file_${file.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`, name: file.name, source: 'file',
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
    if (!desc) throw new Error(`Unknown builtin soundbank: ${String(bankId)}`);
    const usingDefaults = !(options?.urls && options.urls.length > 0);
    const minBytes = options?.minRemoteBytes ?? (usingDefaults && !options?.fetchImpl && desc.format === 'sf3' ? MIN_REMOTE_SF3_BYTES : 24);

    if (!options?.bypassCache) {
      const cached = await this.vault.get(desc.id);
      if (cached && cached.byteLength >= minBytes && validateSoundBankBuffer(cached, this.options.maxBankBytes, `${desc.id}.${desc.format}`).valid) {
        options?.onProgress?.(cached.byteLength, cached.byteLength);
        return this.loadSoundBankFromArrayBuffer(cached, { id: desc.id, name: desc.name, source: 'builtin', license: desc.license });
      }
    }
    if (isHeadlessTestEnv() && usingDefaults && !options?.fetchImpl) {
      throw new Error(`Skipping external SoundBank fetch for '${desc.name}' in headless test environment.`);
    }
    const fetcher = options?.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) throw new Error(`No fetch implementation available to load '${desc.name}'.`);
    const urls = options?.urls && options.urls.length > 0 ? options.urls : desc.urls;
    let lastErr: unknown = null;

    for (const url of urls) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 90000);
      const onAbort = () => controller.abort();
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const resp = await fetcher(url, { mode: 'cors', credentials: 'omit', signal: controller.signal });
        if (!resp.ok) { lastErr = new Error(`HTTP ${resp.status} fetching ${url}`); continue; }
        const buf = await resp.arrayBuffer();
        const check = validateSoundBankBuffer(buf, this.options.maxBankBytes, url);
        if (!check.valid) { lastErr = new Error(check.error ?? 'Invalid RIFF/sfbk'); continue; }
        if (buf.byteLength < minBytes) { lastErr = new Error(`SoundBank too small (${buf.byteLength} < ${minBytes})`); continue; }
        options?.onProgress?.(buf.byteLength, buf.byteLength);
        await this.vault.put(desc.id, buf);
        return await this.loadSoundBankFromArrayBuffer(buf, { id: desc.id, name: desc.name, source: 'builtin', license: desc.license });
      } catch (err) {
        lastErr = err;
        if (options?.signal?.aborted) break;
      } finally {
        clearTimeout(timeoutId);
        options?.signal?.removeEventListener('abort', onAbort);
      }
    }
    throw new Error(`Failed to download SoundBank '${desc.name}': ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
  }

  public async ensureTier1Sf3Loaded(options?: {
    urls?: readonly string[];
    signal?: AbortSignal;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
    fetchImpl?: typeof fetch;
    minRemoteBytes?: number;
  }): Promise<LoadedSoundBankInfo | null> {
    if (this.activeBankInfo) return this.activeBankInfo;
    if (this.tier1LoadPromise) return this.tier1LoadPromise;
    const task = (async () => {
      try {
        if (isHeadlessTestEnv() && !options?.fetchImpl && !(options?.urls && options.urls.length > 0)) {
          const cached = await this.vault.get('ms_basic');
          if (cached && validateSoundBankBuffer(cached, this.options.maxBankBytes, 'MS_Basic.sf3').valid) {
            return await this.loadSoundBankFromArrayBuffer(cached, {
              id: BUILTIN_SOUNDBANKS.ms_basic.id, name: BUILTIN_SOUNDBANKS.ms_basic.name,
              source: 'builtin', license: BUILTIN_SOUNDBANKS.ms_basic.license,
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
    this.tier1LoadPromise = task;
    return task;
  }

  public ensureChannelAllocated(channel: number): number {
    const ch = clampInt(channel, 0, 255, 0);
    if (this.coreProcessor) {
      while (this.coreProcessor.midiChannels.length <= ch) this.coreProcessor.createMIDIChannel();
    }
    if (this.workletSynth) {
      if (Array.isArray(this.workletSynth.midiChannels)) {
        this.workletChannelCount = Math.max(this.workletChannelCount, this.workletSynth.midiChannels.length);
      }
      while (this.workletChannelCount <= ch) {
        this.workletSynth.addNewChannel();
        this.workletChannelCount++;
      }
    }
    return ch;
  }

  public allocateChannelForTrack(trackId: string, isPercussion: boolean = false): number {
    const key = trackId || 'orch';
    const existing = this.trackChannels.get(key);
    if (existing !== undefined) return this.ensureChannelAllocated(existing);
    let ch = isPercussion && !this.allocatedChannels.has(9) ? 9 : 0;
    if (ch !== 9) {
      while (this.allocatedChannels.has(ch) || (!isPercussion && ch === 9)) ch++;
    }
    this.ensureChannelAllocated(ch);
    this.trackChannels.set(key, ch);
    this.allocatedChannels.add(ch);
    this.channelNienteActive.set(ch, false);
    this.controlChange(ch, 7, 100);
    this.controlChange(ch, 11, 127);
    this.controlChange(ch, 10, 64);
    if (this.options.dryOnly) { this.controlChange(ch, 91, 0); this.controlChange(ch, 93, 0); }
    return ch;
  }

  public getTrackChannel(trackId: string): number | undefined { return this.trackChannels.get(trackId); }
  public resetTrackChannelAssignments(): void {
    this.trackChannels.clear();
    this.allocatedChannels.clear();
    this.channelCc7.clear();
    this.channelCc11.clear();
    this.channelNienteActive.clear();
  }

  public setChannelProgram(channel: number, program: number, bank: number = 0, isPercussion?: boolean): void {
    const ch = this.ensureChannelAllocated(channel);
    const prog = clampInt(program, 0, 127, 0);
    const drum = Boolean(isPercussion || bank === 128 || ch === 9);
    let resolvedBank = drum ? 0 : clampInt(bank, 0, 127, 0);
    if (!drum && resolvedBank !== 0 && this.activeBankInfo &&
        !this.activeBankInfo.presets.some((p) => !p.isPercussion && p.bank === resolvedBank && p.program === prog)) {
      resolvedBank = 0;
    }
    this.channelPrograms.set(ch, { bank: resolvedBank, program: prog, isPercussion: drum });
    if (this.coreProcessor) {
      if (drum && ch !== 9) this.coreProcessor.midiChannels[ch]?.setDrums?.(true);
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
        const chProxy = this.workletSynth.midiChannels?.[ch];
        if (chProxy && typeof chProxy.setDrums === 'function') chProxy.setDrums(true);
        else {
          const postFn = (this.workletSynth as unknown as { post?: (m: unknown) => void }).post;
          postFn?.call(this.workletSynth, { channelNumber: ch, type: 'setDrums', data: true });
        }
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

  public noteOn(channel: number, midi: number, velocity: number, options?: { isNiente?: boolean }): void {
    const ch = this.ensureChannelAllocated(channel);
    const note = clampInt(midi, 0, 127, 60);
    const vel = clampInt(velocity, 1, 127, 80);
    if (!options?.isNiente) {
      if ((this.channelCc7.get(ch) ?? 100) <= 0) this.controlChange(ch, 7, 100);
      if ((this.channelCc11.get(ch) ?? 127) <= 0 || this.channelNienteActive.get(ch)) this.controlChange(ch, 11, 127);
      this.channelNienteActive.set(ch, false);
    } else {
      this.channelNienteActive.set(ch, true);
    }
    if (this.workletSynth) this.workletSynth.noteOn(ch, note, vel);
    else if (this.coreProcessor) this.coreProcessor.noteOn(ch, note, vel);
  }

  public noteOff(channel: number, midi: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const note = clampInt(midi, 0, 127, 60);
    if (this.workletSynth) this.workletSynth.noteOff(ch, note);
    else if (this.coreProcessor) this.coreProcessor.noteOff(ch, note);
  }

  public controlChange(channel: number, cc: number, value: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const c = clampInt(cc, 0, 127, 0);
    const v = this.options.dryOnly && (c === 91 || c === 93) ? 0 : clampInt(value, 0, 127, 0);
    if (c === 7) this.channelCc7.set(ch, v);
    else if (c === 11) {
      this.channelCc11.set(ch, v);
      if (v > 0) this.channelNienteActive.set(ch, false);
    }
    if (this.workletSynth) this.workletSynth.controllerChange(ch, c as MIDIController, v);
    else if (this.coreProcessor) this.coreProcessor.controllerChange(ch, c as MIDIController, v);
  }

  public pitchBend(channel: number, value14Bit: number): void {
    const ch = this.ensureChannelAllocated(channel);
    const val = clampInt(value14Bit, 0, 16383, 8192);
    if (this.workletSynth) this.workletSynth.pitchWheel(ch, val);
    else if (this.coreProcessor) this.coreProcessor.pitchWheel(ch, val);
  }

  public stopAll(force: boolean = false): void {
    this.coreProcessor?.stopAll(force);
    this.workletSynth?.stopAll(force);
  }

  public async renderEventsInChunks(
    events: readonly SpessaMidiEvent[],
    durationSec: number,
    onChunk: (chunk: SpessaRenderChunk) => void | Promise<void>,
    options?: { sampleRate?: number; splitChannels?: boolean; dryOnly?: boolean; tailSec?: number; chunkFrames?: number; signal?: AbortSignal }
  ): Promise<{ sampleRate: number; totalFrames: number; totalChunks: number }> {
    if (!this.activeSoundBank) throw new Error('Cannot render offline: no SoundFont bank is currently loaded.');
    const sr = options?.sampleRate && options.sampleRate > 0 ? options.sampleRate : this.sampleRate;
    const dryOnly = options?.dryOnly ?? this.options.dryOnly;
    const splitChannels = Boolean(options?.splitChannels);
    const totalFrames = Math.max(128, Math.ceil((Math.max(0, durationSec) + Math.max(0, options?.tailSec ?? 0.75)) * sr));
    const chunkFrames = Math.max(128, Math.floor((options?.chunkFrames ?? Math.max(128, Math.floor((sr * 4) / 128) * 128)) / 128) * 128);

    const processor = new SpessaSynthProcessor(sr, {
      eventsEnabled: false, effectsEnabled: !dryOnly, maxBufferSize: 128,
      decodedSampleBudget: this.options.decodedSampleBudgetBytes,
    });
    processor.setSystemParameter('voiceCap', this.options.initialVoicesCap);
    processor.soundBankManager.addSoundBank(this.activeSoundBank, 'offline_render', 0, false);

    try {
      await processor.ready;
      let maxCh = 15;
      const usedChannels = new Set<number>();
      const sorted = events.map((event, idx) => {
        const ch = Math.max(0, Math.floor(event.channel));
        if (ch > maxCh) maxCh = ch;
        usedChannels.add(ch);
        return { frame: Math.max(0, Math.round(event.timeSec * sr)), order: EV_PRIO[event.type] * 1_000_000 + idx, event };
      }).sort((a, b) => a.frame - b.frame || a.order - b.order);

      while (processor.midiChannels.length <= maxCh) processor.createMIDIChannel();
      for (const [ch, cfg] of this.channelPrograms.entries()) {
        while (processor.midiChannels.length <= ch) processor.createMIDIChannel();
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
      let channelOutputs: Float32Array[][] | undefined;
      let channelStemsMap: Map<number, { left: Float32Array; right: Float32Array }> | undefined;
      if (splitChannels) {
        const chCount = processor.midiChannels.length;
        channelOutputs = new Array<Float32Array[]>(chCount);
        channelStemsMap = new Map();
        const dummyL = new Float32Array(chunkFrames), dummyR = new Float32Array(chunkFrames);
        for (let c = 0; c < chCount; c++) {
          if (usedChannels.has(c)) {
            const chL = new Float32Array(chunkFrames), chR = new Float32Array(chunkFrames);
            channelOutputs[c] = [chL, chR];
            channelStemsMap.set(c, { left: chL, right: chR });
          } else channelOutputs[c] = [dummyL, dummyR];
        }
      }

      let evIdx = 0;
      let absCursor = 0;
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        if (options?.signal?.aborted) throw new Error('Offline SoundFont render aborted.');
        const startFrame = chunkIndex * chunkFrames;
        const frameCount = Math.min(chunkFrames, totalFrames - startFrame);
        leftBuf.fill(0, 0, frameCount);
        rightBuf.fill(0, 0, frameCount);
        if (channelStemsMap) {
          for (const pair of channelStemsMap.values()) { pair.left.fill(0, 0, frameCount); pair.right.fill(0, 0, frameCount); }
        }
        let localCursor = 0;
        while (localCursor < frameCount) {
          while (evIdx < sorted.length && sorted[evIdx].frame <= absCursor) dispatchMidiEvent(processor, sorted[evIdx++].event, dryOnly);
          const nextEv = evIdx < sorted.length ? sorted[evIdx].frame : totalFrames;
          const step = Math.min(128, frameCount - localCursor, Math.max(1, nextEv - absCursor));
          processor.process(leftBuf, rightBuf, localCursor, step, channelOutputs);
          localCursor += step;
          absCursor += step;
        }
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
          chunkIndex, totalChunks, startFrame, frameCount, sampleRate: sr,
          left: frameCount === chunkFrames ? leftBuf : leftBuf.subarray(0, frameCount),
          right: frameCount === chunkFrames ? rightBuf : rightBuf.subarray(0, frameCount),
          channelStems: channelStemsMap,
        });
      }
      return { sampleRate: sr, totalFrames, totalChunks };
    } finally {
      try { processor.soundBankManager.deleteSoundBank('offline_render', false); } catch {}
      try { processor.destroy(); } catch {}
    }
  }

  public async renderEventsOffline(
    events: readonly SpessaMidiEvent[],
    durationSec: number,
    options?: { sampleRate?: number; splitChannels?: boolean; dryOnly?: boolean; tailSec?: number }
  ): Promise<SpessaOfflineRenderResult> {
    const sr = options?.sampleRate && options.sampleRate > 0 ? options.sampleRate : this.sampleRate;
    const totalFrames = Math.max(128, Math.ceil((Math.max(0, durationSec) + Math.max(0, options?.tailSec ?? 0.75)) * sr));
    const usedChannels = new Set<number>(events.map((ev) => Math.max(0, Math.floor(ev.channel))));
    const estBytes = totalFrames * (1 + (options?.splitChannels ? usedChannels.size : 0)) * 8;
    if (estBytes > MAX_MONOLITHIC_OFFLINE_BYTES) throw new Error(`Offline render exceeds 128 MiB limit; use renderEventsInChunks().`);
    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);
    let channelStems: Map<number, { left: Float32Array; right: Float32Array }> | undefined;
    if (options?.splitChannels) {
      channelStems = new Map();
      for (const ch of usedChannels) channelStems.set(ch, { left: new Float32Array(totalFrames), right: new Float32Array(totalFrames) });
    }
    await this.renderEventsInChunks(events, durationSec, (chunk) => {
      left.set(chunk.left.subarray(0, chunk.frameCount), chunk.startFrame);
      right.set(chunk.right.subarray(0, chunk.frameCount), chunk.startFrame);
      if (channelStems && chunk.channelStems) {
        for (const [ch, pair] of chunk.channelStems.entries()) {
          const dst = channelStems.get(ch);
          if (dst) { dst.left.set(pair.left.subarray(0, chunk.frameCount), chunk.startFrame); dst.right.set(pair.right.subarray(0, chunk.frameCount), chunk.startFrame); }
        }
      }
    }, options);
    return { sampleRate: sr, frameCount: totalFrames, left, right, channelStems };
  }

  public dispose(): void {
    this.stopAll(true);
    try { if (this.workletSynth && this.connectedDestination) this.workletSynth.disconnect(this.connectedDestination); } catch {}
    this.workletSynth = null;
    this.workletBankLoaded = false;
    this.workletChannelCount = 16;
    this.connectedDestination = null;
    try { this.coreProcessor?.destroy(); } catch {}
    this.coreProcessor = null;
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
      this.controlChange(ch, 7, (this.channelCc7.get(ch) ?? 100) || 100);
      this.controlChange(ch, 11, (this.channelCc11.get(ch) ?? 127) || 127);
    }
  }
}
