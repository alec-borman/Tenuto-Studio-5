import { TemporalEngine } from '../parser/TemporalEngine';
import { PitchEngine } from '../parser/PitchEngine';
import type {
  BowTechnique,
  DynamicAccentType,
  MuteType,
  VibratoMode,
} from '../audio/orchestra/types';

export interface TokenModifierPatch {
  duration?: string;
  velocity?: number;
  pan?: number;
  chance?: number;
  articulation?: string | null;
  mute?: MuteType | '' | null;
  bowTechnique?: BowTechnique | '' | null;
  dynamicAccent?: DynamicAccentType | '' | null;
  vibratoMode?: VibratoMode | '' | null;
  niente?: boolean | null;
  expression?: [number, number] | null;
  flutterTongue?: boolean | null;
  harmonics?: boolean | null;
  portamento?: boolean | number | null;
  detune?: number | null;
  lyric?: string;
  swell?: 'crescendo' | 'diminuendo' | '' | null;
  ornament?:
    | 'vib'
    | 'trill'
    | 'mordent'
    | 'arp'
    | 'ped'
    | 'fermata'
    | 'trem'
    | 'portamento'
    | ''
    | null;
  pushMs?: number | null;
  pullMs?: number | null;
}

export interface MixerASTMutation {
  mutationType:
    | 'VOLUME_UPDATE'
    | 'PAN_UPDATE'
    | 'PATCH_UPDATE'
    | 'MACRO_UPDATE'
    | 'ADD_FX'
    | 'UPDATE_FX_PARAM'
    | 'REMOVE_FX'
    | 'SEND_UPDATE'
    | 'ADD_RETURN_TRACK'
    | 'GROUP_VOLUME_UPDATE'
    | 'META_SIDECHAIN_UPDATE'
    | 'META_SIDECHAIN_TAP_UPDATE'
    | 'META_UPDATE'
    | string;
  trackId?: string;
  groupId?: string;
  tapMode?: string;
  value?: number | string;
  patchName?: string;
  macroKey?: string;
  macroValue?: number;
  fxType?: string;
  fxParams?: Record<string, any>;
  sendId?: string;
  sendLevel?: number;
  returnId?: string;
  returnName?: string;
  source?: string;
  target?: string;
  metaKey?: string;
  metaValue?: string | number | boolean;
  expectedSyntax?: string;
}

const SHARP_NOTES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const FLAT_NOTES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

function gcdInt(a: number, b: number): number {
  return b === 0 ? a : gcdInt(b, a % b);
}

/**
 * Complexity-Penalized Farey-Sequence Rational Snapping (`v5.7.0`):
 * Minimizes `|x - p/q| + lambda * q` over clean musical denominators
 * `D = {1, 2, 3, 4, 6, 8, 12, 16, 24, 32}` (`lambda = 5e-4`) so proportional `flow`
 * drags never produce pathological fractions like `37/128`.
 */
export function snapFareyRational(
  valWhole: number,
  lambda: number = 5e-4
): { numerator: number; denominator: number } {
  const cleanDenominators = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  const safeVal = Math.max(1 / 32, valWhole);
  let bestNum = 1;
  let bestDen = 4;
  let bestCost = Infinity;

  for (const q of cleanDenominators) {
    const p = Math.max(1, Math.round(safeVal * q));
    const cost = Math.abs(safeVal - p / q) + lambda * q;
    if (cost < bestCost) {
      bestCost = cost;
      bestNum = p;
      bestDen = q;
    }
  }

  const div = gcdInt(Math.abs(bestNum), Math.abs(bestDen));
  return { numerator: bestNum / div, denominator: bestDen / div };
}

export class TopologicalMutator {
  private temporalEngine: TemporalEngine;
  private pitchEngine: PitchEngine;

  constructor() {
    this.temporalEngine = new TemporalEngine();
    this.pitchEngine = new PitchEngine();
  }

  private gcd(a: number, b: number): number {
    return b === 0 ? a : this.gcd(b, a % b);
  }

  private approximateFraction(val: number, maxDenominator: number = 128) {
    let bestNum = 1;
    let bestDen = 1;
    let minError = Infinity;

    for (let den = 1; den <= maxDenominator; den++) {
      const num = Math.round(val * den);
      const error = Math.abs(val - num / den);
      if (error < minError) {
        minError = error;
        bestNum = num;
        bestDen = den;
      }
    }
    return { numerator: bestNum, denominator: bestDen };
  }

  /**
   * Complexity-Penalized Farey-Sequence Rational Snapping (`v5.7.0`):
   * Minimizes `|x - p/q| + lambda * q` over clean musical denominators
   * `D = {1, 2, 3, 4, 6, 8, 12, 16, 24, 32}` (`lambda = 5e-4`) so proportional `flow`
   * drags never produce pathological fractions like `37/128`.
   */
  public snapFareyRational(
    valWhole: number,
    lambda: number = 5e-4
  ): { numerator: number; denominator: number } {
    return snapFareyRational(valWhole, lambda);
  }

  /**
   * Splits a raw token (e.g. `c4:4.stacc.vol(90)` or `[c4 e4 g4]:2.fx(reverb, @{mix: 0.4})~`)
   * into its pitch/chord core, duration string, chained modifiers, and trailing tie flag.
   */
  public decomposeToken(rawToken: string): {
    pitchPart: string;
    durationPart: string | null;
    modifiers: string[];
    hasTie: boolean;
    tiePosition?: 'mid' | 'end';
  } {
    const trimmed = rawToken.trim();
    const hasTrailingTie = trimmed.endsWith('~');
    const withoutTie = hasTrailingTie ? trimmed.slice(0, -1) : trimmed;

    const modifiers: string[] = [];
    let current = '';
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let inQuotes = false;
    let core: string | null = null;

    for (let i = 0; i < withoutTie.length; i++) {
      const ch = withoutTie[i];
      if (ch === '"' && withoutTie[i - 1] !== '\\') inQuotes = !inQuotes;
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
        const nextChar = withoutTie[i + 1] || '';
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

    const hasMidTie = core.endsWith('~');
    if (hasMidTie) {
      core = core.slice(0, -1);
    }
    const hasTie = hasTrailingTie || hasMidTie;
    const tiePosition: 'mid' | 'end' | undefined = hasTie
      ? hasMidTie && !hasTrailingTie && modifiers.length > 0
        ? 'mid'
        : 'end'
      : undefined;

    const colonIdx = core.indexOf(':');
    if (colonIdx === -1) {
      return { pitchPart: core, durationPart: null, modifiers, hasTie, tiePosition };
    }

    return {
      pitchPart: core.slice(0, colonIdx),
      durationPart: core.slice(colonIdx + 1),
      modifiers,
      hasTie,
      tiePosition,
    };
  }

  public recomposeToken(parts: {
    pitchPart: string;
    durationPart: string | null;
    modifiers: string[];
    hasTie: boolean;
    tiePosition?: 'mid' | 'end';
  }): string {
    const durSuffix = parts.durationPart ? `:${parts.durationPart}` : '';
    const modSuffix =
      parts.modifiers.length > 0 ? '.' + parts.modifiers.join('.') : '';
    if (!parts.hasTie) {
      return `${parts.pitchPart}${durSuffix}${modSuffix}`;
    }
    if (parts.tiePosition === 'mid' && parts.modifiers.length > 0) {
      return `${parts.pitchPart}${durSuffix}~${modSuffix}`;
    }
    return `${parts.pitchPart}${durSuffix}${modSuffix}~`;
  }

  public resizeDuration(
    rawToken: string,
    deltaWidth: number,
    zScale: number,
    fallbackDuration?: { numerator: number; denominator: number },
    referenceBpm: number = 120
  ): string {
    const { pitchPart, durationPart, modifiers, hasTie, tiePosition } =
      this.decomposeToken(rawToken);

    if (!durationPart && !fallbackDuration) {
      throw new Error(`Invalid token format, missing duration: ${rawToken}`);
    }

    const parsedDur = durationPart ? this.temporalEngine.parseDuration(':' + durationPart) : null;
    const dragRatio = deltaWidth / zScale;

    // Chronometric wall-clock duration resize (`:350ms`, `:4.5s`, `:2m`, `:open`)
    if (parsedDur && parsedDur.timebase === 'seconds' && parsedDur.chronoSeconds) {
      const origSec =
        parsedDur.chronoSeconds.numerator / Math.max(1, parsedDur.chronoSeconds.denominator);
      const secPerWhole = 240 / Math.max(20, referenceBpm || 120);
      const nextSec = Math.max(0.02, origSec + dragRatio * secPerWhole);
      const preferMs = durationPart ? /ms$/i.test(durationPart) && nextSec < 2.0 : nextSec < 1.0;
      const newChronoPart = preferMs
        ? `${Math.max(20, Math.round(nextSec * 1000))}ms`
        : `${Number(nextSec.toFixed(3))}s`;
      return this.recomposeToken({
        pitchPart,
        durationPart: newChronoPart,
        modifiers,
        hasTie,
        tiePosition,
      });
    }

    const { numerator: N1, denominator: D1 } = parsedDur
      ? parsedDur
      : {
          numerator: fallbackDuration!.numerator || 1,
          denominator: fallbackDuration!.denominator || 4,
        };

    const { numerator: N2, denominator: D2 } = this.approximateFraction(dragRatio, 128);

    let newNum = N1 * D2 + N2 * D1;
    let newDen = D1 * D2;

    if (newNum <= 0) {
      newNum = 1;
      newDen = 64;
    }

    const divisor = this.gcd(Math.abs(newNum), Math.abs(newDen));
    newNum /= divisor;
    newDen /= divisor;

    const newDurationPart = newNum === 1 ? `${newDen}` : `${newNum}/${newDen}`;

    return this.recomposeToken({
      pitchPart,
      durationPart: newDurationPart,
      modifiers,
      hasTie,
      tiePosition,
    });
  }

  public midiToPitchLiteral(midi: number, preferFlats: boolean = false): string {
    const clamped = Math.max(0, Math.min(127, Math.round(midi)));
    const octave = Math.floor(clamped / 12) - 1;
    const noteIdx = clamped % 12;
    const step = preferFlats ? FLAT_NOTES[noteIdx] : SHARP_NOTES[noteIdx];
    return `${step}${octave}`;
  }

  /**
   * Transposes a single note token (`c4:4.stacc`) or chord token (`[c4 e4 g4]:2.mf`)
   * by `semitoneDelta` semitones while preserving duration, modifiers, and ties.
   * If `originalMidi` is provided for a chord token, only the matching voice in the chord is transposed.
   */
  public transposePitch(
    rawToken: string,
    semitoneDelta: number,
    preferFlats?: boolean,
    originalMidi?: number
  ): string {
    if (semitoneDelta === 0) return rawToken;
    const { pitchPart, durationPart, modifiers, hasTie, tiePosition } =
      this.decomposeToken(rawToken);

    const useFlats =
      preferFlats !== undefined
        ? preferFlats
        : /[a-g]b\d*/i.test(pitchPart) && !pitchPart.includes('#');

    if (pitchPart.startsWith('[') && pitchPart.endsWith(']')) {
      const innerNotes = pitchPart
        .slice(1, -1)
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      this.pitchEngine.reset(4);
      let matchedSingleVoice = false;
      const transposedNotes = innerNotes.map((n) => {
        const parsed = this.pitchEngine.parsePitch(n);
        if (parsed.isRest || parsed.isSpacer || parsed.gridKey) return n;
        if (typeof originalMidi === 'number' && originalMidi > 0) {
          if (!matchedSingleVoice && parsed.midi === originalMidi) {
            matchedSingleVoice = true;
            return this.midiToPitchLiteral(parsed.midi + semitoneDelta, useFlats);
          }
          return n;
        }
        return this.midiToPitchLiteral(parsed.midi + semitoneDelta, useFlats);
      });
      return this.recomposeToken({
        pitchPart: `[${transposedNotes.join(' ')}]`,
        durationPart,
        modifiers,
        hasTie,
        tiePosition,
      });
    }

    this.pitchEngine.reset(4);
    const parsed = this.pitchEngine.parsePitch(pitchPart);
    if (parsed.isRest || parsed.isSpacer || parsed.gridKey) {
      return rawToken;
    }

    const baseMidi =
      typeof originalMidi === 'number' && originalMidi > 0 ? originalMidi : parsed.midi;
    const nextPitch = this.midiToPitchLiteral(baseMidi + semitoneDelta, useFlats);
    return this.recomposeToken({
      pitchPart: nextPitch,
      durationPart,
      modifiers,
      hasTie,
      tiePosition,
    });
  }

  /**
   * Surgically updates duration, velocity, pan, probability, or articulation on a token
   * without clobbering unrelated chained modifiers.
   */
  public mutateTokenModifiers(rawToken: string, patch: TokenModifierPatch): string {
    const parts = this.decomposeToken(rawToken);

    if (patch.duration !== undefined) {
      const cleanDur = patch.duration.replace(/^:/, '').trim();
      if (cleanDur.startsWith('1/')) {
        parts.durationPart = cleanDur.slice(2);
      } else {
        parts.durationPart = cleanDur;
      }
    }

    let mods = [...parts.modifiers];

    if (patch.pan !== undefined) {
      const clampedPan = Math.max(-1, Math.min(1, Number(patch.pan.toFixed(2))));
      mods = mods.filter((m) => !m.startsWith('pan('));
      mods.push(`pan(${clampedPan})`);
    }

    if (patch.velocity !== undefined) {
      const clampedVel = Math.max(0, Math.min(127, Math.round(patch.velocity)));
      // Veto P-11: keep `sfz` orthogonal to `velocity` (stripped only by `dynamicAccent`)
      mods = mods.filter(
        (m) =>
          !['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'].includes(m) &&
          !m.startsWith('vol(')
      );
      mods.push(`vol(${clampedVel})`);
    }

    if (patch.chance !== undefined) {
      const clampedChance = Math.max(0, Math.min(100, Math.round(patch.chance)));
      mods = mods.filter((m) => !m.startsWith('chance(') && !m.startsWith('prob('));
      mods.push(`chance(${clampedChance}%)`);
    }

    if (patch.articulation !== undefined) {
      mods = mods.filter(
        (m) =>
          ![
            'stacc',
            'staccato',
            'spicc',
            'spiccato',
            'marc',
            'marcato',
            'ten',
            'tenuto',
            'accent',
            'legato',
            'slur',
            'pizz',
            'pizzicato',
            'arco',
          ].includes(m)
      );
      if (patch.articulation) {
        mods.unshift(patch.articulation);
      }
    }

    if (patch.lyric !== undefined) {
      mods = mods.filter(
        (m) => !m.startsWith('lyric(') && !m.startsWith('word(') && !m.startsWith('vox(')
      );
      const cleanLyric = patch.lyric.trim().replace(/"/g, "'");
      if (cleanLyric.length > 0) {
        mods.push(`lyric("${cleanLyric}")`);
      }
    }

    if (patch.swell !== undefined) {
      mods = mods.filter(
        (m) =>
          !['cresc', 'crescendo', 'dim', 'diminuendo', 'decresc', 'decrescendo'].includes(m) &&
          !m.startsWith('cresc(') &&
          !m.startsWith('crescendo(') &&
          !m.startsWith('dim(') &&
          !m.startsWith('diminuendo(') &&
          !m.startsWith('decresc(') &&
          !m.startsWith('decrescendo(')
      );
      if (patch.swell === 'crescendo') {
        mods.push('cresc');
      } else if (patch.swell === 'diminuendo') {
        mods.push('dim');
      }
    }

    if (patch.ornament !== undefined) {
      mods = mods.filter(
        (m) =>
          ![
            'vib',
            'vibrato',
            'tr',
            'trill',
            'mordent',
            'turn',
            'arp',
            'strum',
            'rolled',
            'ped',
            'pedal',
            'fermata',
            'hold',
            'trem',
            'tremolo',
            'portamento',
            'port',
          ].includes(m) &&
          !(patch.ornament === 'vib' && ['non_vib', 'senza_vib', 'nv'].includes(m)) &&
          !m.startsWith('roll(') &&
          !m.startsWith('trem(') &&
          !m.startsWith('trill(') &&
          !m.startsWith('portamento(') &&
          !m.startsWith('port(')
      );
      if (patch.ornament) {
        mods.push(patch.ornament);
      }
    }

    if (patch.pullMs !== undefined) {
      mods = mods.filter((m) => !m.startsWith('pull(') && !m.startsWith('push('));
      if (typeof patch.pullMs === 'number' && patch.pullMs > 0) {
        mods.push(`pull(${Math.round(patch.pullMs)}ms)`);
      } else if (typeof patch.pullMs === 'number' && patch.pullMs < 0) {
        mods.push(`push(${Math.round(Math.abs(patch.pullMs))}ms)`);
      }
    }

    if (patch.pushMs !== undefined && patch.pullMs === undefined) {
      mods = mods.filter((m) => !m.startsWith('push('));
      if (typeof patch.pushMs === 'number' && patch.pushMs > 0) {
        mods.push(`push(${Math.round(patch.pushMs)}ms)`);
      }
    }

    // Orthogonal orchestral slots appended after existing slots (Veto P-11)
    if (patch.mute !== undefined) {
      mods = mods.filter(
        (m) =>
          ![
            'con_sord',
            'con_sordino',
            'sordino',
            'senza_sord',
            'senza_sordino',
            'straight_mute',
            'cup_mute',
            'harmon_mute',
            'stopped',
            'gestopft',
          ].includes(m)
      );
      if (patch.mute && patch.mute !== 'none') {
        mods.push(patch.mute);
      }
    }

    if (patch.bowTechnique !== undefined) {
      mods = mods.filter(
        (m) =>
          ![
            'sul_pont',
            'sul_ponticello',
            'sul_tasto',
            'tasto',
            'flautando',
            'col_legno',
            'col_legno_battuto',
            'col_legno_tratto',
          ].includes(m)
      );
      if (
        patch.bowTechnique === 'sul_pont' ||
        patch.bowTechnique === 'sul_tasto' ||
        patch.bowTechnique === 'col_legno'
      ) {
        mods.push(patch.bowTechnique);
      }
    }

    if (patch.dynamicAccent !== undefined) {
      mods = mods.filter((m) => !['fp', 'sfp', 'sfz', 'rfz', 'subp', 'sub_p'].includes(m));
      if (patch.dynamicAccent && patch.dynamicAccent !== 'none') {
        mods.push(patch.dynamicAccent);
      }
    }

    if (patch.vibratoMode !== undefined) {
      mods = mods.filter(
        (m) =>
          !['vib', 'vibrato', 'non_vib', 'senza_vib', 'nv', 'molto_vib'].includes(m) &&
          !m.startsWith('vib(')
      );
      if (patch.vibratoMode === 'vib') {
        mods.push('vib');
      } else if (patch.vibratoMode === 'non_vib') {
        mods.push('non_vib');
      }
    }

    if (patch.niente !== undefined) {
      mods = mods.filter((m) => !['niente', 'al_niente', 'dal_niente'].includes(m));
      if (patch.niente === true) {
        mods.push('niente');
      }
    }

    if (patch.expression !== undefined) {
      mods = mods.filter((m) => !m.startsWith('expr('));
      if (Array.isArray(patch.expression) && patch.expression.length >= 2) {
        const a = Math.max(0, Math.min(127, Math.round(patch.expression[0])));
        const b = Math.max(0, Math.min(127, Math.round(patch.expression[1])));
        mods.push(`expr(${a},${b})`);
      }
    }

    if (patch.flutterTongue !== undefined) {
      // Veto P-07: strip bare flutter/flutter_tongue/flz only (leave synth flutter(...) intact)
      // and emit canonical `flutter_tongue`
      mods = mods.filter((m) => !['flutter', 'flutter_tongue', 'flz'].includes(m));
      if (patch.flutterTongue === true) {
        mods.push('flutter_tongue');
      }
    }

    if (patch.harmonics !== undefined) {
      // Never strip parameterized synth `harmonics(val)`
      mods = mods.filter((m) => !['harmonics', 'harmonic', 'flageolet'].includes(m));
      if (patch.harmonics === true) {
        mods.push('harmonics');
      }
    }

    if (patch.portamento !== undefined) {
      mods = mods.filter(
        (m) =>
          m !== 'portamento' &&
          m !== 'port' &&
          !m.startsWith('portamento(') &&
          !m.startsWith('port(')
      );
      if (patch.portamento === true) {
        mods.push('portamento');
      } else if (typeof patch.portamento === 'number' && patch.portamento > 0) {
        mods.push(`portamento(${Math.round(patch.portamento)}ms)`);
      }
    }

    if (patch.detune !== undefined) {
      mods = mods.filter((m) => !m.startsWith('detune('));
      if (typeof patch.detune === 'number' && patch.detune > 0) {
        const clampedDetune = Math.max(0, Math.min(100, Math.round(patch.detune)));
        mods.push(`detune(${clampedDetune})`);
      }
    }

    parts.modifiers = mods;
    return this.recomposeToken(parts);
  }

  /**
   * Replaces a specific event's token in `sourceCode` using its exact character span
   * (`sourceStartOffset`..`sourceEndOffset`) or `(line, col)` coordinates, falling back
   * to substring replacement only when span metadata is absent.
   */
  public replaceEventInSource(
    sourceCode: string,
    event: {
      rawToken?: string;
      sourceStartOffset?: number;
      sourceEndOffset?: number;
      line?: number;
      col?: number;
      fromMacro?: boolean;
    },
    mutatedToken: string
  ): string {
    if (!event || !event.rawToken || event.fromMacro) return sourceCode;

    // 1. Exact character offset replacement (CRLF-exact)
    if (
      typeof event.sourceStartOffset === 'number' &&
      typeof event.sourceEndOffset === 'number' &&
      event.sourceStartOffset >= 0 &&
      event.sourceEndOffset <= sourceCode.length
    ) {
      const sliceAtSpan = sourceCode.slice(event.sourceStartOffset, event.sourceEndOffset);
      if (sliceAtSpan === event.rawToken) {
        return (
          sourceCode.slice(0, event.sourceStartOffset) +
          mutatedToken +
          sourceCode.slice(event.sourceEndOffset)
        );
      }
    }

    // 2. 1-based Line & Column coordinate replacement (CRLF-safe & comment-safe)
    if (typeof event.line === 'number' && event.line >= 1) {
      const lines = sourceCode.split('\n');
      const lineIdx = event.line - 1;
      if (lineIdx < lines.length) {
        const fullLine = lines[lineIdx];
        const hasCr = fullLine.endsWith('\r');
        const lineText = hasCr ? fullLine.slice(0, -1) : fullLine;
        const crSuffix = hasCr ? '\r' : '';

        // Strip unquoted trailing comment for search boundaries
        let codeLimit = lineText.length;
        let inQuotes = false;
        for (let c = 0; c < lineText.length; c++) {
          if (lineText[c] === '"' && lineText[c - 1] !== '\\') {
            inQuotes = !inQuotes;
          } else if (!inQuotes && c + 1 < lineText.length) {
            if (
              (lineText[c] === '%' && lineText[c + 1] === '%') ||
              (lineText[c] === '/' && lineText[c + 1] === '/')
            ) {
              codeLimit = c;
              break;
            }
          }
        }
        const codePart = lineText.slice(0, codeLimit);
        const colIdx = typeof event.col === 'number' && event.col >= 1 ? event.col - 1 : 0;

        if (
          colIdx + event.rawToken.length <= codePart.length &&
          codePart.slice(colIdx, colIdx + event.rawToken.length) === event.rawToken
        ) {
          lines[lineIdx] =
            lineText.slice(0, colIdx) +
            mutatedToken +
            lineText.slice(colIdx + event.rawToken.length) +
            crSuffix;
          return lines.join('\n');
        }

        let probe = 0;
        while (probe < codePart.length) {
          const tokenIdxInLine = codePart.indexOf(event.rawToken, probe);
          if (tokenIdxInLine === -1) break;
          const before = tokenIdxInLine > 0 ? codePart[tokenIdxInLine - 1] : ' ';
          const endPos = tokenIdxInLine + event.rawToken.length;
          const after = endPos < codePart.length ? codePart[endPos] : ' ';
          if (/[\s:{\[(|<>]/.test(before) && /[\s|}\])>~]/.test(after)) {
            lines[lineIdx] =
              lineText.slice(0, tokenIdxInLine) +
              mutatedToken +
              lineText.slice(endPos) +
              crSuffix;
            return lines.join('\n');
          }
          probe = tokenIdxInLine + 1;
        }
      }
    }

    // 3. Fallback first-match replacement (function replacer avoids `$` expansion)
    return sourceCode.replace(event.rawToken, () => mutatedToken);
  }

  /**
   * Transposes all melodic and chord events occurring on `targetStartWhole` across the score
   * (excluding rests, spacers, and `style=grid` drum tokens) by `semitoneDelta` semitones.
   * Deduplicates shared chord spans and applies replacements in reverse character-offset order
   * so earlier replacements never shift the offsets of later tokens in the document.
   */
  public transposeBeatEventsInSource(
    sourceCode: string,
    allEvents: Array<{
      rawToken?: string;
      startTime?: { numerator: number; denominator: number };
      pitch?: { midi: number; isRest?: boolean; isSpacer?: boolean; gridKey?: string };
      style?: string;
      sourceStartOffset?: number;
      sourceEndOffset?: number;
      line?: number;
      col?: number;
    }>,
    targetStartWhole: number,
    semitoneDelta: number,
    preferFlats?: boolean
  ): string {
    if (!sourceCode.trim() || semitoneDelta === 0 || !allEvents || allEvents.length === 0) {
      return sourceCode;
    }

    const matchingEvents = allEvents.filter((ev) => {
      if (!ev || !ev.rawToken || !ev.pitch) return false;
      if (ev.pitch.isRest || ev.pitch.isSpacer || ev.pitch.gridKey || ev.style === 'grid') {
        return false;
      }
      if (ev.pitch.midi <= 0) return false;
      const stWhole = ev.startTime
        ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
        : 0;
      return Math.abs(stWhole - targetStartWhole) < 1e-4;
    });

    if (matchingEvents.length === 0) return sourceCode;

    // Group events by their exact source span so multi-note chords `[c4 e4 g4]:4` are transposed
    // once as a complete chord rather than 3 separate times.
    const spanGroups = new Map<
      string,
      {
        event: (typeof matchingEvents)[0];
        count: number;
      }
    >();

    for (const ev of matchingEvents) {
      const key =
        typeof ev.sourceStartOffset === 'number'
          ? `offset:${ev.sourceStartOffset}`
          : `loc:${ev.line ?? 0}:${ev.col ?? 0}:${ev.rawToken}`;
      const existing = spanGroups.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        spanGroups.set(key, { event: ev, count: 1 });
      }
    }

    const sortedGroups = Array.from(spanGroups.values()).sort((a, b) => {
      const offA = a.event.sourceStartOffset ?? -1;
      const offB = b.event.sourceStartOffset ?? -1;
      if (offA !== -1 && offB !== -1 && offA !== offB) {
        return offB - offA; // Reverse order (end of file -> start of file)
      }
      const lineDiff = (b.event.line ?? 0) - (a.event.line ?? 0);
      if (lineDiff !== 0) return lineDiff;
      return (b.event.col ?? 0) - (a.event.col ?? 0);
    });

    let nextCode = sourceCode;
    for (const group of sortedGroups) {
      const ev = group.event;
      const rawToken = ev.rawToken!;
      const isBracketChord = rawToken.trim().startsWith('[');
      // Transpose the entire chord when a beat-wide mutation is active, or use originalMidi for single notes
      const originalMidi = isBracketChord ? undefined : ev.pitch?.midi;
      const mutatedToken = this.transposePitch(
        rawToken,
        semitoneDelta,
        preferFlats,
        originalMidi
      );
      if (mutatedToken !== rawToken) {
        nextCode = this.replaceEventInSource(nextCode, ev, mutatedToken);
      }
    }

    return nextCode;
  }

  /**
   * Surgically mutates `meta`, `var <track>_vol`, or `def <track>` lines in `sourceCode`
   * when the Mixer, Device Rack, or Transport dispatches an AST update, preserving all
   * user comments (`%%`) and document formatting.
   */
  public applyMixerMutationToSource(sourceCode: string, mutation: MixerASTMutation): string {
    if (!sourceCode.trim()) return sourceCode;

    // 1. Meta block updates (sidechain, tempo, key, scale, crossfader, quantize_launch)
    if (mutation.mutationType === 'META_SIDECHAIN_TAP_UPDATE') {
      return this.applyMixerMutationToSource(sourceCode, {
        mutationType: 'META_UPDATE',
        metaKey: 'sidechain_tap',
        metaValue: mutation.tapMode || 'post_fx',
      });
    }

    if (
      mutation.mutationType === 'GROUP_VOLUME_UPDATE' &&
      mutation.groupId &&
      mutation.value !== undefined
    ) {
      const gId = mutation.groupId;
      const vol = Math.max(0, Math.min(127, Math.round(Number(mutation.value))));
      const varRegex = new RegExp(`(\\bvar\\s+${gId}_vol\\s*=\\s*)(\\d+)`);
      if (varRegex.test(sourceCode)) {
        return sourceCode.replace(varRegex, `$1${vol}`);
      }
      const groupLineRegex = new RegExp(`(^\\s*group\\s+${gId}\\b[^\\n]*$)`, 'm');
      if (groupLineRegex.test(sourceCode)) {
        return sourceCode.replace(groupLineRegex, `var ${gId}_vol = ${vol}\n$1`);
      }
      return sourceCode;
    }

    if (
      mutation.mutationType === 'META_SIDECHAIN_UPDATE' ||
      mutation.mutationType === 'META_UPDATE'
    ) {
      const key =
        mutation.mutationType === 'META_SIDECHAIN_UPDATE'
          ? 'sidechain'
          : mutation.metaKey || 'tempo';
      const rawVal =
        mutation.mutationType === 'META_SIDECHAIN_UPDATE'
          ? mutation.source ?? ''
          : mutation.metaValue ?? '';
      const formattedVal =
        typeof rawVal === 'string' ? `"${rawVal}"` : String(rawVal);

      // Find top-level `meta @{ ... }` outside `measure { ... }` blocks
      const measureRanges: Array<[number, number]> = [];
      const mRegex = /\bmeasure\s+\d+(?:\s*-\s*\d+)?\s*\{/gi;
      let mm: RegExpExecArray | null;
      while ((mm = mRegex.exec(sourceCode)) !== null) {
        let depth = 1;
        let cur = mm.index + mm[0].length;
        let inQ = false;
        while (cur < sourceCode.length && depth > 0) {
          const ch = sourceCode[cur];
          if (ch === '"' && sourceCode[cur - 1] !== '\\') inQ = !inQ;
          else if (!inQ) {
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
          }
          cur++;
        }
        measureRanges.push([mm.index, cur]);
        mRegex.lastIndex = cur;
      }

      const metaScan = /(\bmeta\s*@\{)([^}]*)(\})/gi;
      let candidate: RegExpExecArray | null;
      let chosenMatch: RegExpExecArray | null = null;
      while ((candidate = metaScan.exec(sourceCode)) !== null) {
        const insideMeasure = measureRanges.some(
          ([s, e]) => candidate!.index >= s && candidate!.index < e
        );
        if (!insideMeasure) {
          chosenMatch = candidate;
          break;
        }
      }

      if (chosenMatch) {
        const prefix = chosenMatch[1];
        const body = chosenMatch[2];
        const suffix = chosenMatch[3];
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const keyRegex = new RegExp(`(\\b${escapedKey}\\s*:\\s*)("[^"]*"|[^,\\s}]+)`, 'i');
        let nextBody: string;
        if (keyRegex.test(body)) {
          nextBody = body.replace(keyRegex, (_m, p1) => `${p1}${formattedVal}`);
        } else {
          const trimmedBody = body.trim();
          nextBody = trimmedBody
            ? ` ${trimmedBody}, ${key}: ${formattedVal} `
            : ` ${key}: ${formattedVal} `;
        }
        const replacement = `${prefix}${nextBody}${suffix}`;
        return (
          sourceCode.slice(0, chosenMatch.index) +
          replacement +
          sourceCode.slice(chosenMatch.index + chosenMatch[0].length)
        );
      }

      // Insert top-level `meta @{ ... }` immediately after `tenuto "..." {` or at line 0
      const tenutoHeader = sourceCode.match(/^([^\n]*\btenuto\s+"[^"]*"[^{]*\{\r?\n)/i);
      const newline = sourceCode.includes('\r\n') ? '\r\n' : '\n';
      if (tenutoHeader && tenutoHeader.index !== undefined) {
        const insertAt = tenutoHeader.index + tenutoHeader[0].length;
        return (
          sourceCode.slice(0, insertAt) +
          `  meta @{ ${key}: ${formattedVal} }${newline}` +
          sourceCode.slice(insertAt)
        );
      }
      return `meta @{ ${key}: ${formattedVal} }${newline}${sourceCode}`;
    }

    if (mutation.mutationType === 'ADD_RETURN_TRACK') {
      const returnId = mutation.returnId || 'rev_bus';
      const returnName = mutation.returnName || 'Hall Return';
      const fxType = mutation.fxType || 'hybrid_reverb';
      const returnLine = `  return ${returnId} "${returnName}" .fx(${fxType}, @{mix: 1.0})`;

      const firstDefOrMeasure = sourceCode.search(/^\s*(?:def|measure|scene|clip)\b/m);
      if (firstDefOrMeasure !== -1) {
        return (
          sourceCode.slice(0, firstDefOrMeasure) +
          `${returnLine}\n` +
          sourceCode.slice(firstDefOrMeasure)
        );
      }
      return `${sourceCode.trim()}\n${returnLine}\n`;
    }

    const trackId = mutation.trackId;
    if (!trackId) return sourceCode;

    // 2. Track Volume update (`var <trackId>_vol = <val>` or `vol=<val>` on `def <trackId>`)
    if (mutation.mutationType === 'VOLUME_UPDATE' && mutation.value !== undefined) {
      const vol = Math.max(0, Math.min(127, Math.round(Number(mutation.value))));
      const varRegex = new RegExp(`(\\bvar\\s+${trackId}_vol\\s*=\\s*)(\\d+)`);
      if (varRegex.test(sourceCode)) {
        return sourceCode.replace(varRegex, `$1${vol}`);
      }

      const defVolRegex = new RegExp(
        `(^\\s*def\\s+${trackId}\\b[^\\n]*?\\bvol(?:ume)?\\s*=\\s*)(\\d+)`,
        'm'
      );
      if (defVolRegex.test(sourceCode)) {
        return sourceCode.replace(defVolRegex, `$1${vol}`);
      }

      const defLineRegex = new RegExp(`(^\\s*def\\s+${trackId}\\b[^\\n]*$)`, 'm');
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `var ${trackId}_vol = ${vol}\n$1`);
      }
      return sourceCode;
    }

    // 3. Track Pan update (`pan=<val>` on `def <trackId>`)
    if (mutation.mutationType === 'PAN_UPDATE' && mutation.value !== undefined) {
      const pan = Math.max(-1, Math.min(1, Number(Number(mutation.value).toFixed(2))));
      const defPanRegex = new RegExp(
        `(^\\s*def\\s+${trackId}\\b[^\\n]*?\\bpan\\s*=\\s*)(-?\\d+(?:\\.\\d+)?)`,
        'm'
      );
      if (defPanRegex.test(sourceCode)) {
        return sourceCode.replace(defPanRegex, `$1${pan}`);
      }

      const defLineRegex = new RegExp(`(^\\s*def\\s+${trackId}\\b[^\\n]*?)(?=\\s*(?:%%|\\/\\/|$))`, 'm');
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `$1 pan=${pan}`);
      }
      return sourceCode;
    }

    // 4. Add FX to Track (`def <trackId> ... .fx(type, @{mix: 0.5})`)
    if (mutation.mutationType === 'ADD_FX' && mutation.fxType) {
      const params = mutation.fxParams || { mix: 0.5 };
      const paramPairs = Object.entries(params)
        .map(([k, v]) => `${k}: ${typeof v === 'string' ? `"${v}"` : v}`)
        .join(', ');
      const fxString =
        mutation.expectedSyntax || `.fx(${mutation.fxType}, @{${paramPairs}})`;

      const defLineRegex = new RegExp(
        `(^\\s*(?:def|def_return|return|group)\\s+${trackId}\\b[^\\n]*?)(?=\\s*(?:%%|\\/\\/|$))`,
        'm'
      );
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `$1 ${fxString}`);
      }
      return sourceCode;
    }

    // 4b. Update Track Patch (`patch="<patchName>"` on `def <trackId>`)
    if (mutation.mutationType === 'PATCH_UPDATE' && mutation.patchName) {
      const cleanPatch = mutation.patchName.replace(/^"|"$/g, '').trim();
      const defPatchRegex = new RegExp(
        `(^\\s*def\\s+${trackId}\\b[^\\n]*?\\bpatch\\s*=\\s*)("[^"]*"|[a-zA-Z0-9_]+)`,
        'm'
      );
      if (defPatchRegex.test(sourceCode)) {
        return sourceCode.replace(defPatchRegex, `$1"${cleanPatch}"`);
      }
      const defLineRegex = new RegExp(`(^\\s*def\\s+${trackId}\\b[^\\n]*?)(?=\\s*(?:%%|\\/\\/|$))`, 'm');
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `$1 patch="${cleanPatch}"`);
      }
      return sourceCode;
    }

    // 4c. Update Track Macro (`macros=@{key: val}` on `def <trackId>`)
    if (
      mutation.mutationType === 'MACRO_UPDATE' &&
      mutation.macroKey &&
      mutation.macroValue !== undefined
    ) {
      const val = Number(Number(mutation.macroValue).toFixed(3));
      const defMacrosRegex = new RegExp(
        `(^\\s*def\\s+${trackId}\\b[^\\n]*?\\bmacros\\s*=\\s*@\\{)([^}]*)(\\})`,
        'm'
      );
      const macroMatch = sourceCode.match(defMacrosRegex);
      if (macroMatch) {
        const body = macroMatch[2];
        const keyRegex = new RegExp(`(\\b${mutation.macroKey}\\s*:\\s*)(-?\\d+(?:\\.\\d+)?)`);
        const nextBody = keyRegex.test(body)
          ? body.replace(keyRegex, `$1${val}`)
          : `${body.trim() ? body.trim() + ', ' : ''}${mutation.macroKey}: ${val}`;
        return sourceCode.replace(defMacrosRegex, `$1${nextBody}$3`);
      }
      const defLineRegex = new RegExp(`(^\\s*def\\s+${trackId}\\b[^\\n]*?)(?=\\s*(?:%%|\\/\\/|$))`, 'm');
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `$1 macros=@{${mutation.macroKey}: ${val}}`);
      }
      return sourceCode;
    }

    // 4d. Update FX Parameters on Track (`.fx(type, @{...})`)
    if (mutation.mutationType === 'UPDATE_FX_PARAM' && mutation.fxType && mutation.fxParams) {
      const paramPairs = Object.entries(mutation.fxParams)
        .map(([k, v]) => `${k}: ${typeof v === 'string' ? `"${v}"` : v}`)
        .join(', ');
      const updatedFx = `.fx(${mutation.fxType}, @{${paramPairs}})`;
      const trackFxRegex = new RegExp(
        `(^\\s*(?:def|def_return|return|group)\\s+${trackId}\\b[^\\n]*?)\\.fx\\(\\s*${mutation.fxType}\\b[^)]*\\)`,
        'm'
      );
      if (trackFxRegex.test(sourceCode)) {
        return sourceCode.replace(trackFxRegex, `$1${updatedFx}`);
      }
      return sourceCode;
    }

    // 4e. Remove FX from Track
    if (mutation.mutationType === 'REMOVE_FX' && mutation.fxType) {
      const removeFxRegex = new RegExp(
        `(^\\s*(?:def|def_return|return|group)\\s+${trackId}\\b[^\\n]*?)\\s*\\.fx\\(\\s*${mutation.fxType}\\b[^)]*\\)`,
        'm'
      );
      if (removeFxRegex.test(sourceCode)) {
        return sourceCode.replace(removeFxRegex, '$1');
      }
      return sourceCode;
    }

    // 5. Update Send level on `def <trackId>` (`sends=@{rev_bus: 0.5}`)
    if (
      mutation.mutationType === 'SEND_UPDATE' &&
      mutation.sendId &&
      mutation.sendLevel !== undefined
    ) {
      const level = Math.max(0, Math.min(1, Number(mutation.sendLevel.toFixed(2))));
      const defSendsRegex = new RegExp(
        `(^\\s*def\\s+${trackId}\\b[^\\n]*?\\bsends\\s*=\\s*@\\{)([^}]*)(\\})`,
        'm'
      );
      const sendMatch = sourceCode.match(defSendsRegex);
      if (sendMatch) {
        const body = sendMatch[2];
        const keyRegex = new RegExp(`(\\b${mutation.sendId}\\s*:\\s*)(-?\\d+(?:\\.\\d+)?)`);
        const nextBody = keyRegex.test(body)
          ? body.replace(keyRegex, `$1${level}`)
          : `${body.trim() ? body.trim() + ', ' : ''}${mutation.sendId}: ${level}`;
        return sourceCode.replace(defSendsRegex, `$1${nextBody}$3`);
      }

      const defLineRegex = new RegExp(`(^\\s*def\\s+${trackId}\\b[^\\n]*?)(?=\\s*(?:%%|\\/\\/|$))`, 'm');
      if (defLineRegex.test(sourceCode)) {
        return sourceCode.replace(defLineRegex, `$1 sends=@{${mutation.sendId}: ${level}}`);
      }
    }

    return sourceCode;
  }

  public serializeAutomationModifier(
    param: string,
    values: number[],
    curve: string = 'linear'
  ): string {
    const cleanParam = param.trim().toLowerCase();
    const formattedValues = values
      .map((v) => Number(Number(v).toFixed(2)))
      .join(', ');
    const cleanCurve = (curve || 'linear').trim().toLowerCase();
    return `.automate("${cleanParam}", [${formattedValues}], "${cleanCurve}")`;
  }

  private findMeasureBlockSpan(
    sourceCode: string,
    measureNumber: number
  ): { openBraceIdx: number; closeBraceIdx: number } | null {
    const headerRegex = /\bmeasure\s+(\d+)(?:\s*-\s*(\d+))?[^{]*\{/gi;
    let m: RegExpExecArray | null;
    while ((m = headerRegex.exec(sourceCode)) !== null) {
      const startNum = parseInt(m[1], 10);
      const endNum = m[2] ? parseInt(m[2], 10) : startNum;
      const openBraceIdx = m.index + m[0].length - 1;
      let depth = 1;
      let cur = openBraceIdx + 1;
      let inQuotes = false;
      while (cur < sourceCode.length && depth > 0) {
        const ch = sourceCode[cur];
        if (ch === '"' && sourceCode[cur - 1] !== '\\') {
          inQuotes = !inQuotes;
        } else if (!inQuotes) {
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
        }
        cur++;
      }
      const closeBraceIdx = depth === 0 ? cur - 1 : sourceCode.length;
      if (measureNumber >= startNum && measureNumber <= endNum) {
        return { openBraceIdx, closeBraceIdx };
      }
      headerRegex.lastIndex = cur;
    }
    return null;
  }

  /**
   * Surgically updates an existing `.automate("<param>", ...)` modifier on `trackId` in `measureNumber`,
   * or injects a spacer automation token `s:1.automate(...)` into `measureNumber` while preserving
   * all comments and formatting.
   */
  public upsertTrackAutomationInSource(
    sourceCode: string,
    trackId: string,
    measureNumber: number,
    param: string,
    values: number[],
    curve: string = 'linear'
  ): string {
    if (!sourceCode.trim() || !trackId || values.length === 0) return sourceCode;
    const modStr = this.serializeAutomationModifier(param, values, curve);
    const escapedParam = param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedTrackId = trackId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const existingAutoRegex = new RegExp(
      `(\\.automate\\(\\s*"?${escapedParam}"?\\s*,\\s*\\[[^\\]]*\\](?:\\s*,\\s*"?[a-zA-Z0-9_-]+"?)?\\s*\\))`,
      'i'
    );

    // 1. Scoped balanced-brace lookup inside `measure <measureNumber> { ... }`
    const span = this.findMeasureBlockSpan(sourceCode, measureNumber);
    if (span) {
      const mBody = sourceCode.slice(span.openBraceIdx + 1, span.closeBraceIdx);
      const trackHeaderRegex = new RegExp(
        `^([ \\t]*${escapedTrackId}[ \\t]*:(?:[ \\t]+|(?=<\\[|\\{|$)))`,
        'm'
      );
      const headerMatch = trackHeaderRegex.exec(mBody);
      if (headerMatch) {
        const rhsStart = headerMatch.index + headerMatch[0].length;
        const restAfterHeader = mBody.slice(rhsStart);

        const findUnquotedCommentIdx = (lineText: string): number => {
          let inQ = false;
          for (let c = 0; c < lineText.length - 1; c++) {
            if (lineText[c] === '"' && lineText[c - 1] !== '\\') {
              inQ = !inQ;
            } else if (!inQ) {
              if (
                (lineText[c] === '%' && lineText[c + 1] === '%') ||
                (lineText[c] === '/' && lineText[c + 1] === '/')
              ) {
                return c;
              }
            }
          }
          return -1;
        };

        let nextBody: string;
        if (restAfterHeader.startsWith('<[')) {
          // Balanced scan for single-line or multiline `<[ ... ]>` polyphonic container
          let polyDepth = 0;
          let inQ = false;
          let inComment = false;
          let polyEndIdx = -1;
          for (let c = rhsStart; c < mBody.length; c++) {
            const ch = mBody[c];
            if (inComment) {
              if (ch === '\n') inComment = false;
              continue;
            }
            if (ch === '"' && mBody[c - 1] !== '\\') {
              inQ = !inQ;
              continue;
            }
            if (!inQ) {
              if (
                (ch === '%' && mBody[c + 1] === '%') ||
                (ch === '/' && mBody[c + 1] === '/')
              ) {
                inComment = true;
                c++;
                continue;
              }
              if (ch === '<' && mBody[c + 1] === '[') {
                polyDepth++;
                c++;
              } else if (ch === ']' && mBody[c + 1] === '>') {
                polyDepth--;
                c++;
                if (polyDepth === 0) {
                  polyEndIdx = c + 1;
                  break;
                }
              }
            }
          }

          if (polyEndIdx !== -1) {
            const polyBlock = mBody.slice(rhsStart, polyEndIdx);
            let nextPoly: string;
            if (existingAutoRegex.test(polyBlock)) {
              nextPoly = polyBlock.replace(existingAutoRegex, () => modStr);
            } else if (polyBlock.includes('\n')) {
              const inner = polyBlock.slice(2, -2);
              const trimmedInner = inner.trimEnd();
              const trailingWsBeforeClose = inner.slice(trimmedInner.length);
              const newline = polyBlock.includes('\r\n') ? '\r\n' : '\n';
              const lastLineMatch = trimmedInner.match(/(?:^|\n)([^\n]*)$/);
              const lastLine = lastLineMatch ? lastLineMatch[1] : '';
              const indentMatch = lastLine.match(/^([ \t]*)/);
              const voiceIndent = indentMatch && indentMatch[1] ? indentMatch[1] : '    ';
              const lastLineCommentIdx = findUnquotedCommentIdx(lastLine);
              const lastLineCode = (
                lastLineCommentIdx !== -1 ? lastLine.slice(0, lastLineCommentIdx) : lastLine
              ).trimEnd();
              const needsPipe = !lastLineCode.endsWith('|');
              const pipePrefix = needsPipe ? '| ' : '';
              nextPoly = `<[${trimmedInner}${newline}${voiceIndent}${pipePrefix}s:1${modStr}${trailingWsBeforeClose || newline}]>`;
            } else {
              const inner = polyBlock.slice(2, -2).trim();
              const sep = inner.endsWith('|') ? '' : ' |';
              nextPoly = `<[ ${inner}${sep} s:1${modStr} ]>`;
            }
            nextBody = mBody.slice(0, rhsStart) + nextPoly + mBody.slice(polyEndIdx);
          } else {
            // Malformed unclosed `<[`: leave intact rather than corrupting
            nextBody = mBody;
          }
        } else {
          const lineEndIdx = mBody.indexOf('\n', rhsStart);
          const rawEnd = lineEndIdx === -1 ? mBody.length : lineEndIdx;
          const contentEndIdx =
            rawEnd > rhsStart && mBody[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
          const lineRest = mBody.slice(rhsStart, contentEndIdx);
          const commentIdx = findUnquotedCommentIdx(lineRest);
          let codeTrimmed: string;
          let commentSuffix = '';
          if (commentIdx !== -1) {
            const rawCode = lineRest.slice(0, commentIdx);
            const leadingWs = rawCode.match(/([ \t]*)$/)?.[1] || ' ';
            codeTrimmed = rawCode.trim();
            commentSuffix = leadingWs + lineRest.slice(commentIdx);
          } else {
            codeTrimmed = lineRest.trim();
          }

          let nextRhs: string;
          if (existingAutoRegex.test(codeTrimmed)) {
            nextRhs = codeTrimmed.replace(existingAutoRegex, () => modStr);
          } else {
            const cleanRhs = codeTrimmed.replace(/\|$/, '').trim();
            nextRhs = `<[ v1: ${cleanRhs} | v2: s:1${modStr} ]>`;
          }
          nextBody =
            mBody.slice(0, rhsStart) + nextRhs + commentSuffix + mBody.slice(contentEndIdx);
        }

        return (
          sourceCode.slice(0, span.openBraceIdx + 1) +
          nextBody +
          sourceCode.slice(span.closeBraceIdx)
        );
      } else {
        const newline = sourceCode.includes('\r\n') ? '\r\n' : '\n';
        const nextBody = `${mBody.trimEnd()}${newline}    ${trackId}: s:1${modStr} |${newline}  `;
        return (
          sourceCode.slice(0, span.openBraceIdx + 1) +
          nextBody +
          sourceCode.slice(span.closeBraceIdx)
        );
      }
    }

    // 2. Non-measure / sketch mode fallback: replace existing automation if present, else append
    if (existingAutoRegex.test(sourceCode)) {
      return sourceCode.replace(existingAutoRegex, () => modStr);
    }
    return `${sourceCode.trim()} s:1${modStr}`;
  }
}

