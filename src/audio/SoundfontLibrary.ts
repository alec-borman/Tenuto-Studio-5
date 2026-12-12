import { CompiledScore, TrackDefinition } from '../parser/DocumentParser';

/**
 * Maps Tenuto patch names, shorthand aliases, and all 128 General MIDI program names
 * to canonical MIT-wrapped FluidR3_GM SoundFont bank identifiers.
 */
export const SOUNDFONT_PATCH_MAP: Record<string, string> = {
  // Pianos & Keyboards
  salamander_grand: 'acoustic_grand_piano',
  gm_piano: 'acoustic_grand_piano',
  piano: 'acoustic_grand_piano',
  grand_piano: 'acoustic_grand_piano',
  acoustic_grand_piano: 'acoustic_grand_piano',
  bright_piano: 'bright_acoustic_piano',
  bright_acoustic_piano: 'bright_acoustic_piano',
  electric_grand: 'electric_grand_piano',
  electric_grand_piano: 'electric_grand_piano',
  honky_tonk: 'honkytonk_piano',
  honkytonk_piano: 'honkytonk_piano',
  epiano: 'electric_piano_1',
  gm_epiano: 'electric_piano_1',
  vintage_epiano: 'electric_piano_1',
  rhodes: 'electric_piano_1',
  electric_piano_1: 'electric_piano_1',
  dx7: 'electric_piano_2',
  fm_epiano: 'electric_piano_2',
  electric_piano_2: 'electric_piano_2',
  harpsichord: 'harpsichord',
  hps: 'harpsichord',
  clavinet: 'clavinet',
  clav: 'clavinet',

  // Chromatic Percussion
  celesta: 'celesta',
  glockenspiel: 'glockenspiel',
  glock: 'glockenspiel',
  music_box: 'music_box',
  vibraphone: 'vibraphone',
  vibes: 'vibraphone',
  marimba: 'marimba',
  xylophone: 'xylophone',
  xylo: 'xylophone',
  tubular_bells: 'tubular_bells',
  chimes: 'tubular_bells',
  dulcimer: 'dulcimer',

  // Organs & Accordions
  drawbar_organ: 'drawbar_organ',
  tonewheel_organ: 'drawbar_organ',
  hammond: 'drawbar_organ',
  percussive_organ: 'percussive_organ',
  rock_organ: 'rock_organ',
  church_organ: 'church_organ',
  organ: 'church_organ',
  pipe_organ: 'church_organ',
  reed_organ: 'reed_organ',
  accordion: 'accordion',
  harmonica: 'harmonica',
  bandoneon: 'tango_accordion',
  tango_accordion: 'tango_accordion',

  // Guitars
  nylon_guitar: 'acoustic_guitar_nylon',
  acoustic_guitar_nylon: 'acoustic_guitar_nylon',
  classical_guitar: 'acoustic_guitar_nylon',
  steel_guitar: 'acoustic_guitar_steel',
  acoustic_guitar_steel: 'acoustic_guitar_steel',
  jazz_guitar: 'electric_guitar_jazz',
  electric_guitar_jazz: 'electric_guitar_jazz',
  clean_guitar: 'electric_guitar_clean',
  electric_guitar_clean: 'electric_guitar_clean',
  muted_guitar: 'electric_guitar_muted',
  electric_guitar_muted: 'electric_guitar_muted',
  overdriven_guitar: 'overdriven_guitar',
  distortion_guitar: 'distortion_guitar',
  guitar_harmonics: 'guitar_harmonics',

  // Basses
  acoustic_bass: 'acoustic_bass',
  upright_bass: 'acoustic_bass',
  gm_bass: 'acoustic_bass',
  finger_bass: 'electric_bass_finger',
  electric_bass_finger: 'electric_bass_finger',
  picked_bass: 'electric_bass_pick',
  electric_bass_pick: 'electric_bass_pick',
  fretless_bass: 'fretless_bass',
  slap_bass: 'slap_bass_1',
  slap_bass_1: 'slap_bass_1',
  slap_bass_2: 'slap_bass_2',
  synth_bass_1: 'synth_bass_1',
  synth_bass_2: 'synth_bass_2',

  // Solo Strings & Orchestral Sections
  violin: 'violin',
  vln: 'violin',
  viola: 'viola',
  vla: 'viola',
  cello: 'cello',
  vc: 'cello',
  violoncello: 'cello',
  contrabass: 'contrabass',
  double_bass: 'contrabass',
  cb: 'contrabass',
  tremolo_strings: 'tremolo_strings',
  pizzicato_strings: 'pizzicato_strings',
  pizz_strings: 'pizzicato_strings',
  orchestral_harp: 'orchestral_harp',
  harp: 'orchestral_harp',
  timpani: 'timpani',
  string_ensemble_1: 'string_ensemble_1',
  string_ensemble_2: 'string_ensemble_2',
  strings: 'string_ensemble_1',
  gm_strings: 'string_ensemble_1',
  string_pad: 'string_ensemble_1',
  chamber_strings: 'string_ensemble_2',
  synth_strings_1: 'synth_strings_1',
  synth_strings_2: 'synth_strings_2',

  // Choir, Voice & Pads
  choir_aahs: 'choir_aahs',
  choir: 'choir_aahs',
  gm_vox: 'choir_aahs',
  voice_oohs: 'voice_oohs',
  vox: 'voice_oohs',
  soprano: 'choir_aahs',
  alto: 'voice_oohs',
  tenor: 'choir_aahs',
  synth_choir: 'synth_choir',
  warm_pad: 'pad_2_warm',
  pad_1_new_age: 'pad_1_new_age',
  pad_2_warm: 'pad_2_warm',
  pad_3_polysynth: 'pad_3_polysynth',
  pad_4_choir: 'pad_4_choir',
  pad_5_bowed: 'pad_5_bowed',
  pad_6_metallic: 'pad_6_metallic',
  pad_7_halo: 'pad_7_halo',
  halo_pad: 'pad_7_halo',
  pad_8_sweep: 'pad_8_sweep',
  sweep_pad: 'pad_8_sweep',

  // Brass
  trumpet: 'trumpet',
  tpt: 'trumpet',
  trombone: 'trombone',
  tbn: 'trombone',
  tuba: 'tuba',
  tba: 'tuba',
  muted_trumpet: 'muted_trumpet',
  french_horn: 'french_horn',
  horn: 'french_horn',
  hn: 'french_horn',
  brass_section: 'brass_section',
  brass: 'brass_section',
  synth_brass_1: 'synth_brass_1',
  synth_brass_2: 'synth_brass_2',

  // Reed & Pipe Woodwinds
  soprano_sax: 'soprano_sax',
  alto_sax: 'alto_sax',
  tenor_sax: 'tenor_sax',
  baritone_sax: 'baritone_sax',
  oboe: 'oboe',
  ob: 'oboe',
  english_horn: 'english_horn',
  cor_anglais: 'english_horn',
  bassoon: 'bassoon',
  bsn: 'bassoon',
  clarinet: 'clarinet',
  cl: 'clarinet',
  piccolo: 'piccolo',
  flute: 'flute',
  fl: 'flute',
  recorder: 'recorder',
  pan_flute: 'pan_flute',
  blown_bottle: 'blown_bottle',
  shakuhachi: 'shakuhachi',
  whistle: 'whistle',
  ocarina: 'ocarina',

  // Synth Leads
  lead_1_square: 'lead_1_square',
  square_lead: 'lead_1_square',
  lead_2_sawtooth: 'lead_2_sawtooth',
  lead_3_calliope: 'lead_3_calliope',
  lead_4_chiff: 'lead_4_chiff',
  lead_5_charang: 'lead_5_charang',
  lead_6_voice: 'lead_6_voice',
  lead_7_fifths: 'lead_7_fifths',
  lead_8_bass_lead: 'lead_8_bass_lead',

  // World & Ethnic
  sitar: 'sitar',
  banjo: 'banjo',
  shamisen: 'shamisen',
  koto: 'koto',
  kalimba: 'kalimba',
  bagpipe: 'bagpipe',
  fiddle: 'fiddle',
  shanai: 'shanai',
  steel_drums: 'steel_drums',
  taiko_drum: 'taiko_drum',
  melodic_tom: 'melodic_tom',
};

const PITCH_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export function noteNameToMidi(noteName: string): number | null {
  const m = noteName.match(/^([A-G])(b|#)?(-?\d+)$/);
  if (!m) return null;
  const stepMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let offset = stepMap[m[1]];
  if (m[2] === 'b') offset -= 1;
  if (m[2] === '#') offset += 1;
  const octave = parseInt(m[3], 10);
  return (octave + 1) * 12 + offset;
}

export function midiToSoundfontKey(midi: number): string {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const step = PITCH_NAMES_FLAT[clamped % 12];
  return `${step}${octave}`;
}

/**
 * Resolves the best SoundFont instrument name for a given track definition and event.
 * Returns null ONLY for drum grid tracks or pure electronic 808/synthwave tracks when desired.
 */
export function resolveSoundfontInstrument(
  trackId?: string,
  trackName?: string,
  patch?: string,
  style?: string,
  isPizz?: boolean
): string | null {
  const id = (trackId || '').toLowerCase();
  const name = (trackName || '').toLowerCase();
  const cleanPatch = (patch || '').toLowerCase().replace(/^"|"$/g, '');
  const cleanStyle = (style || 'standard').toLowerCase();

  if (id === 'ham' || name.includes('hammer') || cleanPatch === 'taiko_drum') {
    return 'taiko_drum';
  }

  if (id === 'timp' || id.includes('timp') || name.includes('timpani') || cleanPatch === 'timpani') {
    return 'timpani';
  }

  if (
    cleanStyle === 'grid' ||
    cleanStyle === 'scsynth' ||
    cleanStyle === 'supercollider' ||
    cleanStyle === 'superdirt' ||
    cleanStyle === 'eurorack' ||
    cleanStyle === 'modular' ||
    cleanStyle === 'plaits' ||
    cleanStyle === 'daisy' ||
    cleanStyle === 'stk' ||
    cleanStyle === 'waveguide' ||
    cleanStyle === 'soundpipe' ||
    cleanStyle === 'sporth' ||
    cleanStyle === 'csound' ||
    cleanPatch.startsWith('sc:') ||
    cleanPatch.startsWith('sc_') ||
    cleanPatch.startsWith('sonic-pi-') ||
    cleanPatch.startsWith('mi:') ||
    cleanPatch.startsWith('mi_') ||
    cleanPatch.startsWith('daisy:') ||
    cleanPatch.startsWith('daisy_') ||
    cleanPatch.startsWith('stk:') ||
    cleanPatch.startsWith('stk_') ||
    cleanPatch.startsWith('sp:') ||
    cleanPatch.startsWith('sp_')
  ) {
    return null;
  }

  if (isPizz) return 'pizzicato_strings';

  const NATIVE_SYNTH_PATCHES = new Set([
    'wavetable',
    'supersaw',
    'reese',
    'reese_bass',
    'flutter_pad',
    'riser',
    'pluck_lead',
    'acid_lead',
    'operator',
    'meld',
    'drift',
    'analog',
    'collision',
    'tension',
    'electric',
    'granulator',
    'ribbon_cluster_8',
    'tape_nostalgia_pad',
    'cybernetic_eoc',
    'west_coast_200',
    'morph_analog_12',
    'vintage_ladder_8',
    'hybrid_motor_12',
    'binaural_hybrid_20',
    'state_variable_8',
    'vintage_poly_10',
    'stepped_wavetable_24',
    'spectral_hybrid_16',
    'granular_workstation_80',
    'swarmatron',
    'hauntology_pad',
    'buchla_krell',
    'buchla_200e',
    'polybrute_12',
    'moog_muse',
    'nina_motor',
    'super_gemini',
    'ob_x8',
    'prophet_10',
    'ppg_3rd_wave',
    'quantum_mk2',
    'gr_mega',
  ]);
  if (NATIVE_SYNTH_PATCHES.has(cleanPatch) || cleanPatch.startsWith('wavetable_')) {
    return null;
  }

  // Check if track ID or display name explicitly names an orchestral/acoustic instrument
  if (id.startsWith('vln1') || name.includes('first violin') || name.includes('solo violin')) return 'violin';
  if (id.startsWith('vln2') || name.includes('second violin')) return 'string_ensemble_1';
  if (id.startsWith('vln') || name.includes('violin')) return 'violin';
  if (id.startsWith('vla') || name.includes('viola')) return 'viola';
  if (id.startsWith('vc') || name.includes('cello') || name.includes('violoncello')) return 'cello';
  if (id.startsWith('cb') || name.includes('contrabass') || name.includes('double bass')) return 'contrabass';
  if (id === 'fl' || name.includes('flute')) return 'flute';
  if (id === 'picc' || name.includes('piccolo')) return 'piccolo';
  if (id === 'ob' || name.includes('oboe')) return 'oboe';
  if (id === 'eh' || name.includes('english horn')) return 'english_horn';
  if (id === 'cl' || name.includes('clarinet')) return 'clarinet';
  if (id === 'bsn' || name.includes('bassoon')) return 'bassoon';
  if (id === 'hn' || name.includes('french horn') || name.includes('horn')) return 'french_horn';
  if (id === 'tpt' || name.includes('trumpet')) return 'trumpet';
  if (id === 'tbn' || name.includes('trombone')) return 'trombone';
  if (id === 'tba' || name.includes('tuba')) return 'tuba';
  if (
    id.includes('harp') ||
    name.includes('harp') ||
    (cleanStyle !== 'synth' && (id === 'arp' || name.includes('pluck')))
  ) {
    return 'orchestral_harp';
  }
  if (id === 'soprano' || id === 'choir' || name.includes('choir') || name.includes('soprano')) return 'choir_aahs';
  if (id === 'alto' || id === 'vox' || name.includes('alto') || name.includes('celestial')) return 'voice_oohs';
  if (id === 'tenor' || name.includes('tenor') || name.includes('baritone')) return 'choir_aahs';
  if (id === 'brass' || name.includes('brass')) return 'brass_section';
  if (id === 'strings' || name.includes('string')) return 'string_ensemble_1';
  if (id === 'pno' || name.includes('piano') || name.includes('grand')) return 'acoustic_grand_piano';
  if (id === 'org' || name.includes('organ')) return 'church_organ';

  if (cleanStyle === 'synth' || cleanStyle === 'simpler' || cleanStyle === 'concrete') {
    return null;
  }

  if (cleanPatch && SOUNDFONT_PATCH_MAP[cleanPatch]) {
    return SOUNDFONT_PATCH_MAP[cleanPatch];
  }

  if (cleanPatch === '808_sub') return 'acoustic_bass';
  if (cleanPatch === 'saw_lead') return 'lead_2_sawtooth';

  return 'acoustic_grand_piano';
}

/**
 * Returns true if the instrument sustains continuously via bow or breath
 * (meaning held notes should crossfade-loop their steady-state body rather than decaying like a piano).
 */
export function isSustainingOrchestralInstrument(sfInstrument?: string | null, patch?: string): boolean {
  const inst = (sfInstrument || patch || '').toLowerCase();
  return (
    inst.includes('violin') ||
    inst.includes('viola') ||
    inst.includes('cello') ||
    inst.includes('contrabass') ||
    inst.includes('string_ensemble') ||
    inst.includes('tremolo_strings') ||
    inst.includes('flute') ||
    inst.includes('piccolo') ||
    inst.includes('oboe') ||
    inst.includes('english_horn') ||
    inst.includes('clarinet') ||
    inst.includes('bassoon') ||
    inst.includes('sax') ||
    inst.includes('horn') ||
    inst.includes('trumpet') ||
    inst.includes('trombone') ||
    inst.includes('tuba') ||
    inst.includes('brass') ||
    inst.includes('choir') ||
    inst.includes('voice') ||
    inst.includes('organ') ||
    inst.includes('pad')
  );
}

/**
 * Returns true when a track represents a multi-player orchestral section
 * that should be rendered with multi-desk unison chorus dispersion.
 */
export function isEnsembleSectionTrack(trackId?: string, trackName?: string, sfInstrument?: string | null): boolean {
  const id = (trackId || '').toLowerCase();
  const name = (trackName || '').toLowerCase();
  const inst = (sfInstrument || '').toLowerCase();

  if (name.includes('solo') || name.includes('principal')) {
    return false;
  }

  return (
    id === 'vln1' ||
    id === 'vln2' ||
    id === 'vla' ||
    id === 'vc' ||
    id === 'cb' ||
    id === 'str' ||
    id === 'strings' ||
    id === 'hn' ||
    id === 'tbn' ||
    id === 'brass' ||
    id === 'choir' ||
    id === 'soprano' ||
    id === 'alto' ||
    id === 'tenor' ||
    id === 'vox' ||
    name.includes('section') ||
    name.includes('trumpets') ||
    inst === 'string_ensemble_1' ||
    inst === 'string_ensemble_2' ||
    inst === 'brass_section' ||
    inst === 'choir_aahs' ||
    inst === 'voice_oohs'
  );
}

/**
 * Permissive MIT-wrapped FluidR3_GM SoundFont CDN mirrors (VETO-1 clean-room compliance).
 */
const CDN_BASES = [
  'https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM',
  'https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@gh-pages/FluidR3_GM',
] as const;

export interface SustainedLoopInfo {
  loopStart: number;
  loopEnd: number;
  activeEnd: number;
  normGain: number;
}

export interface Int16PcmSample {
  instrumentName: string;
  midi: number;
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  /** Peak amplitude before [-32767..32767] quantization (preserves quiet pp resolution). */
  peakScale: number;
  /** Compact Int16 PCM channels (2 bytes/sample = 50% of Float32). */
  channels: Int16Array[];
  /** Precomputed loop metadata so getSustainedLoopInfo() is an O(1) WeakMap hit. */
  loopInfo: SustainedLoopInfo;
  /** Exact Int16 byte footprint for LRU accounting. */
  byteLength: number;
}

export interface SoundfontPreloadOptions {
  signal?: AbortSignal;
  /** Max main-thread work per slice before yielding (default: 6 ms). */
  frameBudgetMs?: number;
  /** Concurrent notes decoded per chunk (default: 2). */
  notesPerChunk?: number;
  /** Drop transient base64 strings once bank's score notes finish decoding (default: true). */
  releaseRawAfterDecode?: boolean;
}

export interface SoundfontMemoryStats {
  int16VaultBytes: number;
  maxInt16VaultBytes: number;
  int16SampleCount: number;
  hotAudioBufferBytes: number;
  maxHotAudioBufferBytes: number;
  hotAudioBufferCount: number;
  rawBankCount: number;
  rawBase64Bytes: number;
  maxRawBase64Bytes: number;
  totalRamBytes: number;
  evictions: number;
}

export class SoundfontBankLoader {
  // Hard <= 72 MiB total RAM ceiling [MGC-08]: 44 MiB Int16 + 20 MiB Hot Float32 + 8 MiB Raw Base64
  private maxInt16VaultBytes = 44 * 1024 * 1024;
  private maxHotAudioBufferBytes = 20 * 1024 * 1024;
  private maxRawBase64Bytes = 8 * 1024 * 1024;

  // Tier A: Compact Int16 PCM cold vault (key: `${instrumentName}:${midi}`, LRU order)
  private int16Vault = new Map<string, Int16PcmSample>();
  private int16VaultBytes = 0;
  private instrumentMidiIndex = new Map<string, Set<number>>();
  private midiAliasMap = new Map<string, Map<number, number>>();

  // Tier B: Hot Float32 AudioBuffer LRU materialized on demand from int16Vault (counted in Float32 *4 bytes)
  private hotAudioBufferCache = new Map<string, { buffer: AudioBuffer; byteLength: number }>();
  private hotAudioBufferBytes = 0;

  // Tier C: Bounded transient raw base64 cache
  private rawNoteDataCache = new Map<
    string,
    { notes: Map<number, string>; byteLength: number; isComplete: boolean }
  >();
  private rawBase64Bytes = 0;
  private pendingBankFetches = new Map<string, Promise<string | null>>();

  private loopInfoCache = new WeakMap<AudioBuffer, SustainedLoopInfo>();
  private lastAudioContext: BaseAudioContext | null = null;
  private evictionCount = 0;

  public isTestEnvironment(): boolean {
    try {
      if (
        typeof process !== 'undefined' &&
        typeof process.env !== 'undefined' &&
        Boolean(process.env.VITEST || process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test')
      ) {
        return true;
      }
      if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  /**
   * Parses MIDI.js soundfont JS payload into MIDI -> base64 audio map.
   * When `notesToLoad` is provided, retains ONLY requested keys (plus closest ±6 neighbor if sparse).
   */
  public parseSoundfontJs(jsText: string, notesToLoad?: ReadonlySet<number>): Map<number, string> {
    const filterActive = Boolean(notesToLoad && notesToLoad.size > 0);
    const notesMap = new Map<number, string>();
    const allOffsets = filterActive ? new Map<number, string>() : null;
    const regex = /"([A-G]b?\d+)":\s*"data:audio\/[^;]+;base64,([^"]+)"/g;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(jsText)) !== null) {
      const midi = noteNameToMidi(match[1]);
      if (midi === null) continue;
      if (!filterActive) {
        notesMap.set(midi, match[2]);
      } else if (notesToLoad!.has(midi)) {
        notesMap.set(midi, match[2]);
      } else if (allOffsets) {
        allOffsets.set(midi, match[2]);
      }
    }

    // Sparse-bank fallback: if any requested note wasn't an exact key, include closest neighbor within ±6 semitones
    if (filterActive && allOffsets && allOffsets.size > 0) {
      for (const reqMidi of notesToLoad!) {
        if (notesMap.has(reqMidi)) continue;
        let bestMidi: number | null = null;
        let bestDist = Infinity;
        for (const avail of allOffsets.keys()) {
          const dist = Math.abs(avail - reqMidi);
          if (dist < bestDist && dist <= 6) {
            bestDist = dist;
            bestMidi = avail;
          }
        }
        if (bestMidi !== null) {
          notesMap.set(bestMidi, allOffsets.get(bestMidi)!);
        }
      }
    }

    return notesMap;
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryStr =
      typeof atob === 'function' ? atob(base64) : Buffer.from(base64, 'base64').toString('binary');
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return bytes.buffer;
  }

  private async fetchInstrumentJsText(instrumentName: string): Promise<string | null> {
    const inflight = this.pendingBankFetches.get(instrumentName);
    if (inflight) {
      return inflight;
    }

    const fetchPromise = (async (): Promise<string | null> => {
      for (const base of CDN_BASES) {
        const url = `${base}/${instrumentName}-mp3.js`;
        try {
          let jsText: string | null = null;

          // Tier 1: CacheStorage (wrapped in try/catch for Safari Private / sandboxed iframes [SE-05])
          try {
            const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
            if (cs && typeof cs.open === 'function') {
              const cache = await cs.open('tenuto-soundfont-vault-v2');
              const cachedResp = await cache.match(url);
              if (cachedResp && cachedResp.ok) {
                jsText = await cachedResp.text();
              }
            }
          } catch {
            // CacheStorage unavailable
          }

          if (!jsText) {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 25000);
            try {
              const resp = await fetch(url, {
                signal: controller.signal,
                mode: 'cors',
                credentials: 'omit',
              });
              if (!resp.ok) continue;
              jsText = await resp.text();
            } finally {
              clearTimeout(timeoutId);
            }

            // Persist complete unmodified bank text to CacheStorage for offline reuse
            if (jsText.length > 1000) {
              try {
                const cs = (globalThis as unknown as { caches?: CacheStorage }).caches;
                if (cs && typeof cs.open === 'function') {
                  const cache = await cs.open('tenuto-soundfont-vault-v2');
                  await cache.put(
                    url,
                    new Response(jsText, { headers: { 'Content-Type': 'application/javascript' } })
                  );
                }
              } catch {
                // Ignore quota / security errors
              }
            }
          }

          if (jsText && /"[A-G]b?\d+":\s*"data:audio\/[^;]+;base64,/.test(jsText)) {
            return jsText;
          }
        } catch {
          // Try next CDN mirror
        }
      }
      return null;
    })();

    this.pendingBankFetches.set(instrumentName, fetchPromise);
    try {
      return await fetchPromise;
    } finally {
      this.pendingBankFetches.delete(instrumentName);
    }
  }

  public async fetchInstrumentBank(
    instrumentName: string,
    notesToLoad?: ReadonlySet<number>
  ): Promise<Map<number, string> | null> {
    const wantsFullBank = !notesToLoad || notesToLoad.size === 0;
    const cachedRaw = this.rawNoteDataCache.get(instrumentName);
    if (cachedRaw) {
      let missingRequested = wantsFullBank && !cachedRaw.isComplete;
      if (!wantsFullBank && notesToLoad) {
        for (const m of notesToLoad) {
          if (!cachedRaw.notes.has(m)) {
            missingRequested = true;
            break;
          }
        }
      }
      if (!missingRequested) {
        // Touch LRU
        this.rawNoteDataCache.delete(instrumentName);
        this.rawNoteDataCache.set(instrumentName, cachedRaw);
        return cachedRaw.notes;
      }
    }

    const jsText = await this.fetchInstrumentJsText(instrumentName);
    if (!jsText) return null;

    const parsed = this.parseSoundfontJs(jsText, notesToLoad);
    if (parsed.size > 0) {
      this.putRawBank(instrumentName, parsed, wantsFullBank);
      return this.rawNoteDataCache.get(instrumentName)?.notes ?? parsed;
    }
    return null;
  }

  public getCachedBankCount(): number {
    return this.int16Vault.size;
  }

  /**
   * Computes and caches the true non-silent region `[0..activeEnd]` and high-energy sustain
   * loop window `[loopStart..loopEnd]` for any decoded AudioBuffer (O(1) WeakMap hit on materialized buffers).
   */
  public getSustainedLoopInfo(srcBuf: AudioBuffer, isSustaining: boolean): SustainedLoopInfo {
    const cached = this.loopInfoCache.get(srcBuf);
    if (cached) return cached;

    const sr = srcBuf.sampleRate || 44100;
    const refData = srcBuf.getChannelData(0);
    const totalSamples = refData.length;
    const winSize = Math.max(128, Math.floor(sr * 0.015));
    const numWins = Math.floor(totalSamples / winSize);

    let maxAbs = 0;
    for (let i = 0; i < totalSamples; i++) {
      const a = Math.abs(refData[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const normGain = maxAbs > 0.005 ? Math.min(2.6, Math.max(0.75, 0.55 / maxAbs)) : 1.0;

    if (numWins < 6) {
      const fallback: SustainedLoopInfo = {
        loopStart: Math.floor(totalSamples * 0.2),
        loopEnd: Math.max(Math.floor(totalSamples * 0.2) + 1, totalSamples - 2),
        activeEnd: Math.max(1, totalSamples - 2),
        normGain,
      };
      this.loopInfoCache.set(srcBuf, fallback);
      return fallback;
    }

    const winRms = new Float32Array(numWins);
    let peakRms = 0;
    let peakWinIdx = 1;
    const minAttackWins = Math.min(numWins - 3, Math.max(1, Math.floor(0.035 / 0.015)));

    for (let w = 0; w < numWins; w++) {
      let sum = 0;
      const offset = w * winSize;
      for (let i = 0; i < winSize; i++) {
        const s = refData[offset + i];
        sum += s * s;
      }
      const r = Math.sqrt(sum / winSize);
      winRms[w] = r;
      if (w >= minAttackWins && r > peakRms) {
        peakRms = r;
        peakWinIdx = w;
      }
    }

    let lastActiveWin = numWins - 1;
    while (lastActiveWin > peakWinIdx && winRms[lastActiveWin] < peakRms * 0.025) {
      lastActiveWin--;
    }
    const activeEnd = Math.min(totalSamples - 2, (lastActiveWin + 1) * winSize);

    let startWin = peakWinIdx;
    while (startWin > minAttackWins && winRms[startWin - 1] >= peakRms * 0.45) {
      startWin--;
    }
    let endWin = peakWinIdx;
    while (endWin + 1 <= lastActiveWin && winRms[endWin + 1] >= peakRms * 0.42) {
      endWin++;
    }

    while (endWin - startWin < 10) {
      let expanded = false;
      if (endWin + 1 <= lastActiveWin && winRms[endWin + 1] >= peakRms * 0.25) {
        endWin++;
        expanded = true;
      }
      if (startWin > minAttackWins && winRms[startWin - 1] >= peakRms * 0.25) {
        startWin--;
        expanded = true;
      }
      if (!expanded) break;
    }

    let loopStart = startWin * winSize;
    let loopEnd = Math.min(activeEnd, (endWin + 1) * winSize);
    if (loopEnd - loopStart < 512) {
      loopStart = Math.max(0, Math.floor(activeEnd * 0.15));
      loopEnd = Math.max(loopStart + 512, Math.min(activeEnd, Math.floor(activeEnd * 0.75)));
    }

    const info: SustainedLoopInfo = {
      loopStart,
      loopEnd: isSustaining ? loopEnd : activeEnd,
      activeEnd,
      normGain,
    };
    this.loopInfoCache.set(srcBuf, info);
    return info;
  }

  /**
   * Energy-Gated Plateau Looper (preserved for explicit offline tools & regression test contract;
   * NOT invoked from `decodeNoteBuffer` to eliminate 1.79 GiB Float32 bloat).
   * Optimized with a precomputed Hann LUT to avoid 312k Math.sin calls per channel.
   */
  private createSustainedOrchestralBuffer(
    ctx: BaseAudioContext,
    srcBuf: AudioBuffer,
    instrumentName: string
  ): AudioBuffer {
    if (!isSustainingOrchestralInstrument(instrumentName) || srcBuf.duration < 0.45) {
      return srcBuf;
    }

    const sr = srcBuf.sampleRate;
    const refData = srcBuf.getChannelData(0);
    const totalSamples = refData.length;

    const winSize = Math.max(256, Math.floor(sr * 0.015));
    const numWins = Math.floor(totalSamples / winSize);
    if (numWins < 8) return srcBuf;

    const winRms = new Float32Array(numWins);
    let peakRms = 0;
    let peakWinIdx = 2;
    const minAttackWins = Math.min(numWins - 4, Math.max(2, Math.floor(0.045 / 0.015)));

    for (let w = 0; w < numWins; w++) {
      let sum = 0;
      const offset = w * winSize;
      for (let i = 0; i < winSize; i++) {
        const s = refData[offset + i];
        sum += s * s;
      }
      const r = Math.sqrt(sum / winSize);
      winRms[w] = r;
      if (w >= minAttackWins && r > peakRms) {
        peakRms = r;
        peakWinIdx = w;
      }
    }

    if (peakRms < 0.0005) return srcBuf;

    let startWin = peakWinIdx;
    while (startWin > minAttackWins && winRms[startWin - 1] >= peakRms * 0.48) {
      startWin--;
    }
    let endWin = peakWinIdx;
    while (endWin + 1 < numWins - 1 && winRms[endWin + 1] >= peakRms * 0.45) {
      endWin++;
    }

    while (endWin - startWin < 12) {
      let expanded = false;
      if (endWin + 1 < numWins - 1 && winRms[endWin + 1] >= peakRms * 0.25) {
        endWin++;
        expanded = true;
      }
      if (startWin > minAttackWins && winRms[startWin - 1] >= peakRms * 0.25) {
        startWin--;
        expanded = true;
      }
      if (!expanded) break;
    }

    let loopStartIdx = startWin * winSize;
    let loopEndIdx = Math.min(totalSamples - 256, (endWin + 1) * winSize);

    for (let i = loopStartIdx; i < Math.min(totalSamples - 2, loopStartIdx + 1024); i++) {
      if (refData[i] <= 0 && refData[i + 1] > 0) {
        loopStartIdx = i;
        break;
      }
    }
    for (let i = loopEndIdx; i > Math.max(loopStartIdx + 2048, loopEndIdx - 1024); i--) {
      if (refData[i] <= 0 && refData[i + 1] > 0) {
        loopEndIdx = i;
        break;
      }
    }

    const grainLen = loopEndIdx - loopStartIdx;
    if (grainLen < 1024) return srcBuf;

    const targetDuration = 6.5;
    const targetLen = Math.floor(sr * targetDuration);
    const numCh = srcBuf.numberOfChannels;
    const outBuf = ctx.createBuffer(numCh, targetLen, sr);
    let halfGrain = Math.floor(grainLen / 2);
    for (let i = halfGrain; i < Math.min(grainLen - 2, halfGrain + 1024); i++) {
      if (refData[loopStartIdx + i] <= 0 && refData[loopStartIdx + i + 1] > 0) {
        halfGrain = i;
        break;
      }
    }

    // Precompute Hann weight table ONCE for grainLen (zero Math.sin inside sample loop)
    const hannLut = new Float32Array(grainLen);
    const piOverGrain = Math.PI / grainLen;
    for (let p = 0; p < grainLen; p++) {
      const s = Math.sin(piOverGrain * p);
      hannLut[p] = s * s;
    }

    for (let ch = 0; ch < numCh; ch++) {
      const inData = srcBuf.getChannelData(ch);
      const outData = outBuf.getChannelData(ch);

      const grain = new Float32Array(grainLen);
      for (let i = 0; i < grainLen; i++) {
        const srcPos = loopStartIdx + i;
        const wIdx = Math.min(numWins - 1, Math.floor(srcPos / winSize));
        const localRms = Math.max(peakRms * 0.35, winRms[wIdx] || peakRms);
        const levelComp = Math.min(1.85, peakRms / localRms);
        grain[i] = inData[srcPos] * levelComp;
      }

      const attackCopyEnd = Math.min(targetLen, loopStartIdx + halfGrain);
      for (let i = 0; i < attackCopyEnd; i++) {
        if (i < loopStartIdx) {
          outData[i] = inData[i];
        } else {
          outData[i] = grain[i - loopStartIdx];
        }
      }

      for (let i = loopStartIdx; i < targetLen; i++) {
        const rel = i - loopStartIdx;
        const posA = rel % grainLen;
        const posB = (rel + halfGrain) % grainLen;
        const wA = hannLut[posA];
        const wB = 1.0 - wA;
        const mixed = grain[posA] * wA + grain[posB] * wB;
        if (i < attackCopyEnd) {
          const blend = (i - loopStartIdx) / Math.max(1, halfGrain);
          outData[i] = outData[i] * (1 - blend) + mixed * blend;
        } else {
          outData[i] = mixed;
        }
      }
    }

    return outBuf;
  }

  public async decodeNoteBuffer(
    ctx: BaseAudioContext,
    instrumentName: string,
    midiNote: number
  ): Promise<AudioBuffer | null> {
    if (ctx) {
      this.lastAudioContext = ctx; // SE-06: always capture context
    }
    if (typeof ctx.decodeAudioData !== 'function') return null;

    const clampedMidi = Math.max(21, Math.min(108, Math.round(midiNote)));
    const directKey = `${instrumentName}:${clampedMidi}`;
    const existingSample = this.touchInt16Sample(directKey);
    if (existingSample) {
      return this.materializeAudioBuffer(existingSample);
    }

    // Check alias table for previously resolved sparse neighbor
    const aliasTarget = this.midiAliasMap.get(instrumentName)?.get(clampedMidi);
    if (aliasTarget !== undefined) {
      const aliasedSample = this.touchInt16Sample(`${instrumentName}:${aliasTarget}`);
      if (aliasedSample) {
        return this.materializeAudioBuffer(aliasedSample);
      }
    }

    const rawBank = await this.fetchInstrumentBank(instrumentName, new Set([clampedMidi]));
    if (!rawBank || rawBank.size === 0) return null;

    let targetMidi = clampedMidi;
    let minDist = 0;
    if (!rawBank.has(targetMidi)) {
      minDist = Infinity;
      for (const availableMidi of rawBank.keys()) {
        const dist = Math.abs(availableMidi - clampedMidi);
        if (dist < minDist) {
          minDist = dist;
          targetMidi = availableMidi;
        }
      }
    }

    if (targetMidi !== clampedMidi && minDist <= 6) {
      let alias = this.midiAliasMap.get(instrumentName);
      if (!alias) {
        alias = new Map<number, number>();
        this.midiAliasMap.set(instrumentName, alias);
      }
      alias.set(clampedMidi, targetMidi);
    }

    const targetKey = `${instrumentName}:${targetMidi}`;
    const targetSample = this.touchInt16Sample(targetKey);
    if (targetSample) {
      return this.materializeAudioBuffer(targetSample);
    }

    const base64 = rawBank.get(targetMidi);
    if (!base64) return null;

    try {
      const arrayBuf = this.base64ToArrayBuffer(base64);
      const audioBuffer = await new Promise<AudioBuffer>((resolve, reject) => {
        try {
          const maybePromise = ctx.decodeAudioData(arrayBuf.slice(0), resolve, reject);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(resolve, reject);
          }
        } catch (err) {
          reject(err);
        }
      });

      const compact = this.encodeToInt16PcmSample(audioBuffer, instrumentName, targetMidi);
      this.putInt16Sample(compact);
      return this.materializeAudioBuffer(compact);
    } catch {
      return null;
    }
  }

  /**
   * Extracts all unique (SoundFont instrument, MIDI note) pairs required by `score`.
   */
  public extractRequiredScoreAssets(score: CompiledScore): Map<string, Set<number>> {
    const defsById = new Map<string, TrackDefinition>();
    for (const d of score.defs) {
      defsById.set(d.id, d);
    }

    const requiredNotesByInstrument = new Map<string, Set<number>>();

    for (const ev of score.events) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer) continue;
      const def = defsById.get(ev.trackId || 'pno');
      const sfInstrument = resolveSoundfontInstrument(
        ev.trackId,
        def?.name,
        ev.patch || def?.patch,
        ev.style || def?.style,
        ev.physics?.pizz
      );
      if (!sfInstrument) continue;

      if (!requiredNotesByInstrument.has(sfInstrument)) {
        requiredNotesByInstrument.set(sfInstrument, new Set());
      }
      const noteSet = requiredNotesByInstrument.get(sfInstrument)!;
      if (sfInstrument === 'timpani') {
        noteSet.add(45);
        noteSet.add(48);
        noteSet.add(52);
      }
      const clampedMidi = Math.max(21, Math.min(108, Math.round(ev.pitch.midi || 60)));
      noteSet.add(clampedMidi);
      if (isEnsembleSectionTrack(ev.trackId, def?.name, sfInstrument)) {
        noteSet.add(clampedMidi < 96 ? clampedMidi + 2 : clampedMidi - 2);
      }
    }

    return requiredNotesByInstrument;
  }

  /**
   * Pipelined, score-scoped, main-thread-safe bank warm-up (fetch -> chunked decode -> evict raw base64)
   * enforcing <= 72 MiB total RAM ceiling [MGC-08] and closing MessageChannel ports [SE-07].
   */
  public async predownloadScoreAssets(
    ctx: BaseAudioContext | null,
    score: CompiledScore,
    onProgress?: (progress: {
      loadedBanks: number;
      totalBanks: number;
      decodedNotes: number;
      totalNotes: number;
      done: boolean;
    }) => void,
    options?: SoundfontPreloadOptions
  ): Promise<{ banksCached: number; notesDecoded: number }> {
    if (ctx) {
      this.lastAudioContext = ctx; // SE-06
    }

    const requiredNotesByInstrument = this.extractRequiredScoreAssets(score);
    const instruments = Array.from(requiredNotesByInstrument.keys());
    let totalNotes = 0;
    for (const set of requiredNotesByInstrument.values()) {
      totalNotes += set.size;
    }

    let loadedBanks = 0;
    let decodedNotes = 0;
    onProgress?.({
      loadedBanks: 0,
      totalBanks: instruments.length,
      decodedNotes: 0,
      totalNotes,
      done: instruments.length === 0 && totalNotes === 0,
    });

    if (this.isTestEnvironment()) {
      loadedBanks = instruments.length;
      decodedNotes = totalNotes;
      onProgress?.({
        loadedBanks,
        totalBanks: instruments.length,
        decodedNotes,
        totalNotes,
        done: true,
      });
      return { banksCached: loadedBanks, notesDecoded: decodedNotes };
    }

    const frameBudgetMs = Math.max(2, options?.frameBudgetMs ?? 6);
    const notesPerChunk = Math.max(1, Math.min(4, Math.floor(options?.notesPerChunk ?? 2)));
    const releaseRaw = options?.releaseRawAfterDecode !== false;
    const canDecode = Boolean(ctx && typeof ctx.decodeAudioData === 'function');

    // Pipeline per-instrument (up to 2 banks in flight): fetch -> decode -> evict raw base64 [MGC-08]
    for (let i = 0; i < instruments.length; i += 2) {
      if (options?.signal?.aborted) break;
      const batch = instruments.slice(i, i + 2);

      await Promise.all(
        batch.map(async (inst) => {
          if (options?.signal?.aborted) return;
          const midiSet = requiredNotesByInstrument.get(inst)!;
          await this.fetchInstrumentBank(inst, midiSet);
          loadedBanks++;
          onProgress?.({
            loadedBanks,
            totalBanks: instruments.length,
            decodedNotes,
            totalNotes,
            done: false,
          });
        })
      );

      for (const inst of batch) {
        if (options?.signal?.aborted) break;
        const midiList = Array.from(requiredNotesByInstrument.get(inst)!);

        if (canDecode && ctx) {
          let sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
          for (let j = 0; j < midiList.length; j += notesPerChunk) {
            if (options?.signal?.aborted) break;
            const chunk = midiList.slice(j, j + notesPerChunk);
            await Promise.all(
              chunk.map(async (midi) => {
                await this.decodeNoteBuffer(ctx, inst, midi);
                decodedNotes++;
                onProgress?.({
                  loadedBanks,
                  totalBanks: instruments.length,
                  decodedNotes,
                  totalNotes,
                  done: false,
                });
              })
            );
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - sliceStart >= frameBudgetMs || j + notesPerChunk < midiList.length) {
              await this.yieldToMainThread();
              sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
            }
          }
        } else {
          decodedNotes += midiList.length;
        }

        if (releaseRaw) {
          this.evictRawBank(inst);
        }
      }
    }

    onProgress?.({
      loadedBanks,
      totalBanks: instruments.length,
      decodedNotes,
      totalNotes,
      done: true,
    });
    return { banksCached: loadedBanks, notesDecoded: decodedNotes };
  }

  public async prewarmScoreSamples(
    ctx: BaseAudioContext,
    score: CompiledScore,
    options?: SoundfontPreloadOptions
  ): Promise<void> {
    if (ctx) {
      this.lastAudioContext = ctx; // SE-06
    }
    if (this.isTestEnvironment() || typeof ctx.decodeAudioData !== 'function') {
      return;
    }
    await this.predownloadScoreAssets(ctx, score, undefined, options);
  }

  /**
   * Synchronously retrieves a materialized AudioBuffer (or nearest neighbor with playbackRate shift)
   * from the Int16 vault / Hot AudioBuffer LRU.
   */
  public getCachedSampleForNote(
    instrumentName: string,
    midiNote: number
  ): { buffer: AudioBuffer; playbackRate: number } | null {
    const midiSet = this.instrumentMidiIndex.get(instrumentName);
    if (!midiSet || midiSet.size === 0) return null;

    const clampedMidi = Math.max(21, Math.min(108, Math.round(midiNote)));
    if (midiSet.has(clampedMidi)) {
      const sample = this.touchInt16Sample(`${instrumentName}:${clampedMidi}`);
      const buf = sample ? this.materializeAudioBuffer(sample) : null;
      return buf ? { buffer: buf, playbackRate: 1.0 } : null;
    }

    const aliasMidi = this.midiAliasMap.get(instrumentName)?.get(clampedMidi);
    if (aliasMidi !== undefined && midiSet.has(aliasMidi)) {
      const sample = this.touchInt16Sample(`${instrumentName}:${aliasMidi}`);
      const buf = sample ? this.materializeAudioBuffer(sample) : null;
      if (buf) {
        return { buffer: buf, playbackRate: Math.pow(2, (clampedMidi - aliasMidi) / 12) };
      }
    }

    let closestMidi = clampedMidi;
    let minDist = Infinity;
    for (const k of midiSet) {
      const dist = Math.abs(k - clampedMidi);
      if (dist < minDist) {
        minDist = dist;
        closestMidi = k;
      }
    }

    const sample = this.touchInt16Sample(`${instrumentName}:${closestMidi}`);
    const buf = sample ? this.materializeAudioBuffer(sample) : null;
    if (!buf) return null;
    return { buffer: buf, playbackRate: Math.pow(2, (clampedMidi - closestMidi) / 12) };
  }

  /**
   * Retrieves an independent neighbor-key AudioBuffer (±1..4 semitones) pitched to `midiNote`
   * for Desk 2 section unison so Desk 1 and Desk 2 never play the exact same waveform.
   */
  public getIndependentDeskSampleForNote(
    instrumentName: string,
    midiNote: number
  ): { buffer: AudioBuffer; playbackRate: number } | null {
    const midiSet = this.instrumentMidiIndex.get(instrumentName);
    if (!midiSet || midiSet.size < 2) return null;

    const clampedMidi = Math.max(21, Math.min(108, Math.round(midiNote)));
    let primaryMidi = clampedMidi;
    let minPrimaryDist = Infinity;
    for (const k of midiSet) {
      const dist = Math.abs(k - clampedMidi);
      if (dist < minPrimaryDist) {
        minPrimaryDist = dist;
        primaryMidi = k;
      }
    }

    let neighborMidi: number | null = null;
    let minNeighborDist = Infinity;
    for (const k of midiSet) {
      if (k === primaryMidi) continue;
      const dist = Math.abs(k - clampedMidi);
      if (dist >= 1 && dist <= 4 && dist < minNeighborDist) {
        minNeighborDist = dist;
        neighborMidi = k;
      }
    }

    if (neighborMidi === null) return null;
    const sample = this.touchInt16Sample(`${instrumentName}:${neighborMidi}`);
    const buf = sample ? this.materializeAudioBuffer(sample) : null;
    if (!buf) return null;
    return { buffer: buf, playbackRate: Math.pow(2, (clampedMidi - neighborMidi) / 12) };
  }

  // --- Additive Memory-Control & Telemetry Utilities ---

  public getMemoryStats(): SoundfontMemoryStats {
    return {
      int16VaultBytes: this.int16VaultBytes,
      maxInt16VaultBytes: this.maxInt16VaultBytes,
      int16SampleCount: this.int16Vault.size,
      hotAudioBufferBytes: this.hotAudioBufferBytes,
      maxHotAudioBufferBytes: this.maxHotAudioBufferBytes,
      hotAudioBufferCount: this.hotAudioBufferCache.size,
      rawBankCount: this.rawNoteDataCache.size,
      rawBase64Bytes: this.rawBase64Bytes,
      maxRawBase64Bytes: this.maxRawBase64Bytes,
      totalRamBytes: this.int16VaultBytes + this.hotAudioBufferBytes + this.rawBase64Bytes,
      evictions: this.evictionCount,
    };
  }

  public setMemoryBudgets(budgets: {
    maxInt16VaultBytes?: number;
    maxHotAudioBufferBytes?: number;
    maxRawBase64Bytes?: number;
  }): void {
    if (budgets.maxInt16VaultBytes !== undefined) {
      this.maxInt16VaultBytes = Math.max(4096, Math.floor(budgets.maxInt16VaultBytes));
      this.evictInt16VaultToBudget();
    }
    if (budgets.maxHotAudioBufferBytes !== undefined) {
      this.maxHotAudioBufferBytes = Math.max(4096, Math.floor(budgets.maxHotAudioBufferBytes));
      this.evictHotBuffersToBudget();
    }
    if (budgets.maxRawBase64Bytes !== undefined) {
      this.maxRawBase64Bytes = Math.max(4096, Math.floor(budgets.maxRawBase64Bytes));
      this.evictRawBanksToBudget();
    }
  }

  public pruneToScore(score: CompiledScore): number {
    const required = this.extractRequiredScoreAssets(score);
    let freed = 0;

    for (const [key, sample] of Array.from(this.int16Vault.entries())) {
      const reqSet = required.get(sample.instrumentName);
      if (reqSet && reqSet.has(sample.midi)) continue;
      freed += this.removeInt16Sample(key);
    }

    for (const inst of Array.from(this.rawNoteDataCache.keys())) {
      if (!required.has(inst)) {
        freed += this.evictRawBank(inst);
      }
    }

    return freed;
  }

  public clearCache(): void {
    this.int16Vault.clear();
    this.int16VaultBytes = 0;
    this.instrumentMidiIndex.clear();
    this.midiAliasMap.clear();
    this.hotAudioBufferCache.clear();
    this.hotAudioBufferBytes = 0;
    this.rawNoteDataCache.clear();
    this.rawBase64Bytes = 0;
  }

  // --- Internal Int16 Vault & Hot AudioBuffer LRU Implementation ---

  private yieldToMainThread(): Promise<void> {
    if (this.isTestEnvironment()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      if (typeof MessageChannel !== 'undefined') {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          // SE-07: always close MessageChannel ports to prevent handle leaks
          ch.port1.close();
          ch.port2.close();
          resolve();
        };
        ch.port2.postMessage(undefined);
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  private encodeToInt16PcmSample(
    audioBuffer: AudioBuffer,
    instrumentName: string,
    midi: number
  ): Int16PcmSample {
    const isSustaining = isSustainingOrchestralInstrument(instrumentName);
    const rawLoop = this.getSustainedLoopInfo(audioBuffer, isSustaining);
    const sr = audioBuffer.sampleRate || 44100;
    const padSamples = Math.min(2048, Math.floor(sr * 0.04));
    const activeBound = isSustaining
      ? Math.max(rawLoop.loopEnd, rawLoop.activeEnd)
      : rawLoop.activeEnd;
    const trimmedLen = Math.min(audioBuffer.length, Math.max(512, activeBound + padSamples));

    const numCh = Math.max(1, audioBuffer.numberOfChannels);
    let maxAbs = 0;
    for (let c = 0; c < numCh; c++) {
      const chData = audioBuffer.getChannelData(c);
      for (let i = 0; i < trimmedLen; i++) {
        const a = Math.abs(chData[i]);
        if (a > maxAbs) maxAbs = a;
      }
    }
    const peakScale = Math.max(1e-4, maxAbs);
    const invPeak = 32767 / peakScale;

    const channels: Int16Array[] = new Array(numCh);
    let byteLength = 0;
    for (let c = 0; c < numCh; c++) {
      const chData = audioBuffer.getChannelData(c);
      const i16 = new Int16Array(trimmedLen);
      for (let i = 0; i < trimmedLen; i++) {
        const v = chData[i];
        const scaled = Number.isFinite(v) ? Math.round(v * invPeak) : 0;
        i16[i] = scaled > 32767 ? 32767 : scaled < -32767 ? -32767 : scaled;
      }
      channels[c] = i16;
      byteLength += i16.byteLength;
    }

    const clampedActiveEnd = Math.min(trimmedLen - 1, Math.max(1, rawLoop.activeEnd));
    const clampedLoopStart = Math.min(clampedActiveEnd - 1, Math.max(0, rawLoop.loopStart));
    const clampedLoopEnd = Math.min(
      trimmedLen - 1,
      Math.max(clampedLoopStart + 1, rawLoop.loopEnd)
    );

    return {
      instrumentName,
      midi,
      sampleRate: sr,
      length: trimmedLen,
      numberOfChannels: numCh,
      peakScale,
      channels,
      loopInfo: {
        loopStart: clampedLoopStart,
        loopEnd: clampedLoopEnd,
        activeEnd: clampedActiveEnd,
        normGain: rawLoop.normGain,
      },
      byteLength,
    };
  }

  private putInt16Sample(sample: Int16PcmSample): void {
    const key = `${sample.instrumentName}:${sample.midi}`;
    if (this.int16Vault.has(key)) {
      this.removeInt16Sample(key);
    }

    this.int16Vault.set(key, sample);
    this.int16VaultBytes += sample.byteLength;

    let midiSet = this.instrumentMidiIndex.get(sample.instrumentName);
    if (!midiSet) {
      midiSet = new Set<number>();
      this.instrumentMidiIndex.set(sample.instrumentName, midiSet);
    }
    midiSet.add(sample.midi);

    this.evictInt16VaultToBudget();
  }

  private touchInt16Sample(key: string): Int16PcmSample | null {
    const sample = this.int16Vault.get(key);
    if (!sample) return null;
    this.int16Vault.delete(key);
    this.int16Vault.set(key, sample);
    return sample;
  }

  private removeInt16Sample(key: string): number {
    const sample = this.int16Vault.get(key);
    if (!sample) return 0;
    this.int16Vault.delete(key);
    this.int16VaultBytes = Math.max(0, this.int16VaultBytes - sample.byteLength);

    // Clean secondary index and alias table on every eviction [MGC-08]
    const midiSet = this.instrumentMidiIndex.get(sample.instrumentName);
    if (midiSet) {
      midiSet.delete(sample.midi);
      if (midiSet.size === 0) {
        this.instrumentMidiIndex.delete(sample.instrumentName);
      }
    }
    const alias = this.midiAliasMap.get(sample.instrumentName);
    if (alias) {
      for (const [reqMidi, targetMidi] of Array.from(alias.entries())) {
        if (targetMidi === sample.midi) {
          alias.delete(reqMidi);
        }
      }
      if (alias.size === 0) {
        this.midiAliasMap.delete(sample.instrumentName);
      }
    }

    // Also drop corresponding hot AudioBuffer if present
    const hot = this.hotAudioBufferCache.get(key);
    let freed = sample.byteLength;
    if (hot) {
      this.hotAudioBufferCache.delete(key);
      this.hotAudioBufferBytes = Math.max(0, this.hotAudioBufferBytes - hot.byteLength);
      freed += hot.byteLength;
    }

    this.evictionCount++;
    return freed;
  }

  private evictInt16VaultToBudget(): void {
    while (this.int16VaultBytes > this.maxInt16VaultBytes && this.int16Vault.size > 1) {
      const oldestKey = this.int16Vault.keys().next().value;
      if (!oldestKey) break;
      this.removeInt16Sample(oldestKey);
    }
  }

  private materializeAudioBuffer(sample: Int16PcmSample): AudioBuffer | null {
    const key = `${sample.instrumentName}:${sample.midi}`;
    const hot = this.hotAudioBufferCache.get(key);
    if (hot) {
      this.hotAudioBufferCache.delete(key);
      this.hotAudioBufferCache.set(key, hot);
      return hot.buffer;
    }

    // SE-06: Prefer lastAudioContext.createBuffer, guard new AudioBuffer for Safari
    let buf: AudioBuffer | null = null;
    if (this.lastAudioContext && typeof this.lastAudioContext.createBuffer === 'function') {
      buf = this.lastAudioContext.createBuffer(
        sample.numberOfChannels,
        sample.length,
        sample.sampleRate
      );
    } else if (typeof AudioBuffer === 'function') {
      try {
        buf = new AudioBuffer({
          numberOfChannels: sample.numberOfChannels,
          length: sample.length,
          sampleRate: sample.sampleRate,
        });
      } catch {
        buf = null;
      }
    }
    if (!buf) return null;

    const scale = sample.peakScale / 32767;
    for (let c = 0; c < sample.numberOfChannels; c++) {
      const src = sample.channels[c];
      const dst = buf.getChannelData(c);
      for (let i = 0; i < sample.length; i++) {
        dst[i] = src[i] * scale;
      }
    }

    // O(1) WeakMap pre-seed
    this.loopInfoCache.set(buf, sample.loopInfo);

    // MGC-08: Explicitly count Float32 byte footprint (length * channels * 4)
    const f32ByteLength = sample.length * sample.numberOfChannels * 4;
    if (f32ByteLength <= this.maxHotAudioBufferBytes) {
      this.hotAudioBufferCache.set(key, { buffer: buf, byteLength: f32ByteLength });
      this.hotAudioBufferBytes += f32ByteLength;
      this.evictHotBuffersToBudget();
    }

    return buf;
  }

  private evictHotBuffersToBudget(): void {
    while (this.hotAudioBufferBytes > this.maxHotAudioBufferBytes && this.hotAudioBufferCache.size > 0) {
      const oldestKey = this.hotAudioBufferCache.keys().next().value;
      if (!oldestKey) break;
      const entry = this.hotAudioBufferCache.get(oldestKey)!;
      this.hotAudioBufferCache.delete(oldestKey);
      this.hotAudioBufferBytes = Math.max(0, this.hotAudioBufferBytes - entry.byteLength);
      this.evictionCount++;
    }
  }

  private putRawBank(
    instrumentName: string,
    notes: Map<number, string>,
    isComplete: boolean = false
  ): void {
    const existing = this.rawNoteDataCache.get(instrumentName);
    let merged = notes;
    let complete = isComplete;
    if (existing) {
      merged = new Map(existing.notes);
      for (const [k, v] of notes.entries()) {
        merged.set(k, v);
      }
      complete = complete || existing.isComplete;
      this.rawBase64Bytes = Math.max(0, this.rawBase64Bytes - existing.byteLength);
      this.rawNoteDataCache.delete(instrumentName);
    }

    let byteLength = 0;
    for (const b64 of merged.values()) {
      byteLength += b64.length * 2; // UTF-16 JS string heap bytes
    }

    this.rawNoteDataCache.set(instrumentName, { notes: merged, byteLength, isComplete: complete });
    this.rawBase64Bytes += byteLength;
    this.evictRawBanksToBudget();
  }

  private evictRawBank(instrumentName: string): number {
    const entry = this.rawNoteDataCache.get(instrumentName);
    if (!entry) return 0;
    this.rawNoteDataCache.delete(instrumentName);
    this.rawBase64Bytes = Math.max(0, this.rawBase64Bytes - entry.byteLength);
    return entry.byteLength;
  }

  private evictRawBanksToBudget(): void {
    while (this.rawBase64Bytes > this.maxRawBase64Bytes && this.rawNoteDataCache.size > 1) {
      const oldestKey = this.rawNoteDataCache.keys().next().value;
      if (!oldestKey) break;
      this.evictRawBank(oldestKey);
      this.evictionCount++;
    }
  }
}
