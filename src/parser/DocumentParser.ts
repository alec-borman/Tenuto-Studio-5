import { ASTSerializer, AtomicEvent, WarpMode } from './ASTSerializer';
import { applyTemperamentAndMasterTune, parseKeyRootSemitone } from './PitchEngine';
import { TemporalResult, parseChronometricLiteralToSeconds } from './TemporalEngine';
import { AutomationLane, compileAutomationLanes } from '../audio/AutomationEngine';
import { ContinuousSynthEngine } from '../audio/synths/ContinuousSynthEngine';
import { playbackDiag } from '../audio/PlaybackDiagnostics';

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
  sidechainMode?: 'standard' | 'ghost_vca' | string;
  autoPadVoices: boolean;
  tempoMap?: Array<{ startWhole: number; tempo: number }>;
  rubato?: RubatoSegment[];
  cues?: CueDefinition[];
  anchors?: Record<string, number>;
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
      const fusedMatch = tok.match(
        /^([a-gA-G][#b]*[0-9]*:[0-9.]+(?:\.(?:pp|p|mp|mf|f|ff|sfz|stacc|staccato|ten|tenuto|marc|accent|legato|vib|trem|pizz|ped|fp|fermata|trill|mordent|cresc|crescendo|dim|diminuendo))+?)([a-gA-G][#b]*[0-9]+:[0-9.].*)$/
      );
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

    const expandMacroToken = (token: string, visited: Set<string> = new Set()): string[] => {
      if (token.startsWith('$')) {
        const macroName = token.slice(1).replace(/\(.*\)$/, '');
        if (visited.has(macroName)) return [];
        visited.add(macroName);
        const macroBody = macros.get(macroName) || macros.get('$' + macroName);
        if (macroBody) {
          return macroBody.flatMap((t) => expandMacroToken(t, new Set(visited)));
        }
      }
      return [token];
    };

    const expandedTokens: string[] = [];
    for (let idx = 0; idx < rawTokens.length; idx++) {
      const tok = rawTokens[idx];
      if (tok === '|' && containerType !== 'flow') continue;

      const getActiveStickyDenom = (): number => {
        for (let k = expandedTokens.length - 1; k >= 0; k--) {
          const m = expandedTokens[k].match(/:(\d+)/);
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
            for (let r = 0; r < Math.min(32, Math.round(factor)); r++) {
              expandedTokens.push(...innerTokens);
            }
          } else if (keyword === 'fast') {
            const scaledInner = innerTokens.map((t, tIdx) =>
              scaleTokenDuration(t, factor, 'fast', tIdx === 0)
            );
            const reps = Math.max(1, Math.min(16, Math.round(factor)));
            for (let r = 0; r < reps; r++) {
              expandedTokens.push(...scaledInner);
            }
          } else {
            const scaledInner = innerTokens.map((t, tIdx) =>
              scaleTokenDuration(t, factor, 'slow', tIdx === 0)
            );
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
            .reverse();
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
          expandedTokens.push(baseTok);
        }
        continue;
      }

      expandedTokens.push(tok);
    }

    if (expandedTokens.length >= 2 && !expandedTokens[0].includes(':')) {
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

    for (const token of expandedTokens) {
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
            ev.rawToken = innerTok;
            ev.startTime = { ...cursorTime };
            ev.trackId = trackDef.id;
            ev.voiceId = voiceId;
            ev.measureNumber = measureNumber;
            ev.style = trackDef.style;
            ev.patch = trackDef.patch;
            ev.env = trackDef.env;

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
                ev.physics = {
                  ...sharedPhysics,
                  modifiers: sharedPhysics.modifiers ? [...sharedPhysics.modifiers] : undefined,
                  fx: sharedPhysics.fx ? [...sharedPhysics.fx] : undefined,
                };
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
                        ...baseEv.physics,
                        velocity: subVel,
                        roll: undefined,
                        legato: r > 0 && !ratchetSpec ? true : baseEv.physics.legato,
                      }
                    : r > 0 && !ratchetSpec
                      ? { legato: true, velocity: subVel }
                      : { velocity: subVel },
                };
                events.push(cloned);
              }
              sliceCursor = this.addFractions(sliceCursor, sliceDur);
            }
          } else {
            events.push(...chordEvents);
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

            events.push({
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
                ...ev.physics,
                krellEvents: undefined,
                wavefoldAmount: foldAmt,
                osmoseSqueeze: isLowSwell ? 85 : ev.physics.osmoseSqueeze,
              },
            });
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
          const unquantizedSerializer = new ASTSerializer();
          const rawParsed = unquantizedSerializer.parseToken(`${rawPitchCore}:4`, trackDef.style);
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
            return {
              ...ev,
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

              events.push({
                ...ev,
                duration: { ...sliceDur },
                startTime: { ...sliceCursor },
                velocity: subVel,
                ratchet: ratchetSpec ? { ...ratchetSpec } : undefined,
                physics: ev.physics
                  ? {
                      ...ev.physics,
                      velocity: subVel,
                      roll: undefined,
                      legato: r > 0 && !ratchetSpec ? true : ev.physics.legato,
                    }
                  : r > 0 && !ratchetSpec
                    ? { legato: true, velocity: subVel }
                    : { velocity: subVel },
              });
              sliceCursor = this.addFractions(sliceCursor, sliceDur);
            }
          } else {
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
      if (!swellType) {
        i++;
        continue;
      }

      let j = i;
      const timeSteps: Array<{ startNum: number; startDen: number; items: AtomicEvent[] }> = [];

      while (j < events.length && events[j].physics?.swell === swellType) {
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
        const overallStart =
          swellType === 'crescendo'
            ? Math.min(85, firstPhysics.startVelocity ?? 40)
            : Math.max(65, firstPhysics.startVelocity ?? 112);
        const overallEnd =
          swellType === 'crescendo'
            ? Math.max(overallStart + 25, firstPhysics.endVelocity ?? 116)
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

      const mergedSketchEvents = this.mergeTiedEvents(allEvents);
      ContinuousSynthEngine.linkPolyphonicChordGlides(mergedSketchEvents);
      this.attachSourceLocations(sanitized, mergedSketchEvents);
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

    // 2. Extract meta @{ ... }
    const metaMatch = cleanSource.match(/\bmeta\s*@\{([^}]*)\}/i);
    if (metaMatch) {
      const parsedMeta = this.parseDictionary(metaMatch[1]);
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
        meta.sidechainMode = parsedMeta.sidechain_mode.toLowerCase();
      }
      if (typeof parsedMeta.auto_pad_voices === 'boolean') meta.autoPadVoices = parsedMeta.auto_pad_voices;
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

    const groupBlockRegex = /\bgroup\s+([a-zA-Z0-9_]+)\s*(?:"([^"]*)")?\s*((?:@\{[^}]*\}|[^{])*)\{([\s\S]*?)\}/gi;
    let groupBlockMatch: RegExpExecArray | null;
    while ((groupBlockMatch = groupBlockRegex.exec(cleanSource)) !== null) {
      const id = groupBlockMatch[1];
      const name = groupBlockMatch[2] || id;
      const attrStr = groupBlockMatch[3] || '';
      const groupBody = groupBlockMatch[4] || '';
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
          cues.push({ id, name, atWhole: stW, atSeconds: stW * secPerWhole });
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
    let currentScoreTime = { numerator: 0, denominator: 1 };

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

      // Join wrapped multi-line note continuations inside measureBody (outside <[...]> and {...})
      const rawBodyLines = measureBody.split(/\r?\n/);
      const normalizedBodyLines: string[] = [];
      let bracketBalance = 0;
      for (const rawLine of rawBodyLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          normalizedBodyLines.push(rawLine);
          continue;
        }
        const isDirectiveOrTrack =
          /^(?:meta\b|locator\b|cue\b|[a-zA-Z0-9_]+[ \t]*:)/i.test(trimmed);
        if (
          bracketBalance === 0 &&
          !isDirectiveOrTrack &&
          normalizedBodyLines.length > 0 &&
          /^[ \t]*[a-zA-Z0-9_]+[ \t]*:/.test(normalizedBodyLines[normalizedBodyLines.length - 1])
        ) {
          normalizedBodyLines[normalizedBodyLines.length - 1] += ' ' + trimmed;
        } else {
          normalizedBodyLines.push(rawLine);
        }
        for (let ci = 0; ci < trimmed.length; ci++) {
          const ch = trimmed[ci];
          if (ch === '{' || (ch === '<' && trimmed[ci + 1] === '[')) bracketBalance++;
          else if (ch === '}' || (ch === ']' && trimmed[ci + 1] === '>')) {
            bracketBalance = Math.max(0, bracketBalance - 1);
          }
        }
      }
      const normalizedMeasureBody = normalizedBodyLines.join('\n');

      for (let mNum = startNum; mNum <= endNum; mNum++) {
        const measureStartTime = { ...currentScoreTime };
        let maxVoiceDurationInMeasure = { ...measureCapacity };
        let hasCanonicalCapacityTrack = false;

        const assignmentRegex = /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:[ \t]*(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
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
              if (
                totalDuration.numerator * measureCapacity.denominator ===
                measureCapacity.numerator * totalDuration.denominator
              ) {
                hasCanonicalCapacityTrack = true;
              }
              if (
                totalDuration.numerator * maxVoiceDurationInMeasure.denominator >
                maxVoiceDurationInMeasure.numerator * totalDuration.denominator
              ) {
                maxVoiceDurationInMeasure = totalDuration;
              }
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
            if (
              totalDuration.numerator * measureCapacity.denominator ===
              measureCapacity.numerator * totalDuration.denominator
            ) {
              hasCanonicalCapacityTrack = true;
            }
            if (
              totalDuration.numerator * maxVoiceDurationInMeasure.denominator >
              maxVoiceDurationInMeasure.numerator * totalDuration.denominator
            ) {
              maxVoiceDurationInMeasure = totalDuration;
            }
          }
        }

        const effectiveMeasureAdvance = hasCanonicalCapacityTrack
          ? measureCapacity
          : maxVoiceDurationInMeasure;
        currentScoreTime = this.addFractions(measureStartTime, effectiveMeasureAdvance);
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
      const assignmentRegex = /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:[ \t]*(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
      let assignMatch: RegExpExecArray | null;

      while ((assignMatch = assignmentRegex.exec(sceneBody)) !== null) {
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

    const mergedEvents = this.mergeTiedEvents(allEvents);
    ContinuousSynthEngine.linkPolyphonicChordGlides(mergedEvents);
    this.attachSourceLocations(sanitized, mergedEvents);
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
   * Maps each compiled AtomicEvent to its exact 1-based `(line, col)` coordinates in `rawSource`
   * by scoping lookup to the event's `measure N { ... }` block and `trackId:` line, ignoring `%%`
   * and `//` comments, and advancing the line cursor past rests (`r:...`) so subsequent notes on
   * the same line resolve to their exact column.
   */
  private attachSourceLocations(rawSource: string, events: AtomicEvent[]): void {
    if (!rawSource || events.length === 0) return;

    const normalizedSource = rawSource.replace(/\r\n?/g, '\n');
    const lines = normalizedSource.split('\n');
    const lineStarts: number[] = [0];
    for (let i = 0; i < normalizedSource.length; i++) {
      if (normalizedSource[i] === '\n') {
        lineStarts.push(i + 1);
      }
    }

    const stripLineComment = (lineStr: string): string => {
      const pct = lineStr.indexOf('%%');
      const sl = lineStr.indexOf('//');
      if (pct !== -1 && sl !== -1) return lineStr.slice(0, Math.min(pct, sl));
      if (pct !== -1) return lineStr.slice(0, pct);
      if (sl !== -1) return lineStr.slice(0, sl);
      return lineStr;
    };

    // Index the start and end line numbers (0-based) for each `measure N` block
    const measureLineBounds = new Map<number, { startLineIdx: number; endLineIdx: number }>();
    const measureHeaderLineRegex = /^\s*measure\s+(\d+)(?:\s*-\s*(\d+))?\s*\{/i;

    for (let i = 0; i < lines.length; i++) {
      const cleanLine = stripLineComment(lines[i]);
      const m = cleanLine.match(measureHeaderLineRegex);
      if (!m) continue;
      const startM = parseInt(m[1], 10);
      const endM = m[2] ? parseInt(m[2], 10) : startM;

      let braceDepth = 0;
      let endIdx = lines.length - 1;
      for (let j = i; j < lines.length; j++) {
        const cl = stripLineComment(lines[j]);
        for (let c = 0; c < cl.length; c++) {
          if (cl[c] === '{') braceDepth++;
          else if (cl[c] === '}') braceDepth--;
        }
        if (j > i && braceDepth <= 0) {
          endIdx = j;
          break;
        }
      }

      for (let mNum = startM; mNum <= endM; mNum++) {
        measureLineBounds.set(mNum, { startLineIdx: i, endLineIdx: endIdx });
      }
    }

    // Track cursor position per (measureNumber, trackId)
    const cursors = new Map<string, { lineIdx: number; colIdx: number }>();
    const lastChordSpan = new Map<
      string,
      { rawToken: string; startWhole: number; line: number; col: number; offset: number }
    >();

    for (const ev of events) {
      const tokenStr = ev.rawToken;
      if (!tokenStr) continue;

      const mNum = ev.measureNumber || 1;
      const tId = ev.trackId || 'pno';
      const cursorKey = `${mNum}::${tId}`;
      const stWhole = ev.startTime
        ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
        : 0;

      // Simultaneous notes in a chord `[c4 e4 g4]:2` share the exact same source span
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

      const bounds = measureLineBounds.get(mNum) || {
        startLineIdx: 0,
        endLineIdx: lines.length - 1,
      };

      let cur = cursors.get(cursorKey);
      if (!cur) {
        const trackPrefixRegex = new RegExp(`^(\\s*${tId}\\s*:\\s*)`, 'i');
        let foundTrackLine = bounds.startLineIdx;
        let foundTrackCol = 0;
        for (let lIdx = bounds.startLineIdx; lIdx <= bounds.endLineIdx; lIdx++) {
          const codePart = stripLineComment(lines[lIdx]);
          if (!codePart.trim()) continue;
          const tm = codePart.match(trackPrefixRegex);
          if (tm) {
            foundTrackLine = lIdx;
            foundTrackCol = tm[1].length;
            break;
          }
        }
        cur = { lineIdx: foundTrackLine, colIdx: foundTrackCol };
        cursors.set(cursorKey, cur);
      }

      let matchedLineIdx = -1;
      let matchedColIdx = -1;

      for (let lIdx = cur.lineIdx; lIdx <= bounds.endLineIdx; lIdx++) {
        const codePart = stripLineComment(lines[lIdx]);
        const startSearchCol = lIdx === cur.lineIdx ? cur.colIdx : 0;
        if (startSearchCol >= codePart.length) continue;

        let probe = startSearchCol;
        while (probe < codePart.length) {
          const idx = codePart.indexOf(tokenStr, probe);
          if (idx === -1) break;

          const charBefore = idx > 0 ? codePart[idx - 1] : ' ';
          const endIdx = idx + tokenStr.length;
          const charAfter = endIdx < codePart.length ? codePart[endIdx] : ' ';
          const validBefore = /[\s:{\[(|<>]/.test(charBefore);
          const validAfter = /[\s|}\])>~]/.test(charAfter);

          if (validBefore && validAfter) {
            matchedLineIdx = lIdx;
            matchedColIdx = idx;
            break;
          }
          probe = idx + 1;
        }

        if (matchedLineIdx !== -1) break;
      }

      if (matchedLineIdx !== -1 && matchedColIdx !== -1) {
        const line1Based = matchedLineIdx + 1;
        const col1Based = matchedColIdx + 1;
        const absOffset = (lineStarts[matchedLineIdx] ?? 0) + matchedColIdx;

        ev.line = line1Based;
        ev.col = col1Based;
        ev.sourceStartOffset = absOffset;
        ev.sourceEndOffset = absOffset + tokenStr.length;

        cur.lineIdx = matchedLineIdx;
        cur.colIdx = matchedColIdx + tokenStr.length;

        if (tokenStr.startsWith('[')) {
          lastChordSpan.set(cursorKey, {
            rawToken: tokenStr,
            startWhole: stWhole,
            line: line1Based,
            col: col1Based,
            offset: absOffset,
          });
        }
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
          prevTied.duration = this.addFractions(prevTied.duration, ev.duration);
          if (ev.physics?.vibrato && prevTied.physics) prevTied.physics.vibrato = true;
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
      const rawBodyLines = rawBody.split(/\r?\n/);
      const normalizedLines: string[] = [];
      for (const rl of rawBodyLines) {
        const trimmed = rl.trim();
        if (!trimmed) continue;
        if (
          !/^(?:meta\b|cue\b|locator\b|[a-zA-Z0-9_]+[ \t]*:)/i.test(trimmed) &&
          normalizedLines.length > 0 &&
          /^[ \t]*[a-zA-Z0-9_]+[ \t]*:/.test(normalizedLines[normalizedLines.length - 1])
        ) {
          normalizedLines[normalizedLines.length - 1] += ' ' + trimmed;
        } else {
          normalizedLines.push(rl);
        }
      }
      const normalizedBody = normalizedLines.join('\n');

      const assignmentRegex =
        /^[ \t]*([a-zA-Z0-9_]+)[ \t]*:[ \t]*(<\[[\s\S]*?\]>|\{[\s\S]*?\}|[^\r\n]*)$/gm;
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
