import React from 'react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import fs from 'fs';
import path from 'path';

const monacoMockState = {
  deltaDecorations: vi.fn((_oldIds: string[], newDecs: any[]) =>
    newDecs.map((_d, i) => `dec-${i + 1}`)
  ),
  updateOptions: vi.fn(),
  revealLinesInCenter: vi.fn(),
  revealLineInCenter: vi.fn(),
  currentLines: [] as string[],
};

vi.mock('@monaco-editor/react', () => {
  class MockRange {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number
    ) {}
  }

  const MockEditor = (props: any) => {
    const prevOptionsRef = React.useRef<any>(props.options);
    const mountedRef = React.useRef<boolean>(false);

    React.useEffect(() => {
      monacoMockState.currentLines = String(props.value ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n');
    }, [props.value]);

    React.useEffect(() => {
      if (mountedRef.current) return;
      mountedRef.current = true;
      monacoMockState.currentLines = String(props.value ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n');

      const mockEditor = {
        deltaDecorations: monacoMockState.deltaDecorations,
        updateOptions: monacoMockState.updateOptions,
        revealLinesInCenter: monacoMockState.revealLinesInCenter,
        revealLineInCenter: monacoMockState.revealLineInCenter,
        getModel: () => ({
          getLineContent: (lineNumber: number) =>
            monacoMockState.currentLines[lineNumber - 1] ?? '',
          getLineCount: () => monacoMockState.currentLines.length,
        }),
      };

      const mockMonaco = {
        Range: MockRange,
        languages: {
          getLanguages: () => [],
          register: vi.fn(),
          setMonarchTokensProvider: vi.fn(),
        },
        editor: {
          defineTheme: vi.fn(),
        },
      };

      props.beforeMount?.(mockMonaco);
      props.onMount?.(mockEditor, mockMonaco);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    React.useEffect(() => {
      if (prevOptionsRef.current !== props.options) {
        prevOptionsRef.current = props.options;
        monacoMockState.updateOptions(props.options);
      }
    }, [props.options]);

    return React.createElement('div', { 'data-testid': 'mock-monaco-editor' });
  };

  return { default: MockEditor };
});

import { DocumentParser, type CompiledScore } from '../src/parser/DocumentParser';
import { PRESET_SCORES } from '../src/presets/presetScores';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';
import { SoundfontBankLoader } from '../src/audio/SoundfontLibrary';
import {
  BUILTIN_SOUNDBANKS,
  MAX_SOUNDBANK_BYTES_DEFAULT,
  SpessaSynthAdapter,
  TIER1_SF3_MIRRORS,
  validateSoundBankBuffer,
} from '../src/audio/orchestra/SpessaSynthAdapter';
import {
  OpfsSampleCache,
  buildSampleCacheKey,
  packCompactInt16Sample,
  quantizeFloat32ToInt16Sync,
  unpackCompactInt16Sample,
} from '../src/audio/orchestra/OpfsSampleCache';
import {
  createDefaultSfzRegion,
  type CompactInt16Sample,
  type SfzInstrumentManifest,
} from '../src/audio/orchestra/SfzManifestTypes';
import {
  SfzSampleEngine,
  computeCc1CrossfadeGain,
  createBuiltinOrchestraManifest,
} from '../src/audio/orchestra/SfzSampleEngine';
import {
  createOrchestralDynamicsVoiceState,
  evaluateBiquadBankMagnitudeDb,
  evaluateDynamicCurve,
  evaluateExpressionGain,
  processOrchestralDynamicsBlock,
  updateVoiceFilterTargets,
  type OrchestralControlFrame,
  type OrchestralDynamicsVoiceConfig,
} from '../src/audio/orchestra/OrchestralDynamicsDsp';
import { CURVE_CODE, FAMILY_CODE, normalizeMuteType } from '../src/audio/orchestra/types';
import {
  PhonemeEngine,
  SATB_SINGERS_FORMANT_TABLE,
  resolveSatbFormants,
} from '../src/audio/PhonemeEngine';
import { AbletonAudioFxEngine } from '../src/audio/fx/AbletonAudioFxEngine';
import {
  OverlayKind,
  PerformanceArticulationEngine,
  findPhaseMatchedStartSample,
  planArticulationTimeline,
  type ArticulationEventInput,
} from '../src/audio/orchestra/PerformanceArticulationEngine';
import {
  ConcertHallStageProcessor,
  ORCHESTRAL_SECTION_IDS,
  PartitionedOlaTrueStereoConvolver,
  SignalsmithReverbFdnState,
  calibrateTrueStereoIr,
  computeBlinkConvolverScale,
  computeDirectReverbScaling,
  computeIso9613AirAbsorptionDbPerMeter,
  computeSectionIsmReflections,
  designIso9613AirShelfBiquad,
  evaluateBiquadMagnitudeDb,
  getSectionStagePosition,
  normalizeSeatingPreset,
  synthesizeTrueStereoHallIr,
} from '../src/audio/orchestra/ConcertHallStage';
import { SpatialAudioMatrix, CONCERT_HALL_BUS_URIS } from '../src/audio/SpatialAudioMatrix';
import {
  ENGINE_QUANTUM_FRAMES,
  ORCHESTRA_CMD_STRIDE,
  ORCHESTRA_MSG_TYPES,
  OrchestralEngineCore,
  encodeNoteOnToFlatBuffer,
  getSectionIndex,
  packCommandFlags,
  type CoreNoteOnCommand,
} from '../src/audio/orchestra/OrchestralEngineCore';
import { IntervalTimeIndex, PlayheadBus } from '../src/utils/IntervalTimeIndex';
import WebGPUCanvas from '../src/components/WebGPUCanvas';
import TabChordFlowView from '../src/components/TabChordFlowView';
import CodeEditor from '../src/components/CodeEditor';

function computeRms(buf: Float32Array, start = 0, end = buf.length): number {
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  const n = e - s;
  if (n <= 0) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) {
    const v = buf[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

function toDb(val: number): number {
  return 20 * Math.log10(Math.max(val, 1e-12));
}

function radix2Fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

function computeMagnitudeSpectrum(
  buf: Float32Array,
  fftSize = 4096,
  startOffset = 0,
  applyHann = true
): Float32Array {
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const avail = Math.min(fftSize, Math.max(0, buf.length - startOffset));
  for (let i = 0; i < avail; i++) {
    const w = applyHann ? 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1))) : 1.0;
    re[i] = buf[startOffset + i] * w;
  }
  radix2Fft(re, im);
  const half = fftSize >> 1;
  const mag = new Float32Array(half);
  for (let k = 0; k < half; k++) {
    mag[k] = Math.hypot(re[k], im[k]);
  }
  return mag;
}

function computeHannSpectralCentroid(
  buf: Float32Array,
  sampleRate: number,
  fftSize = 4096,
  startOffset = 0
): number {
  const mag = computeMagnitudeSpectrum(buf, fftSize, startOffset, true);
  let num = 0;
  let den = 0;
  for (let k = 1; k < mag.length; k++) {
    const f = (k * sampleRate) / fftSize;
    num += f * mag[k];
    den += mag[k];
  }
  return num / (den + 1e-18);
}

function computeBandEnergyDb(
  buf: Float32Array,
  sampleRate: number,
  loHz: number,
  hiHz: number,
  fftSize = 4096,
  startOffset = 0
): number {
  const mag = computeMagnitudeSpectrum(buf, fftSize, startOffset, true);
  let sumSq = 0;
  for (let k = 1; k < mag.length; k++) {
    const f = (k * sampleRate) / fftSize;
    if (f >= loHz && f <= hiHz) {
      sumSq += mag[k] * mag[k];
    }
  }
  return 10 * Math.log10(sumSq / fftSize + 1e-24);
}

function computePearsonCorrelation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n <= 1) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den < 1e-18 ? 0 : num / den;
}

function buildMinimalValidSf2Buffer(options?: {
  presetName?: string;
  sampleRate?: number;
  freqHz?: number;
  numSamples?: number;
  isSf3Header?: boolean;
}): ArrayBuffer {
  const presetName = (options?.presetName ?? 'Tenuto Violin').slice(0, 19);
  const sampleRate = options?.sampleRate ?? 44100;
  const freqHz = options?.freqHz ?? 440;
  const numSamples = options?.numSamples ?? 2048;
  const isSf3 = Boolean(options?.isSf3Header);

  const enc = new TextEncoder();
  const padEven = (bytes: Uint8Array): Uint8Array => {
    if (bytes.length % 2 === 0) return bytes;
    const out = new Uint8Array(bytes.length + 1);
    out.set(bytes);
    return out;
  };
  const makeChunk = (fourcc: string, payload: Uint8Array): Uint8Array => {
    const body = padEven(payload);
    const out = new Uint8Array(8 + body.length);
    out.set(enc.encode(fourcc), 0);
    new DataView(out.buffer).setUint32(4, payload.length, true);
    out.set(body, 8);
    return out;
  };
  const concat = (parts: Uint8Array[]): Uint8Array => {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };
  const makeList = (listType: string, chunks: Uint8Array[]): Uint8Array => {
    const inner = concat([enc.encode(listType), ...chunks]);
    return makeChunk('LIST', inner);
  };
  const writeAsciiFixed = (dst: Uint8Array, offset: number, str: string, maxLen: number): void => {
    const b = enc.encode(str);
    for (let i = 0; i < Math.min(b.length, maxLen - 1); i++) {
      dst[offset + i] = b[i];
    }
  };

  const ifil = new Uint8Array(4);
  new DataView(ifil.buffer).setUint16(0, isSf3 ? 3 : 2, true);
  new DataView(ifil.buffer).setUint16(2, isSf3 ? 0 : 1, true);
  const isng = enc.encode('EMU8000\0');
  const inam = enc.encode(`${presetName}\0`);
  const infoList = makeList('INFO', [
    makeChunk('ifil', ifil),
    makeChunk('isng', isng),
    makeChunk('INAM', inam),
  ]);

  const totalSmpl = numSamples + 46;
  const smpl = new Uint8Array(totalSmpl * 2);
  const smplView = new DataView(smpl.buffer);
  for (let i = 0; i < numSamples; i++) {
    const v = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.72;
    smplView.setInt16(i * 2, Math.round(v * 32767), true);
  }
  const sdtaList = makeList('sdta', [makeChunk('smpl', smpl)]);

  const phdr = new Uint8Array(2 * 38);
  const phdrV = new DataView(phdr.buffer);
  writeAsciiFixed(phdr, 0, presetName, 20);
  phdrV.setUint16(20, 0, true); // wPreset
  phdrV.setUint16(22, 0, true); // wBank
  phdrV.setUint16(24, 0, true); // wPresetBagNdx
  writeAsciiFixed(phdr, 38, 'EOP', 20);
  phdrV.setUint16(38 + 20, 255, true);
  phdrV.setUint16(38 + 22, 255, true);
  phdrV.setUint16(38 + 24, 1, true); // terminal pbag index

  const pbag = new Uint8Array(2 * 4);
  const pbagV = new DataView(pbag.buffer);
  pbagV.setUint16(0, 0, true); // wGenNdx
  pbagV.setUint16(2, 0, true); // wModNdx
  pbagV.setUint16(4, 1, true); // terminal pgen index
  pbagV.setUint16(6, 0, true);

  const pmod = new Uint8Array(10);

  const pgen = new Uint8Array(2 * 4);
  const pgenV = new DataView(pgen.buffer);
  pgenV.setUint16(0, 41, true); // instrument generator opcode
  pgenV.setUint16(2, 0, true); // instrument index 0

  const inst = new Uint8Array(2 * 22);
  const instV = new DataView(inst.buffer);
  writeAsciiFixed(inst, 0, presetName, 20);
  instV.setUint16(20, 0, true); // wInstBagNdx
  writeAsciiFixed(inst, 22, 'EOI', 20);
  instV.setUint16(22 + 20, 1, true); // terminal ibag index

  const ibag = new Uint8Array(2 * 4);
  const ibagV = new DataView(ibag.buffer);
  ibagV.setUint16(0, 0, true);
  ibagV.setUint16(2, 0, true);
  ibagV.setUint16(4, 2, true); // 2 igen entries before terminal
  ibagV.setUint16(6, 0, true);

  const imod = new Uint8Array(10);

  const igen = new Uint8Array(3 * 4);
  const igenV = new DataView(igen.buffer);
  igenV.setUint16(0, 54, true); // sampleModes
  igenV.setUint16(2, 1, true); // loop continuous
  igenV.setUint16(4, 53, true); // sampleID (must be last in zone)
  igenV.setUint16(6, 0, true); // sample index 0

  const shdr = new Uint8Array(2 * 46);
  const shdrV = new DataView(shdr.buffer);
  writeAsciiFixed(shdr, 0, 'Sine440', 20);
  shdrV.setUint32(20, 0, true); // dwStart
  shdrV.setUint32(24, numSamples, true); // dwEnd
  shdrV.setUint32(28, 256, true); // dwStartloop
  shdrV.setUint32(32, Math.min(numSamples - 64, 1536), true); // dwEndloop
  shdrV.setUint32(36, sampleRate, true); // dwSampleRate
  shdr[40] = 69; // byOriginalPitch (A4)
  shdrV.setInt8(41, 0); // chPitchCorrection
  shdrV.setUint16(42, 0, true); // wSampleLink
  shdrV.setUint16(44, 1, true); // sfSampleType = monoSample (1)
  writeAsciiFixed(shdr, 46, 'EOS', 20);

  const pdtaList = makeList('pdta', [
    makeChunk('phdr', phdr),
    makeChunk('pbag', pbag),
    makeChunk('pmod', pmod),
    makeChunk('pgen', pgen),
    makeChunk('inst', inst),
    makeChunk('ibag', ibag),
    makeChunk('imod', imod),
    makeChunk('igen', igen),
    makeChunk('shdr', shdr),
  ]);

  const riffPayload = concat([enc.encode('sfbk'), infoList, sdtaList, pdtaList]);
  const full = makeChunk('RIFF', riffPayload);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

function generateSyntheticSymphonyScore(numMeasures = 1042, useCrlf = false): string {
  const nl = useCrlf ? '\r\n' : '\n';
  const lines: string[] = [
    'tenuto "6.0" {',
    '  meta @{ title: "Symphony No. 1 Stress Test", tempo: 120, time: "4/4", key: "D", scale: "minor", seating: "european", soundfont_tier: "auto" }',
    '  def vln1 "16 First Violins" style=standard patch="violin"',
    '  def vln2 "14 Second Violins" style=standard patch="violin"',
    '  def vla  "12 Violas" style=standard patch="viola"',
    '  def vc   "10 Cellos" style=standard patch="cello"',
    '  def cb   "8 Contrabasses" style=standard patch="contrabass"',
    '  def fl   "3 Flutes" style=standard patch="flute"',
    '  def ob   "3 Oboes" style=standard patch="oboe"',
    '  def cl   "3 Clarinets" style=standard patch="clarinet"',
    '  def bsn  "3 Bassoons" style=standard patch="bassoon"',
    '  def hn   "6 French Horns" style=standard patch="french_horn"',
    '  def tpt  "4 Trumpets" style=standard patch="trumpet"',
    '  def tbn  "3 Trombones" style=standard patch="trombone"',
    '  def tba  "Contrabass Tuba" style=standard patch="tuba"',
    '  def timp "Timpani" style=grid patch="timpani"',
    '  def harp "Concert Harp" style=standard patch="orchestral_harp"',
    '  macro str_ostinato_8 = {',
    '    d4:4 f4:4 a4:4 d5:4 d4:4 f4:4 a4:4 d5:4',
    '    c4:4 e4:4 g4:4 c5:4 c4:4 e4:4 g4:4 c5:4',
    '    bb3:4 d4:4 f4:4 bb4:4 bb3:4 d4:4 f4:4 bb4:4',
    '    a3:4 c#4:4 e4:4 a4:4 a3:4 c#4:4 e4:4 a4:4',
    '  }',
  ];

  const melodyCycle = [
    'd5:4.f e5:4.f f5:4.f a5:4.f',
    'g5:4.mf f5:4.mf e5:4.mf d5:4.mf',
    'c5:4.f d5:4.f e5:4.f g5:4.f',
    'f5:4.mf e5:4.mf d5:4.mf c#5:4.mf',
  ];

  for (let m = 1; m <= numMeasures; m++) {
    if (numMeasures >= 29 && m === 21) {
      lines.push('  measure 21 {');
      lines.push('    vln1: $str_ostinato_8 |');
      lines.push('    vc: $str_ostinato_8 |');
      lines.push('    timp: r:1 |');
      lines.push('    vln2: s:1.automate(cc:11, [40, 110]) |');
      lines.push('    tpt: c5:1.f |');
      lines.push('  }');
      m = 28; // loop increments to 29 next
      continue;
    }

    const mel = melodyCycle[m % melodyCycle.length];
    lines.push(`  measure ${m} {`);
    lines.push(`    vln1: ${mel} |`);
    lines.push('    vln2: a4:4.mf g4:4.mf f4:4.mf e4:4.mf |');
    lines.push('    vla:  d4:4.mp f4:4.mp a4:4.mp f4:4.mp |');
    lines.push('    vc:   d3:4.mf a2:4.mf d3:4.mf f3:4.mf |');
    lines.push('    cb:   d2:2.f a1:2.f |');
    lines.push('    fl:   d6:4.mf c6:4.mf bb5:4.mf a5:4.mf |');
    lines.push('    ob:   a5:2.mp g5:2.mp |');
    lines.push('    cl:   f5:2.mp e5:2.mp |');
    lines.push('    bsn:  d3:2.mp a2:2.mp |');
    lines.push('    hn:   d4:2.f a3:2.f |');
    lines.push('    tpt:  d5:2.f a4:2.f |');
    lines.push('    tbn:  d3:2.mf a2:2.mf |');
    lines.push('    tba:  d2:1.mf |');
    lines.push('    timp: k:2.f k:2.mf |');
    lines.push('    harp: d3:4.p a3:4.p d4:4.p f4:4.p |');
    lines.push('  }');
  }

  lines.push('}');
  return lines.join(nl);
}

function createMockAudioBuffer(channels: Float32Array[], sampleRate = 44100): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  const numChannels = channels.length;
  return {
    sampleRate,
    length,
    duration: length / sampleRate,
    numberOfChannels: numChannels,
    getChannelData: (ch: number) => channels[ch] ?? channels[0],
    copyFromChannel: (dest: Float32Array, ch: number, startInChannel = 0) => {
      dest.set(channels[ch].subarray(startInChannel, startInChannel + dest.length));
    },
    copyToChannel: (src: Float32Array, ch: number, startInChannel = 0) => {
      channels[ch].set(src, startInChannel);
    },
  } as unknown as AudioBuffer;
}

function createMockDecodeContext(sampleRate = 44100): BaseAudioContext {
  return {
    sampleRate,
    createBuffer: (numCh: number, len: number, sr: number) => {
      const chs: Float32Array[] = [];
      for (let c = 0; c < numCh; c++) chs.push(new Float32Array(len));
      return createMockAudioBuffer(chs, sr);
    },
    decodeAudioData: async (_arr: ArrayBuffer) => {
      const len = Math.floor(sampleRate * 1.5);
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const env = i < 400 ? i / 400 : 0.72;
        l[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * env;
        r[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate + 0.15) * env;
      }
      return createMockAudioBuffer([l, r], sampleRate);
    },
  } as unknown as BaseAudioContext;
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe('1. Tier 1 SpessaSynth Adapter & SoundfontLibrary Int16 RAM Cap', () => {
  it('1.1 validates SF2/SF3 RIFF/sfbk headers and rejects malformed or oversized uploads', () => {
    const emptyRes = validateSoundBankBuffer(new ArrayBuffer(0));
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.format).toBe('unknown');

    const tinyRes = validateSoundBankBuffer(new ArrayBuffer(12));
    expect(tinyRes.valid).toBe(false);

    const wrongFourCc = new Uint8Array(64);
    wrongFourCc.set(new TextEncoder().encode('RIFF'));
    new DataView(wrongFourCc.buffer).setUint32(4, 56, true);
    wrongFourCc.set(new TextEncoder().encode('WAVE'), 8);
    const waveRes = validateSoundBankBuffer(wrongFourCc);
    expect(waveRes.valid).toBe(false);
    expect(waveRes.error).toMatch(/RIFF\/sfbk/i);

    const ogg = new Uint8Array(64);
    ogg.set(new TextEncoder().encode('OggS'));
    expect(validateSoundBankBuffer(ogg).valid).toBe(false);

    const validSf2 = buildMinimalValidSf2Buffer({ presetName: 'Test SF2' });
    const sf2Check = validateSoundBankBuffer(validSf2, MAX_SOUNDBANK_BYTES_DEFAULT, 'test.sf2');
    expect(sf2Check.valid).toBe(true);
    expect(sf2Check.format).toBe('sf2');

    const truncated = validSf2.slice(0);
    new DataView(truncated).setUint32(4, truncated.byteLength + 1024, true);
    expect(validateSoundBankBuffer(truncated).valid).toBe(false);

    const oversized = validateSoundBankBuffer(validSf2, 512);
    expect(oversized.valid).toBe(false);
    expect(oversized.error).toMatch(/maximum/i);

    const validSf3 = buildMinimalValidSf2Buffer({ presetName: 'Test SF3', isSf3Header: true });
    const sf3Check = validateSoundBankBuffer(validSf3);
    expect(sf3Check.valid).toBe(true);
    expect(sf3Check.format).toBe('sf3');
  });

  it('1.2 parses SF2 bank, lists presets, renders deterministic stereo & split-channel PCM, hot-swaps banks, and degrades cleanly without AudioWorklet', async () => {
    expect(SpessaSynthAdapter.isWorkletSupported(null)).toBe(false);

    const adapter = new SpessaSynthAdapter({ sampleRate: 44100 });
    const mockCtxNoWorklet = { sampleRate: 44100 } as unknown as BaseAudioContext;
    const mode = await adapter.attachAudioContext(mockCtxNoWorklet);
    expect(mode).toBe('core-offline');

    const bankABuf = buildMinimalValidSf2Buffer({ presetName: 'Violin A', freqHz: 440 });
    const infoA = await adapter.loadSoundBankFromArrayBuffer(bankABuf, {
      name: 'Violin A',
      source: 'buffer',
    });
    expect(infoA.format).toBe('sf2');
    expect(adapter.listPresets().length).toBeGreaterThanOrEqual(1);
    expect(adapter.findPreset(0, 0)?.name).toContain('Violin A');

    const userFile = new File([bankABuf], 'user_violin.sf2', { type: 'application/octet-stream' });
    if (typeof userFile.arrayBuffer !== 'function') {
      Object.defineProperty(userFile, 'arrayBuffer', {
        value: async () => bankABuf.slice(0),
      });
    }
    const fileInfo = await adapter.loadSoundBankFromFile(userFile);
    expect(fileInfo.source).toBe('file');

    adapter.setChannelProgram(0, 0, 0);
    const renderedA = await adapter.renderEventsOffline(
      [
        { timeSec: 0, channel: 0, type: 'programChange', program: 0, bank: 0 },
        { timeSec: 0.01, channel: 0, type: 'noteOn', midi: 69, velocity: 110 },
        { timeSec: 0.28, channel: 0, type: 'noteOff', midi: 69 },
      ],
      0.35,
      { splitChannels: true, sampleRate: 44100, tailSec: 0.1 }
    );
    expect(renderedA.frameCount).toBeGreaterThan(10000);
    expect(computeRms(renderedA.left)).toBeGreaterThan(0.005);
    expect(renderedA.channelStems?.has(0)).toBe(true);
    for (let i = 0; i < renderedA.left.length; i += 64) {
      expect(Number.isFinite(renderedA.left[i])).toBe(true);
      expect(Number.isFinite(renderedA.right[i])).toBe(true);
    }

    const presetsBeforeSecondRender = adapter.listPresets().length;
    const renderedA2 = await adapter.renderEventsOffline(
      [
        { timeSec: 0, channel: 0, type: 'programChange', program: 0, bank: 0 },
        { timeSec: 0.01, channel: 0, type: 'noteOn', midi: 69, velocity: 110 },
        { timeSec: 0.28, channel: 0, type: 'noteOff', midi: 69 },
      ],
      0.35,
      { sampleRate: 44100, tailSec: 0.1 }
    );
    expect(adapter.listPresets().length).toBe(presetsBeforeSecondRender);
    expect(computeRms(renderedA2.left)).toBeGreaterThan(0.005);
    expect(
      Math.abs(toDb(computeRms(renderedA2.left) / Math.max(computeRms(renderedA.left), 1e-12)))
    ).toBeLessThan(0.1);

    const bankBBuf = buildMinimalValidSf2Buffer({ presetName: 'Cello B', freqHz: 220 });
    await adapter.loadSoundBankFromArrayBuffer(bankBBuf, {
      name: 'Cello B',
      source: 'buffer',
    });
    expect(adapter.getLoadedBankInfo()?.name).toBe('Cello B');

    await expect(
      adapter.loadSoundBankFromArrayBuffer(new ArrayBuffer(16), {
        name: 'Broken',
        source: 'buffer',
      })
    ).rejects.toThrow();
    expect(adapter.getLoadedBankInfo()?.name).toBe('Cello B');

    const renderedB = await adapter.renderEventsOffline(
      [
        { timeSec: 0.01, channel: 0, type: 'noteOn', midi: 57, velocity: 100 },
        { timeSec: 0.25, channel: 0, type: 'noteOff', midi: 57 },
      ],
      0.3,
      { sampleRate: 44100, tailSec: 0.1 }
    );
    expect(computeRms(renderedB.left)).toBeGreaterThan(0.005);

    // License hygiene on built-in catalog
    expect(BUILTIN_SOUNDBANKS.ms_basic.license).toBe('MIT');
    const serialized = JSON.stringify(BUILTIN_SOUNDBANKS);
    expect(serialized).not.toMatch(/LGPL|GPL|AGPL|Philharmonia|EchoThief|CC-BY-SA|MusyngKite/i);

    adapter.dispose();
  });

  it('1.3 enforces SoundfontLibrary Int16 50% PCM cut, <= 72 MiB total cap, score-scoped notesToLoad, and zero MusyngKite URLs', async () => {
    const sfSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/audio/SoundfontLibrary.ts'),
      'utf-8'
    );
    expect(sfSrc).not.toMatch(/MusyngKite/i);

    const loader = new SoundfontBankLoader();
    const defaultStats = loader.getMemoryStats();
    expect(defaultStats.maxInt16VaultBytes).toBeLessThanOrEqual(48 * 1024 * 1024);
    expect(defaultStats.maxHotAudioBufferBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
    expect(
      defaultStats.maxInt16VaultBytes +
        defaultStats.maxHotAudioBufferBytes +
        defaultStats.maxRawBase64Bytes
    ).toBeLessThanOrEqual(72 * 1024 * 1024);

    const fakeB64 = 'data:audio/mp3;base64,AAAA';
    const sampleJs = `MIDI.Soundfont.violin = { "C4": "${fakeB64}", "D4": "${fakeB64}", "E4": "${fakeB64}", "F4": "${fakeB64}" };`;
    const allParsed = loader.parseSoundfontJs(sampleJs);
    expect(allParsed.size).toBe(4);
    const scopedParsed = loader.parseSoundfontJs(sampleJs, new Set([60]));
    expect(scopedParsed.has(60)).toBe(true);
    expect(scopedParsed.size).toBe(1);

    loader.setMemoryBudgets({
      maxInt16VaultBytes: 600_000,
      maxHotAudioBufferBytes: 600_000,
    });

    const ctx = createMockDecodeContext(44100);
    const synthBankMap = new Map<number, string>();
    for (let midi = 48; midi < 68; midi++) {
      synthBankMap.set(midi, 'AAAA');
    }
    vi.spyOn(loader, 'fetchInstrumentBank').mockResolvedValue(synthBankMap);

    for (let midi = 48; midi < 68; midi++) {
      await loader.decodeNoteBuffer(ctx, 'violin', midi);
    }

    const stats = loader.getMemoryStats();
    expect(stats.int16SampleCount).toBeGreaterThan(0);
    expect(stats.int16VaultBytes).toBeLessThanOrEqual(600_000);
    expect(stats.hotAudioBufferBytes).toBeLessThanOrEqual(600_000);
    expect(stats.evictions).toBeGreaterThan(0);

    const perNoteInt16 = stats.int16VaultBytes / Math.max(1, stats.int16SampleCount);
    const fullFloat32Bytes = Math.floor(44100 * 1.5) * 2 * 4;
    expect(perNoteInt16).toBeLessThanOrEqual(fullFloat32Bytes * 0.52);

    loader.setMemoryBudgets({ maxHotAudioBufferBytes: 4096 });
    const reMat = loader.getCachedSampleForNote('violin', 67);
    expect(reMat).not.toBeNull();
    if (reMat) {
      const loopInfo = loader.getSustainedLoopInfo(reMat.buffer, true);
      expect(loopInfo.loopEnd).toBeGreaterThan(loopInfo.loopStart);
    }

    loader.clearCache();
  });
});

describe('2. Tier 2 SFZ-Subset Engine & OPFS Int16 Cache', () => {
  it('2.1 cuts PCM RAM by exact 50% with Int16 quantization, strips Opus 312-sample pre_skip, and degrades Safari OPFS cleanly to memory-lru', async () => {
    const sr = 48000;
    const preSkip = 312;
    const rawFrames = 48000 + preSkip;
    const srcL = new Float32Array(rawFrames);
    const srcR = new Float32Array(rawFrames);
    for (let i = 0; i < rawFrames; i++) {
      srcL[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.8;
      srcR[i] = Math.cos((2 * Math.PI * 440 * i) / sr) * 0.8;
    }

    const quantized = quantizeFloat32ToInt16Sync([srcL, srcR], sr, {
      preSkipSamples: preSkip,
      dither: true,
      ditherSeed: 12345,
      loopStart: 2000,
      loopEnd: 40000,
    });

    expect(quantized.frameCount).toBe(48000);
    expect(quantized.preSkipTrimmed).toBe(true);
    expect(quantized.byteLength).toBe(48000 * 2 * 2);
    const float32TrimmedBytes = 48000 * 2 * 4;
    expect(quantized.byteLength).toBe(float32TrimmedBytes / 2);
    expect(Math.abs(quantized.left[0] / 32768 - srcL[preSkip])).toBeLessThanOrEqual(2.0 / 32768);

    const packed = packCompactInt16Sample(quantized);
    const unpacked = unpackCompactInt16Sample(packed);
    expect(unpacked.frameCount).toBe(quantized.frameCount);
    expect(unpacked.loopStart).toBe(2000);
    expect(unpacked.loopEnd).toBe(40000);
    expect(unpacked.preSkipTrimmed).toBe(true);
    expect(unpacked.left[0]).toBe(quantized.left[0]);
    expect(unpacked.right?.[100]).toBe(quantized.right?.[100]);

    const origStorageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');
    const origCachesDesc = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const origIdbDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    let probeRemoved = false;

    try {
      const mockDirHandle = {
        getDirectoryHandle: async () => mockDirHandle,
        getFileHandle: async () => ({
          createWritable: undefined, // Safari main thread lacks createWritable
        }),
        removeEntry: async () => {
          probeRemoved = true;
        },
      };
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => mockDirHandle },
      });
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        value: undefined,
      });
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: undefined,
      });

      const cache = new OpfsSampleCache({
        packVersion: '1.0.0',
        maxMemoryBytes: 420_000, // fits 2 entries (~192 KiB each), evicts 3rd
        useWorker: false,
      });
      const tier = await cache.init();
      expect(tier).toBe('memory-lru');
      expect(probeRemoved).toBe(true);

      const keyA = buildSampleCacheKey('1.0.0', 'violin', 'r1', 'sha_aaaa');
      const keyB = buildSampleCacheKey('1.0.0', 'violin', 'r2', 'sha_bbbb');
      const keyC = buildSampleCacheKey('1.0.0', 'violin', 'r3', 'sha_cccc');
      await cache.put(keyA, quantized, 'sha_aaaa');
      expect(await cache.get(keyA, 'sha_aaaa')).not.toBeNull();
      expect(await cache.get(keyA, 'sha_wrong')).toBeNull();

      await cache.put(keyA, quantized, 'sha_aaaa');
      await cache.put(keyB, quantized, 'sha_bbbb');
      await cache.put(keyC, quantized, 'sha_cccc');
      expect(cache.getStats().evictions).toBeGreaterThanOrEqual(1);

      await cache.invalidateByVersion('2.0.0');
      expect(cache.getStats().memoryEntries).toBe(0);
      cache.dispose();
    } finally {
      if (origStorageDesc) Object.defineProperty(navigator, 'storage', origStorageDesc);
      else delete (navigator as any).storage;
      if (origCachesDesc) Object.defineProperty(globalThis, 'caches', origCachesDesc);
      else delete (globalThis as any).caches;
      if (origIdbDesc) Object.defineProperty(globalThis, 'indexedDB', origIdbDesc);
      else delete (globalThis as any).indexedDB;
    }
  });

  it('2.2 maintains equal-power CC1 cos/sin crossfade energy invariance within <= +-0.20 dB across 0..127', () => {
    for (let cc1 = 0; cc1 <= 127; cc1++) {
      const gA = computeCc1CrossfadeGain(cc1, 0, 0, 10, 118, true);
      const gB = computeCc1CrossfadeGain(cc1, 10, 118, 127, 127, true);
      expect(Math.abs(gA * gA + gB * gB - 1.0)).toBeLessThan(1e-5);
    }

    const sr = 48000;
    const len = 4096;
    const pcmA = new Int16Array(len);
    const pcmB = new Int16Array(len);
    for (let i = 0; i < len; i++) {
      const ph = (2 * Math.PI * 375 * i) / sr;
      pcmA[i] = Math.round(Math.sin(ph) * 20000);
      pcmB[i] = Math.round(Math.cos(ph) * 20000);
    }

    const regA = createDefaultSfzRegion({
      id: 'layer_pp',
      sample: 'procedural://cc1_test/pp/60',
      lokey: 60,
      hikey: 60,
      pitch_keycenter: 60,
      xfin_locc1: 0,
      xfin_hicc1: 0,
      xfout_locc1: 10,
      xfout_hicc1: 118,
      xf_cccurve: 'power',
      loop_mode: 'loop_continuous',
      loop_start: 0,
      loop_end: len,
      ampeg_attack: 0,
      ampeg_decay: 0,
      ampeg_sustain: 100,
      ampeg_release: 0.05,
      pan: 0,
      channels: 1,
      sampleRate: sr,
    });
    const regB = createDefaultSfzRegion({
      id: 'layer_ff',
      sample: 'procedural://cc1_test/ff/60',
      lokey: 60,
      hikey: 60,
      pitch_keycenter: 60,
      xfin_locc1: 10,
      xfin_hicc1: 118,
      xfout_locc1: 127,
      xfout_hicc1: 127,
      xf_cccurve: 'power',
      loop_mode: 'loop_continuous',
      loop_start: 0,
      loop_end: len,
      ampeg_attack: 0,
      ampeg_decay: 0,
      ampeg_sustain: 100,
      ampeg_release: 0.05,
      pan: 0,
      channels: 1,
      sampleRate: sr,
    });

    const manifest: SfzInstrumentManifest = {
      schemaVersion: '1.0.0',
      packVersion: '1.0.0',
      instrumentId: 'cc1_test',
      displayName: 'CC1 Test',
      family: 'strings',
      isSustaining: true,
      isEnsembleSection: false,
      defaultSampleRate: sr,
      articulations: {},
      sha256: '0000000000000000',
      attribution: {
        library: 'Tenuto-Procedural',
        license: 'CC0-1.0',
        author: 'Tenuto',
        sourceUrl: 'local://test',
        attributionText: 'Test',
      },
      regions: [regA, regB],
    };

    const makeSample = (pcm: Int16Array): CompactInt16Sample => ({
      sampleRate: sr,
      channels: 1,
      frameCount: len,
      left: pcm,
      right: null,
      loopStart: 0,
      loopEnd: len,
      preSkipTrimmed: true,
      dithered: false,
      isProcedural: true,
      byteLength: pcm.byteLength,
    });

    const engine = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 16 }
    );
    engine.registerManifest(manifest);
    engine.registerZoneDirect('cc1_test', 'layer_pp', makeSample(pcmA));
    engine.registerZoneDirect('cc1_test', 'layer_ff', makeSample(pcmB));

    engine.noteOn('cc1_test', 60, 127, { cc1: 0 });
    const ccSteps = [0, 16, 32, 48, 64, 80, 96, 112, 127];
    const settleL = new Float32Array(1024);
    const settleR = new Float32Array(1024);
    const measL = new Float32Array(1024);
    const measR = new Float32Array(1024);
    const dbs: number[] = [];

    for (const cc of ccSteps) {
      settleL.fill(0);
      settleR.fill(0);
      engine.renderBlock(settleL, settleR, 1024, cc, 127);
      measL.fill(0);
      measR.fill(0);
      engine.renderBlock(measL, measR, 1024, cc, 127);
      dbs.push(toDb(computeRms(measL)));
    }

    const baseDb = dbs[0];
    for (const db of dbs) {
      expect(Math.abs(db - baseDb)).toBeLessThanOrEqual(0.2);
    }
    expect(Math.max(...dbs) - Math.min(...dbs)).toBeLessThanOrEqual(0.4);
  });

  it('2.3 renders zero-click crossfaded loop wraparound and click-free mid-attack release', async () => {
    const sr = 48000;
    const engine = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 32 }
    );
    const manifest = createBuiltinOrchestraManifest('violin', sr);
    engine.registerManifest(manifest);
    await engine.loadInstrumentZones('violin', new Set([69]), { offlineOnly: true });

    const totalFrames = 120_000;
    const outL = new Float32Array(totalFrames);
    const outR = new Float32Array(totalFrames);
    const blkL = new Float32Array(128);
    const blkR = new Float32Array(128);

    engine.noteOn('violin', 69, 100, { cc1: 80 });
    for (let pos = 0; pos < totalFrames; pos += 128) {
      blkL.fill(0);
      blkR.fill(0);
      const n = Math.min(128, totalFrames - pos);
      engine.renderBlock(blkL, blkR, n, 80, 127);
      outL.set(blkL.subarray(0, n), pos);
      outR.set(blkR.subarray(0, n), pos);
    }

    const bodyRms = computeRms(outL, 4800, totalFrames);
    expect(bodyRms).toBeGreaterThan(0.05);

    const reg69 = manifest.regions.find((r) => 69 >= r.lokey && 69 <= r.hikey);
    const loopEnd = reg69?.loop_end ?? 44000;
    const loopStart = reg69?.loop_start ?? 12000;
    const loopLen = Math.max(1024, loopEnd - loopStart);
    const keyCenter = reg69?.pitch_keycenter ?? 69;
    const phaseStep = Math.pow(2, (69 - keyCenter) / 12);

    const diffs: number[] = [];
    let maxNonWrapDiff = 0;
    let maxWrapDiff = 0;
    const wrap1 = Math.round(loopEnd / phaseStep);
    const wrap2 = Math.round((loopEnd + loopLen) / phaseStep);
    expect(wrap1).toBeGreaterThan(4800);
    expect(wrap2).toBeLessThan(totalFrames - 64);
    for (let i = 4800; i < totalFrames; i++) {
      expect(Number.isFinite(outL[i])).toBe(true);
      const d = Math.abs(outL[i] - outL[i - 1]);
      if ((i & 7) === 0) diffs.push(d);
      const nearWrap = Math.abs(i - wrap1) <= 64 || Math.abs(i - wrap2) <= 64;
      if (nearWrap) {
        if (d > maxWrapDiff) maxWrapDiff = d;
      } else if (d > maxNonWrapDiff) {
        maxNonWrapDiff = d;
      }
    }
    diffs.sort((a, b) => a - b);
    const medianBodyDiff = diffs[Math.floor(diffs.length * 0.5)];
    expect(medianBodyDiff).toBeGreaterThan(0);
    expect(maxWrapDiff).toBeLessThanOrEqual(Math.max(maxNonWrapDiff * 1.25, medianBodyDiff * 3.0));

    engine.allNotesOff();
    engine.noteOn('violin', 69, 100, { cc1: 90 });
    const preFrames = Math.floor(0.012 * sr); // 12 ms mid-attack
    const relFrames = Math.floor(0.6 * sr);
    const relL = new Float32Array(preFrames + relFrames);
    const relR = new Float32Array(preFrames + relFrames);
    for (let pos = 0; pos < preFrames; pos += 128) {
      blkL.fill(0);
      blkR.fill(0);
      const n = Math.min(128, preFrames - pos);
      engine.renderBlock(blkL, blkR, n, 90, 127);
      relL.set(blkL.subarray(0, n), pos);
      relR.set(blkR.subarray(0, n), pos);
    }
    engine.noteOff('violin', 69);
    for (let pos = preFrames; pos < preFrames + relFrames; pos += 128) {
      blkL.fill(0);
      blkR.fill(0);
      const n = Math.min(128, preFrames + relFrames - pos);
      engine.renderBlock(blkL, blkR, n, 90, 127);
      relL.set(blkL.subarray(0, n), pos);
      relR.set(blkR.subarray(0, n), pos);
    }

    let maxPreDiff = 0;
    for (let i = 1; i < preFrames; i++) {
      const d = Math.abs(relL[i] - relL[i - 1]);
      if (d > maxPreDiff) maxPreDiff = d;
    }
    const boundaryDiff = Math.abs(relL[preFrames] - relL[preFrames - 1]);
    expect(boundaryDiff).toBeLessThanOrEqual(Math.max(3.0 * maxPreDiff, 0.05));
    expect(computeRms(relL, relL.length - 1024, relL.length)).toBeLessThan(1e-3);
  });

  it('2.4 executes keyswitches, round-robin, choke groups, release triggers, and score-scoped notesToLoad', async () => {
    const sr = 48000;
    const len = 4096;
    const makeToneSample = (freq: number): CompactInt16Sample => {
      const pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) {
        pcm[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * 24000);
      }
      return {
        sampleRate: sr,
        channels: 1,
        frameCount: len,
        left: pcm,
        right: null,
        loopStart: 0,
        loopEnd: len,
        preSkipTrimmed: true,
        dithered: false,
        isProcedural: true,
        byteLength: pcm.byteLength,
      };
    };

    const ksManifest: SfzInstrumentManifest = {
      schemaVersion: '1.0.0',
      packVersion: '1.0.0',
      instrumentId: 'ks_kit',
      displayName: 'KS/RR/Choke/Release Test',
      family: 'percussion',
      isSustaining: true,
      isEnsembleSection: false,
      defaultSampleRate: sr,
      articulations: {},
      sha256: '0000000000000000',
      attribution: {
        library: 'Tenuto-Procedural',
        license: 'CC0-1.0',
        author: 'Tenuto',
        sourceUrl: 'local://test',
        attributionText: 'Test',
      },
      regions: [
        createDefaultSfzRegion({
          id: 'ks24_rr1',
          sample: 'procedural://ks_kit/ks24_rr1',
          lokey: 60,
          hikey: 60,
          pitch_keycenter: 60,
          sw_lokey: 24,
          sw_hikey: 27,
          sw_last: 24,
          seq_length: 2,
          seq_position: 1,
          ampeg_attack: 0,
          ampeg_release: 0.02,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'ks24_rr2',
          sample: 'procedural://ks_kit/ks24_rr2',
          lokey: 60,
          hikey: 60,
          pitch_keycenter: 60,
          sw_lokey: 24,
          sw_hikey: 27,
          sw_last: 24,
          seq_length: 2,
          seq_position: 2,
          ampeg_attack: 0,
          ampeg_release: 0.02,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'ks26_alt',
          sample: 'procedural://ks_kit/ks26_alt',
          lokey: 60,
          hikey: 60,
          pitch_keycenter: 60,
          sw_lokey: 24,
          sw_hikey: 27,
          sw_last: 26,
          ampeg_attack: 0,
          ampeg_release: 0.02,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'open_hat',
          sample: 'procedural://ks_kit/open_hat',
          lokey: 46,
          hikey: 46,
          pitch_keycenter: 46,
          group: 1,
          off_by: 1,
          off_mode: 'fast',
          loop_mode: 'loop_continuous',
          loop_start: 0,
          loop_end: len,
          ampeg_attack: 0,
          ampeg_release: 0.5,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'closed_hat',
          sample: 'procedural://ks_kit/closed_hat',
          lokey: 42,
          hikey: 42,
          pitch_keycenter: 42,
          group: 1,
          loop_mode: 'no_loop',
          ampeg_attack: 0,
          ampeg_decay: 0.005,
          ampeg_sustain: 0,
          ampeg_release: 0.005,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'rel_attack',
          sample: 'procedural://ks_kit/rel_attack',
          lokey: 64,
          hikey: 64,
          pitch_keycenter: 64,
          trigger: 'attack',
          loop_mode: 'loop_continuous',
          loop_start: 0,
          loop_end: len,
          ampeg_attack: 0,
          ampeg_release: 0.005,
          sampleRate: sr,
        }),
        createDefaultSfzRegion({
          id: 'rel_tail',
          sample: 'procedural://ks_kit/rel_tail',
          lokey: 64,
          hikey: 64,
          pitch_keycenter: 64,
          trigger: 'release',
          rt_decay: 6,
          ampeg_attack: 0,
          ampeg_release: 0.05,
          sampleRate: sr,
        }),
      ],
    };

    const engine = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 32 }
    );
    engine.registerManifest(ksManifest);
    engine.registerZoneDirect('ks_kit', 'ks24_rr1', makeToneSample(300));
    engine.registerZoneDirect('ks_kit', 'ks24_rr2', makeToneSample(900));
    engine.registerZoneDirect('ks_kit', 'ks26_alt', makeToneSample(1500));
    engine.registerZoneDirect('ks_kit', 'open_hat', makeToneSample(800));
    engine.registerZoneDirect('ks_kit', 'closed_hat', makeToneSample(2000));
    engine.registerZoneDirect('ks_kit', 'rel_attack', makeToneSample(440));
    engine.registerZoneDirect('ks_kit', 'rel_tail', makeToneSample(1200));

    expect(engine.noteOn('ks_kit', 24, 100)).toEqual([]);
    expect(engine.getActiveKeyswitch('ks_kit')).toBe(24);
    const out1 = new Float32Array(512);
    const out2 = new Float32Array(512);
    const tmpR = new Float32Array(512);
    engine.noteOn('ks_kit', 60, 100);
    engine.renderBlock(out1, tmpR, 512, 100, 127);
    engine.allNotesOff();

    engine.noteOn('ks_kit', 60, 100);
    engine.renderBlock(out2, tmpR, 512, 100, 127);
    engine.allNotesOff();
    expect(computeHannSpectralCentroid(out2, sr, 512)).toBeGreaterThan(
      computeHannSpectralCentroid(out1, sr, 512) * 1.8
    );

    expect(engine.noteOn('ks_kit', 26, 100)).toEqual([]);
    expect(engine.getActiveKeyswitch('ks_kit')).toBe(26);
    const outKs26 = new Float32Array(512);
    engine.noteOn('ks_kit', 60, 100);
    engine.renderBlock(outKs26, tmpR, 512, 100, 127);
    expect(computeHannSpectralCentroid(outKs26, sr, 512)).toBeGreaterThan(1200);
    engine.allNotesOff();

    engine.noteOn('ks_kit', 46, 100);
    const chL = new Float32Array(512);
    engine.renderBlock(chL, tmpR, 512, 100, 127);
    expect(computeRms(chL)).toBeGreaterThan(0.1);
    engine.noteOn('ks_kit', 42, 100);
    const afterChokeL = new Float32Array(1024);
    const afterChokeR = new Float32Array(1024);
    engine.renderBlock(afterChokeL, afterChokeR, 1024, 100, 127);
    expect(computeRms(afterChokeL, 600, 1024)).toBeLessThan(1e-3);
    engine.allNotesOff();

    const attackIds = engine.noteOn('ks_kit', 64, 100);
    expect(attackIds.length).toBe(1);
    const holdL = new Float32Array(4800); // 100 ms hold
    const holdR = new Float32Array(4800);
    engine.renderBlock(holdL, holdR, 4800, 100, 127);
    const releaseIds = engine.noteOff('ks_kit', 64);
    expect(releaseIds.length).toBe(1);
    const relOutL = new Float32Array(1024);
    const relOutR = new Float32Array(1024);
    engine.renderBlock(relOutL, relOutR, 1024, 100, 127);
    expect(computeRms(relOutL)).toBeGreaterThan(0.05);

    const parser = new DocumentParser();
    const smallScore = parser.compile(`tenuto "6.0" {
      meta @{ title: "Small Violin", tempo: 120, time: "4/4" }
      def vln1 "Violin" style=standard patch="violin"
      measure 1 { vln1: c5:4 d5:4 e5:4 f5:4 | }
    }`);
    const vlnEngine = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 32 }
    );
    const vlnManifest = createBuiltinOrchestraManifest('violin', sr);
    vlnEngine.registerManifest(vlnManifest);
    const notesMap = vlnEngine.extractNotesToLoad(smallScore);
    const vlnNotes = notesMap.get('violin') ?? new Set([72, 74, 76, 77]);
    await vlnEngine.loadInstrumentZones('violin', vlnNotes, { offlineOnly: true });
    expect(vlnEngine.getLoadedZoneCount()).toBeGreaterThan(0);
    expect(vlnEngine.getLoadedZoneCount()).toBeLessThan(vlnManifest.regions.length);
  });
});

describe('3. Tier 3 Acoustics DSP, 5-Mute Bank, SATB Formants, Harp & Hairpins', () => {
  const makeBaseConfig = (
    overrides: Partial<OrchestralDynamicsVoiceConfig>
  ): OrchestralDynamicsVoiceConfig => ({
    family: 'brass',
    preset: 'trombone',
    f0Hz: 220,
    velocity: 0.75,
    bowTechnique: 'arco',
    mute: 'none',
    flutterTongue: false,
    flutterRateHz: 20,
    flutterDepth: 0.7,
    nonVib: true,
    vibRateHz: 5.5,
    harpResonance: 0,
    includeDynamicGain: false,
    ...overrides,
  });

  const makeSine = (freq: number, len: number, sr: number, amp = 0.65): Float32Array => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / sr) * amp;
    return out;
  };

  const makeSaw = (freq: number, len: number, sr: number, amp = 0.5): Float32Array => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let s = 0;
      for (let h = 1; h <= 20; h++) {
        if (h * freq >= sr * 0.45) break;
        s += Math.sin((2 * Math.PI * freq * h * i) / sr) / h;
      }
      out[i] = s * (2 / Math.PI) * amp;
    }
    return out;
  };

  it('3.1 raises spectral centroid monotonically from pp to ff across Brass, Strings, Woodwinds, and Choir', () => {
    const sr = 48000;
    const len = 8192;

    const dynLevels = [0.16, 0.42, 0.74, 0.92];
    const brassCentroids: number[] = [];
    for (const d of dynLevels) {
      const state = createOrchestralDynamicsVoiceState(sr, 77);
      const buf = makeSine(240, len, sr, 0.65);
      processOrchestralDynamicsBlock(
        state,
        buf,
        null,
        0,
        len,
        makeBaseConfig({ family: 'brass', preset: 'trombone', f0Hz: 240 }),
        { dynamics: d, expression: 1.0, vibrato: 0 }
      );
      brassCentroids.push(computeHannSpectralCentroid(buf, sr, 4096, 2048));
      let mean = 0;
      for (let i = 2000; i < 8000; i++) mean += buf[i];
      expect(Math.abs(mean / 6000)).toBeLessThan(1e-3);
    }
    expect(brassCentroids[0]).toBeLessThan(brassCentroids[1]);
    expect(brassCentroids[1]).toBeLessThan(brassCentroids[2]);
    expect(brassCentroids[2]).toBeLessThan(brassCentroids[3]);
    expect(brassCentroids[3] / brassCentroids[0]).toBeGreaterThanOrEqual(1.8);

    const runString = (d: number, vel: number, bow: OrchestralDynamicsVoiceConfig['bowTechnique']) => {
      const state = createOrchestralDynamicsVoiceState(sr, 42);
      const buf = makeSaw(440, len, sr, 0.45);
      processOrchestralDynamicsBlock(
        state,
        buf,
        null,
        0,
        len,
        makeBaseConfig({
          family: 'strings',
          preset: 'violin',
          f0Hz: 440,
          velocity: vel,
          bowTechnique: bow,
        }),
        { dynamics: d, expression: 1.0, vibrato: 0 }
      );
      return buf;
    };
    const strPp = runString(0.16, 0.5, 'arco');
    const strFf = runString(0.88, 0.5, 'arco');
    expect(computeHannSpectralCentroid(strFf, sr, 4096, 2048)).toBeGreaterThan(
      computeHannSpectralCentroid(strPp, sr, 4096, 2048)
    );

    const strTasto = runString(0.65, 0.6, 'sul_tasto');
    const strArco = runString(0.65, 0.6, 'arco');
    const strPont = runString(0.65, 0.6, 'sul_pont');
    const cTasto = computeHannSpectralCentroid(strTasto, sr, 4096, 2048);
    const cArco = computeHannSpectralCentroid(strArco, sr, 4096, 2048);
    const cPont = computeHannSpectralCentroid(strPont, sr, 4096, 2048);
    expect(cTasto).toBeLessThan(cArco);
    expect(cArco).toBeLessThan(cPont);

    const rosinLow = new Float32Array(2048);
    const rosinHigh = new Float32Array(2048);
    processOrchestralDynamicsBlock(
      createOrchestralDynamicsVoiceState(sr, 99),
      rosinLow,
      null,
      0,
      2048,
      makeBaseConfig({ family: 'strings', preset: 'violin', f0Hz: 440, velocity: 0.15 }),
      { dynamics: 0.6, expression: 1.0, vibrato: 0 }
    );
    processOrchestralDynamicsBlock(
      createOrchestralDynamicsVoiceState(sr, 99),
      rosinHigh,
      null,
      0,
      2048,
      makeBaseConfig({ family: 'strings', preset: 'violin', f0Hz: 440, velocity: 0.95 }),
      { dynamics: 0.6, expression: 1.0, vibrato: 0 }
    );
    expect(
      computeBandEnergyDb(rosinHigh, sr, 1500, 4500, 2048, 0) -
        computeBandEnergyDb(rosinLow, sr, 1500, 4500, 2048, 0)
    ).toBeGreaterThanOrEqual(8.0);

    const runWind = (
      preset: 'flute' | 'oboe' | 'bassoon',
      d: number,
      extra?: Partial<OrchestralDynamicsVoiceConfig>
    ) => {
      const state = createOrchestralDynamicsVoiceState(sr, 55);
      const buf = makeSaw(440, len, sr, 0.45);
      processOrchestralDynamicsBlock(
        state,
        buf,
        null,
        0,
        len,
        makeBaseConfig({ family: 'woodwinds', preset, f0Hz: 440, ...extra }),
        { dynamics: d, expression: 1.0, vibrato: 0 }
      );
      return buf;
    };
    expect(computeHannSpectralCentroid(runWind('flute', 0.9), sr, 4096, 2048)).toBeGreaterThan(
      computeHannSpectralCentroid(runWind('flute', 0.16), sr, 4096, 2048)
    );
    expect(computeHannSpectralCentroid(runWind('oboe', 0.9), sr, 4096, 2048)).toBeGreaterThan(
      computeHannSpectralCentroid(runWind('oboe', 0.16), sr, 4096, 2048)
    );
    expect(computeHannSpectralCentroid(runWind('bassoon', 0.9), sr, 4096, 2048)).toBeGreaterThan(
      computeHannSpectralCentroid(runWind('bassoon', 0.16), sr, 4096, 2048)
    );

    const oboeState = createOrchestralDynamicsVoiceState(sr, 56);
    updateVoiceFilterTargets(
      oboeState,
      makeBaseConfig({ family: 'woodwinds', preset: 'oboe', f0Hz: 440, velocity: 0.0 }),
      { dynamics: 0.8, expression: 1.0, vibrato: 0 }
    );
    const oboe1k = evaluateBiquadBankMagnitudeDb(oboeState, 1000, sr);
    const oboe3k = evaluateBiquadBankMagnitudeDb(oboeState, 3000, sr);
    const oboeMidValley = evaluateBiquadBankMagnitudeDb(oboeState, 1800, sr);
    const oboeLowRef = evaluateBiquadBankMagnitudeDb(oboeState, 450, sr);
    expect(oboe1k).toBeGreaterThanOrEqual(oboeLowRef + 4.0);
    expect(oboe3k).toBeGreaterThanOrEqual(oboeMidValley + 4.0);

    const bassoonState = createOrchestralDynamicsVoiceState(sr, 57);
    updateVoiceFilterTargets(
      bassoonState,
      makeBaseConfig({ family: 'woodwinds', preset: 'bassoon', f0Hz: 220, velocity: 0.0 }),
      { dynamics: 0.8, expression: 1.0, vibrato: 0 }
    );
    const bsnFormant = Math.max(
      evaluateBiquadBankMagnitudeDb(bassoonState, 440, sr),
      evaluateBiquadBankMagnitudeDb(bassoonState, 466, sr),
      evaluateBiquadBankMagnitudeDb(bassoonState, 494, sr)
    );
    const bsnLowRef = evaluateBiquadBankMagnitudeDb(bassoonState, 220, sr);
    const bsnHighValley = evaluateBiquadBankMagnitudeDb(bassoonState, 850, sr);
    expect(bsnFormant).toBeGreaterThanOrEqual(Math.max(bsnLowRef, bsnHighValley) + 5.0);

    const flutLen = 9600; // 200 ms @ 48 kHz = 4 cycles of 20 Hz LFO
    const measureFlutterSpanDb = (enabled: boolean) => {
      const st = createOrchestralDynamicsVoiceState(sr, 58);
      const buf = makeSaw(400, flutLen, sr, 0.45);
      processOrchestralDynamicsBlock(
        st,
        buf,
        null,
        0,
        flutLen,
        makeBaseConfig({
          family: 'woodwinds',
          preset: 'flute',
          f0Hz: 400,
          velocity: 0.0,
          flutterTongue: enabled,
          flutterRateHz: 20,
          flutterDepth: 0.8,
        }),
        { dynamics: 0.72, expression: 1.0, vibrato: 0 }
      );
      let minDb = Infinity;
      let maxDb = -Infinity;
      const win = 480; // 10 ms exact integer-cycle window
      for (let off = 2400; off + win <= flutLen; off += 240) {
        const db = toDb(computeRms(buf, off, off + win));
        if (db < minDb) minDb = db;
        if (db > maxDb) maxDb = db;
      }
      return maxDb - minDb;
    };
    expect(measureFlutterSpanDb(true)).toBeGreaterThanOrEqual(2.0);
    expect(measureFlutterSpanDb(false)).toBeLessThan(0.5);

    const chiffLow = new Float32Array(2048);
    const chiffHigh = new Float32Array(2048);
    processOrchestralDynamicsBlock(
      createOrchestralDynamicsVoiceState(sr, 123),
      chiffLow,
      null,
      0,
      2048,
      makeBaseConfig({ family: 'woodwinds', preset: 'flute', f0Hz: 523, velocity: 0.15 }),
      { dynamics: 0.6, expression: 1.0, vibrato: 0 }
    );
    processOrchestralDynamicsBlock(
      createOrchestralDynamicsVoiceState(sr, 123),
      chiffHigh,
      null,
      0,
      2048,
      makeBaseConfig({ family: 'woodwinds', preset: 'flute', f0Hz: 523, velocity: 0.95 }),
      { dynamics: 0.6, expression: 1.0, vibrato: 0 }
    );
    expect(
      computeBandEnergyDb(chiffHigh, sr, 2500, 6000, 2048, 0) -
        computeBandEnergyDb(chiffLow, sr, 2500, 6000, 2048, 0)
    ).toBeGreaterThanOrEqual(8.0);

    const choirPpL = makeSaw(220, len, sr, 0.45);
    const choirPpR = new Float32Array(choirPpL);
    AbletonAudioFxEngine.applyTalkingVocoderToSlice(choirPpL, choirPpR, 0, len, sr, 'ah', {
      satb_part: 'tenor',
      singers_formant: 1.0,
      dynamics: 0.15,
    });
    const choirFfL = makeSaw(220, len, sr, 0.45);
    const choirFfR = new Float32Array(choirFfL);
    AbletonAudioFxEngine.applyTalkingVocoderToSlice(choirFfL, choirFfR, 0, len, sr, 'ah', {
      satb_part: 'tenor',
      singers_formant: 1.0,
      dynamics: 0.9,
    });
    expect(computeHannSpectralCentroid(choirFfL, sr, 4096, 2048)).toBeGreaterThan(
      computeHannSpectralCentroid(choirPpL, sr, 4096, 2048)
    );
  });

  it('3.2 matches physical frequency-response profiles for all 5 orchestral mutes (including con_sord & stopped horn)', () => {
    const sr = 48000;
    expect(normalizeMuteType('straight')).toBe('straight_mute');
    expect(normalizeMuteType('cup')).toBe('cup_mute');
    expect(normalizeMuteType('harmon')).toBe('harmon_mute');

    const evalMuteState = (
      family: OrchestralDynamicsVoiceConfig['family'],
      preset: OrchestralDynamicsVoiceConfig['preset'],
      mute: OrchestralDynamicsVoiceConfig['mute'],
      f0Hz = 440
    ) => {
      const state = createOrchestralDynamicsVoiceState(sr, 11);
      const cfg = makeBaseConfig({ family, preset, mute, f0Hz, velocity: 0.0 });
      const ctrl: OrchestralControlFrame = { dynamics: 0.72, expression: 1.0, vibrato: 0 };
      updateVoiceFilterTargets(state, cfg, ctrl);
      return { state, cfg, ctrl };
    };

    const unmutedVln = evalMuteState('strings', 'violin', 'none', 440);
    const conSord = evalMuteState('strings', 'violin', 'con_sord', 440);
    const deltaDb = (f: number) =>
      evaluateBiquadBankMagnitudeDb(conSord.state, f, sr) -
      evaluateBiquadBankMagnitudeDb(unmutedVln.state, f, sr);
    const d200 = deltaDb(200);
    const d400 = deltaDb(400);
    const d700 = Math.max(deltaDb(620), deltaDb(690), deltaDb(760));
    const d1300 = deltaDb(1300);
    const d3000 = deltaDb(3000);
    expect(d3000).toBeLessThanOrEqual(d200 - 3.5);
    expect(d700).toBeGreaterThanOrEqual(Math.max(d400, d1300) + 2.5);

    const imp = new Float32Array(4096);
    imp[0] = 1.0;
    processOrchestralDynamicsBlock(
      conSord.state,
      imp,
      null,
      0,
      4096,
      conSord.cfg,
      conSord.ctrl
    );
    const impMag = computeMagnitudeSpectrum(imp, 4096, 0, false);
    for (const testHz of [500, 1500, 4000]) {
      const bin = Math.round((testHz * 4096) / sr);
      const dftDb = 20 * Math.log10(Math.max(impMag[bin], 1e-12));
      const exactFreq = (bin * sr) / 4096;
      const analyticDb = evaluateBiquadBankMagnitudeDb(conSord.state, exactFreq, sr);
      expect(Math.abs(dftDb - analyticDb)).toBeLessThanOrEqual(0.25);
    }

    const straight = evalMuteState('brass', 'trumpet', 'straight_mute', 440);
    const s150 = evaluateBiquadBankMagnitudeDb(straight.state, 150, sr);
    const s900 = evaluateBiquadBankMagnitudeDb(straight.state, 900, sr);
    const sPeak = Math.max(
      evaluateBiquadBankMagnitudeDb(straight.state, 2000, sr),
      evaluateBiquadBankMagnitudeDb(straight.state, 2400, sr),
      evaluateBiquadBankMagnitudeDb(straight.state, 2800, sr)
    );
    expect(s150).toBeLessThanOrEqual(sPeak - 6.0);
    expect(sPeak).toBeGreaterThanOrEqual(s900 + 6.0);

    const cup = evalMuteState('brass', 'trumpet', 'cup_mute', 440);
    const c500 = evaluateBiquadBankMagnitudeDb(cup.state, 500, sr);
    const c1200 = evaluateBiquadBankMagnitudeDb(cup.state, 1200, sr);
    const c5000 = evaluateBiquadBankMagnitudeDb(cup.state, 5000, sr);
    expect(c1200).toBeGreaterThanOrEqual(c500 + 4.0);
    expect(c5000).toBeLessThanOrEqual(c1200 - 14.0);

    const harmon = evalMuteState('brass', 'trumpet', 'harmon_mute', 440);
    const hmPeak = Math.max(
      evaluateBiquadBankMagnitudeDb(harmon.state, 2000, sr),
      evaluateBiquadBankMagnitudeDb(harmon.state, 2300, sr),
      evaluateBiquadBankMagnitudeDb(harmon.state, 2600, sr)
    );
    expect(evaluateBiquadBankMagnitudeDb(harmon.state, 400, sr)).toBeLessThanOrEqual(hmPeak - 15.0);
    expect(evaluateBiquadBankMagnitudeDb(harmon.state, 7000, sr)).toBeLessThanOrEqual(
      hmPeak - 14.0
    );

    const stopped = evalMuteState('brass', 'horn', 'stopped', 330);
    const st440 = evaluateBiquadBankMagnitudeDb(stopped.state, 440, sr);
    const st660 = evaluateBiquadBankMagnitudeDb(stopped.state, 660, sr);
    const st3500 = evaluateBiquadBankMagnitudeDb(stopped.state, 3500, sr);
    const st6800 = evaluateBiquadBankMagnitudeDb(stopped.state, 6800, sr);
    expect(st660).toBeLessThanOrEqual(st440 - 8.0);
    expect(st6800).toBeGreaterThanOrEqual(st3500 + 6.0);
  });

  it('3.3 models SATB Singers Formant Cluster (2.4-3.4 kHz), choral ah -> AA fix, and >= 6 kHz vocoder tractAlpha', () => {
    const ah = PhonemeEngine.decomposeLyric('ah');
    expect(ah.primaryVowel.vowelCode).toBe('AA');
    expect(ah.codaConsonant).toBe('none');
    expect(PhonemeEngine.decomposeLyric('cat').primaryVowel.vowelCode).toBe('AE');

    const bass = resolveSatbFormants('bass', 'ah', 0.85);
    const tenor = resolveSatbFormants('tenor', 'ah', 0.85);
    const alto = resolveSatbFormants('alto', 'ah', 0.85);
    const soprano = resolveSatbFormants('soprano', 'ah', 0.85);

    expect(SATB_SINGERS_FORMANT_TABLE.bass.singersFormantHz).toBeGreaterThanOrEqual(2400);
    expect(bass.singersFormantHz!).toBeGreaterThanOrEqual(2400);
    expect(bass.singersFormantHz!).toBeLessThanOrEqual(2600);
    expect(tenor.singersFormantHz!).toBeGreaterThanOrEqual(2700);
    expect(tenor.singersFormantHz!).toBeLessThanOrEqual(2900);
    expect(alto.singersFormantHz!).toBeGreaterThanOrEqual(2950);
    expect(alto.singersFormantHz!).toBeLessThanOrEqual(3150);
    expect(soprano.singersFormantHz!).toBeGreaterThanOrEqual(3200);
    expect(soprano.singersFormantHz!).toBeLessThanOrEqual(3400);
    expect(bass.singersFormantHz!).toBeLessThan(tenor.singersFormantHz!);
    expect(tenor.singersFormantHz!).toBeLessThan(alto.singersFormantHz!);
    expect(alto.singersFormantHz!).toBeLessThan(soprano.singersFormantHz!);

    const sr = 48000;
    const len = 8192;
    const makeRichTenorSaw = (): Float32Array => {
      const out = new Float32Array(len);
      const f0 = 130.81;
      for (let i = 0; i < len; i++) {
        let s = 0;
        for (let h = 1; h <= 36; h++) {
          s += Math.sin((2 * Math.PI * f0 * h * i) / sr) / h;
        }
        out[i] = s * (2 / Math.PI) * 0.5;
      }
      return out;
    };
    const noSfL = makeRichTenorSaw();
    const noSfR = new Float32Array(noSfL);
    AbletonAudioFxEngine.applyTalkingVocoderToSlice(noSfL, noSfR, 0, len, sr, 'ah', {
      satb_part: 'tenor',
      singers_formant: 0.0,
      dynamics: 0.95,
      mix: 1.0,
      depth: 1.2,
    });

    const withSfL = makeRichTenorSaw();
    const withSfR = new Float32Array(withSfL);
    AbletonAudioFxEngine.applyTalkingVocoderToSlice(withSfL, withSfR, 0, len, sr, 'ah', {
      satb_part: 'tenor',
      singers_formant: 1.0,
      dynamics: 0.95,
      mix: 1.0,
      depth: 1.2,
    });
    const boostDb =
      computeBandEnergyDb(withSfL, sr, 2400, 3400, 4096, 2048) -
      computeBandEnergyDb(noSfL, sr, 2400, 3400, 4096, 2048);
    expect(boostDb).toBeGreaterThanOrEqual(4.0);

    const hiInL = makeSine(5500, len, sr, 0.5);
    const hiInR = new Float32Array(hiInL);
    const measurePureTractDb = (tractLpHz?: number): number => {
      const outL = new Float32Array(hiInL);
      const outR = new Float32Array(hiInR);
      AbletonAudioFxEngine.applyTalkingVocoderToSlice(outL, outR, 0, len, sr, 'ah', {
        satb_part: 'soprano',
        singers_formant: 0.85,
        mix: 1.0,
        ...(tractLpHz !== undefined ? { tract_lp_hz: tractLpHz } : {}),
      });
      const pureTractL = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        pureTractL[i] = outL[i] - 0.28 * hiInL[i];
      }
      return computeBandEnergyDb(pureTractL, sr, 4500, 6000, 4096, 2048);
    };
    const openTractDb = measurePureTractDb(16000);
    const defaultTractDb = measurePureTractDb();
    const clampedTractDb = measurePureTractDb(2000); // Must clamp to >= 6200 Hz floor
    expect(defaultTractDb).toBeGreaterThan(-50.0);
    expect(defaultTractDb - openTractDb).toBeGreaterThan(-2.5);
    expect(clampedTractDb - openTractDb).toBeGreaterThan(-3.0);
  });

  it('3.4 generates damped Harp sympathetic string resonance shimmer (> -42 dBFS) without blowup', () => {
    const sr = 48000;
    const totalFrames = Math.floor(0.55 * sr); // 10 ms pluck + 540 ms tail
    const pluckFrames = Math.floor(0.01 * sr);
    const buf = new Float32Array(totalFrames);
    for (let i = 0; i < pluckFrames; i++) {
      const env = Math.sin((Math.PI * i) / pluckFrames);
      buf[i] =
        (0.6 * Math.sin((2 * Math.PI * 440 * i) / sr) +
          0.3 * Math.sin((2 * Math.PI * 880 * i) / sr)) *
        env;
    }

    const state = createOrchestralDynamicsVoiceState(sr, 33);
    processOrchestralDynamicsBlock(
      state,
      buf,
      null,
      0,
      totalFrames,
      makeBaseConfig({
        family: 'harp',
        preset: 'harp',
        f0Hz: 440,
        harpResonance: 0.35,
        velocity: 0.8,
      }),
      { dynamics: 0.75, expression: 1.0, vibrato: 0 }
    );

    let peak = 0;
    for (let i = 0; i < totalFrames; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
      const a = Math.abs(buf[i]);
      if (a > peak) peak = a;
    }
    expect(peak).toBeLessThanOrEqual(1.5);

    const earlyTailRms = computeRms(buf, Math.floor(0.05 * sr), Math.floor(0.25 * sr));
    const lateTailRms = computeRms(buf, Math.floor(0.3 * sr), Math.floor(0.5 * sr));
    expect(toDb(earlyTailRms)).toBeGreaterThan(-42.0);
    expect(lateTailRms).toBeLessThan(earlyTailRms);
  });

  it('3.5 evaluates S-curve, exp/log hairpins and strict .niente (0.0 / -inf dB) expression decoupling', () => {
    for (const type of ['s_curve', 'exp_cresc', 'log_dim', 'niente_in', 'niente_out'] as const) {
      expect(evaluateDynamicCurve(0, 0.2, 0.9, type)).toBeCloseTo(0.2, 6);
      expect(evaluateDynamicCurve(1, 0.2, 0.9, type)).toBeCloseTo(0.9, 6);
    }
    expect(evaluateDynamicCurve(0.5, 0, 1, 'exp_cresc')).toBeLessThan(0.25);
    const u = 0.63;
    const inv = evaluateDynamicCurve(
      evaluateDynamicCurve(u, 0, 1, 'exp_cresc'),
      0,
      1,
      'log_dim'
    );
    expect(Math.abs(inv - u)).toBeLessThan(1e-6);
    expect(evaluateDynamicCurve(0.42, 0.1, 0.9, 's_curve', { seed: 777 })).toBe(
      evaluateDynamicCurve(0.42, 0.1, 0.9, 's_curve', { seed: 777 })
    );

    const sr = 48000;
    const len = 8192;
    const runExpr = (expr: number) => {
      const state = createOrchestralDynamicsVoiceState(sr, 7);
      const buf = makeSaw(330, len, sr, 0.5);
      processOrchestralDynamicsBlock(
        state,
        buf,
        null,
        0,
        len,
        makeBaseConfig({ family: 'strings', preset: 'violin', f0Hz: 330, velocity: 0.0 }),
        { dynamics: 0.6, expression: expr, vibrato: 0 }
      );
      return buf;
    };

    const bufZero = runExpr(0.0);
    let maxZero = 0;
    for (let i = 0; i < len; i++) {
      if (Math.abs(bufZero[i]) > maxZero) maxZero = Math.abs(bufZero[i]);
    }
    expect(maxZero).toBe(0.0);

    const bufQuarter = runExpr(0.25);
    const bufFull = runExpr(1.0);
    const cQuarter = computeHannSpectralCentroid(bufQuarter, sr, 4096, 3072);
    const cFull = computeHannSpectralCentroid(bufFull, sr, 4096, 3072);
    expect(Math.abs(cFull - cQuarter)).toBeLessThan(1.0);

    const actualGainDb = toDb(
      computeRms(bufFull, 3072, len) / Math.max(computeRms(bufQuarter, 3072, len), 1e-12)
    );
    const expectedGainDb = toDb(evaluateExpressionGain(1.0) / evaluateExpressionGain(0.25));
    expect(Math.abs(actualGainDb - expectedGainDb)).toBeLessThanOrEqual(0.2);
  });
});

describe('4. Performance Articulation Engine (Legato, RR, Auto-Divisi & Vibrato)', () => {
  const makeArticInput = (
    midi: number,
    startSec: number,
    durSec: number,
    opts?: {
      velocity?: number;
      physics?: Record<string, any>;
      isEnsembleSection?: boolean;
      trackName?: string;
    }
  ): ArticulationEventInput => {
    const vel = opts?.velocity ?? 90;
    return {
      event: {
        type: 'note',
        trackId: 'vln1',
        voiceId: 'v1',
        measureNumber: 1,
        pitch: { step: 'C', octave: 4, midi, frequency: 440 * Math.pow(2, (midi - 69) / 12) },
        duration: { numerator: 1, denominator: 4 },
        startTime: { numerator: 0, denominator: 1 },
        velocity: vel,
        physics: { velocity: vel, ...(opts?.physics ?? {}) },
      } as any,
      trackId: 'vln1',
      trackName: opts?.trackName ?? '16 First Violins',
      patch: 'violin',
      sfInstrument: 'violin',
      style: 'standard',
      startSec,
      durSec,
      midi,
      freq: 440 * Math.pow(2, (midi - 69) / 12),
      amp: vel / 127,
      pan: -0.3,
      normalizedVelocity: vel / 127,
      isEnsembleSection: opts?.isEnsembleSection ?? true,
    };
  };

  it('4.1 executes click-free hybrid legato overlap, velocity-scaled offset, same-pitch re-bow, portamento, and phase-matched overlays', () => {
    const offsetForVel = (v: number) => {
      const plans = planArticulationTimeline([
        makeArticInput(60, 0.0, 0.5, { velocity: v, physics: { articulation: 'legato' } }),
        makeArticInput(64, 0.5, 0.5, { velocity: v, physics: { articulation: 'legato' } }),
      ]);
      return plans[1];
    };
    const pPp = offsetForVel(30);
    const pMf = offsetForVel(80);
    const pFf = offsetForVel(120);
    expect(pPp.sampleOffsetSec).toBeGreaterThanOrEqual(0.045);
    expect(pPp.sampleOffsetSec).toBeLessThanOrEqual(0.11);
    expect(pPp.sampleOffsetSec).toBeGreaterThan(pMf.sampleOffsetSec);
    expect(pMf.sampleOffsetSec).toBeGreaterThan(pFf.sampleOffsetSec);
    expect(pMf.legatoInCrossfadeSec).toBeGreaterThanOrEqual(0.03);
    expect(pMf.legatoInCrossfadeSec).toBeLessThanOrEqual(0.065);

    const pairPlans = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, {
        velocity: 85,
        physics: { articulation: 'legato', vibrato: false, vibratoMode: 'non_vib' },
      }),
      makeArticInput(64, 0.5, 0.5, {
        velocity: 85,
        physics: { articulation: 'legato', vibrato: false, vibratoMode: 'non_vib' },
      }),
    ]);
    const sr = 48000;
    const engine = new PerformanceArticulationEngine(32);
    const sOut = engine.allocateVoice(pairPlans[0], 261.63, sr);
    const sIn = engine.allocateVoice(pairPlans[1], 329.63, sr);
    const xfadeSec = pairPlans[1].legatoInCrossfadeSec;
    const baseOut = pairPlans[0].combinedGainScalar;
    const baseIn = pairPlans[1].combinedGainScalar;

    const preFrames = Math.round((pairPlans[0].plannedDurSec - xfadeSec) * sr);
    let rem = preFrames;
    while (rem > 0) {
      const step = Math.min(128, rem);
      engine.evaluateBlock(sOut, step);
      rem -= step;
    }
    const xfadeFrames = Math.floor(xfadeSec * sr);
    for (let f = 0; f < xfadeFrames; f += 128) {
      const n = Math.min(128, xfadeFrames - f);
      const oA = { ...engine.evaluateBlock(sOut, n) };
      const oB = { ...engine.evaluateBlock(sIn, n) };
      const gA = oA.gainEnd / Math.max(baseOut, 1e-6);
      const gB = oB.gainEnd / Math.max(baseIn, 1e-6);
      expect(gA * gA + gB * gB).toBeGreaterThan(0.98);
      expect(gA * gA + gB * gB).toBeLessThan(1.02);
    }

    const rebowPlans = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, { physics: { articulation: 'legato' } }),
      makeArticInput(60, 0.5, 0.5, { physics: { articulation: 'legato' } }),
    ]);
    expect(rebowPlans[1].isSamePitchRebow).toBe(true);
    expect(rebowPlans[1].rebowDipGain).toBeGreaterThanOrEqual(0.5);
    expect(rebowPlans[1].rebowDipGain).toBeLessThanOrEqual(0.635);
    expect(rebowPlans[1].rrSlot).not.toBe(rebowPlans[0].rrSlot);

    const tremPlans = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.125, { physics: { articulation: 'legato', tremolo: true } }),
      makeArticInput(60, 0.125, 0.125, { physics: { articulation: 'legato', tremolo: true } }),
    ]);
    expect(tremPlans[1].isSamePitchRebow).toBe(false);

    const portSmall = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, { physics: { articulation: 'legato' } }),
      makeArticInput(62, 0.5, 0.5, { physics: { portamento: true, articulation: 'legato' } }),
    ]);
    const portOct = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, { physics: { articulation: 'legato' } }),
      makeArticInput(72, 0.5, 0.5, { physics: { portamento: true, articulation: 'legato' } }),
    ]);
    expect(portOct[1].portamentoGlideSec).toBeGreaterThan(portSmall[1].portamentoGlideSec);
    expect(portOct[1].portamentoStartSemitones).toBe(-12);

    const testWave = new Float32Array(512);
    for (let i = 0; i < 512; i++) testWave[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.7;
    const zcIdx = findPhaseMatchedStartSample(testWave, 140, 440, sr);
    expect(testWave[zcIdx - 1]).toBeLessThanOrEqual(0);
    expect(testWave[zcIdx]).toBeGreaterThan(0);

    const fpPlans = planArticulationTimeline([
      makeArticInput(69, 0.0, 1.0, { physics: { dynamicAccent: 'fp', accent: 'fp' } }),
    ]);
    expect(fpPlans[0].overlayKind).toBe(OverlayKind.FortePiano);
    expect(fpPlans[0].fpSustainFloor).toBeGreaterThanOrEqual(0.3);
    expect(fpPlans[0].fpSustainFloor).toBeLessThanOrEqual(0.42);
  });

  it('4.2 decorrelates repeated staccato notes via Neighbor-Borrowing RR with Pearson correlation < 0.85', async () => {
    const sr = 48000;
    const staccInputs = [0, 1, 2, 3].map((i) =>
      makeArticInput(60, i * 0.25, 0.14, {
        velocity: 96,
        physics: { articulation: 'stacc' },
        isEnsembleSection: false,
      })
    );
    const plans = planArticulationTimeline(staccInputs);
    expect(plans.map((p) => p.rrSemitoneOffset)).toEqual([0, 1, -1, 2]);
    expect(plans[0].rrFormantTiltDb).toBeCloseTo(0, 2);
    expect(plans[1].rrFormantTiltDb).toBeCloseTo(1.35, 2);
    expect(plans[2].rrFormantTiltDb).toBeCloseTo(-1.35, 2);
    expect(plans[3].rrFormantTiltDb).toBeCloseTo(2.7, 2);

    const edgePlans = planArticulationTimeline(
      [0, 1, 2, 3].map((i) =>
        makeArticInput(55, i * 0.25, 0.14, { physics: { articulation: 'stacc' } })
      )
    );
    for (const p of edgePlans) {
      expect(p.borrowedMidi).toBeGreaterThanOrEqual(55);
    }

    const sfz = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 32 }
    );
    const manifest = createBuiltinOrchestraManifest('violin', sr);
    sfz.registerManifest(manifest);
    await sfz.loadInstrumentZones('violin', new Set([59, 60, 61, 62]), { offlineOnly: true });

    const artic = new PerformanceArticulationEngine(16);
    const noteFrames = 4096;
    const renderedNotes: Float32Array[] = [];

    for (let i = 0; i < 4; i++) {
      const plan = plans[i];
      const outL = new Float32Array(noteFrames);
      const outR = new Float32Array(noteFrames);
      const slot = artic.allocateVoice(plan, 261.63, sr);
      const voiceIds = sfz.noteOn('violin', plan.borrowedMidi, 96, {
        cc1: 90,
        pitchShiftCents: 0, // Single pitch-shift applied via setVoicePitchRatio below (no double-shift)
        gainScale: plan.combinedGainScalar,
      });
      for (let pos = 0; pos < noteFrames; pos += 128) {
        const blkL = new Float32Array(128);
        const blkR = new Float32Array(128);
        const out = artic.evaluateBlock(slot, 128);
        for (const vid of voiceIds) sfz.setVoicePitchRatio(vid, out.pitchRatioEnd);
        sfz.renderBlock(blkL, blkR, 128, 90, 127);
        artic.processRrTiltBlock(slot, blkL, blkR, 0, 128);
        outL.set(blkL, pos);
        outR.set(blkR, pos);
      }
      sfz.allNotesOff();
      artic.releaseVoice(slot);
      renderedNotes.push(outL);
    }

    for (let i = 0; i < 4; i++) {
      const mag = computeMagnitudeSpectrum(renderedNotes[i], 4096, 0, true);
      const loBin = Math.floor((200 * 4096) / sr);
      const hiBin = Math.ceil((340 * 4096) / sr);
      let peakBin = loBin;
      let peakVal = -1;
      for (let b = loBin; b <= hiBin; b++) {
        if (mag[b] > peakVal) {
          peakVal = mag[b];
          peakBin = b;
        }
      }
      const peakHz = (peakBin * sr) / 4096;
      expect(Math.abs(peakHz - 261.63)).toBeLessThan(15.0);
    }

    for (let i = 0; i < 3; i++) {
      const r = Math.abs(computePearsonCorrelation(renderedNotes[i], renderedNotes[i + 1]));
      expect(r).toBeLessThan(0.85);
    }
  });

  it('4.3 scales Auto-Divisi 4-note ensemble chords within +-2 dB RMS of single-note level without misclassifying monophonic legato', async () => {
    const sr = 48000;
    const singlePlans = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.6, { velocity: 95, isEnsembleSection: true }),
    ]);
    expect(singlePlans[0].divisiCount).toBe(1);
    expect(singlePlans[0].divisiGainScalar).toBeCloseTo(1.0, 5);

    const chordMidis = [60, 64, 67, 71];
    const chordPlans = planArticulationTimeline(
      chordMidis.map((m) => makeArticInput(m, 0.0, 0.6, { velocity: 95, isEnsembleSection: true }))
    );
    expect(chordPlans.every((p) => p.divisiCount === 4)).toBe(true);
    expect(chordPlans.every((p) => Math.abs(p.divisiGainScalar - 0.5) < 1e-5)).toBe(true);
    expect(new Set(chordPlans.map((p) => p.divisiPanOffset)).size).toBe(4);
    expect(new Set(chordPlans.map((p) => p.divisiDetuneCents)).size).toBe(4);

    const monoLegato = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, { physics: { articulation: 'legato' }, isEnsembleSection: true }),
      makeArticInput(62, 0.46, 0.5, { physics: { articulation: 'legato' }, isEnsembleSection: true }),
    ]);
    expect(monoLegato[0].divisiCount).toBe(1);
    expect(monoLegato[1].divisiCount).toBe(1);

    const sfz = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 64 }
    );
    const manifest = createBuiltinOrchestraManifest('violin', sr);
    sfz.registerManifest(manifest);
    await sfz.loadInstrumentZones('violin', new Set(chordMidis), { offlineOnly: true });

    const renderSet = (plans: typeof chordPlans, midis: number[]) => {
      sfz.allNotesOff();
      for (let i = 0; i < plans.length; i++) {
        sfz.noteOn('violin', midis[i], 95, {
          cc1: 85,
          gainScale: plans[i].divisiGainScalar,
          panOffset: plans[i].divisiPanOffset,
          pitchShiftCents: plans[i].divisiDetuneCents,
        });
      }
      const frames = 16384;
      const outL = new Float32Array(frames);
      const outR = new Float32Array(frames);
      sfz.renderBlock(outL, outR, frames, 85, 127);
      const lRms = computeRms(outL, 4096, frames);
      const rRms = computeRms(outR, 4096, frames);
      return Math.sqrt(0.5 * (lRms * lRms + rRms * rRms));
    };

    const rms1 = renderSet(singlePlans, [60]);
    const rms4 = renderSet(chordPlans, chordMidis);
    const diffDb = toDb(rms4 / Math.max(rms1, 1e-12));
    expect(diffDb).toBeLessThanOrEqual(2.0);
    expect(diffDb).toBeGreaterThanOrEqual(-2.0);
  });

  it('4.4 delays coupled FM/AM/formant vibrato and completely bypasses modulation under .non_vib', () => {
    const sr = 48000;
    const engine = new PerformanceArticulationEngine(16);

    const vibPlans = planArticulationTimeline([
      makeArticInput(69, 0.0, 1.2, { velocity: 90, physics: { vibrato: true } }),
    ]);
    const nonVibPlans = planArticulationTimeline([
      makeArticInput(69, 0.0, 1.2, {
        velocity: 90,
        physics: { vibrato: false, vibratoMode: 'non_vib' },
      }),
    ]);

    expect(vibPlans[0].vibratoEnabled).toBe(true);
    expect(nonVibPlans[0].vibratoEnabled).toBe(false);

    const measureVibRange = (cc21: number) => {
      const slot = engine.allocateVoice(vibPlans[0], 440, sr);
      const delayFrames = Math.floor(vibPlans[0].vibratoDelaySec * sr);
      let preMaxDev = 0;
      let postMinP = Infinity;
      let postMaxP = -Infinity;
      let postMinF = Infinity;
      let postMaxF = -Infinity;
      for (let f = 0; f < Math.floor(1.1 * sr); f += 128) {
        const out = engine.evaluateBlock(slot, 128, cc21);
        if (f + 128 < delayFrames) {
          preMaxDev = Math.max(preMaxDev, Math.abs(out.pitchRatioEnd - vibPlans[0].combinedPitchRatio));
        } else if (f > Math.floor((vibPlans[0].vibratoDelaySec + vibPlans[0].vibratoRampSec) * sr)) {
          postMinP = Math.min(postMinP, out.pitchRatioEnd);
          postMaxP = Math.max(postMaxP, out.pitchRatioEnd);
          postMinF = Math.min(postMinF, out.formantScaleEnd);
          postMaxF = Math.max(postMaxF, out.formantScaleEnd);
        }
      }
      engine.releaseVoice(slot);
      return { preMaxDev, pitchSpan: postMaxP - postMinP, formantSpan: postMaxF - postMinF };
    };

    const lowCc = measureVibRange(0.2);
    const hiCc = measureVibRange(1.0);
    expect(lowCc.preMaxDev).toBeLessThan(1e-5);
    expect(hiCc.preMaxDev).toBeLessThan(1e-5);
    expect(hiCc.pitchSpan).toBeGreaterThan(lowCc.pitchSpan * 2.5);
    expect(hiCc.formantSpan).toBeGreaterThan(lowCc.formantSpan * 2.0);

    const nvSlot = engine.allocateVoice(nonVibPlans[0], 440, sr);
    const firstNv = { ...engine.evaluateBlock(nvSlot, 128, 1.0) };
    let nvMaxPitchDev = 0;
    let nvMaxFormantDev = 0;
    for (let f = 128; f < Math.floor(1.1 * sr); f += 128) {
      const out = engine.evaluateBlock(nvSlot, 128, 1.0);
      nvMaxPitchDev = Math.max(nvMaxPitchDev, Math.abs(out.pitchRatioEnd - firstNv.pitchRatioEnd));
      nvMaxFormantDev = Math.max(
        nvMaxFormantDev,
        Math.abs(out.formantScaleEnd - firstNv.formantScaleEnd)
      );
    }
    engine.releaseVoice(nvSlot);
    expect(nvMaxPitchDev).toBe(0);
    expect(nvMaxFormantDev).toBe(0);
  });

  it('4.5 prevents same-pitch legato re-bow Note 2 dropout and preloads cross-zone borrowedMidi across all 4 RR slots', () => {
    const sr = 48000;

    const rebowPlans = planArticulationTimeline([
      makeArticInput(60, 0.0, 0.5, { velocity: 96, physics: { articulation: 'legato' } }),
      makeArticInput(60, 0.5, 0.5, { velocity: 96, physics: { articulation: 'legato' } }),
    ]);
    expect(rebowPlans[1].isSamePitchRebow).toBe(true);

    const rebowCore = new OrchestralEngineCore({
      sampleRate: sr,
      maxVoices: 32,
      enableTrueStereoIr: false,
    });
    for (const plan of rebowPlans) {
      rebowCore.enqueueNoteOn({
        targetSample: Math.round(plan.plannedStartSec * sr),
        instrumentId: 'violin',
        trackSlot: 0,
        sectionId: 'violin_1',
        midiNote: 60,
        velocity: 96,
        durationSec: plan.plannedDurSec,
        family: 'strings',
        dynamicsD: 0.72,
        expressionE: 0.9,
        articulationPlan: plan,
      });
    }
    const rebowFrames = Math.ceil((1.05 * sr) / 128) * 128;
    const rebowL = new Float32Array(rebowFrames);
    const rebowR = new Float32Array(rebowFrames);
    const tmpL = new Float32Array(128);
    const tmpR = new Float32Array(128);
    for (let pos = 0; pos < rebowFrames; pos += 128) {
      rebowCore.renderBlock(tmpL, tmpR, 128);
      rebowL.set(tmpL, pos);
      rebowR.set(tmpR, pos);
    }
    const note1BodyRms = computeRms(rebowL, Math.floor(0.2 * sr), Math.floor(0.4 * sr));
    const note2BodyRms = computeRms(rebowL, Math.floor(0.75 * sr), Math.floor(0.95 * sr));
    expect(note1BodyRms).toBeGreaterThan(0.03);
    expect(note2BodyRms).toBeGreaterThan(0.03);
    expect(toDb(note2BodyRms / Math.max(note1BodyRms, 1e-12))).toBeGreaterThan(-6.0);

    const rrPlans = planArticulationTimeline(
      [0, 1, 2, 3].map((i) =>
        makeArticInput(60, i * 0.25, 0.14, {
          velocity: 96,
          physics: { articulation: 'stacc' },
          isEnsembleSection: false,
        })
      )
    );
    expect(rrPlans.map((p) => p.borrowedMidi)).toEqual([60, 61, 59, 62]);

    const rrCore = new OrchestralEngineCore({
      sampleRate: sr,
      maxVoices: 32,
      enableTrueStereoIr: false,
    });
    for (const plan of rrPlans) {
      rrCore.enqueueNoteOn({
        targetSample: Math.round(plan.plannedStartSec * sr),
        instrumentId: 'violin',
        trackSlot: 0,
        sectionId: 'violin_1',
        midiNote: 60,
        velocity: 96,
        durationSec: plan.plannedDurSec,
        family: 'strings',
        dynamicsD: 0.72,
        expressionE: 0.9,
        articulationPlan: plan,
      });
    }
    const rrFrames = Math.ceil((1.0 * sr) / 128) * 128;
    const rrL = new Float32Array(rrFrames);
    const rrR = new Float32Array(rrFrames);
    for (let pos = 0; pos < rrFrames; pos += 128) {
      rrCore.renderBlock(tmpL, tmpR, 128);
      rrL.set(tmpL, pos);
      rrR.set(tmpR, pos);
    }
    for (let i = 0; i < 4; i++) {
      const start = Math.floor((i * 0.25 + 0.02) * sr);
      const end = Math.floor((i * 0.25 + 0.12) * sr);
      expect(computeRms(rrL, start, end)).toBeGreaterThan(0.02);
    }
  });
});

describe('5. Concert Hall Stage, ISO 9613-1 Air Shelf, Blink Parity & OLA+FDN Continuity', () => {
  it('5.1 places all 28 orchestral sections accurately for American and European seating presets', () => {
    expect(ORCHESTRAL_SECTION_IDS.length).toBe(28);
    expect(normalizeSeatingPreset('german')).toBe('european');
    expect(normalizeSeatingPreset('european')).toBe('european');
    expect(normalizeSeatingPreset('american')).toBe('american');

    const amVln2 = getSectionStagePosition('violin_2', 'american');
    const amCb = getSectionStagePosition('contrabass', 'american');
    expect(amVln2.x).toBeLessThan(0);
    expect(amCb.x).toBeGreaterThan(0);

    const euVln2 = getSectionStagePosition('violin_2', 'european');
    const euCb = getSectionStagePosition('contrabass', 'european');
    expect(euVln2.x).toBeGreaterThan(0);
    expect(euCb.x).toBeLessThan(0);
    expect(euCb.y).toBeGreaterThan(5);

    for (const preset of ['american', 'european'] as const) {
      for (const sec of ORCHESTRAL_SECTION_IDS) {
        const p = getSectionStagePosition(sec, preset);
        expect(p.x).toBeGreaterThanOrEqual(-10);
        expect(p.x).toBeLessThanOrEqual(10);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(13);
        expect(p.z).toBeGreaterThanOrEqual(0);
        expect(p.z).toBeLessThanOrEqual(11);
      }
    }
  });

  it('5.2 computes 4-tap ISM early reflections with equal-power ITD/ILD and monotonic D/R send scaling', () => {
    const pos = getSectionStagePosition('violin_1', 'american');
    const ism = computeSectionIsmReflections(pos, 48000);
    expect(ism.primaryTaps).toHaveLength(4);
    expect(ism.allTaps).toHaveLength(5);

    for (const tap of ism.primaryTaps) {
      expect(tap.relativeDelaySec).toBeGreaterThan(0);
      expect(tap.distanceAtten).toBeGreaterThan(0);
      expect(tap.distanceAtten).toBeLessThan(1);
      expect(Math.hypot(tap.gainL, tap.gainR)).toBeCloseTo(tap.distanceAtten, 5);
      if (Math.abs(tap.imagePos.x) > 0.25) {
        expect(Math.sign(tap.itdSamples)).toBe(Math.sign(tap.imagePos.x));
      }
    }

    const distances = [3, 6, 10, 14];
    const scaled = distances.map((d) => computeDirectReverbScaling(d));
    for (let i = 1; i < scaled.length; i++) {
      expect(scaled[i].directGain).toBeLessThan(scaled[i - 1].directGain);
      expect(scaled[i].lateReverbSend).toBeGreaterThan(scaled[i - 1].lateReverbSend);
      expect(scaled[i].directToReverbDb).toBeLessThan(scaled[i - 1].directToReverbDb);
    }

    const matrix = new SpatialAudioMatrix();
    const buses = matrix.registerConcertHallBuses();
    expect(buses.stageErUri).toBe(CONCERT_HALL_BUS_URIS.STAGE_ER);
    expect(buses.lateFdnUri).toBe(CONCERT_HALL_BUS_URIS.HALL_LATE);
    expect(() => matrix.route(CONCERT_HALL_BUS_URIS.HALL_LATE, CONCERT_HALL_BUS_URIS.STAGE_ER)).toThrow(
      /E4001/
    );
  });

  it('5.3 matches ISO 9613-1 air absorption within <= +-0.30 dB at 4 kHz, 8 kHz, and 16 kHz across 1m..25m', () => {
    const sampleRates = [44100, 48000];
    const distances = [1, 5, 10, 15, 20, 25];
    const freqs = [4000, 8000, 16000];

    for (const sr of sampleRates) {
      for (const d of distances) {
        const coeffs = designIso9613AirShelfBiquad(d, sr, 20, 50);
        for (const f of freqs) {
          const targetDb = -computeIso9613AirAbsorptionDbPerMeter(f, 20, 50) * d;
          const actualDb = evaluateBiquadMagnitudeDb(coeffs, f, sr);
          expect(Math.abs(actualDb - targetDb)).toBeLessThanOrEqual(0.3);
        }
      }
    }
  });

  it('5.4 preserves W3C/Blink 4-channel True Stereo normalize=true (0.5x) vs normalize=false (1.0x) calibration parity', () => {
    const sr = 48000;
    const rawIr = synthesizeTrueStereoHallIr(sr, 0.04);
    const ch4 = [rawIr.hLL, rawIr.hLR, rawIr.hRL, rawIr.hRR];

    let sumSq4 = 0;
    for (const ch of ch4) {
      for (let i = 0; i < ch.length; i++) sumSq4 += ch[i] * ch[i];
    }
    const rms4 = Math.sqrt(sumSq4 / (4 * rawIr.length));
    const expected4 = 0.5 * (0.00125 / rms4) * (44100 / sr);
    const actual4 = computeBlinkConvolverScale(ch4, sr);
    expect(actual4).toBeCloseTo(expected4, 9);

    const ch2SameRms = [rawIr.hLL, rawIr.hLL];
    const scale2 = computeBlinkConvolverScale(ch2SameRms, sr);
    const scale4SameRms = computeBlinkConvolverScale([rawIr.hLL, rawIr.hLL, rawIr.hLL, rawIr.hLL], sr);
    expect(scale4SameRms / scale2).toBeCloseTo(0.5, 9);

    const calOff = calibrateTrueStereoIr(rawIr, { normalize: false });
    expect(calOff.blinkScale).toBe(1.0);
    expect(calOff.offlineIrScale).toBe(1.0);
    expect(calOff.realtimePostCompensationGain).toBe(1.0);

    const calOn = calibrateTrueStereoIr(rawIr, { normalize: true });
    const expectedCalBlink = computeBlinkConvolverScale([calOn.hLL, calOn.hLR, calOn.hRL, calOn.hRR], sr);
    expect(calOn.blinkScale).toBeCloseTo(expectedCalBlink, 9);
    expect(calOn.realtimePostCompensationGain).toBeCloseTo(1.0 / calOn.blinkScale, 9);

    const shortIrLen = 256;
    const shortIr = {
      hLL: rawIr.hLL.slice(0, shortIrLen),
      hLR: rawIr.hLR.slice(0, shortIrLen),
      hRL: rawIr.hRL.slice(0, shortIrLen),
      hRR: rawIr.hRR.slice(0, shortIrLen),
      sampleRate: sr,
      length: shortIrLen,
    };
    const sigLen = 512;
    const inL = new Float32Array(sigLen);
    const inR = new Float32Array(sigLen);
    for (let i = 0; i < sigLen; i++) {
      inL[i] = Math.sin(0.11 * i) * 0.5;
      inR[i] = Math.cos(0.17 * i) * 0.5;
    }

    const directL = new Float32Array(sigLen);
    const directR = new Float32Array(sigLen);
    for (let n = 0; n < sigLen; n++) {
      let sL = 0;
      let sR = 0;
      const kMax = Math.min(n, shortIrLen - 1);
      for (let k = 0; k <= kMax; k++) {
        sL += inL[n - k] * shortIr.hLL[k] + inR[n - k] * shortIr.hRL[k];
        sR += inL[n - k] * shortIr.hLR[k] + inR[n - k] * shortIr.hRR[k];
      }
      directL[n] = sL;
      directR[n] = sR;
    }

    const ola = new PartitionedOlaTrueStereoConvolver(128);
    ola.loadIr(shortIr, 1.0);
    const olaL = new Float32Array(sigLen);
    const olaR = new Float32Array(sigLen);
    ola.processBlock(inL, inR, olaL, olaR, sigLen, 0, 0);

    const errL = new Float32Array(sigLen);
    const errR = new Float32Array(sigLen);
    for (let i = 0; i < sigLen; i++) {
      errL[i] = directL[i] - olaL[i];
      errR[i] = directR[i] - olaR[i];
    }
    expect(computeRms(errL)).toBeLessThan(1e-4);
    expect(computeRms(errR)).toBeLessThan(1e-4);
  });

  it('5.5 guarantees bit-continuous OLA + stateful FDN streaming across chunk boundaries', () => {
    const sr = 48000;
    const ir = synthesizeTrueStereoHallIr(sr, 0.05);
    const len = 2048;
    const inL = new Float32Array(len);
    const inR = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      inL[i] = Math.sin((2 * Math.PI * 330 * i) / sr) * 0.4;
      inR[i] = Math.cos((2 * Math.PI * 440 * i) / sr) * 0.4;
    }

    const olaMono = new PartitionedOlaTrueStereoConvolver(128);
    const olaChunk = new PartitionedOlaTrueStereoConvolver(128);
    olaMono.loadIr(ir, 1.0);
    olaChunk.loadIr(ir, 1.0);

    const monoL = new Float32Array(len);
    const monoR = new Float32Array(len);
    olaMono.processBlock(inL, inR, monoL, monoR, len, 0, 0);

    const strmL = new Float32Array(len);
    const strmR = new Float32Array(len);
    for (let pos = 0; pos < len; pos += 128) {
      olaChunk.processBlock(inL, inR, strmL, strmR, 128, pos, pos);
    }
    let maxOlaDiff = 0;
    for (let i = 0; i < len; i++) {
      maxOlaDiff = Math.max(maxOlaDiff, Math.abs(monoL[i] - strmL[i]), Math.abs(monoR[i] - strmR[i]));
    }
    expect(maxOlaDiff).toBeLessThan(1e-5);

    const olaRef2000 = new PartitionedOlaTrueStereoConvolver(128);
    const olaSplit1000 = new PartitionedOlaTrueStereoConvolver(128);
    olaRef2000.loadIr(ir, 1.0);
    olaSplit1000.loadIr(ir, 1.0);
    const ref2000L = new Float32Array(2000);
    const ref2000R = new Float32Array(2000);
    const sp1000L = new Float32Array(2000);
    const sp1000R = new Float32Array(2000);
    olaRef2000.processBlock(inL, inR, ref2000L, ref2000R, 2000, 0, 0);
    olaSplit1000.processBlock(inL, inR, sp1000L, sp1000R, 1000, 0, 0);
    olaSplit1000.processBlock(inL, inR, sp1000L, sp1000R, 1000, 1000, 1000);
    let maxUnalignedDiff = 0;
    for (let i = 0; i < 2000; i++) {
      maxUnalignedDiff = Math.max(
        maxUnalignedDiff,
        Math.abs(ref2000L[i] - sp1000L[i]),
        Math.abs(ref2000R[i] - sp1000R[i])
      );
    }
    expect(maxUnalignedDiff).toBeLessThan(1e-5);

    const olaRef256 = new PartitionedOlaTrueStereoConvolver(128);
    const olaSubB = new PartitionedOlaTrueStereoConvolver(128);
    const olaInPlace = new PartitionedOlaTrueStereoConvolver(128);
    olaRef256.loadIr(ir, 1.0);
    olaSubB.loadIr(ir, 1.0);
    olaInPlace.loadIr(ir, 1.0);
    const ref256L = new Float32Array(256);
    const ref256R = new Float32Array(256);
    const subBL = new Float32Array(256);
    const subBR = new Float32Array(256);
    const ipL = inL.slice(0, 256);
    const ipR = inR.slice(0, 256);
    olaRef256.processBlock(inL, inR, ref256L, ref256R, 256, 0, 0);
    olaSubB.processBlock(inL, inR, subBL, subBR, 64, 0, 0);
    olaSubB.processBlock(inL, inR, subBL, subBR, 64, 64, 64);
    olaSubB.processBlock(inL, inR, subBL, subBR, 128, 128, 128);
    olaInPlace.processBlock(ipL, ipR, ipL, ipR, 64, 0, 0);
    olaInPlace.processBlock(ipL, ipR, ipL, ipR, 64, 64, 64);
    olaInPlace.processBlock(ipL, ipR, ipL, ipR, 128, 128, 128);
    let maxSubBDiff = 0;
    let maxInPlaceDiff = 0;
    for (let i = 0; i < 256; i++) {
      maxSubBDiff = Math.max(
        maxSubBDiff,
        Math.abs(ref256L[i] - subBL[i]),
        Math.abs(ref256R[i] - subBR[i])
      );
      maxInPlaceDiff = Math.max(
        maxInPlaceDiff,
        Math.abs(ref256L[i] - ipL[i]),
        Math.abs(ref256R[i] - ipR[i])
      );
    }
    expect(maxSubBDiff).toBeLessThan(1e-5);
    expect(maxInPlaceDiff).toBeLessThan(1e-5);

    const impL = new Float32Array(1024);
    const impR = new Float32Array(1024);
    for (let i = 0; i < 512; i++) {
      const env = Math.sin((Math.PI * i) / 512);
      impL[i] = Math.sin((2 * Math.PI * 330 * i) / sr) * 0.7 * env;
      impR[i] = Math.cos((2 * Math.PI * 330 * i) / sr) * 0.7 * env;
    }
    const fdn1 = new SignalsmithReverbFdnState(sr);
    const fdn2 = new SignalsmithReverbFdnState(sr);
    const fOut1L = new Float32Array(1024);
    const fOut1R = new Float32Array(1024);
    const fOut2L = new Float32Array(1024);
    const fOut2R = new Float32Array(1024);
    fdn1.processInto(impL, impR, fOut1L, fOut1R, 0, 1024, { decaySec: 3.4, mix: 1.0 });
    fdn2.processInto(impL, impR, fOut2L, fOut2R, 0, 512, { decaySec: 3.4, mix: 1.0 });
    fdn2.processInto(impL, impR, fOut2L, fOut2R, 512, 512, { decaySec: 3.4, mix: 1.0 });

    let maxFdnDiff = 0;
    for (let i = 0; i < 1024; i++) {
      maxFdnDiff = Math.max(maxFdnDiff, Math.abs(fOut1L[i] - fOut2L[i]), Math.abs(fOut1R[i] - fOut2R[i]));
    }
    expect(maxFdnDiff).toBeLessThan(1e-6);

    const fdnLong = new SignalsmithReverbFdnState(sr);
    const fdnShort = new SignalsmithReverbFdnState(sr);
    const burstLen = 19200; // 400 ms
    const burstL = new Float32Array(burstLen);
    const burstR = new Float32Array(burstLen);
    for (let i = 0; i < burstLen; i++) {
      burstL[i] = Math.sin((2 * Math.PI * 220 * i) / sr) * 0.9;
      burstR[i] = Math.cos((2 * Math.PI * 220 * i) / sr) * 0.9;
    }
    const burstOutL = new Float32Array(burstLen);
    const burstOutR = new Float32Array(burstLen);
    fdnLong.processInto(burstL, burstR, burstOutL, burstOutR, 0, burstLen, {
      decaySec: 3.4,
      dampHz: 14000,
      modDepth: 0.0,
      mix: 1.0,
    });
    fdnShort.processInto(burstL, burstR, burstOutL, burstOutR, 0, burstLen, {
      decaySec: 2.0,
      dampHz: 14000,
      modDepth: 0.0,
      mix: 1.0,
    });

    const zeroBlk = new Float32Array(4000);
    const tailLongL = new Float32Array(4000);
    const tailLongR = new Float32Array(4000);
    const tailShortL = new Float32Array(4000);
    const tailShortR = new Float32Array(4000);
    let rmsLongAt1s = 0;
    for (let step = 0; step < 30; step++) {
      fdnLong.processInto(zeroBlk, zeroBlk, tailLongL, tailLongR, 0, 4000, {
        decaySec: 3.4,
        dampHz: 14000,
        modDepth: 0.0,
        mix: 1.0,
      });
      fdnShort.processInto(zeroBlk, zeroBlk, tailShortL, tailShortR, 0, 4000, {
        decaySec: 2.0,
        dampHz: 14000,
        modDepth: 0.0,
        mix: 1.0,
      });
      if (step === 11) rmsLongAt1s = computeRms(tailLongL);
    }
    const dbLong25 = toDb(computeRms(tailLongL));
    const dbShort25 = toDb(computeRms(tailShortL));
    const drop1to25Db = dbLong25 - toDb(rmsLongAt1s);
    expect(dbLong25).toBeGreaterThan(-60.0);
    expect(dbLong25 - dbShort25).toBeGreaterThan(18.0);
    expect(drop1to25Db).toBeGreaterThan(-32.0);

    const hallA = new ConcertHallStageProcessor({ sampleRate: sr, irDurationSec: 0.05 });
    const hallB = new ConcertHallStageProcessor({ sampleRate: sr, irDurationSec: 0.05 });
    const hAL = new Float32Array(inL);
    const hAR = new Float32Array(inR);
    const hBL = new Float32Array(inL);
    const hBR = new Float32Array(inR);
    for (let p = 0; p < len; p += 128) hallA.processChunk(hAL, hAR, p, 128);
    for (let p = 0; p < len; p += 512) hallB.processChunk(hBL, hBR, p, 512);
    let maxHallDiff = 0;
    for (let i = 0; i < len; i++) {
      maxHallDiff = Math.max(maxHallDiff, Math.abs(hAL[i] - hBL[i]), Math.abs(hAR[i] - hBR[i]));
    }
    expect(maxHallDiff).toBeLessThan(1e-5);

    const ringL = new Float32Array(2048);
    const ringR = new Float32Array(2048);
    hallA.flushTail(ringL, ringR, 0, 2048);
    expect(computeRms(ringL)).toBeGreaterThan(1e-4);
  });
});

describe('6. OrchestralEngineCore 128-Frame Benchmark, Zero-Alloc Discipline & RT-vs-Offline Parity', () => {
  const triggerSustainedVoices = (core: OrchestralEngineCore, count: number): void => {
    const specs: Array<{
      inst: string;
      sec: any;
      fam: CoreNoteOnCommand['family'];
      baseMidi: number;
    }> = [
      { inst: 'violin', sec: 'violin_1', fam: 'strings', baseMidi: 64 },
      { inst: 'cello', sec: 'cello', fam: 'strings', baseMidi: 48 },
      { inst: 'french_horn', sec: 'french_horn', fam: 'brass', baseMidi: 53 },
      { inst: 'trumpet', sec: 'trumpet', fam: 'brass', baseMidi: 67 },
      { inst: 'flute', sec: 'flute', fam: 'woodwinds', baseMidi: 72 },
      { inst: 'oboe', sec: 'oboe', fam: 'woodwinds', baseMidi: 69 },
    ];
    for (const s of specs) {
      core.ensureBuiltinInstrument(s.inst, [s.baseMidi, s.baseMidi + 2, s.baseMidi + 4, s.baseMidi + 7]);
    }
    for (let i = 0; i < count; i++) {
      const s = specs[i % specs.length];
      const note = s.baseMidi + ((i % 4) === 3 ? 7 : (i % 4) * 2);
      core.triggerNoteOnImmediate({
        instrumentId: s.inst,
        trackSlot: i % specs.length,
        sectionId: s.sec,
        midiNote: note,
        velocity: 108,
        durationSec: 12.0, // Long sustain so all voices stay active past warmup + benchmark!
        family: s.fam,
        dynamicsD: 0.85,
        expressionE: 0.95,
      });
    }
  };

  it('6.1 renders 64 simultaneous active orchestral voices in < 1.33 ms per 128-frame quantum at 48 kHz', () => {
    const core = new OrchestralEngineCore({ sampleRate: 48000, maxVoices: 96 });
    triggerSustainedVoices(core, 64);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    for (let w = 0; w < 64; w++) {
      core.renderBlock(outL, outR, 128);
    }
    expect(core.getActiveVoiceCount()).toBeGreaterThanOrEqual(64);

    const numWindows = 32;
    const quantaPerWindow = 16;
    const perQuantumMs = new Float64Array(numWindows);
    let accumEnergy = 0;

    for (let w = 0; w < numWindows; w++) {
      const t0 = performance.now();
      for (let q = 0; q < quantaPerWindow; q++) {
        core.renderBlock(outL, outR, 128);
      }
      const dt = performance.now() - t0;
      perQuantumMs[w] = dt / quantaPerWindow;
      accumEnergy += computeRms(outL);
    }

    expect(core.getActiveVoiceCount()).toBeGreaterThanOrEqual(64);
    expect(accumEnergy / numWindows).toBeGreaterThan(0.001);
    for (let i = 0; i < 128; i++) {
      expect(Number.isFinite(outL[i])).toBe(true);
      expect(Number.isFinite(outR[i])).toBe(true);
    }

    const sorted = Array.from(perQuantumMs).sort((a, b) => a - b);
    const p50Ms = sorted[Math.floor(sorted.length * 0.5)];
    const trim = Math.max(1, Math.floor(sorted.length * 0.1));
    let trimmedSum = 0;
    for (let i = trim; i < sorted.length - trim; i++) trimmedSum += sorted[i];
    const trimmedMeanMs = trimmedSum / (sorted.length - 2 * trim);

    expect(p50Ms).toBeLessThan(1.33);
    expect(trimmedMeanMs).toBeLessThan(1.33);
  });

  it('6.2 performs zero typed-array, slice, or string allocations inside renderBlock and warm enqueueFlatCommandBatch', () => {
    const core = new OrchestralEngineCore({ sampleRate: 48000, maxVoices: 96, realtimeThread: true });
    triggerSustainedVoices(core, 32);

    const vlnIdx = core.getOrRegisterInstrumentIndex('violin');
    const vlnSecIdx = getSectionIndex('violin_1');
    const flatCmdBuf = new Float64Array(ORCHESTRA_CMD_STRIDE);
    const flatFlags = packCommandFlags(FAMILY_CODE.strings, 0, 0, 0, false, 0, 0, false);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let w = 0; w < 64; w++) core.renderBlock(outL, outR, 128);
    expect(core.getActiveVoiceCount()).toBeGreaterThanOrEqual(32);

    const OrigF32 = globalThis.Float32Array;
    const OrigF64 = globalThis.Float64Array;
    const OrigI16 = globalThis.Int16Array;
    const OrigI32 = globalThis.Int32Array;
    const origSlice = OrigF32.prototype.slice;
    const origStrTrim = String.prototype.trim;
    const origStrLower = String.prototype.toLowerCase;
    const origStrReplace = String.prototype.replace;

    let typedArrayAllocCount = 0;
    let sliceCallCount = 0;
    let stringAllocOpCount = 0;

    const wrapCtor = <T extends Function>(Ctor: T): T =>
      new Proxy(Ctor, {
        construct(target, args, newTarget) {
          typedArrayAllocCount++;
          return Reflect.construct(target, args, newTarget);
        },
      });

    try {
      (globalThis as any).Float32Array = wrapCtor(OrigF32);
      (globalThis as any).Float64Array = wrapCtor(OrigF64);
      (globalThis as any).Int16Array = wrapCtor(OrigI16);
      (globalThis as any).Int32Array = wrapCtor(OrigI32);
      OrigF32.prototype.slice = function (this: Float32Array, ...args: any[]) {
        sliceCallCount++;
        return origSlice.apply(this, args as any);
      };
      String.prototype.trim = function (this: string) {
        stringAllocOpCount++;
        return origStrTrim.call(this);
      };
      String.prototype.toLowerCase = function (this: string) {
        stringAllocOpCount++;
        return origStrLower.call(this);
      };
      String.prototype.replace = function (this: string, ...args: any[]) {
        stringAllocOpCount++;
        return origStrReplace.apply(this, args as any);
      };

      const baseSample = core.getStats().currentSample;
      for (let b = 0; b < 128; b++) {
        if ((b & 7) === 0) {
          encodeNoteOnToFlatBuffer(
            flatCmdBuf,
            0,
            baseSample + b * 128,
            0,
            vlnSecIdx,
            vlnIdx,
            64 + ((b >> 3) % 3) * 2,
            96,
            0.25,
            flatFlags,
            0.78,
            0.78,
            0.9,
            0.9,
            0.5,
            0.0,
            1.0,
            null
          );
          core.enqueueFlatCommandBatch(flatCmdBuf, 1, 0, null);
        }
        core.renderBlock(outL, outR, 128);
      }
      expect(core.getActiveVoiceCount()).toBeGreaterThanOrEqual(32);
      expect(core.getStats().zoneMissCount).toBe(0);
      expect(typedArrayAllocCount).toBe(0);
      expect(sliceCallCount).toBe(0);
      expect(stringAllocOpCount).toBe(0);
    } finally {
      globalThis.Float32Array = OrigF32;
      globalThis.Float64Array = OrigF64;
      globalThis.Int16Array = OrigI16;
      globalThis.Int32Array = OrigI32;
      OrigF32.prototype.slice = origSlice;
      String.prototype.trim = origStrTrim;
      String.prototype.toLowerCase = origStrLower;
      String.prototype.replace = origStrReplace;
    }

    for (let b = 0; b < 64; b++) {
      core.renderBlock(outL, outR, 128);
    }
    if (typeof process !== 'undefined' && typeof process.memoryUsage === 'function') {
      const heapBefore = process.memoryUsage().heapUsed;
      for (let b = 0; b < 128; b++) {
        core.renderBlock(outL, outR, 128);
      }
      const heapDelta = process.memoryUsage().heapUsed - heapBefore;
      expect(heapDelta).toBeLessThan(1024 * 1024);
    }
  });

  it('6.3 achieves > 0.99 RMS and spectral correlation between production flatCommands (useAbsoluteFrame) TenutoProcessor and offline OrchestralEngineCore', async () => {
    const origAwp = (globalThis as any).AudioWorkletProcessor;
    const origReg = (globalThis as any).registerProcessor;
    const origSr = (globalThis as any).sampleRate;
    const origCurrentFrame = (globalThis as any).currentFrame;

    let registeredCtor: any = null;
    try {
      const EPOCH_FRAME = 48000; // Non-zero WebAudio currentFrame to verify B4 absolute-frame epoch alignment
      (globalThis as any).sampleRate = 48000;
      (globalThis as any).currentFrame = EPOCH_FRAME;
      (globalThis as any).AudioWorkletProcessor = class MockAudioWorkletProcessor {
        port = {
          onmessage: null as ((ev: any) => void) | null,
          postMessage: vi.fn(),
        };
      };
      (globalThis as any).registerProcessor = (name: string, ctor: any) => {
        if (name === 'TenutoProcessor') registeredCtor = ctor;
      };

      const mod = await import('../src/audio/TenutoProcessor');
      const ProcessorCtor = registeredCtor ?? mod.TenutoProcessor;
      const proc = new ProcessorCtor();

      proc.port.onmessage({
        data: {
          type: ORCHESTRA_MSG_TYPES.INIT,
          sampleRate: 48000,
          maxVoices: 64,
          seatingPreset: 'european',
          enableTrueStereoIr: true,
        },
      });
      proc.port.onmessage({
        data: {
          type: ORCHESTRA_MSG_TYPES.ZONE,
          requestId: 1,
          instrumentId: 'violin',
          midiNotes: [64, 67, 71, 76],
        },
      });
      expect(
        proc.port.postMessage.mock.calls.some(
          (call: any[]) => call[0]?.type === ORCHESTRA_MSG_TYPES.ZONE_READY && call[0]?.requestId === 1
        )
      ).toBe(true);

      proc.port.onmessage({
        data: {
          type: ORCHESTRA_MSG_TYPES.RESET,
          clearZones: false,
        },
      });

      const offlineCore = new OrchestralEngineCore({
        sampleRate: 48000,
        maxVoices: 64,
        seatingPreset: 'european',
        enableTrueStereoIr: true,
      });
      const vlnInstIdx = offlineCore.ensureBuiltinInstrument('violin', [64, 67, 71, 76]);
      const vlnSecIdx = getSectionIndex('violin_1');
      const flags = packCommandFlags(FAMILY_CODE.strings, 0, 0, 0, false, 0, 0, false);

      const midis = [64, 67, 71, 76];
      const flatCommands = new Float64Array(midis.length * ORCHESTRA_CMD_STRIDE);
      const cmds: CoreNoteOnCommand[] = midis.map((midi, i) => {
        const relSample = i * 1024;
        encodeNoteOnToFlatBuffer(
          flatCommands,
          i,
          EPOCH_FRAME + relSample,
          0,
          vlnSecIdx,
          vlnInstIdx,
          midi,
          96,
          0.4,
          flags,
          0.72,
          0.72,
          0.9,
          0.9,
          0.5,
          0.0,
          1.0,
          null
        );
        return {
          targetSample: relSample,
          instrumentId: 'violin',
          trackSlot: 0,
          sectionId: 'violin_1',
          midiNote: midi,
          velocity: 96,
          durationSec: 0.4,
          family: 'strings',
          dynamicsD: 0.72,
          expressionE: 0.9,
        };
      });

      proc.port.onmessage({
        data: {
          type: ORCHESTRA_MSG_TYPES.CMD,
          flatCommands,
          count: midis.length,
          useAbsoluteFrame: true,
          requestStats: true,
        },
      });
      for (const c of cmds) offlineCore.enqueueNoteOn(c);

      const numQuanta = 192; // 0.512s @ 48 kHz
      const totalFrames = numQuanta * 128;
      const rtL = new Float32Array(totalFrames);
      const rtR = new Float32Array(totalFrames);
      const offL = new Float32Array(totalFrames);
      const offR = new Float32Array(totalFrames);

      const blkRtL = new Float32Array(128);
      const blkRtR = new Float32Array(128);
      const blkOffL = new Float32Array(128);
      const blkOffR = new Float32Array(128);

      for (let q = 0; q < numQuanta; q++) {
        blkRtL.fill(0);
        blkRtR.fill(0);
        proc.process([], [[blkRtL, blkRtR]], {});
        rtL.set(blkRtL, q * 128);
        rtR.set(blkRtR, q * 128);

        offlineCore.renderBlock(blkOffL, blkOffR, 128);
        offL.set(blkOffL, q * 128);
        offR.set(blkOffR, q * 128);
      }

      const rmsRt = computeRms(rtL);
      const rmsOff = computeRms(offL);
      expect(rmsRt).toBeGreaterThan(0.01);
      expect(Math.abs(toDb(rmsRt / Math.max(rmsOff, 1e-12)))).toBeLessThanOrEqual(0.1);

      const magRt = computeMagnitudeSpectrum(rtL, 4096, 4096, true);
      const magOff = computeMagnitudeSpectrum(offL, 4096, 4096, true);
      expect(computePearsonCorrelation(magRt, magOff)).toBeGreaterThan(0.99);
      expect(computePearsonCorrelation(rtL, offL)).toBeGreaterThan(0.99);

      const statsCall = [...proc.port.postMessage.mock.calls]
        .reverse()
        .find((call: any[]) => call[0]?.type === ORCHESTRA_MSG_TYPES.STATS);
      expect(statsCall?.[0]?.stats?.zoneMissCount).toBe(0);
    } finally {
      (globalThis as any).AudioWorkletProcessor = origAwp;
      (globalThis as any).registerProcessor = origReg;
      (globalThis as any).sampleRate = origSr;
      if (origCurrentFrame === undefined) delete (globalThis as any).currentFrame;
      else (globalThis as any).currentFrame = origCurrentFrame;
    }
  });

  it('6.4 enforces RT flat ORCHESTRA_CMD divisi + .fp parity (< 0.5 dB), collision-free >64-char OPFS keys, ampeg_hold, and SFZ unknown-opcode parsing', async () => {
    const sr = 48000;

    const makeCoreArticInput = (
      midi: number,
      durSec: number,
      velocity: number,
      isEnsembleSection: boolean,
      physics?: Record<string, any>
    ): ArticulationEventInput => ({
      event: {
        type: 'note',
        trackId: 'vln1',
        voiceId: 'v1',
        measureNumber: 1,
        pitch: { step: 'C', octave: 4, midi, frequency: 440 * Math.pow(2, (midi - 69) / 12) },
        duration: { numerator: 1, denominator: 4 },
        startTime: { numerator: 0, denominator: 1 },
        velocity,
        physics: { velocity, ...(physics ?? {}) },
      } as any,
      trackId: 'vln1',
      trackName: isEnsembleSection ? '16 First Violins' : 'Solo Violin',
      patch: 'violin',
      sfInstrument: 'violin',
      style: 'standard',
      startSec: 0,
      durSec,
      midi,
      freq: 440 * Math.pow(2, (midi - 69) / 12),
      amp: velocity / 127,
      pan: 0,
      normalizedVelocity: velocity / 127,
      isEnsembleSection,
    });

    const renderParityCase = (
      inputs: ArticulationEventInput[],
      totalSec: number,
      curveCode: number = CURVE_CODE.linear,
      curveType: CoreNoteOnCommand['curveType'] = 'linear'
    ) => {
      const plans = planArticulationTimeline(inputs);
      const offCore = new OrchestralEngineCore({
        sampleRate: sr,
        maxVoices: 32,
        enableTrueStereoIr: false,
      });
      const rtCore = new OrchestralEngineCore({
        sampleRate: sr,
        maxVoices: 32,
        enableTrueStereoIr: false,
      });
      const vlnIdx = rtCore.getOrRegisterInstrumentIndex('violin');
      const secIdx = getSectionIndex('violin_1');
      const flags = packCommandFlags(FAMILY_CODE.strings, 0, 0, 0, false, 0, curveCode, false);
      const flatBuf = new Float64Array(plans.length * ORCHESTRA_CMD_STRIDE);

      for (let i = 0; i < plans.length; i++) {
        const plan = plans[i];
        const inp = inputs[i];
        const vel = Math.round(inp.normalizedVelocity * 127);
        const targetSample = Math.round(plan.plannedStartSec * sr);
        offCore.enqueueNoteOn({
          targetSample,
          instrumentId: 'violin',
          trackSlot: 0,
          sectionId: 'violin_1',
          midiNote: inp.midi,
          velocity: vel,
          durationSec: plan.plannedDurSec,
          family: 'strings',
          dynamicsD: 0.78,
          expressionE: 0.92,
          curveType,
          articulationPlan: plan,
        });
        encodeNoteOnToFlatBuffer(
          flatBuf,
          i,
          targetSample,
          0,
          secIdx,
          vlnIdx,
          inp.midi,
          vel,
          plan.plannedDurSec,
          flags,
          0.78,
          0.78,
          0.92,
          0.92,
          0.5,
          0.0,
          1.0,
          plan
        );
      }
      rtCore.enqueueFlatCommandBatch(flatBuf, plans.length);

      const frames = Math.ceil((totalSec * sr) / 128) * 128;
      const offL = new Float32Array(frames);
      const offR = new Float32Array(frames);
      const rtL = new Float32Array(frames);
      const rtR = new Float32Array(frames);
      const bL = new Float32Array(128);
      const bR = new Float32Array(128);
      for (let pos = 0; pos < frames; pos += 128) {
        offCore.renderBlock(bL, bR, 128);
        offL.set(bL, pos);
        offR.set(bR, pos);
        rtCore.renderBlock(bL, bR, 128);
        rtL.set(bL, pos);
        rtR.set(bR, pos);
      }
      return { offL, offR, rtL, rtR };
    };

    const makeStereoRms = (l: Float32Array, r: Float32Array, s: number, e: number) => {
      const rl = computeRms(l, s, e);
      const rr = computeRms(r, s, e);
      return Math.sqrt(0.5 * (rl * rl + rr * rr));
    };

    const div1 = renderParityCase([makeCoreArticInput(60, 0.35, 96, true)], 0.35);
    const div4 = renderParityCase(
      [60, 64, 67, 71].map((m) => makeCoreArticInput(m, 0.35, 96, true)),
      0.35
    );
    const rmsOff1 = makeStereoRms(div1.offL, div1.offR, 4096, 14336);
    const rmsRt1 = makeStereoRms(div1.rtL, div1.rtR, 4096, 14336);
    const rmsOff4 = makeStereoRms(div4.offL, div4.offR, 4096, 14336);
    const rmsRt4 = makeStereoRms(div4.rtL, div4.rtR, 4096, 14336);
    expect(rmsRt4).toBeGreaterThan(0.02);
    expect(Math.abs(toDb(rmsRt4 / Math.max(rmsRt1, 1e-12)))).toBeLessThanOrEqual(2.0);
    expect(Math.abs(toDb(rmsRt4 / Math.max(rmsOff4, 1e-12)))).toBeLessThan(0.5);
    expect(Math.abs(toDb(rmsRt1 / Math.max(rmsOff1, 1e-12)))).toBeLessThan(0.5);

    const fpRes = renderParityCase(
      [makeCoreArticInput(64, 0.55, 112, false, { dynamicAccent: 'fp' })],
      0.5,
      CURVE_CODE.fp,
      'fp'
    );
    const fpRtAtk = makeStereoRms(fpRes.rtL, fpRes.rtR, 0, Math.floor(0.06 * sr));
    const fpRtSus = makeStereoRms(fpRes.rtL, fpRes.rtR, Math.floor(0.25 * sr), Math.floor(0.45 * sr));
    const fpOffSus = makeStereoRms(fpRes.offL, fpRes.offR, Math.floor(0.25 * sr), Math.floor(0.45 * sr));
    expect(toDb(fpRtSus / Math.max(fpRtAtk, 1e-12))).toBeLessThanOrEqual(-5.0);
    expect(Math.abs(toDb(fpRtSus / Math.max(fpOffSus, 1e-12)))).toBeLessThan(0.5);

    const origStorageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');
    try {
      const files = new Map<string, Uint8Array>();
      const mockDir: any = {
        getDirectoryHandle: async () => mockDir,
        getFileHandle: async (name: string, opts?: { create?: boolean }) => {
          if (!files.has(name)) {
            if (!opts?.create) throw new Error(`NotFoundError: ${name}`);
            files.set(name, new Uint8Array(0));
          }
          return {
            createWritable: async () => {
              let written = new Uint8Array(0);
              return {
                write: async (data: any) => {
                  if (typeof data === 'string') {
                    written = new TextEncoder().encode(data);
                  } else if (data instanceof ArrayBuffer) {
                    written = new Uint8Array(data.slice(0));
                  } else if (ArrayBuffer.isView(data)) {
                    written = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
                  }
                },
                close: async () => {
                  files.set(name, written);
                },
              };
            },
            getFile: async () => ({
              text: async () => new TextDecoder().decode(files.get(name) ?? new Uint8Array(0)),
              arrayBuffer: async () => {
                const u = files.get(name) ?? new Uint8Array(0);
                return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
              },
            }),
          };
        },
        removeEntry: async (name: string) => {
          files.delete(name);
        },
        keys: async function* () {
          for (const k of files.keys()) yield k;
        },
      };
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => mockDir },
      });

      const cache1 = new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false });
      expect(await cache1.init()).toBe('opfs');

      const longPrefix = 'symphonic_orchestra_violin_section_sustained_legato_velocity_layer_ff';
      const longKeyA = buildSampleCacheKey('1.0.0', 'violin_long', `${longPrefix}_midi60_rr1`, 'sha_a');
      const longKeyB = buildSampleCacheKey('1.0.0', 'violin_long', `${longPrefix}_midi60_rr2`, 'sha_b');
      expect(longKeyA.length).toBeGreaterThan(64);
      expect(longKeyB.length).toBeGreaterThan(64);

      const makeConstSample = (val: number): CompactInt16Sample => {
        const pcm = new Int16Array(64).fill(val);
        return {
          sampleRate: sr,
          channels: 1,
          frameCount: 64,
          left: pcm,
          right: null,
          loopStart: 0,
          loopEnd: 64,
          preSkipTrimmed: true,
          dithered: false,
          isProcedural: true,
          byteLength: pcm.byteLength,
        };
      };
      await cache1.put(longKeyA, makeConstSample(11111), 'sha_a');
      await cache1.put(longKeyB, makeConstSample(22222), 'sha_b');
      const ts5pNames = Array.from(files.keys()).filter((k) => k.endsWith('.ts5p'));
      expect(ts5pNames.length).toBe(2);
      cache1.dispose();

      const cache2 = new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false });
      expect(await cache2.init()).toBe('opfs');
      const gotA = await cache2.get(longKeyA, 'sha_a');
      const gotB = await cache2.get(longKeyB, 'sha_b');
      expect(gotA?.left[0]).toBe(11111);
      expect(gotB?.left[0]).toBe(22222);

      await cache2.delete(longKeyA);
      expect(await cache2.get(longKeyA, 'sha_a')).toBeNull();
      expect((await cache2.get(longKeyB, 'sha_b'))?.left[0]).toBe(22222);
      cache2.dispose();
    } finally {
      if (origStorageDesc) Object.defineProperty(navigator, 'storage', origStorageDesc);
      else delete (navigator as any).storage;
    }

    const holdPcm = new Int16Array(256).fill(16384);
    const holdReg = createDefaultSfzRegion({
      id: 'hold_test_r1',
      sample: 'procedural://hold_test/r1',
      lokey: 60,
      hikey: 60,
      pitch_keycenter: 60,
      ampeg_attack: 10 / sr,
      ampeg_hold: 20 / sr,
      ampeg_decay: 0,
      ampeg_sustain: 50,
      ampeg_release: 0.05,
      loop_mode: 'loop_continuous',
      loop_start: 0,
      loop_end: 256,
      channels: 1,
      sampleRate: sr,
    });
    const holdEngine = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 8 }
    );
    holdEngine.registerManifest({
      schemaVersion: '1.0.0',
      packVersion: '1.0.0',
      instrumentId: 'hold_test',
      displayName: 'Hold Test',
      family: 'strings',
      isSustaining: true,
      isEnsembleSection: false,
      defaultSampleRate: sr,
      articulations: {},
      sha256: '0000000000000000',
      attribution: {
        library: 'Tenuto-Procedural',
        license: 'CC0-1.0',
        author: 'Tenuto',
        sourceUrl: 'local://test',
        attributionText: 'Test',
      },
      regions: [holdReg],
    });
    holdEngine.registerZoneDirect('hold_test', 'hold_test_r1', {
      sampleRate: sr,
      channels: 1,
      frameCount: 256,
      left: holdPcm,
      right: null,
      loopStart: 0,
      loopEnd: 256,
      preSkipTrimmed: true,
      dithered: false,
      isProcedural: true,
      byteLength: holdPcm.byteLength,
    });
    holdEngine.noteOn('hold_test', 60, 127, { cc1: 127 });
    const holdOutL = new Float32Array(64);
    const holdOutR = new Float32Array(64);
    holdEngine.renderBlock(holdOutL, holdOutR, 64, 127, 127);
    const peakHold = holdOutL[15];
    expect(peakHold).toBeGreaterThan(0.2);
    expect(holdOutL[5] / peakHold).toBeGreaterThan(0.4);
    expect(holdOutL[5] / peakHold).toBeLessThan(0.65);
    expect(holdOutL[12] / peakHold).toBeGreaterThan(0.95);
    expect(holdOutL[28] / peakHold).toBeGreaterThan(0.95);
    expect(holdOutL[35] / peakHold).toBeGreaterThan(0.45);
    expect(holdOutL[35] / peakHold).toBeLessThan(0.55);

    const packMod: any = await import('../scripts/build_orchestra_pack.mjs' as string);
    const sfzText = [
      '<region>',
      'lokey=60 hikey=61 lorand=0.0 hirand=0.5 lovel=1 hivel=80 fil_type=lpf_2p cutoff=4200 volume=-3 amp_velcurve_1=0.25 sample=Strings/My Violin C4.wav eq1_freq=800',
    ].join('\n');
    const parsed = packMod.parseSfzText(sfzText, { instrumentId: 'vln_test', sampleRate: sr });
    expect(parsed.regions.length).toBe(1);
    expect(parsed.regions[0].lokey).toBe(60);
    expect(parsed.regions[0].hikey).toBe(61);
    expect(parsed.regions[0].hivel).toBe(80);
    expect(parsed.regions[0].volume).toBe(-3);
    expect(parsed.regions[0].sample).toBe('Strings/My Violin C4.wav');
  });
});

describe('7. Synthetic 1,042-Measure, 15-Track (~35,000-Event) Symphony No. 1 Stress Test', () => {
  let symphonyLf = '';
  let symphonyCrlf = '';
  let symphonyScore: CompiledScore;
  let compileDurationMs = 0;

  beforeAll(() => {
    symphonyLf = generateSyntheticSymphonyScore(1042, false);
    symphonyCrlf = generateSyntheticSymphonyScore(1042, true);
    const parser = new DocumentParser();
    const t0 = performance.now();
    symphonyScore = parser.compile(symphonyLf);
    compileDurationMs = performance.now() - t0;
  });

  it('7.1 compiles 1,042-measure 15-track (~35,000-event) Symphony with zero multi-bar macro collision and O(S+L+E) CRLF-exact attachSourceLocations', () => {
    expect(symphonyScore.defs).toHaveLength(15);
    expect(symphonyScore.events.length).toBeGreaterThanOrEqual(32000);
    expect(compileDurationMs).toBeLessThan(2500);

    const m29Events = symphonyScore.events.filter((ev) => ev.measureNumber === 29);
    expect(m29Events.length).toBeGreaterThan(0);
    for (const ev of m29Events) {
      const startWhole = ev.startTime.numerator / ev.startTime.denominator;
      expect(startWhole).toBeGreaterThanOrEqual(28.0 - 1e-6);
    }
    const minM29Start = Math.min(
      ...m29Events.map((ev) => ev.startTime.numerator / ev.startTime.denominator)
    );
    expect(minM29Start).toBeCloseTo(28.0, 5);

    const minStartByMeasure = new Map<number, number>();
    for (const ev of symphonyScore.events) {
      if (ev.measureNumber == null) continue;
      const s = ev.startTime.numerator / ev.startTime.denominator;
      const prev = minStartByMeasure.get(ev.measureNumber);
      if (prev === undefined || s < prev) minStartByMeasure.set(ev.measureNumber, s);
    }
    expect(minStartByMeasure.has(1042)).toBe(true);
    let prevStart = -1;
    const sortedMeasures = Array.from(minStartByMeasure.keys()).sort((a, b) => a - b);
    for (const m of sortedMeasures) {
      const s = minStartByMeasure.get(m)!;
      expect(s).toBeGreaterThanOrEqual(prevStart - 1e-6);
      prevStart = s;
    }

    const parserCrlf = new DocumentParser();
    const scoreCrlf = parserCrlf.compile(symphonyCrlf);
    const nonMacroWithOffsets = scoreCrlf.events.filter(
      (ev) =>
        ev.measureNumber !== 21 &&
        typeof ev.sourceStartOffset === 'number' &&
        typeof ev.sourceEndOffset === 'number' &&
        typeof ev.rawToken === 'string' &&
        ev.rawToken.length > 0
    );
    expect(nonMacroWithOffsets.length).toBeGreaterThan(20000);
    const step = Math.max(1, Math.floor(nonMacroWithOffsets.length / 50));
    let checked = 0;
    for (let i = 0; i < nonMacroWithOffsets.length && checked < 50; i += step) {
      const ev = nonMacroWithOffsets[i];
      expect(symphonyCrlf.slice(ev.sourceStartOffset!, ev.sourceEndOffset!)).toBe(ev.rawToken);
      checked++;
    }
    expect(checked).toBe(50);
  });

  it(
    '7.2 exports 32-second 15-track symphonic score via chunked streaming WAV with peak chunk <= 4 MiB (zero full-length stems)',
    async () => {
      const buildStreamingExportScore = (): string => {
        const ls: string[] = [
          'tenuto "6.0" {',
          '  meta @{ title: "32s 15-Track Streaming Export", tempo: 112, time: "4/4", seating: "european", soundfont_tier: "sfz" }',
          '  def vln1 "16 First Violins" style=standard patch="violin"',
          '  def vln2 "14 Second Violins" style=standard patch="violin"',
          '  def vla  "12 Violas" style=standard patch="viola"',
          '  def vc   "10 Cellos" style=standard patch="cello"',
          '  def cb   "8 Contrabasses" style=standard patch="contrabass"',
          '  def fl   "3 Flutes" style=standard patch="flute"',
          '  def ob   "3 Oboes" style=standard patch="oboe"',
          '  def cl   "3 Clarinets" style=standard patch="clarinet"',
          '  def bsn  "3 Bassoons" style=standard patch="bassoon"',
          '  def hn   "6 French Horns" style=standard patch="french_horn"',
          '  def tpt  "4 Trumpets" style=standard patch="trumpet"',
          '  def tbn  "3 Trombones" style=standard patch="trombone"',
          '  def tba  "Contrabass Tuba" style=standard patch="tuba"',
          '  def timp "Timpani" style=grid patch="timpani"',
          '  def harp "Concert Harp" style=standard patch="orchestral_harp"',
        ];
        const trackIds = ['vln1', 'vln2', 'vla', 'vc', 'cb', 'fl', 'ob', 'cl', 'bsn', 'hn', 'tpt', 'tbn', 'tba', 'timp', 'harp'];
        const pitchPairs: Array<[string, string]> = [
          ['d5', 'a5'],
          ['a4', 'e5'],
          ['f4', 'c5'],
          ['d3', 'a3'],
          ['d2', 'a1'],
          ['a5', 'e6'],
          ['f5', 'c6'],
          ['d5', 'a5'],
          ['a2', 'e3'],
          ['a3', 'e4'],
          ['f5', 'c6'],
          ['a2', 'e3'],
          ['d2', 'a1'],
          ['k', 'k'],
          ['d4', 'a4'],
        ];
        for (let m = 1; m <= 15; m++) {
          ls.push(`  measure ${m} {`);
          const i0 = (m - 1) % trackIds.length;
          const i1 = (m + 6) % trackIds.length;
          for (const idx of [i0, i1]) {
            const [pA, pB] = pitchPairs[idx];
            ls.push(`    ${trackIds[idx]}: ${pA}:2.mf ${pB}:2.mf |`);
          }
          ls.push('  }');
        }
        ls.push('}');
        return ls.join('\n');
      };

      const parser = new DocumentParser();
      const exportScore = parser.compile(buildStreamingExportScore());
      expect(exportScore.defs).toHaveLength(15);

      const OrigF32 = globalThis.Float32Array;
      let maxSingleFloat32Bytes = 0;

      const TrackedF32 = new Proxy(OrigF32, {
        construct(target, args, newTarget) {
          const inst: Float32Array = Reflect.construct(target, args, newTarget);
          if (inst.byteLength > maxSingleFloat32Bytes) {
            maxSingleFloat32Bytes = inst.byteLength;
          }
          return inst;
        },
      });

      const engine = new StudioAudioEngine();
      let wavBlob: Blob;
      try {
        (globalThis as any).Float32Array = TrackedF32;
        wavBlob = await engine.exportWavBlob(exportScore);
      } finally {
        globalThis.Float32Array = OrigF32;
      }

      expect(maxSingleFloat32Bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(wavBlob.type).toBe('audio/wav');
      expect(wavBlob.size).toBeGreaterThan(44100 * 4 * 20);

      const buf = await wavBlob.arrayBuffer();
      const hdr = new TextDecoder().decode(new Uint8Array(buf, 0, 12));
      expect(hdr.slice(0, 4)).toBe('RIFF');
      expect(hdr.slice(8, 12)).toBe('WAVE');
      const view = new DataView(buf);
      const dataBytes = buf.byteLength - 44;
      const scanRegionPeak = (startFrac: number, endFrac: number): number => {
        const sOff = 44 + (Math.floor(dataBytes * startFrac) & ~3);
        const eOff = 44 + (Math.floor(dataBytes * endFrac) & ~3);
        let peak = 0;
        for (let off = sOff; off + 2 <= Math.min(buf.byteLength, eOff); off += 32) {
          const s = Math.abs(view.getInt16(off, true));
          if (s > peak) peak = s;
        }
        return peak;
      };
      expect(scanRegionPeak(0.02, 0.25)).toBeGreaterThan(100); // Early measures (M1-M4)
      expect(scanRegionPeak(0.40, 0.65)).toBeGreaterThan(100); // Middle measures (M7-M10)
      expect(scanRegionPeak(0.75, 0.90)).toBeGreaterThan(100); // Late measures (M12-M15)
    },
    10000
  );

  it('7.3 virtualizes WebGPUCanvas and TabChordFlowView to > 0 and < 400 mounted SVG note nodes on 35,000-event Symphony', () => {
    const tBuild0 = performance.now();
    const idx = new IntervalTimeIndex(
      symphonyScore.events,
      (ev) => ev.startTime.numerator / ev.startTime.denominator,
      (ev) =>
        ev.startTime.numerator / ev.startTime.denominator +
        ev.duration.numerator / ev.duration.denominator
    );
    expect(performance.now() - tBuild0).toBeLessThan(80);

    const tQ0 = performance.now();
    const fastRange = idx.queryRange(0, 2);
    const queryMs = performance.now() - tQ0;
    const bruteRange = symphonyScore.events.filter((ev) => {
      const s = ev.startTime.numerator / ev.startTime.denominator;
      const e = s + ev.duration.numerator / ev.duration.denominator;
      return s <= 2 && e >= 0;
    });
    expect(fastRange.length).toBe(bruteRange.length);
    expect(queryMs).toBeLessThan(5);

    const { container: canvasContainer, unmount: unmountCanvas } = render(
      React.createElement(WebGPUCanvas, {
        events: symphonyScore.events,
        playheadBeat: 0,
        isPlaying: false,
      })
    );
    const canvasNotes = canvasContainer.querySelectorAll('[data-testid^="piano-roll-note-"]');
    expect(canvasNotes.length).toBeGreaterThan(0);
    expect(canvasNotes.length).toBeLessThan(400);
    unmountCanvas();

    const { container: tabContainer, unmount: unmountTab } = render(
      React.createElement(TabChordFlowView, {
        score: symphonyScore,
        events: symphonyScore.events,
        playheadBeat: 0,
        isPlaying: false,
      })
    );
    const tabStaves = tabContainer.querySelectorAll('[data-testid^="tab-staff-"]');
    expect(tabStaves.length).toBe(15);
    const tabNotes = tabContainer.querySelectorAll('[data-testid^="tab-note-"]');
    expect(tabNotes.length).toBeGreaterThan(0);
    expect(tabNotes.length).toBeLessThan(400);
    unmountTab();
  });

  it('7.4 incurs zero per-frame Monaco deltaDecorations or updateOptions churn during 60 FPS playback of 35,000-event Symphony', () => {
    monacoMockState.deltaDecorations.mockClear();
    monacoMockState.updateOptions.mockClear();

    const onChange = vi.fn();
    const playheadBus = new PlayheadBus();
    playheadBus.publish(0.05, true, 0.025, 120);

    const { rerender, unmount } = render(
      React.createElement(CodeEditor, {
        code: symphonyLf,
        onChange,
        events: symphonyScore.events,
        isPlaying: true,
        playheadBeat: 0.05,
        playheadBus,
      })
    );

    expect(monacoMockState.deltaDecorations.mock.calls.length).toBeGreaterThanOrEqual(1);

    monacoMockState.deltaDecorations.mockClear();
    monacoMockState.updateOptions.mockClear();

    act(() => {
      for (let frame = 0; frame < 120; frame++) {
        const beat = 0.05 + (frame / 120) * 0.75;
        playheadBus.publish(beat, true, beat * 0.5, 120);
      }
    });
    expect(monacoMockState.deltaDecorations.mock.calls.length).toBe(0);
    expect(monacoMockState.updateOptions.mock.calls.length).toBe(0);

    for (let tick = 0; tick < 12; tick++) {
      rerender(
        React.createElement(CodeEditor, {
          code: symphonyLf,
          onChange,
          events: symphonyScore.events,
          isPlaying: true,
          playheadBeat: 0.1 + tick * 0.05,
          playheadBus,
        })
      );
    }
    expect(monacoMockState.deltaDecorations.mock.calls.length).toBe(0);
    expect(monacoMockState.updateOptions.mock.calls.length).toBe(0);

    act(() => {
      playheadBus.publish(1.15, true, 0.575, 120);
    });
    expect(monacoMockState.deltaDecorations.mock.calls.length).toBe(1);

    unmount();
  });
});

describe('8. Wave 6 Release-Blocker Regressions', () => {
  it('8.1 (a) double-render SpessaSynthAdapter preserves shared BasicSoundBank presets and non-zero render2 RMS', async () => {
    const adapter = new SpessaSynthAdapter({ sampleRate: 44100 });
    const sf2Buf = buildMinimalValidSf2Buffer({ presetName: 'Shared Violin', freqHz: 440 });
    await adapter.loadSoundBankFromArrayBuffer(sf2Buf, { name: 'Shared Violin', source: 'buffer' });
    const initialPresetCount = adapter.listPresets().length;
    expect(initialPresetCount).toBeGreaterThanOrEqual(1);

    const events = [
      { timeSec: 0, channel: 0, type: 'programChange' as const, program: 0, bank: 0 },
      { timeSec: 0.01, channel: 0, type: 'noteOn' as const, midi: 69, velocity: 108 },
      { timeSec: 0.18, channel: 0, type: 'noteOff' as const, midi: 69 },
    ];

    const render1 = await adapter.renderEventsOffline(events, 0.22, { sampleRate: 44100, tailSec: 0.08 });
    expect(computeRms(render1.left)).toBeGreaterThan(0.005);
    expect(adapter.listPresets().length).toBe(initialPresetCount);

    const render2 = await adapter.renderEventsOffline(events, 0.22, { sampleRate: 44100, tailSec: 0.08 });
    expect(adapter.listPresets().length).toBe(initialPresetCount);
    expect(computeRms(render2.left)).toBeGreaterThan(0.005);
    expect(
      Math.abs(toDb(computeRms(render2.left) / Math.max(computeRms(render1.left), 1e-12)))
    ).toBeLessThan(0.1);
    adapter.dispose();
  });

  it('8.2 (b) built-in piano/contrabass/tuba/harp MIDI 24-27 never trigger keyswitch lockout and all produce non-zero RMS', async () => {
    const sr = 22050;
    const instruments = ['acoustic_grand_piano', 'contrabass', 'tuba', 'orchestral_harp'] as const;
    const testMidis = [24, 25, 26, 27, 48];
    const blkL = new Float32Array(1024);
    const blkR = new Float32Array(1024);

    for (const instId of instruments) {
      const engine = new SfzSampleEngine(
        new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
        { sampleRate: sr, maxVoices: 32 }
      );
      const manifest = createBuiltinOrchestraManifest(instId, sr);
      engine.registerManifest(manifest);
      await engine.loadInstrumentZones(instId, new Set(testMidis), { offlineOnly: true });

      for (const midi of testMidis) {
        engine.allNotesOff();
        const voices = engine.noteOn(instId, midi, 108, { cc1: 96 });
        expect(voices.length, `${instId} MIDI ${midi} failed to trigger`).toBeGreaterThan(0);
        blkL.fill(0);
        blkR.fill(0);
        engine.renderBlock(blkL, blkR, 1024, 96, 127);
        const rms = Math.max(computeRms(blkL), computeRms(blkR));
        expect(rms, `${instId} MIDI ${midi} rendered silent`).toBeGreaterThan(0.005);
      }
    }
  });

  it('8.3 (c) 15-track hydration with SfzSampleEngine eviction callback keeps all 15 instruments audible (silentInsts === 0)', () => {
    const sr = 48000;
    const orchestra15: Array<{
      inst: string;
      sec: any;
      fam: CoreNoteOnCommand['family'];
      midi: number;
    }> = [
      { inst: 'violin', sec: 'violin_1', fam: 'strings', midi: 69 },
      { inst: 'viola', sec: 'viola', fam: 'strings', midi: 60 },
      { inst: 'cello', sec: 'cello', fam: 'strings', midi: 48 },
      { inst: 'contrabass', sec: 'contrabass', fam: 'strings', midi: 36 },
      { inst: 'flute', sec: 'flute', fam: 'woodwinds', midi: 76 },
      { inst: 'oboe', sec: 'oboe', fam: 'woodwinds', midi: 69 },
      { inst: 'clarinet', sec: 'clarinet', fam: 'woodwinds', midi: 64 },
      { inst: 'bassoon', sec: 'bassoon', fam: 'woodwinds', midi: 48 },
      { inst: 'french_horn', sec: 'french_horn', fam: 'brass', midi: 57 },
      { inst: 'trumpet', sec: 'trumpet', fam: 'brass', midi: 67 },
      { inst: 'trombone', sec: 'trombone', fam: 'brass', midi: 50 },
      { inst: 'tuba', sec: 'tuba', fam: 'brass', midi: 38 },
      { inst: 'timpani', sec: 'timpani', fam: 'percussion', midi: 45 },
      { inst: 'orchestral_harp', sec: 'harp', fam: 'harp', midi: 60 },
      { inst: 'choir_aahs', sec: 'choir_soprano', fam: 'choir', midi: 67 },
    ];

    let lruEvictCallbacks = 0;
    const tightSfz = new SfzSampleEngine(
      new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false }),
      { sampleRate: sr, maxVoices: 16, maxZoneBytes: 1024 * 1024 }
    );
    tightSfz.setZoneEvictListener(() => {
      lruEvictCallbacks++;
    });
    const vlnMan = createBuiltinOrchestraManifest('violin', sr);
    tightSfz.registerManifest(vlnMan);
    const dummyPcm = new Int16Array(65536).fill(8000); // 128 KiB per zone -> 12 zones = 1.5 MiB > 1 MiB cap
    for (let i = 0; i < 12; i++) {
      tightSfz.registerZoneDirect('violin', vlnMan.regions[i].id, {
        sampleRate: sr,
        channels: 1,
        frameCount: dummyPcm.length,
        left: dummyPcm,
        right: null,
        loopStart: 0,
        loopEnd: dummyPcm.length,
        preSkipTrimmed: true,
        dithered: false,
        isProcedural: true,
        byteLength: dummyPcm.byteLength,
      });
    }
    expect(lruEvictCallbacks).toBeGreaterThan(0);

    const core = new OrchestralEngineCore({
      sampleRate: sr,
      maxVoices: 64,
      enableTrueStereoIr: false,
      realtimeThread: false,
    });
    for (const item of orchestra15) {
      core.ensureBuiltinInstrument(item.inst, [item.midi]);
    }
    const freedBytes = core.getSfzEngine().pruneZonesToSet(new Set());
    expect(freedBytes).toBeGreaterThan(0);

    let silentInsts = 0;
    const blkL = new Float32Array(128);
    const blkR = new Float32Array(128);
    for (let i = 0; i < orchestra15.length; i++) {
      const item = orchestra15[i];
      core.reset(false);
      core.enqueueNoteOn({
        targetSample: 0,
        instrumentId: item.inst,
        trackSlot: i,
        sectionId: item.sec,
        midiNote: item.midi,
        velocity: 108,
        durationSec: 0.2,
        family: item.fam,
        dynamicsD: 0.8,
        expressionE: 0.95,
      });
      let sumSq = 0;
      const blocks = 16; // 2048 frames (~42 ms)
      for (let b = 0; b < blocks; b++) {
        core.renderBlock(blkL, blkR, 128);
        for (let s = 0; s < 128; s++) {
          sumSq += blkL[s] * blkL[s] + blkR[s] * blkR[s];
        }
      }
      const rms = Math.sqrt(sumSq / (blocks * 128 * 2));
      if (rms <= 0.002) silentInsts++;
    }
    expect(silentInsts).toBe(0);
    expect(core.getStats().zoneMissCount).toBe(0);
  });

  it('8.4 (d) lofi_rain and style=standard tracks with .fx(roar) or custom return bus send produce non-zero FX delta in renderScoreToStereoPcm', async () => {
    const parser = new DocumentParser();
    const engine = new StudioAudioEngine();
    const sr = 22050;

    const computeStereoDiffRms = (
      a: { left: Float32Array; right: Float32Array },
      b: { left: Float32Array; right: Float32Array }
    ): number => {
      const n = Math.min(a.left.length, b.left.length);
      let sumSq = 0;
      for (let i = 0; i < n; i++) {
        const dL = a.left[i] - b.left[i];
        const dR = a.right[i] - b.right[i];
        sumSq += dL * dL + dR * dR;
      }
      return Math.sqrt(sumSq / Math.max(1, n * 2));
    };

    const dryScore = parser.compile(`tenuto "6.0" {
      meta @{ title: "Dry Piano", tempo: 120, time: "4/4" }
      def pno "Grand" style=standard patch="salamander_grand"
      measure 1 { pno: c4:4.f e4:4.f g4:4.f c5:4.f | }
    }`);
    const roarScore = parser.compile(`tenuto "6.0" {
      meta @{ title: "Roar Piano", tempo: 120, time: "4/4" }
      def pno "Grand" style=standard patch="salamander_grand" .fx(roar, @{ drive: 18, amount: 0.9, mix: 1.0 })
      measure 1 { pno: c4:4.f e4:4.f g4:4.f c5:4.f | }
    }`);
    const returnSendScore = parser.compile(`tenuto "6.0" {
      meta @{ title: "Return Echo Piano", tempo: 120, time: "4/4" }
      return echo_bus "Echo Bus" .fx(echo, @{ time: 0.125, feedback: 0.55, mix: 1.0 })
      def pno "Grand" style=standard patch="salamander_grand" sends=@{ echo_bus: 0.85 }
      measure 1 { pno: c4:4.f e4:4.f g4:4.f c5:4.f | }
    }`);

    const dryPcm = await engine.renderScoreToStereoPcm(dryScore, { sampleRate: sr, normalizationMode: 'none' });
    const roarPcm = await engine.renderScoreToStereoPcm(roarScore, { sampleRate: sr, normalizationMode: 'none' });
    const retPcm = await engine.renderScoreToStereoPcm(returnSendScore, { sampleRate: sr, normalizationMode: 'none' });

    expect(computeRms(dryPcm.left)).toBeGreaterThan(0.005);
    expect(computeStereoDiffRms(dryPcm, roarPcm)).toBeGreaterThan(0.001);
    expect(computeStereoDiffRms(dryPcm, retPcm)).toBeGreaterThan(0.001);

    const lofiPreset = PRESET_SCORES.find((p) => p.id === 'lofi_rain');
    expect(lofiPreset).toBeDefined();
    const lofiFxScore = parser.compile(lofiPreset!.code);
    const lofiDryScore = parser.compile(lofiPreset!.code.replace('.fx(reverb, @{mix: 0.4})', ''));
    const lofiFxPcm = await engine.renderScoreToStereoPcm(lofiFxScore, { sampleRate: sr, normalizationMode: 'none' });
    const lofiDryPcm = await engine.renderScoreToStereoPcm(lofiDryScore, { sampleRate: sr, normalizationMode: 'none' });
    expect(computeStereoDiffRms(lofiDryPcm, lofiFxPcm)).toBeGreaterThan(0.0005);
  });

  it('8.5 (e) mid-token tie a5:2~.f.vib parses with 0 warnings and all PRESET_SCORES compile with 0 warnings', () => {
    const parser = new DocumentParser();
    const midTie = parser.compile(`tenuto "6.0" {
      meta @{ title: "Mid Tie", tempo: 96, time: "4/4" }
      def vln1 "Violin 1" style=standard patch="violin"
      measure 1 { vln1: a5:2~.f.vib a5:4.legato g5:8.legato f5:8.legato | }
    }`);
    expect(midTie.diagnostics).toEqual([]);
    const notes = midTie.events.filter((e) => e.trackId === 'vln1' && !e.pitch?.isRest);
    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes[0].physics?.vibrato).toBe(true);
    expect(notes[0].duration.numerator / notes[0].duration.denominator).toBeCloseTo(0.75, 4);

    for (const preset of PRESET_SCORES) {
      const compiled = parser.compile(preset.code);
      expect(compiled.diagnostics, `Preset "${preset.id}" had warnings/errors`).toEqual([]);
    }
  });

  it('8.6 (f) Safari IDB tx.onabort rejects cleanly without hanging and OpfsSampleCache falls back cleanly on saveOpfsMeta QuotaExceededError', async () => {
    const origStorageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');
    const origCachesDesc = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const origIdbDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

    const sample: CompactInt16Sample = {
      sampleRate: 48000,
      channels: 1,
      frameCount: 64,
      left: new Int16Array(64).fill(1234),
      right: null,
      loopStart: 0,
      loopEnd: 64,
      preSkipTrimmed: true,
      dithered: false,
      isProcedural: true,
      byteLength: 128,
    };

    try {
      Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined });
      Object.defineProperty(globalThis, 'caches', { configurable: true, value: undefined });
      const mockDb = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        close: () => {},
        transaction: (_store: string, _mode: string) => {
          const tx: any = {
            error: Object.assign(new Error('Transaction aborted by Safari'), { name: 'AbortError' }),
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              openCursor: () => {
                const req: any = { result: null, onsuccess: null };
                queueMicrotask(() => {
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
              put: () => {
                queueMicrotask(() => {
                  tx.onabort?.();
                });
              },
            }),
          };
          return tx;
        },
      };
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        value: {
          open: () => {
            const req: any = { result: mockDb, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
        },
      });

      const idbCache = new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false });
      expect(await idbCache.init()).toBe('indexeddb');
      const kIdb = buildSampleCacheKey('1.0.0', 'violin', 'idb_abort', 'sha_idb');
      await idbCache.put(kIdb, sample, 'sha_idb');
      expect(idbCache.getActiveTier()).toBe('memory-lru');
      expect(idbCache.getSync(kIdb, 'sha_idb')?.left[0]).toBe(1234);
      idbCache.dispose();

      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
      const quotaErr = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      const mockOpfsDir: any = {
        getDirectoryHandle: async () => mockOpfsDir,
        getFileHandle: async (name: string) => {
          if (name === '_meta.json') {
            return {
              getFile: async () => {
                throw new Error('NotFoundError');
              },
              createWritable: async () => ({
                write: async () => {
                  throw quotaErr;
                },
                close: async () => {},
              }),
            };
          }
          return {
            createWritable: async () => ({
              write: async () => {},
              close: async () => {},
            }),
          };
        },
        removeEntry: async () => {},
        keys: async function* () {},
      };
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { getDirectory: async () => mockOpfsDir },
      });

      const opfsCache = new OpfsSampleCache({ packVersion: '1.0.0', useWorker: false });
      const fallbackTier = await opfsCache.init();
      expect(fallbackTier).toBe('memory-lru');
      const kOpfs = buildSampleCacheKey('1.0.0', 'violin', 'opfs_quota', 'sha_opfs');
      await opfsCache.put(kOpfs, sample, 'sha_opfs');
      expect(opfsCache.getSync(kOpfs, 'sha_opfs')?.left[0]).toBe(1234);
      opfsCache.dispose();
    } finally {
      if (origStorageDesc) Object.defineProperty(navigator, 'storage', origStorageDesc);
      else delete (navigator as any).storage;
      if (origCachesDesc) Object.defineProperty(globalThis, 'caches', origCachesDesc);
      else delete (globalThis as any).caches;
      if (origIdbDesc) Object.defineProperty(globalThis, 'indexedDB', origIdbDesc);
      else delete (globalThis as any).indexedDB;
    }
  });

  it('8.7 (g) renderScoreToChunkedWav exercises onInt16Chunk streaming sink cleanly with header-only Blob', async () => {
    const parser = new DocumentParser();
    const score = parser.compile(`tenuto "6.0" {
      meta @{ title: "Chunked Sink Test", tempo: 160, time: "4/4", soundfont_tier: "sfz" }
      def vln1 "Violins" style=standard patch="violin"
      def vc "Cellos" style=standard patch="cello"
      measure 1 {
        vln1: d5:2.f f5:2.f |
        vc: d3:1.mf |
      }
    }`);

    const engine = new StudioAudioEngine();
    let chunksReceived = 0;
    let totalInt16Samples = 0;
    let maxInt16Abs = 0;

    const result = await engine.renderScoreToChunkedWav(score, {
      sampleRate: 22050,
      normalizationMode: 'peak_limited',
      chunkFrames: 4096,
      onInt16Chunk: (chunk, chunkIdx, totalChunks) => {
        expect(chunkIdx).toBe(chunksReceived);
        expect(totalChunks).toBeGreaterThanOrEqual(2);
        chunksReceived++;
        totalInt16Samples += chunk.length;
        for (let i = 0; i < chunk.length; i += 8) {
          const a = Math.abs(chunk[i]);
          if (a > maxInt16Abs) maxInt16Abs = a;
        }
      },
    });

    expect(chunksReceived).toBeGreaterThanOrEqual(2);
    expect(totalInt16Samples).toBe(result.totalFrames * 2);
    expect(maxInt16Abs).toBeGreaterThan(100);
    expect(result.blob.size).toBe(44);
    expect(result.peakWorkingRamBytes).toBeLessThan(150 * 1024 * 1024);
  });
});

describe('9. v5.7.4 Tier 1 SF3 Orchestral Audio, Live Stability & Transport Tier Badge Regressions', () => {
  it('9.1 instantiates AudioContext with { latencyHint: "playback" } in both AudioContextManager and StudioAudioEngine', async () => {
    const { AudioContextManager } = await import('../src/audio/AudioContextManager');
    const capturedOpts: unknown[] = [];

    class SpyAudioContext {
      public sampleRate = 48000;
      public currentTime = 0;
      public state = 'running';
      public destination = { connect: () => {}, disconnect: () => {} };
      public audioWorklet = { addModule: async () => {} };
      constructor(opts?: unknown) {
        capturedOpts.push(opts);
      }
      public createGain() {
        return {
          gain: { value: 1, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} },
          connect: () => {},
          disconnect: () => {},
        };
      }
      public createBuffer() {
        return { getChannelData: () => new Float32Array(1) };
      }
      public createBufferSource() {
        return { buffer: null, connect: () => {}, start: () => {}, stop: () => {}, disconnect: () => {} };
      }
      public resume() {
        return Promise.resolve();
      }
      public close() {
        return Promise.resolve();
      }
    }

    const origAudioCtx = (globalThis as any).AudioContext;
    const origWinAudioCtx = typeof window !== 'undefined' ? (window as any).AudioContext : undefined;
    const origWorkletNode = (globalThis as any).AudioWorkletNode;
    try {
      (globalThis as any).AudioContext = SpyAudioContext;
      if (typeof window !== 'undefined') (window as any).AudioContext = SpyAudioContext;
      (globalThis as any).AudioWorkletNode = class {
        public port = { postMessage: () => {} };
      };

      const mgr = new AudioContextManager();
      await mgr.initialize();

      const engine = new StudioAudioEngine();
      engine.unlockAudioContext();
      engine.dispose();

      expect(capturedOpts.length).toBeGreaterThanOrEqual(2);
      for (const opt of capturedOpts) {
        expect(opt).toEqual(expect.objectContaining({ latencyHint: 'playback' }));
      }
    } finally {
      (globalThis as any).AudioContext = origAudioCtx;
      if (typeof window !== 'undefined') (window as any).AudioContext = origWinAudioCtx;
      (globalThis as any).AudioWorkletNode = origWorkletNode;
    }
  });

  it('9.2 bypasses pure-JS OLA FFT convolution by default on realtimeThread while retaining it for offline WAV export', () => {
    const liveCore = new OrchestralEngineCore({
      sampleRate: 48000,
      maxVoices: 32,
      realtimeThread: true,
    });
    expect(liveCore.isTrueStereoOlaActive()).toBe(false);

    const offlineCore = new OrchestralEngineCore({
      sampleRate: 48000,
      maxVoices: 32,
      realtimeThread: false,
    });
    expect(offlineCore.isTrueStereoOlaActive()).toBe(true);
  });

  it('9.3 procedural placeholder zones never override Tier 1 SpessaSynth SF3, and AudioTierStatus transitions cleanly', async () => {
    const core = new OrchestralEngineCore({ sampleRate: 44100, maxVoices: 32 });
    core.ensureBuiltinInstrument('violin', [60, 64, 67]);
    expect(core.hasRealRecordedSamples()).toBe(false);
    expect(core.isProceduralOnly()).toBe(true);

    const vlnManifest = createBuiltinOrchestraManifest('violin');
    core.registerZone('violin', vlnManifest.regions[0].id, {
      sampleRate: 44100,
      channels: 1,
      frameCount: 256,
      left: new Int16Array(256).fill(1000),
      right: null,
      loopStart: -1,
      loopEnd: -1,
      preSkipTrimmed: true,
      dithered: true,
      isProcedural: false,
      byteLength: 512,
    });
    expect(core.hasRealRecordedSamples()).toBe(true);
    expect(core.isProceduralOnly()).toBe(false);

    const engine = new StudioAudioEngine();
    const transitions: string[] = [];
    const unsub = engine.subscribeAudioTierStatus((s) => transitions.push(s));
    expect(engine.getAudioTierStatus()).toBe('fallback_procedural');

    const sf2Buf = buildMinimalValidSf2Buffer();
    const mockFetch = (async () =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => sf2Buf.slice(0),
      }) as unknown as Response) as unknown as typeof fetch;

    await engine.loadBuiltinSoundfontBank('ms_basic', {
      urls: ['https://offline.test/MS_Basic.sf3'],
      fetchImpl: mockFetch,
      minRemoteBytes: 24,
    });

    expect(transitions).toEqual(['loading_sf3', 'tier1_sf3']);
    expect(engine.getAudioTierStatus()).toBe('tier1_sf3');
    expect(engine.getResolvedOrchestralTier()).toBe('spessasynth');
    expect(TIER1_SF3_MIRRORS.length).toBeGreaterThanOrEqual(4);
    expect(TIER1_SF3_MIRRORS.some((u) => u.includes('jsdelivr'))).toBe(false);

    unsub();
    engine.dispose();
  });

  it('9.4 renders an 80-measure dense multi-track orchestral passage with zero dropped events and continuous finite audio', () => {
    const sr = 24000;
    const core = new OrchestralEngineCore({
      sampleRate: sr,
      maxVoices: 96,
      realtimeThread: true,
    });
    core.ensureBuiltinInstrument('violin', [60, 62, 64, 65, 67, 69, 71, 72]);
    core.ensureBuiltinInstrument('cello', [48, 50, 52, 53, 55, 57]);
    core.ensureBuiltinInstrument('french_horn', [55, 57, 60, 62, 64]);

    const barSec = 0.25;
    const barSamples = Math.round(sr * barSec);
    const totalMeasures = 80;
    let scheduled = 0;
    for (let m = 0; m < totalMeasures; m++) {
      const base = m * barSamples;
      const vlnNotes = [60 + (m % 8), 64 + (m % 5), 67 + (m % 4), 72 - (m % 5)];
      for (let b = 0; b < 4; b++) {
        const ok1 = core.enqueueNoteOn({
          targetSample: base + Math.floor((b * barSamples) / 4),
          instrumentId: 'violin',
          trackSlot: 0,
          sectionId: 'violin_1',
          midiNote: vlnNotes[b],
          velocity: 92,
          durationSec: barSec / 2,
          family: 'strings',
          dynamicsD: 0.72,
          expressionE: 0.9,
        });
        expect(ok1).toBe(true);
        scheduled++;
      }
      const ok2 = core.enqueueNoteOn({
        targetSample: base,
        instrumentId: 'cello',
        trackSlot: 1,
        sectionId: 'cello',
        midiNote: 48 + (m % 6),
        velocity: 88,
        durationSec: barSec,
        family: 'strings',
        dynamicsD: 0.68,
        expressionE: 0.88,
      });
      const ok3 = core.enqueueNoteOn({
        targetSample: base + Math.floor(barSamples / 2),
        instrumentId: 'french_horn',
        trackSlot: 2,
        sectionId: 'french_horn',
        midiNote: 55 + (m % 5),
        velocity: 95,
        durationSec: barSec * 0.75,
        family: 'brass',
        dynamicsD: 0.74,
        expressionE: 0.9,
      });
      expect(ok2).toBe(true);
      expect(ok3).toBe(true);
      scheduled += 2;
    }
    expect(scheduled).toBe(480);

    const outL = new Float32Array(ENGINE_QUANTUM_FRAMES);
    const outR = new Float32Array(ENGINE_QUANTUM_FRAMES);
    const totalBlocks = Math.ceil((totalMeasures * barSamples) / ENGINE_QUANTUM_FRAMES);
    let nonZeroBlocks = 0;
    let nonFiniteCount = 0;
    for (let blk = 0; blk < totalBlocks; blk++) {
      core.renderBlock(outL, outR, ENGINE_QUANTUM_FRAMES, 0);
      let peak = 0;
      for (let i = 0; i < ENGINE_QUANTUM_FRAMES; i++) {
        const l = outL[i];
        const r = outR[i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          nonFiniteCount++;
        } else {
          const a = Math.abs(l) > Math.abs(r) ? Math.abs(l) : Math.abs(r);
          if (a > peak) peak = a;
        }
      }
      if (peak > 1e-4) nonZeroBlocks++;
    }
    expect(nonFiniteCount).toBe(0);
    expect(nonZeroBlocks).toBeGreaterThan(Math.floor(totalBlocks * 0.85));
  });

  it('9.5 Transport renders data-testid="audio-tier-badge" with the active tier label', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { default: Transport } = await import('../src/components/Transport');

    const cases: Array<{ status: 'tier2_sfz' | 'tier1_sf3' | 'loading_sf3' | 'fallback_procedural'; expected: string }> = [
      { status: 'tier1_sf3', expected: 'Tier 1: SF3' },
      { status: 'loading_sf3', expected: 'Loading SF3...' },
      { status: 'tier2_sfz', expected: 'Tier 2: SFZ' },
      { status: 'fallback_procedural', expected: 'Fallback: Procedural' },
    ];

    for (const c of cases) {
      const html = renderToStaticMarkup(
        React.createElement(Transport, {
          isPlaying: false,
          onTogglePlay: () => {},
          audioTierStatus: c.status,
        })
      );
      expect(html).toContain('data-testid="audio-tier-badge"');
      expect(html).toContain(c.expected);
    }
  });
});

describe('10. v5.7.6 48-Track SF3 Channel Allocation, .niente Isolation, NoteOn/NoteOff Parity & Scheduler Safety', () => {
  function createMockWorkletSynth() {
    let channelCount = 16;
    let addNewChannelCalls = 0;
    const voiceCapCalls: number[] = [];
    const noteOnCalls: Array<{ ch: number; midi: number; vel: number }> = [];
    const noteOffCalls: Array<{ ch: number; midi: number }> = [];
    const ccCalls: Array<{ ch: number; cc: number; val: number }> = [];
    const programCalls: Array<{ ch: number; prog: number }> = [];
    const midiChannels: Array<{ setDrums: (isDrum: boolean) => void }> = Array.from({ length: 16 }, () => ({
      setDrums: () => {},
    }));

    const assertChannelExists = (ch: number, op: string) => {
      if (!Number.isInteger(ch) || ch < 0 || ch >= channelCount) {
        throw new Error(`Channel ${ch} out of range (allocated=${channelCount}) during ${op}`);
      }
    };

    const synth = {
      isReady: Promise.resolve(),
      midiChannels,
      presetList: Array.from({ length: 128 }, (_, i) => ({
        program: i,
        bankMSB: 0,
        bankLSB: 0,
        isGMGSDrum: false,
      })),
      soundBankManager: {
        addSoundBank: async () => {},
        deleteSoundBank: async () => {},
      },
      connect: () => {},
      disconnect: () => {},
      addNewChannel: () => {
        addNewChannelCalls++;
        channelCount++;
        midiChannels.push({ setDrums: () => {} });
      },
      setSystemParameter: (param: string, value: number) => {
        if (param === 'voiceCap') voiceCapCalls.push(value);
      },
      controllerChange: (ch: number, cc: number, val: number) => {
        assertChannelExists(ch, 'controllerChange');
        if (!Number.isInteger(cc) || cc < 0 || cc > 127) throw new Error(`Invalid CC ${cc}`);
        if (!Number.isInteger(val) || val < 0 || val > 127) throw new Error(`Invalid CC value ${val}`);
        ccCalls.push({ ch, cc, val });
      },
      programChange: (ch: number, prog: number) => {
        assertChannelExists(ch, 'programChange');
        if (!Number.isInteger(prog) || prog < 0 || prog > 127) throw new Error(`Invalid program ${prog}`);
        programCalls.push({ ch, prog });
      },
      noteOn: (ch: number, midi: number, vel: number) => {
        assertChannelExists(ch, 'noteOn');
        if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error(`Invalid midi ${midi}`);
        if (!Number.isInteger(vel) || vel < 1 || vel > 127) throw new Error(`Invalid velocity ${vel}`);
        noteOnCalls.push({ ch, midi, vel });
      },
      noteOff: (ch: number, midi: number) => {
        assertChannelExists(ch, 'noteOff');
        if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error(`Invalid midi ${midi}`);
        noteOffCalls.push({ ch, midi });
      },
      pitchWheel: (ch: number, val: number) => {
        assertChannelExists(ch, 'pitchWheel');
        if (!Number.isInteger(val) || val < 0 || val > 16383) throw new Error(`Invalid pitchWheel ${val}`);
      },
      stopAll: () => {},
    };

    return {
      synth,
      getChannelCount: () => channelCount,
      getAddNewChannelCalls: () => addNewChannelCalls,
      voiceCapCalls,
      noteOnCalls,
      noteOffCalls,
      ccCalls,
      programCalls,
    };
  }

  it('10.1 allocates 48 distinct non-colliding MIDI channels via SpessaSynthAdapter (calling addNewChannel() beyond 16, skipping channel 9 for melodic instruments) with zero thrown errors', async () => {
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });

    const sf2Buf = buildMinimalValidSf2Buffer();
    await adapter.loadSoundBankFromArrayBuffer(sf2Buf, {
      id: 'ms_basic_test',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });

    const fakeCtx = { sampleRate: 48000, currentTime: 0, destination: {} } as unknown as BaseAudioContext;
    const mode = await adapter.attachAudioContext(fakeCtx);
    expect(mode).toBe('worklet');
    expect(adapter.isLiveBankReady()).toBe(true);
    expect(mock.voiceCapCalls).toContain(350);

    const patches = [
      'flute', 'piccolo', 'oboe', 'english_horn', 'clarinet', 'bassoon',
      'french_horn', 'trumpet', 'trombone', 'tuba', 'timpani', 'harp',
      'violin', 'viola', 'cello', 'contrabass', 'choir_aahs', 'celesta',
    ];
    const assigned = new Set<number>();
    for (let i = 0; i < 48; i++) {
      const trackId = `orch_track_${i + 1}`;
      const patch = patches[i % patches.length];
      const prog = SpessaSynthAdapter.resolveGmProgramForInstrument(patch);
      const ch = adapter.allocateChannelForTrack(trackId, prog.isPercussion);
      expect(ch).not.toBe(9);
      expect(assigned.has(ch)).toBe(false);
      assigned.add(ch);

      adapter.setChannelProgram(ch, prog.program, prog.bank, prog.isPercussion);
      adapter.noteOn(ch, 60 + (i % 12), 96);
      adapter.noteOff(ch, 60 + (i % 12));
    }

    expect(assigned.size).toBe(48);
    expect(mock.getChannelCount()).toBeGreaterThanOrEqual(49); // 0..8, 10..48
    expect(mock.getAddNewChannelCalls()).toBeGreaterThanOrEqual(33);
    expect(mock.noteOnCalls.length).toBe(48);
    expect(mock.noteOffCalls.length).toBe(48);
    expect(mock.ccCalls.some((c) => c.cc === 0 && c.val === 0)).toBe(true);
    expect(mock.ccCalls.some((c) => c.cc === 32 && c.val === 0)).toBe(true);

    adapter.dispose();
  });

  it('10.2 isolates .niente (CC11 -> 0) per track without muting neighboring tracks and restores audible CC11 on the next non-niente note', async () => {
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_niente',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = { sampleRate: 48000, currentTime: 0, destination: {} } as unknown as BaseAudioContext;
    await adapter.attachAudioContext(fakeCtx);

    const chHn1 = adapter.allocateChannelForTrack('hn1', false);
    const chVln1 = adapter.allocateChannelForTrack('vln1', false);
    expect(chHn1).not.toBe(chVln1);

    adapter.controlChange(chHn1, 11, 0);
    adapter.noteOn(chHn1, 60, 80, { isNiente: true });

    adapter.noteOn(chVln1, 69, 92);
    const vlnZeroCc11 = mock.ccCalls.filter((c) => c.ch === chVln1 && c.cc === 11 && c.val === 0);
    expect(vlnZeroCc11.length).toBe(0);

    mock.ccCalls.length = 0;
    adapter.noteOn(chHn1, 62, 95);
    const restoredCc11 = mock.ccCalls.find((c) => c.ch === chHn1 && c.cc === 11 && c.val === 127);
    expect(restoredCc11).toBeDefined();

    adapter.dispose();
  });

  it('10.3 guarantees positive noteOn-to-noteOff duration, overlapping same-pitch ref-counting, and smooth .niente crescendo CC11 swells', async () => {
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_timing',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = { sampleRate: 48000, currentTime: 1.0, destination: {} } as unknown as BaseAudioContext;
    await adapter.attachAudioContext(fakeCtx);

    const engine = new StudioAudioEngine();
    const queue: Array<{ delayMs: number; seq: number; fn: () => void }> = [];
    let seq = 0;
    const scheduleTimer = (fn: () => void, delayMs: number) => {
      const entry = { delayMs, seq: seq++, fn };
      queue.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    };

    const sched1 = engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'hn1', physics: { niente: true } } as any,
        def: { id: 'hn1', patch: 'french_horn' } as any,
        style: 'standard',
        patch: 'french_horn',
        sfInstrument: 'french_horn',
        startSec: 0.1,
        durSec: 1.0,
        freq: 261.63,
        midi: 60,
        amp: 0.85,
        pan: -0.2,
        normalizedVelocity: 0.75,
        startDynD: 0.2,
        endDynD: 0.85,
        startExprE: 0.0,
        endExprE: 0.9,
        swell: 'crescendo',
        curveType: 'niente_in',
      } as any,
      1.1,
      1.0,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );
    expect(sched1).not.toBeNull();
    expect(sched1!.offDelayMs).toBeGreaterThan(sched1!.onDelayMs + 900);

    const sched2 = engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'hn1', physics: {} } as any,
        def: { id: 'hn1', patch: 'french_horn' } as any,
        style: 'standard',
        patch: 'french_horn',
        sfInstrument: 'french_horn',
        startSec: 0.6,
        durSec: 1.0,
        freq: 261.63,
        midi: 60,
        amp: 0.85,
        pan: -0.2,
        normalizedVelocity: 0.8,
        startDynD: 0.7,
        endDynD: 0.7,
        startExprE: 0.9,
        endExprE: 0.9,
      } as any,
      1.6,
      1.0,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );
    expect(sched2).not.toBeNull();
    expect(sched2!.offDelayMs).toBeGreaterThan(sched2!.onDelayMs + 900);

    queue.sort((a, b) => a.delayMs - b.delayMs || a.seq - b.seq);
    const noteOffTimes: number[] = [];
    const hn1Cc11Trajectory: Array<{ ms: number; val: number }> = [];
    for (const task of queue) {
      const beforeOff = mock.noteOffCalls.length;
      const beforeCc = mock.ccCalls.length;
      task.fn();
      if (mock.noteOffCalls.length > beforeOff) {
        noteOffTimes.push(task.delayMs);
      }
      for (let i = beforeCc; i < mock.ccCalls.length; i++) {
        if (mock.ccCalls[i].ch === sched1!.channel && mock.ccCalls[i].cc === 11) {
          hn1Cc11Trajectory.push({ ms: task.delayMs, val: mock.ccCalls[i].val });
        }
      }
    }

    // Re-triggering the same (channel, midi) key releases the prior voice at sched2.onDelayMs
    // without letting sched1's delayed offTimer cut off sched2 early; final release occurs at sched2.offDelayMs.
    expect(noteOffTimes).toEqual([sched2!.onDelayMs, sched2!.offDelayMs]);
    const earlyCc11 = hn1Cc11Trajectory.filter((p) => p.ms <= 1050);
    expect(earlyCc11.length).toBeGreaterThanOrEqual(4);
    expect(earlyCc11[0].val).toBeLessThanOrEqual(8);
    expect(Math.max(...earlyCc11.map((p) => p.val))).toBeGreaterThanOrEqual(80);

    engine.dispose();
    adapter.dispose();
  });

  it('10.4 isolates malformed scheduler events without aborting subsequent notes in the same beat and never emits exponentialRampToValueAtTime(0) or out-of-range MIDI', async () => {
    const expRampCalls: Array<{ value: number; endTime: number }> = [];
    const createParam = () => ({
      value: 1,
      setValueAtTime: () => {},
      linearRampToValueAtTime: () => {},
      setTargetAtTime: () => {},
      cancelScheduledValues: () => {},
      exponentialRampToValueAtTime: (value: number, endTime: number) => {
        expRampCalls.push({ value, endTime });
        if (!Number.isFinite(value) || value <= 0) {
          throw new RangeError(`exponentialRampToValueAtTime target must be > 0, got ${value}`);
        }
        if (!Number.isFinite(endTime) || endTime < 0) {
          throw new RangeError(`exponentialRampToValueAtTime endTime invalid: ${endTime}`);
        }
      },
    });
    const fakeCtx = {
      sampleRate: 48000,
      currentTime: 2.0,
      state: 'running',
      destination: {},
      createGain: () => ({ gain: createParam(), connect: () => {}, disconnect: () => {} }),
      createOscillator: () => ({
        type: 'sine',
        frequency: createParam(),
        detune: createParam(),
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {},
        onended: null,
      }),
      createBiquadFilter: () => ({
        type: 'lowpass',
        frequency: createParam(),
        Q: createParam(),
        connect: () => {},
        disconnect: () => {},
      }),
    } as unknown as AudioContext;

    const engine = new StudioAudioEngine();
    const param = fakeCtx.createGain().gain;
    (engine as any).safeExpRamp(fakeCtx, param, 0, -5, 1.0);
    (engine as any).safeExpRamp(fakeCtx, param, -0.5, Number.NaN, Number.NaN);
    (engine as any).safeExpRamp(fakeCtx, param, Number.NaN, 0.5, 2.0);
    expect(expRampCalls.length).toBe(3);
    for (const c of expRampCalls) {
      expect(c.value).toBeGreaterThanOrEqual(0.0001);
      expect(Number.isFinite(c.endTime)).toBe(true);
      expect(c.endTime).toBeGreaterThanOrEqual(2.0);
    }

    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_clamp',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    await adapter.attachAudioContext(fakeCtx);
    expect(() => {
      adapter.noteOn(55, Number.NaN, 0);
      adapter.noteOn(55, 999, 500);
      adapter.controlChange(55, -5, 999);
      adapter.noteOff(55, -10);
    }).not.toThrow();

    const dispatched: string[] = [];
    const origTrigger = (engine as any).triggerRealtimeVoice.bind(engine);
    let callCount = 0;
    (engine as any).triggerRealtimeVoice = (_ctx: AudioContext, item: any) => {
      callCount++;
      if (callCount === 1) {
        throw new Error('Simulated single-note fault');
      }
      dispatched.push(item.event.trackId);
    };

    const items = [
      { event: { trackId: 'bad_track' }, durSec: 0.5, midi: 60, style: 'standard' },
      { event: { trackId: 'vln1' }, durSec: 0.5, midi: 64, style: 'standard' },
      { event: { trackId: 'vc1' }, durSec: 0.5, midi: 48, style: 'standard' },
    ];
    for (const it of items) {
      try {
        (engine as any).triggerRealtimeVoice(fakeCtx, it, 2.1, 0);
      } catch (err) {
        (engine as any).logThrottledSchedulerError(`dispatch(${it.event.trackId})`, err);
      }
    }
    expect(dispatched).toEqual(['vln1', 'vc1']);
    (engine as any).triggerRealtimeVoice = origTrigger;

    engine.dispose();
    adapter.dispose();
  });

  it('10.5 routes published Symphony No. 1 (with return hall_bus .fx(true_stereo_hall_reverb)) into Tier 1 SF3 with zero orchestral bypass or 16-bit fallback', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const symphonyPath = path.resolve(process.cwd(), 'published/symphony-no-1-in-d-minor.txt');
    const symphonyCode = fs.readFileSync(symphonyPath, 'utf8');
    const parser = new DocumentParser();
    const score = parser.compile(symphonyCode);

    const engine = new StudioAudioEngine();
    const timeline = (engine as any).buildScheduledTimeline(score) as any[];
    expect(timeline.length).toBeGreaterThan(10000);
    expect((engine as any).timelineHasOrchestralTracks).toBe(true);

    const orchItems = timeline.filter((it) => it.enginePath === 'orchestra');
    expect(orchItems.length).toBeGreaterThan(15000);
    const bypassedOrch = orchItems.filter((it) => it.bypassOrchestraCore);
    expect(bypassedOrch.length).toBe(0);

    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_symph',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = {
      sampleRate: 48000,
      currentTime: 0,
      state: 'running',
      destination: {},
      createGain: () => ({ gain: { value: 1, setValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} }),
      createStereoPanner: () => ({ pan: { setValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} }),
    } as unknown as AudioContext;
    await adapter.attachAudioContext(fakeCtx);

    (engine as any).spessaAdapter = adapter;
    (engine as any).dryBus = fakeCtx.createGain();
    (engine as any).drumBus = fakeCtx.createGain();
    (engine as any).isPlaying = true;

    let fallback16BitCalls = 0;
    const origFallback = (engine as any).scheduleAcousticPianoVoice.bind(engine);
    (engine as any).scheduleAcousticPianoVoice = () => {
      fallback16BitCalls++;
    };

    const seenTracks = new Set<string>();
    const samples: any[] = [];
    for (const it of timeline) {
      const tid = it.event?.trackId;
      if (tid && !seenTracks.has(tid)) {
        seenTracks.add(tid);
        samples.push(it);
      }
    }
    expect(samples.length).toBeGreaterThanOrEqual(15);

    for (const it of samples) {
      (engine as any).triggerRealtimeVoice(fakeCtx, it, 0.002, 0);
    }
    await new Promise((r) => setTimeout(r, 40));

    expect(fallback16BitCalls).toBe(0);
    expect(mock.noteOnCalls.length).toBe(samples.length);
    expect(mock.programCalls.some((p) => p.prog === 47)).toBe(true);

    (engine as any).scheduleAcousticPianoVoice = origFallback;
    engine.dispose();
    adapter.dispose();
  });

  it('10.6 never blasts GM CC1 vibrato LFO on non-vibrato instruments and prevents stale legato .dim/.niente CC11 tails from muting the next note', async () => {
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_cc1',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = { sampleRate: 48000, currentTime: 0, destination: {} } as unknown as BaseAudioContext;
    await adapter.attachAudioContext(fakeCtx);

    const engine = new StudioAudioEngine();
    const queue: Array<{ delayMs: number; seq: number; fn: () => void }> = [];
    let seq = 0;
    const scheduleTimer = (fn: () => void, delayMs: number) => {
      const entry = { delayMs, seq: seq++, fn };
      queue.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    };

    engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'pno', physics: {} } as any,
        def: { id: 'pno', patch: 'acoustic_grand_piano' } as any,
        style: 'standard',
        patch: 'acoustic_grand_piano',
        sfInstrument: 'acoustic_grand_piano',
        startSec: 0.05,
        durSec: 0.5,
        freq: 440,
        midi: 69,
        amp: 0.9,
        pan: 0,
        normalizedVelocity: 0.85,
        startDynD: 0.95,
        endDynD: 0.95,
        startExprE: 1.0,
        endExprE: 1.0,
      } as any,
      0.05,
      0.5,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );

    engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'vln_vib', physics: { vibrato: true, vibratoMode: 'vib' } } as any,
        def: { id: 'vln_vib', patch: 'violin' } as any,
        style: 'standard',
        patch: 'violin',
        sfInstrument: 'violin',
        startSec: 0.05,
        durSec: 0.5,
        freq: 440,
        midi: 69,
        amp: 0.9,
        pan: -0.4,
        normalizedVelocity: 0.85,
        startDynD: 0.95,
        endDynD: 0.95,
        startExprE: 1.0,
        endExprE: 1.0,
        dynamicsState: { vibrato: 0.5 },
      } as any,
      0.05,
      0.5,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );

    const dimSched = engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'vc1', physics: { niente: true } } as any,
        def: { id: 'vc1', patch: 'cello' } as any,
        style: 'standard',
        patch: 'cello',
        sfInstrument: 'cello',
        startSec: 0.1,
        durSec: 1.0,
        freq: 220,
        midi: 57,
        amp: 0.85,
        pan: 0.3,
        normalizedVelocity: 0.75,
        startExprE: 0.85,
        endExprE: 0.0,
        swell: 'diminuendo',
        curveType: 'niente_out',
      } as any,
      0.1,
      1.0,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );
    engine.dispatchSpessaLiveNote(
      fakeCtx,
      {
        event: { trackId: 'vc1', physics: {} } as any,
        def: { id: 'vc1', patch: 'cello' } as any,
        style: 'standard',
        patch: 'cello',
        sfInstrument: 'cello',
        startSec: 0.6,
        durSec: 0.8,
        freq: 246.94,
        midi: 59,
        amp: 0.9,
        pan: 0.3,
        normalizedVelocity: 0.9,
        startExprE: 1.0,
        endExprE: 1.0,
      } as any,
      0.6,
      0.8,
      { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
    );

    queue.sort((a, b) => a.delayMs - b.delayMs || a.seq - b.seq);
    const vc1Cc11After600ms: number[] = [];
    for (const task of queue) {
      const beforeCc = mock.ccCalls.length;
      task.fn();
      if (task.delayMs >= 600) {
        for (let i = beforeCc; i < mock.ccCalls.length; i++) {
          if (mock.ccCalls[i].ch === dimSched!.channel && mock.ccCalls[i].cc === 11) {
            vc1Cc11After600ms.push(mock.ccCalls[i].val);
          }
        }
      }
    }

    const pnoCh = adapter.getTrackChannel('pno')!;
    const pnoCc1 = mock.ccCalls.filter((c) => c.ch === pnoCh && c.cc === 1);
    expect(pnoCc1.length).toBeGreaterThanOrEqual(1);
    expect(pnoCc1.every((c) => c.val === 0)).toBe(true);

    const vlnCh = adapter.getTrackChannel('vln_vib')!;
    const vlnCc1 = mock.ccCalls.filter((c) => c.ch === vlnCh && c.cc === 1);
    expect(vlnCc1.length).toBeGreaterThanOrEqual(1);
    expect(vlnCc1.every((c) => c.val >= 12 && c.val <= 36)).toBe(true);

    expect(vc1Cc11After600ms.length).toBeGreaterThanOrEqual(1);
    expect(vc1Cc11After600ms.every((v) => v >= 120)).toBe(true);

    engine.dispose();
    adapter.dispose();
  });

  it('10.7 enforces honest isLiveBankReady() on worklet failure, clean retry on subsequent attach, and valid live TIER1_SF3_MIRRORS', async () => {
    expect(TIER1_SF3_MIRRORS.some((u) => u.includes('MS%20Basic.sf3'))).toBe(false);
    expect(TIER1_SF3_MIRRORS.some((u) => u.includes('MuseScore_General.sf3'))).toBe(true);
    expect(TIER1_SF3_MIRRORS.some((u) => u.includes('GeneralUser-GS.sf2'))).toBe(true);

    let shouldFail = true;
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => {
        if (shouldFail) throw new Error('Simulated transient AudioWorklet init error');
        return mock.synth as any;
      },
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_retry',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });

    const fakeCtx = { sampleRate: 48000, currentTime: 0, destination: {} } as unknown as BaseAudioContext;
    const mode1 = await adapter.attachAudioContext(fakeCtx);
    expect(mode1).toBe('core-offline');
    expect(adapter.isLiveBankReady()).toBe(false);

    shouldFail = false;
    const mode2 = await adapter.attachAudioContext(fakeCtx);
    expect(mode2).toBe('worklet');
    expect(adapter.isLiveBankReady()).toBe(true);

    adapter.dispose();
  });

  it('10.8 dispatches a 48-track orchestral score with hall_bus true_stereo_hall_reverb, .niente swells, and chords into WorkletSynthesizer with zero 16-bit fallbacks and zero errors', async () => {
    const trackDefs: string[] = [];
    const m1Lines: string[] = [];
    const patches = [
      'piccolo', 'flute', 'oboe', 'english_horn', 'clarinet', 'bassoon',
      'french_horn', 'trumpet', 'trombone', 'tuba', 'orchestral_harp', 'celesta',
      'violin', 'viola', 'cello', 'contrabass',
    ];
    for (let i = 0; i < 48; i++) {
      const id = `t${i + 1}`;
      const patch = patches[i % patches.length];
      trackDefs.push(
        `  def ${id} "Orch ${i + 1}" style=standard patch="${patch}" vol=84 pan=${((i % 9) - 4) * 0.15} sends=@{ hall_bus: 0.35 }`
      );
      const note = i % 5 === 0 ? `d4:1.niente.cresc(0, 88)` : `[d4 f4]:2.mf a4:2.f`;
      m1Lines.push(`    ${id}: ${note} |`);
    }
    const bigScoreCode = `tenuto "6.0" {\n  meta @{ title: "48-Track Meridian Stress", tempo: 72, time: "4/4" }\n  return hall_bus "Concert Hall" .fx(true_stereo_hall_reverb, @{ decay: 2.9, mix: 1.0 })\n${trackDefs.join('\n')}\n  measure 1 {\n${m1Lines.join('\n')}\n  }\n}`;

    const parser = new DocumentParser();
    const score = parser.compile(bigScoreCode);
    const engine = new StudioAudioEngine();
    const timeline = (engine as any).buildScheduledTimeline(score) as any[];
    expect((engine as any).timelineHasOrchestralTracks).toBe(true);
    expect(timeline.every((it) => !it.bypassOrchestraCore)).toBe(true);

    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_48',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = {
      sampleRate: 48000,
      currentTime: 0,
      state: 'running',
      destination: {},
      createGain: () => ({ gain: { value: 1, setValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} }),
      createStereoPanner: () => ({ pan: { setValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} }),
    } as unknown as AudioContext;
    await adapter.attachAudioContext(fakeCtx);

    (engine as any).spessaAdapter = adapter;
    (engine as any).dryBus = fakeCtx.createGain();
    (engine as any).drumBus = fakeCtx.createGain();
    (engine as any).isPlaying = true;

    let fallback16BitCalls = 0;
    (engine as any).scheduleAcousticPianoVoice = () => {
      fallback16BitCalls++;
    };

    for (const it of timeline) {
      expect(() => {
        (engine as any).triggerRealtimeVoice(fakeCtx, it, 0.002, 0);
      }).not.toThrow();
    }
    await new Promise((r) => setTimeout(r, 40));

    expect(fallback16BitCalls).toBe(0);
    expect(mock.getChannelCount()).toBeGreaterThanOrEqual(49);
    expect(mock.noteOnCalls.length).toBe(timeline.length);
    expect(mock.noteOnCalls.some((n) => n.ch === 9)).toBe(false);

    engine.dispose();
    adapter.dispose();
  });

  it('10.9 releases stacked voices 1-to-1 across overlapping .trem chord chains so notes never stick after rest', async () => {
    const mock = createMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({
      sampleRate: 48000,
      dryOnly: true,
      workletSynthFactory: () => mock.synth as any,
    });
    await adapter.loadSoundBankFromArrayBuffer(buildMinimalValidSf2Buffer(), {
      id: 'ms_basic_trem_release',
      name: 'MS_Basic.sf3',
      source: 'buffer',
    });
    const fakeCtx = { sampleRate: 48000, currentTime: 0.0, destination: {} } as unknown as BaseAudioContext;
    await adapter.attachAudioContext(fakeCtx);

    const engine = new StudioAudioEngine();
    const queue: Array<{ delayMs: number; seq: number; fn: () => void }> = [];
    let seq = 0;
    const scheduleTimer = (fn: () => void, delayMs: number) => {
      const entry = { delayMs, seq: seq++, fn };
      queue.push(entry);
      return entry as unknown as ReturnType<typeof setTimeout>;
    };

    // Simulate 8 consecutive overlapping .trem slices (each 500ms spaced, 550ms plannedDurSec -> 50ms overlap)
    // across a 3-note violin chord [C#5=73, E5=76, A5=81], followed by silence.
    const chordMidis = [73, 76, 81];
    const sliceCount = 8;
    for (let s = 0; s < sliceCount; s++) {
      const startSec = 0.1 + s * 0.5;
      const durSec = s < sliceCount - 1 ? 0.55 : 0.5;
      for (const midi of chordMidis) {
        engine.dispatchSpessaLiveNote(
          fakeCtx,
          {
            event: { trackId: 'vln1', physics: { tremolo: true, legato: s > 0 } } as any,
            def: { id: 'vln1', patch: 'violin' } as any,
            style: 'standard',
            patch: 'violin',
            sfInstrument: 'violin',
            startSec,
            durSec,
            freq: 440,
            midi,
            amp: 0.9,
            pan: -0.5,
            normalizedVelocity: 0.9,
            startDynD: 0.85,
            endDynD: 0.95,
            startExprE: 0.9,
            endExprE: 0.95,
          } as any,
          startSec,
          durSec,
          { adapterOverride: adapter, scheduleTimer, allowWhenStopped: true }
        );
      }
    }

    queue.sort((a, b) => a.delayMs - b.delayMs || a.seq - b.seq);
    for (const task of queue) {
      task.fn();
    }

    // Strict 1-to-1 noteOn/noteOff parity per pitch (8 noteOns == 8 noteOffs per pitch, 24 total)
    expect(mock.noteOnCalls.length).toBe(sliceCount * chordMidis.length);
    expect(mock.noteOffCalls.length).toBe(sliceCount * chordMidis.length);
    for (const midi of chordMidis) {
      const ons = mock.noteOnCalls.filter((c) => c.midi === midi).length;
      const offs = mock.noteOffCalls.filter((c) => c.midi === midi).length;
      expect(ons).toBe(sliceCount);
      expect(offs).toBe(sliceCount);
    }

    engine.dispose();
    adapter.dispose();
  });
});

