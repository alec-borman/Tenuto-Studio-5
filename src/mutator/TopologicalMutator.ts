import { PitchEngine } from '../parser/PitchEngine';

const SHARP_NOTES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const FLAT_NOTES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

export interface TokenParts {
  pitchPart: string;
  durationPart: string | null;
  modifiers: string[];
  hasTie: boolean;
}

export class TopologicalMutator {
  public snapFareyRational(valWhole: number): { numerator: number; denominator: number } {
    const denoms = [1, 2, 3, 4, 6, 8, 12, 16];
    let bestNum = 1, bestDen = 4, bestErr = Infinity;
    for (const d of denoms) {
      const n = Math.max(1, Math.round(valWhole * d));
      const err = Math.abs(n / d - valWhole);
      if (err < bestErr) { bestErr = err; bestNum = n; bestDen = d; }
    }
    return { numerator: bestNum, denominator: bestDen };
  }

  public midiToPitchLiteral(midi: number, preferFlats = false): string {
    const m = Math.max(12, Math.min(108, Math.round(midi)));
    const oct = Math.floor(m / 12) - 1;
    return `${(preferFlats ? FLAT_NOTES : SHARP_NOTES)[m % 12]}${oct}`;
  }

  public decomposeToken(rawToken: string): TokenParts {
    const clean = (rawToken || '').trim();
    const hasTie = clean.endsWith('~');
    const body = hasTie ? clean.slice(0, -1) : clean;
    const colonIdx = body.indexOf(':');
    if (colonIdx === -1) return { pitchPart: body, durationPart: null, modifiers: [], hasTie };
    const pitchPart = body.slice(0, colonIdx);
    const rest = body.slice(colonIdx + 1);
    const durMatch = rest.match(/^([0-9/]+(?:\.(?![a-zA-Z_]))*)(.*)$/);
    const durationPart = durMatch ? durMatch[1] : rest;
    const modStr = durMatch ? durMatch[2] : '';
    const modifiers = modStr ? modStr.split('.').filter(Boolean) : [];
    return { pitchPart, durationPart, modifiers, hasTie };
  }

  public recomposeToken(parts: TokenParts): string {
    let out = parts.pitchPart;
    if (parts.durationPart) out += `:${parts.durationPart}`;
    if (parts.modifiers.length) out += `.${parts.modifiers.join('.')}`;
    if (parts.hasTie) out += '~';
    return out;
  }

  public transposePitch(rawToken: string, semitoneDelta: number, preferFlats = false): string {
    const parts = this.decomposeToken(rawToken);
    if (!parts.pitchPart || /^[rs]/i.test(parts.pitchPart)) return rawToken;
    const pitchEngine = new PitchEngine();
    if (parts.pitchPart.startsWith('[') && parts.pitchPart.endsWith(']')) {
      const inner = parts.pitchPart
        .slice(1, -1)
        .trim()
        .split(/\s+/)
        .map((n) => {
          try {
            const p = pitchEngine.parsePitch(n);
            return p.isRest || p.isSpacer ? n : this.midiToPitchLiteral(p.midi + semitoneDelta, preferFlats);
          } catch { return n; }
        })
        .join(' ');
      return this.recomposeToken({ ...parts, pitchPart: `[${inner}]` });
    }
    try {
      const p = pitchEngine.parsePitch(parts.pitchPart);
      if (p.isRest || p.isSpacer) return rawToken;
      return this.recomposeToken({ ...parts, pitchPart: this.midiToPitchLiteral(p.midi + semitoneDelta, preferFlats) });
    } catch {
      return rawToken;
    }
  }

  public replaceEventInSource(
    sourceCode: string,
    event: { rawToken?: string; sourceStartOffset?: number; sourceEndOffset?: number },
    mutatedToken: string
  ): string {
    if (
      typeof event.sourceStartOffset === 'number' &&
      typeof event.sourceEndOffset === 'number' &&
      event.sourceStartOffset >= 0 &&
      event.sourceEndOffset <= sourceCode.length &&
      event.sourceEndOffset > event.sourceStartOffset
    ) {
      return sourceCode.slice(0, event.sourceStartOffset) + mutatedToken + sourceCode.slice(event.sourceEndOffset);
    }
    if (event.rawToken && sourceCode.includes(event.rawToken)) {
      return sourceCode.replace(event.rawToken, mutatedToken);
    }
    return sourceCode;
  }

  public transposeEvent(sourceCode: string, event: any, semitoneDelta: number): string {
    if (!event?.rawToken) return sourceCode;
    const mutated = this.transposePitch(event.rawToken, semitoneDelta);
    return this.replaceEventInSource(sourceCode, event, mutated);
  }

  public updateEventModifiers(sourceCode: string, event: any, updates: Record<string, any>): string {
    if (!event?.rawToken) return sourceCode;
    const parts = this.decomposeToken(event.rawToken);
    const mods = [...parts.modifiers];
    if (updates.articulation !== undefined) {
      const artSet = new Set(['stacc', 'staccato', 'legato', 'tenuto', 'ten', 'marc', 'marcato', 'pizz', 'trem']);
      const kept = mods.filter((m) => !artSet.has(m));
      if (updates.articulation) kept.push(updates.articulation);
      parts.modifiers = kept;
    }
    if (updates.mute !== undefined) {
      const muteSet = new Set(['con_sord', 'straight_mute', 'cup_mute', 'harmon_mute', 'stopped']);
      const kept = parts.modifiers.filter((m) => !muteSet.has(m));
      if (updates.mute) kept.push(updates.mute);
      parts.modifiers = kept;
    }
    if (typeof updates.velocity === 'number') {
      const v = updates.velocity;
      const dyn = v < 35 ? 'pp' : v < 55 ? 'p' : v < 72 ? 'mp' : v < 90 ? 'mf' : v < 108 ? 'f' : 'ff';
      const dynSet = new Set(['pppp', 'ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'ffff']);
      parts.modifiers = [...parts.modifiers.filter((m) => !dynSet.has(m)), dyn];
    }
    return this.replaceEventInSource(sourceCode, event, this.recomposeToken(parts));
  }

  public updateMetaProperty(sourceCode: string, key: string, value: string | number | boolean): string {
    const formatted = typeof value === 'string' ? `"${value.replace(/"/g, '')}"` : String(value);
    const metaRe = /meta\s*@\{([^}]*)\}/;
    const match = sourceCode.match(metaRe);
    if (!match) return sourceCode;
    const body = match[1];
    const propRe = new RegExp(`(\\b${key}\\s*:\\s*)([^,}]+)`);
    const nextBody = propRe.test(body)
      ? body.replace(propRe, `$1${formatted}`)
      : `${body.trim()}${body.trim().endsWith(',') || !body.trim() ? ' ' : ', '}${key}: ${formatted} `;
    return sourceCode.replace(metaRe, `meta @{${nextBody}}`);
  }

  public applyMutation(sourceCode: string, payload: any): string {
    if (!payload?.type || !payload.trackId) return sourceCode;
    const defRe = new RegExp(`(^\\s*def\\s+${payload.trackId}\\b[^\\n]*)`, 'm');
    const match = sourceCode.match(defRe);
    if (!match) return sourceCode;
    let line = match[1];
    if (payload.type === 'UPDATE_VOLUME') {
      const v = Math.max(0, Math.min(1.5, Number(payload.value))).toFixed(2);
      line = /\bvolume=/.test(line) ? line.replace(/\bvolume=[0-9.]+/, `volume=${v}`) : `${line} volume=${v}`;
    } else if (payload.type === 'UPDATE_PAN') {
      const p = Math.max(-1, Math.min(1, Number(payload.value))).toFixed(2);
      line = /\bpan=/.test(line) ? line.replace(/\bpan=[-0-9.]+/, `pan=${p}`) : `${line} pan=${p}`;
    } else if (payload.type === 'ADD_FX' && payload.fxType) {
      line = /\bfx=\[([^\]]*)\]/.test(line)
        ? line.replace(/\bfx=\[([^\]]*)\]/, (_, inner) => `fx=[${inner ? `${inner}, ` : ''}"${payload.fxType}"]`)
        : `${line} fx=["${payload.fxType}"]`;
    } else if (payload.type === 'UPDATE_MACRO' && payload.macroKey) {
      const kv = `${payload.macroKey}: ${Number(payload.value)}`;
      if (/macros=@\{([^}]*)\}/.test(line)) {
        line = line.replace(/macros=@\{([^}]*)\}/, (_, inner) => {
          const re = new RegExp(`\\b${payload.macroKey}\\s*:\\s*[-0-9.]+`);
          return re.test(inner) ? `macros=@{${inner.replace(re, kv)}}` : `macros=@{${inner.trim()}, ${kv}}`;
        });
      } else {
        line = `${line} macros=@{ ${kv} }`;
      }
    }
    return sourceCode.replace(defRe, line);
  }

  public upsertAutomationLane(
    sourceCode: string,
    trackId: string,
    measureNumber: number,
    param: string,
    values: number[],
    curve = 'linear'
  ): string {
    const laneLine = `  automation ${trackId}.${param} @{ measure: ${measureNumber}, curve: "${curve}", values: [${values.join(', ')}] }`;
    const lastBrace = sourceCode.lastIndexOf('}');
    return lastBrace !== -1
      ? `${sourceCode.slice(0, lastBrace)}\n${laneLine}\n${sourceCode.slice(lastBrace)}`
      : `${sourceCode}\n${laneLine}`;
  }
}
