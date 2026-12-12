#!/usr/bin/env node
/**
 * scripts/build_orchestra_pack.mjs
 * Zero-dependency Node 20+ ESM SFZ Orchestral Sample Pack Builder for Tenuto Studio 5 v5.7.2.
 *
 * Features:
 * - Hard license firewall: allows ONLY CC0-1.0 (VSCO-2-CE, VCSL) and CC-BY-3.0 (Salamander-Grand-Piano).
 *   Hard-rejects GPL/LGPL/AGPL, CC-BY-SA, CC-BY-NC, CC-BY-ND, Philharmonia, EchoThief, MusyngKite (exit 2).
 * - Full SFZ-subset parser (#define, #include with cycle & path traversal guards, <control>/<global>/<master>/<group>/<region>).
 * - Pure-Node WAV decoder (16/24/32 PCM + IEEE Float32 + smpl loop chunk) converting inclusive loop_end/dwEnd to exclusive [V-03].
 * - Polarity-aware, stereo-joint, silence/DC/OOB-safe cross-correlation phase alignment up to maxLag=2048 [V-13].
 * - Pre-skip trimming, RFC 7845 OpusHead pre_skip reader (+10 offset [V-09]), sample-rate rescaling, TS5P Int16 emission.
 * - Deterministic manifest.json, <instrument>.manifest.json, checksums.sha256, and ATTRIBUTION.txt (with CC BY 3.0 URI + Int16 note).
 */

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SFZ_SCHEMA_VERSION = '1.0.0';
export const TS5P_MAGIC = 0x50355354; // 'TS5P' LE
export const TS5P_HEADER_BYTES = 32;
export const TS5P_FORMAT_VERSION = 1;

export const ALLOWLISTED_SOURCES = Object.freeze({
  'VSCO-2-CE': 'CC0-1.0',
  VCSL: 'CC0-1.0',
  'Salamander-Grand-Piano': 'CC-BY-3.0',
});

export const FORBIDDEN_LICENSE_PATTERNS = Object.freeze([
  /\b(A?L?GPL(?:v?[23](?:\.\d)?)?)\b/i,
  /\bCC[-\s]?BY[-\s]?SA\b/i,
  /\bShareAlike\b/i,
  /\bCC[-\s]?BY[-\s]?NC\b/i,
  /\bNonCommercial\b/i,
  /\bCC[-\s]?BY[-\s]?ND\b/i,
  /\bNoDerivatives\b/i,
  /\bPhilharmonia\b/i,
  /\bEcho\s*Thief\b/i,
  /\bMusyng\s*Kite\b/i,
  /\bAll\s+Rights\s+Reserved\b/i,
]);

export class LicenseAuditError extends Error {
  constructor(message, offender = '') {
    super(message);
    this.name = 'LicenseAuditError';
    this.offender = offender;
    this.exitCode = 2;
  }
}

export class SfzParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SfzParseError';
    this.exitCode = 3;
  }
}

/**
 * Scans arbitrary text (file paths, SFZ comments, README/LICENSE, metadata) against the hard blocklist.
 */
export function scanTextForForbiddenLicenses(text, contextLabel = 'input') {
  if (!text || typeof text !== 'string') return;
  for (const regex of FORBIDDEN_LICENSE_PATTERNS) {
    const m = regex.exec(text);
    if (m) {
      throw new LicenseAuditError(
        `License audit BLOCKED forbidden token "${m[0]}" in ${contextLabel}.`,
        `${contextLabel}:${m[0]}`
      );
    }
  }
}

/**
 * Validates source attribution metadata BEFORE any audio processing or output emission.
 * Throws LicenseAuditError (exit code 2) on any blocklist match or non-allowlisted license/library.
 */
export function validateLicenseMetadata(metadata, extraTexts = []) {
  if (!metadata || typeof metadata !== 'object') {
    throw new LicenseAuditError('Missing required source license metadata (source.json).', 'metadata');
  }

  const serialized = JSON.stringify(metadata);
  scanTextForForbiddenLicenses(serialized, 'source.json');

  for (let i = 0; i < extraTexts.length; i++) {
    const item = extraTexts[i];
    if (typeof item === 'string') {
      scanTextForForbiddenLicenses(item, `source_text_${i}`);
    } else if (item && typeof item.text === 'string') {
      scanTextForForbiddenLicenses(item.text, item.label || `source_text_${i}`);
    }
  }

  const library = String(metadata.library || '').trim();
  const license = String(metadata.license || '').trim();
  const expectedLicense = ALLOWLISTED_SOURCES[library];

  if (!expectedLicense) {
    throw new LicenseAuditError(
      `Library "${library}" is not in the Tenuto allowlist (${Object.keys(ALLOWLISTED_SOURCES).join(', ')}).`,
      library
    );
  }
  if (license !== expectedLicense) {
    throw new LicenseAuditError(
      `Library "${library}" requires license "${expectedLicense}", got "${license}".`,
      `${library}:${license}`
    );
  }

  if (library === 'Salamander-Grand-Piano') {
    const attr = String(metadata.attributionText || metadata.author || '').trim();
    if (!attr || !/alexander\s+holm|salamander/i.test(attr)) {
      throw new LicenseAuditError(
        'Salamander-Grand-Piano (CC-BY-3.0) requires attributionText citing Alexander Holm / Salamander Grand Piano.',
        'Salamander-Grand-Piano:attributionText'
      );
    }
  }

  return {
    library,
    license,
    author:
      String(metadata.author || '').trim() ||
      (library === 'Salamander-Grand-Piano' ? 'Alexander Holm' : 'Versilian Studios'),
    sourceUrl: String(metadata.sourceUrl || '').trim() || 'https://vis.versilstudios.com/',
    attributionText:
      String(metadata.attributionText || '').trim() ||
      (library === 'Salamander-Grand-Piano'
        ? 'Salamander Grand Piano by Alexander Holm (CC BY 3.0: https://creativecommons.org/licenses/by/3.0/). Converted/quantized to Int16 PCM / TS5P when packed.'
        : `${library} (${license}).`),
    licenseUrl:
      license === 'CC-BY-3.0'
        ? 'https://creativecommons.org/licenses/by/3.0/'
        : 'https://creativecommons.org/publicdomain/zero/1.0/',
    adaptationNote:
      license === 'CC-BY-3.0'
        ? 'Converted/quantized to Int16 PCM / TS5P when packed.'
        : undefined,
  };
}

/**
 * Parses an SFZ note token (numeric 0..127 or note name like c4, f#3, bb2, c-1 -> C4 = 60).
 */
export function parseSfzNote(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(127, Math.round(raw)));
  }
  const s = String(raw || '').trim().toLowerCase();
  if (/^-?\d+$/.test(s)) {
    return Math.max(0, Math.min(127, parseInt(s, 10)));
  }
  const m = /^([a-g])([#b]?)(-?\d+)$/.exec(s);
  if (!m) return null;
  const baseMap = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  let semi = baseMap[m[1]];
  if (m[2] === '#') semi += 1;
  else if (m[2] === 'b') semi -= 1;
  const oct = parseInt(m[3], 10);
  const midi = (oct + 1) * 12 + semi;
  return midi >= 0 && midi <= 127 ? midi : null;
}

const KNOWN_SFZ_OPCODES = new Set([
  'sample',
  'default_path',
  'set_cc1',
  'set_cc11',
  'key',
  'lokey',
  'hikey',
  'pitch_keycenter',
  'transpose',
  'tune',
  'lovel',
  'hivel',
  'amp_veltrack',
  'xfin_locc1',
  'xfin_hicc1',
  'xfout_locc1',
  'xfout_hicc1',
  'xf_cccurve',
  'seq_length',
  'seq_position',
  'sw_lokey',
  'sw_hikey',
  'sw_last',
  'sw_default',
  'group',
  'off_by',
  'off_mode',
  'trigger',
  'rt_decay',
  'loop_mode',
  'loop_start',
  'loop_end',
  'loop_crossfade_samples',
  'offset',
  'ampeg_attack',
  'ampeg_hold',
  'ampeg_decay',
  'ampeg_sustain',
  'ampeg_release',
  'ampeg_vel2attack',
  'volume',
  'pan',
  'articulation',
  'layer_index',
  'pre_skip_samples',
]);

function stripSfzComments(line) {
  // Strip // comments while preserving :// URLs
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] === '/' && line[i + 1] === '/') {
      if (i > 0 && line[i - 1] === ':') continue;
      return line.slice(0, i);
    }
  }
  return line;
}

function parseOpcodePairs(bodyText) {
  const pairs = [];
  const lines = bodyText.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = stripSfzComments(rawLine).trim();
    if (!line) continue;

    // Locate all whitespace-delimited `opcode=` tokens on this line (supports spaces inside sample= values
    // and cleanly delimits unknown SFZ opcodes such as lorand=, fil_type=, amp_velcurve_1=).
    const matches = [];
    const tokenRegex = /(?:^|\s)([a-z_][a-z0-9_]*)=/gi;
    let m;
    while ((m = tokenRegex.exec(line)) !== null) {
      const key = m[1].toLowerCase();
      const keyStart = m.index + (m[0].length - key.length - 1);
      const valStart = m.index + m[0].length;
      matches.push({ key, keyStart, valStart });
    }

    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      if (!KNOWN_SFZ_OPCODES.has(cur.key)) continue;
      const endPos = i + 1 < matches.length ? matches[i + 1].keyStart : line.length;
      const val = line.slice(cur.valStart, endPos).trim();
      pairs.push([cur.key, val]);
    }
  }

  return pairs;
}

function applyOpcodeToScope(scope, key, val) {
  const num = () => Number(val);
  switch (key) {
    case 'sample':
      scope.sample = val.replace(/\\/g, '/');
      break;
    case 'default_path':
      scope.default_path = val.replace(/\\/g, '/');
      break;
    case 'key': {
      const n = parseSfzNote(val);
      if (n !== null) {
        scope.lokey = n;
        scope.hikey = n;
        scope.pitch_keycenter = n;
      }
      break;
    }
    case 'lokey':
    case 'hikey':
    case 'pitch_keycenter':
    case 'sw_lokey':
    case 'sw_hikey':
    case 'sw_last':
    case 'sw_default': {
      const n = parseSfzNote(val);
      if (n !== null) scope[key] = n;
      break;
    }
    case 'lovel':
    case 'hivel':
    case 'amp_veltrack':
    case 'xfin_locc1':
    case 'xfin_hicc1':
    case 'xfout_locc1':
    case 'xfout_hicc1':
    case 'seq_length':
    case 'seq_position':
    case 'group':
    case 'off_by':
    case 'loop_start':
    case 'loop_crossfade_samples':
    case 'offset':
    case 'pre_skip_samples':
    case 'transpose':
    case 'tune':
    case 'rt_decay':
    case 'ampeg_attack':
    case 'ampeg_hold':
    case 'ampeg_decay':
    case 'ampeg_sustain':
    case 'ampeg_release':
    case 'ampeg_vel2attack':
    case 'volume':
    case 'pan': {
      const v = num();
      if (Number.isFinite(v)) scope[key] = v;
      break;
    }
    case 'loop_end': {
      // V-03: SFZ loop_end is inclusive -> convert strictly to exclusive (rawInclusive + 1)
      const v = num();
      if (Number.isFinite(v) && v >= 0) {
        scope.loop_end = Math.floor(v) + 1;
      }
      break;
    }
    case 'layer_index': {
      const v = num();
      if (Number.isFinite(v)) scope.layerIndex = Math.floor(v);
      break;
    }
    case 'trigger':
      if (val === 'attack' || val === 'release') scope.trigger = val;
      break;
    case 'loop_mode':
      if (
        val === 'no_loop' ||
        val === 'one_shot' ||
        val === 'loop_continuous' ||
        val === 'loop_sustain'
      ) {
        scope.loop_mode = val;
      }
      break;
    case 'off_mode':
      if (val === 'fast' || val === 'normal') scope.off_mode = val;
      break;
    case 'xf_cccurve':
      if (val === 'power' || val === 'gain') scope.xf_cccurve = val;
      break;
    case 'articulation':
      scope.articulation = val;
      break;
    default:
      break;
  }
}

/**
 * Pure SFZ text parser implementing #define macros and <control>/<global>/<master>/<group>/<region> scoping.
 */
export function parseSfzText(sfzText, options = {}) {
  scanTextForForbiddenLicenses(sfzText, options.sourceLabel || 'sfz');

  // Pass 1: Process #define $MACRO value directives
  const defines = new Map();
  const rawLines = sfzText.split(/\r?\n/);
  const expandedLines = [];

  for (const line of rawLines) {
    const clean = stripSfzComments(line);
    const defMatch = /^\s*#define\s+(\$[A-Za-z0-9_]+)\s+(.+?)\s*$/.exec(clean);
    if (defMatch) {
      defines.set(defMatch[1], defMatch[2].trim());
      continue;
    }
    let outLine = clean;
    for (const [macro, replacement] of defines.entries()) {
      if (outLine.includes(macro)) {
        outLine = outLine.split(macro).join(replacement);
      }
    }
    expandedLines.push(outLine);
  }

  const expandedText = expandedLines.join('\n');

  const controlScope = {};
  let globalScope = {};
  let masterScope = {};
  let groupScope = {};
  const regions = [];

  const headerRegex = /<(control|global|master|group|region)>/gi;
  const sections = [];
  let match;
  while ((match = headerRegex.exec(expandedText)) !== null) {
    sections.push({
      tag: match[1].toLowerCase(),
      start: match.index,
      bodyStart: match.index + match[0].length,
    });
  }

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const bodyEnd = i + 1 < sections.length ? sections[i + 1].start : expandedText.length;
    const body = expandedText.slice(sec.bodyStart, bodyEnd);
    const pairs = parseOpcodePairs(body);

    if (sec.tag === 'control') {
      for (const [k, v] of pairs) applyOpcodeToScope(controlScope, k, v);
    } else if (sec.tag === 'global') {
      globalScope = {};
      masterScope = {};
      groupScope = {};
      for (const [k, v] of pairs) applyOpcodeToScope(globalScope, k, v);
    } else if (sec.tag === 'master') {
      masterScope = {};
      groupScope = {};
      for (const [k, v] of pairs) applyOpcodeToScope(masterScope, k, v);
    } else if (sec.tag === 'group') {
      groupScope = {};
      for (const [k, v] of pairs) applyOpcodeToScope(groupScope, k, v);
    } else if (sec.tag === 'region') {
      const localScope = {};
      for (const [k, v] of pairs) applyOpcodeToScope(localScope, k, v);
      const merged = {
        ...globalScope,
        ...masterScope,
        ...groupScope,
        ...localScope,
      };
      if (!merged.sample) continue;

      const defaultPath = controlScope.default_path || '';
      const samplePath = defaultPath
        ? path.posix.join(defaultPath.replace(/\\/g, '/'), merged.sample)
        : merged.sample;

      const xfinLo = merged.xfin_locc1 ?? 0;
      const xfinHi = merged.xfin_hicc1 ?? (xfinLo > 0 ? xfinLo : 0);
      const xfoutLo = merged.xfout_locc1 ?? 127;
      const xfoutHi = merged.xfout_hicc1 ?? 127;

      const region = {
        id: `${options.instrumentId || 'inst'}_r${regions.length + 1}`,
        sample: samplePath,
        codec: 'ts5p',
        sha256: '',
        sampleRate: options.sampleRate || 48000,
        channels: 1,
        pre_skip_samples: merged.pre_skip_samples ?? 0,
        lokey: merged.lokey ?? 0,
        hikey: merged.hikey ?? 127,
        pitch_keycenter: merged.pitch_keycenter ?? 60,
        transpose: merged.transpose ?? 0,
        tune: merged.tune ?? 0,
        lovel: merged.lovel ?? 0,
        hivel: merged.hivel ?? 127,
        amp_veltrack: merged.amp_veltrack ?? 100,
        xfin_locc1: xfinLo,
        xfin_hicc1: xfinHi,
        xfout_locc1: xfoutLo,
        xfout_hicc1: xfoutHi,
        xf_cccurve: merged.xf_cccurve ?? 'power',
        layerIndex: merged.layerIndex,
        seq_length: merged.seq_length ?? 1,
        seq_position: merged.seq_position ?? 1,
        sw_lokey: merged.sw_lokey,
        sw_hikey: merged.sw_hikey,
        sw_last: merged.sw_last,
        articulation: merged.articulation,
        group: merged.group,
        off_by: merged.off_by,
        off_mode: merged.off_mode ?? 'fast',
        trigger: merged.trigger ?? 'attack',
        rt_decay: merged.rt_decay ?? 0,
        loop_mode: merged.loop_mode ?? 'no_loop',
        loop_start: merged.loop_start,
        loop_end: merged.loop_end,
        loop_crossfade_samples: merged.loop_crossfade_samples,
        offset: merged.offset ?? 0,
        ampeg_attack: merged.ampeg_attack ?? 0.005,
        ampeg_hold: merged.ampeg_hold ?? 0,
        ampeg_decay: merged.ampeg_decay ?? 0,
        ampeg_sustain: merged.ampeg_sustain ?? 100,
        ampeg_release: merged.ampeg_release ?? 0.15,
        ampeg_vel2attack: merged.ampeg_vel2attack ?? 0,
        volume: merged.volume ?? 0,
        pan: merged.pan ?? 0,
      };
      regions.push(region);
    }
  }

  return { control: controlScope, regions };
}

/**
 * Loads an SFZ file from disk, resolving `#include "rel.sfz"` with cycle detection
 * and strict root-directory containment.
 */
export async function parseSfzFile(sfzFilePath, rootInputDir, options = {}) {
  const absRoot = path.resolve(rootInputDir);
  const visited = new Set();

  async function expandIncludes(filePath) {
    const absFile = path.resolve(filePath);
    if (!absFile.startsWith(absRoot)) {
      throw new SfzParseError(`#include path escapes input root: ${filePath}`);
    }
    if (visited.has(absFile)) {
      throw new SfzParseError(`Cyclic #include detected: ${filePath}`);
    }
    visited.add(absFile);
    const text = await fs.readFile(absFile, 'utf8');
    scanTextForForbiddenLicenses(text, absFile);

    const lines = text.split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const incMatch = /^\s*#include\s+"([^"]+)"/.exec(stripSfzComments(line));
      if (incMatch) {
        const incPath = path.resolve(path.dirname(absFile), incMatch[1]);
        out.push(await expandIncludes(incPath));
      } else {
        out.push(line);
      }
    }
    visited.delete(absFile);
    return out.join('\n');
  }

  const expanded = await expandIncludes(sfzFilePath);
  return parseSfzText(expanded, { ...options, sourceLabel: sfzFilePath });
}

/**
 * Pure-Node RIFF/WAVE decoder supporting PCM 16/24/32-bit, IEEE Float32, and `smpl` loop chunk.
 * Converts WAV `smpl` inclusive `dwEnd` strictly to exclusive `Math.min(frameCount, dwEnd + 1)` [V-03].
 */
export function decodeWavBuffer(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 44) {
    throw new Error('WAV buffer too small (< 44 bytes).');
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const fourcc = (off) =>
    String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);

  if (fourcc(0) !== 'RIFF' || fourcc(8) !== 'WAVE') {
    throw new Error('Invalid RIFF/WAVE header.');
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let smplLoopStart = -1;
  let smplLoopEndInclusive = -1;

  let offset = 12;
  while (offset + 8 <= u8.byteLength) {
    const id = fourcc(offset);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;

    if (id === 'fmt ' && bodyStart + 16 <= u8.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
      if (audioFormat === 0xfffe && size >= 40 && bodyStart + 26 <= u8.byteLength) {
        // WAVE_FORMAT_EXTENSIBLE: subformat code at offset +24
        audioFormat = view.getUint16(bodyStart + 24, true);
      }
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(size, u8.byteLength - bodyStart);
    } else if (id === 'smpl' && size >= 60 && bodyStart + 60 <= u8.byteLength) {
      const numLoops = view.getUint32(bodyStart + 28, true);
      if (numLoops >= 1) {
        const loopBase = bodyStart + 36;
        smplLoopStart = view.getUint32(loopBase + 8, true);
        smplLoopEndInclusive = view.getUint32(loopBase + 12, true);
      }
    }

    offset = bodyStart + size + (size & 1);
  }

  if (dataOffset < 0 || numChannels < 1 || sampleRate <= 0 || bitsPerSample <= 0) {
    throw new Error('Incomplete WAV file: missing fmt or data chunk.');
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameStride = numChannels * bytesPerSample;
  const frameCount = Math.floor(dataSize / frameStride);
  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(new Float32Array(frameCount));
  }

  for (let i = 0; i < frameCount; i++) {
    const frameBase = dataOffset + i * frameStride;
    for (let c = 0; c < numChannels; c++) {
      const p = frameBase + c * bytesPerSample;
      let val = 0;
      if (audioFormat === 1 && bitsPerSample === 16) {
        val = view.getInt16(p, true) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        // 24-bit signed little-endian with sign extension [P-04]
        const raw = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16);
        const signed = raw >= 0x800000 ? raw - 0x1000000 : raw;
        val = signed / 8388608;
      } else if (audioFormat === 1 && bitsPerSample === 32) {
        val = view.getInt32(p, true) / 2147483648;
      } else if (audioFormat === 3 && bitsPerSample === 32) {
        val = view.getFloat32(p, true);
      } else {
        throw new Error(`Unsupported WAV format=${audioFormat} bits=${bitsPerSample}.`);
      }
      channels[c][i] = Number.isFinite(val) ? val : 0;
    }
  }

  // V-03: Convert inclusive WAV smpl dwEnd to exclusive loopEnd
  let loopStart;
  let loopEnd;
  if (smplLoopStart >= 0 && smplLoopEndInclusive >= smplLoopStart && frameCount > 0) {
    loopStart = Math.max(0, Math.min(smplLoopStart, frameCount - 1));
    loopEnd = Math.min(frameCount, smplLoopEndInclusive + 1);
    if (loopEnd <= loopStart) {
      loopStart = undefined;
      loopEnd = undefined;
    }
  }

  return {
    sampleRate,
    channels,
    frameCount,
    loopStart,
    loopEnd,
  };
}

/**
 * Reads RFC 7845 OpusHead `pre_skip` uint16 LE at byte offset `opusHeadIdx + 10` [V-09].
 */
export function readOpusPreSkip(oggBuffer) {
  const buf = Buffer.isBuffer(oggBuffer) ? oggBuffer : Buffer.from(oggBuffer);
  const idx = buf.indexOf(Buffer.from('OpusHead', 'ascii'));
  if (idx < 0 || idx + 12 > buf.length) return 0;
  return buf.readUInt16LE(idx + 10);
}

/**
 * Polarity-aware, stereo-joint, silence/DC/OOB-safe cross-correlation phase alignment [V-13].
 * Accepts either planar `Float32Array[]` or mono `Float32Array` for both ref and target.
 * Covers low pitches down to Contrabass/Tuba (`maxLag` up to 2048 >= 1024).
 */
export function computePhaseAlignmentLag(
  refInput,
  targetInput,
  sampleRate,
  pitchMidi,
  windowStart
) {
  const refChannels = Array.isArray(refInput) ? refInput : [refInput];
  const targetChannels = Array.isArray(targetInput) ? targetInput : [targetInput];

  if (!refChannels.length || !targetChannels.length) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  const minLen = Math.min(refChannels[0].length, targetChannels[0].length);
  if (minLen < 64) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  const f0 = 440 * Math.pow(2, (pitchMidi - 69) / 12);
  const T0 = sampleRate / Math.max(16, f0);
  // V-13: maxLag up to 2048 covers down to 23.4 Hz @ 48 kHz without ±T0 jump
  let maxLag = Math.max(16, Math.min(2048, Math.ceil(T0 * 0.5)));
  maxLag = Math.min(maxLag, Math.floor((minLen - 32) / 3));
  if (maxLag < 1) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  const desiredW = Math.min(4096, Math.max(2048, Math.ceil(T0 * 2)));
  const maxAvailW = minLen - 2 * maxLag;
  const W = Math.min(desiredW, maxAvailW);
  if (W < 32) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  const chPairs = Math.min(refChannels.length, targetChannels.length);
  let start = Math.max(
    maxLag,
    Math.min(
      windowStart !== undefined && Number.isFinite(windowStart)
        ? Math.floor(windowStart)
        : Math.floor(minLen * 0.25),
      minLen - W - maxLag
    )
  );

  // Auto-seek peak-RMS sustain window if initial window is near-silent [V-13]
  const computeWindowEnergy = (st) => {
    let e = 0;
    for (let c = 0; c < chPairs; c++) {
      const r = refChannels[c];
      for (let n = 0; n < W; n++) {
        const v = r[st + n];
        e += v * v;
      }
    }
    return e;
  };

  if (computeWindowEnergy(start) < 1e-10) {
    let bestE = 0;
    let bestStart = start;
    const step = Math.max(64, Math.floor(W / 4));
    for (let s = maxLag; s <= minLen - W - maxLag; s += step) {
      const e = computeWindowEnergy(s);
      if (e > bestE) {
        bestE = e;
        bestStart = s;
      }
    }
    start = bestStart;
    if (bestE < 1e-12) {
      return { lagSamples: 0, correlation: 0, invertPolarity: false };
    }
  }

  // Pre-compute mean-centered reference channels and reference variance
  const refMeans = new Float64Array(chPairs);
  let refVar = 0;
  for (let c = 0; c < chPairs; c++) {
    const r = refChannels[c];
    let sum = 0;
    for (let n = 0; n < W; n++) sum += r[start + n];
    const mean = sum / W;
    refMeans[c] = mean;
    for (let n = 0; n < W; n++) {
      const d = r[start + n] - mean;
      refVar += d * d;
    }
  }
  if (refVar < 1e-12) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  let bestPosR = -2;
  let bestPosLag = 0;
  let bestNegR = 2;
  let bestNegLag = 0;

  for (let tau = -maxLag; tau <= maxLag; tau++) {
    let num = 0;
    let tgtVar = 0;

    for (let c = 0; c < chPairs; c++) {
      const r = refChannels[c];
      const t = targetChannels[c];
      const rMean = refMeans[c];
      const tOff = start + tau;

      let tSum = 0;
      for (let n = 0; n < W; n++) tSum += t[tOff + n];
      const tMean = tSum / W;

      for (let n = 0; n < W; n++) {
        const dr = r[start + n] - rMean;
        const dt = t[tOff + n] - tMean;
        num += dr * dt;
        tgtVar += dt * dt;
      }
    }

    if (tgtVar < 1e-12) continue;
    const denom = Math.sqrt(refVar * tgtVar);
    if (denom < 1e-12) continue;
    const R = num / denom;

    if (R > bestPosR) {
      bestPosR = R;
      bestPosLag = tau;
    }
    if (R < bestNegR) {
      bestNegR = R;
      bestNegLag = tau;
    }
  }

  if (bestPosR < -1.5 && bestNegR > 1.5) {
    return { lagSamples: 0, correlation: 0, invertPolarity: false };
  }

  // V-13 Polarity inversion check
  if (bestNegR <= -0.5 && Math.abs(bestNegR) > bestPosR + 0.05) {
    return {
      lagSamples: bestNegLag,
      correlation: Math.min(1, Math.abs(bestNegR)),
      invertPolarity: true,
    };
  }

  return {
    lagSamples: bestPosLag,
    correlation: Math.max(0, Math.min(1, bestPosR)),
    invertPolarity: false,
  };
}

/**
 * Resamples planar Float32 channels when source sampleRate differs from targetSampleRate [V-09].
 */
export function resampleChannelsLinear(channels, srcRate, dstRate) {
  if (!channels.length || srcRate === dstRate || srcRate <= 0 || dstRate <= 0) {
    return channels;
  }
  const ratio = dstRate / srcRate;
  const srcLen = channels[0].length;
  const dstLen = Math.max(1, Math.round(srcLen * ratio));
  return channels.map((src) => {
    const dst = new Float32Array(dstLen);
    for (let i = 0; i < dstLen; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = src[Math.min(i0, srcLen - 1)];
      const s1 = src[Math.min(i0 + 1, srcLen - 1)];
      dst[i] = s0 + (s1 - s0) * frac;
    }
    return dst;
  });
}

/**
 * Trims pre-skip samples and quantizes planar Float32 audio to Int16 PCM with unsigned TPDF dither [V-10].
 */
export function trimAndQuantizePcm(channels, sampleRate, options = {}) {
  const chCount = channels.length >= 2 ? 2 : 1;
  const srcL = channels[0] || new Float32Array(0);
  const srcR = chCount === 2 ? channels[1] : null;
  const srcLen = srcR ? Math.min(srcL.length, srcR.length) : srcL.length;

  const rawSkip = Math.max(0, Math.floor(options.preSkipSamples || 0));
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

  let loopStart = typeof options.loopStart === 'number' ? Math.floor(options.loopStart) - skip : -1;
  let loopEnd = typeof options.loopEnd === 'number' ? Math.floor(options.loopEnd) - skip : -1;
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
    sampleRate,
    channels: chCount,
    frameCount: outFrames,
    left,
    right,
    loopStart,
    loopEnd,
    preSkipTrimmed: rawSkip > 0,
    dithered: useDither,
    isProcedural: false,
    byteLength: left.byteLength + (right ? right.byteLength : 0),
  };
}

/**
 * Encodes a CompactInt16Sample into a Node Buffer in 32-byte header TS5P v1 wire format.
 */
export function encodeTs5pBuffer(sample) {
  const frameCount = sample.frameCount;
  const channels = sample.channels === 2 && sample.right ? 2 : 1;
  const totalBytes = TS5P_HEADER_BYTES + frameCount * channels * 2;
  const buf = Buffer.alloc(totalBytes);

  buf.writeUInt32LE(TS5P_MAGIC, 0);
  buf.writeUInt32LE(TS5P_FORMAT_VERSION, 4);
  buf.writeUInt32LE(Math.max(1, Math.round(sample.sampleRate)), 8);
  buf.writeUInt32LE(frameCount, 12);
  buf.writeUInt32LE(channels, 16);
  buf.writeInt32LE(sample.loopStart ?? -1, 20);
  buf.writeInt32LE(sample.loopEnd ?? -1, 24);

  let flags = 0;
  if (sample.preSkipTrimmed) flags |= 1 << 0;
  if (sample.dithered) flags |= 1 << 1;
  if (sample.isProcedural) flags |= 1 << 2;
  buf.writeUInt32LE(flags, 28);

  const leftBytes = Buffer.from(sample.left.buffer, sample.left.byteOffset, frameCount * 2);
  leftBytes.copy(buf, TS5P_HEADER_BYTES);
  if (channels === 2 && sample.right) {
    const rightBytes = Buffer.from(sample.right.buffer, sample.right.byteOffset, frameCount * 2);
    rightBytes.copy(buf, TS5P_HEADER_BYTES + frameCount * 2);
  }
  return buf;
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function applyLagShift(channels, lagSamples, invertPolarity) {
  const srcLen = channels[0].length;
  const sign = invertPolarity ? -1 : 1;

  if (lagSamples === 0) {
    if (!invertPolarity) return channels;
    return channels.map((ch) => {
      const out = new Float32Array(srcLen);
      for (let i = 0; i < srcLen; i++) out[i] = -ch[i];
      return out;
    });
  }

  if (lagSamples > 0) {
    // Target is delayed by lagSamples -> trim leading lagSamples
    const shift = Math.min(lagSamples, Math.max(0, srcLen - 1));
    const newLen = srcLen - shift;
    return channels.map((ch) => {
      const out = new Float32Array(newLen);
      for (let i = 0; i < newLen; i++) out[i] = ch[i + shift] * sign;
      return out;
    });
  } else {
    // Target is early by |lagSamples| -> prepend |lagSamples| zeros
    const pad = Math.abs(lagSamples);
    const newLen = srcLen + pad;
    return channels.map((ch) => {
      const out = new Float32Array(newLen);
      for (let i = 0; i < srcLen; i++) out[i + pad] = ch[i] * sign;
      return out;
    });
  }
}

async function scanDirectoryLicenseFiles(dirPath) {
  const texts = [];
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    scanTextForForbiddenLicenses(full, `path:${ent.name}`);
    if (ent.isFile() && /^(license|copying|readme|notice)/i.test(ent.name)) {
      const content = await fs.readFile(full, 'utf8');
      texts.push({ label: full, text: content });
    }
  }
  return texts;
}

/**
 * Full offline SFZ orchestral pack builder pipeline.
 */
export async function buildOrchestraPack(options) {
  const inputDir = path.resolve(options.inputDir);
  const outputDir = path.resolve(options.outputDir);
  const packVersion = options.packVersion || '1.0.0';
  const format = options.format || 'ts5p';
  const targetSampleRate = options.sampleRate || 48000;
  const opusBitrate = options.opusBitrate || 96;
  const dryRun = Boolean(options.dryRun);

  // Step 1: Discover instrument subdirectories and run HARD license audit BEFORE any audio I/O
  const entries = await fs.readdir(inputDir, { withFileTypes: true });
  const instrumentDirs = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const instPath = path.join(inputDir, ent.name);
    const sourceJsonPath = path.join(instPath, 'source.json');
    if (!existsSync(sourceJsonPath)) {
      if (options.strict) {
        throw new LicenseAuditError(
          `Missing mandatory source.json license metadata in ${instPath}`,
          instPath
        );
      }
      continue;
    }
    const rawMeta = JSON.parse(await fs.readFile(sourceJsonPath, 'utf8'));
    const extraTexts = await scanDirectoryLicenseFiles(instPath);
    const attribution = validateLicenseMetadata(rawMeta, extraTexts);
    instrumentDirs.push({
      instrumentId: rawMeta.instrumentId || ent.name,
      displayName: rawMeta.displayName || ent.name,
      family: rawMeta.family || 'strings',
      isEnsembleSection: Boolean(rawMeta.isEnsembleSection),
      isSustaining: rawMeta.isSustaining !== false,
      instPath,
      attribution,
    });
  }

  if (instrumentDirs.length === 0) {
    throw new SfzParseError(`No valid SFZ instrument directories found in ${inputDir}`);
  }

  if (!dryRun) {
    await fs.mkdir(outputDir, { recursive: true });
  }

  const checksums = {};
  const packInstruments = {};
  const attributionMap = new Map();

  for (const inst of instrumentDirs) {
    attributionMap.set(inst.attribution.library, inst.attribution);
    const instFiles = await fs.readdir(inst.instPath);
    const sfzFiles = instFiles.filter((f) => f.toLowerCase().endsWith('.sfz')).sort();
    if (sfzFiles.length === 0) {
      throw new SfzParseError(`No .sfz files found in ${inst.instPath}`);
    }

    const parsedRegions = [];
    for (const sfzName of sfzFiles) {
      const res = await parseSfzFile(path.join(inst.instPath, sfzName), inputDir, {
        instrumentId: inst.instrumentId,
        sampleRate: targetSampleRate,
      });
      parsedRegions.push(...res.regions);
    }

    // Decode all region WAVs
    const loadedItems = [];
    for (const region of parsedRegions) {
      const wavAbs = path.resolve(inst.instPath, region.sample);
      if (!wavAbs.startsWith(inputDir)) {
        throw new SfzParseError(`Region sample path escapes inputDir: ${region.sample}`);
      }
      const wavBytes = await fs.readFile(wavAbs);
      const decoded = decodeWavBuffer(wavBytes);

      let channels = decoded.channels;
      const rateRatio = targetSampleRate / decoded.sampleRate;
      if (decoded.sampleRate !== targetSampleRate) {
        channels = resampleChannelsLinear(channels, decoded.sampleRate, targetSampleRate);
      }
      const frameCount = channels[0].length;

      // Rescale & reconcile loop points (exclusive [V-03, V-09])
      const rawLs = region.loop_start ?? decoded.loopStart;
      const rawLe = region.loop_end ?? decoded.loopEnd;
      let loopStart = rawLs !== undefined ? Math.round(rawLs * rateRatio) : undefined;
      let loopEnd = rawLe !== undefined ? Math.min(frameCount, Math.round(rawLe * rateRatio)) : undefined;
      if (loopStart !== undefined && loopEnd !== undefined && loopEnd <= loopStart) {
        loopStart = undefined;
        loopEnd = undefined;
      }

      region.sampleRate = targetSampleRate;
      region.channels = channels.length >= 2 ? 2 : 1;
      region.frameCount = frameCount;
      region.offset = Math.round((region.offset || 0) * rateRatio);
      region.loop_start = loopStart;
      region.loop_end = loopEnd;

      loadedItems.push({ region, channels });
    }

    // Cross-correlation phase alignment grouped by (instrumentId, trigger, sw_last, pitch_keycenter, seq_position) [V-13]
    const alignGroups = new Map();
    for (const item of loadedItems) {
      const r = item.region;
      if (r.trigger !== 'attack') continue;
      const hasCc1 = r.xfin_locc1 > 0 || r.xfin_hicc1 > 0 || r.xfout_locc1 < 127 || r.xfout_hicc1 < 127;
      if (!hasCc1) continue;
      const gKey = `${inst.instrumentId}|${r.trigger}|${r.sw_last ?? -1}|${r.pitch_keycenter}|${r.seq_position}`;
      if (!alignGroups.has(gKey)) alignGroups.set(gKey, []);
      alignGroups.get(gKey).push(item);
    }

    for (const group of alignGroups.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => (a.region.xfin_locc1 || 0) - (b.region.xfin_locc1 || 0));
      const refItem = group[Math.floor(group.length / 2)];
      const refStart = refItem.region.loop_start ?? Math.floor(refItem.channels[0].length * 0.25);

      for (const item of group) {
        if (item === refItem) {
          item.region.phaseAlignOffsetSamples = 0;
          continue;
        }
        const res = computePhaseAlignmentLag(
          refItem.channels,
          item.channels,
          targetSampleRate,
          item.region.pitch_keycenter,
          refStart
        );
        if (res.correlation >= 0.25 && (res.lagSamples !== 0 || res.invertPolarity)) {
          // Guard loop_start - lagSamples >= 0 [V-13]
          const canShiftLoop =
            item.region.loop_start === undefined || item.region.loop_start - res.lagSamples >= 0;
          const appliedLag = canShiftLoop ? res.lagSamples : 0;
          item.channels = applyLagShift(item.channels, appliedLag, res.invertPolarity);
          const newFrames = item.channels[0].length;
          item.region.frameCount = newFrames;
          item.region.offset = Math.max(0, (item.region.offset || 0) - appliedLag);
          if (item.region.loop_start !== undefined && item.region.loop_end !== undefined) {
            item.region.loop_start = Math.max(0, item.region.loop_start - appliedLag);
            item.region.loop_end = Math.min(newFrames, Math.max(item.region.loop_start + 1, item.region.loop_end - appliedLag));
          }
          item.region.phaseAlignOffsetSamples = appliedLag;
        } else {
          item.region.phaseAlignOffsetSamples = 0;
        }
      }
    }

    // Emit assets for each region
    let instTotalBytes = 0;
    const relInstDir = `samples/${inst.instrumentId}`;
    if (!dryRun) {
      await fs.mkdir(path.join(outputDir, relInstDir), { recursive: true });
    }

    for (const item of loadedItems) {
      const r = item.region;
      const quantized = trimAndQuantizePcm(item.channels, targetSampleRate, {
        preSkipSamples: r.pre_skip_samples || 0,
        dither: true,
        loopStart: r.loop_start,
        loopEnd: r.loop_end,
      });

      r.frameCount = quantized.frameCount;
      r.loop_start = quantized.loopStart >= 0 ? quantized.loopStart : undefined;
      r.loop_end = quantized.loopEnd > 0 ? quantized.loopEnd : undefined;

      let outBuf;
      let ext = 'ts5p';
      if (format === 'opus') {
        ext = 'opus';
        const tmpWav = path.join(outputDir, `${r.id}.tmp.wav`);
        const tmpOpus = path.join(outputDir, `${r.id}.tmp.opus`);
        const wavOut = encodePcm16WavBuffer(quantized);
        await fs.writeFile(tmpWav, wavOut);
        try {
          execFileSync('ffmpeg', [
            '-y',
            '-i',
            tmpWav,
            '-c:a',
            'libopus',
            '-b:a',
            `${opusBitrate}k`,
            '-ar',
            '48000',
            tmpOpus,
          ]);
          outBuf = await fs.readFile(tmpOpus);
          r.codec = 'opus';
          r.pre_skip_samples = readOpusPreSkip(outBuf); // Exact RFC 7845 +10 offset [V-09]
        } finally {
          await fs.rm(tmpWav, { force: true }).catch(() => {});
          await fs.rm(tmpOpus, { force: true }).catch(() => {});
        }
      } else {
        outBuf = encodeTs5pBuffer(quantized);
        r.codec = 'ts5p';
        r.pre_skip_samples = 0;
      }

      const relSamplePath = `${relInstDir}/${r.id}.${ext}`;
      const digest = sha256Hex(outBuf);
      r.sample = relSamplePath;
      r.sha256 = digest;
      checksums[relSamplePath] = digest;
      instTotalBytes += outBuf.byteLength;

      if (!dryRun) {
        await fs.writeFile(path.join(outputDir, relSamplePath), outBuf);
      }
    }

    const regionsJson = JSON.stringify(loadedItems.map((x) => x.region));
    const instManifest = {
      schemaVersion: SFZ_SCHEMA_VERSION,
      packVersion,
      instrumentId: inst.instrumentId,
      displayName: inst.displayName,
      family: inst.family,
      isEnsembleSection: inst.isEnsembleSection,
      isSustaining: inst.isSustaining,
      defaultSampleRate: targetSampleRate,
      articulations: {},
      attribution: inst.attribution,
      regions: loadedItems.map((x) => x.region),
      sha256: sha256Hex(regionsJson),
    };

    const instManifestRel = `${inst.instrumentId}.manifest.json`;
    const instManifestBuf = Buffer.from(JSON.stringify(instManifest, null, 2) + '\n', 'utf8');
    checksums[instManifestRel] = sha256Hex(instManifestBuf);
    if (!dryRun) {
      await fs.writeFile(path.join(outputDir, instManifestRel), instManifestBuf);
    }

    packInstruments[inst.instrumentId] = {
      instrumentId: inst.instrumentId,
      manifestPath: instManifestRel,
      family: inst.family,
      regionCount: instManifest.regions.length,
      totalBytes: instTotalBytes,
      sha256: checksums[instManifestRel],
      attribution: inst.attribution,
    };
  }

  // Emit ATTRIBUTION.txt (with mandatory CC BY 3.0 URI + Int16 adaptation note [r3-audit-licenses #4])
  const attrLines = [
    'Tenuto Studio 5 Orchestral Sample Pack — Third-Party Sample Attributions',
    '========================================================================',
    '',
  ];
  for (const attr of attributionMap.values()) {
    attrLines.push(`Library: ${attr.library}`);
    attrLines.push(`License: ${attr.license} (${attr.licenseUrl})`);
    attrLines.push(`Author:  ${attr.author}`);
    attrLines.push(`Source:  ${attr.sourceUrl}`);
    attrLines.push(`Credit:  ${attr.attributionText}`);
    if (attr.license === 'CC-BY-3.0') {
      attrLines.push('License URI: https://creativecommons.org/licenses/by/3.0/');
      attrLines.push('Adaptation:  Converted/quantized to Int16 PCM / TS5P when packed.');
    }
    attrLines.push('');
  }
  const attrBuf = Buffer.from(attrLines.join('\n'), 'utf8');
  checksums['ATTRIBUTION.txt'] = sha256Hex(attrBuf);

  const packManifest = {
    schemaVersion: SFZ_SCHEMA_VERSION,
    packVersion,
    generatedAt: new Date().toISOString(),
    sampleRate: targetSampleRate,
    format,
    instruments: packInstruments,
    checksums,
    licenseAudit: {
      passed: true,
      allowedLicenses: ['CC0-1.0', 'CC-BY-3.0'],
      rejectedCount: 0,
    },
  };
  const packManifestBuf = Buffer.from(JSON.stringify(packManifest, null, 2) + '\n', 'utf8');

  const sortedChecksumLines = Object.keys(checksums)
    .sort()
    .map((rel) => `${checksums[rel]}  ${rel}`)
    .join('\n') + '\n';

  if (!dryRun) {
    await fs.writeFile(path.join(outputDir, 'ATTRIBUTION.txt'), attrBuf);
    await fs.writeFile(path.join(outputDir, 'manifest.json'), packManifestBuf);
    await fs.writeFile(path.join(outputDir, 'checksums.sha256'), sortedChecksumLines, 'utf8');
  }

  return packManifest;
}

function encodePcm16WavBuffer(sample) {
  const numCh = sample.channels === 2 && sample.right ? 2 : 1;
  const dataBytes = sample.frameCount * numCh * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numCh, 22);
  buf.writeUInt32LE(sample.sampleRate, 24);
  buf.writeUInt32LE(sample.sampleRate * numCh * 2, 28);
  buf.writeUInt16LE(numCh * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < sample.frameCount; i++) {
    buf.writeInt16LE(sample.left[i], off);
    off += 2;
    if (numCh === 2 && sample.right) {
      buf.writeInt16LE(sample.right[i], off);
      off += 2;
    }
  }
  return buf;
}

function parseCliArgs(argv) {
  const args = {
    inputDir: '',
    outputDir: '',
    packVersion: '1.0.0',
    format: 'ts5p',
    sampleRate: 48000,
    opusBitrate: 96,
    strict: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--input' && argv[i + 1]) args.inputDir = argv[++i];
    else if (tok === '--output' && argv[i + 1]) args.outputDir = argv[++i];
    else if (tok === '--pack-version' && argv[i + 1]) args.packVersion = argv[++i];
    else if (tok === '--format' && argv[i + 1]) args.format = argv[++i];
    else if (tok === '--sample-rate' && argv[i + 1]) args.sampleRate = Number(argv[++i]);
    else if (tok === '--opus-bitrate' && argv[i + 1]) args.opusBitrate = Number(argv[++i]);
    else if (tok === '--strict') args.strict = true;
    else if (tok === '--dry-run') args.dryRun = true;
  }
  return args;
}

function isDirectCliRun() {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const self = path.resolve(fileURLToPath(import.meta.url));
  if (process.platform === 'win32') {
    return invoked.toLowerCase() === self.toLowerCase();
  }
  return invoked === self;
}

if (isDirectCliRun()) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.inputDir || !cli.outputDir) {
    console.error(
      'Usage: node scripts/build_orchestra_pack.mjs --input <dir> --output <dir> [--pack-version 1.0.0] [--format ts5p|opus] [--sample-rate 48000] [--strict] [--dry-run]'
    );
    process.exit(1);
  }
  buildOrchestraPack(cli)
    .then((manifest) => {
      console.log(
        `Built Tenuto orchestra pack v${manifest.packVersion} (${Object.keys(manifest.instruments).length} instruments, format=${manifest.format}).`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      const code =
        err && typeof err === 'object' && 'exitCode' in err && typeof err.exitCode === 'number'
          ? err.exitCode
          : 1;
      process.exit(code);
    });
}
