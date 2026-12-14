import { PitchEngine, PitchResult, TuningConfiguration } from './PitchEngine';
import { TemporalEngine, TemporalResult } from './TemporalEngine';
import type {
  BowTechnique,
  DynamicAccentType,
  DynamicCurveType,
  MuteType,
  VibratoMode,
} from '../audio/orchestra/types';

export type WarpMode = 'beats' | 'tones' | 'texture' | 'repitch' | 'complex' | 'complex_pro';

export interface TiedEventSegment {
  offsetWhole: number;
  durationWhole: number;
  velocity?: number;
  swell?: 'crescendo' | 'diminuendo';
  startVelocity?: number;
  endVelocity?: number;
  dynamicAccent?: DynamicAccentType;
  niente?: boolean;
  expression?: { start: number; end: number; curve?: number[] };
  articulation?: string;
  mute?: MuteType;
  bowTechnique?: BowTechnique;
  vibrato?: boolean;
  vibratoMode?: VibratoMode;
  tremolo?: boolean;
  flutterTongue?: boolean;
  harmonics?: boolean;
  cutoff?: number;
  detune?: number;
}

export interface AutomationEnvelopeSpec {
  param: string;
  controller?: number;
  values: number[];
  curve: string;
  loopSeconds?: number;
}

export interface WindowedModulationSpec {
  peak: number;
  startNorm: number; // 0.0 .. 1.0 within the sustained note
  endNorm: number;   // 0.0 .. 1.0 within the sustained note
  curve?: number[];  // Optional multi-point trajectory across the note
}

export interface EventPhysics {
  articulation?: string;
  modifiers?: string[];
  velocity?: number;
  chance?: number;
  velocityRange?: [number, number];
  pickOne?: boolean;
  warpMode?: WarpMode;
  pitchShiftSt?: number;
  formant?: number;
  mpe?: { bend?: number[]; slide?: number[]; pressure?: number[] };
  swell?: 'crescendo' | 'diminuendo';
  startVelocity?: number;
  endVelocity?: number;
  pedal?: boolean;
  arp?: boolean;
  vibrato?: boolean;
  pizz?: boolean;
  fermata?: boolean;
  fp?: boolean;
  legato?: boolean;
  trill?: boolean;
  mordent?: boolean;
  roll?: number;
  isRoll?: boolean;
  rollMode?: 'unmeasured' | 'measured' | 'hz';
  rollRateHz?: number;
  rollExplicitCount?: number;
  rollGroupId?: number;
  rollIndex?: number;
  rollTotal?: number;
  pan?: number;
  pushMs?: number;
  pullMs?: number;
  glideMs?: number;
  slice?: number;
  reverse?: boolean;
  stretch?: boolean;
  tie?: boolean;
  fx?: Array<{ type: string; params: Record<string, any> }>;
  cc?: { controller: number; values: number[]; curve: string };
  automations?: AutomationEnvelopeSpec[];
  detune?: number;
  detuneMod?: WindowedModulationSpec;
  detuneCents?: number;
  detuneCentsMod?: WindowedModulationSpec;
  cutoff?: number;
  filterSweep?: [number, number];
  cutoffMod?: WindowedModulationSpec;
  resonance?: number;
  flutterRateHz?: number;
  flutterDepth?: number;
  flutterCurve?: number[];
  warbleDepth?: number;
  warbleRateHz?: number;
  pitchDipSt?: number;
  stackMode?: 'octaves' | 'fifths' | 'seventh' | 'super' | 'none';
  noiseLevel?: number;
  noiseColor?: 'white' | 'pink' | 'breath';
  noiseMod?: WindowedModulationSpec;
  syncRatio?: number;
  syncSweep?: [number, number];
  fmAmount?: number;
  fmRatio?: number;
  ringAmount?: number;
  ringFreqHz?: number;
  pwmDuty?: number;
  pwmRateHz?: number;
  waveWarpMode?: 'bend' | 'mirror' | 'quantize';
  waveWarpAmount?: number;
  keytrack?: number;
  combFreqHz?: number;
  combFeedback?: number;
  duckDepth?: number;
  tranceGate?: number[];
  pluckDecayMs?: number;
  pluckSemitones?: number;
  haasDelayMs?: number;
  stereoWidth?: number;
  widthCurve?: number[];
  bassMonoHz?: number;
  analogSlop?: number;
  airSheen?: number;
  preSwell?: boolean;
  openVoice?: boolean;
  driveMod?: WindowedModulationSpec;
  ottAmount?: number;
  reverbThrow?: WindowedModulationSpec;
  echoThrow?: WindowedModulationSpec;
  lyric?: string;
  ratchet?: {
    count: number;
    curve: 'flat' | 'up' | 'down';
  };
  swarmSpreadSemitones?: number | number[];
  swarmMod?: WindowedModulationSpec;
  vowelFormant?: {
    from: string;
    to: string;
    rateHz: number;
  };
  harmonicPlane?: string;
  rootlessVoicing?: boolean;
  wavefoldAmount?: number | number[];
  wavefoldMod?: WindowedModulationSpec;
  osmoseSqueeze?: number;
  voiceBend?: {
    voiceIndex: number;
    cents: number;
    startWindow?: number;
    endWindow?: number;
  };
  wowFlutter?: {
    wowCents: number;
    wowHz: number;
    flutterCents: number;
    flutterHz: number;
  };
  negativeHarmony?: boolean;
  krellEvents?: number;
  lpg?: {
    mode: 'both' | 'vca' | 'lp';
    decayMs: number;
  };
  metalizerAmount?: number;
  metalizerMod?: WindowedModulationSpec;
  bruteFactor?: number;
  cp3Drive?: number;
  binauralSpreadCents?: number;
  spinRateHz?: number;
  morphAmount?: number;
  morphMod?: WindowedModulationSpec;
  fullTouchMode?: 'at' | 'at_z' | 'pizz';
  aliasingAmount?: number;
  timbreAmount?: number;
  timbreMod?: WindowedModulationSpec;
  harmonicsAmount?: number;
  structureAmount?: number;
  dampingAmount?: number;
  positionAmount?: number;
  breathAmount?: number;
  jetAmount?: number;
  bowPressure?: number;
  bowPosition?: number;
  jawariAmount?: number;
  pdhalfAmount?: number;
  gbuzzAmount?: number;
  drive?: number;
  steinerDrive?: number;
  discreteDrive?: number;
  structure?: number;
  damping?: number;
  episema?: boolean;
  mora?: boolean;
  eocCycleMs?: number;
  eocJitterPct?: number;
  automationLoopSeconds?: number;
  mute?: MuteType;
  bowTechnique?: BowTechnique;
  playingTechnique?:
    | 'normal'
    | 'flutter_tongue'
    | 'harmonics'
    | 'stopped'
    | 'col_legno'
    | 'sul_pont'
    | 'sul_tasto'
    | 'portamento';
  vibratoMode?: VibratoMode;
  dynamicAccent?: DynamicAccentType;
  dynamicCurve?: DynamicCurveType;
  sfz?: boolean;
  rfz?: boolean;
  subp?: boolean;
  niente?: boolean;
  expression?: { start: number; end: number; curve?: number[] };
  tremolo?: boolean;
  flutterTongue?: boolean;
  harmonics?: boolean;
  portamento?: boolean;
  hasExplicitSwell?: boolean;
  tiedSegments?: TiedEventSegment[];
}

export interface AtomicEvent {
  pitch: PitchResult;
  duration: TemporalResult;
  startTime?: { numerator: number; denominator: number };
  rawToken?: string;
  trackId?: string;
  voiceId?: string;
  measureNumber?: number;
  clipId?: string;
  sceneIndex?: number;
  style?: string;
  patch?: string;
  env?: Record<string, string>;
  line?: number;
  col?: number;
  sourceStartOffset?: number;
  sourceEndOffset?: number;
  physics?: EventPhysics;
  astNodeId?: string;
  velocity?: number;
  pitches?: number[];
  noteNames?: string[];
  frequencies?: number[];
  ratchet?: {
    count: number;
    curve: 'flat' | 'up' | 'down';
  };
  swarmSpreadSemitones?: number | number[];
  vowelFormant?: {
    from: string;
    to: string;
    rateHz: number;
  };
  harmonicPlane?: string;
  rootlessVoicing?: boolean;
  wavefoldAmount?: number | number[];
  osmoseSqueeze?: number;
  voiceBend?: {
    voiceIndex: number;
    cents: number;
    startWindow?: number;
    endWindow?: number;
  };
  wowFlutter?: {
    wowCents: number;
    wowHz: number;
    flutterCents: number;
    flutterHz: number;
  };
  negativeHarmony?: boolean;
  krellEvents?: number;
  lpg?: {
    mode: 'both' | 'vca' | 'lp';
    decayMs: number;
  };
  metalizerAmount?: number;
  metalizerMod?: WindowedModulationSpec;
  bruteFactor?: number;
  cp3Drive?: number;
  binauralSpreadCents?: number;
  spinRateHz?: number;
  morphAmount?: number;
  morphMod?: WindowedModulationSpec;
  fullTouchMode?: 'at' | 'at_z' | 'pizz';
  aliasingAmount?: number;
  timbreAmount?: number;
  timbreMod?: WindowedModulationSpec;
  harmonicsAmount?: number;
  structureAmount?: number;
  dampingAmount?: number;
  positionAmount?: number;
  breathAmount?: number;
  jetAmount?: number;
  bowPressure?: number;
  bowPosition?: number;
  jawariAmount?: number;
  pdhalfAmount?: number;
  gbuzzAmount?: number;
  continuousSynth?: Record<string, any>;
  containerType?: 'measure' | 'flow' | 'timeline' | 'loop' | 'box' | 'scene' | 'clip';
  barArticulator?: 'divisio_minima' | 'divisio_maior' | 'divisio_finalis';
  anchorId?: string;
  startTimeChronoSec?: number;
  durationChronoSec?: number;
  fromMacro?: boolean;
}

export class ASTSerializer {
  private pitchEngine: PitchEngine;
  private temporalEngine: TemporalEngine;

  constructor() {
    this.pitchEngine = new PitchEngine();
    this.temporalEngine = new TemporalEngine();
  }

  public reset(): void {
    this.pitchEngine.reset(4);
    this.temporalEngine.reset();
  }

  public configureTuning(config: TuningConfiguration): void {
    this.pitchEngine.setTuningConfiguration(config);
  }

  private splitModifiers(raw: string): { core: string; modifiers: string[] } {
    const modifiers: string[] = [];
    let current = '';
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let inQuotes = false;
    let core: string | null = null;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '"' && raw[i - 1] !== '\\') {
        inQuotes = !inQuotes;
      }
      if (!inQuotes) {
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      }

      if (
        ch === '.' &&
        !inQuotes &&
        parenDepth === 0 &&
        braceDepth === 0 &&
        bracketDepth === 0
      ) {
        const nextChar = raw[i + 1] || '';
        const isDottedDuration =
          core === null &&
          current.includes(':') &&
          (nextChar === '' ||
            nextChar === '.' ||
            nextChar === '*' ||
            nextChar === '~' ||
            /\d/.test(nextChar));

        if (isDottedDuration) {
          current += ch;
          continue;
        }

        if (core === null) {
          core = current;
          current = '';
        } else if (current.length > 0) {
          modifiers.push(current);
          current = '';
        }
        continue;
      }

      current += ch;
    }

    if (core === null) {
      core = current;
    } else if (current.length > 0) {
      modifiers.push(current);
    }

    return { core, modifiers };
  }

  private parseWindowedOrCurveArg(
    inner: string,
    maxNormThreshold: number = 100
  ): { scalar: number; spec: WindowedModulationSpec } | null {
    const trimmed = inner.trim();
    const arrMatch = trimmed.match(/^\[([^\]]+)\](?:\s*,\s*([0-9.]+)\.\.([0-9.]+))?$/);
    if (arrMatch) {
      const vals = arrMatch[1]
        .split(',')
        .map((s) => parseFloat(s.replace(/%|hz|c|st|ms/gi, '').trim()))
        .filter((n) => !isNaN(n));
      if (vals.length === 0) return null;
      const startNorm = arrMatch[2] !== undefined ? Math.max(0, Math.min(1, parseFloat(arrMatch[2]))) : 0;
      const endNorm = arrMatch[3] !== undefined ? Math.max(startNorm, Math.min(1, parseFloat(arrMatch[3]))) : 1;
      const peak = Math.max(...vals.map((v) => Math.abs(v)));
      return {
        scalar: vals[vals.length - 1],
        spec: { peak, startNorm, endNorm, curve: vals },
      };
    }

    const parts = trimmed.split(',').map((s) => s.trim());
    const rawVal = parseFloat(parts[0].replace(/%|hz|c|st|ms/gi, ''));
    if (isNaN(rawVal)) return null;
    const val =
      !parts[0].includes('%') && maxNormThreshold === 100 && rawVal > 0 && rawVal <= 1
        ? rawVal * 100
        : rawVal;

    let startNorm = 0.0;
    let endNorm = 1.0;
    if (parts[1]) {
      const rangeMatch = parts[1].match(/^([0-9.]+)\.\.([0-9.]+)$/);
      if (rangeMatch) {
        startNorm = Math.max(0, Math.min(1, parseFloat(rangeMatch[1])));
        endNorm = Math.max(startNorm, Math.min(1, parseFloat(rangeMatch[2])));
      }
    }

    return {
      scalar: val,
      spec: { peak: val, startNorm, endNorm },
    };
  }

  public parseModifiersToPhysics(modifiers: string[], defaultVelocity: number = 80): EventPhysics | undefined {
    if (modifiers.length === 0) return undefined;

    const physics: EventPhysics = {
      modifiers: [...modifiers],
      velocity: defaultVelocity,
    };

    let explicitDynamicVel: number | null = null;

    for (const mod of modifiers) {
      if (!mod.includes('(')) {
        let handledBare = true;
        switch (mod) {
          case 'ppp':
            physics.velocity = 22;
            explicitDynamicVel = 22;
            break;
          case 'pp':
            physics.velocity = 40;
            explicitDynamicVel = 40;
            break;
          case 'p':
            physics.velocity = 60;
            explicitDynamicVel = 60;
            break;
          case 'mp':
            physics.velocity = 75;
            explicitDynamicVel = 75;
            break;
          case 'mf':
            physics.velocity = 90;
            explicitDynamicVel = 90;
            break;
          case 'f':
            physics.velocity = 105;
            explicitDynamicVel = 105;
            break;
          case 'ff':
            physics.velocity = 120;
            explicitDynamicVel = 120;
            break;
          case 'fff':
            physics.velocity = 127;
            explicitDynamicVel = 127;
            break;
          case 'fp':
          case 'sfp':
            physics.fp = true;
            physics.velocity = 118;
            physics.dynamicAccent = 'fp';
            physics.dynamicCurve = 'fp';
            explicitDynamicVel = 118;
            break;
          case 'sfz':
            physics.sfz = true;
            physics.velocity = 124;
            physics.dynamicAccent = 'sfz';
            physics.dynamicCurve = 'sfz';
            explicitDynamicVel = 124;
            break;
          case 'rfz':
            physics.rfz = true;
            physics.velocity = 118;
            physics.dynamicAccent = 'rfz';
            physics.dynamicCurve = 'rfz';
            explicitDynamicVel = 118;
            break;
          case 'subp':
          case 'sub_p':
            physics.subp = true;
            physics.velocity = 54;
            physics.dynamicAccent = 'subp';
            physics.dynamicCurve = 'subp';
            explicitDynamicVel = 54;
            break;
          case 'niente':
          case 'al_niente':
          case 'dal_niente':
            physics.niente = true;
            break;

          case 'stacc':
          case 'staccato':
          case 'marc':
          case 'marcato':
          case 'ten':
          case 'tenuto':
          case 'accent':
            physics.articulation = mod;
            break;
          case 'spicc':
          case 'spiccato':
            physics.articulation = 'spicc';
            if (!physics.bowTechnique) physics.bowTechnique = 'spicc';
            break;
          case 'slur':
          case 'legato':
            physics.articulation = mod;
            physics.legato = true;
            break;
          case 'pizz':
          case 'pizzicato':
            physics.articulation = 'pizz';
            physics.pizz = true;
            physics.bowTechnique = 'pizz';
            break;
          case 'arco':
            physics.articulation = 'arco';
            physics.pizz = false;
            physics.bowTechnique = 'arco';
            break;

          case 'sul_pont':
          case 'sul_ponticello':
            physics.bowTechnique = 'sul_pont';
            physics.playingTechnique = 'sul_pont';
            if (physics.bowPosition === undefined) physics.bowPosition = 92;
            break;
          case 'sul_tasto':
          case 'tasto':
          case 'flautando':
            physics.bowTechnique = 'sul_tasto';
            physics.playingTechnique = 'sul_tasto';
            if (physics.bowPosition === undefined) physics.bowPosition = 12;
            break;
          case 'col_legno':
          case 'col_legno_battuto':
          case 'col_legno_tratto':
            physics.bowTechnique = 'col_legno';
            physics.playingTechnique = 'col_legno';
            break;

          case 'con_sord':
          case 'con_sordino':
          case 'sordino':
            physics.mute = 'con_sord';
            break;
          case 'senza_sord':
          case 'senza_sordino':
            physics.mute = 'none';
            break;
          case 'straight_mute':
            physics.mute = 'straight_mute';
            break;
          case 'cup_mute':
            physics.mute = 'cup_mute';
            break;
          case 'harmon_mute':
            physics.mute = 'harmon_mute';
            break;
          case 'stopped':
          case 'gestopft':
            physics.mute = 'stopped';
            physics.playingTechnique = 'stopped';
            break;

          case 'vib':
          case 'vibrato':
            physics.vibrato = true;
            physics.vibratoMode = 'vib';
            break;
          case 'non_vib':
          case 'senza_vib':
          case 'nv':
            physics.vibrato = false;
            physics.vibratoMode = 'non_vib';
            break;

          case 'flutter':
          case 'flutter_tongue':
          case 'flz':
            physics.flutterTongue = true;
            physics.playingTechnique = 'flutter_tongue';
            break;
          case 'harmonics':
          case 'harmonic':
          case 'flageolet':
            physics.harmonics = true;
            physics.bowTechnique = 'harmonics';
            physics.playingTechnique = 'harmonics';
            break;
          case 'portamento':
          case 'port':
            physics.portamento = true;
            physics.playingTechnique = 'portamento';
            if (!physics.articulation) physics.articulation = 'portamento';
            physics.legato = true;
            break;

          case 'ped':
          case 'pedal':
            physics.pedal = true;
            break;
          case 'arp':
          case 'strum':
          case 'rolled':
            physics.arp = true;
            break;
          case 'fermata':
          case 'hold':
            physics.fermata = true;
            break;
          case 'tr':
          case 'trill':
            physics.trill = true;
            break;
          case 'mordent':
          case 'turn':
            physics.mordent = true;
            break;
          case 'roll':
            physics.roll = 8;
            physics.isRoll = true;
            physics.rollMode = 'unmeasured';
            physics.tremolo = true;
            break;
          case 'trem':
          case 'tremolo':
            physics.roll = 4;
            physics.isRoll = true;
            physics.rollMode = 'unmeasured';
            physics.tremolo = true;
            break;
          case 'cresc':
          case 'crescendo':
            physics.swell = 'crescendo';
            break;
          case 'dim':
          case 'diminuendo':
          case 'decresc':
          case 'decrescendo':
            physics.swell = 'diminuendo';
            break;

          case 'reverse':
            physics.reverse = true;
            break;
          case 'stretch':
            physics.stretch = true;
            break;
          case 'pick_one':
          case 'chance_group':
            physics.pickOne = true;
            break;
          case 'warble':
            physics.warbleDepth = 45;
            physics.warbleRateHz = 3.2;
            break;
          case 'tapestop':
          case 'pitch_dip':
            physics.pitchDipSt = -7;
            physics.mpe = { ...(physics.mpe || {}), bend: [0, 0, -7, 0] };
            break;
          case 'duck':
            physics.duckDepth = 0.78;
            break;
          case 'zap':
          case 'pluck':
            physics.pluckDecayMs = 18;
            physics.pluckSemitones = 18;
            break;
          case 'pre_swell':
          case 'reverse_swell':
            physics.preSwell = true;
            break;
          case 'open_voice':
          case 'drop2':
            physics.openVoice = true;
            break;
          case 'ratchet':
            physics.ratchet = { count: 2, curve: 'flat' };
            break;
          case 'swarm':
            physics.swarmSpreadSemitones = 1.8;
            break;
          case 'plane':
            physics.harmonicPlane = 'm9';
            break;
          case 'rootless':
            physics.rootlessVoicing = true;
            break;
          case 'fold':
            physics.wavefoldAmount = 65;
            break;
          case 'squeeze':
            physics.osmoseSqueeze = 85;
            break;
          case 'wow_flutter':
            physics.wowFlutter = { wowCents: 4.5, wowHz: 0.42, flutterCents: 2.5, flutterHz: 9.5 };
            break;
          case 'neg_harm':
          case 'negative_harmony':
            physics.negativeHarmony = true;
            break;
          case 'eoc_cycle':
          case 'krell':
            physics.krellEvents = 5;
            break;
          case 'lpg':
            physics.lpg = { mode: 'both', decayMs: 420 };
            break;
          case 'binaural':
            physics.binauralSpreadCents = 14;
            break;
          case 'degrade':
            physics.chance = 50;
            break;
          case 'episema':
            physics.episema = true;
            break;
          case 'mora':
            physics.mora = true;
            break;
          default:
            handledBare = false;
            break;
        }
        if (handledBare) continue;
      }

      if (mod.startsWith('roll(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).trim().toLowerCase();
        if (inner === '') {
          physics.roll = 8;
          physics.isRoll = true;
          physics.rollMode = 'unmeasured';
          physics.tremolo = true;
        } else if (inner.endsWith('hz')) {
          const hz = parseFloat(inner.slice(0, -2).trim());
          if (!isNaN(hz) && hz > 0) {
            physics.rollRateHz = Math.max(4, Math.min(24, hz));
            physics.roll = 8;
            physics.isRoll = true;
            physics.rollMode = 'hz';
            physics.tremolo = true;
          }
        } else {
          const count = parseInt(inner, 10);
          if (!isNaN(count) && count > 1) {
            const clamped = Math.min(32, count);
            physics.roll = clamped;
            physics.isRoll = true;
            physics.rollMode = 'measured';
            physics.rollExplicitCount = clamped;
          }
        }
      } else if ((mod.startsWith('chance(') || mod.startsWith('prob(')) && mod.endsWith(')')) {
        const inner = mod.slice(mod.indexOf('(') + 1, -1).trim();
        const isPercent = inner.endsWith('%');
        const rawVal = parseFloat(inner.replace('%', ''));
        if (!isNaN(rawVal)) {
          const normalized = !isPercent && rawVal > 0 && rawVal <= 1 ? rawVal * 100 : rawVal;
          physics.chance = Math.max(0, Math.min(100, Math.round(normalized)));
        }
      } else if (mod.startsWith('vel_range(') && mod.endsWith(')')) {
        const parts = mod
          .slice(10, -1)
          .split(',')
          .map((s) => parseFloat(s.trim()));
        if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          const low = Math.max(1, Math.min(127, Math.round(Math.min(parts[0], parts[1]))));
          const high = Math.max(1, Math.min(127, Math.round(Math.max(parts[0], parts[1]))));
          physics.velocityRange = [low, high];
          physics.velocity = Math.round((low + high) / 2);
          explicitDynamicVel = physics.velocity;
        }
      } else if (mod.startsWith('warp(') && mod.endsWith(')')) {
        const modeRaw = mod.slice(5, -1).trim().replace(/^"|"$/g, '').toLowerCase();
        if (
          modeRaw === 'beats' ||
          modeRaw === 'tones' ||
          modeRaw === 'texture' ||
          modeRaw === 'repitch' ||
          modeRaw === 'complex' ||
          modeRaw === 'complex_pro'
        ) {
          physics.warpMode = modeRaw;
          physics.stretch = true;
        }
      } else if ((mod.startsWith('transpose(') || mod.startsWith('pitch(')) && mod.endsWith(')')) {
        const inner = mod.slice(mod.indexOf('(') + 1, -1).replace(/st|semitones/gi, '').trim();
        const val = parseFloat(inner);
        if (!isNaN(val)) {
          physics.pitchShiftSt = Math.max(-48, Math.min(48, val));
        }
      } else if (mod.startsWith('formant(') && mod.endsWith(')')) {
        const inner = mod.slice(8, -1).replace('%', '').trim();
        const val = parseFloat(inner);
        if (!isNaN(val)) {
          physics.formant = Math.max(-100, Math.min(100, val));
        }
      } else if (mod.startsWith('expr(') && mod.endsWith(')')) {
        const innerRaw = mod.slice(5, -1).trim();
        const unwrapped =
          innerRaw.startsWith('[') && innerRaw.endsWith(']')
            ? innerRaw.slice(1, -1).trim()
            : innerRaw;
        const rawTokens = unwrapped
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const parsedTokens = rawTokens
          .map((tok) => {
            const isPercent = tok.endsWith('%');
            const num = parseFloat(tok.replace('%', '').trim());
            return { isPercent, num };
          })
          .filter((entry) => !isNaN(entry.num));
        if (parsedTokens.length > 0) {
          const anyPercent = parsedTokens.some((entry) => entry.isPercent);
          const allUnitFloat =
            !anyPercent && parsedTokens.every((entry) => entry.num >= 0 && entry.num <= 1);
          const scaled = parsedTokens.map((entry) => {
            const midiVal = entry.isPercent
              ? Math.round(entry.num * 1.27)
              : allUnitFloat
                ? Math.round(entry.num * 127)
                : Math.round(entry.num);
            return Math.max(0, Math.min(127, midiVal));
          });
          const startVal = scaled[0];
          const endVal = scaled[scaled.length - 1];
          physics.expression =
            scaled.length > 2
              ? { start: startVal, end: endVal, curve: scaled }
              : { start: startVal, end: endVal };
          if (!physics.dynamicCurve) physics.dynamicCurve = 'linear';
          if (!physics.automations) physics.automations = [];
          physics.automations.push({
            param: 'cc:11',
            controller: 11,
            values: scaled.length >= 2 ? scaled : [startVal, endVal],
            curve: 'linear',
          });
        }
      } else if ((mod.startsWith('portamento(') || mod.startsWith('port(')) && mod.endsWith(')')) {
        const inner = mod.slice(mod.indexOf('(') + 1, -1).trim();
        const val = parseFloat(inner);
        physics.portamento = true;
        physics.playingTechnique = 'portamento';
        if (!physics.articulation) physics.articulation = 'portamento';
        physics.legato = true;
        if (!isNaN(val) && val > 0) {
          const ms = inner.endsWith('s') && !inner.endsWith('ms') ? val * 1000 : val;
          physics.glideMs = Math.max(10, Math.min(2000, ms));
        }
      } else if (mod.startsWith('cc(') && mod.endsWith(')')) {
        const inner = mod.slice(3, -1).trim();
        const ccMatch = inner.match(/^(\d+)\s*,\s*\[([^\]]*)\](?:\s*,\s*"?([a-zA-Z0-9_-]+)"?)?$/);
        if (ccMatch) {
          const controller = parseInt(ccMatch[1], 10);
          const values = ccMatch[2]
            .split(',')
            .map((v) => parseFloat(v.trim()))
            .filter((v) => !isNaN(v));
          const curve = (ccMatch[3] || 'linear').toLowerCase();
          physics.cc = { controller, values, curve };
          if (!physics.automations) physics.automations = [];
          physics.automations.push({
            param: `cc:${controller}`,
            controller,
            values,
            curve,
          });
        }
      } else if (mod.startsWith('automate(') && mod.endsWith(')')) {
        const inner = mod.slice(9, -1).trim();
        const autoMatch = inner.match(/^"?([a-zA-Z0-9_.:-]+)"?\s*,\s*\[([^\]]*)\](?:\s*,\s*"?([a-zA-Z0-9_-]+)"?)?$/);
        if (autoMatch) {
          const param = autoMatch[1].trim();
          const values = autoMatch[2]
            .split(',')
            .map((v) => parseFloat(v.trim()))
            .filter((v) => !isNaN(v));
          const curve = (autoMatch[3] || 'linear').toLowerCase();
          if (!physics.automations) physics.automations = [];
          physics.automations.push({
            param,
            values,
            curve,
          });
        }
      } else if (
        (mod.startsWith('lyric(') || mod.startsWith('word(') || mod.startsWith('vox(')) &&
        mod.endsWith(')')
      ) {
        const inner = mod.slice(mod.indexOf('(') + 1, -1).trim().replace(/^["']|["']$/g, '');
        if (inner) {
          physics.lyric = inner;
        }
      } else if (mod.startsWith('mpe(') && mod.endsWith(')')) {
        const inner = mod.slice(4, -1).trim();
        const mpe: { bend?: number[]; slide?: number[]; pressure?: number[] } = {};
        const parseNumArray = (key: string): number[] | undefined => {
          const m = inner.match(new RegExp(`\\b${key}\\s*:\\s*\\[([^\\]]*)\\]`, 'i'));
          if (!m) return undefined;
          return m[1]
            .split(',')
            .map((s) => parseFloat(s.trim()))
            .filter((n) => !isNaN(n));
        };
        const bend = parseNumArray('bend');
        const slide = parseNumArray('slide');
        const pressure = parseNumArray('pressure');
        if (bend) mpe.bend = bend;
        if (slide) mpe.slide = slide;
        if (pressure) mpe.pressure = pressure;
        physics.mpe = mpe;
      } else if (mod.startsWith('vol(') && mod.endsWith(')')) {
        const val = parseFloat(mod.slice(4, -1));
        if (!isNaN(val)) {
          physics.velocity = Math.max(0, Math.min(127, Math.round(val)));
          explicitDynamicVel = physics.velocity;
        }
      } else if (
        (mod.startsWith('cresc(') || mod.startsWith('crescendo(')) &&
        mod.endsWith(')')
      ) {
        physics.swell = 'crescendo';
        const openIdx = mod.indexOf('(');
        const parts = mod
          .slice(openIdx + 1, -1)
          .split(',')
          .map((s) => parseFloat(s.trim()));
        if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          physics.startVelocity = Math.max(0, Math.min(127, Math.round(parts[0])));
          physics.endVelocity = Math.max(0, Math.min(127, Math.round(parts[1])));
          physics.velocity = Math.round((physics.startVelocity + physics.endVelocity) / 2);
          physics.hasExplicitSwell = true;
          if (physics.startVelocity === 0 || physics.endVelocity === 0) {
            physics.niente = true;
          }
        }
      } else if (
        (mod.startsWith('dim(') ||
          mod.startsWith('diminuendo(') ||
          mod.startsWith('decresc(') ||
          mod.startsWith('decrescendo(')) &&
        mod.endsWith(')')
      ) {
        physics.swell = 'diminuendo';
        const openIdx = mod.indexOf('(');
        const parts = mod
          .slice(openIdx + 1, -1)
          .split(',')
          .map((s) => parseFloat(s.trim()));
        if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          physics.startVelocity = Math.max(0, Math.min(127, Math.round(parts[0])));
          physics.endVelocity = Math.max(0, Math.min(127, Math.round(parts[1])));
          physics.velocity = Math.round((physics.startVelocity + physics.endVelocity) / 2);
          physics.hasExplicitSwell = true;
          if (physics.startVelocity === 0 || physics.endVelocity === 0) {
            physics.niente = true;
          }
        }
      } else if (mod.startsWith('pan(') && mod.endsWith(')')) {
        const val = parseFloat(mod.slice(4, -1));
        if (!isNaN(val)) physics.pan = Math.max(-1, Math.min(1, val));
      } else if (mod.startsWith('pull(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).replace(/ms|s|ticks/g, '');
        const val = parseFloat(inner);
        if (!isNaN(val)) physics.pullMs = val;
      } else if (mod.startsWith('push(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).replace(/ms|s|ticks/g, '');
        const val = parseFloat(inner);
        if (!isNaN(val)) physics.pushMs = val;
      } else if (mod.startsWith('glide(') && mod.endsWith(')')) {
        const inner = mod.slice(6, -1);
        const val = parseFloat(inner);
        if (!isNaN(val)) {
          physics.glideMs = inner.endsWith('s') && !inner.endsWith('ms') ? val * 1000 : val;
        }
      } else if (mod.startsWith('detune(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(7, -1), 100);
        if (parsed) {
          physics.detune = Math.max(0, Math.min(100, parsed.scalar));
          physics.detuneMod = parsed.spec;
        }
      } else if (mod.startsWith('detune_cents(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(13, -1), 1200);
        if (parsed) {
          physics.detuneCents = parsed.scalar;
          physics.detuneCentsMod = parsed.spec;
        }
      } else if (mod.startsWith('cutoff(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(7, -1), 16000);
        if (parsed) {
          physics.cutoff = Math.max(60, Math.min(16000, parsed.scalar));
          physics.cutoffMod = parsed.spec;
        }
      } else if (mod.startsWith('res(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(4, -1));
        if (!isNaN(v)) physics.resonance = Math.max(0.5, Math.min(18, v));
      } else if (mod.startsWith('filter(') && mod.endsWith(')')) {
        const inner = mod.slice(7, -1).trim();
        if (inner.startsWith('[')) {
          const parsed = this.parseWindowedOrCurveArg(inner, 16000);
          if (parsed) {
            physics.cutoff = Math.max(60, Math.min(16000, parsed.scalar));
            physics.cutoffMod = parsed.spec;
          }
        } else {
          const parts = inner.split(',').map((s) => parseFloat(s.replace(/hz/gi, '').trim()));
          if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            const c0 = Math.max(60, Math.min(16000, parts[0]));
            const c1 = Math.max(60, Math.min(16000, parts[1]));
            physics.filterSweep = [c0, c1];
            physics.cutoff = Math.round((c0 + c1) / 2);
            physics.cutoffMod = { peak: Math.max(c0, c1), startNorm: 0, endNorm: 1, curve: [c0, c1] };
          } else if (parts.length === 1 && !isNaN(parts[0])) {
            physics.cutoff = Math.max(60, Math.min(16000, parts[0]));
          }
        }
      } else if (mod.startsWith('flutter(') && mod.endsWith(')')) {
        const inner = mod.slice(8, -1).trim();
        const parsed = this.parseWindowedOrCurveArg(inner, 32);
        if (parsed) {
          physics.flutterRateHz = Math.max(1, Math.min(32, parsed.scalar));
          physics.flutterDepth = 0.65;
          if (!inner.startsWith('[')) {
            const parts = inner.split(',').map((s) => s.trim());
            if (parts[1] && !parts[1].includes('..')) {
              const depthRaw = parseFloat(parts[1].replace('%', ''));
              if (!isNaN(depthRaw)) {
                physics.flutterDepth = Math.max(
                  0,
                  Math.min(1, depthRaw > 1 ? depthRaw / 100 : depthRaw)
                );
              }
            }
          }
          if (parsed.spec.curve) physics.flutterCurve = parsed.spec.curve;
        }
        physics.flutterTongue = true;
        physics.playingTechnique = 'flutter_tongue';
      } else if (mod.startsWith('warble(') && mod.endsWith(')')) {
        const parts = mod.slice(7, -1).split(',').map((s) => parseFloat(s.replace(/%|hz/gi, '').trim()));
        if (!isNaN(parts[0])) physics.warbleDepth = Math.max(0, Math.min(100, parts[0]));
        if (parts[1] !== undefined && !isNaN(parts[1])) physics.warbleRateHz = Math.max(0.2, Math.min(16, parts[1]));
      } else if ((mod.startsWith('pitch_dip(') || mod.startsWith('tapestop(')) && mod.endsWith(')')) {
        const inner = mod.slice(mod.indexOf('(') + 1, -1).replace(/st/gi, '');
        const val = parseFloat(inner);
        if (!isNaN(val)) {
          const dip = val > 0 ? -val : val;
          physics.pitchDipSt = Math.max(-24, Math.min(24, dip));
          physics.mpe = { ...(physics.mpe || {}), bend: [0, 0, physics.pitchDipSt, 0] };
        }
      } else if (mod.startsWith('stack(') && mod.endsWith(')')) {
        const mode = mod.slice(6, -1).replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (mode === 'octaves' || mode === 'fifths' || mode === 'seventh' || mode === 'super') {
          physics.stackMode = mode;
        }
      } else if (mod.startsWith('noise(') && mod.endsWith(')')) {
        const parts = mod.slice(6, -1).split(',').map((s) => s.trim());
        const lvl = parseFloat(parts[0].replace('%', ''));
        if (!isNaN(lvl)) {
          physics.noiseLevel = lvl > 1 ? lvl / 100 : Math.max(0, Math.min(1, lvl));
        }
        const colorArg = parts.find((p) => /^(?:"|')?(white|pink|breath)(?:"|')?$/i.test(p));
        if (colorArg) {
          physics.noiseColor = colorArg.replace(/["']/g, '').toLowerCase() as 'white' | 'pink' | 'breath';
        }
        const rangeArg = parts.find((p) => /^[0-9.]+\.\.[0-9.]+$/.test(p));
        if (rangeArg) {
          const [sN, eN] = rangeArg.split('..').map(Number);
          physics.noiseMod = { peak: physics.noiseLevel ?? 0.3, startNorm: sN, endNorm: eN };
        }
      } else if (mod.startsWith('sync(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(5, -1), 16);
        if (parsed) {
          physics.syncRatio = Math.max(1, Math.min(16, parsed.scalar));
          if (parsed.spec.curve && parsed.spec.curve.length >= 2) {
            physics.syncSweep = [parsed.spec.curve[0], parsed.spec.curve[parsed.spec.curve.length - 1]];
          }
        }
      } else if (mod.startsWith('fm(') && mod.endsWith(')')) {
        const parts = mod.slice(3, -1).split(',').map((s) => parseFloat(s.replace('%', '').trim()));
        if (!isNaN(parts[0])) physics.fmAmount = parts[0] > 1 ? parts[0] / 100 : parts[0];
        if (parts[1] !== undefined && !isNaN(parts[1])) physics.fmRatio = Math.max(0.25, Math.min(16, parts[1]));
      } else if (mod.startsWith('ring(') && mod.endsWith(')')) {
        const parts = mod.slice(5, -1).split(',').map((s) => parseFloat(s.replace(/%|hz/gi, '').trim()));
        if (!isNaN(parts[0])) physics.ringAmount = parts[0] > 1 ? parts[0] / 100 : parts[0];
        if (parts[1] !== undefined && !isNaN(parts[1])) physics.ringFreqHz = Math.max(20, Math.min(4000, parts[1]));
      } else if (mod.startsWith('pwm(') && mod.endsWith(')')) {
        const parts = mod.slice(4, -1).split(',').map((s) => parseFloat(s.replace(/%|hz/gi, '').trim()));
        if (!isNaN(parts[0])) physics.pwmDuty = Math.max(0.05, Math.min(0.95, parts[0] > 1 ? parts[0] / 100 : parts[0]));
        if (parts[1] !== undefined && !isNaN(parts[1])) physics.pwmRateHz = Math.max(0.1, Math.min(16, parts[1]));
      } else if (mod.startsWith('warp_wave(') && mod.endsWith(')')) {
        const parts = mod.slice(10, -1).split(',').map((s) => s.trim());
        const m = parts[0].replace(/["']/g, '').toLowerCase();
        if (m === 'bend' || m === 'mirror' || m === 'quantize') physics.waveWarpMode = m;
        if (parts[1]) {
          const amt = parseFloat(parts[1].replace('%', ''));
          if (!isNaN(amt)) physics.waveWarpAmount = amt > 1 ? amt / 100 : amt;
        }
      } else if (mod.startsWith('keytrack(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace('%', ''));
        if (!isNaN(v)) physics.keytrack = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('comb(') && mod.endsWith(')')) {
        const parts = mod.slice(5, -1).split(',').map((s) => parseFloat(s.replace(/hz|%/gi, '').trim()));
        if (!isNaN(parts[0])) physics.combFreqHz = Math.max(60, Math.min(4000, parts[0]));
        if (parts[1] !== undefined && !isNaN(parts[1])) {
          physics.combFeedback = Math.max(0.1, Math.min(0.92, parts[1] > 1 ? parts[1] / 100 : parts[1]));
        }
      } else if (mod.startsWith('duck(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(5, -1).replace('%', ''));
        if (!isNaN(v)) physics.duckDepth = Math.max(0, Math.min(1, v > 1 ? v / 100 : v));
      } else if (mod.startsWith('gate(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).replace(/[\[\]]/g, '');
        const steps = inner.split(/[\s,]+/).map(Number).filter((n) => !isNaN(n));
        if (steps.length > 0) physics.tranceGate = steps;
      } else if (mod.startsWith('pluck(') && mod.endsWith(')')) {
        const parts = mod.slice(6, -1).split(',').map((s) => parseFloat(s.replace(/ms|st/gi, '').trim()));
        physics.pluckDecayMs = !isNaN(parts[0]) ? Math.max(4, Math.min(120, parts[0])) : 22;
        physics.pluckSemitones = parts[1] !== undefined && !isNaN(parts[1]) ? parts[1] : 12;
      } else if (mod.startsWith('haas(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(5, -1).replace(/ms/gi, ''));
        if (!isNaN(v)) physics.haasDelayMs = Math.max(0.5, Math.min(35, v));
      } else if (mod.startsWith('width(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(6, -1), 200);
        if (parsed) {
          physics.stereoWidth = Math.max(0, Math.min(200, parsed.scalar));
          if (parsed.spec.curve) physics.widthCurve = parsed.spec.curve;
        }
      } else if (mod.startsWith('analog_slop(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(12, -1).replace('%', ''));
        if (!isNaN(v)) physics.analogSlop = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('air(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(4, -1).replace('%', ''));
        if (!isNaN(v)) physics.airSheen = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('drive(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(6, -1), 100);
        if (parsed) physics.driveMod = parsed.spec;
      } else if (mod.startsWith('ott(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(4, -1).replace('%', ''));
        if (!isNaN(v)) physics.ottAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('reverb_throw(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(13, -1), 100);
        if (parsed) physics.reverbThrow = parsed.spec;
      } else if (mod.startsWith('echo_throw(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(11, -1), 100);
        if (parsed) physics.echoThrow = parsed.spec;
      } else if (mod.startsWith('slice(') && mod.endsWith(')')) {
        const val = parseInt(mod.slice(6, -1), 10);
        if (!isNaN(val)) physics.slice = val;
      } else if (mod.startsWith('fx(') && mod.endsWith(')')) {
        const inner = mod.slice(3, -1);
        const commaIdx = inner.indexOf(',');
        const fxType = (commaIdx !== -1 ? inner.slice(0, commaIdx) : inner).trim().replace(/^"|"$/g, '');
        const params: Record<string, any> = {};
        const dictMatch = inner.match(/@\{([^}]*)\}/);
        if (dictMatch) {
          dictMatch[1].split(',').forEach((pair) => {
            const [k, v] = pair.split(':').map((s) => s.trim());
            if (k && v !== undefined) {
              const cleanV = v.replace(/^"|"$/g, '');
              params[k] = !isNaN(Number(cleanV)) ? Number(cleanV) : cleanV;
            }
          });
        }
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: fxType, params });
      } else if (mod.startsWith('ratchet(') && mod.endsWith(')')) {
        const parts = mod.slice(8, -1).split(',').map((s) => s.trim());
        const rawCount = parseInt(parts[0].replace(/x/gi, ''), 10);
        const count = !isNaN(rawCount) && rawCount >= 1 ? Math.min(32, rawCount) : 2;
        const rawCurve = (parts[1] || 'flat').replace(/["']/g, '').toLowerCase();
        const curve: 'flat' | 'up' | 'down' =
          rawCurve === 'up' || rawCurve === 'cresc' || rawCurve === '/'
            ? 'up'
            : rawCurve === 'down' || rawCurve === 'dim' || rawCurve === 'decresc' || rawCurve === '\\'
              ? 'down'
              : 'flat';
        physics.ratchet = { count, curve };
      } else if (mod.startsWith('swarm(') && mod.endsWith(')')) {
        const inner = mod.slice(6, -1).trim();
        const parsed = this.parseWindowedOrCurveArg(inner, 12);
        if (parsed) {
          if (parsed.spec.curve && parsed.spec.curve.length > 0) {
            physics.swarmSpreadSemitones = parsed.spec.curve;
          } else {
            physics.swarmSpreadSemitones = Math.max(0, Math.min(12, parsed.scalar));
          }
          physics.swarmMod = parsed.spec;
        }
      } else if (mod.startsWith('vowel(') && mod.endsWith(')')) {
        const parts = mod.slice(6, -1).split(',').map((s) => s.trim());
        const from = (parts[0] || 'oh').replace(/["']/g, '').toLowerCase();
        const to = (parts[1] || from || 'ooh').replace(/["']/g, '').toLowerCase();
        const rateRaw = parts[2] ? parseFloat(parts[2].replace(/hz/gi, '').trim()) : 0.2;
        const rateHz = !isNaN(rateRaw) && rateRaw > 0 ? Math.max(0.02, Math.min(20, rateRaw)) : 0.2;
        physics.vowelFormant = { from, to, rateHz };
      } else if (mod.startsWith('plane(') && mod.endsWith(')')) {
        const chordType = mod.slice(6, -1).replace(/["']/g, '').trim().toLowerCase() || 'm9';
        physics.harmonicPlane = chordType;
      } else if (mod.startsWith('fold(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).trim();
        const parsed = this.parseWindowedOrCurveArg(inner, 100);
        if (parsed) {
          if (parsed.spec.curve && parsed.spec.curve.length > 0) {
            physics.wavefoldAmount = parsed.spec.curve;
          } else {
            physics.wavefoldAmount = Math.max(0, Math.min(100, parsed.scalar));
          }
          physics.wavefoldMod = parsed.spec;
        }
      } else if (mod.startsWith('squeeze(') && mod.endsWith(')')) {
        const parts = mod
          .slice(8, -1)
          .split(',')
          .map((s) => parseFloat(s.replace('%', '').trim()))
          .filter((n) => !isNaN(n));
        if (parts.length > 0) {
          const rawVal = parts[parts.length - 1];
          const val = !mod.includes('%') && rawVal > 0 && rawVal <= 1 ? rawVal * 100 : rawVal;
          physics.osmoseSqueeze = Math.max(0, Math.min(100, val));
        } else {
          physics.osmoseSqueeze = 85;
        }
      } else if (mod.startsWith('bend_voice(') && mod.endsWith(')')) {
        const parts = mod.slice(11, -1).split(',').map((s) => s.trim());
        const voiceIndex = Math.max(0, parseInt(parts[0] || '0', 10) || 0);
        const cents = parseFloat((parts[1] || '0').replace(/c|cents/gi, '').trim()) || 0;
        let startWindow: number | undefined;
        let endWindow: number | undefined;
        if (parts[2]) {
          const rangeMatch = parts[2].match(/^([0-9.]+)\.\.([0-9.]+)$/);
          if (rangeMatch) {
            startWindow = Math.max(0, Math.min(1, parseFloat(rangeMatch[1])));
            endWindow = Math.max(startWindow, Math.min(1, parseFloat(rangeMatch[2])));
          }
        }
        physics.voiceBend = { voiceIndex, cents, startWindow, endWindow };
      } else if (mod.startsWith('wow_flutter(') && mod.endsWith(')')) {
        const parts = mod
          .slice(12, -1)
          .split(',')
          .map((s) => parseFloat(s.replace(/c|cents|hz|%/gi, '').trim()));
        const wowCents = !isNaN(parts[0]) ? Math.max(0, Math.min(50, parts[0])) : 4.5;
        const wowHz = !isNaN(parts[1]) ? Math.max(0.05, Math.min(4, parts[1])) : 0.42;
        const flutterCents = !isNaN(parts[2]) ? Math.max(0, Math.min(30, parts[2])) : 2.5;
        const flutterHz = !isNaN(parts[3]) ? Math.max(4, Math.min(25, parts[3])) : 9.5;
        physics.wowFlutter = { wowCents, wowHz, flutterCents, flutterHz };
      } else if (
        (mod.startsWith('eoc_cycle(') || mod.startsWith('krell(')) &&
        mod.endsWith(')')
      ) {
        const prefixLen = mod.startsWith('eoc_cycle(') ? 10 : 6;
        const innerArgs = mod.slice(prefixLen, -1).trim();
        const chronoEocMatch = innerArgs.match(
          /^([0-9]+(?:\.[0-9]+)?)(ms|s)(?:\s*,\s*([0-9]+(?:\.[0-9]+)?)%?)?$/i
        );
        if (chronoEocMatch) {
          const rawVal = parseFloat(chronoEocMatch[1]);
          const unit = chronoEocMatch[2].toLowerCase();
          const periodMs = unit === 's' ? rawVal * 1000 : rawVal;
          const jitter = chronoEocMatch[3] !== undefined ? parseFloat(chronoEocMatch[3]) : 15;
          physics.eocCycleMs = Math.max(40, Math.min(10000, periodMs));
          physics.eocJitterPct = Math.max(0, Math.min(80, Number.isFinite(jitter) ? jitter : 15));
          physics.krellEvents = Math.max(2, Math.min(16, Math.round(2000 / physics.eocCycleMs)));
        } else {
          const count = parseInt(innerArgs, 10);
          physics.krellEvents = !isNaN(count) && count >= 2 ? Math.min(16, count) : 5;
        }
      } else if (mod.startsWith('lpg(') && mod.endsWith(')')) {
        const parts = mod.slice(4, -1).split(',').map((s) => s.trim());
        const rawMode = (parts[0] || 'both').replace(/["']/g, '').toLowerCase();
        const mode: 'both' | 'vca' | 'lp' =
          rawMode === 'vca' ? 'vca' : rawMode === 'lp' || rawMode === 'filter' ? 'lp' : 'both';
        const decayRaw = parts[1] ? parseFloat(parts[1].replace(/ms|s/gi, '')) : 420;
        const decayMs =
          !isNaN(decayRaw) && decayRaw > 0
            ? parts[1]?.endsWith('s') && !parts[1]?.endsWith('ms')
              ? decayRaw * 1000
              : decayRaw
            : 420;
        physics.lpg = { mode, decayMs: Math.max(30, Math.min(4000, decayMs)) };
      } else if (
        (mod.startsWith('tri_fold(') || mod.startsWith('metalizer(')) &&
        mod.endsWith(')')
      ) {
        const prefixLen = mod.startsWith('tri_fold(') ? 9 : 10;
        const parsed = this.parseWindowedOrCurveArg(mod.slice(prefixLen, -1), 100);
        if (parsed) {
          physics.metalizerAmount = Math.max(0, Math.min(100, parsed.scalar));
          physics.metalizerMod = parsed.spec;
        }
      } else if (
        (mod.startsWith('steiner_drive(') || mod.startsWith('brute_factor(')) &&
        mod.endsWith(')')
      ) {
        const prefixLen = mod.startsWith('steiner_drive(') ? 14 : 13;
        const v = parseFloat(mod.slice(prefixLen, -1).replace('%', ''));
        if (!isNaN(v)) physics.bruteFactor = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (
        (mod.startsWith('discrete_drive(') || mod.startsWith('cp3_drive(')) &&
        mod.endsWith(')')
      ) {
        const prefixLen = mod.startsWith('discrete_drive(') ? 15 : 10;
        const v = parseFloat(mod.slice(prefixLen, -1).replace('%', ''));
        if (!isNaN(v)) physics.cp3Drive = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('binaural(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace(/c|cents/gi, ''));
        if (!isNaN(v)) physics.binauralSpreadCents = Math.max(0, Math.min(100, v));
      } else if (mod.startsWith('spin(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(5, -1).replace(/hz/gi, ''));
        if (!isNaN(v)) physics.spinRateHz = Math.max(0.05, Math.min(20, v));
      } else if (mod.startsWith('morph(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(6, -1), 100);
        if (parsed) {
          physics.morphAmount = Math.max(0, Math.min(100, parsed.scalar));
          physics.morphMod = parsed.spec;
        }
      } else if (
        (mod.startsWith('touch_travel(') || mod.startsWith('fulltouch(')) &&
        mod.endsWith(')')
      ) {
        const prefixLen = mod.startsWith('touch_travel(') ? 13 : 10;
        const m = mod.slice(prefixLen, -1).replace(/["']/g, '').trim().toLowerCase();
        physics.fullTouchMode = m === 'pizz' ? 'pizz' : m === 'at_z' ? 'at_z' : 'at';
      } else if (mod.startsWith('aliasing(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace('%', ''));
        if (!isNaN(v)) physics.aliasingAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('timbre(') && mod.endsWith(')')) {
        const parsed = this.parseWindowedOrCurveArg(mod.slice(7, -1), 100);
        if (parsed) {
          physics.timbreAmount = Math.max(0, Math.min(100, parsed.scalar));
          physics.timbreMod = parsed.spec;
        }
      } else if (mod.startsWith('harmonics(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(10, -1).replace('%', ''));
        if (!isNaN(v)) physics.harmonicsAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('structure(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(10, -1).replace('%', ''));
        if (!isNaN(v)) physics.structureAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('damping(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(8, -1).replace('%', ''));
        if (!isNaN(v)) physics.dampingAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('position(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace('%', ''));
        if (!isNaN(v)) physics.positionAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('breath(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(7, -1).replace('%', ''));
        if (!isNaN(v)) physics.breathAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('jet(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(4, -1).replace('%', ''));
        if (!isNaN(v)) physics.jetAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('bow(') && mod.endsWith(')')) {
        const parts = mod.slice(4, -1).split(',').map((s) => parseFloat(s.replace('%', '').trim()));
        if (!isNaN(parts[0])) {
          physics.bowPressure = Math.max(0, Math.min(100, parts[0] <= 1 ? parts[0] * 100 : parts[0]));
        }
        if (parts[1] !== undefined && !isNaN(parts[1])) {
          physics.bowPosition = Math.max(0, Math.min(100, parts[1] <= 1 ? parts[1] * 100 : parts[1]));
        }
      } else if (mod.startsWith('jawari(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(7, -1).replace('%', ''));
        if (!isNaN(v)) physics.jawariAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('pdhalf(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(7, -1).replace('%', ''));
        if (!isNaN(v)) physics.pdhalfAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('gbuzz(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(6, -1).replace('%', ''));
        if (!isNaN(v)) physics.gbuzzAmount = Math.max(0, Math.min(100, v <= 1 ? v * 100 : v));
      } else if (mod.startsWith('fof(') && mod.endsWith(')')) {
        const v = mod.slice(4, -1).trim().replace(/^["']|["']$/g, '').toLowerCase();
        if (v) {
          physics.lyric = v;
          physics.vowelFormant = { from: v, to: v, rateHz: 0.25 };
        }
      } else if (mod.startsWith('ply(') && mod.endsWith(')')) {
        const count = parseInt(mod.slice(4, -1).replace(/x/gi, '').trim(), 10);
        if (!isNaN(count) && count >= 1) {
          physics.ratchet = { count: Math.min(32, count), curve: 'flat' };
        }
      } else if (mod.startsWith('degrade(') && mod.endsWith(')')) {
        const dropPct = parseFloat(mod.slice(8, -1).replace('%', '').trim());
        if (!isNaN(dropPct)) {
          const normDrop = dropPct <= 1 ? dropPct * 100 : dropPct;
          physics.chance = Math.max(0, Math.min(100, 100 - normDrop));
        }
      } else if (mod.startsWith('galactic(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace('%', ''));
        const mix = !isNaN(v) ? (v > 1 ? v / 100 : v) : 0.45;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'aw_galactic', params: { replace: 0.72, detune: 0.35, bigness: 0.85, mix } });
      } else if (mod.startsWith('dattorro(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(9, -1).replace('%', ''));
        const mix = !isNaN(v) ? (v > 1 ? v / 100 : v) : 0.38;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'dattorro_plate', params: { decay: 0.84, damping: 0.3, mix } });
      } else if (mod.startsWith('paulstretch(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(12, -1).replace(/x/gi, ''));
        const stretch = !isNaN(v) ? Math.max(1, Math.min(16, v)) : 4.0;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'paulstretch', params: { stretch, window_ms: 120, mix: 0.85 } });
      } else if (mod.startsWith('totape(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(7, -1).replace('%', ''));
        const slam = !isNaN(v) ? (v > 1 ? v / 100 : v) : 0.5;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'aw_totape6', params: { slam, head_bump: 0.45, flutter: 0.2, mix: 1.0 } });
      } else if (mod.startsWith('fdn_reverb(') && mod.endsWith(')')) {
        const v = parseFloat(mod.slice(11, -1).replace('%', ''));
        const mix = !isNaN(v) ? (v > 1 ? v / 100 : v) : 0.4;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'signalsmith_reverb', params: { decay: 3.8, damp_hz: 5200, mix } });
      } else if (
        (mod.startsWith('rlpf(') || mod.startsWith('dfm1(') || mod.startsWith('moog_ff(')) &&
        mod.endsWith(')')
      ) {
        const openIdx = mod.indexOf('(');
        const modName = mod.slice(0, openIdx);
        const parts = mod
          .slice(openIdx + 1, -1)
          .split(',')
          .map((s) => parseFloat(s.trim().replace(/hz/gi, '')));
        if (!isNaN(parts[0]) && parts[0] > 0) {
          physics.cutoff = Math.max(40, Math.min(18000, parts[0]));
        }
        if (parts[1] !== undefined && !isNaN(parts[1])) {
          physics.resonance = Math.max(0.3, Math.min(18, parts[1]));
        }
        if (modName === 'dfm1') {
          physics.drive = Math.max(physics.drive ?? 0, 58);
          physics.steinerDrive = Math.max(physics.steinerDrive ?? 0, 55);
          physics.bruteFactor = Math.max(physics.bruteFactor ?? 0, 55);
        } else if (modName === 'moog_ff') {
          physics.discreteDrive = Math.max(physics.discreteDrive ?? 0, 48);
          physics.cp3Drive = Math.max(physics.cp3Drive ?? 0, 48);
        }
      } else if (mod.startsWith('klank(') && mod.endsWith(')')) {
        const parts = mod
          .slice(6, -1)
          .split(',')
          .map((s) => s.trim());
        const numVal = parseFloat((parts[1] ?? parts[0] ?? '75').replace('%', ''));
        if (!isNaN(numVal)) {
          const norm = Math.max(0, Math.min(100, numVal <= 1 ? numVal * 100 : numVal));
          physics.damping = norm;
          physics.dampingAmount = norm;
          physics.structure = Math.max(physics.structure ?? 0, 62);
          physics.structureAmount = Math.max(physics.structureAmount ?? 0, 62);
        }
      } else if (mod.startsWith('loop(') && mod.endsWith(')')) {
        const inner = mod.slice(5, -1).trim();
        const m = inner.match(/^([0-9]+(?:\.[0-9]+)?)(ms|s|m)?$/i);
        if (m) {
          const v = parseFloat(m[1]);
          const u = (m[2] || 's').toLowerCase();
          const loopSec = u === 'ms' ? v / 1000 : u === 'm' ? v * 60 : v;
          if (Number.isFinite(loopSec) && loopSec > 0) {
            physics.automationLoopSeconds = loopSec;
            if (physics.automations && physics.automations.length > 0) {
              physics.automations[physics.automations.length - 1].loopSeconds = loopSec;
            }
          }
        }
      } else if (mod.startsWith('disperser(') && mod.endsWith(')')) {
        const parts = mod
          .slice(10, -1)
          .split(',')
          .map((s) => parseFloat(s.trim().replace(/hz|%/gi, '')));
        const freq = !isNaN(parts[0]) ? Math.max(40, Math.min(8000, parts[0])) : 210;
        const pinch = parts[1] !== undefined && !isNaN(parts[1]) ? Math.max(0.25, Math.min(4.0, parts[1])) : 0.78;
        const stages = parts[2] !== undefined && !isNaN(parts[2]) ? Math.max(4, Math.min(32, Math.round(parts[2]))) : 12;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'disperser', params: { freq, pinch, stages, mix: 0.9 } });
      } else if (
        (mod.startsWith('freq_shift(') || mod.startsWith('freq_shifter(')) &&
        mod.endsWith(')')
      ) {
        const openIdx = mod.indexOf('(');
        const parts = mod
          .slice(openIdx + 1, -1)
          .split(',')
          .map((s) => parseFloat(s.trim().replace(/hz|%/gi, '')));
        const shift_hz = !isNaN(parts[0]) ? Math.max(-2000, Math.min(2000, parts[0])) : 24;
        const mix =
          parts[1] !== undefined && !isNaN(parts[1])
            ? parts[1] > 1
              ? parts[1] / 100
              : parts[1]
            : 0.55;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'freq_shifter', params: { shift_hz, mix } });
      } else if (
        (mod.startsWith('chord_res(') || mod.startsWith('chord_resonator(')) &&
        mod.endsWith(')')
      ) {
        const openIdx = mod.indexOf('(');
        const inner = mod.slice(openIdx + 1, -1).trim();
        let notesStr = 'f3,ab3,c4,eb4,g4,c5';
        let restArgs = inner;
        const bracketMatch = inner.match(/^\[([^\]]+)\]\s*(?:,\s*(.*))?$/);
        if (bracketMatch) {
          notesStr = bracketMatch[1]
            .replace(/["']/g, '')
            .split(/[,\s]+/)
            .filter(Boolean)
            .join(',');
          restArgs = bracketMatch[2] || '';
        }
        const numParts = restArgs
          .split(',')
          .map((s) => parseFloat(s.trim().replace(/%/g, '')))
          .filter((n) => !isNaN(n));
        const feedback = numParts[0] !== undefined ? (numParts[0] > 1 ? numParts[0] / 100 : numParts[0]) : 0.84;
        const damp = numParts[1] !== undefined ? (numParts[1] > 1 ? numParts[1] / 100 : numParts[1]) : 0.28;
        if (!physics.fx) physics.fx = [];
        physics.fx.push({ type: 'chord_resonator', params: { notes: notesStr, feedback, damp, mix: 0.68 } });
      } else if (mod.startsWith('lr4_highpass(') && mod.endsWith(')')) {
        const hz = parseFloat(mod.slice(13, -1).replace(/hz/gi, '').trim());
        if (!physics.fx) physics.fx = [];
        physics.fx.push({
          type: 'lr4_crossover',
          params: { freq: !isNaN(hz) && hz > 0 ? hz : 100, mode: 'highpass' },
        });
      } else if (mod.startsWith('lr4_lowpass(') && mod.endsWith(')')) {
        const hz = parseFloat(mod.slice(12, -1).replace(/hz/gi, '').trim());
        if (!physics.fx) physics.fx = [];
        physics.fx.push({
          type: 'lr4_crossover',
          params: { freq: !isNaN(hz) && hz > 0 ? hz : 100, mode: 'lowpass' },
        });
      }
    }

    if (physics.swell === 'crescendo' && !physics.hasExplicitSwell) {
      if (physics.niente) {
        physics.startVelocity = 0;
        physics.endVelocity = explicitDynamicVel ?? 90;
        physics.dynamicCurve = 'niente_in';
      } else {
        const base = explicitDynamicVel ?? 45;
        physics.startVelocity = Math.max(20, Math.min(100, base));
        physics.endVelocity = Math.min(124, physics.startVelocity + 55);
        if (!physics.dynamicCurve) physics.dynamicCurve = 'exp_cresc';
      }
      physics.velocity = Math.round((physics.startVelocity + physics.endVelocity) / 2);
    } else if (physics.swell === 'diminuendo' && !physics.hasExplicitSwell) {
      if (physics.niente) {
        physics.startVelocity = explicitDynamicVel ?? 90;
        physics.endVelocity = 0;
        physics.dynamicCurve = 'niente_out';
      } else {
        const base = explicitDynamicVel ?? 110;
        physics.startVelocity = Math.max(50, Math.min(124, base));
        physics.endVelocity = Math.max(20, physics.startVelocity - 55);
        if (!physics.dynamicCurve) physics.dynamicCurve = 'log_dim';
      }
      physics.velocity = Math.round((physics.startVelocity + physics.endVelocity) / 2);
    } else if (physics.swell && physics.hasExplicitSwell) {
      if (physics.niente) {
        physics.dynamicCurve = physics.swell === 'crescendo' ? 'niente_in' : 'niente_out';
      } else if (!physics.dynamicCurve) {
        physics.dynamicCurve = physics.swell === 'crescendo' ? 'exp_cresc' : 'log_dim';
      }
    } else if (physics.niente && !physics.swell) {
      if (!physics.dynamicCurve) physics.dynamicCurve = 'niente_out';
      if (explicitDynamicVel === null) {
        physics.velocity = 0;
      }
    }

    return physics;
  }

  private mirrorPhysicsToTopLevelEvent(ev: AtomicEvent): AtomicEvent {
    const p = ev.physics;
    if (!p) return ev;
    if (p.velocity !== undefined) ev.velocity = p.velocity;
    if (p.ratchet) ev.ratchet = p.ratchet;
    let cs: Record<string, any> | undefined = ev.continuousSynth ? { ...ev.continuousSynth } : undefined;
    const setCs = (key: string, value: any) => {
      if (!cs) cs = {};
      cs[key] = value;
    };

    if (p.swarmSpreadSemitones !== undefined) {
      ev.swarmSpreadSemitones = p.swarmSpreadSemitones;
      setCs('swarmSpreadSemitones', p.swarmSpreadSemitones);
    }
    if (p.vowelFormant) {
      ev.vowelFormant = p.vowelFormant;
      setCs('vowelFormant', p.vowelFormant);
    }
    if (p.harmonicPlane) ev.harmonicPlane = p.harmonicPlane;
    if (p.rootlessVoicing) ev.rootlessVoicing = p.rootlessVoicing;
    if (p.wavefoldAmount !== undefined) {
      ev.wavefoldAmount = p.wavefoldAmount;
      setCs('wavefoldAmount', p.wavefoldAmount);
    }
    if (p.osmoseSqueeze !== undefined) {
      ev.osmoseSqueeze = p.osmoseSqueeze;
      setCs('osmoseSqueeze', p.osmoseSqueeze);
    }
    if (p.voiceBend) {
      ev.voiceBend = p.voiceBend;
      setCs('voiceBend', p.voiceBend);
    }
    if (p.wowFlutter) {
      ev.wowFlutter = p.wowFlutter;
      setCs('wowFlutter', p.wowFlutter);
    }
    if (p.negativeHarmony) {
      ev.negativeHarmony = true;
    }
    if (p.krellEvents !== undefined) {
      ev.krellEvents = p.krellEvents;
    }
    if (p.lpg) {
      ev.lpg = p.lpg;
      setCs('lpg', p.lpg);
    }
    if (p.metalizerAmount !== undefined) {
      ev.metalizerAmount = p.metalizerAmount;
      ev.metalizerMod = p.metalizerMod;
      setCs('metalizerAmount', p.metalizerAmount);
    }
    if (p.bruteFactor !== undefined) {
      ev.bruteFactor = p.bruteFactor;
      setCs('bruteFactor', p.bruteFactor);
    }
    if (p.cp3Drive !== undefined) {
      ev.cp3Drive = p.cp3Drive;
      setCs('cp3Drive', p.cp3Drive);
    }
    if (p.binauralSpreadCents !== undefined) {
      ev.binauralSpreadCents = p.binauralSpreadCents;
      setCs('binauralSpreadCents', p.binauralSpreadCents);
    }
    if (p.spinRateHz !== undefined) {
      ev.spinRateHz = p.spinRateHz;
      setCs('spinRateHz', p.spinRateHz);
    }
    if (p.morphAmount !== undefined) {
      ev.morphAmount = p.morphAmount;
      ev.morphMod = p.morphMod;
      setCs('morphAmount', p.morphAmount);
    }
    if (p.fullTouchMode !== undefined) {
      ev.fullTouchMode = p.fullTouchMode;
      setCs('fullTouchMode', p.fullTouchMode);
    }
    if (p.aliasingAmount !== undefined) {
      ev.aliasingAmount = p.aliasingAmount;
      setCs('aliasingAmount', p.aliasingAmount);
    }
    if (p.timbreAmount !== undefined) {
      ev.timbreAmount = p.timbreAmount;
      ev.timbreMod = p.timbreMod;
      setCs('timbreAmount', p.timbreAmount);
    }
    if (p.harmonicsAmount !== undefined) {
      ev.harmonicsAmount = p.harmonicsAmount;
      setCs('harmonicsAmount', p.harmonicsAmount);
    }
    if (p.structureAmount !== undefined) {
      ev.structureAmount = p.structureAmount;
      setCs('structureAmount', p.structureAmount);
    }
    if (p.dampingAmount !== undefined) {
      ev.dampingAmount = p.dampingAmount;
      setCs('dampingAmount', p.dampingAmount);
    }
    if (p.positionAmount !== undefined) {
      ev.positionAmount = p.positionAmount;
      setCs('positionAmount', p.positionAmount);
    }
    if (p.breathAmount !== undefined) {
      ev.breathAmount = p.breathAmount;
      setCs('breathAmount', p.breathAmount);
    }
    if (p.jetAmount !== undefined) {
      ev.jetAmount = p.jetAmount;
      setCs('jetAmount', p.jetAmount);
    }
    if (p.bowPressure !== undefined) {
      ev.bowPressure = p.bowPressure;
      ev.bowPosition = p.bowPosition;
      setCs('bowPressure', p.bowPressure);
      setCs('bowPosition', p.bowPosition);
    }
    if (p.jawariAmount !== undefined) {
      ev.jawariAmount = p.jawariAmount;
      setCs('jawariAmount', p.jawariAmount);
    }
    if (p.pdhalfAmount !== undefined) {
      ev.pdhalfAmount = p.pdhalfAmount;
      setCs('pdhalfAmount', p.pdhalfAmount);
    }
    if (p.gbuzzAmount !== undefined) {
      ev.gbuzzAmount = p.gbuzzAmount;
      setCs('gbuzzAmount', p.gbuzzAmount);
    }
    if (cs) ev.continuousSynth = cs;
    return ev;
  }

  public parseToken(token: string, style: string = 'standard'): AtomicEvent {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new Error('Invalid empty token');
    }

    if (trimmed.endsWith(':')) {
      throw new Error(`Invalid token format, missing duration: ${token}`);
    }

    const hasTrailingTie = trimmed.endsWith('~');
    const withoutTie = hasTrailingTie ? trimmed.slice(0, -1) : trimmed;

    const { core: rawCore, modifiers } = this.splitModifiers(withoutTie);
    const hasCoreTie = rawCore.endsWith('~');
    const core = hasCoreTie ? rawCore.slice(0, -1) : rawCore;
    const hasTie = hasTrailingTie || hasCoreTie;
    const colonIdx = core.indexOf(':');

    let pitchStr = core;
    let duration: TemporalResult;

    if (colonIdx !== -1) {
      pitchStr = core.slice(0, colonIdx);
      const durationRawStr = core.slice(colonIdx + 1);
      if (!durationRawStr) {
        throw new Error(`Invalid token format, missing duration: ${token}`);
      }
      duration = this.temporalEngine.parseDuration(':' + durationRawStr);
    } else {
      duration = this.temporalEngine.getLastDuration();
    }

    const pitch = this.pitchEngine.parsePitch(pitchStr, style);
    const physics = this.parseModifiersToPhysics(modifiers);

    if (physics && !duration.isGrace) {
      if (physics.mora) {
        duration = {
          ...duration,
          numerator: duration.numerator * 2,
          chronoSeconds: duration.chronoSeconds
            ? {
                numerator: duration.chronoSeconds.numerator * 2,
                denominator: duration.chronoSeconds.denominator,
              }
            : undefined,
        };
      } else if (physics.episema) {
        duration = {
          ...duration,
          numerator: duration.numerator * 27,
          denominator: duration.denominator * 20,
          chronoSeconds: duration.chronoSeconds
            ? {
                numerator: duration.chronoSeconds.numerator * 27,
                denominator: duration.chronoSeconds.denominator * 20,
              }
            : undefined,
        };
      }
    }

    const baseEv: AtomicEvent = physics ? { pitch, duration, physics } : { pitch, duration };
    if (duration.timebase === 'seconds' && duration.chronoSeconds) {
      baseEv.durationChronoSec =
        duration.chronoSeconds.numerator / Math.max(1, duration.chronoSeconds.denominator);
    }

    if (hasTie) {
      const mergedPhysics = baseEv.physics || { modifiers: [] };
      mergedPhysics.tie = true;
      baseEv.physics = mergedPhysics;
      return this.mirrorPhysicsToTopLevelEvent(baseEv);
    }

    return this.mirrorPhysicsToTopLevelEvent(baseEv);
  }
}
