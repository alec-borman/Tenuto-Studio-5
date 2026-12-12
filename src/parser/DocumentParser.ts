import { ASTSerializer, AtomicEvent, EventPhysics, WarpMode } from './ASTSerializer';
import { applyTemperamentAndMasterTune, parseKeyRootSemitone } from './PitchEngine';
import { TemporalResult, parseChronometricLiteralToSeconds } from './TemporalEngine';
import { AutomationLane, compileAutomationLanes } from '../audio/AutomationEngine';
import { ContinuousSynthEngine } from '../audio/synths/ContinuousSynthEngine';
import { playbackDiag } from '../audio/PlaybackDiagnostics';
import {
  normalizeMuteType,
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type MuteType,
  type OrchestralTier,
  type SeatingPreset,
} from '../audio/orchestra/types';

export type ScoreEvent = AtomicEvent;

const HARMONIC_PLANE_INTERVALS: Record<string, number[]> = {
  m9: [0, 3, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  dom9: [0, 4, 7, 10, 14],
  '9': [0, 4, 7, 10, 14],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  add9: [0, 4, 7, 14],
  madd9: [0, 3, 7, 14],
  sus4: [0, 5, 7, 10, 14],
  sus2: [0, 2, 7, 10, 14],
  quartal: [0, 5, 10, 15],
  quintal: [0, 7, 14],
  fifth: [0, 7],
  fourth: [0, 5],
};

const SEMITONE_SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function midiToSharpNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const degree = ((rounded % 12) + 12) % 12;
  return `${SEMITONE_SHARP_NAMES[degree]}${octave}`;
}

/**
 * Reflects a MIDI note across the Tonic–Dominant axis (R + 3.5 semitones)
 * so every interval maintains its exact gravitational pull toward the tonic
 * with inverted emotional polarity.
 */
export function reflectMidiNegativeHarmony(midi: number, rootKey: string = 'C'): number {
  const { rootSemitone } = parseKeyRootSemitone(rootKey);
  const octaveTonic = Math.floor((midi - rootSemitone) / 12) * 12 + rootSemitone;
  return Math.max(12, Math.min(108, 2 * octaveTonic + 7 - midi));
}

export interface FXChainItem {
  type: string;
  params: Record<string, any>;
}

export interface TrackDefinition {
  id: string;
  name: string;
  style: 'standard' | 'synth' | 'grid' | 'concrete' | 'tab' | 'simpler' | 'sampler' | 'return' | string;
  patch: string;
  volume: number;
  pan: number;
  fx: string[];
  fxChain?: FXChainItem[];
  isReturn?: boolean;
  groupId?: string;
  sends?: Record<string, number>;
  crossfadeAssign?: 'A' | 'B' | 'OFF';
  trackDelayMs?: number;
  groove?: string;
  macros?: Record<string, number>;
  env?: Record<string, string>;
  src?: string;
  map?: Record<string, any>;
  section?: string;
  seating?: SeatingPreset;
  soundfontTier?: OrchestralTier;
  tier?: OrchestralTier;
  sectionSize?: number;
  defaultMute?: MuteType;
  sf2Bank?: number;
  sf2Program?: number;
  voiceLimit?: number;
}

export interface FollowActionConfig {
  bars: number;
  actionA: 'next' | 'prev' | 'first' | 'last' | 'any' | 'other' | 'play_again' | 'stop' | 'none' | string;
  actionB: 'next' | 'prev' | 'first' | 'last' | 'any' | 'other' | 'play_again' | 'stop' | 'none' | string;
  chanceA: number;
  chanceB: number;
  linked: boolean;
}

export interface ClipDefinition {
  id: string;
  name: string;
  trackId: string;
  sceneIndex?: number;
  bars: number;
  loop: boolean;
  src?: string;
  warpMode?: WarpMode;
  pitchShiftSt?: number;
  gainDb?: number;
  followAction?: FollowActionConfig;
  events: AtomicEvent[];
}

export interface SceneDefinition {
  index: number;
  name: string;
  tempo?: number;
  time?: string;
  clipIds: string[];
}

export interface GroupDefinition {
  id: string;
  name: string;
  trackIds: string[];
  volume: number;
  pan: number;
  fx: string[];
  fxChain: FXChainItem[];
}

export interface LocatorDefinition {
  id: string;
  name: string;
  measureNumber: number;
  startWhole: number;
}

export interface GrooveDefinition {
  id: string;
  name: string;
  base: string;
  quantizePercent: number;
  timingPercent: number;
  randomPercent: number;
  velocityPercent: number;
}

export interface CueDefinition {
  id: string;
  name: string;
  measureNumber?: number;
  atSeconds?: number;
  atWhole?: number;
  anchorRef?: string;
}

export interface RubatoSegment {
  startWhole: number;
  endWhole: number;
  b0: number;
  b1: number;
}

export interface ScoreMeta {
  title: string;
  tempo: number;
  time: string;
  key?: string;
  scale?: string;
  scaleLock?: boolean;
  tuning?: string;
  temperament?: string;
  masterTune?: number;
  master_tune?: number;
  a4Hz?: number;
  quantizeLaunch?: string;
  crossfader?: number;
  sidechain: string | null;
  sidechainTap?: 'pre_fx' | 'post_fx' | 'post_mixer' | string;
  sidechainMode?: 'standard' | 'ghost_vca';
  autoPadVoices: boolean;
  tempoMap?: Array<{ startWhole: number; tempo: number }>;
  rubato?: RubatoSegment[];
  cues?: CueDefinition[];
  anchors?: Record<string, number>;
  seating?: SeatingPreset;
  soundfontTier?: OrchestralTier;
}

export interface CompilerDiagnostic {
  code: string;
  message: string;
  line: number;
  col: number;
  severity: 'error' | 'warning';
}

export interface CompiledScore {
  version: string;
  meta: ScoreMeta;
  defs: TrackDefinition[];
  groups?: GroupDefinition[];
  scenes?: SceneDefinition[];
  clips?: ClipDefinition[];
  locators?: LocatorDefinition[];
  grooves?: GrooveDefinition[];
  automationLanes?: AutomationLane[];
  events: AtomicEvent[];
  diagnostics: CompilerDiagnostic[];
}

export class DocumentParser {
  private static readonly FUSED_TOKEN_REGEX =
    /^([a-gA-G][#b]*[0-9]*:[0-9.]+(?:\.(?:ppp|pp|p|mp|mf|fff|ff|f|sfz|rfz|fp|sfp|subp|sub_p|al_niente|dal_niente|niente|staccato|stacc|spiccato|spicc|tenuto|ten|marcato|marc|accent|legato|slur|pizzicato|pizz|arco|sul_ponticello|sul_pont|sul_tasto|tasto|flautando|col_legno_battuto|col_legno_tratto|col_legno|con_sordino|con_sord|sordino|senza_sordino|senza_sord|straight_mute|cup_mute|harmon_mute|stopped|gestopft|flutter_tongue|flutter|flz|harmonics|harmonic|flageolet|portamento|port|non_vib|senza_vib|nv|vibrato|vib|tremolo|trem|trill|tr|mordent|pedal|ped|fermata|crescendo|cresc|diminuendo|dim|decrescendo|decresc))+?)([a-gA-G][#b]*[0-9]+:[0-9.].*)$/;

  /**
   * Matches a genuine track assignment header (`trackId: ...`, `trackId:<[`, `trackId:{`, or
   * `trackId:` at EOL) while rejecting note/rest/spacer duration tokens such as `e4:4`, `r:4`,
   * `s:1.automate(...)`, or `k:8.ff` on wrapped continuation lines.
   */
  private static readonly TRACK_HEADER_LINE_REGEX =
    /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:(?:[ \t]+|(?=<\[|\{|$))/;

  private planeSerializer?: ASTSerializer;
  private eventSourceGroupIds = new WeakMap<AtomicEvent, number>();
  private nextSourceGroupId = 1;

  private cloneEventPhysics(p: EventPhysics): EventPhysics {
    return {
      ...p,
      modifiers: p.modifiers ? [...p.modifiers] : undefined,
      fx: p.fx ? [...p.fx] : undefined,
      automations: p.automations
        ? p.automations.map((a) => ({ ...a, values: [...a.values] }))
        : undefined,
      cc: p.cc ? { ...p.cc, values: [...p.cc.values] } : undefined,
      expression: p.expression
        ? {
            ...p.expression,
            curve: p.expression.curve ? [...p.expression.curve] : undefined,
          }
        : undefined,
      tiedSegments: p.tiedSegments ? p.tiedSegments.map((s) => ({ ...s })) : undefined,
    };
  }

  /**
   * Folds wrapped multiline note continuations (e.g. `e4:4 f4:4 |`) and multiline `<[ ... ]>`
   * or `repeat N { ... }` / `rev { ... }` blocks onto their owning track line.
   */
  private foldMultilineTrackBody(body: string): string {
    const rawBodyLines = body.split(/\r?\n/);
    const normalizedBodyLines: string[] = [];
    let bracketBalance = 0;

    for (const rawLine of rawBodyLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        if (bracketBalance === 0) normalizedBodyLines.push(rawLine);
        continue;
      }

      const isDirectiveOrTrack =
        /^(?:meta\b|locator\b|cue\b)/i.test(trimmed) ||
        DocumentParser.TRACK_HEADER_LINE_REGEX.test(trimmed);
      const prevLine =
        normalizedBodyLines.length > 0
          ? normalizedBodyLines[normalizedBodyLines.length - 1]
          : '';
      const prevIsTrackLine =
        !/^[ \t]*(?:meta|locator|cue)\b/i.test(prevLine) &&
        DocumentParser.TRACK_HEADER_LINE_REGEX.test(prevLine);

      if (
        normalizedBodyLines.length > 0 &&
        (bracketBalance > 0 || (!isDirectiveOrTrack && prevIsTrackLine))
      ) {
        normalizedBodyLines[normalizedBodyLines.length - 1] += ' ' + trimmed;
      } else {
        normalizedBodyLines.push(rawLine);
      }

      let inQuotes = false;
      for (let ci = 0; ci < trimmed.length; ci++) {
        const ch = trimmed[ci];
        if (ch === '"' && trimmed[ci - 1] !== '\\') {
          inQuotes = !inQuotes;
        } else if (!inQuotes) {
          if (ch === '{' || (ch === '<' && trimmed[ci + 1] === '[')) {
            bracketBalance++;
            if (ch === '<') ci++;
          } else if (ch === '}' || (ch === ']' && trimmed[ci + 1] === '>')) {
            bracketBalance = Math.max(0, bracketBalance - 1);
            if (ch === ']') ci++;
          }
        }
      }
    }

    return normalizedBodyLines.join('\n');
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

  private addFractions(
    a: { numerator: number; denominator: number },
    b: { numerator: number; denominator: number }
  ): { numerator: number; denominator: number } {
    const num = a.numerator * b.denominator + b.numerator * a.denominator;
    const den = a.denominator * b.denominator;
    const div = this.gcd(num, den);
    return { numerator: num / div, denominator: den / div };
  }

  /**
   * Strips Markdown code fences (e.g. ```tenuto ... ```) and leading/trailing prose
   * when a user copies code directly from Gemini, ChatGPT, or Claude.
   */
  public sanitizeLLMInput(raw: string): string {
    const normalized = (raw || '').replace(/\r\n?/g, '\n');
    const trimmed = normalized.trim();
    const fenceMatch = trimmed.match(/```(?:tenuto|ten|music|plaintext|[a-zA-Z0-9_-]*)?\s*\n([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      return fenceMatch[1].trim();
    }
    return trimmed
      .replace(/^```[a-zA-Z0-9_-]*\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  }

  /**
   * Preserves original `\r\n` offsets for `attachSourceLocations` (Veto P-02) so
   * `sourceStartOffset`/`sourceEndOffset` match Windows editor buffers byte-for-byte.
   */
  private extractSpanSource(raw: string): string {
    const src = raw || '';
    const fenceMatch = src.match(
      /```(?:tenuto|ten|music|plaintext|[a-zA-Z0-9_-]*)?[ \t]*\r?\n([\s\S]*?)```/i
    );
    if (fenceMatch && fenceMatch[1]) {
      return fenceMatch[1].trim();
    }
    if (/^\s*```/.test(src)) {
      return src
        .replace(/^\s*```[a-zA-Z0-9_-]*[ \t]*\r?\n?/i, '')
        .replace(/\r?\n?[ \t]*```\s*$/i, '');
    }
    return src;
  }

  /**
   * Folds indented continuation lines (e.g. wrapped `vol=`, `detune=`, `sends=`, `.fx(...)` lines)
   * onto their parent `def`, `def_return`, `return`, or `group` declaration line.
   */
  private foldMultilineDeclarations(cleanSource: string): string[] {
    const rawLines = cleanSource.replace(/\r\n?/g, '\n').split('\n');
    const folded: string[] = [];
    const topLevelStartRegex =
      /^(?:tenuto|meta|def|def_return|return|group|groove|locator|cue|measure|flow|timeline|loop|box|scene|clip|macro|var|\$[a-zA-Z0-9_]+)(?=\s+(?!=)|\{|"|$)|^\}/i;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const prevIdx = folded.length - 1;
      const withoutInlineDicts = trimmed.replace(/@\{[^}]*\}/g, '');
      if (
        prevIdx >= 0 &&
        /^(?:def|def_return|return|group)\s+/i.test(folded[prevIdx]) &&
        !topLevelStartRegex.test(trimmed) &&
        !withoutInlineDicts.includes('{') &&
        !/^[a-zA-Z0-9_]+\s*:/.test(withoutInlineDicts)
      ) {
        folded[prevIdx] = `${folded[prevIdx]} ${trimmed}`;
      } else {
        folded.push(trimmed);
      }
    }
    return folded;
  }

  public isFullDocument(raw: string): boolean {
    const cleaned = this.sanitizeLLMInput(raw);
    return (
      /\btenuto\b/i.test(cleaned) ||
      /\bmeasure\s+\d+/i.test(cleaned) ||
      /\b(?:flow|timeline|loop|box)\b[^{]*\{/i.test(cleaned) ||
      /\bcue\s+[a-zA-Z0-9_]+/i.test(cleaned) ||
      /\bscene\s+\d+/i.test(cleaned) ||
      /\bclip\s+[a-zA-Z0-9_]+/i.test(cleaned) ||
      /\bgroup\s+[a-zA-Z0-9_]+/i.test(cleaned) ||
      /\b(?:def|def_return|return)\s+[a-zA-Z0-9_]+/i.test(cleaned) ||
      /\blocator\s+/i.test(cleaned) ||
      /\bgroove\s+[a-zA-Z0-9_]+/i.test(cleaned) ||
      /\bmeta\s*@\{/i.test(cleaned)
    );
  }

  private stripComments(source: string): string {
    return source
      .split('\n')
      .map((line) => {
        const pctIdx = line.indexOf('%%');
        const slashIdx = line.indexOf('//');
        let cutIdx = -1;
        if (pctIdx !== -1 && slashIdx !== -1) cutIdx = Math.min(pctIdx, slashIdx);
        else if (pctIdx !== -1) cutIdx = pctIdx;
        else if (slashIdx !== -1) cutIdx = slashIdx;
        return cutIdx !== -1 ? line.slice(0, cutIdx) : line;
      })
      .join('\n');
  }

  private parseDictionary(dictBody: string): Record<string, any> {
    const result: Record<string, any> = {};
    const pairs: string[] = [];
    let current = '';
    let depth = 0;
    let inQuotes = false;

    for (let i = 0; i < dictBody.length; i++) {
      const ch = dictBody[i];
      if (ch === '"' && dictBody[i - 1] !== '\\') inQuotes = !inQuotes;
      if (!inQuotes) {
        if (ch === '[' || ch === '{' || ch === '(') depth++;
        else if (ch === ']' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
      }
      if (ch === ',' && !inQuotes && depth === 0) {
        if (current.trim()) pairs.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) pairs.push(current.trim());

    for (const pair of pairs) {
      const colonIdx = pair.indexOf(':');
      if (colonIdx === -1) continue;
      const key = pair.slice(0, colonIdx).trim();
      const valRaw = pair.slice(colonIdx + 1).trim();
      if (valRaw.startsWith('"') && valRaw.endsWith('"')) {
        result[key] = valRaw.slice(1, -1);
      } else if (valRaw === 'true') {
        result[key] = true;
      } else if (valRaw === 'false') {
        result[key] = false;
      } else if (valRaw.endsWith('%') && !isNaN(Number(valRaw.slice(0, -1)))) {
        result[key] = Number(valRaw.slice(0, -1));
      } else if (!isNaN(Number(valRaw))) {
        result[key] = Number(valRaw);
      } else {
        result[key] = valRaw;
      }
    }
    return result;
  }

  private parseFXChainFromAttributes(attrStr: string): { fxNames: string[]; fxChain: FXChainItem[] } {
    const fxNames: string[] = [];
    const fxChain: FXChainItem[] = [];
    const fxRegex = /\.fx\(\s*([a-zA-Z0-9_"-]+)\s*(?:,\s*@\{([^}]*)\})?\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = fxRegex.exec(attrStr)) !== null) {
      const type = m[1].replace(/^"|"$/g, '').trim();
      const params = m[2] ? this.parseDictionary(m[2]) : {};
      fxNames.push(type);
      fxChain.push({ type, params });
    }
    return { fxNames, fxChain };
  }

  private parseSliceMapAttribute(attrStr: string): Record<string, [number, number]> | undefined {
    const mapMatch = attrStr.match(/\bmap\s*=\s*@\{([^}]*)\}/i);
    if (!mapMatch) return undefined;
    const body = mapMatch[1];
    const mapOut: Record<string, [number, number]> = {};
    const entryRegex = /([a-zA-Z0-9_]+)\s*:\s*\[\s*([0-9.]+)(?:ms|s)?\s*,\s*([0-9.]+)(?:ms|s)?\s*\]/g;
    let m: RegExpExecArray | null;
    while ((m = entryRegex.exec(body)) !== null) {
      const key = m[1].trim().toLowerCase();
      const startVal = parseFloat(m[2]);
      const endVal = parseFloat(m[3]);
      if (Number.isFinite(startVal) && Number.isFinite(endVal)) {
        mapOut[key] = [startVal, endVal];
      }
    }
    return Object.keys(mapOut).length > 0 ? mapOut : undefined;
  }

  private parseFollowActionDict(dict: Record<string, any>): FollowActionConfig {
    const bars = typeof dict.bars === 'number' ? dict.bars : typeof dict.after === 'number' ? dict.after : 4;
    const actionA = String(dict.actionA || dict.action || 'next').toLowerCase();
    const actionB = String(dict.actionB || 'none').toLowerCase();
    const chanceA =
      typeof dict.chanceA === 'number'
        ? dict.chanceA
        : typeof dict.chance === 'number'
          ? dict.chance
          : 100;
    const chanceB =
      typeof dict.chanceB === 'number' ? dict.chanceB : Math.max(0, 100 - chanceA);
    const linked = typeof dict.linked === 'boolean' ? dict.linked : true;

    return {
      bars,
      actionA,
      actionB,
      chanceA,
      chanceB,
      linked,
    };
  }

  private tokenizeVoiceStream(stream: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let bracketDepth = 0;
    let parenDepth = 0;
    let braceDepth = 0;
    let inQuotes = false;

    for (let i = 0; i < stream.length; i++) {
      const ch = stream[i];
      if (ch === '"' && stream[i - 1] !== '\\') inQuotes = !inQuotes;

      if (!inQuotes) {
        if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === '(' && stream[i - 1] !== '<') parenDepth++;
        else if (ch === ')' && stream[i + 1] !== '>') parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      }

      const isSpace = /\s/.test(ch);
      if (isSpace && !inQuotes && bracketDepth === 0 && parenDepth === 0 && braceDepth === 0) {
        if (current.trim()) {
          tokens.push(current.trim());
          current = '';
        }
      } else {
        current += ch;
      }
    }

    if (current.trim()) {
      tokens.push(current.trim());
    }

    // Merge standalone multiplier suffixes like "* 4" or "*4" onto the preceding token
    const merged: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '*' && i + 1 < tokens.length && /^\d+$/.test(tokens[i + 1]) && merged.length > 0) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}*${tokens[i + 1]}`;
        i++;
      } else if (/^\*\d+$/.test(tok) && merged.length > 0) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}${tok}`;
      } else {
        merged.push(tok);
      }
    }

    // Normalize Couperin sustain-liaison brackets `<(` and `)>` so they tokenize cleanly even without spaces
    const liaisonExpanded: string[] = [];
    for (const rawTok of merged) {
      let rest = rawTok;
      while (rest.startsWith('<(') && rest.length > 2) {
        liaisonExpanded.push('<(');
        rest = rest.slice(2);
      }
      const trailingCloses: string[] = [];
      while (rest.endsWith(')>') && rest.length > 2) {
        trailingCloses.push(')>');
        rest = rest.slice(0, -2);
      }
      if (rest) liaisonExpanded.push(rest);
      liaisonExpanded.push(...trailingCloses);
    }

    const finalTokens: string[] = [];
    for (const tok of liaisonExpanded) {
      const fusedMatch = tok.match(DocumentParser.FUSED_TOKEN_REGEX);
      if (fusedMatch) {
        finalTokens.push(fusedMatch[1], fusedMatch[2]);
      } else {
        finalTokens.push(tok);
      }
    }

    return finalTokens;
  }

  private expandEuclideanPattern(hits: number, steps: number): boolean[] {
    if (steps <= 0) return [];
    if (hits <= 0) return new Array(steps).fill(false);
    if (hits >= steps) return new Array(steps).fill(true);

    const pattern: boolean[] = [];
    for (let i = 0; i < steps; i++) {
      pattern.push((i * hits) % steps < hits);
    }
    return pattern;
  }

  private parseVoiceTokensToEvents(
    rawTokens: string[],
    serializer: ASTSerializer,
    trackDef: TrackDefinition,
    measureNumber: number,
    voiceId: string,
    measureStartTime: { numerator: number; denominator: number },
    macros: Map<string, string[]>,
    skipInvalidTokens: boolean = false,
    nonMeasureOpts?: {
      containerType?: AtomicEvent['containerType'];
      baseStartSec?: number;
      referenceTempo?: number;
      anchorDefsOut?: Array<{
        id: string;
        baseWhole: number;
        baseSec: number;
        deltaWholeFromRef: number;
        deltaSecFromRef: number;
        refAnchorId?: string;
      }>;
      anchorBoundEventsOut?: Array<{
        event: AtomicEvent;
        refAnchorId: string;
        deltaWholeFromRef: number;
        deltaSecFromRef: number;
      }>;
    }
  ): {
    events: AtomicEvent[];
    totalDuration: { numerator: number; denominator: number };
    totalChronoSec: number;
  } {
    const events: AtomicEvent[] = [];
    let cursorTime = { ...measureStartTime };
    let voiceDuration = { numerator: 0, denominator: 1 };
    const refBpm = nonMeasureOpts?.referenceTempo || 120;
    const secPerWhole = 240 / Math.max(20, refBpm);
    const containerType = nonMeasureOpts?.containerType || 'measure';
    const isChronoContainer = containerType === 'timeline' || containerType === 'loop';
    let chronoCursorSec =
      nonMeasureOpts?.baseStartSec ??
      (measureStartTime.numerator / Math.max(1, measureStartTime.denominator)) * secPerWhole;
    const startChronoBase = chronoCursorSec;
    (serializer as any).temporalEngine?.setReferenceTempo?.(refBpm);

    const expandMacroToken = (
      token: string,
      visited: Set<string> = new Set(),
      inheritedFromMacro: boolean = false
    ): Array<{ text: string; fromMacro: boolean }> => {
      if (token.startsWith('$')) {
        const macroName = token.slice(1).replace(/\(.*\)$/, '');
        if (visited.has(macroName)) return [];
        visited.add(macroName);
        const macroBody = macros.get(macroName) || macros.get('$' + macroName);
        if (macroBody) {
          return macroBody.flatMap((t) => expandMacroToken(t, new Set(visited), true));
        }
      }
      return [{ text: token, fromMacro: inheritedFromMacro }];
    };

    const expandedTokens: Array<{ text: string; fromMacro: boolean }> = [];
    for (let idx = 0; idx < rawTokens.length; idx++) {
      const tok = rawTokens[idx];
      if (tok === '|' && containerType !== 'flow') continue;

      const getActiveStickyDenom = (): number => {
        for (let k = expandedTokens.length - 1; k >= 0; k--) {
          const m = expandedTokens[k].text.match(/:(\d+)/);
          if (m) {
            const d = parseInt(m[1], 10);
            if (!isNaN(d) && d > 0) return d;
          }
        }
        return (serializer as any).temporalEngine?.lastDuration?.denominator || 4;
      };

      const scaleTokenDuration = (
        rawTok: string,
        factor: number,
        mode: 'fast' | 'slow',
        injectStickyDuration = false
      ): string => {
        if (!Number.isFinite(factor) || factor <= 0) return rawTok;
        let normalizedTok = rawTok;
        if (injectStickyDuration && !/:(\d+|grace)/.test(normalizedTok)) {
          const stickyDenom = getActiveStickyDenom();
          const dotIdx = normalizedTok.indexOf('.');
          if (dotIdx !== -1) {
            normalizedTok = `${normalizedTok.slice(0, dotIdx)}:${stickyDenom}${normalizedTok.slice(dotIdx)}`;
          } else {
            normalizedTok = `${normalizedTok}:${stickyDenom}`;
          }
        }
        return normalizedTok.replace(/:(\d+)(\/\d+)?(\.*)/, (_m, dStr, fracStr, dots) => {
          const d = parseInt(dStr, 10);
          if (isNaN(d) || d <= 0) return _m;
          const scaled =
            mode === 'fast'
              ? Math.min(128, Math.max(1, Math.round(d * factor)))
              : Math.max(1, Math.round(d / factor));
          return `:${scaled}${fracStr || ''}${dots || ''}`;
        });
      };

      if (
        (tok.toLowerCase() === 'repeat' ||
          tok.toLowerCase() === 'fast' ||
          tok.toLowerCase() === 'slow') &&
        idx + 2 < rawTokens.length
      ) {
        const keyword = tok.toLowerCase() as 'repeat' | 'fast' | 'slow';
        const factor = parseFloat(rawTokens[idx + 1]);
        const block = rawTokens[idx + 2];
        if (!isNaN(factor) && factor > 0 && block.startsWith('{') && block.endsWith('}')) {
          const innerTokens = this.tokenizeVoiceStream(block.slice(1, -1)).flatMap((t) =>
            expandMacroToken(t)
          );
          if (keyword === 'repeat') {
            const markedInner = innerTokens.map((t) => ({ text: t.text, fromMacro: true }));
            for (let r = 0; r < Math.min(32, Math.round(factor)); r++) {
              expandedTokens.push(...markedInner);
            }
          } else if (keyword === 'fast') {
            const scaledInner = innerTokens.map((t, tIdx) => ({
              text: scaleTokenDuration(t.text, factor, 'fast', tIdx === 0),
              fromMacro: true,
            }));
            const reps = Math.max(1, Math.min(16, Math.round(factor)));
            for (let r = 0; r < reps; r++) {
              expandedTokens.push(...scaledInner);
            }
          } else {
            const scaledInner = innerTokens.map((t, tIdx) => ({
              text: scaleTokenDuration(t.text, factor, 'slow', tIdx === 0),
              fromMacro: true,
            }));
            expandedTokens.push(...scaledInner);
          }
          idx += 2;
          continue;
        }
      }

      if (tok.toLowerCase() === 'rev' && idx + 1 < rawTokens.length) {
        const block = rawTokens[idx + 1];
        if (block.startsWith('{') && block.endsWith('}')) {
          const innerTokens = this.tokenizeVoiceStream(block.slice(1, -1))
            .flatMap((t) => expandMacroToken(t))
            .reverse()
            .map((t) => ({ text: t.text, fromMacro: true }));
          expandedTokens.push(...innerTokens);
          idx += 1;
          continue;
        }
      }

      if (tok.startsWith('$')) {
        expandedTokens.push(...expandMacroToken(tok));
        continue;
      }

      const modRepeatMatch = tok.match(/^(.+\.[a-zA-Z_][^*]*)\*(\d+)$/);
      if (modRepeatMatch) {
        const baseTok = modRepeatMatch[1];
        const repeatCount = Math.min(64, Math.max(1, parseInt(modRepeatMatch[2], 10)));
        for (let r = 0; r < repeatCount; r++) {
          expandedTokens.push({ text: baseTok, fromMacro: true });
        }
        continue;
      }

      expandedTokens.push({ text: tok, fromMacro: false });
    }

    if (expandedTokens.length >= 2 && !expandedTokens[0].text.includes(':')) {
      const lastDur = (serializer as any).temporalEngine?.lastDuration;
      if (lastDur && lastDur.numerator / Math.max(1, lastDur.denominator) >= 0.75) {
        (serializer as any).temporalEngine.lastDuration = { numerator: 1, denominator: 4 };
      }
    }

    let activeAnchorRef: {
      refId: string;
      refOriginWhole: number;
      refOriginSec: number;
      offsetSec: number;
    } | null = null;
    let pendingAnchorIdOnNextEvent: string | undefined;
    let activeLiaisonStartIdx: number | null = null;

    const wholeToRational = (w: number): { numerator: number; denominator: number } => {
      const clamped = Math.max(0, w);
      const scale = 1920;
      const num = Math.round(clamped * scale);
      const div = this.gcd(num, scale);
      return { numerator: num / div, denominator: scale / div };
    };

    const finalizeEmittedEvent = (ev: AtomicEvent, startChronoForEv: number) => {
      ev.containerType = containerType;
      if (containerType === 'flow' && ev.duration.timebase !== 'seconds') {
        ev.duration = { ...ev.duration, timebase: 'beats_pos' };
      }
      if (ev.duration.timebase === 'seconds' && ev.duration.chronoSeconds) {
        ev.durationChronoSec =
          ev.duration.chronoSeconds.numerator / Math.max(1, ev.duration.chronoSeconds.denominator);
      }
      if (isChronoContainer || ev.duration.timebase === 'seconds') {
        ev.startTimeChronoSec = startChronoForEv;
      }
      if (pendingAnchorIdOnNextEvent) {
        ev.anchorId = pendingAnchorIdOnNextEvent;
        pendingAnchorIdOnNextEvent = undefined;
      }
      if (activeAnchorRef && nonMeasureOpts?.anchorBoundEventsOut) {
        const curW = ev.startTime
          ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
          : 0;
        nonMeasureOpts.anchorBoundEventsOut.push({
          event: ev,
          refAnchorId: activeAnchorRef.refId,
          deltaWholeFromRef:
            curW - activeAnchorRef.refOriginWhole + activeAnchorRef.offsetSec / secPerWhole,
          deltaSecFromRef:
            startChronoForEv - activeAnchorRef.refOriginSec + activeAnchorRef.offsetSec,
        });
      }
    };

    for (const tokenEntry of expandedTokens) {
      const token = tokenEntry.text;
      const tokenFromMacro = tokenEntry.fromMacro;
      const tokenGroupId = this.nextSourceGroupId++;
      try {
        // 0a. Plainchant / Unmetered Flow BarArticulator (`'`, `|`, `||`) -> zero temporal advance
        if (token === "'" || token === '|' || token === '||') {
          if (containerType === 'flow' && events.length > 0) {
            events[events.length - 1].barArticulator =
              token === "'"
                ? 'divisio_minima'
                : token === '||'
                  ? 'divisio_finalis'
                  : 'divisio_maior';
          }
          continue;
        }

        // 0b. Couperin Unmeasured Prelude Sustain-Liaison `<( ... )>`
        if (token === '<(') {
          activeLiaisonStartIdx = events.length;
          continue;
        }
        if (token === ')>') {
          if (activeLiaisonStartIdx !== null && activeLiaisonStartIdx < events.length) {
            const endWhole = cursorTime.numerator / Math.max(1, cursorTime.denominator);
            for (let li = activeLiaisonStartIdx; li < events.length; li++) {
              const lEv = events[li];
              if (!lEv.startTime || lEv.pitch.isRest || lEv.pitch.isSpacer) continue;
              const stW = lEv.startTime.numerator / Math.max(1, lEv.startTime.denominator);
              if (endWhole > stW + 1e-6) {
                const newDur = wholeToRational(endWhole - stW);
                lEv.duration = {
                  ...lEv.duration,
                  numerator: newDur.numerator,
                  denominator: newDur.denominator,
                };
                if (lEv.startTimeChronoSec !== undefined && chronoCursorSec > lEv.startTimeChronoSec) {
                  lEv.durationChronoSec = chronoCursorSec - lEv.startTimeChronoSec;
                }
              }
            }
          }
          activeLiaisonStartIdx = null;
          continue;
        }

        // 0c. Temporal Anchor Declaration `%anchor_id`
        if (/^%[a-zA-Z_][a-zA-Z0-9_]*$/.test(token)) {
          const anchorId = token.slice(1);
          const curW = cursorTime.numerator / Math.max(1, cursorTime.denominator);
          pendingAnchorIdOnNextEvent = anchorId;
          if (nonMeasureOpts?.anchorDefsOut) {
            nonMeasureOpts.anchorDefsOut.push({
              id: anchorId,
              baseWhole: curW,
              baseSec: chronoCursorSec,
              deltaWholeFromRef: activeAnchorRef
                ? curW - activeAnchorRef.refOriginWhole + activeAnchorRef.offsetSec / secPerWhole
                : 0,
              deltaSecFromRef: activeAnchorRef
                ? chronoCursorSec - activeAnchorRef.refOriginSec + activeAnchorRef.offsetSec
                : 0,
              refAnchorId: activeAnchorRef?.refId,
            });
          }
          continue;
        }

        // 0d. Temporal Anchor / Chronometric Jump `@4.25s`, `@+250ms`, `@impact`, `@impact+150ms`
        if (token.startsWith('@') && !token.startsWith('@{')) {
          const body = token.slice(1);
          // Relative chronometric shift `@+250ms` or `@-100ms`
          if (body.startsWith('+') || body.startsWith('-')) {
            const relSec = parseChronometricLiteralToSeconds(body);
            if (relSec !== null) {
              chronoCursorSec = Math.max(0, chronoCursorSec + relSec);
              const curW = cursorTime.numerator / Math.max(1, cursorTime.denominator);
              cursorTime = wholeToRational(Math.max(0, curW + relSec / secPerWhole));
              continue;
            }
          }
          // Absolute chronometric jump `@4.25s`
          const absSec = parseChronometricLiteralToSeconds(body);
          if (absSec !== null) {
            activeAnchorRef = null;
            chronoCursorSec = (nonMeasureOpts?.baseStartSec ?? 0) + Math.max(0, absSec);
            cursorTime = wholeToRational(chronoCursorSec / secPerWhole);
            continue;
          }
          // Named anchor reference `@anchor` or `@anchor+250ms` / `@anchor-120ms`
          const anchorRefMatch = body.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(?:([+-]\d+(?:\.\d+)?(?:us|ms|s|m)))?$/);
          if (anchorRefMatch) {
            const refId = anchorRefMatch[1];
            const offsetSec = anchorRefMatch[2]
              ? (parseChronometricLiteralToSeconds(anchorRefMatch[2]) ?? 0)
              : 0;
            const curW = cursorTime.numerator / Math.max(1, cursorTime.denominator);
            activeAnchorRef = {
              refId,
              refOriginWhole: curW,
              refOriginSec: chronoCursorSec,
              offsetSec,
            };
            continue;
          }
        }

        // 1. Euclidean syntax: (c2):3/8 or (k):3/8:16 or k(3,8):16
        const euclidParensMatch = token.match(/^\(([^()\s]+)\):(\d+)\/(\d+)(?::(\d+\.?))?((?:\.[a-zA-Z_].*)?)$/);
        const euclidCallMatch = token.match(/^([a-zA-Z0-9_#b]+)\((\d+)\s*,\s*(\d+)\)(?::(\d+\.?))?((?:\.[a-zA-Z_].*)?)$/);

        if (euclidParensMatch || euclidCallMatch) {
          const m = (euclidParensMatch || euclidCallMatch)!;
          const pitchToken = m[1];
          const hits = parseInt(m[2], 10);
          const steps = parseInt(m[3], 10);
          const defaultStepDenom =
            !m[4] && steps === 8 && expandedTokens.length > 1 ? '16' : String(steps);
          const stepDenom = m[4] ? m[4] : defaultStepDenom;
          const modSuffix = m[5] || '';

          const pattern = this.expandEuclideanPattern(hits, steps);
          for (const isHit of pattern) {
            const stepToken = isHit
              ? `${pitchToken}:${stepDenom}${modSuffix}`
              : `r:${stepDenom}`;
            const ev = serializer.parseToken(stepToken, trackDef.style);
            ev.rawToken = stepToken;
            ev.startTime = { ...cursorTime };
            ev.trackId = trackDef.id;
            ev.voiceId = voiceId;
            ev.measureNumber = measureNumber;
            ev.style = trackDef.style;
            ev.patch = trackDef.patch;
            ev.env = trackDef.env;
            ev.fromMacro = true;

            const hasAuto = Boolean(
              ev.physics?.cc || (ev.physics?.automations && ev.physics.automations.length > 0)
            );
            if (!ev.pitch.isRest && (!ev.pitch.isSpacer || hasAuto)) {
              events.push(ev);
            }
            if (!ev.duration.isGrace) {
              cursorTime = this.addFractions(cursorTime, ev.duration);
              voiceDuration = this.addFractions(voiceDuration, ev.duration);
            }
          }
          continue;
        }

        // 2. Tuplet syntax: (c4:8 d e):3/2 or (c4:8 d e):2/3
        const tupletMatch = token.match(/^\((.+)\):(\d+)\/(\d+)((?:\.[a-zA-Z_].*)?)$/);
        if (tupletMatch) {
          const innerStream = tupletMatch[1];
          const rawNum = parseInt(tupletMatch[2], 10);
          const rawDen = parseInt(tupletMatch[3], 10);
          const modSuffix = tupletMatch[4] || '';
          const innerTokens = this.tokenizeVoiceStream(innerStream);

          const isStandardTupletRatio = rawNum > rawDen && innerTokens.length === rawNum;
          const scaleNum = isStandardTupletRatio ? rawDen : rawNum;
          const scaleDen = isStandardTupletRatio ? rawNum : rawDen;

          for (let i = 0; i < innerTokens.length; i++) {
            const innerTok = i === 0 && modSuffix ? `${innerTokens[i]}${modSuffix}` : innerTokens[i];
            const ev = serializer.parseToken(innerTok, trackDef.style);
            const scaledNum = ev.duration.numerator * scaleNum;
            const scaledDen = ev.duration.denominator * scaleDen;
            const div = this.gcd(scaledNum, scaledDen);
            ev.duration = {
              numerator: scaledNum / div,
              denominator: scaledDen / div,
              isGrace: ev.duration.isGrace,
            };
            ev.rawToken = innerTokens[i];
            ev.startTime = { ...cursorTime };
            ev.trackId = trackDef.id;
            ev.voiceId = voiceId;
            ev.measureNumber = measureNumber;
            ev.style = trackDef.style;
            ev.patch = trackDef.patch;
            ev.env = trackDef.env;
            if (tokenFromMacro) ev.fromMacro = true;

            const hasAuto = Boolean(
              ev.physics?.cc || (ev.physics?.automations && ev.physics.automations.length > 0)
            );
            if (!ev.pitch.isRest && (!ev.pitch.isSpacer || hasAuto)) {
              events.push(ev);
            }
            if (!ev.duration.isGrace) {
              cursorTime = this.addFractions(cursorTime, ev.duration);
              voiceDuration = this.addFractions(voiceDuration, ev.duration);
            }
          }
          continue;
        }

        // 3. Chord syntax: [c4 e4 g4]:4.stacc or [c4 e4 g4]
        const chordMatch = token.match(/^\[([^\]]+)\](.*)$/);
        if (chordMatch) {
          const chordPitches = chordMatch[1].trim().split(/\s+/).filter(Boolean);
          const suffix = chordMatch[2] || '';

          let chordDuration: TemporalResult | null = null;
          let sharedPhysics: any = undefined;
          const chordEvents: AtomicEvent[] = [];

          for (let i = 0; i < chordPitches.length; i++) {
            const noteToken = i === 0 ? `${chordPitches[i]}${suffix}` : chordPitches[i];
            const ev = serializer.parseToken(noteToken, trackDef.style);
            if (i === 0) {
              chordDuration = ev.duration;
              sharedPhysics = ev.physics;
            } else {
              if (chordDuration) ev.duration = { ...chordDuration };
              if (sharedPhysics) {
                ev.physics = this.cloneEventPhysics(sharedPhysics);
              }
            }
            ev.rawToken = token;
            ev.startTime = { ...cursorTime };
            ev.trackId = trackDef.id;
            ev.voiceId = voiceId;
            ev.measureNumber = measureNumber;
            ev.style = trackDef.style;
            ev.patch = trackDef.patch;
            ev.env = trackDef.env;
            if (tokenFromMacro) ev.fromMacro = true;

            if (!ev.pitch.isRest && !ev.pitch.isSpacer) {
              chordEvents.push(ev);
            }
          }

          if (sharedPhysics?.harmonicPlane && chordEvents.length > 0) {
            const planeType = sharedPhysics.harmonicPlane.toLowerCase();
            const intervals = HARMONIC_PLANE_INTERVALS[planeType] || HARMONIC_PLANE_INTERVALS.m9;
            const rootEv = [...chordEvents].sort((a, b) => a.pitch.midi - b.pitch.midi)[0];
            const baseMidi = rootEv.pitch.midi;
            const baseFreq = rootEv.pitch.frequency || 440 * Math.pow(2, (baseMidi - 69) / 12);
            chordEvents.length = 0;
            for (const semi of intervals) {
              const m = baseMidi + semi;
              const f = baseFreq * Math.pow(2, semi / 12);
              chordEvents.push({
                ...rootEv,
                physics: rootEv.physics ? this.cloneEventPhysics(rootEv.physics) : undefined,
                pitch: {
                  midi: m,
                  frequency: f,
                  noteName: midiToSharpNoteName(m),
                },
                harmonicPlane: sharedPhysics.harmonicPlane,
              });
            }
          }

          if (sharedPhysics?.negativeHarmony && chordEvents.length > 0) {
            const rootKey = (serializer as any).pitchEngine?.getTuningConfiguration?.()?.rootKey || 'C';
            for (const cev of chordEvents) {
              const reflectedMidi = reflectMidiNegativeHarmony(cev.pitch.midi, rootKey);
              const reflectedFreq =
                (serializer as any).pitchEngine?.computeFrequencyForMidi?.(reflectedMidi) ??
                440 * Math.pow(2, (reflectedMidi - 69) / 12);
              cev.pitch = {
                ...cev.pitch,
                midi: reflectedMidi,
                frequency: reflectedFreq,
                noteName: midiToSharpNoteName(reflectedMidi),
              };
              cev.negativeHarmony = true;
            }
            chordEvents.sort((a, b) => a.pitch.midi - b.pitch.midi);
          }

          if (sharedPhysics?.rootlessVoicing && chordEvents.length >= 3) {
            chordEvents.sort((a, b) => a.pitch.midi - b.pitch.midi);
            chordEvents.shift();
            for (const cev of chordEvents) {
              cev.rootlessVoicing = true;
            }
          }

          if (sharedPhysics?.openVoice && chordEvents.length >= 3) {
            const sorted = [...chordEvents].sort((a, b) => a.pitch.midi - b.pitch.midi);
            if (sorted[1] && sorted[1].pitch.midi >= 48) {
              sorted[1].pitch = {
                ...sorted[1].pitch,
                midi: sorted[1].pitch.midi - 12,
                frequency: sorted[1].pitch.frequency * 0.5,
              };
            }
          }

          if (sharedPhysics?.voiceBend && chordEvents.length > 0) {
            const vb = sharedPhysics.voiceBend;
            const sorted = [...chordEvents].sort((a, b) => a.pitch.midi - b.pitch.midi);
            const targetVoice = sorted[Math.min(sorted.length - 1, Math.max(0, vb.voiceIndex))];
            if (targetVoice) {
              const bendSt = vb.cents / 100;
              targetVoice.physics = {
                ...(targetVoice.physics || {}),
                mpe: {
                  ...(targetVoice.physics?.mpe || {}),
                  bend: [0, bendSt * 0.5, bendSt, bendSt * 0.5, 0],
                },
              };
            }
          }

          if (sharedPhysics?.arp && chordEvents.length > 1) {
            const sortedByPitch = [...chordEvents].sort((a, b) => a.pitch.midi - b.pitch.midi);
            sortedByPitch.forEach((cev, rollIdx) => {
              if (!cev.physics) cev.physics = {};
              cev.physics.pullMs = (cev.physics.pullMs || 0) + rollIdx * 28;
            });
          }

          const chordPitchesArr = chordEvents.map((c) => c.pitch.midi);
          const chordNamesArr = chordEvents.map((c) => c.pitch.noteName || midiToSharpNoteName(c.pitch.midi));
          const chordFreqsArr = chordEvents.map((c) => c.pitch.frequency);
          for (const cev of chordEvents) {
            cev.pitches = chordPitchesArr;
            cev.noteNames = chordNamesArr;
            cev.frequencies = chordFreqsArr;
          }

          const ratchetSpec = sharedPhysics?.ratchet;
          const rollSubdiv =
            ratchetSpec && ratchetSpec.count > 1
              ? ratchetSpec.count
              : sharedPhysics?.roll && sharedPhysics.roll > 1
                ? sharedPhysics.roll
                : 1;
          const chordStartChrono = chronoCursorSec;
          for (const cev of chordEvents) {
            finalizeEmittedEvent(cev, chordStartChrono);
          }

          if (rollSubdiv > 1 && chordDuration && !chordDuration.isGrace) {
            const subNum = chordDuration.numerator;
            const subDen = chordDuration.denominator * rollSubdiv;
            const div = this.gcd(subNum, subDen);
            const sliceDur = { numerator: subNum / div, denominator: subDen / div };
            let sliceCursor = { ...cursorTime };
            const baseVel = sharedPhysics?.velocity ?? 80;

            for (let r = 0; r < rollSubdiv; r++) {
              let subVel = baseVel;
              if (ratchetSpec) {
                if (ratchetSpec.curve === 'up') {
                  const vStart = Math.max(20, Math.round(baseVel * 0.45));
                  const vEnd = Math.min(127, Math.round(baseVel * 1.15));
                  subVel =
                    rollSubdiv > 1
                      ? Math.round(vStart + ((vEnd - vStart) * r) / (rollSubdiv - 1))
                      : baseVel;
                } else if (ratchetSpec.curve === 'down') {
                  const vStart = baseVel;
                  const vEnd = Math.max(18, Math.round(baseVel * 0.25));
                  subVel =
                    rollSubdiv > 1
                      ? Math.round(vStart + ((vEnd - vStart) * r) / (rollSubdiv - 1))
                      : baseVel;
                }
              }

              for (const baseEv of chordEvents) {
                const cloned: AtomicEvent = {
                  ...baseEv,
                  duration: { ...sliceDur },
                  startTime: { ...sliceCursor },
                  velocity: subVel,
                  ratchet: ratchetSpec ? { ...ratchetSpec } : undefined,
                  physics: baseEv.physics
                    ? {
                        ...this.cloneEventPhysics(baseEv.physics),
                        velocity: subVel,
                        roll: undefined,
                        legato: r > 0 && !ratchetSpec ? true : baseEv.physics.legato,
                      }
                    : r > 0 && !ratchetSpec
                      ? { legato: true, velocity: subVel }
                      : { velocity: subVel },
                };
                this.eventSourceGroupIds.set(cloned, tokenGroupId);
                events.push(cloned);
              }
              sliceCursor = this.addFractions(sliceCursor, sliceDur);
            }
          } else {
            for (const cev of chordEvents) {
              this.eventSourceGroupIds.set(cev, tokenGroupId);
              events.push(cev);
            }
          }

          if (chordDuration && !chordDuration.isGrace) {
            cursorTime = this.addFractions(cursorTime, chordDuration);
            voiceDuration = this.addFractions(voiceDuration, chordDuration);
            if (chordDuration.timebase === 'seconds' && chordDuration.chronoSeconds) {
              chronoCursorSec +=
                chordDuration.chronoSeconds.numerator /
                Math.max(1, chordDuration.chronoSeconds.denominator);
            } else {
              chronoCursorSec +=
                (chordDuration.numerator / Math.max(1, chordDuration.denominator)) * secPerWhole;
            }
          }
          continue;
        }

        // 4. Standard atomic note / rest / spacer token
        const ev = serializer.parseToken(token, trackDef.style);
        ev.rawToken = token;
        ev.startTime = { ...cursorTime };
        ev.trackId = trackDef.id;
        ev.voiceId = voiceId;
        ev.measureNumber = measureNumber;
        ev.style = trackDef.style;
        ev.patch = trackDef.patch;
        ev.env = trackDef.env;
        if (tokenFromMacro) ev.fromMacro = true;

        if (ev.physics?.negativeHarmony && !ev.pitch.isRest && !ev.pitch.isSpacer && !ev.physics?.harmonicPlane) {
          const rootKey = (serializer as any).pitchEngine?.getTuningConfiguration?.()?.rootKey || 'C';
          const reflectedMidi = reflectMidiNegativeHarmony(ev.pitch.midi, rootKey);
          const reflectedFreq =
            (serializer as any).pitchEngine?.computeFrequencyForMidi?.(reflectedMidi) ??
            440 * Math.pow(2, (reflectedMidi - 69) / 12);
          ev.pitch = {
            ...ev.pitch,
            midi: reflectedMidi,
            frequency: reflectedFreq,
            noteName: midiToSharpNoteName(reflectedMidi),
          };
          ev.negativeHarmony = true;
        }

        // Todd Barton Buchla Krell Cybernetic End-of-Cycle (EOC) Expansion (.krell(N))
        if (ev.physics?.krellEvents && ev.physics.krellEvents > 1 && !ev.pitch.isRest && !ev.pitch.isSpacer && !ev.duration.isGrace) {
          const kCount = ev.physics.krellEvents;
          // Consonant modal/pentatonic S&H pitch offsets: high notes flash quickly (weight 1), low notes swell slowly (weight 3)
          const shOffsets = [0, 7, -5, 3, -2, 5, 10, -7, 0, 7, 2, -5];
          const weights: number[] = [];
          let weightSum = 0;
          for (let k = 0; k < kCount; k++) {
            const semi = shOffsets[k % shOffsets.length];
            const w = semi >= 7 ? 1 : semi <= -5 ? 3 : 2;
            weights.push(w);
            weightSum += w;
          }

          let krellCursor = { ...cursorTime };
          for (let k = 0; k < kCount; k++) {
            const semi = shOffsets[k % shOffsets.length];
            const stepMidi = Math.max(24, Math.min(96, ev.pitch.midi + semi));
            const stepFreq =
              (serializer as any).pitchEngine?.computeFrequencyForMidi?.(stepMidi) ??
              440 * Math.pow(2, (stepMidi - 69) / 12);
            const rawNum = ev.duration.numerator * weights[k];
            const rawDen = ev.duration.denominator * weightSum;
            const div = this.gcd(rawNum, rawDen);
            const stepDur = { numerator: rawNum / div, denominator: rawDen / div };
            const foldAmt = 45 + ((k * 19) % 45);
            const isLowSwell = semi < 0;

            const krellEv: AtomicEvent = {
              ...ev,
              pitch: {
                midi: stepMidi,
                frequency: stepFreq,
                noteName: midiToSharpNoteName(stepMidi),
              },
              duration: stepDur,
              startTime: { ...krellCursor },
              wavefoldAmount: foldAmt,
              osmoseSqueeze: isLowSwell ? 85 : undefined,
              physics: {
                ...this.cloneEventPhysics(ev.physics),
                krellEvents: undefined,
                wavefoldAmount: foldAmt,
                osmoseSqueeze: isLowSwell ? 85 : ev.physics.osmoseSqueeze,
              },
            };
            this.eventSourceGroupIds.set(krellEv, tokenGroupId);
            events.push(krellEv);
            krellCursor = this.addFractions(krellCursor, stepDur);
          }

          cursorTime = this.addFractions(cursorTime, ev.duration);
          voiceDuration = this.addFractions(voiceDuration, ev.duration);
          continue;
        }

        // Handle Parallel Harmonic Planing (.plane("m9" | "maj9" | "m7" | "sus4" | "quartal")) on a single root note
        if (ev.physics?.harmonicPlane && !ev.pitch.isRest && !ev.pitch.isSpacer) {
          const planeType = ev.physics.harmonicPlane.toLowerCase();
          const intervals = HARMONIC_PLANE_INTERVALS[planeType] || HARMONIC_PLANE_INTERVALS.m9;
          // Parse raw pitch without scaleLock snapping so parallel planing root is exact
          const rawPitchCore = token.split(':')[0].split('.')[0].trim();
          if (!this.planeSerializer) this.planeSerializer = new ASTSerializer();
          this.planeSerializer.reset();
          const rawParsed = this.planeSerializer.parseToken(`${rawPitchCore}:4`, trackDef.style);
          const rootMidi = rawParsed.pitch.midi || ev.pitch.midi;
          const rootFreq = ev.pitch.frequency || 440 * Math.pow(2, (rootMidi - 69) / 12);

          let activeIntervals = [...intervals];
          if (ev.physics.rootlessVoicing && activeIntervals.length >= 3) {
            activeIntervals = activeIntervals.slice(1);
          }

          const rootKey = (serializer as any).pitchEngine?.getTuningConfiguration?.()?.rootKey || 'C';
          const pitches = activeIntervals
            .map((semi) => {
              const m = rootMidi + semi;
              return ev.physics?.negativeHarmony ? reflectMidiNegativeHarmony(m, rootKey) : m;
            })
            .sort((a, b) => a - b);
          const noteNames = pitches.map((m) => midiToSharpNoteName(m));
          const frequencies = pitches.map(
            (m) => rootFreq * Math.pow(2, (m - rootMidi) / 12)
          );

          const planeEvents: AtomicEvent[] = pitches.map((m, idx) => {
            const f = frequencies[idx];
            const pev: AtomicEvent = {
              ...ev,
              physics: ev.physics ? this.cloneEventPhysics(ev.physics) : undefined,
              pitch: {
                midi: m,
                frequency: f,
                noteName: noteNames[idx],
              },
              pitches,
              noteNames,
              frequencies,
              harmonicPlane: ev.physics?.harmonicPlane,
              rootlessVoicing: Boolean(ev.physics?.rootlessVoicing),
              negativeHarmony: Boolean(ev.physics?.negativeHarmony),
            };
            this.eventSourceGroupIds.set(pev, tokenGroupId);
            return pev;
          });

          events.push(...planeEvents);
          if (!ev.duration.isGrace) {
            cursorTime = this.addFractions(cursorTime, ev.duration);
            voiceDuration = this.addFractions(voiceDuration, ev.duration);
          }
          continue;
        }

        const evStartChrono = chronoCursorSec;
        finalizeEmittedEvent(ev, evStartChrono);

        const ratchetSpec = ev.physics?.ratchet;
        const rollCount =
          ratchetSpec && ratchetSpec.count > 1
            ? ratchetSpec.count
            : ev.physics?.roll && ev.physics.roll > 1
              ? ev.physics.roll
              : 1;
        const hasAuto = Boolean(
          ev.physics?.cc || (ev.physics?.automations && ev.physics.automations.length > 0)
        );
        if (!ev.pitch.isRest && (!ev.pitch.isSpacer || hasAuto)) {
          if (rollCount > 1 && !ev.duration.isGrace) {
            const subNum = ev.duration.numerator;
            const subDen = ev.duration.denominator * rollCount;
            const div = this.gcd(subNum, subDen);
            const sliceDur = { numerator: subNum / div, denominator: subDen / div };
            let sliceCursor = { ...cursorTime };
            const baseVel = ev.physics?.velocity ?? 80;

            for (let r = 0; r < rollCount; r++) {
              let subVel = baseVel;
              if (ratchetSpec) {
                if (ratchetSpec.curve === 'up') {
                  const vStart = Math.max(20, Math.round(baseVel * 0.45));
                  const vEnd = Math.min(127, Math.round(baseVel * 1.15));
                  subVel =
                    rollCount > 1
                      ? Math.round(vStart + ((vEnd - vStart) * r) / (rollCount - 1))
                      : baseVel;
                } else if (ratchetSpec.curve === 'down') {
                  const vStart = baseVel;
                  const vEnd = Math.max(18, Math.round(baseVel * 0.25));
                  subVel =
                    rollCount > 1
                      ? Math.round(vStart + ((vEnd - vStart) * r) / (rollCount - 1))
                      : baseVel;
                }
              }

              const rollEv: AtomicEvent = {
                ...ev,
                duration: { ...sliceDur },
                startTime: { ...sliceCursor },
                velocity: subVel,
                ratchet: ratchetSpec ? { ...ratchetSpec } : undefined,
                physics: ev.physics
                  ? {
                      ...this.cloneEventPhysics(ev.physics),
                      velocity: subVel,
                      roll: undefined,
                      legato: r > 0 && !ratchetSpec ? true : ev.physics.legato,
                    }
                  : r > 0 && !ratchetSpec
                    ? { legato: true, velocity: subVel }
                    : { velocity: subVel },
              };
              this.eventSourceGroupIds.set(rollEv, tokenGroupId);
              events.push(rollEv);
              sliceCursor = this.addFractions(sliceCursor, sliceDur);
            }
          } else {
            this.eventSourceGroupIds.set(ev, tokenGroupId);
            events.push(ev);
          }
        }

        if (!ev.duration.isGrace) {
          cursorTime = this.addFractions(cursorTime, ev.duration);
          voiceDuration = this.addFractions(voiceDuration, ev.duration);
          if (ev.duration.timebase === 'seconds' && ev.duration.chronoSeconds) {
            chronoCursorSec +=
              ev.duration.chronoSeconds.numerator / Math.max(1, ev.duration.chronoSeconds.denominator);
          } else {
            chronoCursorSec +=
              (ev.duration.numerator / Math.max(1, ev.duration.denominator)) * secPerWhole;
          }
        }
      } catch (err) {
        playbackDiag.recordParserTokenError(
          measureNumber,
          trackDef.id,
          token,
          err instanceof Error ? err.message : String(err)
        );
        if (!skipInvalidTokens) {
          throw err;
        }
      }
    }

    for (const emitted of events) {
      if (!emitted.containerType) emitted.containerType = containerType;
    }

    this.applyPhraseSwellInterpolation(events);
    return {
      events,
      totalDuration: voiceDuration,
      totalChronoSec: Math.max(0, chronoCursorSec - startChronoBase),
    };
  }

  /**
   * When multiple consecutive notes in a voice carry .cresc or .dim (without explicit (start,end) overrides),
   * smoothly interpolates their startVelocity and endVelocity across the entire phrase run.
   */
  private applyPhraseSwellInterpolation(events: AtomicEvent[]): void {
    let i = 0;
    while (i < events.length) {
      const swellType = events[i].physics?.swell;
      if (!swellType || events[i].physics?.hasExplicitSwell) {
        i++;
        continue;
      }

      let j = i;
      const timeSteps: Array<{ startNum: number; startDen: number; items: AtomicEvent[] }> = [];

      while (
        j < events.length &&
        events[j].physics?.swell === swellType &&
        !events[j].physics?.hasExplicitSwell
      ) {
        const st = events[j].startTime || { numerator: 0, denominator: 1 };
        const lastStep = timeSteps[timeSteps.length - 1];
        if (lastStep && lastStep.startNum === st.numerator && lastStep.startDen === st.denominator) {
          lastStep.items.push(events[j]);
        } else {
          timeSteps.push({ startNum: st.numerator, startDen: st.denominator, items: [events[j]] });
        }
        j++;
      }

      if (timeSteps.length > 1) {
        const firstPhysics = timeSteps[0].items[0].physics!;
        const lastPhysics = timeSteps[timeSteps.length - 1].items[0].physics;
        const overallStart =
          swellType === 'crescendo'
            ? firstPhysics.niente
              ? 0
              : Math.min(85, firstPhysics.startVelocity ?? 40)
            : Math.max(65, firstPhysics.startVelocity ?? 112);
        const overallEnd =
          swellType === 'crescendo'
            ? Math.max(overallStart + 25, firstPhysics.endVelocity ?? 116)
            : lastPhysics?.niente
              ? 0
              : Math.min(overallStart - 25, firstPhysics.endVelocity ?? 32);

        const totalSteps = timeSteps.length;
        for (let s = 0; s < totalSteps; s++) {
          const segStart = Math.round(overallStart + ((overallEnd - overallStart) * s) / totalSteps);
          const segEnd = Math.round(overallStart + ((overallEnd - overallStart) * (s + 1)) / totalSteps);
          const segMid = Math.round((segStart + segEnd) / 2);
          for (const ev of timeSteps[s].items) {
            if (ev.physics) {
              ev.physics.startVelocity = segStart;
              ev.physics.endVelocity = segEnd;
              ev.physics.velocity = segMid;
            }
            ev.velocity = segMid;
          }
        }
      }

      i = j;
    }
  }

  private ensureTrackDefinition(
    trackId: string,
    defsMap: Map<string, TrackDefinition>,
    trackVolumes: Map<string, number>
  ): TrackDefinition {
    if (!defsMap.has(trackId)) {
      const inferredStyle =
        /^(drum|drums|kit|perc|808_kit)$/i.test(trackId)
          ? 'grid'
          : /^(synth|lead|pad|bass|sub|arp|808)$/i.test(trackId)
            ? 'synth'
            : 'standard';
      defsMap.set(trackId, {
        id: trackId,
        name: trackId.toUpperCase(),
        style: inferredStyle,
        patch:
          inferredStyle === 'synth'
            ? 'saw_lead'
            : inferredStyle === 'grid'
              ? 'tenuto_808_kit'
              : 'salamander_grand',
        volume: trackVolumes.get(trackId) ?? 100,
        pan: 0,
        fx: [],
        fxChain: [],
      });
    }
    return defsMap.get(trackId)!;
  }

  public compile(rawSource: string): CompiledScore {
    const spanSource = this.extractSpanSource(rawSource);
    const sanitized = this.sanitizeLLMInput(rawSource);
    const cleanSource = this.stripComments(sanitized);

    const meta: ScoreMeta = {
      title: 'Untitled Score',
      tempo: 120,
      time: '4/4',
      sidechain: null,
      autoPadVoices: true,
    };

    const defsMap = new Map<string, TrackDefinition>();
    const groups: GroupDefinition[] = [];
    const scenes: SceneDefinition[] = [];
    const clips: ClipDefinition[] = [];
    const locators: LocatorDefinition[] = [];
    const grooves: GrooveDefinition[] = [];
    const macros = new Map<string, string[]>();
    const diagnostics: CompilerDiagnostic[] = [];
    const allEvents: AtomicEvent[] = [];

    // If sketch mode (not wrapped in tenuto / measure / scene / clip / def), compile directly as a single track
    if (!this.isFullDocument(cleanSource)) {
      const trackMatch = cleanSource.match(/^([a-zA-Z0-9_]+):\s+([\s\S]*)$/);
      const trackId = trackMatch ? trackMatch[1] : 'pno';
      const body = trackMatch ? trackMatch[2].trim() : cleanSource.trim();

      const defaultDef: TrackDefinition = {
        id: trackId,
        name: trackId.toUpperCase(),
        style: 'standard',
        patch: 'salamander_grand',
        volume: 100,
        pan: 0,
        fx: [],
        fxChain: [],
      };
      defsMap.set(trackId, defaultDef);

      if (body) {
        const serializer = new ASTSerializer();
        const tokens = this.tokenizeVoiceStream(body);
        const { events } = this.parseVoiceTokensToEvents(
          tokens,
          serializer,
          defaultDef,
          1,
          'v1',
          { numerator: 0, denominator: 1 },
          macros
        );
        allEvents.push(...events);
      }

      this.attachSourceLocations(spanSource, allEvents);
      const mergedSketchEvents = this.mergeTiedEvents(allEvents);
      const sketchGlideCandidates = mergedSketchEvents.filter(
        (ev) => !(ev.physics?.portamento && ev.style !== 'synth')
      );
      ContinuousSynthEngine.linkPolyphonicChordGlides(sketchGlideCandidates);
      const automationLanes = compileAutomationLanes(mergedSketchEvents);

      return {
        version: '5.0',
        meta,
        defs: Array.from(defsMap.values()),
        groups,
        scenes,
        clips,
        locators,
        grooves,
        automationLanes,
        events: mergedSketchEvents,
        diagnostics,
      };
    }

    // 1. Extract version
    const versionMatch = cleanSource.match(/\btenuto\s+"([^"]+)"/i);
    const version = versionMatch ? versionMatch[1] : '5.0';

    // 2. Extract top-level meta @{ ... } (outside `measure { ... }` blocks)
    const extractTopLevelMetaBody = (src: string): string | null => {
      const mRegex = /\bmeasure\s+\d+(?:\s*-\s*\d+)?\s*\{/gi;
      const measureRanges: Array<[number, number]> = [];
      let mm: RegExpExecArray | null;
      while ((mm = mRegex.exec(src)) !== null) {
        let depth = 1;
        let cur = mm.index + mm[0].length;
        let inQ = false;
        while (cur < src.length && depth > 0) {
          const ch = src[cur];
          if (ch === '"' && src[cur - 1] !== '\\') inQ = !inQ;
          else if (!inQ) {
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
          }
          cur++;
        }
        measureRanges.push([mm.index, cur]);
        mRegex.lastIndex = cur;
      }
      const metaScan = /\bmeta\s*@\{([^}]*)\}/gi;
      let candidate: RegExpExecArray | null;
      let fallbackBody: string | null = null;
      while ((candidate = metaScan.exec(src)) !== null) {
        if (fallbackBody === null) fallbackBody = candidate[1];
        const idx = candidate.index;
        const insideMeasure = measureRanges.some(([s, e]) => idx >= s && idx < e);
        if (!insideMeasure) return candidate[1];
      }
      return fallbackBody;
    };

    const metaBody = extractTopLevelMetaBody(cleanSource);
    if (metaBody !== null) {
      const parsedMeta = this.parseDictionary(metaBody);
      if (typeof parsedMeta.title === 'string') meta.title = parsedMeta.title;
      if (typeof parsedMeta.tempo === 'number') meta.tempo = parsedMeta.tempo;
      if (typeof parsedMeta.time === 'string') meta.time = parsedMeta.time;
      if (typeof parsedMeta.key === 'string') meta.key = parsedMeta.key;
      if (typeof parsedMeta.scale === 'string') meta.scale = parsedMeta.scale;
      if (typeof parsedMeta.scale_lock === 'boolean') meta.scaleLock = parsedMeta.scale_lock;
      if (typeof parsedMeta.tuning === 'string') meta.tuning = parsedMeta.tuning;
      if (typeof parsedMeta.temperament === 'string') {
        meta.temperament = parsedMeta.temperament;
        if (!meta.tuning) meta.tuning = parsedMeta.temperament;
      }
      if (typeof parsedMeta.master_tune === 'number') {
        meta.masterTune = parsedMeta.master_tune;
        meta.master_tune = parsedMeta.master_tune;
      } else if (typeof parsedMeta.master_tune === 'string') {
        const mt = parseFloat(parsedMeta.master_tune.replace(/c|cents/gi, '').trim());
        if (!isNaN(mt)) {
          meta.masterTune = mt;
          meta.master_tune = mt;
        }
      }
      if (typeof parsedMeta.a4_hz === 'number') meta.a4Hz = parsedMeta.a4_hz;
      if (typeof parsedMeta.quantize_launch === 'string') meta.quantizeLaunch = parsedMeta.quantize_launch;
      else if (typeof parsedMeta.quantize === 'string') meta.quantizeLaunch = parsedMeta.quantize;
      if (typeof parsedMeta.crossfader === 'number') meta.crossfader = parsedMeta.crossfader;
      if (typeof parsedMeta.sidechain === 'string') meta.sidechain = parsedMeta.sidechain;
      if (typeof parsedMeta.sidechain_tap === 'string') {
        meta.sidechainTap = parsedMeta.sidechain_tap.toLowerCase();
      }
      if (typeof parsedMeta.sidechain_mode === 'string') {
        meta.sidechainMode =
          parsedMeta.sidechain_mode.toLowerCase() === 'ghost_vca' ? 'ghost_vca' : 'standard';
      }
      if (typeof parsedMeta.auto_pad_voices === 'boolean') meta.autoPadVoices = parsedMeta.auto_pad_voices;
      if (typeof parsedMeta.seating === 'string') {
        meta.seating = normalizeSeatingPreset(parsedMeta.seating);
      }
      const rawTier =
        typeof parsedMeta.soundfont_tier === 'string'
          ? parsedMeta.soundfont_tier
          : typeof parsedMeta.audio_tier === 'string'
            ? parsedMeta.audio_tier
            : undefined;
      if (rawTier) {
        meta.soundfontTier = normalizeOrchestralTier(rawTier);
      }
    }

    // 3. Extract var declarations (e.g. var vox_vol = 95)
    const trackVolumes = new Map<string, number>();
    const varRegex = /\bvar\s+([a-zA-Z0-9_]+)_vol\s*=\s*(\d+)/g;
    let varMatch: RegExpExecArray | null;
    while ((varMatch = varRegex.exec(cleanSource)) !== null) {
      trackVolumes.set(varMatch[1], parseInt(varMatch[2], 10));
    }

    // 4. Extract macro definitions: macro motif = { c4:8 d e } or $motif = { c4:8 d e }
    const macroRegex = /(?:macro\s+([a-zA-Z0-9_]+)(?:\([^)]*\))?|\$([a-zA-Z0-9_]+))\s*=?\s*\{([^}]*)\}/g;
    let macroMatch: RegExpExecArray | null;
    while ((macroMatch = macroRegex.exec(cleanSource)) !== null) {
      const name = macroMatch[1] || macroMatch[2];
      const tokens = this.tokenizeVoiceStream(macroMatch[3]);
      macros.set(name, tokens);
    }

    // 5. Extract def and return / def_return statements line by line
    const lines = cleanSource.split('\n');
    const declarationLines = this.foldMultilineDeclarations(cleanSource);
    for (const rawLine of declarationLines) {
      const line = rawLine.trim();
      const defMatch = line.match(/^(def|def_return|return)\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*(.*)$/i);
      if (defMatch) {
        const keyword = defMatch[1].toLowerCase();
        const id = defMatch[2];
        const name = defMatch[3] || id;
        const attrStr = defMatch[4] || '';

        const styleMatch = attrStr.match(/\bstyle\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const patchMatch = attrStr.match(/\bpatch\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const srcMatch = attrStr.match(/\bsrc\s*=\s*"([^"]+)"/i);
        const groupAttrMatch = attrStr.match(/\bgroup\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const grooveAttrMatch = attrStr.match(/\bgroove\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const crossfadeMatch = attrStr.match(/\bcrossfade\s*=\s*("?[ABab]"?|"OFF"|OFF)/i);
        const delayMatch = attrStr.match(/\bdelay\s*=\s*(-?\d+(?:\.\d+)?)(?:ms)?/i);
        const volAttrMatch = attrStr.match(/\bvol(?:ume)?\s*=\s*(\d+)/i);
        const panAttrMatch = attrStr.match(/\bpan\s*=\s*(-?\d+(?:\.\d+)?)/i);
        const envMatch = attrStr.match(/\benv\s*=\s*@\{([^}]*)\}/i);
        const sendsMatch = attrStr.match(/\bsends\s*=\s*@\{([^}]*)\}/i);
        const macrosAttrMatch = attrStr.match(/\bmacros\s*=\s*@\{([^}]*)\}/i);
        const sectionAttrMatch = attrStr.match(/\bsection\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const seatingAttrMatch = attrStr.match(/\bseating\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const tierAttrMatch = attrStr.match(/\b(?:soundfont_tier|tier)\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const sectionSizeAttrMatch = attrStr.match(/\b(?:section_size|divisi)\s*=\s*(\d+)/i);
        const muteAttrMatch = attrStr.match(/\bmute\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
        const bankAttrMatch = attrStr.match(/\bbank\s*=\s*(\d+)/i);
        const programAttrMatch = attrStr.match(/\bprogram\s*=\s*(\d+)/i);
        const voiceLimitAttrMatch = attrStr.match(/\bvoice_limit\s*=\s*(\d+)/i);

        const { fxNames, fxChain } = this.parseFXChainFromAttributes(attrStr);

        const isReturn =
          keyword === 'return' ||
          keyword === 'def_return' ||
          (styleMatch ? styleMatch[1].replace(/^"|"$/g, '').toLowerCase() === 'return' : false);

        const style = isReturn
          ? 'return'
          : styleMatch
            ? styleMatch[1].replace(/^"|"$/g, '').toLowerCase()
            : 'standard';

        const defaultPatch =
          style === 'synth'
            ? 'saw_lead'
            : style === 'grid'
              ? 'tenuto_808_kit'
              : style === 'return'
                ? 'return_bus'
                : 'salamander_grand';
        const patch = patchMatch ? patchMatch[1].replace(/^"|"$/g, '') : defaultPatch;

        let env: Record<string, string> | undefined;
        if (envMatch) {
          const parsedEnv = this.parseDictionary(envMatch[1]);
          env = {};
          for (const [k, v] of Object.entries(parsedEnv)) {
            env[k] = String(v);
          }
        }

        let sends: Record<string, number> | undefined;
        if (sendsMatch) {
          const parsedSends = this.parseDictionary(sendsMatch[1]);
          sends = {};
          for (const [k, v] of Object.entries(parsedSends)) {
            if (typeof v === 'number') sends[k] = v;
          }
        }

        let trackMacros: Record<string, number> | undefined;
        if (macrosAttrMatch) {
          const parsedMacros = this.parseDictionary(macrosAttrMatch[1]);
          trackMacros = {};
          for (const [k, v] of Object.entries(parsedMacros)) {
            if (typeof v === 'number') trackMacros[k] = v;
          }
        }

        const shorthandMacroNames = [
          'detune',
          'unison',
          'cutoff',
          'resonance',
          'sub',
          'sub_level',
          'air',
          'ott',
          'duck',
          'width',
          'slop',
          'noise',
          'timbre',
          'harmonics',
          'morph',
          'structure',
          'damping',
          'position',
          'breath',
          'jet',
          'jawari',
        ];
        for (const mKey of shorthandMacroNames) {
          const mMatch = attrStr.match(
            new RegExp(`\\b${mKey}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)(?:%|hz|ms|db)?`, 'i')
          );
          if (mMatch) {
            if (!trackMacros) trackMacros = {};
            const val = parseFloat(mMatch[1]);
            if (!isNaN(val)) {
              const canonicalKey =
                mKey === 'detune' ? 'unison' : mKey === 'sub' ? 'sub_level' : mKey;
              trackMacros[canonicalKey] = val;
              if (canonicalKey === 'unison') {
                trackMacros.swarm_spread = val;
                trackMacros.drift_amount = val;
              }
            }
          }
        }

        const crossfadeRaw = crossfadeMatch ? crossfadeMatch[1].replace(/^"|"$/g, '').toUpperCase() : undefined;
        const crossfadeAssign =
          crossfadeRaw === 'A' || crossfadeRaw === 'B' || crossfadeRaw === 'OFF'
            ? (crossfadeRaw as 'A' | 'B' | 'OFF')
            : undefined;

        const sliceMap = this.parseSliceMapAttribute(attrStr);
        const parsedTier = tierAttrMatch
          ? normalizeOrchestralTier(tierAttrMatch[1].replace(/^"|"$/g, ''))
          : undefined;
        const parsedSeating = seatingAttrMatch
          ? normalizeSeatingPreset(seatingAttrMatch[1].replace(/^"|"$/g, ''))
          : undefined;
        const parsedMute = muteAttrMatch
          ? normalizeMuteType(muteAttrMatch[1].replace(/^"|"$/g, ''))
          : undefined;

        defsMap.set(id, {
          id,
          name,
          style,
          patch,
          volume: volAttrMatch ? parseInt(volAttrMatch[1], 10) : (trackVolumes.get(id) ?? 100),
          pan: panAttrMatch ? parseFloat(panAttrMatch[1]) : 0,
          fx: fxNames,
          fxChain,
          isReturn,
          groupId: groupAttrMatch ? groupAttrMatch[1].replace(/^"|"$/g, '') : undefined,
          groove: grooveAttrMatch ? grooveAttrMatch[1].replace(/^"|"$/g, '') : undefined,
          crossfadeAssign,
          trackDelayMs: delayMatch ? parseFloat(delayMatch[1]) : undefined,
          sends,
          macros: trackMacros,
          env,
          src: srcMatch ? srcMatch[1] : undefined,
          map: sliceMap,
          section: sectionAttrMatch ? sectionAttrMatch[1].replace(/^"|"$/g, '') : undefined,
          seating: parsedSeating,
          soundfontTier: parsedTier,
          tier: parsedTier,
          sectionSize: sectionSizeAttrMatch ? parseInt(sectionSizeAttrMatch[1], 10) : undefined,
          defaultMute: parsedMute,
          sf2Bank: bankAttrMatch ? parseInt(bankAttrMatch[1], 10) : undefined,
          sf2Program: programAttrMatch ? parseInt(programAttrMatch[1], 10) : undefined,
          voiceLimit: voiceLimitAttrMatch ? parseInt(voiceLimitAttrMatch[1], 10) : undefined,
        });
      }
    }

    // 5b. Extract group definitions (both single-line tracks=[...] and block group { ... })
    for (const rawLine of declarationLines) {
      const line = rawLine.trim();
      const singleGroupMatch = line.match(
        /^group\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*tracks\s*=\s*\[([^\]]*)\]\s*(.*)$/i
      );
      if (singleGroupMatch) {
        const id = singleGroupMatch[1];
        const name = singleGroupMatch[2] || id;
        const trackIds = singleGroupMatch[3]
          .split(/[,\s]+/)
          .map((s) => s.trim().replace(/^"|"$/g, ''))
          .filter(Boolean);
        const attrStr = singleGroupMatch[4] || '';
        const { fxNames, fxChain } = this.parseFXChainFromAttributes(attrStr);
        groups.push({
          id,
          name,
          trackIds,
          volume: trackVolumes.get(id) ?? 100,
          pan: 0,
          fx: fxNames,
          fxChain,
        });
        for (const tId of trackIds) {
          const def = defsMap.get(tId);
          if (def) def.groupId = id;
        }
      }
    }

    const groupBlockHeaderRegex = /\bgroup\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*((?:@\{[^}]*\}|[^{])*)\{/gi;
    let groupBlockMatch: RegExpExecArray | null;
    while ((groupBlockMatch = groupBlockHeaderRegex.exec(cleanSource)) !== null) {
      const id = groupBlockMatch[1];
      const name = groupBlockMatch[2] || id;
      const attrStr = groupBlockMatch[3] || '';
      const bodyStartIdx = groupBlockMatch.index + groupBlockMatch[0].length;
      let braceDepth = 1;
      let cursor = bodyStartIdx;
      let inQuotes = false;
      while (cursor < cleanSource.length && braceDepth > 0) {
        const ch = cleanSource[cursor];
        if (ch === '"' && cleanSource[cursor - 1] !== '\\') {
          inQuotes = !inQuotes;
        } else if (!inQuotes) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth--;
        }
        cursor++;
      }
      const groupBody = cleanSource.slice(bodyStartIdx, Math.max(bodyStartIdx, cursor - 1));
      groupBlockHeaderRegex.lastIndex = cursor;
      if (groups.some((g) => g.id === id)) continue;

      const { fxNames, fxChain } = this.parseFXChainFromAttributes(attrStr);
      const trackIds: string[] = [];
      const memberDefRegex = /\bdef\s+([a-zA-Z0-9_]+)/gi;
      let memberMatch: RegExpExecArray | null;
      while ((memberMatch = memberDefRegex.exec(groupBody)) !== null) {
        const tId = memberMatch[1];
        trackIds.push(tId);
        const def = defsMap.get(tId);
        if (def) def.groupId = id;
      }
      groups.push({
        id,
        name,
        trackIds,
        volume: trackVolumes.get(id) ?? 100,
        pan: 0,
        fx: fxNames,
        fxChain,
      });
    }

    // 5c. Extract Groove Pool definitions: groove <id> "<Name>" @{ base: "1/16", quantize: 80, timing: 35, random: 10, velocity: 50 }
    const grooveRegex = /\bgroove\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*@\{([^}]*)\}/gi;
    let grooveMatch: RegExpExecArray | null;
    while ((grooveMatch = grooveRegex.exec(cleanSource)) !== null) {
      const id = grooveMatch[1];
      const name = grooveMatch[2] || id;
      const dict = this.parseDictionary(grooveMatch[3]);
      grooves.push({
        id,
        name,
        base: typeof dict.base === 'string' ? dict.base : '1/16',
        quantizePercent: typeof dict.quantize === 'number' ? dict.quantize : 100,
        timingPercent: typeof dict.timing === 'number' ? dict.timing : 0,
        randomPercent: typeof dict.random === 'number' ? dict.random : 0,
        velocityPercent: typeof dict.velocity === 'number' ? dict.velocity : 0,
      });
    }

    const [beatsStr, beatTypeStr] = (meta.time || '4/4').split('/');
    const capNum = parseInt(beatsStr, 10) || 4;
    const capDen = parseInt(beatTypeStr, 10) || 4;
    const capDiv = this.gcd(capNum, capDen);
    const measureCapacity = {
      numerator: capNum / capDiv,
      denominator: capDen / capDiv,
    };

    // 5d. Extract Arrangement Locators & Cue Landmarks:
    // Either `locator "Drop" at measure 17` or `cue climax "Climax" at 45s` / `at measure 9` / `at @anchor`
    const cues: CueDefinition[] = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      const locAtMatch = line.match(/^locator\s+(?:([a-zA-Z0-9_]+)\s+)?"([^"]+)"\s+(?:at\s+)?measure\s*=?\s*(\d+)/i);
      if (locAtMatch) {
        const name = locAtMatch[2];
        const id = locAtMatch[1] || name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        const measureNumber = Math.max(1, parseInt(locAtMatch[3], 10));
        const startWhole = (measureNumber - 1) * (measureCapacity.numerator / measureCapacity.denominator);
        locators.push({ id, name, measureNumber, startWhole });
        continue;
      }

      const cueMatch = line.match(
        /^cue\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s+(?:at\s+)?(@[a-zA-Z0-9_]+|measure\s+\d+|[0-9]+(?:\.[0-9]+)?(?:us|ms|s|m))/i
      );
      if (cueMatch) {
        const id = cueMatch[1];
        const name = cueMatch[2] || id;
        const targetRaw = cueMatch[3].trim();
        const secPerWhole = 240 / Math.max(20, meta.tempo || 120);
        if (targetRaw.startsWith('@')) {
          cues.push({ id, name, anchorRef: targetRaw.slice(1) });
        } else if (/^measure\s+(\d+)/i.test(targetRaw)) {
          const mNum = Math.max(1, parseInt(targetRaw.replace(/^measure\s+/i, ''), 10));
          const stW = (mNum - 1) * (measureCapacity.numerator / measureCapacity.denominator);
          cues.push({ id, name, measureNumber: mNum, atWhole: stW, atSeconds: stW * secPerWhole });
          locators.push({ id, name, measureNumber: mNum, startWhole: stW });
        } else {
          const atSec = parseChronometricLiteralToSeconds(targetRaw) ?? 0;
          const stW = atSec / secPerWhole;
          cues.push({ id, name, atSeconds: atSec, atWhole: stW });
          locators.push({
            id,
            name,
            measureNumber: Math.max(1, Math.floor(stW) + 1),
            startWhole: stW,
          });
        }
      }
    }
    if (cues.length > 0) meta.cues = cues;

    // 6. Parse measure blocks and maintain per-track/voice sticky serializers across measures
    const tuningConfig = {
      system: meta.tuning || '12tet',
      temperament: meta.temperament,
      masterTuneCents: meta.masterTune ?? 0,
      rootKey: meta.key || 'C',
      scaleName: meta.scale || 'chromatic',
      scaleLock: Boolean(meta.scaleLock),
      a4Hz: meta.a4Hz || 440.0,
    };

    const trackSerializers = new Map<string, ASTSerializer>();
    const getSerializer = (key: string): ASTSerializer => {
      if (!trackSerializers.has(key)) {
        const s = new ASTSerializer();
        s.configureTuning(tuningConfig);
        trackSerializers.set(key, s);
      }
      return trackSerializers.get(key)!;
    };

    const anchorDefsCollected: Array<{
      id: string;
      baseWhole: number;
      baseSec: number;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
      refAnchorId?: string;
    }> = [];
    const anchorBoundEventsCollected: Array<{
      event: AtomicEvent;
      refAnchorId: string;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
    }> = [];

    const measureHeaderRegex = /\bmeasure\s+(\d+)(?:\s*-\s*(\d+))?\s*\{/gi;
    let measureMatch: RegExpExecArray | null;
    const measureBlocks: Array<{ startNum: number; endNum: number; body: string }> = [];

    while ((measureMatch = measureHeaderRegex.exec(cleanSource)) !== null) {
      const startNum = parseInt(measureMatch[1], 10);
      const endNum = measureMatch[2] ? parseInt(measureMatch[2], 10) : startNum;
      const bodyStartIdx = measureMatch.index + measureMatch[0].length;
      let braceDepth = 1;
      let cursor = bodyStartIdx;
      let inQuotes = false;

      while (cursor < cleanSource.length && braceDepth > 0) {
        const ch = cleanSource[cursor];
        if (ch === '"' && cleanSource[cursor - 1] !== '\\') {
          inQuotes = !inQuotes;
        } else if (!inQuotes) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth--;
        }
        cursor++;
      }

      const measureBody = cleanSource.slice(bodyStartIdx, cursor - 1);
      measureHeaderRegex.lastIndex = cursor;
      measureBlocks.push({ startNum, endNum, body: measureBody });
    }

    const measureStartWholeMap = new Map<number, number>();
    let currentScoreTime = { numerator: 0, denominator: 1 };
    const cmpFrac = (
      a: { numerator: number; denominator: number },
      b: { numerator: number; denominator: number }
    ) => a.numerator * b.denominator - b.numerator * a.denominator;

    for (let blockIdx = 0; blockIdx < measureBlocks.length; blockIdx++) {
      const { startNum, endNum, body: measureBody } = measureBlocks[blockIdx];
      const nextStartNum =
        blockIdx + 1 < measureBlocks.length ? measureBlocks[blockIdx + 1].startNum : null;

      const measureMetaMatch = measureBody.match(/\bmeta\s*@\{([^}]*)\}/i);
      if (measureMetaMatch) {
        const parsedMeasureMeta = this.parseDictionary(measureMetaMatch[1]);
        if (typeof parsedMeasureMeta.tempo === 'number' && parsedMeasureMeta.tempo > 0) {
          if (!meta.tempoMap) meta.tempoMap = [];
          meta.tempoMap.push({
            startWhole: currentScoreTime.numerator / currentScoreTime.denominator,
            tempo: parsedMeasureMeta.tempo,
          });
        }
      }

      // Join wrapped multi-line note continuations & multiline blocks onto owning track lines
      const normalizedMeasureBody = this.foldMultilineTrackBody(measureBody);

      for (let mNum = startNum; mNum <= endNum; mNum++) {
        const measureStartTime = { ...currentScoreTime };
        let maxVoiceDurationInMeasure = { ...measureCapacity };
        let hasCanonicalAnchorTrack = false;
        let hasAllocatedMultiBarTrack = false;

        const headerGapBars =
          mNum === endNum && nextStartNum !== null && nextStartNum > endNum
            ? nextStartNum - endNum
            : null;
        const allocatedDuration =
          headerGapBars !== null && headerGapBars >= 2
            ? {
                numerator: measureCapacity.numerator * headerGapBars,
                denominator: measureCapacity.denominator,
              }
            : null;

        const recordVoiceDuration = (
          emittedEvents: AtomicEvent[],
          totalDuration: { numerator: number; denominator: number }
        ) => {
          const isAnchorVoice = emittedEvents.some(
            (e) => e.pitch && !e.pitch.isRest && !e.pitch.isSpacer
          );
          if (
            isAnchorVoice &&
            totalDuration.numerator * measureCapacity.denominator ===
              measureCapacity.numerator * totalDuration.denominator
          ) {
            hasCanonicalAnchorTrack = true;
          }
          if (
            allocatedDuration &&
            totalDuration.numerator * allocatedDuration.denominator ===
              allocatedDuration.numerator * totalDuration.denominator
          ) {
            hasAllocatedMultiBarTrack = true;
          }
          if (
            totalDuration.numerator * maxVoiceDurationInMeasure.denominator >
            maxVoiceDurationInMeasure.numerator * totalDuration.denominator
          ) {
            maxVoiceDurationInMeasure = totalDuration;
          }
        };

        const assignmentRegex =
          /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:(?:[ \t]+|(?=<\[|\{|$))(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
        let assignMatch: RegExpExecArray | null;

        while ((assignMatch = assignmentRegex.exec(normalizedMeasureBody)) !== null) {
          const trackId = assignMatch[1].trim();
          if (trackId.toLowerCase() === 'meta') continue;
          const rhs = assignMatch[2].trim();
          if (!rhs) continue;

          const trackDef = this.ensureTrackDefinition(trackId, defsMap, trackVolumes);

          if (
            (rhs.startsWith('<[') && rhs.endsWith(']>')) ||
            (rhs.startsWith('{') && rhs.endsWith('}'))
          ) {
            const innerRaw = rhs.startsWith('<[') ? rhs.slice(2, -2) : rhs.slice(1, -1);
            const innerVoices = innerRaw
              .split('|')
              .map((s) => s.trim())
              .filter(Boolean);
            innerVoices.forEach((voiceSegment, vIdx) => {
              const voiceLabelMatch = voiceSegment.match(/^([a-zA-Z0-9_]+)\s*:\s+([\s\S]*)$/);
              const voiceId = voiceLabelMatch ? voiceLabelMatch[1] : `v${vIdx + 1}`;
              const tokenStream = voiceLabelMatch ? voiceLabelMatch[2] : voiceSegment;
              const serializer = getSerializer(`${trackId}:${voiceId}`);
              const tokens = this.tokenizeVoiceStream(tokenStream);
              const { events, totalDuration } = this.parseVoiceTokensToEvents(
                tokens,
                serializer,
                trackDef,
                mNum,
                voiceId,
                measureStartTime,
                macros,
                true,
                {
                  containerType: 'measure',
                  referenceTempo: meta.tempo,
                  anchorDefsOut: anchorDefsCollected,
                  anchorBoundEventsOut: anchorBoundEventsCollected,
                }
              );
              allEvents.push(...events);
              recordVoiceDuration(events, totalDuration);
            });
          } else {
            const cleanRhs = rhs.replace(/\|$/, '').trim();
            const serializer = getSerializer(`${trackId}:v1`);
            const tokens = this.tokenizeVoiceStream(cleanRhs);
            const { events, totalDuration } = this.parseVoiceTokensToEvents(
              tokens,
              serializer,
              trackDef,
              mNum,
              'v1',
              measureStartTime,
              macros,
              true,
              {
                containerType: 'measure',
                referenceTempo: meta.tempo,
                anchorDefsOut: anchorDefsCollected,
                anchorBoundEventsOut: anchorBoundEventsCollected,
              }
            );
            allEvents.push(...events);
            recordVoiceDuration(events, totalDuration);
          }
        }

        const isExactMultiBarMacro =
          cmpFrac(maxVoiceDurationInMeasure, measureCapacity) > 0 &&
          (maxVoiceDurationInMeasure.numerator * measureCapacity.denominator) %
            (measureCapacity.numerator * maxVoiceDurationInMeasure.denominator) ===
            0;

        let effectiveMeasureAdvance: { numerator: number; denominator: number };
        if (allocatedDuration !== null) {
          // Case A: Spaced header (e.g. measure 21 -> measure 29, headerGapBars = 8)
          // Never collapse to 1 bar; ignore fractional overfills (Veto P-10)
          effectiveMeasureAdvance =
            cmpFrac(maxVoiceDurationInMeasure, allocatedDuration) > 0 &&
            isExactMultiBarMacro &&
            !hasAllocatedMultiBarTrack &&
            !hasCanonicalAnchorTrack
              ? maxVoiceDurationInMeasure
              : allocatedDuration;
        } else if (startNum === endNum && nextStartNum === null) {
          // Case B: Final single-measure block (Veto P-10: range blocks use Case C uniformly)
          if (isExactMultiBarMacro) {
            effectiveMeasureAdvance = maxVoiceDurationInMeasure;
          } else if (hasCanonicalAnchorTrack) {
            effectiveMeasureAdvance = measureCapacity;
          } else {
            effectiveMeasureAdvance = maxVoiceDurationInMeasure;
          }
        } else {
          // Case C: Consecutive single-bar measure or range block
          if (isExactMultiBarMacro && !hasCanonicalAnchorTrack) {
            effectiveMeasureAdvance = maxVoiceDurationInMeasure;
          } else if (hasCanonicalAnchorTrack) {
            effectiveMeasureAdvance = measureCapacity;
          } else {
            effectiveMeasureAdvance = maxVoiceDurationInMeasure;
          }
        }

        measureStartWholeMap.set(
          mNum,
          measureStartTime.numerator / Math.max(1, measureStartTime.denominator)
        );
        currentScoreTime = this.addFractions(measureStartTime, effectiveMeasureAdvance);
      }
    }

    // Reconcile measure-based locators & cues against exact measureStartWholeMap (Veto P-10)
    if (measureStartWholeMap.size > 0) {
      const secPerWholeBase = 240 / Math.max(20, meta.tempo || 120);
      for (const loc of locators) {
        if (measureStartWholeMap.has(loc.measureNumber)) {
          loc.startWhole = measureStartWholeMap.get(loc.measureNumber)!;
        }
      }
      for (const cue of cues) {
        if (cue.measureNumber !== undefined && measureStartWholeMap.has(cue.measureNumber)) {
          cue.atWhole = measureStartWholeMap.get(cue.measureNumber)!;
          cue.atSeconds = cue.atWhole * secPerWholeBase;
        }
      }
    }

    // 6b. Parse Non-Measure Containers (`flow`, `timeline`, `loop`, `box`)
    currentScoreTime = this.parseNonMeasureContainers(
      cleanSource,
      meta,
      defsMap,
      trackVolumes,
      tuningConfig,
      macros,
      currentScoreTime,
      allEvents,
      anchorDefsCollected,
      anchorBoundEventsCollected
    );

    // 6c. Topological DAG Resolution for Cross-Track `%anchor` / `@anchor` Dependencies
    this.resolveTemporalAnchorsDAG(
      meta,
      anchorDefsCollected,
      anchorBoundEventsCollected,
      diagnostics
    );

    // 7. Parse standalone Session/Arrangement `clip` blocks:
    // clip <id> "<Name>" track=<trackId> scene=<N> bars=<B> follow=@{...} { ... }
    const clipHeaderRegex = /\bclip\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*((?:@\{[^}]*\}|[^{])*)\{/gi;
    let clipMatch: RegExpExecArray | null;
    while ((clipMatch = clipHeaderRegex.exec(cleanSource)) !== null) {
      const clipId = clipMatch[1];
      const clipName = clipMatch[2] || clipId;
      const attrStr = clipMatch[3] || '';
      const bodyStartIdx = clipMatch.index + clipMatch[0].length;
      let braceDepth = 1;
      let cursor = bodyStartIdx;
      let inQuotes = false;

      while (cursor < cleanSource.length && braceDepth > 0) {
        const ch = cleanSource[cursor];
        if (ch === '"' && cleanSource[cursor - 1] !== '\\') inQuotes = !inQuotes;
        else if (!inQuotes) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth--;
        }
        cursor++;
      }

      const clipBody = cleanSource.slice(bodyStartIdx, cursor - 1).trim();
      clipHeaderRegex.lastIndex = cursor;

      const trackAttr = attrStr.match(/\btrack\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
      const sceneAttr = attrStr.match(/\bscene\s*=\s*(\d+)/i);
      const barsAttr = attrStr.match(/\bbars\s*=\s*(\d+)/i);
      const loopAttr = attrStr.match(/\bloop\s*=\s*(true|false)/i);
      const srcAttr = attrStr.match(/\bsrc\s*=\s*"([^"]+)"/i);
      const warpAttr = attrStr.match(/\bwarp\s*=\s*("[^"]+"|[a-zA-Z0-9_]+)/i);
      const transposeAttr = attrStr.match(/\b(?:transpose|pitch)\s*=\s*(-?\d+(?:\.\d+)?)/i);
      const gainAttr = attrStr.match(/\bgain\s*=\s*(-?\d+(?:\.\d+)?)/i);
      const followAttr = attrStr.match(/\bfollow(?:_action)?\s*=\s*@\{([^}]*)\}/i);

      const trackId = trackAttr ? trackAttr[1].replace(/^"|"$/g, '') : 'pno';
      const sceneIndex = sceneAttr ? parseInt(sceneAttr[1], 10) : undefined;
      const trackDef = this.ensureTrackDefinition(trackId, defsMap, trackVolumes);

      const clipSerializer = new ASTSerializer();
      clipSerializer.configureTuning(tuningConfig);
      const cleanBody = clipBody.replace(/^[a-zA-Z0-9_]+\s*:\s+/, '').replace(/\|$/, '').trim();
      const clipTokens = this.tokenizeVoiceStream(cleanBody);
      const { events: clipEvents, totalDuration } = this.parseVoiceTokensToEvents(
        clipTokens,
        clipSerializer,
        trackDef,
        sceneIndex ?? 1,
        'v1',
        { numerator: 0, denominator: 1 },
        macros,
        true
      );

      for (const ev of clipEvents) {
        ev.clipId = clipId;
        ev.sceneIndex = sceneIndex;
      }

      const computedBars = Math.max(
        1,
        Math.round(
          (totalDuration.numerator / totalDuration.denominator) /
            (measureCapacity.numerator / measureCapacity.denominator)
        ) || 1
      );

      const warpRaw = warpAttr ? warpAttr[1].replace(/^"|"$/g, '').toLowerCase() : undefined;
      const warpMode =
        warpRaw === 'beats' ||
        warpRaw === 'tones' ||
        warpRaw === 'texture' ||
        warpRaw === 'repitch' ||
        warpRaw === 'complex' ||
        warpRaw === 'complex_pro'
          ? (warpRaw as WarpMode)
          : undefined;

      const clipDef: ClipDefinition = {
        id: clipId,
        name: clipName,
        trackId,
        sceneIndex,
        bars: barsAttr ? parseInt(barsAttr[1], 10) : computedBars,
        loop: loopAttr ? loopAttr[1].toLowerCase() === 'true' : true,
        src: srcAttr ? srcAttr[1] : trackDef.src,
        warpMode,
        pitchShiftSt: transposeAttr ? parseFloat(transposeAttr[1]) : undefined,
        gainDb: gainAttr ? parseFloat(gainAttr[1]) : undefined,
        followAction: followAttr ? this.parseFollowActionDict(this.parseDictionary(followAttr[1])) : undefined,
        events: this.mergeTiedEvents(clipEvents),
      };

      clips.push(clipDef);

      if (sceneIndex !== undefined) {
        let existingScene = scenes.find((s) => s.index === sceneIndex);
        if (!existingScene) {
          existingScene = { index: sceneIndex, name: `Scene ${sceneIndex}`, clipIds: [] };
          scenes.push(existingScene);
        }
        if (!existingScene.clipIds.includes(clipId)) {
          existingScene.clipIds.push(clipId);
        }
      }
    }

    // 8. Parse Session View `scene` blocks:
    // scene 1 "Intro" @{ tempo: 120 } { lead: c4:4 e4:4 g4:2 | drums: k:4 s:4 k:4 s:4 }
    const sceneHeaderRegex = /\bscene\s+(\d+)\s*(?:"([^"]*)")?\s*(?:@\{([^}]*)\})?\s*\{/gi;
    let sceneMatch: RegExpExecArray | null;
    const hasExplicitMeasures = allEvents.length > 0;
    let sceneTimelineCursor = { ...currentScoreTime };

    while ((sceneMatch = sceneHeaderRegex.exec(cleanSource)) !== null) {
      const sceneIndex = parseInt(sceneMatch[1], 10);
      const sceneName = sceneMatch[2] || `Scene ${sceneIndex}`;
      const sceneMetaDict = sceneMatch[3] ? this.parseDictionary(sceneMatch[3]) : {};

      const bodyStartIdx = sceneMatch.index + sceneMatch[0].length;
      let braceDepth = 1;
      let cursor = bodyStartIdx;
      let inQuotes = false;

      while (cursor < cleanSource.length && braceDepth > 0) {
        const ch = cleanSource[cursor];
        if (ch === '"' && cleanSource[cursor - 1] !== '\\') inQuotes = !inQuotes;
        else if (!inQuotes) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth--;
        }
        cursor++;
      }

      const sceneBody = cleanSource.slice(bodyStartIdx, cursor - 1);
      sceneHeaderRegex.lastIndex = cursor;

      let sceneObj = scenes.find((s) => s.index === sceneIndex);
      if (!sceneObj) {
        sceneObj = {
          index: sceneIndex,
          name: sceneName,
          tempo: typeof sceneMetaDict.tempo === 'number' ? sceneMetaDict.tempo : undefined,
          time: typeof sceneMetaDict.time === 'string' ? sceneMetaDict.time : undefined,
          clipIds: [],
        };
        scenes.push(sceneObj);
      } else {
        sceneObj.name = sceneName;
        if (typeof sceneMetaDict.tempo === 'number') sceneObj.tempo = sceneMetaDict.tempo;
        if (typeof sceneMetaDict.time === 'string') sceneObj.time = sceneMetaDict.time;
      }

      let maxSceneDuration = { ...measureCapacity };
      const normalizedSceneBody = this.foldMultilineTrackBody(sceneBody);
      const assignmentRegex =
        /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:(?:[ \t]+|(?=<\[|\{|$))(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
      let assignMatch: RegExpExecArray | null;

      while ((assignMatch = assignmentRegex.exec(normalizedSceneBody)) !== null) {
        const trackId = assignMatch[1].trim();
        if (trackId.toLowerCase() === 'meta') continue;
        let rhs = assignMatch[2].trim();
        if (!rhs) continue;

        // Extract optional inline follow action dictionary: @follow @{ bars: 4, actionA: "next", chanceA: 80 }
        let inlineFollow: FollowActionConfig | undefined;
        const followInlineMatch = rhs.match(/@follow\s*@\{([^}]*)\}/i);
        if (followInlineMatch) {
          inlineFollow = this.parseFollowActionDict(this.parseDictionary(followInlineMatch[1]));
          rhs = rhs.replace(followInlineMatch[0], '').trim();
        }

        const trackDef = this.ensureTrackDefinition(trackId, defsMap, trackVolumes);
        const clipId = `scene_${sceneIndex}_${trackId}`;
        const clipEvents: AtomicEvent[] = [];
        let trackClipDuration = { numerator: 0, denominator: 1 };

        if (
          (rhs.startsWith('<[') && rhs.endsWith(']>')) ||
          (rhs.startsWith('{') && rhs.endsWith('}'))
        ) {
          const innerRaw = rhs.startsWith('<[') ? rhs.slice(2, -2) : rhs.slice(1, -1);
          const innerVoices = innerRaw
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean);
          innerVoices.forEach((voiceSegment, vIdx) => {
            const voiceLabelMatch = voiceSegment.match(/^([a-zA-Z0-9_]+)\s*:\s+([\s\S]*)$/);
            const voiceId = voiceLabelMatch ? voiceLabelMatch[1] : `v${vIdx + 1}`;
            const tokenStream = voiceLabelMatch ? voiceLabelMatch[2] : voiceSegment;
            const serializer = new ASTSerializer();
            serializer.configureTuning(tuningConfig);
            const tokens = this.tokenizeVoiceStream(tokenStream);
            const { events, totalDuration } = this.parseVoiceTokensToEvents(
              tokens,
              serializer,
              trackDef,
              sceneIndex,
              voiceId,
              { numerator: 0, denominator: 1 },
              macros,
              true
            );
            clipEvents.push(...events);
            if (
              totalDuration.numerator * trackClipDuration.denominator >
              trackClipDuration.numerator * totalDuration.denominator
            ) {
              trackClipDuration = totalDuration;
            }
          });
        } else {
          const cleanRhs = rhs.replace(/\|$/, '').trim();
          const serializer = new ASTSerializer();
          serializer.configureTuning(tuningConfig);
          const tokens = this.tokenizeVoiceStream(cleanRhs);
          const { events, totalDuration } = this.parseVoiceTokensToEvents(
            tokens,
            serializer,
            trackDef,
            sceneIndex,
            'v1',
            { numerator: 0, denominator: 1 },
            macros,
            true
          );
          clipEvents.push(...events);
          trackClipDuration = totalDuration;
        }

        for (const ev of clipEvents) {
          ev.clipId = clipId;
          ev.sceneIndex = sceneIndex;
        }

        const mergedClipEvents = this.mergeTiedEvents(clipEvents);
        const bars = Math.max(
          1,
          Math.round(
            (trackClipDuration.numerator / trackClipDuration.denominator) /
              (measureCapacity.numerator / measureCapacity.denominator)
          ) || 1
        );

        clips.push({
          id: clipId,
          name: `${sceneName} - ${trackDef.name}`,
          trackId,
          sceneIndex,
          bars,
          loop: true,
          src: trackDef.src,
          followAction: inlineFollow,
          events: mergedClipEvents,
        });
        sceneObj.clipIds.push(clipId);

        if (
          trackClipDuration.numerator * maxSceneDuration.denominator >
          maxSceneDuration.numerator * trackClipDuration.denominator
        ) {
          maxSceneDuration = trackClipDuration;
        }

        // If the document is written purely in Session `scene` blocks without `measure` blocks,
        // also project scene events onto the linear playback timeline so Play works out of the box.
        if (!hasExplicitMeasures) {
          for (const ev of mergedClipEvents) {
            const timelineOffset = ev.startTime
              ? this.addFractions(sceneTimelineCursor, ev.startTime)
              : { ...sceneTimelineCursor };
            allEvents.push({
              ...ev,
              startTime: timelineOffset,
            });
          }
        }
      }

      if (!hasExplicitMeasures) {
        sceneTimelineCursor = this.addFractions(sceneTimelineCursor, maxSceneDuration);
      }
    }

    // If a score contains only standalone `clip` blocks (and no `measure` or `scene` blocks),
    // project the clips onto the main timeline so linear Play / Export WAV still works.
    if (allEvents.length === 0 && clips.length > 0) {
      for (const clip of clips) {
        for (const ev of clip.events) {
          allEvents.push({ ...ev });
        }
      }
    }

    scenes.sort((a, b) => a.index - b.index);
    locators.sort((a, b) => a.startWhole - b.startWhole);

    // Veto P-05: attach exact CRLF source locations BEFORE merging ties
    this.attachSourceLocations(spanSource, allEvents);
    const mergedEvents = this.mergeTiedEvents(allEvents);
    const glideCandidates = mergedEvents.filter(
      (ev) => !(ev.physics?.portamento && ev.style !== 'synth')
    );
    ContinuousSynthEngine.linkPolyphonicChordGlides(glideCandidates);
    const automationLanes = compileAutomationLanes(mergedEvents);

    return {
      version,
      meta,
      defs: Array.from(defsMap.values()),
      groups,
      scenes,
      clips,
      locators,
      grooves,
      automationLanes,
      events: mergedEvents,
      diagnostics,
    };
  }

  /**
   * O(S + L + E) CRLF-exact source-span indexer (Vetoes P-02..P-06).
   * Preserves exact raw `\r\n` character offsets, partitions lines per `(measure, trackId)` in one
   * pass, lazily tokenizes each track slice once (splitting polyphonic `<[ ... ]>` / `{ ... }`
   * delimiters and fused tokens), and binds events via binary search without cross-track leaks.
   */
  private attachSourceLocations(rawSource: string, events: AtomicEvent[]): void {
    if (!rawSource || events.length === 0) return;

    // Stage 1: Raw-offset line table (preserving exact CRLF byte offsets) + quote-aware comment strip
    const lines: string[] = [];
    const lineStarts: number[] = [];
    const strippedLines: string[] = [];
    let lineStart = 0;

    for (let i = 0; i <= rawSource.length; i++) {
      const ch = i < rawSource.length ? rawSource.charCodeAt(i) : 10;
      if (ch === 10 || i === rawSource.length) {
        const end = i > lineStart && rawSource.charCodeAt(i - 1) === 13 ? i - 1 : i;
        const lineText = rawSource.slice(lineStart, end);
        lineStarts.push(lineStart);
        lines.push(lineText);

        let cutIdx = lineText.length;
        let inQuotes = false;
        for (let c = 0; c < lineText.length; c++) {
          const chStr = lineText[c];
          if (chStr === '"' && lineText[c - 1] !== '\\') {
            inQuotes = !inQuotes;
          } else if (!inQuotes && c + 1 < lineText.length) {
            if (
              (chStr === '%' && lineText[c + 1] === '%') ||
              (chStr === '/' && lineText[c + 1] === '/')
            ) {
              cutIdx = c;
              break;
            }
          }
        }
        strippedLines.push(cutIdx === lineText.length ? lineText : lineText.slice(0, cutIdx));
        lineStart = i + 1;
      }
    }

    interface TrackLineSlice {
      lineIdx: number;
      colStart: number;
      text: string;
    }

    const measureTrackSlices = new Map<number, Map<string, TrackLineSlice[]>>();
    const globalTrackSlices = new Map<string, TrackLineSlice[]>();

    const updatePolyDepth = (segment: string, initialDepth: number): number => {
      let depth = initialDepth;
      let inQuotes = false;
      let parenDepth = 0;
      let dictDepth = 0;
      for (let k = 0; k < segment.length; k++) {
        const ch = segment[k];
        if (ch === '"' && segment[k - 1] !== '\\') {
          inQuotes = !inQuotes;
          continue;
        }
        if (inQuotes) continue;
        if (ch === '(') {
          parenDepth++;
        } else if (ch === ')') {
          parenDepth = Math.max(0, parenDepth - 1);
        } else if (parenDepth === 0) {
          if (ch === '@' && segment[k + 1] === '{') {
            dictDepth++;
            k++;
          } else if (dictDepth > 0 && ch === '{') {
            dictDepth++;
          } else if (dictDepth > 0 && ch === '}') {
            dictDepth--;
          } else if (ch === '<' && segment[k + 1] === '[') {
            depth++;
            k++;
          } else if (ch === ']' && segment[k + 1] === '>') {
            depth = Math.max(0, depth - 1);
            k++;
          } else if (ch === '{') {
            depth++;
          } else if (ch === '}') {
            depth = Math.max(0, depth - 1);
          }
        }
      }
      return depth;
    };

    const countUnquotedBraces = (line: string): number => {
      let delta = 0;
      let inQuotes = false;
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === '"' && line[c - 1] !== '\\') {
          inQuotes = !inQuotes;
        } else if (!inQuotes) {
          if (ch === '{') delta++;
          else if (ch === '}') delta--;
        }
      }
      return delta;
    };

    const pushSlice = (map: Map<string, TrackLineSlice[]>, key: string, slice: TrackLineSlice) => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(slice);
    };

    // Stage 2: Single-pass balanced-brace measure & track partitioning
    const measureHeaderLineRegex = /^\s*measure\s+(\d+)(?:\s*-\s*(\d+))?\s*\{/i;
    const skipBlockStartRegex = /^\s*(?:meta\s*@\{|macro\b|groove\b|\$[a-zA-Z0-9_]+\s*=?\s*\{)/i;
    const trackAssignRegex = /^([ \t]*)([a-zA-Z0-9_]+)[ \t]*:(?:[ \t]+|(?=<\[|\{|$))/;
    const reservedMeasureKeywords = new Set(['meta', 'locator', 'cue', 'measure']);
    const reservedGlobalKeywords = new Set([
      'def',
      'def_return',
      'return',
      'meta',
      'var',
      'macro',
      'group',
      'locator',
      'groove',
      'cue',
      'scene',
      'clip',
      'tenuto',
      'measure',
      'flow',
      'timeline',
      'loop',
      'box',
    ]);

    let skipBlockDepth = 0;
    let currentGlobalTrackId: string | null = null;
    let globalPolyDepth = 0;

    for (let i = 0; i < strippedLines.length; i++) {
      const cleanLine = strippedLines[i];

      if (skipBlockDepth > 0) {
        skipBlockDepth = Math.max(0, skipBlockDepth + countUnquotedBraces(cleanLine));
        continue;
      }

      const m = cleanLine.match(measureHeaderLineRegex);
      if (m) {
        currentGlobalTrackId = null;
        globalPolyDepth = 0;
        const startM = parseInt(m[1], 10);
        const endM = m[2] ? parseInt(m[2], 10) : startM;

        let braceDepth = 0;
        let endIdx = strippedLines.length - 1;
        for (let j = i; j < strippedLines.length; j++) {
          braceDepth += countUnquotedBraces(strippedLines[j]);
          if (j >= i && braceDepth <= 0) {
            endIdx = j;
            break;
          }
        }

        const trackMap = new Map<string, TrackLineSlice[]>();
        let currentTrackId: string | null = null;
        let polyDepth = 0;

        for (let j = i; j <= endIdx; j++) {
          let lineContent = strippedLines[j];
          let sliceOffset = 0;

          if (j === i) {
            const openBrace = lineContent.indexOf('{');
            if (openBrace !== -1) {
              sliceOffset = openBrace + 1;
              lineContent = lineContent.slice(openBrace + 1);
            }
          }
          if (j === endIdx) {
            const closeBrace = lineContent.lastIndexOf('}');
            if (closeBrace !== -1) {
              lineContent = lineContent.slice(0, closeBrace);
            }
          }

          if (!lineContent.trim()) continue;

          if (polyDepth === 0) {
            const tm = lineContent.match(trackAssignRegex);
            if (tm) {
              const kw = tm[2].toLowerCase();
              if (reservedMeasureKeywords.has(kw)) {
                currentTrackId = null;
                continue;
              }
              currentTrackId = kw;
              const rest = lineContent.slice(tm[0].length);
              pushSlice(trackMap, currentTrackId, {
                lineIdx: j,
                colStart: sliceOffset + tm[0].length,
                text: rest,
              });
              polyDepth = updatePolyDepth(rest, 0);
              continue;
            }
          }

          if (
            currentTrackId !== null &&
            !(polyDepth === 0 && /^\s*(?:meta|locator|cue)\b/i.test(lineContent))
          ) {
            pushSlice(trackMap, currentTrackId, {
              lineIdx: j,
              colStart: sliceOffset,
              text: lineContent,
            });
            polyDepth = updatePolyDepth(lineContent, polyDepth);
          }
        }

        for (let mNum = startM; mNum <= endM; mNum++) {
          measureTrackSlices.set(mNum, trackMap);
        }

        i = endIdx;
        continue;
      }

      // Skip top-level `meta @{...}`, `macro ... {...}`, `groove ... @{...}` bodies (Veto P-06)
      if (skipBlockStartRegex.test(cleanLine)) {
        currentGlobalTrackId = null;
        globalPolyDepth = 0;
        const delta = countUnquotedBraces(cleanLine);
        if (delta > 0) skipBlockDepth = delta;
        continue;
      }

      if (globalPolyDepth === 0) {
        const gMatch = cleanLine.match(trackAssignRegex);
        if (gMatch) {
          const kw = gMatch[2].toLowerCase();
          if (!reservedGlobalKeywords.has(kw)) {
            currentGlobalTrackId = kw;
            const rest = cleanLine.slice(gMatch[0].length);
            pushSlice(globalTrackSlices, kw, {
              lineIdx: i,
              colStart: gMatch[0].length,
              text: rest,
            });
            globalPolyDepth = updatePolyDepth(rest, 0);
          } else {
            currentGlobalTrackId = null;
          }
          continue;
        }
      }

      if (currentGlobalTrackId !== null) {
        const trimmedGlobal = cleanLine.trim();
        if (!trimmedGlobal) continue;
        if (
          globalPolyDepth === 0 &&
          (/^\s*(?:def|def_return|return|meta|var|macro|group|locator|groove|cue|scene|clip|tenuto|measure|flow|timeline|loop|box)\b/i.test(
            cleanLine
          ) ||
            trimmedGlobal === '}')
        ) {
          currentGlobalTrackId = null;
          continue;
        }
        const closeBraceIdx = globalPolyDepth === 0 ? cleanLine.lastIndexOf('}') : -1;
        if (closeBraceIdx !== -1 && cleanLine.slice(closeBraceIdx + 1).trim() === '') {
          const beforeBrace = cleanLine.slice(0, closeBraceIdx);
          if (beforeBrace.trim()) {
            pushSlice(globalTrackSlices, currentGlobalTrackId, {
              lineIdx: i,
              colStart: 0,
              text: beforeBrace,
            });
          }
          currentGlobalTrackId = null;
        } else {
          pushSlice(globalTrackSlices, currentGlobalTrackId, {
            lineIdx: i,
            colStart: 0,
            text: cleanLine,
          });
          globalPolyDepth = updatePolyDepth(cleanLine, globalPolyDepth);
        }
      }
    }

    if (measureTrackSlices.size === 0) {
      for (let i = 0; i < strippedLines.length; i++) {
        if (strippedLines[i].trim()) {
          pushSlice(globalTrackSlices, '__sketch__', {
            lineIdx: i,
            colStart: 0,
            text: strippedLines[i],
          });
        }
      }
    }

    // Stage 3: Lazy per-(measure, track) token indexing & O(log k) binary-search attachment
    interface IndexedTokenSpan {
      token: string;
      lineIdx: number;
      colIdx: number;
      offset: number;
      voiceId: string | null;
    }
    interface TrackTokenIndex {
      tokens: IndexedTokenSpan[];
      byText: Map<string, number[]>;
    }

    const tokenIndexCache = new Map<string, TrackTokenIndex>();

    const buildTrackTokenIndex = (slices: TrackLineSlice[]): TrackTokenIndex => {
      const tokens: IndexedTokenSpan[] = [];
      const byText = new Map<string, number[]>();

      const addSpan = (
        tokText: string,
        lineIdx: number,
        colIdx: number,
        voiceId: string | null
      ) => {
        if (!tokText) return;
        const offset = (lineStarts[lineIdx] ?? 0) + colIdx;
        const idx = tokens.length;
        tokens.push({ token: tokText, lineIdx, colIdx, offset, voiceId });
        const pushKey = (key: string) => {
          let arr = byText.get(key);
          if (!arr) {
            arr = [];
            byText.set(key, arr);
          }
          arr.push(idx);
        };
        pushKey(tokText);
        if (tokText.endsWith('~') && tokText.length > 1) {
          pushKey(tokText.slice(0, -1));
        }
      };

      const emitRawSpan = (
        rawText: string,
        lineIdx: number,
        colIdx: number,
        voiceId: string | null
      ) => {
        let tok = rawText;
        let col = colIdx;
        while (tok.startsWith('<(') && tok.length > 2) {
          tok = tok.slice(2);
          col += 2;
        }
        while (tok.endsWith(')>') && tok.length > 2) {
          tok = tok.slice(0, -2);
        }
        if (!tok) return;

        const isEuclidParens =
          /^\(([^()\s]+)\):(\d+)\/(\d+)(?::(\d+\.?))?((?:\.[a-zA-Z_].*)?)$/.test(tok);
        const tupletMatch = !isEuclidParens
          ? tok.match(/^\((.+)\):(\d+)\/(\d+)((?:\.[a-zA-Z_].*)?)$/)
          : null;
        if (tupletMatch) {
          const innerStream = tupletMatch[1];
          const innerBaseCol = col + 1;
          let iStart = -1;
          let iBracket = 0;
          let iParen = 0;
          let iBrace = 0;
          let iQuotes = false;
          const flushInner = (endPos: number) => {
            if (iStart === -1) return;
            const innerTok = innerStream.slice(iStart, endPos);
            const innerCol = innerBaseCol + iStart;
            iStart = -1;
            if (innerTok) {
              emitRawSpan(innerTok, lineIdx, innerCol, voiceId);
            }
          };
          for (let k = 0; k < innerStream.length; k++) {
            const c = innerStream[k];
            if (c === '"' && innerStream[k - 1] !== '\\') iQuotes = !iQuotes;
            if (!iQuotes) {
              if (c === '[') iBracket++;
              else if (c === ']') iBracket = Math.max(0, iBracket - 1);
              else if (c === '(' && innerStream[k - 1] !== '<') iParen++;
              else if (c === ')' && innerStream[k + 1] !== '>') iParen = Math.max(0, iParen - 1);
              else if (c === '{') iBrace++;
              else if (c === '}') iBrace = Math.max(0, iBrace - 1);
            }
            if (/\s/.test(c) && !iQuotes && iBracket === 0 && iParen === 0 && iBrace === 0) {
              flushInner(k);
            } else if (iStart === -1) {
              iStart = k;
            }
          }
          flushInner(innerStream.length);
          return;
        }

        const fused = tok.match(DocumentParser.FUSED_TOKEN_REGEX);
        if (fused) {
          addSpan(fused[1], lineIdx, col, voiceId);
          addSpan(fused[2], lineIdx, col + fused[1].length, voiceId);
        } else {
          addSpan(tok, lineIdx, col, voiceId);
        }
      };

      let polyStack = 0;
      let transformBraceDepth = 0;
      let voiceOrdinal = 1;
      let currentVoiceId: string | null = null;

      for (const slice of slices) {
        const text = slice.text;
        let tokStart = -1;
        let inQuotes = false;
        let parenDepth = 0;
        let bracketDepth = 0;
        let dictDepth = 0;

        const flushToken = (endPos: number) => {
          if (tokStart === -1) return;
          const raw = text.slice(tokStart, endPos);
          const col = slice.colStart + tokStart;
          tokStart = -1;
          if (!raw) return;

          if (polyStack > 0 && /^[a-zA-Z0-9_]+:$/.test(raw)) {
            currentVoiceId = raw.slice(0, -1);
            return;
          }

          emitRawSpan(raw, slice.lineIdx, col, polyStack > 0 ? currentVoiceId : null);
        };

        for (let p = 0; p < text.length; p++) {
          const ch = text[p];
          if (ch === '"' && text[p - 1] !== '\\') {
            if (transformBraceDepth === 0 && tokStart === -1) tokStart = p;
            inQuotes = !inQuotes;
            continue;
          }
          if (inQuotes) continue;

          if (transformBraceDepth > 0) {
            if (ch === '{') {
              transformBraceDepth++;
            } else if (ch === '}') {
              transformBraceDepth--;
            }
            continue;
          }

          if (parenDepth === 0 && bracketDepth === 0 && dictDepth === 0) {
            // Polyphonic container delimiters `<[`, `]>`, `|`, and non-`@` `{`/`}`
            if (ch === '<' && text[p + 1] === '[') {
              flushToken(p);
              polyStack++;
              if (polyStack === 1) {
                voiceOrdinal = 1;
                currentVoiceId = 'v1';
              }
              p++;
              continue;
            }
            if (ch === ']' && text[p + 1] === '>') {
              flushToken(p);
              polyStack = Math.max(0, polyStack - 1);
              if (polyStack === 0) currentVoiceId = null;
              p++;
              continue;
            }
            if (ch === '|') {
              flushToken(p);
              if (polyStack > 0) {
                voiceOrdinal++;
                currentVoiceId = `v${voiceOrdinal}`;
              }
              continue;
            }
            if (ch === '{' && text[p - 1] !== '@') {
              flushToken(p);
              const prev1 = tokens.length >= 1 ? tokens[tokens.length - 1].token : '';
              const prev2 = tokens.length >= 2 ? tokens[tokens.length - 2].token.toLowerCase() : '';
              const isTransformBlock =
                prev1.toLowerCase() === 'rev' ||
                ((prev2 === 'repeat' || prev2 === 'fast' || prev2 === 'slow') &&
                  /^\d+(?:\.\d+)?$/.test(prev1));
              if (isTransformBlock) {
                transformBraceDepth = 1;
              } else {
                polyStack++;
                if (polyStack === 1) {
                  voiceOrdinal = 1;
                  currentVoiceId = 'v1';
                }
              }
              continue;
            }
            if (ch === '}') {
              flushToken(p);
              polyStack = Math.max(0, polyStack - 1);
              if (polyStack === 0) currentVoiceId = null;
              continue;
            }
            if (ch === ' ' || ch === '\t') {
              flushToken(p);
              continue;
            }
          }

          if (tokStart === -1) tokStart = p;

          if (ch === '@' && text[p + 1] === '{') {
            dictDepth++;
            p++;
          } else if (dictDepth > 0 && ch === '{') {
            dictDepth++;
          } else if (dictDepth > 0 && ch === '}') {
            dictDepth--;
          } else if (ch === '(' && text[p - 1] !== '<') {
            parenDepth++;
          } else if (ch === ')' && text[p + 1] !== '>') {
            parenDepth = Math.max(0, parenDepth - 1);
          } else if (ch === '[') {
            bracketDepth++;
          } else if (ch === ']') {
            bracketDepth = Math.max(0, bracketDepth - 1);
          }
        }

        flushToken(text.length);
      }

      return { tokens, byText };
    };

    const getTokenIndex = (
      mNum: number,
      tIdLower: string,
      containerType?: AtomicEvent['containerType']
    ): TrackTokenIndex | null => {
      const mSlices = measureTrackSlices.get(mNum)?.get(tIdLower);
      if (mSlices && mSlices.length > 0) {
        const cacheKey = `m::${mNum}::${tIdLower}`;
        let idx = tokenIndexCache.get(cacheKey);
        if (!idx) {
          idx = buildTrackTokenIndex(mSlices);
          tokenIndexCache.set(cacheKey, idx);
        }
        return idx;
      }

      if (measureTrackSlices.size === 0 || (containerType && containerType !== 'measure')) {
        const gSlices = globalTrackSlices.get(tIdLower) ?? globalTrackSlices.get('__sketch__');
        if (gSlices && gSlices.length > 0) {
          const cacheKey = globalTrackSlices.has(tIdLower) ? `g::${tIdLower}` : 'g::__sketch__';
          let idx = tokenIndexCache.get(cacheKey);
          if (!idx) {
            idx = buildTrackTokenIndex(gSlices);
            tokenIndexCache.set(cacheKey, idx);
          }
          return idx;
        }
      }

      return null;
    };

    const cursorPositions = new Map<string, number>();
    const groupSpans = new Map<
      number,
      { rawToken: string; line: number; col: number; offset: number; endOffset: number }
    >();
    const lastChordSpan = new Map<
      string,
      { rawToken: string; startWhole: number; line: number; col: number; offset: number }
    >();

    for (const ev of events) {
      const tokenStr = ev.rawToken;
      if (!tokenStr || ev.fromMacro) continue;

      const groupId = this.eventSourceGroupIds.get(ev);
      if (groupId !== undefined) {
        const cached = groupSpans.get(groupId);
        if (cached && cached.rawToken === tokenStr) {
          ev.line = cached.line;
          ev.col = cached.col;
          ev.sourceStartOffset = cached.offset;
          ev.sourceEndOffset = cached.endOffset;
          continue;
        }
      }

      const mNum = ev.measureNumber || 1;
      const tIdLower = (ev.trackId || 'pno').toLowerCase();
      const vId = ev.voiceId || 'v1';
      const cursorKey = `${mNum}::${tIdLower}::${vId}`;
      const stWhole = ev.startTime
        ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
        : 0;

      // Fallback simultaneous chord span reuse when no explicit token group id exists
      const prevChord = lastChordSpan.get(cursorKey);
      if (
        prevChord &&
        tokenStr.startsWith('[') &&
        prevChord.rawToken === tokenStr &&
        Math.abs(prevChord.startWhole - stWhole) < 1e-6
      ) {
        ev.line = prevChord.line;
        ev.col = prevChord.col;
        ev.sourceStartOffset = prevChord.offset;
        ev.sourceEndOffset = prevChord.offset + tokenStr.length;
        continue;
      }

      const index = getTokenIndex(mNum, tIdLower, ev.containerType);
      if (!index) continue;

      const indices = index.byText.get(tokenStr);
      if (!indices || indices.length === 0) continue;

      const cursorPos = cursorPositions.get(cursorKey) ?? 0;

      // Binary search for first entry in `indices` >= `cursorPos`
      let lo = 0;
      let hi = indices.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (indices[mid] < cursorPos) lo = mid + 1;
        else hi = mid;
      }

      let matchedTokenIdx = -1;
      let fallbackTokenIdx = -1;
      for (let k = lo; k < indices.length; k++) {
        const candIdx = indices[k];
        if (fallbackTokenIdx === -1) fallbackTokenIdx = candIdx;
        const spanVoice = index.tokens[candIdx].voiceId;
        if (spanVoice === null || spanVoice === vId) {
          matchedTokenIdx = candIdx;
          break;
        }
      }
      if (matchedTokenIdx === -1) matchedTokenIdx = fallbackTokenIdx;
      if (matchedTokenIdx === -1) continue;

      const span = index.tokens[matchedTokenIdx];
      const line1Based = span.lineIdx + 1;
      const col1Based = span.colIdx + 1;
      const endOffset = span.offset + tokenStr.length;

      ev.line = line1Based;
      ev.col = col1Based;
      ev.sourceStartOffset = span.offset;
      ev.sourceEndOffset = endOffset;

      cursorPositions.set(cursorKey, matchedTokenIdx + 1);

      if (groupId !== undefined) {
        groupSpans.set(groupId, {
          rawToken: tokenStr,
          line: line1Based,
          col: col1Based,
          offset: span.offset,
          endOffset,
        });
      }

      if (tokenStr.startsWith('[')) {
        lastChordSpan.set(cursorKey, {
          rawToken: tokenStr,
          startWhole: stWhole,
          line: line1Based,
          col: col1Based,
          offset: span.offset,
        });
      }
    }
  }

  /**
   * Automatically links polyphonic chords (and single notes) carrying `.glide(ms)` to the
   * immediately following chord/note on the same track & voice, generating per-voice MPE
   * pitch-bend trajectories so every voice in a chord glides smoothly to its target voice.
   */
  private applyPolyphonicChordGlides(events: AtomicEvent[]): void {
    const groupsByTrackVoice = new Map<
      string,
      Array<{ startWhole: number; durWhole: number; notes: AtomicEvent[] }>
    >();

    for (const ev of events) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
      const key = `${ev.trackId || 'pno'}:${ev.voiceId || 'v1'}`;
      let steps = groupsByTrackVoice.get(key);
      if (!steps) {
        steps = [];
        groupsByTrackVoice.set(key, steps);
      }
      const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
      const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
      const last = steps[steps.length - 1];
      if (last && Math.abs(last.startWhole - st) < 1e-6) {
        last.notes.push(ev);
      } else {
        steps.push({ startWhole: st, durWhole: dur, notes: [ev] });
      }
    }

    for (const steps of groupsByTrackVoice.values()) {
      steps.sort((a, b) => a.startWhole - b.startWhole);
      for (let i = 0; i < steps.length - 1; i++) {
        const currStep = steps[i];
        const nextStep = steps[i + 1];
        const hasGlide = currStep.notes.some((n) => (n.physics?.glideMs ?? 0) > 0);
        if (!hasGlide) continue;

        const currSorted = [...currStep.notes].sort((a, b) => a.pitch.midi - b.pitch.midi);
        const nextSorted = [...nextStep.notes].sort((a, b) => a.pitch.midi - b.pitch.midi);

        for (let vIdx = 0; vIdx < currSorted.length; vIdx++) {
          const srcNote = currSorted[vIdx];
          const targetIdx = Math.min(nextSorted.length - 1, vIdx);
          const dstNote = nextSorted[targetIdx];
          if (!dstNote) continue;

          const semitoneDelta = dstNote.pitch.midi - srcNote.pitch.midi;
          if (!srcNote.physics) srcNote.physics = {};
          // Hold pitch steady for first 75% of the note, then glide smoothly to target pitch
          if (!srcNote.physics.mpe?.bend) {
            srcNote.physics.mpe = {
              ...(srcNote.physics.mpe || {}),
              bend: [0, 0, 0, 0, semitoneDelta],
            };
          }
          srcNote.physics.legato = true;
        }
      }
    }
  }

  /**
   * Merges forward-looking tied notes (`~`) of identical pitch on the same track & voice
   * into a single continuous AtomicEvent so tied notes sustain seamlessly across beats and barlines.
   */
  private mergeTiedEvents(events: AtomicEvent[]): AtomicEvent[] {
    const merged: AtomicEvent[] = [];
    const activeTies = new Map<string, AtomicEvent>();

    for (const ev of events) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) {
        merged.push(ev);
        continue;
      }

      const key = `${ev.trackId || 'pno'}:${ev.voiceId || 'v1'}:${ev.pitch.midi}`;
      const prevTied = activeTies.get(key);

      if (prevTied && prevTied.startTime) {
        const expectedStart = this.addFractions(prevTied.startTime, prevTied.duration);
        const isContiguous =
          expectedStart.numerator * ev.startTime.denominator ===
          ev.startTime.numerator * expectedStart.denominator;

        if (isContiguous) {
          if (!prevTied.physics) prevTied.physics = { modifiers: [] };
          const prevDurWhole =
            prevTied.duration.numerator / Math.max(1, prevTied.duration.denominator);
          const evDurWhole = ev.duration.numerator / Math.max(1, ev.duration.denominator);

          if (!prevTied.physics.tiedSegments) {
            prevTied.physics.tiedSegments = [
              {
                offsetWhole: 0,
                durationWhole: prevDurWhole,
                velocity: prevTied.physics.velocity ?? prevTied.velocity,
                swell: prevTied.physics.swell,
                startVelocity: prevTied.physics.startVelocity,
                endVelocity: prevTied.physics.endVelocity,
                dynamicAccent: prevTied.physics.dynamicAccent,
                niente: prevTied.physics.niente,
                expression: prevTied.physics.expression,
                articulation: prevTied.physics.articulation,
                mute: prevTied.physics.mute,
                bowTechnique: prevTied.physics.bowTechnique,
                vibrato: prevTied.physics.vibrato,
                vibratoMode: prevTied.physics.vibratoMode,
                tremolo: prevTied.physics.tremolo,
                flutterTongue: prevTied.physics.flutterTongue,
                harmonics: prevTied.physics.harmonics,
                cutoff: prevTied.physics.cutoff,
                detune: prevTied.physics.detune,
              },
            ];
          }
          prevTied.physics.tiedSegments.push({
            offsetWhole: prevDurWhole,
            durationWhole: evDurWhole,
            velocity: ev.physics?.velocity ?? ev.velocity,
            swell: ev.physics?.swell,
            startVelocity: ev.physics?.startVelocity,
            endVelocity: ev.physics?.endVelocity,
            dynamicAccent: ev.physics?.dynamicAccent,
            niente: ev.physics?.niente,
            expression: ev.physics?.expression,
            articulation: ev.physics?.articulation,
            mute: ev.physics?.mute,
            bowTechnique: ev.physics?.bowTechnique,
            vibrato: ev.physics?.vibrato,
            vibratoMode: ev.physics?.vibratoMode,
            tremolo: ev.physics?.tremolo,
            flutterTongue: ev.physics?.flutterTongue,
            harmonics: ev.physics?.harmonics,
            cutoff: ev.physics?.cutoff,
            detune: ev.physics?.detune,
          });

          prevTied.duration = this.addFractions(prevTied.duration, ev.duration);
          if (
            prevTied.durationChronoSec !== undefined &&
            ev.durationChronoSec !== undefined
          ) {
            prevTied.durationChronoSec += ev.durationChronoSec;
          }

          // Preserve continuation automations & CC without mutating shared entries or duplicating `.cc(...)`
          const mergedAutoParams = new Set<string>();
          if (ev.physics?.automations && ev.physics.automations.length > 0) {
            if (!prevTied.physics.automations) {
              prevTied.physics.automations = [];
            } else {
              prevTied.physics.automations = prevTied.physics.automations.map((a) => ({
                ...a,
                values: [...a.values],
              }));
            }
            for (const auto of ev.physics.automations) {
              mergedAutoParams.add(auto.param);
              const existingIdx = prevTied.physics.automations.findIndex(
                (a) => a.param === auto.param
              );
              if (existingIdx !== -1) {
                const existing = prevTied.physics.automations[existingIdx];
                prevTied.physics.automations[existingIdx] = {
                  ...existing,
                  values: [...existing.values, ...auto.values],
                };
              } else {
                prevTied.physics.automations.push({ ...auto, values: [...auto.values] });
              }
            }
          }
          if (ev.physics?.cc) {
            const ccParam = `cc:${ev.physics.cc.controller}`;
            if (!prevTied.physics.cc) {
              prevTied.physics.cc = {
                ...ev.physics.cc,
                values: [...ev.physics.cc.values],
              };
            } else if (prevTied.physics.cc.controller === ev.physics.cc.controller) {
              prevTied.physics.cc = {
                ...prevTied.physics.cc,
                values: [...prevTied.physics.cc.values, ...ev.physics.cc.values],
              };
            }
            if (!mergedAutoParams.has(ccParam)) {
              if (!prevTied.physics.automations) {
                prevTied.physics.automations = [];
              } else {
                prevTied.physics.automations = prevTied.physics.automations.map((a) => ({
                  ...a,
                  values: [...a.values],
                }));
              }
              const existingCcIdx = prevTied.physics.automations.findIndex(
                (a) => a.param === ccParam
              );
              if (existingCcIdx !== -1) {
                const existing = prevTied.physics.automations[existingCcIdx];
                prevTied.physics.automations[existingCcIdx] = {
                  ...existing,
                  values: [...existing.values, ...ev.physics.cc.values],
                };
              } else {
                prevTied.physics.automations.push({
                  param: ccParam,
                  controller: ev.physics.cc.controller,
                  values: [...ev.physics.cc.values],
                  curve: ev.physics.cc.curve,
                });
              }
            }
          }

          // Preserve continuation swells, expression curves, MPE & sustained orchestral flags
          if (ev.physics?.swell) {
            if (!prevTied.physics.swell) {
              prevTied.physics.swell = ev.physics.swell;
              prevTied.physics.startVelocity =
                prevTied.physics.velocity ?? ev.physics.startVelocity;
              prevTied.physics.endVelocity = ev.physics.endVelocity ?? ev.physics.velocity;
            } else if (ev.physics.endVelocity !== undefined) {
              prevTied.physics.endVelocity = ev.physics.endVelocity;
            }
          }
          if (ev.physics?.expression) {
            const prevExpr = prevTied.physics.expression;
            if (!prevExpr) {
              prevTied.physics.expression = { ...ev.physics.expression };
            } else {
              const prevCurve = prevExpr.curve ?? [prevExpr.start, prevExpr.end];
              const nextCurve = ev.physics.expression.curve ?? [
                ev.physics.expression.start,
                ev.physics.expression.end,
              ];
              prevTied.physics.expression = {
                start: prevCurve[0],
                end: nextCurve[nextCurve.length - 1],
                curve: [...prevCurve, ...nextCurve],
              };
            }
          } else if (prevTied.physics.tiedSegments.length >= 2) {
            const segVels = prevTied.physics.tiedSegments.map(
              (seg) => seg.endVelocity ?? seg.velocity ?? prevTied.physics?.velocity ?? 80
            );
            const hasDynChange = segVels.some((v) => v !== segVels[0]);
            if (hasDynChange) {
              const startV =
                prevTied.physics.tiedSegments[0].startVelocity ??
                prevTied.physics.tiedSegments[0].velocity ??
                segVels[0];
              const curve = [startV, ...segVels.slice(1)];
              prevTied.physics.expression = {
                start: curve[0],
                end: curve[curve.length - 1],
                curve,
              };
            }
          }

          if (ev.physics?.vibrato === true) {
            prevTied.physics.vibrato = true;
            if (!prevTied.physics.vibratoMode) prevTied.physics.vibratoMode = 'vib';
          }
          if (ev.physics?.vibratoMode && !prevTied.physics.vibratoMode) {
            prevTied.physics.vibratoMode = ev.physics.vibratoMode;
          }
          if (ev.physics?.tremolo) prevTied.physics.tremolo = true;
          if (ev.physics?.flutterTongue) prevTied.physics.flutterTongue = true;
          if (ev.physics?.harmonics) prevTied.physics.harmonics = true;
          if (ev.physics?.niente) prevTied.physics.niente = true;
          if (ev.physics?.articulation && !prevTied.physics.articulation) {
            prevTied.physics.articulation = ev.physics.articulation;
          }
          if (ev.physics?.mute && !prevTied.physics.mute) {
            prevTied.physics.mute = ev.physics.mute;
          }
          if (ev.physics?.bowTechnique && !prevTied.physics.bowTechnique) {
            prevTied.physics.bowTechnique = ev.physics.bowTechnique;
          }
          if (ev.physics?.mpe) {
            const pm = prevTied.physics.mpe || {};
            prevTied.physics.mpe = {
              bend:
                pm.bend || ev.physics.mpe.bend
                  ? [...(pm.bend || []), ...(ev.physics.mpe.bend || [])]
                  : undefined,
              slide:
                pm.slide || ev.physics.mpe.slide
                  ? [...(pm.slide || []), ...(ev.physics.mpe.slide || [])]
                  : undefined,
              pressure:
                pm.pressure || ev.physics.mpe.pressure
                  ? [...(pm.pressure || []), ...(ev.physics.mpe.pressure || [])]
                  : undefined,
            };
          }

          if (!ev.physics?.tie) {
            activeTies.delete(key);
          }
          continue;
        } else {
          activeTies.delete(key);
        }
      }

      merged.push(ev);
      if (ev.physics?.tie) {
        activeTies.set(key, ev);
      }
    }

    return merged;
  }

  private wholeNumberToFraction(w: number): { numerator: number; denominator: number } {
    const clamped = Math.max(0, w);
    const scale = 1920;
    const num = Math.round(clamped * scale);
    const div = this.gcd(num, scale);
    return { numerator: num / div, denominator: scale / div };
  }

  private hashDeterministicSeed(str: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return (h >>> 0) / 4294967296;
  }

  private parseNonMeasureContainers(
    cleanSource: string,
    meta: ScoreMeta,
    defsMap: Map<string, TrackDefinition>,
    trackVolumes: Map<string, number>,
    tuningConfig: any,
    macros: Map<string, string[]>,
    initialScoreTime: { numerator: number; denominator: number },
    allEvents: AtomicEvent[],
    anchorDefsCollected: Array<{
      id: string;
      baseWhole: number;
      baseSec: number;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
      refAnchorId?: string;
    }>,
    anchorBoundEventsCollected: Array<{
      event: AtomicEvent;
      refAnchorId: string;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
    }>
  ): { numerator: number; denominator: number } {
    let currentScoreTime = { ...initialScoreTime };
    const baseTempo = Math.max(20, meta.tempo || 120);
    const secPerWhole = 240 / baseTempo;

    const containerRegex =
      /(?:^|[\r\n;{}])[ \t]*(flow|timeline|loop|box)\b((?:@\{[^}]*\}|"[^"\r\n]*"|[^{\r\n])*)\{/g;
    let match: RegExpExecArray | null;
    let syntheticBlockIndex = 100;

    while ((match = containerRegex.exec(cleanSource)) !== null) {
      const kind = match[1] as 'flow' | 'timeline' | 'loop' | 'box';
      const rawHeader = (match[2] || '').trim();
      const titleMatch = rawHeader.match(/"([^"]*)"/);
      const blockName = titleMatch ? titleMatch[1] : `${kind}_${syntheticBlockIndex}`;
      const dictMatch = rawHeader.match(/@\{([^}]*)\}/);
      const headerDict: Record<string, any> = dictMatch ? this.parseDictionary(dictMatch[1]) : {};

      // Also parse inline header attributes (e.g., `loop 5.3s repeats=4`, `box seed=77 until=@stop_cue`)
      const strippedInline = rawHeader
        .replace(/@\{[^}]*\}/g, ' ')
        .replace(/"[^"]*"/g, ' ')
        .trim();
      if (strippedInline) {
        const kvRegex = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^\s]+)/g;
        let kv: RegExpExecArray | null;
        while ((kv = kvRegex.exec(strippedInline)) !== null) {
          const k = kv[1].trim();
          const vRaw = kv[2].trim();
          if (headerDict[k] === undefined) {
            headerDict[k] = !isNaN(Number(vRaw)) ? Number(vRaw) : vRaw;
          }
        }
        const withoutKv = strippedInline.replace(/[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*[^\s]+/g, ' ').trim();
        if (withoutKv) {
          const posChrono = parseChronometricLiteralToSeconds(withoutKv.split(/\s+/)[0]);
          if (posChrono !== null && Number.isFinite(posChrono)) {
            if (kind === 'loop' && headerDict.cycle === undefined) {
              headerDict.cycle = posChrono;
            } else if (kind === 'box' && headerDict.duration === undefined) {
              headerDict.duration = posChrono;
            }
          }
        }
      }

      const bodyStartIdx = match.index + match[0].length;
      let braceDepth = 1;
      let cursor = bodyStartIdx;
      let inQuotes = false;

      while (cursor < cleanSource.length && braceDepth > 0) {
        const ch = cleanSource[cursor];
        if (ch === '"' && cleanSource[cursor - 1] !== '\\') inQuotes = !inQuotes;
        else if (!inQuotes) {
          if (ch === '{') braceDepth++;
          else if (ch === '}') braceDepth--;
        }
        cursor++;
      }

      const rawBody = cleanSource.slice(bodyStartIdx, cursor - 1);
      containerRegex.lastIndex = Math.max(0, cursor - 1);
      syntheticBlockIndex++;

      // Resolve explicit `start:` in headerDict (`0s`, `12.5s`, or default to sequential `currentScoreTime`)
      let blockStartWhole = { ...currentScoreTime };
      let blockStartSec =
        (currentScoreTime.numerator / Math.max(1, currentScoreTime.denominator)) * secPerWhole;
      if (headerDict.start !== undefined) {
        const parsedStartSec =
          typeof headerDict.start === 'number'
            ? headerDict.start
            : parseChronometricLiteralToSeconds(String(headerDict.start));
        if (parsedStartSec !== null && Number.isFinite(parsedStartSec)) {
          blockStartSec = Math.max(0, parsedStartSec);
          blockStartWhole = this.wholeNumberToFraction(blockStartSec / secPerWhole);
        }
      }

      // Normalize multiline track lines inside the container
      const normalizedBody = this.foldMultilineTrackBody(rawBody);

      const assignmentRegex =
        /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:(?:[ \t]+|(?=<\[|\{|$))(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
      let assignMatch: RegExpExecArray | null;
      let maxBlockWholeSpan = { numerator: 0, denominator: 1 };

      // Check optional flow tempo / rubato curve: `tempo: 72` or `tempo: [64, 88, 60]`
      let flowRefTempo = baseTempo;
      let rubatoCurve: number[] | null = null;
      if (kind === 'flow' && headerDict.tempo !== undefined) {
        if (typeof headerDict.tempo === 'number' && headerDict.tempo > 0) {
          flowRefTempo = headerDict.tempo;
          if (!meta.tempoMap) meta.tempoMap = [];
          meta.tempoMap.push({
            startWhole: blockStartWhole.numerator / Math.max(1, blockStartWhole.denominator),
            tempo: flowRefTempo,
          });
        } else if (typeof headerDict.tempo === 'string' && headerDict.tempo.startsWith('[')) {
          const nums = headerDict.tempo
            .slice(1, -1)
            .split(',')
            .map((s) => parseFloat(s.trim()))
            .filter((n) => Number.isFinite(n) && n > 0);
          if (nums.length >= 2) {
            rubatoCurve = nums;
            flowRefTempo = nums[0];
          }
        }
      }

      while ((assignMatch = assignmentRegex.exec(normalizedBody)) !== null) {
        const trackId = assignMatch[1].trim();
        if (trackId.toLowerCase() === 'meta') continue;
        const rhs = assignMatch[2].trim();
        if (!rhs) continue;

        const trackDef = this.ensureTrackDefinition(trackId, defsMap, trackVolumes);
        const serializer = new ASTSerializer();
        serializer.configureTuning(tuningConfig);

        const cleanRhs =
          kind === 'flow' ? rhs.trim() : rhs.replace(/\|$/, '').trim();
        const tokens = this.tokenizeVoiceStream(cleanRhs);

        if (kind === 'flow' || kind === 'timeline') {
          const { events, totalDuration, totalChronoSec } = this.parseVoiceTokensToEvents(
            tokens,
            serializer,
            trackDef,
            Math.max(1, Math.floor(blockStartWhole.numerator / Math.max(1, blockStartWhole.denominator)) + 1),
            'v1',
            blockStartWhole,
            macros,
            true,
            {
              containerType: kind,
              baseStartSec: blockStartSec,
              referenceTempo: flowRefTempo,
              anchorDefsOut: anchorDefsCollected,
              anchorBoundEventsOut: anchorBoundEventsCollected,
            }
          );
          allEvents.push(...events);
          const spanFrac =
            kind === 'timeline'
              ? this.wholeNumberToFraction(totalChronoSec / secPerWhole)
              : totalDuration;
          if (
            spanFrac.numerator * maxBlockWholeSpan.denominator >
            maxBlockWholeSpan.numerator * spanFrac.denominator
          ) {
            maxBlockWholeSpan = spanFrac;
          }
        } else if (kind === 'loop') {
          const explicitCycleSec =
            headerDict.cycle !== undefined
              ? typeof headerDict.cycle === 'number'
                ? headerDict.cycle
                : parseChronometricLiteralToSeconds(String(headerDict.cycle))
              : null;
          const explicitRepeats =
            headerDict.repeats !== undefined && Number.isFinite(Number(headerDict.repeats))
              ? Math.max(1, Math.min(64, Number(headerDict.repeats)))
              : null;
          const horizonSec =
            (headerDict.horizon !== undefined
              ? typeof headerDict.horizon === 'number'
                ? headerDict.horizon
                : parseChronometricLiteralToSeconds(String(headerDict.horizon))
              : explicitRepeats !== null && explicitCycleSec !== null
                ? explicitCycleSec * explicitRepeats
                : null) ?? 24.0;

          const { events: baseLoopEvents, totalChronoSec } = this.parseVoiceTokensToEvents(
            tokens,
            serializer,
            trackDef,
            Math.max(1, Math.floor(blockStartWhole.numerator / Math.max(1, blockStartWhole.denominator)) + 1),
            'v1',
            blockStartWhole,
            macros,
            true,
            {
              containerType: 'loop',
              baseStartSec: blockStartSec,
              referenceTempo: baseTempo,
            }
          );

          // Check if single `:open` drone with `.eoc_cycle(cycleMs, jitterPct)`
          const openEocEv = baseLoopEvents.find(
            (e) => e.duration?.isOpen && e.physics?.eocCycleMs && e.physics.eocCycleMs > 0
          );
          if (openEocEv && openEocEv.physics?.eocCycleMs) {
            const baseCycleSec = Math.max(0.05, openEocEv.physics.eocCycleMs / 1000);
            const jitterPct = (openEocEv.physics.eocJitterPct ?? 15) / 100;
            const shSemis = [0, 7, -5, 3, -2, 5, 10, -7, 2];
            let tCursor = blockStartSec;
            let stepIdx = 0;
            while (tCursor < blockStartSec + horizonSec - 0.02 && stepIdx < 256) {
              const randUnit =
                this.hashDeterministicSeed(`${trackId}:${blockName}:eoc:${stepIdx}`) * 2 - 1;
              const durSec = Math.max(0.04, baseCycleSec * (1 + randUnit * jitterPct));
              const clippedDurSec = Math.min(durSec, blockStartSec + horizonSec - tCursor);
              const semi = shSemis[stepIdx % shSemis.length];
              const midi = Math.max(24, Math.min(96, openEocEv.pitch.midi + semi));
              const freq = 440 * Math.pow(2, (midi - 69) / 12);
              const stFrac = this.wholeNumberToFraction(tCursor / secPerWhole);
              const durFrac = this.wholeNumberToFraction(clippedDurSec / secPerWhole);
              allEvents.push({
                ...openEocEv,
                physics: openEocEv.physics ? { ...openEocEv.physics } : undefined,
                pitch: {
                  midi,
                  frequency: freq,
                  noteName: midiToSharpNoteName(midi),
                },
                startTime: stFrac,
                duration: {
                  numerator: durFrac.numerator,
                  denominator: durFrac.denominator,
                  timebase: 'seconds',
                  chronoSeconds: {
                    numerator: Math.round(clippedDurSec * 1000),
                    denominator: 1000,
                  },
                },
                startTimeChronoSec: tCursor,
                durationChronoSec: clippedDurSec,
                containerType: 'loop',
              });
              tCursor += durSec;
              stepIdx++;
            }
          } else if (baseLoopEvents.length > 0) {
            const cycleSec = Math.max(0.25, explicitCycleSec ?? (totalChronoSec || 4.0));
            let cycleOffsetSec = 0;
            let rep = 0;
            while (cycleOffsetSec < horizonSec - 1e-4 && rep < 64) {
              for (const bev of baseLoopEvents) {
                const relSec = Math.max(0, (bev.startTimeChronoSec ?? blockStartSec) - blockStartSec);
                const absSec = blockStartSec + cycleOffsetSec + relSec;
                if (absSec >= blockStartSec + horizonSec - 1e-4) continue;
                const bevDurSec =
                  bev.durationChronoSec ??
                  (bev.duration.numerator / Math.max(1, bev.duration.denominator)) * secPerWhole;
                const clippedDurSec = Math.min(
                  bevDurSec,
                  blockStartSec + horizonSec - absSec
                );
                const stFrac = this.wholeNumberToFraction(absSec / secPerWhole);
                const durFrac = this.wholeNumberToFraction(clippedDurSec / secPerWhole);
                allEvents.push({
                  ...bev,
                  physics: bev.physics ? { ...bev.physics } : undefined,
                  startTime: stFrac,
                  duration: {
                    ...bev.duration,
                    numerator: durFrac.numerator,
                    denominator: durFrac.denominator,
                    timebase: 'seconds',
                    chronoSeconds: {
                      numerator: Math.max(1, Math.round(clippedDurSec * 1000)),
                      denominator: 1000,
                    },
                  },
                  startTimeChronoSec: absSec,
                  durationChronoSec: clippedDurSec,
                  containerType: 'loop',
                });
              }
              cycleOffsetSec += cycleSec;
              rep++;
            }
          }

          const horizonFrac = this.wholeNumberToFraction(horizonSec / secPerWhole);
          if (
            horizonFrac.numerator * maxBlockWholeSpan.denominator >
            maxBlockWholeSpan.numerator * horizonFrac.denominator
          ) {
            maxBlockWholeSpan = horizonFrac;
          }
        } else if (kind === 'box') {
          // Lutosławski Controlled-Aleatoric Box: unroll cells deterministically up to `until: @cue` or `12s`
          let targetEndSec = blockStartSec + 12.0;
          if (headerDict.until !== undefined) {
            const untilStr = String(headerDict.until).trim();
            if (untilStr.startsWith('@')) {
              const cueId = untilStr.slice(1);
              const matchedCue = meta.cues?.find((c) => c.id === cueId);
              if (matchedCue?.atSeconds !== undefined) {
                targetEndSec = Math.max(blockStartSec + 0.5, matchedCue.atSeconds);
              }
            } else {
              const parsedUntil =
                typeof headerDict.until === 'number'
                  ? headerDict.until
                  : parseChronometricLiteralToSeconds(untilStr);
              if (parsedUntil !== null && Number.isFinite(parsedUntil)) {
                targetEndSec =
                  parsedUntil > blockStartSec ? parsedUntil : blockStartSec + parsedUntil;
              }
            }
          } else if (headerDict.duration !== undefined) {
            const parsedDur =
              typeof headerDict.duration === 'number'
                ? headerDict.duration
                : parseChronometricLiteralToSeconds(String(headerDict.duration));
            if (parsedDur !== null && parsedDur > 0) {
              targetEndSec = blockStartSec + parsedDur;
            }
          }

          let gapMinSec = 0.08;
          let gapMaxSec = 0.28;
          if (typeof headerDict.cell_gap === 'string' && headerDict.cell_gap.includes('..')) {
            const [g0, g1] = headerDict.cell_gap.split('..');
            const p0 = parseChronometricLiteralToSeconds(g0.trim());
            const p1 = parseChronometricLiteralToSeconds(g1.trim());
            if (p0 !== null && p1 !== null) {
              gapMinSec = Math.min(p0, p1);
              gapMaxSec = Math.max(p0, p1);
            }
          }

          const { events: cellEvents, totalChronoSec } = this.parseVoiceTokensToEvents(
            tokens,
            serializer,
            trackDef,
            Math.max(1, Math.floor(blockStartWhole.numerator / Math.max(1, blockStartWhole.denominator)) + 1),
            'v1',
            { numerator: 0, denominator: 1 },
            macros,
            true,
            {
              containerType: 'box',
              baseStartSec: 0,
              referenceTempo: baseTempo,
            }
          );

          const cellDurSec = Math.max(0.15, totalChronoSec || 1.0);
          let boxCursorSec = blockStartSec;
          let iter = 0;
          while (boxCursorSec < targetEndSec - 0.02 && iter < 128 && cellEvents.length > 0) {
            for (const cev of cellEvents) {
              const relSec =
                cev.startTimeChronoSec ??
                ((cev.startTime?.numerator || 0) / Math.max(1, cev.startTime?.denominator || 1)) *
                  secPerWhole;
              const absSec = boxCursorSec + relSec;
              if (absSec >= targetEndSec - 0.01) break;
              const cevDurSec =
                cev.durationChronoSec ??
                (cev.duration.numerator / Math.max(1, cev.duration.denominator)) * secPerWhole;
              const clippedDur = Math.min(cevDurSec, targetEndSec - absSec);
              const stFrac = this.wholeNumberToFraction(absSec / secPerWhole);
              const durFrac = this.wholeNumberToFraction(clippedDur / secPerWhole);
              allEvents.push({
                ...cev,
                physics: cev.physics ? { ...cev.physics } : undefined,
                startTime: stFrac,
                duration: {
                  ...cev.duration,
                  numerator: durFrac.numerator,
                  denominator: durFrac.denominator,
                  timebase: 'seconds',
                  chronoSeconds: {
                    numerator: Math.max(1, Math.round(clippedDur * 1000)),
                    denominator: 1000,
                  },
                },
                startTimeChronoSec: absSec,
                durationChronoSec: clippedDur,
                containerType: 'box',
              });
            }
            const seedKey =
              headerDict.seed !== undefined ? `seed_${headerDict.seed}` : blockName;
            const u = this.hashDeterministicSeed(`${trackId}:${seedKey}:box:${iter}`);
            const gapSec = gapMinSec + u * (gapMaxSec - gapMinSec);
            boxCursorSec += cellDurSec + gapSec;
            iter++;
          }

          const boxSpanFrac = this.wholeNumberToFraction(
            Math.max(0, targetEndSec - blockStartSec) / secPerWhole
          );
          if (
            boxSpanFrac.numerator * maxBlockWholeSpan.denominator >
            maxBlockWholeSpan.numerator * boxSpanFrac.denominator
          ) {
            maxBlockWholeSpan = boxSpanFrac;
          }
        }
      }

      if (kind === 'flow' && rubatoCurve && rubatoCurve.length >= 2) {
        const startW = blockStartWhole.numerator / Math.max(1, blockStartWhole.denominator);
        const spanW = maxBlockWholeSpan.numerator / Math.max(1, maxBlockWholeSpan.denominator);
        if (spanW > 0) {
          if (!meta.rubato) meta.rubato = [];
          const segCount = rubatoCurve.length - 1;
          for (let s = 0; s < segCount; s++) {
            meta.rubato.push({
              startWhole: startW + (spanW * s) / segCount,
              endWhole: startW + (spanW * (s + 1)) / segCount,
              b0: rubatoCurve[s],
              b1: rubatoCurve[s + 1],
            });
          }
        }
      }

      if (headerDict.start === undefined) {
        currentScoreTime = this.addFractions(blockStartWhole, maxBlockWholeSpan);
      } else {
        const candEnd = this.addFractions(blockStartWhole, maxBlockWholeSpan);
        if (
          candEnd.numerator * currentScoreTime.denominator >
          currentScoreTime.numerator * candEnd.denominator
        ) {
          currentScoreTime = candEnd;
        }
      }
    }

    return currentScoreTime;
  }

  private resolveTemporalAnchorsDAG(
    meta: ScoreMeta,
    anchorDefs: Array<{
      id: string;
      baseWhole: number;
      baseSec: number;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
      refAnchorId?: string;
    }>,
    boundEvents: Array<{
      event: AtomicEvent;
      refAnchorId: string;
      deltaWholeFromRef: number;
      deltaSecFromRef: number;
    }>,
    diagnostics: CompilerDiagnostic[]
  ): void {
    if (anchorDefs.length === 0 && boundEvents.length === 0) return;

    const defsById = new Map<string, (typeof anchorDefs)[0]>();
    for (const d of anchorDefs) {
      defsById.set(d.id, d);
    }

    const resolved = new Map<string, { whole: number; sec: number }>();
    const visitState = new Map<string, 'visiting' | 'visited'>();
    let hasCycle = false;

    const resolveAnchor = (id: string, chain: string[]): { whole: number; sec: number } | null => {
      if (resolved.has(id)) return resolved.get(id)!;
      const state = visitState.get(id);
      if (state === 'visiting') {
        hasCycle = true;
        diagnostics.push({
          code: 'E3008',
          message: `E3008: Circular Temporal Anchor Dependency detected (${[...chain, id].join(' -> ')})`,
          line: 1,
          col: 1,
          severity: 'error',
        });
        return null;
      }

      const def = defsById.get(id);
      if (!def) {
        return null;
      }

      visitState.set(id, 'visiting');
      let res: { whole: number; sec: number };
      if (def.refAnchorId) {
        const parent = resolveAnchor(def.refAnchorId, [...chain, id]);
        if (!parent) {
          visitState.set(id, 'visited');
          return null;
        }
        res = {
          whole: Math.max(0, parent.whole + def.deltaWholeFromRef),
          sec: Math.max(0, parent.sec + def.deltaSecFromRef),
        };
      } else {
        res = { whole: def.baseWhole, sec: def.baseSec };
      }

      visitState.set(id, 'visited');
      resolved.set(id, res);
      return res;
    };

    for (const d of anchorDefs) {
      resolveAnchor(d.id, []);
    }

    if (hasCycle) return;

    const anchorsRecord: Record<string, number> = {};
    for (const [id, coords] of resolved.entries()) {
      anchorsRecord[id] = coords.sec;
    }
    meta.anchors = anchorsRecord;

    for (const item of boundEvents) {
      const target = resolved.get(item.refAnchorId);
      if (!target) continue;
      const finalWhole = Math.max(0, target.whole + item.deltaWholeFromRef);
      const finalSec = Math.max(0, target.sec + item.deltaSecFromRef);
      item.event.startTime = this.wholeNumberToFraction(finalWhole);
      if (
        item.event.startTimeChronoSec !== undefined ||
        item.event.containerType === 'timeline' ||
        item.event.duration?.timebase === 'seconds'
      ) {
        item.event.startTimeChronoSec = finalSec;
      }
    }

    if (meta.cues) {
      for (const cue of meta.cues) {
        if (cue.anchorRef && resolved.has(cue.anchorRef)) {
          const coords = resolved.get(cue.anchorRef)!;
          cue.atSeconds = coords.sec;
          cue.atWhole = coords.whole;
        }
      }
    }
  }
}
