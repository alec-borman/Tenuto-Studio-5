import React, { useMemo, useState, useRef, useEffect, useCallback, useId } from 'react';
import { CompiledScore } from '../parser/DocumentParser';
import { WindowedModulationSpec } from '../parser/ASTSerializer';
import { usePlaybackAutoHideTopBar } from '../utils/usePlaybackAutoHideTopBar';
import { IntervalTimeIndex, PlayheadBus, PlayheadSnapshot } from '../utils/IntervalTimeIndex';

export interface ChordSymbolInfo {
  rootLetter: string;
  rootAccidental: string;
  quality: string;
  slashBass?: string;
  fullText: string;
}

export interface GuitarStringState {
  stringNumber: number; // 6 (Low E) down to 1 (High E)
  fret: number | 'x';
  midi: number | null;
  noteLabel: string;
}

export interface GuitarVoicingDiagram {
  baseFret: number;
  strings: GuitarStringState[];
}

export interface ChordFlowSlice {
  index: number;
  measureNumber: number;
  startWhole: number;
  endWhole: number;
  durationWhole: number;
  midiNotes: number[];
  hasGlide: boolean;
  symbol: ChordSymbolInfo;
  guitar: GuitarVoicingDiagram;
}

export interface TrackedVoiceEvent {
  id: string;
  trackId: string;
  voiceId: string;
  color: string;
  startWhole: number;
  endWhole: number;
  durationWhole: number;
  startMidi: number;
  targetMidi: number;
  stringIndex: number; // 0 = High E (String 1) .. 5 = Low E (String 6)
  targetStringIndex: number;
  fret: number;
  targetFret: number;
  mpeBend?: number[];
  hasGlide: boolean;
  hasDetune: boolean;
  detunePct?: number;
  detuneMod?: WindowedModulationSpec;
  rawToken?: string;
}

export interface TabChordFlowViewProps {
  score: CompiledScore | null;
  events: any[];
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  rootKey?: string;
}

const CULL_OVERSCAN_PX = 200;
const SCROLL_HYSTERESIS_PX = 100;
const JSDOM_FALLBACK_VIEWPORT_W = 1200;
const MAX_MOUNTED_TAB_NOTES = 380;
const TAB_ACTIVE_POINT_OPTS = {
  inclusiveEnd: false,
  startEps: 1e-4,
  endEps: 1e-4,
} as const;

interface IndexedTrackData {
  index: IntervalTimeIndex<TrackedVoiceEvent>;
  initialItems: TrackedVoiceEvent[];
  effectiveMinMidi: number;
  effectiveMaxMidi: number;
}

interface RenderedTrajectorySvgItem {
  item: TrackedVoiceEvent;
  xStart: number;
  wPx: number;
  yStart: number;
  dPath: string;
  detuneWavePath: string;
  pitchText: string;
  badgeW: number;
}

function findActiveSliceIndex(chordSlices: ChordFlowSlice[], currentWhole: number): number {
  const n = chordSlices.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (chordSlices[mid].startWhole <= currentWhole) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate >= 0 && currentWhole < chordSlices[candidate].endWhole) {
    return candidate;
  }
  if (currentWhole >= chordSlices[n - 1].endWhole) {
    return n - 1;
  }
  return 0;
}

function hashStringFNV(h: number, str: string): number {
  let hash = h;
  for (let i = 0; i < str.length; i++) {
    hash = Math.imul(hash ^ str.charCodeAt(i), 16777619);
  }
  return hash;
}

function buildTrajectorySvgItem(
  item: TrackedVoiceEvent,
  effectiveHitZoneX: number,
  wholeNoteScale: number,
  trackMidiToY: (midiVal: number) => number,
  preferFlats: boolean
): RenderedTrajectorySvgItem {
  const xStart = effectiveHitZoneX + item.startWhole * wholeNoteScale;
  const xEnd = effectiveHitZoneX + item.endWhole * wholeNoteScale;
  const wPx = Math.max(4, xEnd - xStart - 1.5);
  const yStart = trackMidiToY(item.startMidi);

  let dPath = '';
  const numSteps = item.hasGlide ? 14 : 2;
  for (let s = 0; s <= numSteps; s++) {
    const u = s / numSteps;
    const wTime = item.startWhole + u * item.durationWhole;
    const x = xStart + u * wPx;
    const y = trackMidiToY(evaluateTrackedEventMidiAtWhole(item, wTime));
    dPath += `${s === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)} `;
  }

  let detuneWavePath = '';
  if (item.hasDetune && wPx > 14) {
    const sNorm = item.detuneMod?.startNorm ?? 0.0;
    const eNorm = item.detuneMod?.endNorm ?? 1.0;
    const waveSteps = 20;
    for (let w = 0; w <= waveSteps; w++) {
      const u = sNorm + (w / waveSteps) * (eNorm - sNorm);
      const x = xStart + u * wPx;
      const windowEnv = Math.sin((w / waveSteps) * Math.PI);
      const spreadPx =
        Math.sin(w * 1.6) *
        windowEnv *
        Math.min(7, 2.5 + ((item.detunePct ?? 75) / 100) * 4.5);
      const baseMidiAtU = evaluateTrackedEventMidiAtWhole(
        item,
        item.startWhole + u * item.durationWhole
      );
      const y = trackMidiToY(baseMidiAtU) + spreadPx;
      detuneWavePath += `${w === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)} `;
    }
  }

  const pitchText = formatMidiPitchDisplay(item.startMidi, preferFlats);
  const badgeW = Math.min(
    Math.max(12, wPx - 2),
    wPx >= 44 ? 40 : wPx >= 22 ? 20 : Math.max(10, wPx - 1)
  );

  return {
    item,
    xStart,
    wPx,
    yStart,
    dPath,
    detuneWavePath,
    pitchText,
    badgeW,
  };
}

export type GuitarScrollThemeId =
  | 'sunset_amber'
  | 'midnight_indigo'
  | 'emerald_forest'
  | 'violet_nebula'
  | 'crimson_velvet'
  | 'obsidian_slate'
  | 'custom';

export interface GuitarScrollPalette {
  id: GuitarScrollThemeId;
  label: string;
  primaryHex: string;
  backgroundGradient: string;
  headerBg: string;
  pillBg: string;
  playedLineColor: string;
}

export const GUITAR_SCROLL_THEMES: Record<
  Exclude<GuitarScrollThemeId, 'custom'>,
  GuitarScrollPalette
> = {
  sunset_amber: {
    id: 'sunset_amber',
    label: 'Sunset Amber',
    primaryHex: '#C85A17',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #C85A17 0%, #8F390A 48%, #4A1B04 100%)',
    headerBg: '#3B1503',
    pillBg: '#3B1503',
    playedLineColor: '#FFFFFF',
  },
  midnight_indigo: {
    id: 'midnight_indigo',
    label: 'Midnight Indigo',
    primaryHex: '#1D4ED8',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #1D4ED8 0%, #1E1B4B 52%, #090D16 100%)',
    headerBg: '#0F172A',
    pillBg: '#0F172A',
    playedLineColor: '#38BDF8',
  },
  emerald_forest: {
    id: 'emerald_forest',
    label: 'Emerald Stage',
    primaryHex: '#047857',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #047857 0%, #064E3B 50%, #022C22 100%)',
    headerBg: '#022C22',
    pillBg: '#022C22',
    playedLineColor: '#6EE7B7',
  },
  violet_nebula: {
    id: 'violet_nebula',
    label: 'Ultraviolet Nebula',
    primaryHex: '#6D28D9',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #6D28D9 0%, #4C1D95 50%, #1E1B4B 100%)',
    headerBg: '#2E1065',
    pillBg: '#2E1065',
    playedLineColor: '#E9D5FF',
  },
  crimson_velvet: {
    id: 'crimson_velvet',
    label: 'Crimson Velvet',
    primaryHex: '#BE123C',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #BE123C 0%, #881337 50%, #4C0519 100%)',
    headerBg: '#3B0714',
    pillBg: '#3B0714',
    playedLineColor: '#FDA4AF',
  },
  obsidian_slate: {
    id: 'obsidian_slate',
    label: 'Obsidian Studio',
    primaryHex: '#334155',
    backgroundGradient:
      'radial-gradient(circle at 38% 36%, #334155 0%, #0F172A 52%, #020617 100%)',
    headerBg: '#090D16',
    pillBg: '#090D16',
    playedLineColor: '#93C5FD',
  },
};

function scaleHexBrightness(hex: string, factor: number): string {
  const clean = (hex || '#C85A17').replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (isNaN(num)) return '#3B1503';
  const r = Math.max(0, Math.min(255, Math.round(((num >> 16) & 0xff) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((num >> 8) & 0xff) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((num & 0xff) * factor)));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`;
}

export function buildCustomGuitarScrollPalette(customHex: string): GuitarScrollPalette {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test((customHex || '').trim())
    ? customHex.trim().toUpperCase()
    : '#C85A17';
  const midHex = scaleHexBrightness(safeHex, 0.65);
  const deepHex = scaleHexBrightness(safeHex, 0.32);
  const headerHex = scaleHexBrightness(safeHex, 0.24);

  return {
    id: 'custom',
    label: `Custom (${safeHex})`,
    primaryHex: safeHex,
    backgroundGradient: `radial-gradient(circle at 38% 36%, ${safeHex} 0%, ${midHex} 48%, ${deepHex} 100%)`,
    headerBg: headerHex,
    pillBg: headerHex,
    playedLineColor: '#FFFFFF',
  };
}

const SCROLL_THEME_STORAGE_KEY = 'tenuto_guitar_scroll_theme_v1';
const SCROLL_HEX_STORAGE_KEY = 'tenuto_guitar_scroll_custom_hex_v1';

const FLAT_STEPS = [
  { letter: 'C', acc: '' },
  { letter: 'D', acc: '♭' },
  { letter: 'D', acc: '' },
  { letter: 'E', acc: '♭' },
  { letter: 'E', acc: '' },
  { letter: 'F', acc: '' },
  { letter: 'G', acc: '♭' },
  { letter: 'G', acc: '' },
  { letter: 'A', acc: '♭' },
  { letter: 'A', acc: '' },
  { letter: 'B', acc: '♭' },
  { letter: 'B', acc: '' },
];

const SHARP_STEPS = [
  { letter: 'C', acc: '' },
  { letter: 'C', acc: '♯' },
  { letter: 'D', acc: '' },
  { letter: 'D', acc: '♯' },
  { letter: 'E', acc: '' },
  { letter: 'F', acc: '' },
  { letter: 'F', acc: '♯' },
  { letter: 'G', acc: '' },
  { letter: 'G', acc: '♯' },
  { letter: 'A', acc: '' },
  { letter: 'A', acc: '♯' },
  { letter: 'B', acc: '' },
];

const TRACK_COLORS: Record<string, string> = {
  saws: '#FBBF24',
  fpad: '#F59E0B',
  pad: '#34D399',
  lead: '#38BDF8',
  alto_lead: '#38BDF8',
  reese: '#FB7185',
  sub: '#A78BFA',
  bass: '#F97316',
  pno: '#60A5FA',
  epno: '#818CF8',
  harp: '#2DD4BF',
  vln1: '#A78BFA',
  vln2: '#818CF8',
  vla: '#2DD4BF',
  vc: '#FBBF24',
  cb: '#FB923C',
  strings: '#F472B6',
  str_hi: '#38BDF8',
  str_lo: '#F97316',
  hn: '#FACC15',
  horns: '#FACC15',
  brass: '#F59E0B',
  tpt: '#F87171',
  tbn: '#FB923C',
  tba: '#F59E0B',
  fl: '#67E8F9',
  eh: '#5EEAD4',
  ob: '#5EEAD4',
  cl: '#93C5FD',
  choir: '#F472B6',
  low_choir: '#FBBF24',
  mid_oohs: '#F59E0B',
  nebula_vox: '#38BDF8',
  timp: '#FCA5A5',
  drums: '#FDA4AF',
};

const FALLBACK_COLORS = [
  '#FFFFFF',
  '#FDE047',
  '#67E8F9',
  '#6EE7B7',
  '#F9A8D4',
  '#C4B5FD',
  '#FDBA74',
];

function getInstrumentColor(trackId: string, idx: number = 0): string {
  const clean = (trackId || 'pno').toLowerCase();
  return TRACK_COLORS[clean] || FALLBACK_COLORS[idx % FALLBACK_COLORS.length];
}

// Standard 6-string guitar open MIDI pitches (Low E6 to High E1): E2(40), A2(45), D3(50), G3(55), B3(59), E4(64)
const STANDARD_GUITAR_OPEN_MIDI = [40, 45, 50, 55, 59, 64];

// Tab staff lines top-to-bottom (index 0 = String 1 High E4, index 5 = String 6 Low E2)
const TAB_STAFF_OPEN_MIDI_TOP_DOWN = [64, 59, 55, 50, 45, 40];
const TAB_STAFF_STRING_LABELS = ['e', 'B', 'G', 'D', 'A', 'E'];

export function foldMidiIntoGuitarRange(midi: number): number {
  let folded = Math.round(midi);
  while (folded < 40) folded += 12;
  while (folded > 86) folded -= 12;
  return folded;
}

export function formatMidiPitchDisplay(midi: number, preferFlats: boolean = false): string {
  const clamped = Math.max(12, Math.min(108, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const step = (preferFlats ? FLAT_STEPS : SHARP_STEPS)[clamped % 12];
  return `${step.letter}${step.acc}${octave}`;
}

export function formatPitchClassDisplay(
  pc: number,
  preferFlats: boolean = false
): {
  letter: string;
  acc: string;
  text: string;
} {
  const norm = ((Math.round(pc) % 12) + 12) % 12;
  const step = (preferFlats ? FLAT_STEPS : SHARP_STEPS)[norm];
  return { letter: step.letter, acc: step.acc, text: `${step.letter}${step.acc}` };
}

export function allocateNotesToTabStrings(
  midiNotes: number[]
): Map<number, { stringIndex: number; fret: number }> {
  const result = new Map<number, { stringIndex: number; fret: number }>();
  if (!midiNotes || midiNotes.length === 0) return result;

  const sortedLowToHigh = Array.from(new Set(midiNotes.map((m) => Math.round(m)))).sort(
    (a, b) => a - b
  );
  const usedStrings = new Set<number>();

  for (let i = 0; i < sortedLowToHigh.length; i++) {
    const rawMidi = sortedLowToHigh[i];
    const playableMidi = foldMidiIntoGuitarRange(rawMidi);
    let bestStringIdx = 5;
    let bestFret = Math.max(0, playableMidi - 40);
    let bestCost = Infinity;

    for (let sIdx = 0; sIdx < 6; sIdx++) {
      const openMidi = TAB_STAFF_OPEN_MIDI_TOP_DOWN[sIdx];
      const fret = playableMidi - openMidi;
      if (fret < 0 || fret > 22) continue;

      const penalty = usedStrings.has(sIdx) ? 100 : 0;
      const idealString = Math.max(0, Math.min(5, 5 - Math.floor((playableMidi - 40) / 5.5)));
      const cost =
        penalty + Math.abs(sIdx - idealString) * 3.0 + (fret > 12 ? (fret - 12) * 1.5 : 0);

      if (cost < bestCost) {
        bestCost = cost;
        bestStringIdx = sIdx;
        bestFret = fret;
      }
    }

    usedStrings.add(bestStringIdx);
    result.set(rawMidi, { stringIndex: bestStringIdx, fret: bestFret });
  }

  return result;
}

export function detectChordSymbol(
  midiNotes: number[],
  preferFlats: boolean = false
): ChordSymbolInfo {
  if (!midiNotes || midiNotes.length === 0) {
    return { rootLetter: '—', rootAccidental: '', quality: '', fullText: '—' };
  }

  const sorted = [...midiNotes].sort((a, b) => a - b);
  const bassPc = ((sorted[0] % 12) + 12) % 12;
  const uniquePcs = Array.from(new Set(sorted.map((m) => ((m % 12) + 12) % 12)));

  if (uniquePcs.length === 1) {
    const p = formatPitchClassDisplay(uniquePcs[0], preferFlats);
    return { rootLetter: p.letter, rootAccidental: p.acc, quality: '', fullText: p.text };
  }

  if (uniquePcs.length === 2) {
    const interval = (uniquePcs[1] - uniquePcs[0] + 12) % 12;
    const p0 = formatPitchClassDisplay(uniquePcs[0], preferFlats);
    const p1 = formatPitchClassDisplay(uniquePcs[1], preferFlats);
    if (interval === 7) return { rootLetter: p0.letter, rootAccidental: p0.acc, quality: '5', fullText: `${p0.text}5` };
    if (interval === 5) return { rootLetter: p1.letter, rootAccidental: p1.acc, quality: '5', fullText: `${p1.text}5` };
    if (interval === 3) return { rootLetter: p0.letter, rootAccidental: p0.acc, quality: 'm', fullText: `${p0.text}m` };
    if (interval === 4) return { rootLetter: p0.letter, rootAccidental: p0.acc, quality: '', fullText: p0.text };
  }

  const templates: Array<{
    intervals: number[];
    quality: string;
    scoreBonus: number;
  }> = [
    { intervals: [0, 4, 7, 11, 2], quality: 'maj9', scoreBonus: 1.42 },
    { intervals: [0, 3, 7, 10, 2], quality: 'm9', scoreBonus: 1.42 },
    { intervals: [0, 4, 7, 10, 2], quality: '9', scoreBonus: 1.4 },
    { intervals: [0, 4, 7, 11], quality: 'maj7', scoreBonus: 1.32 },
    { intervals: [0, 3, 7, 9], quality: 'm6', scoreBonus: 1.35 },
    { intervals: [0, 5, 7, 10], quality: '7sus', scoreBonus: 1.35 },
    { intervals: [0, 4, 7, 10], quality: '7', scoreBonus: 1.28 },
    { intervals: [0, 3, 7, 10], quality: 'm7', scoreBonus: 1.28 },
    { intervals: [0, 4, 7, 9], quality: '6', scoreBonus: 1.2 },
    { intervals: [0, 4, 7, 2], quality: 'add9', scoreBonus: 1.22 },
    { intervals: [0, 3, 7, 2], quality: 'm(add9)', scoreBonus: 1.22 },
    { intervals: [0, 3, 6, 10], quality: 'm7♭5', scoreBonus: 1.25 },
    { intervals: [0, 3, 6, 9], quality: 'dim7', scoreBonus: 1.25 },
    { intervals: [0, 4, 7], quality: '', scoreBonus: 1.15 },
    { intervals: [0, 3, 7], quality: 'm', scoreBonus: 1.15 },
    { intervals: [0, 5, 7], quality: 'sus4', scoreBonus: 1.1 },
    { intervals: [0, 2, 7], quality: 'sus2', scoreBonus: 1.1 },
    { intervals: [0, 3, 6], quality: 'dim', scoreBonus: 1.08 },
    { intervals: [0, 4, 8], quality: 'aug', scoreBonus: 1.08 },
  ];

  let bestRootPc = bassPc;
  let bestQuality = '';
  let bestScore = -Infinity;

  for (const candidateRoot of uniquePcs) {
    const relSet = new Set(uniquePcs.map((pc) => (pc - candidateRoot + 12) % 12));

    for (const tpl of templates) {
      let matched = 0;
      for (const req of tpl.intervals) {
        if (relSet.has(req)) matched++;
      }
      const coverage = matched / tpl.intervals.length;
      const unmatchedNotes = Math.max(0, uniquePcs.length - matched);
      const bassBonus = candidateRoot === bassPc ? 0.34 : 0;
      const totalScore = coverage * tpl.scoreBonus + bassBonus - unmatchedNotes * 0.16;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestRootPc = candidateRoot;
        bestQuality = tpl.quality;
      }
    }
  }

  const rootDisp = formatPitchClassDisplay(bestRootPc, preferFlats);
  const bassDisp = formatPitchClassDisplay(bassPc, preferFlats);

  const isSlashInversion = bestRootPc !== bassPc && uniquePcs.length >= 3;
  const slashBass = isSlashInversion ? bassDisp.text : undefined;
  const qualityWithSlash = slashBass ? `${bestQuality}/${slashBass}` : bestQuality;

  return {
    rootLetter: rootDisp.letter,
    rootAccidental: rootDisp.acc,
    quality: qualityWithSlash,
    slashBass,
    fullText: `${rootDisp.text}${qualityWithSlash}`,
  };
}

export function computeGuitarVoicing(
  midiNotes: number[],
  preferFlats: boolean = false
): GuitarVoicingDiagram {
  if (!midiNotes || midiNotes.length === 0) {
    return {
      baseFret: 1,
      strings: STANDARD_GUITAR_OPEN_MIDI.map((_, idx) => ({
        stringNumber: 6 - idx,
        fret: 'x',
        midi: null,
        noteLabel: '',
      })),
    };
  }

  const foldedNotes = Array.from(
    new Set(midiNotes.map((m) => foldMidiIntoGuitarRange(m)))
  ).sort((a, b) => a - b);

  const uniquePcs = Array.from(new Set(foldedNotes.map((m) => ((m % 12) + 12) % 12)));
  const bassNote = foldedNotes[0];

  const fretOn6 = bassNote - STANDARD_GUITAR_OPEN_MIDI[0];
  const fretOn5 = bassNote - STANDARD_GUITAR_OPEN_MIDI[1];
  let anchorFret = 1;
  if (fretOn6 >= 1 && fretOn6 <= 11) {
    anchorFret = fretOn6;
  } else if (fretOn5 >= 1 && fretOn5 <= 11) {
    anchorFret = fretOn5;
  } else {
    anchorFret = ((bassNote - 40) % 12 + 12) % 12 || 1;
  }

  const baseFret = anchorFret <= 3 ? 1 : Math.max(1, anchorFret - 1);

  const strings: GuitarStringState[] = [];
  let hasAtLeastOneFrettedString = false;

  for (let sIdx = 0; sIdx < 6; sIdx++) {
    const openMidi = STANDARD_GUITAR_OPEN_MIDI[sIdx];
    let bestFret: number | 'x' = 'x';
    let bestMidi: number | null = null;
    let minFretDist = Infinity;

    if (foldedNotes.length === 1) {
      const exactFret = bassNote - openMidi;
      if (
        !hasAtLeastOneFrettedString &&
        exactFret >= 0 &&
        exactFret >= baseFret - 1 &&
        exactFret <= baseFret + 4
      ) {
        bestFret = exactFret;
        bestMidi = bassNote;
        hasAtLeastOneFrettedString = true;
      }
    } else if (sIdx === 0) {
      const f = bassNote - openMidi;
      if (f >= 0 && f <= 15) {
        bestFret = f;
        bestMidi = bassNote;
        hasAtLeastOneFrettedString = true;
      }
    } else if (sIdx === 1 && foldedNotes.length >= 4 && foldedNotes[1] - foldedNotes[0] >= 6) {
      const f5 = foldedNotes[1] - openMidi;
      if (f5 >= baseFret && f5 <= baseFret + 4) {
        bestFret = f5;
        bestMidi = foldedNotes[1];
        hasAtLeastOneFrettedString = true;
      } else {
        bestFret = 'x';
      }
    } else {
      const minFretSearch = baseFret === 1 ? 0 : baseFret;
      for (let f = minFretSearch; f <= baseFret + 4; f++) {
        const candidateMidi = openMidi + f;
        const pc = ((candidateMidi % 12) + 12) % 12;
        if (uniquePcs.includes(pc)) {
          const dist = Math.abs(f - (baseFret + 1.5));
          if (dist < minFretDist) {
            minFretDist = dist;
            bestFret = f;
            bestMidi = candidateMidi;
            hasAtLeastOneFrettedString = true;
          }
        }
      }
    }

    const noteLabel =
      bestMidi !== null
        ? formatPitchClassDisplay(bestMidi % 12, preferFlats).text
        : '';

    strings.push({
      stringNumber: 6 - sIdx,
      fret: bestFret,
      midi: bestMidi,
      noteLabel,
    });
  }

  if (!hasAtLeastOneFrettedString && strings.length === 6) {
    const fallbackFret = Math.max(0, Math.min(12, ((bassNote - 40) % 12 + 12) % 12));
    const fallbackMidi = 40 + fallbackFret;
    strings[0] = {
      stringNumber: 6,
      fret: fallbackFret,
      midi: fallbackMidi,
      noteLabel: formatPitchClassDisplay(fallbackMidi % 12, preferFlats).text,
    };
  }

  return {
    baseFret,
    strings,
  };
}

export function extractCodeChordSlices(
  events: any[],
  preferFlats: boolean = false,
  selectedTrackId: string | null = null
): ChordFlowSlice[] {
  const source = events || [];
  if (source.length === 0) return [];

  interface CompactChordEvent {
    st: number;
    end: number;
    midi: number;
    measureNumber?: number;
    hasGlide: boolean;
  }

  const halfBarPointsSet = new Set<number>();
  const buckets = new Map<number, CompactChordEvent[]>();
  const longSpans: CompactChordEvent[] = [];
  let maxEndWhole = 0.5;
  let validCount = 0;

  for (let i = 0; i < source.length; i++) {
    const ev = source[i];
    if (!ev?.pitch || ev.pitch.isRest || ev.pitch.isSpacer || ev.pitch.midi <= 0) continue;
    if (selectedTrackId && (ev.trackId || 'pno') !== selectedTrackId) continue;
    if (!selectedTrackId && (ev.style === 'grid' || ev.pitch.gridKey)) continue;

    validCount++;
    const st = ev.startTime ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator) : 0;
    const dur = ev.duration ? ev.duration.numerator / Math.max(1, ev.duration.denominator) : 0.25;
    const end = st + dur;
    const qSt = Math.floor(st * 2) / 2;
    const qEnd = Math.ceil(end * 2) / 2;
    halfBarPointsSet.add(qSt);
    if (qEnd > maxEndWhole) maxEndWhole = qEnd;

    const rec: CompactChordEvent = {
      st,
      end,
      midi: Math.round(ev.pitch.midi),
      measureNumber: ev.measureNumber,
      hasGlide: (ev.physics?.glideMs ?? 0) > 0 || Boolean(ev.physics?.mpe?.bend),
    };

    const firstHb = Math.max(0, Math.floor(st * 2));
    const lastHb = Math.max(firstHb, Math.floor((end - 1e-4) * 2));
    if (lastHb - firstHb <= 32) {
      for (let hb = firstHb; hb <= lastHb; hb++) {
        let bucket = buckets.get(hb);
        if (!bucket) {
          bucket = [];
          buckets.set(hb, bucket);
        }
        bucket.push(rec);
      }
    } else {
      longSpans.push(rec);
    }
  }

  if (validCount === 0) return [];

  const sortedStarts = Array.from(halfBarPointsSet).sort((a, b) => a - b);
  const rawSlices: Array<{
    startWhole: number;
    endWhole: number;
    measureNumber: number;
    midiNotes: number[];
    hasGlide: boolean;
    symbol: ChordSymbolInfo;
  }> = [];

  for (let i = 0; i < sortedStarts.length; i++) {
    const sliceStart = sortedStarts[i];
    const sliceEnd =
      i + 1 < sortedStarts.length ? sortedStarts[i + 1] : Math.max(sliceStart + 0.5, maxEndWhole);
    if (sliceEnd - sliceStart < 1e-4) continue;

    const activeMidis = new Set<number>();
    let hasGlide = false;
    let measureNum = Math.floor(sliceStart) + 1;

    const hb0 = Math.round(sliceStart * 2);
    const bucket = buckets.get(hb0);
    if (bucket) {
      for (let j = 0; j < bucket.length; j++) {
        const rec = bucket[j];
        if (rec.st < sliceEnd - 1e-4 && rec.end > sliceStart + 1e-4) {
          activeMidis.add(rec.midi);
          if (rec.measureNumber) measureNum = rec.measureNumber;
          if (rec.hasGlide) hasGlide = true;
        }
      }
    }

    for (let j = 0; j < longSpans.length; j++) {
      const rec = longSpans[j];
      if (rec.st < sliceEnd - 1e-4 && rec.end > sliceStart + 1e-4) {
        activeMidis.add(rec.midi);
        if (rec.measureNumber) measureNum = rec.measureNumber;
        if (rec.hasGlide) hasGlide = true;
      }
    }

    if (activeMidis.size === 0) continue;
    const sortedMidis = Array.from(activeMidis).sort((a, b) => a - b);
    const sym = detectChordSymbol(sortedMidis, preferFlats);

    const prev = rawSlices[rawSlices.length - 1];
    if (
      prev &&
      prev.measureNumber === measureNum &&
      Math.abs(prev.endWhole - sliceStart) < 1e-4 &&
      prev.symbol.fullText === sym.fullText
    ) {
      prev.endWhole = sliceEnd;
      const prevLen = prev.midiNotes.length;
      const combined = new Set<number>(prev.midiNotes);
      for (let mIdx = 0; mIdx < sortedMidis.length; mIdx++) {
        combined.add(sortedMidis[mIdx]);
      }
      if (combined.size !== prevLen) {
        prev.midiNotes = Array.from(combined).sort((a, b) => a - b);
        prev.symbol = detectChordSymbol(prev.midiNotes, preferFlats);
      }
      if (hasGlide) prev.hasGlide = true;
    } else {
      rawSlices.push({
        startWhole: sliceStart,
        endWhole: sliceEnd,
        measureNumber: measureNum,
        midiNotes: sortedMidis,
        hasGlide,
        symbol: sym,
      });
    }
  }

  return rawSlices.map((rs, idx) => ({
    index: idx,
    measureNumber: rs.measureNumber,
    startWhole: rs.startWhole,
    endWhole: rs.endWhole,
    durationWhole: Math.max(0.25, rs.endWhole - rs.startWhole),
    midiNotes: rs.midiNotes,
    hasGlide: rs.hasGlide,
    symbol: rs.symbol,
    guitar: computeGuitarVoicing(rs.midiNotes, preferFlats),
  }));
}

/**
 * Builds per-instrument, per-voice note trajectory segments (`TrackedVoiceEvent[]`).
 * CRITICAL RULE: Notes stay 100% flat (`targetMidi === startMidi`) unless the note
 * explicitly carries `.detune(...)`, `.glide(...)`, or `.mpe(bend)`.
 */
export function buildTrueVoiceTrajectories(
  events: any[],
  selectedTrackId: string | null = null
): TrackedVoiceEvent[] {
  const valid = (events || []).filter((ev) => {
    if (!ev?.pitch || ev.pitch.isRest || ev.pitch.isSpacer || ev.pitch.midi <= 0) return false;
    if (selectedTrackId && (ev.trackId || 'pno') !== selectedTrackId) return false;
    return true;
  });

  const trackIndexMap = new Map<string, number>();
  const stepsByTrackVoice = new Map<
    string,
    Map<number, { startWhole: number; endWhole: number; notes: any[] }>
  >();

  for (const ev of valid) {
    const tId = ev.trackId || 'pno';
    if (!trackIndexMap.has(tId)) {
      trackIndexMap.set(tId, trackIndexMap.size);
    }
    const vId = ev.voiceId || 'v1';
    const key = `${tId}::${vId}`;

    let stepMap = stepsByTrackVoice.get(key);
    if (!stepMap) {
      stepMap = new Map();
      stepsByTrackVoice.set(key, stepMap);
    }

    const st = ev.startTime ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator) : 0;
    const dur = ev.duration ? ev.duration.numerator / Math.max(1, ev.duration.denominator) : 0.25;
    const endW = st + Math.max(0.03125, dur);
    const quantKey = Math.round(st * 1920);

    const existing = stepMap.get(quantKey);
    if (existing) {
      existing.notes.push(ev);
      if (endW > existing.endWhole) existing.endWhole = endW;
    } else {
      stepMap.set(quantKey, { startWhole: st, endWhole: endW, notes: [ev] });
    }
  }

  const trajectories: TrackedVoiceEvent[] = [];
  let globalId = 0;

  for (const [key, stepMap] of stepsByTrackVoice.entries()) {
    const steps = Array.from(stepMap.values()).sort((a, b) => a.startWhole - b.startWhole);
    const [trackId, voiceId] = key.split('::');
    const color = getInstrumentColor(trackId, trackIndexMap.get(trackId) ?? 0);

    for (let i = 0; i < steps.length; i++) {
      const currStep = steps[i];
      const nextStep = i + 1 < steps.length ? steps[i + 1] : null;
      const isContiguousToNext =
        nextStep !== null && Math.abs(nextStep.startWhole - currStep.endWhole) <= 0.08;

      const sortedCurr = [...currStep.notes].sort((a, b) => a.pitch.midi - b.pitch.midi);
      const sortedNext =
        isContiguousToNext && nextStep
          ? [...nextStep.notes].sort((a, b) => a.pitch.midi - b.pitch.midi)
          : [];

      const currStringMap = allocateNotesToTabStrings(
        sortedCurr.map((n) => Math.round(n.pitch.midi))
      );
      const nextStringMap =
        sortedNext.length > 0
          ? allocateNotesToTabStrings(sortedNext.map((n) => Math.round(n.pitch.midi)))
          : null;

      for (let vIdx = 0; vIdx < sortedCurr.length; vIdx++) {
        const ev = sortedCurr[vIdx];
        const st = ev.startTime ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator) : 0;
        const dur = ev.duration ? ev.duration.numerator / Math.max(1, ev.duration.denominator) : 0.25;
        const endW = st + Math.max(0.03125, dur);
        const startMidi = Math.round(ev.pitch.midi);

        const bendArr = ev.physics?.mpe?.bend;
        const hasDetune = Boolean(
          ev.physics?.detune !== undefined ||
            ev.physics?.detuneMod !== undefined ||
            ev.physics?.detuneCents !== undefined ||
            ev.physics?.detuneCentsMod !== undefined
        );
        const hasExplicitSlide =
          hasDetune ||
          (ev.physics?.glideMs ?? 0) > 0 ||
          Boolean(bendArr && bendArr.length > 1);

        let targetMidi = startMidi;
        if (bendArr && bendArr.length > 0) {
          targetMidi = startMidi + bendArr[bendArr.length - 1];
        } else if (hasExplicitSlide && sortedNext.length > 0) {
          const dstEv = sortedNext[Math.min(sortedNext.length - 1, vIdx)];
          if (dstEv) {
            targetMidi = Math.round(dstEv.pitch.midi);
          }
        }

        const currTab = currStringMap.get(startMidi) || { stringIndex: 3, fret: 0 };
        const nextTab =
          nextStringMap?.get(targetMidi) || {
            stringIndex: currTab.stringIndex,
            fret: Math.max(0, currTab.fret + (targetMidi - startMidi)),
          };

        trajectories.push({
          id: `traj-${globalId++}`,
          trackId,
          voiceId,
          color,
          startWhole: st,
          endWhole: endW,
          durationWhole: Math.max(0.03125, endW - st),
          startMidi,
          targetMidi,
          stringIndex: currTab.stringIndex,
          targetStringIndex: targetMidi !== startMidi ? nextTab.stringIndex : currTab.stringIndex,
          fret: currTab.fret,
          targetFret: targetMidi !== startMidi ? nextTab.fret : currTab.fret,
          mpeBend: bendArr,
          hasGlide: targetMidi !== startMidi || Boolean(hasExplicitSlide),
          hasDetune,
          detunePct: ev.physics?.detune ?? ev.physics?.detuneMod?.peak,
          detuneMod: ev.physics?.detuneMod,
          rawToken: ev.rawToken,
        });
      }
    }
  }

  return trajectories;
}

/**
 * Evaluates the MIDI pitch of a `TrackedVoiceEvent` at `wholeTime`.
 * Non-sliding notes return their exact `startMidi` across 100% of their duration.
 */
export function evaluateTrackedEventMidiAtWhole(
  item: TrackedVoiceEvent,
  wholeTime: number
): number {
  const u = Math.max(
    0,
    Math.min(1, (wholeTime - item.startWhole) / Math.max(1e-5, item.durationWhole))
  );

  if (item.mpeBend && item.mpeBend.length > 1) {
    const glideStartU = 0.78;
    if (
      item.mpeBend.length === 5 &&
      item.mpeBend[0] === 0 &&
      item.mpeBend[1] === 0 &&
      item.mpeBend[2] === 0 &&
      item.mpeBend[3] === 0
    ) {
      if (u <= glideStartU) return item.startMidi;
      const gU = (u - glideStartU) / (1 - glideStartU);
      const smooth = gU * gU * (3 - 2 * gU);
      return item.startMidi + item.mpeBend[4] * smooth;
    }

    const scaled = u * (item.mpeBend.length - 1);
    const i0 = Math.floor(scaled);
    const i1 = Math.min(item.mpeBend.length - 1, i0 + 1);
    const frac = scaled - i0;
    const smooth = frac * frac * (3 - 2 * frac);
    const bendSt = item.mpeBend[i0] + (item.mpeBend[i1] - item.mpeBend[i0]) * smooth;
    return item.startMidi + bendSt;
  }

  if (item.targetMidi !== item.startMidi) {
    const glideStartU = 0.78;
    if (u <= glideStartU) return item.startMidi;
    const gU = (u - glideStartU) / (1 - glideStartU);
    const smooth = gU * gU * (3 - 2 * gU);
    return item.startMidi + (item.targetMidi - item.startMidi) * smooth;
  }

  return item.startMidi;
}

const TabChordFlowView = React.memo(function TabChordFlowView({
  score,
  events = [],
  playheadBeat = 0,
  isPlaying = false,
  playheadBus,
  rootKey,
}: TabChordFlowViewProps) {
  const clipIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '_');
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1.0);
  const [syncedPlayheadWhole, setSyncedPlayheadWhole] = useState<number>(() =>
    playheadBus ? playheadBus.getSnapshot().wholeNote : Math.max(0, playheadBeat / 4)
  );
  const [scrollThemeId, setScrollThemeId] = useState<GuitarScrollThemeId>(() => {
    try {
      const saved = window.localStorage?.getItem(SCROLL_THEME_STORAGE_KEY) as GuitarScrollThemeId | null;
      if (saved && (saved === 'custom' || saved in GUITAR_SCROLL_THEMES)) {
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
    return 'sunset_amber';
  });

  const [customScrollHex, setCustomScrollHex] = useState<string>(() => {
    try {
      const savedHex = window.localStorage?.getItem(SCROLL_HEX_STORAGE_KEY);
      if (savedHex && /^#[0-9a-fA-F]{6}$/.test(savedHex)) {
        return savedHex;
      }
    } catch {
      // Ignore storage access errors
    }
    return '#C85A17';
  });

  const activePalette = useMemo<GuitarScrollPalette>(() => {
    if (scrollThemeId === 'custom') {
      return buildCustomGuitarScrollPalette(customScrollHex);
    }
    return GUITAR_SCROLL_THEMES[scrollThemeId] || GUITAR_SCROLL_THEMES.sunset_amber;
  }, [scrollThemeId, customScrollHex]);

  const handleSelectScrollTheme = (nextTheme: GuitarScrollThemeId) => {
    setScrollThemeId(nextTheme);
    try {
      window.localStorage?.setItem(SCROLL_THEME_STORAGE_KEY, nextTheme);
    } catch {
      // Ignore
    }
  };

  const handleCustomHexChange = (nextHex: string) => {
    setCustomScrollHex(nextHex);
    setScrollThemeId('custom');
    try {
      window.localStorage?.setItem(SCROLL_THEME_STORAGE_KEY, 'custom');
      window.localStorage?.setItem(SCROLL_HEX_STORAGE_KEY, nextHex);
    } catch {
      // Ignore
    }
  };
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const trackPillsRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isTiktokCleanHud, setIsTiktokCleanHud] = useState<boolean>(false);
  const { isTopBarHidden, revealTopBar } = usePlaybackAutoHideTopBar(Boolean(isPlaying));
  const [isIphonePortrait, setIsIphonePortrait] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem('tenuto_viewport_iphone15pro_v1') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const syncIphoneMode = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail && typeof detail.isIphonePortrait === 'boolean') {
        setIsIphonePortrait(detail.isIphonePortrait);
      } else {
        try {
          setIsIphonePortrait(
            window.localStorage?.getItem('tenuto_viewport_iphone15pro_v1') === 'true'
          );
        } catch {
          // Ignore storage errors
        }
      }
    };
    window.addEventListener('tenuto:iphone-viewport-change', syncIphoneMode);
    return () => window.removeEventListener('tenuto:iphone-viewport-change', syncIphoneMode);
  }, []);

  const handleToggleIphonePortraitInTab = useCallback(() => {
    setIsIphonePortrait((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem('tenuto_viewport_iphone15pro_v1', String(next));
        window.dispatchEvent(
          new CustomEvent('tenuto:iphone-viewport-change', {
            detail: { isIphonePortrait: next },
          })
        );
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      try {
        const shellEl = document.querySelector(
          '[data-testid="tenuto-app-viewport-shell"]'
        ) as HTMLElement | null;
        const targetEl = shellEl || containerRef.current;
        if (next && targetEl && typeof targetEl.requestFullscreen === 'function') {
          targetEl.requestFullscreen().catch(() => {});
        } else if (
          !next &&
          document.fullscreenElement &&
          typeof document.exitFullscreen === 'function'
        ) {
          document.exitFullscreen().catch(() => {});
        }
      } catch {
        // Ignore fullscreen API errors in headless/test environments
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onExitFullscreenEvent = () => {
      setIsFullscreen(false);
      setIsIphonePortrait(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
        setIsIphonePortrait(false);
        try {
          window.localStorage?.setItem('tenuto_viewport_iphone15pro_v1', 'false');
          window.dispatchEvent(
            new CustomEvent('tenuto:iphone-viewport-change', {
              detail: { isIphonePortrait: false },
            })
          );
          if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
            document.exitFullscreen().catch(() => {});
          }
        } catch {
          // Ignore errors
        }
      }
    };
    window.addEventListener('tenuto:exit-fullscreen', onExitFullscreenEvent);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('tenuto:exit-fullscreen', onExitFullscreenEvent);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const preferFlats = useMemo(() => {
    const k = (rootKey || score?.meta?.key || '').trim();
    if (['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm'].includes(k)) {
      return true;
    }
    return (events || []).some((ev) => /[a-g]b\d/i.test(ev?.rawToken || ''));
  }, [rootKey, score?.meta?.key, events]);

  const availableTracks = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; style?: string; patch?: string; count: number; color: string }
    >();
    for (const def of score?.defs || []) {
      if (def.isReturn) continue;
      map.set(def.id, {
        id: def.id,
        name: def.name || def.id,
        style: def.style,
        patch: def.patch,
        count: 0,
        color: getInstrumentColor(def.id, map.size),
      });
    }
    for (const ev of events || []) {
      if (!ev?.pitch || ev.pitch.isRest || ev.pitch.isSpacer) continue;
      const id = ev.trackId || 'pno';
      const existing = map.get(id);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(id, {
          id,
          name: id.toUpperCase(),
          style: ev.style,
          patch: ev.patch,
          count: 1,
          color: getInstrumentColor(id, map.size),
        });
      }
    }
    return Array.from(map.values());
  }, [score, events]);

  useEffect(() => {
    if (selectedTrackId && !availableTracks.some((t) => t.id === selectedTrackId)) {
      setSelectedTrackId(null);
    }
  }, [availableTracks, selectedTrackId]);

  // Desktop trackpad pinch-to-zoom AND mobile two-finger touch pinch-to-zoom
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    let initialPinchDistance: number | null = null;
    let initialPinchZoom: number = 1.0;

    const getTouchDistance = (touches: TouchList): number => {
      if (touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.hypot(dx, dy);
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        setZoomLevel((prev) => Math.max(0.25, Math.min(3.0, Number((prev * factor).toFixed(2)))));
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches && e.touches.length === 2) {
        const dist = getTouchDistance(e.touches);
        if (dist > 8) {
          initialPinchDistance = dist;
          setZoomLevel((currentZoom) => {
            initialPinchZoom = currentZoom;
            return currentZoom;
          });
        }
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches && e.touches.length === 2 && initialPinchDistance !== null && initialPinchDistance > 8) {
        if (e.cancelable) e.preventDefault();
        const currentDist = getTouchDistance(e.touches);
        if (currentDist > 8) {
          const ratio = currentDist / initialPinchDistance;
          const nextZoom = Math.max(0.25, Math.min(3.0, Number((initialPinchZoom * ratio).toFixed(2))));
          setZoomLevel(nextZoom);
        }
      }
    };

    const handleTouchEnd = () => {
      initialPinchDistance = null;
    };

    viewport.addEventListener('wheel', handleWheel, { passive: false });
    viewport.addEventListener('touchstart', handleTouchStart, { passive: true });
    viewport.addEventListener('touchmove', handleTouchMove, { passive: false });
    viewport.addEventListener('touchend', handleTouchEnd);
    viewport.addEventListener('touchcancel', handleTouchEnd);
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
      viewport.removeEventListener('touchstart', handleTouchStart);
      viewport.removeEventListener('touchmove', handleTouchMove);
      viewport.removeEventListener('touchend', handleTouchEnd);
      viewport.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  const visibleTracks = useMemo(() => {
    if (!selectedTrackId) return availableTracks;
    return availableTracks.filter((t) => t.id === selectedTrackId);
  }, [availableTracks, selectedTrackId]);

  const chordSlices = useMemo(
    () => extractCodeChordSlices(events, preferFlats, selectedTrackId),
    [events, preferFlats, selectedTrackId]
  );

  const allTrajectories = useMemo(
    () => buildTrueVoiceTrajectories(events, selectedTrackId),
    [events, selectedTrackId]
  );

  // Build O(1) measure -> chordSlice map (replaces O(M*S) `.find()` inside ruler loop)
  const measureToChordSlice = useMemo(() => {
    const map = new Map<number, ChordFlowSlice>();
    for (let i = 0; i < chordSlices.length; i++) {
      const s = chordSlices[i];
      const nearestM = Math.round(s.startWhole);
      if (nearestM >= 0 && Math.abs(s.startWhole - nearestM) < 0.26 && !map.has(nearestM)) {
        map.set(nearestM, s);
      }
    }
    return map;
  }, [chordSlices]);

  // Build per-track sorted IntervalTimeIndex + global IntervalTimeIndex ONCE per `[allTrajectories]`
  const { indexedTracksMap, globalTrajectoryIndex, initialGlobalItems, maxEndWhole } =
    useMemo(() => {
      const grouped = new Map<string, TrackedVoiceEvent[]>();
      const initialGlobal: TrackedVoiceEvent[] = [];
      let maxW = 4;

      for (let i = 0; i < allTrajectories.length; i++) {
        const item = allTrajectories[i];
        if (item.endWhole > maxW) maxW = item.endWhole;
        if (item.startWhole < 0.25) initialGlobal.push(item);
        let list = grouped.get(item.trackId);
        if (!list) {
          list = [];
          grouped.set(item.trackId, list);
        }
        list.push(item);
      }

      const trackMap = new Map<string, IndexedTrackData>();
      for (const [trackId, list] of grouped.entries()) {
        let tMinMidi = 127;
        let tMaxMidi = 0;
        const initialItems: TrackedVoiceEvent[] = [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (item.startMidi < tMinMidi) tMinMidi = item.startMidi;
          if (item.startMidi > tMaxMidi) tMaxMidi = item.startMidi;
          if (item.targetMidi < tMinMidi) tMinMidi = item.targetMidi;
          if (item.targetMidi > tMaxMidi) tMaxMidi = item.targetMidi;
          if (item.startWhole < 0.25) initialItems.push(item);
        }
        if (tMinMidi > tMaxMidi) {
          tMinMidi = 48;
          tMaxMidi = 72;
        }
        const midCenter = (tMinMidi + tMaxMidi) * 0.5;
        const halfRange = Math.max(6, (tMaxMidi - tMinMidi) * 0.5 + 2);
        trackMap.set(trackId, {
          index: new IntervalTimeIndex(
            list,
            (it) => it.startWhole,
            (it) => it.endWhole
          ),
          initialItems,
          effectiveMinMidi: midCenter - halfRange,
          effectiveMaxMidi: midCenter + halfRange,
        });
      }

      return {
        indexedTracksMap: trackMap,
        globalTrajectoryIndex: new IntervalTimeIndex<TrackedVoiceEvent>(
          allTrajectories,
          (it) => it.startWhole,
          (it) => it.endWhole
        ),
        initialGlobalItems: initialGlobal,
        maxEndWhole: maxW,
      };
    }, [allTrajectories]);

  const currentWhole = playheadBus ? syncedPlayheadWhole : Math.max(0, playheadBeat / 4);

  const activeSliceIndex = useMemo(
    () => findActiveSliceIndex(chordSlices, currentWhole),
    [chordSlices, currentWhole]
  );

  const activeSlice = chordSlices[activeSliceIndex];

  // In vertical iPhone 15 Pro portrait mode, collapse the 228px left blocker card to 0px
  // (replaced by a sleek full-width top ribbon above each track's 6-string tab highway)
  const headerWidthPx = isIphonePortrait ? 0 : 228;
  const effectiveHitZoneX = isIphonePortrait ? 56 : 0;
  // Minimum 96px per whole note (24px per quarter beat) so measures and beats never crush into unreadable stacks
  const wholeNoteScale = Math.max(96, Math.round(240 * zoomLevel));
  const isSingleTrackFocus = visibleTracks.length === 1;
  const isSingleOrPairTrack = visibleTracks.length <= 2;
  const staffHeightPx = isIphonePortrait
    ? isSingleOrPairTrack
      ? Math.max(228, Math.round(240 * zoomLevel))
      : Math.max(176, Math.round(188 * zoomLevel))
    : isSingleTrackFocus
      ? Math.max(180, Math.round(230 * zoomLevel))
      : Math.max(92, Math.round(128 * zoomLevel));
  const timelineWidthPx = Math.max(
    isIphonePortrait ? 393 : 720,
    Math.ceil(maxEndWhole * wholeNoteScale) + effectiveHitZoneX + 160
  );
  const playheadX = effectiveHitZoneX + currentWhole * wholeNoteScale;
  const livePlayheadX = playheadBus
    ? effectiveHitZoneX + playheadBus.getSnapshot().wholeNote * wholeNoteScale
    : playheadX;

  // Quantized horizontal viewport frustum culling state (jsdom fallback 1200 / 393)
  const [cullWindow, setCullWindow] = useState<{ scrollLeft: number; viewportW: number }>(() => ({
    scrollLeft: 0,
    viewportW: isIphonePortrait ? 393 : JSDOM_FALLBACK_VIEWPORT_W,
  }));
  const cachedViewportWRef = useRef<number>(
    isIphonePortrait ? 393 : JSDOM_FALLBACK_VIEWPORT_W
  );
  const scrollRafIdRef = useRef<number | null>(null);

  const commitViewportMetrics = useCallback(
    (rawScrollLeft: number, rawClientWidth: number, force: boolean = false) => {
      const fallbackW = isIphonePortrait ? 393 : JSDOM_FALLBACK_VIEWPORT_W;
      const nextW = rawClientWidth > 0 ? rawClientWidth : fallbackW;
      cachedViewportWRef.current = nextW;
      const safeScroll = rawScrollLeft > 0 ? rawScrollLeft : 0;
      const qScroll =
        safeScroll <= 0
          ? 0
          : Math.floor(safeScroll / SCROLL_HYSTERESIS_PX) * SCROLL_HYSTERESIS_PX;

      setCullWindow((prev) => {
        const widthChanged = Math.abs(nextW - prev.viewportW) >= 16;
        const scrollReset = safeScroll === 0 && prev.scrollLeft !== 0;
        const scrollMoved = Math.abs(safeScroll - prev.scrollLeft) >= SCROLL_HYSTERESIS_PX;
        if (!force && !widthChanged && !scrollReset && !scrollMoved) {
          return prev;
        }
        if (prev.scrollLeft === qScroll && prev.viewportW === nextW) {
          return prev;
        }
        return { scrollLeft: qScroll, viewportW: nextW };
      });
    },
    [isIphonePortrait]
  );

  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    commitViewportMetrics(viewport.scrollLeft, viewport.clientWidth, true);

    const handleScroll = () => {
      if (scrollRafIdRef.current !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        scrollRafIdRef.current = requestAnimationFrame(() => {
          scrollRafIdRef.current = null;
          const el = scrollViewportRef.current;
          if (!el) return;
          commitViewportMetrics(el.scrollLeft, cachedViewportWRef.current);
        });
      } else {
        commitViewportMetrics(viewport.scrollLeft, cachedViewportWRef.current);
      }
    };

    viewport.addEventListener('scroll', handleScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      try {
        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[0];
          const w = entry?.contentRect?.width || viewport.clientWidth;
          commitViewportMetrics(viewport.scrollLeft, w, true);
        });
        resizeObserver.observe(viewport);
      } catch {
        resizeObserver = null;
      }
    }

    return () => {
      viewport.removeEventListener('scroll', handleScroll);
      if (scrollRafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafIdRef.current);
        scrollRafIdRef.current = null;
      }
      resizeObserver?.disconnect();
    };
  }, [commitViewportMetrics]);

  const handleFitAll = useCallback(() => {
    const viewport = scrollViewportRef.current;
    const availW = (viewport?.clientWidth || (isIphonePortrait ? 393 : 760)) - headerWidthPx - 36;
    const availH = (viewport?.clientHeight || 460) - 48;

    const idealHoriz = availW / Math.max(1, maxEndWhole * 240);
    const idealVert = availH / Math.max(1, visibleTracks.length * 128);
    const fitted = Math.max(0.4, Math.min(2.5, Math.min(idealHoriz, idealVert)));
    setZoomLevel(Number(fitted.toFixed(2)));
    if (viewport) {
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
      commitViewportMetrics(0, cachedViewportWRef.current, true);
    }
  }, [maxEndWhole, visibleTracks.length, isIphonePortrait, headerWidthPx, commitViewportMetrics]);

  // Prop-driven auto-scroll fallback when `playheadBus` is omitted
  useEffect(() => {
    if (playheadBus) return;
    const el = scrollViewportRef.current;
    if (!el) return;
    if (!isPlaying && playheadBeat === 0) {
      if (el.scrollLeft !== 0) {
        el.scrollLeft = 0;
        commitViewportMetrics(0, cachedViewportWRef.current);
      }
      return;
    }
    if (isPlaying) {
      const viewportW = Math.max(1, cachedViewportWRef.current - headerWidthPx);
      const targetScroll = Math.max(
        0,
        playheadX - viewportW * (isIphonePortrait ? 0.22 : 0.35)
      );
      if (Math.abs(el.scrollLeft - targetScroll) > 0.25) {
        el.scrollLeft = targetScroll;
        commitViewportMetrics(targetScroll, cachedViewportWRef.current);
      }
    }
  }, [playheadBus, playheadX, isPlaying, playheadBeat, isIphonePortrait, headerWidthPx, commitViewportMetrics]);

  // Imperative DOM refs per track for 60-240 Hz PlayheadBus cursor & clipPath rect updates
  const trackDomRefs = useRef<
    Map<string, { playheadGroup: SVGGElement | null; clipRect: SVGRectElement | null }>
  >(new Map());
  const activeGlobalBufRef = useRef<TrackedVoiceEvent[]>([]);
  const lastChordSigRef = useRef<number>(-1);
  const effectiveHitZoneXRef = useRef(effectiveHitZoneX);
  effectiveHitZoneXRef.current = effectiveHitZoneX;
  const wholeNoteScaleRef = useRef(wholeNoteScale);
  wholeNoteScaleRef.current = wholeNoteScale;
  const headerWidthPxRef = useRef(headerWidthPx);
  headerWidthPxRef.current = headerWidthPx;
  const isIphonePortraitRef = useRef(isIphonePortrait);
  isIphonePortraitRef.current = isIphonePortrait;
  const globalTrajectoryIndexRef = useRef(globalTrajectoryIndex);
  globalTrajectoryIndexRef.current = globalTrajectoryIndex;

  const bindPlayheadGroup = useCallback(
    (trackId: string) => (el: SVGGElement | null) => {
      if (el) {
        const rec = trackDomRefs.current.get(trackId) ?? { playheadGroup: null, clipRect: null };
        rec.playheadGroup = el;
        trackDomRefs.current.set(trackId, rec);
      } else {
        const rec = trackDomRefs.current.get(trackId);
        if (rec) {
          rec.playheadGroup = null;
          if (!rec.clipRect) trackDomRefs.current.delete(trackId);
        }
      }
    },
    []
  );

  const bindClipRect = useCallback(
    (trackId: string) => (el: SVGRectElement | null) => {
      if (el) {
        const rec = trackDomRefs.current.get(trackId) ?? { playheadGroup: null, clipRect: null };
        rec.clipRect = el;
        trackDomRefs.current.set(trackId, rec);
      } else {
        const rec = trackDomRefs.current.get(trackId);
        if (rec) {
          rec.clipRect = null;
          if (!rec.playheadGroup) trackDomRefs.current.delete(trackId);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!playheadBus) return;
    lastChordSigRef.current = -1;

    const handleSnap = (snap: Readonly<PlayheadSnapshot>) => {
      const px = effectiveHitZoneXRef.current + snap.wholeNote * wholeNoteScaleRef.current;
      const pxStr = `translate(${px}, 0)`;
      const clipWStr = String(Math.max(0, px));

      for (const refs of trackDomRefs.current.values()) {
        if (refs.playheadGroup) {
          refs.playheadGroup.setAttribute('transform', pxStr);
        }
        if (refs.clipRect) {
          refs.clipRect.setAttribute('width', clipWStr);
        }
      }

      const scrollEl = scrollViewportRef.current;
      if (scrollEl) {
        if (!snap.isPlaying && snap.quarterBeat === 0) {
          if (scrollEl.scrollLeft !== 0) {
            scrollEl.scrollLeft = 0;
            commitViewportMetrics(0, cachedViewportWRef.current);
          }
        } else if (snap.isPlaying) {
          const vw = Math.max(1, cachedViewportWRef.current - headerWidthPxRef.current);
          const targetScroll = Math.max(
            0,
            px - vw * (isIphonePortraitRef.current ? 0.22 : 0.35)
          );
          if (Math.abs(scrollEl.scrollLeft - targetScroll) > 0.25) {
            scrollEl.scrollLeft = targetScroll;
            commitViewportMetrics(targetScroll, cachedViewportWRef.current);
          }
        }
      }

      // Gate React chord/fretboard/orb updates via FNV-1a signature of active items + measure + glide step
      const buf = activeGlobalBufRef.current;
      const count = globalTrajectoryIndexRef.current.queryPointInto(
        snap.wholeNote,
        buf,
        TAB_ACTIVE_POINT_OPTS
      );
      let hash = 2166136261;
      hash = Math.imul(hash ^ snap.measureNumber, 16777619);
      hash = Math.imul(hash ^ count, 16777619);
      let anyHasGlide = false;
      for (let i = 0; i < count; i++) {
        hash = hashStringFNV(hash, buf[i].id);
        if (buf[i].hasGlide) anyHasGlide = true;
      }
      if (anyHasGlide) {
        hash = Math.imul(hash ^ Math.round(snap.quarterBeat * 8), 16777619);
      }
      hash = Math.imul(hash ^ (px >= 42 ? 1 : 0), 16777619);
      hash = Math.imul(hash ^ snap.generation, 16777619) >>> 0;

      if (hash !== lastChordSigRef.current) {
        lastChordSigRef.current = hash;
        setSyncedPlayheadWhole(snap.wholeNote);
      }
    };

    const unsub = playheadBus.subscribeFrame(handleSnap, true);
    return unsub;
  }, [playheadBus, globalTrajectoryIndex, commitViewportMetrics]);

  const activeGlobalItems = useMemo(() => {
    const active = globalTrajectoryIndex.queryPoint(currentWhole, TAB_ACTIVE_POINT_OPTS);
    return active.length > 0 ? active : initialGlobalItems;
  }, [globalTrajectoryIndex, initialGlobalItems, currentWhole]);

  // Use each active note's written `startMidi` for harmonic chord detection so mid-glide
  // passing frequencies never produce false chord symbols like Emaj7 at M8:4
  const livePlayheadMidis = useMemo(() => {
    const pitched = activeGlobalItems.filter((item) => item.trackId !== 'drums');
    const source = pitched.length > 0 ? pitched : activeGlobalItems;
    if (source.length > 0) {
      return Array.from(new Set<number>(source.map((it) => Math.round(it.startMidi)))).sort(
        (a, b) => a - b
      );
    }
    return activeSlice?.midiNotes || [];
  }, [activeGlobalItems, activeSlice]);

  const liveSymbol = useMemo(
    () =>
      livePlayheadMidis.length > 0
        ? detectChordSymbol(livePlayheadMidis, preferFlats)
        : activeSlice?.symbol,
    [livePlayheadMidis, preferFlats, activeSlice]
  );

  const liveGuitar = useMemo(
    () =>
      livePlayheadMidis.length > 0
        ? computeGuitarVoicing(livePlayheadMidis, preferFlats)
        : activeSlice?.guitar,
    [livePlayheadMidis, preferFlats, activeSlice]
  );

  // Unified horizontal frustum window & strict two-pass global 380-note cap across all visible tracks
  const {
    cullMinX,
    cullMaxX,
    visWidth,
    culledMeasures,
    culledBeats,
    culledTrackGeometry,
  } = useMemo(() => {
    const visibleTimelineW = Math.max(1, cullWindow.viewportW - headerWidthPx);
    const minX = Math.max(0, cullWindow.scrollLeft - CULL_OVERSCAN_PX);
    const maxX = Math.min(timelineWidthPx, cullWindow.scrollLeft + visibleTimelineW + CULL_OVERSCAN_PX);
    const width = Math.max(1, Math.ceil(maxX - minX));
    const visMinWhole = Math.max(0, (minX - effectiveHitZoneX) / wholeNoteScale);
    const visMaxWhole = Math.max(0, (maxX - effectiveHitZoneX) / wholeNoteScale);

    const maxMeasureIdx = Math.ceil(maxEndWhole);
    const firstM = Math.max(0, Math.floor(visMinWhole));
    const lastM = Math.min(maxMeasureIdx, Math.ceil(visMaxWhole));
    const measures: number[] = [];
    for (let m = firstM; m <= lastM; m++) {
      measures.push(m);
    }

    const totalBeats = Math.ceil(maxEndWhole * 4);
    const firstB = Math.max(0, Math.floor(visMinWhole * 4));
    const lastB = Math.min(totalBeats - 1, Math.ceil(visMaxWhole * 4));
    const beats: number[] = [];
    for (let b = firstB; b <= lastB; b++) {
      beats.push(b);
    }

    // Step 1: Frustum-query each visible track via its O(log N + K) IntervalTimeIndex
    const rawPerTrack = new Map<string, TrackedVoiceEvent[]>();
    let totalRaw = 0;
    const nonEmptyTrackIds: string[] = [];

    for (let i = 0; i < visibleTracks.length; i++) {
      const track = visibleTracks[i];
      const tData = indexedTracksMap.get(track.id);
      const queried = tData ? tData.index.queryRange(visMinWhole, visMaxWhole) : [];
      rawPerTrack.set(track.id, queried);
      totalRaw += queried.length;
      if (queried.length > 0) {
        nonEmptyTrackIds.push(track.id);
      }
    }

    // Step 2: Strict global 380-note cap (two-pass allocator guaranteeing sum <= 380 < 400)
    const quotas = new Map<string, number>();
    if (totalRaw <= MAX_MOUNTED_TAB_NOTES) {
      for (const [tId, arr] of rawPerTrack.entries()) {
        quotas.set(tId, arr.length);
      }
    } else {
      let remaining = MAX_MOUNTED_TAB_NOTES;
      const baseEach = nonEmptyTrackIds.length <= MAX_MOUNTED_TAB_NOTES ? 1 : 0;

      // Pass 1: base allocation of 1 note per non-empty track (up to remaining)
      for (let i = 0; i < nonEmptyTrackIds.length; i++) {
        const tId = nonEmptyTrackIds[i];
        const alloc = Math.min(baseEach, remaining);
        quotas.set(tId, alloc);
        remaining -= alloc;
      }

      // Pass 2: proportional allocation of remaining budget strictly clamped to `remaining`
      let surplusTotal = 0;
      for (let i = 0; i < nonEmptyTrackIds.length; i++) {
        const tId = nonEmptyTrackIds[i];
        const arrLen = rawPerTrack.get(tId)!.length;
        const base = quotas.get(tId) ?? 0;
        if (arrLen > base) surplusTotal += arrLen - base;
      }

      if (remaining > 0 && surplusTotal > 0) {
        for (let i = 0; i < nonEmptyTrackIds.length && remaining > 0; i++) {
          const tId = nonEmptyTrackIds[i];
          const arrLen = rawPerTrack.get(tId)!.length;
          const base = quotas.get(tId) ?? 0;
          const need = arrLen - base;
          if (need <= 0) continue;
          const share = Math.min(need, remaining, Math.floor((need / surplusTotal) * remaining));
          if (share > 0) {
            quotas.set(tId, base + share);
            remaining -= share;
          }
        }
        // Distribute any rounding remainder 1-by-1 without ever exceeding MAX_MOUNTED_TAB_NOTES
        for (let i = 0; i < nonEmptyTrackIds.length && remaining > 0; i++) {
          const tId = nonEmptyTrackIds[i];
          const arrLen = rawPerTrack.get(tId)!.length;
          const cur = quotas.get(tId) ?? 0;
          if (cur < arrLen) {
            quotas.set(tId, cur + 1);
            remaining--;
          }
        }
      }
    }

    // Step 3: Lazy SVG path generation ONLY on the <= 380 culled items
    const topPad = 16;
    const bottomPad = 16;
    const usableH = Math.max(44, staffHeightPx - topPad - bottomPad);
    const geomByTrack = new Map<
      string,
      {
        effectiveMinMidi: number;
        effectiveMaxMidi: number;
        renderedItems: RenderedTrajectorySvgItem[];
      }
    >();

    for (let i = 0; i < visibleTracks.length; i++) {
      const track = visibleTracks[i];
      const tData = indexedTracksMap.get(track.id);
      const effectiveMinMidi = tData?.effectiveMinMidi ?? 48;
      const effectiveMaxMidi = tData?.effectiveMaxMidi ?? 72;
      const rawItems = rawPerTrack.get(track.id) || [];
      const quota = quotas.get(track.id) ?? 0;

      const trackMidiToY = (midiVal: number): number => {
        const norm =
          (midiVal - effectiveMinMidi) / Math.max(1, effectiveMaxMidi - effectiveMinMidi);
        const clampedNorm = Math.max(0, Math.min(1, norm));
        return Number((topPad + (1 - clampedNorm) * usableH).toFixed(1));
      };

      const renderedItems: RenderedTrajectorySvgItem[] = [];
      if (quota >= rawItems.length) {
        for (let k = 0; k < rawItems.length; k++) {
          renderedItems.push(
            buildTrajectorySvgItem(
              rawItems[k],
              effectiveHitZoneX,
              wholeNoteScale,
              trackMidiToY,
              preferFlats
            )
          );
        }
      } else if (quota > 0) {
        const ratio = rawItems.length / quota;
        for (let k = 0; k < quota; k++) {
          const picked = rawItems[Math.floor(k * ratio)];
          renderedItems.push(
            buildTrajectorySvgItem(
              picked,
              effectiveHitZoneX,
              wholeNoteScale,
              trackMidiToY,
              preferFlats
            )
          );
        }
      }

      geomByTrack.set(track.id, {
        effectiveMinMidi,
        effectiveMaxMidi,
        renderedItems,
      });
    }

    return {
      cullMinX: minX,
      cullMaxX: maxX,
      visWidth: width,
      culledMeasures: measures,
      culledBeats: beats,
      culledTrackGeometry: geomByTrack,
    };
  }, [
    cullWindow,
    headerWidthPx,
    timelineWidthPx,
    effectiveHitZoneX,
    wholeNoteScale,
    maxEndWhole,
    visibleTracks,
    indexedTracksMap,
    staffHeightPx,
    preferFlats,
  ]);

  // Per-track memoization cache for chord symbol / guitar voicing by sorted MIDI key
  const trackHarmonyCacheRef = useRef<
    Map<string, { symbol: ChordSymbolInfo | null; guitar: GuitarVoicingDiagram }>
  >(new Map());
  useEffect(() => {
    trackHarmonyCacheRef.current.clear();
  }, [preferFlats]);

  let globalOrbCounter = 0;

  return (
    <div
      ref={containerRef}
      data-testid="tab-chord-flow-view"
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      data-viewport-mode={isIphonePortrait ? 'iphone-15-pro-portrait' : 'desktop-landscape'}
      data-native-resolution={isIphonePortrait ? '1179x2556' : 'desktop'}
      data-tiktok-clean-hud={isTiktokCleanHud ? 'true' : 'false'}
      data-topbar-hidden={isTopBarHidden ? 'true' : 'false'}
      data-vertical-lock="true"
      data-scroll-theme={activePalette.id}
      onWheel={revealTopBar}
      style={{
        background: activePalette.backgroundGradient,
        willChange: 'transform, contents',
        overflowAnchor: 'none',
        ...(isIphonePortrait && isFullscreen
          ? { width: '393px', height: '852px', maxWidth: '393px', maxHeight: '852px' }
          : {}),
      }}
      className={`flex flex-col justify-between text-amber-50 overflow-hidden relative select-none no-scrollbar [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] ${
        isFullscreen
          ? isIphonePortrait
            ? 'fixed inset-0 z-50 w-full h-full mx-auto shadow-2xl'
            : 'fixed inset-0 z-50 w-screen h-screen'
          : 'w-full h-full'
      }`}
    >
      <div
        data-testid="top-bar-hover-zone"
        onMouseEnter={revealTopBar}
        onMouseMove={revealTopBar}
        className={`sticky top-0 left-0 right-0 h-5 -mb-5 z-[70] ${
          isTopBarHidden ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      />

      {(isFullscreen || isIphonePortrait) && (
        <div
          className={`sr-only ${
            isTopBarHidden ? 'opacity-0 -translate-y-4 pointer-events-none' : 'opacity-100 translate-y-0'
          }`}
        >
          {isIphonePortrait && (
            <button
              type="button"
              data-testid="tab-undo-rotation-btn"
              aria-label="Undo Rotation from Tab View"
              onClick={handleToggleIphonePortraitInTab}
              className="px-2 py-0.5 text-[11px] font-mono font-bold rounded-full bg-cyan-400 text-black hover:bg-cyan-300 cursor-pointer"
            >
              ↺ Undo Rotation
            </button>
          )}
          {isFullscreen && (
            <button
              type="button"
              data-testid="tab-exit-fullscreen-overlay-btn"
              aria-label="Exit Fullscreen Tab View"
              onClick={toggleFullscreen}
              className="px-2 py-0.5 text-[11px] font-mono font-bold rounded-full bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
            >
              ✕ Exit Fullscreen (Esc)
            </button>
          )}
        </div>
      )}

      {/* Top Control Bar (Auto-Hides on Playback Start; Reveals on Top Mouse Hover or Touchpad Scroll) */}
      <div
        data-testid="tab-top-control-bar"
        data-topbar-hidden={isTopBarHidden ? 'true' : 'false'}
        onMouseEnter={revealTopBar}
        onMouseMove={revealTopBar}
        className={
          isIphonePortrait || isFullscreen
            ? 'sr-only'
            : isTopBarHidden
              ? 'max-h-0 opacity-0 overflow-hidden py-0 border-0 pointer-events-none transition-all duration-200'
              : 'bg-black/40 border-b border-amber-300/20 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-1.5 shrink-0 z-20 transition-all duration-200'
        }
      >
        {!isTiktokCleanHud && (
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedTrackId(null)}
              className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold shrink-0 cursor-pointer border transition-colors ${
                selectedTrackId === null
                  ? 'bg-white text-amber-950 border-white shadow-xs'
                  : 'bg-black/40 text-amber-100/85 border-amber-300/25 hover:bg-black/60'
              }`}
            >
              All ({availableTracks.length})
            </button>

            <select
              aria-label="Chord Flow Track Filter"
              value={selectedTrackId || ''}
              onChange={(e) => {
                const val = e.target.value || null;
                setSelectedTrackId(val);
              }}
              className={`bg-black/45 border border-amber-300/35 text-amber-100 text-[11px] font-mono rounded px-1.5 py-0.5 outline-none cursor-pointer shrink-0 ${
                isIphonePortrait ? 'max-w-[135px] truncate' : ''
              }`}
            >
              <option value="">All Instruments ({availableTracks.length})</option>
              {availableTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.id} • {t.count}n)
                </option>
              ))}
            </select>

            {availableTracks.length > 3 && !isIphonePortrait && (
              <button
                type="button"
                aria-label="Scroll Tab Tracks Left"
                onClick={() =>
                  trackPillsRef.current?.scrollBy({ left: -180, behavior: 'smooth' })
                }
                className="px-1.5 py-0.5 rounded bg-black/40 border border-amber-300/25 text-amber-100 hover:bg-black/60 text-[10px] font-mono cursor-pointer shrink-0"
                title="Scroll instrument list left"
              >
                ◀
              </button>
            )}

            <div
              ref={trackPillsRef}
              className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5 min-w-0 max-w-full"
            >
              {availableTracks.map((trk) => {
                const isSel = selectedTrackId === trk.id;
                return (
                  <button
                    key={trk.id}
                    type="button"
                    aria-label={`Filter chord flow by ${trk.id}`}
                    onClick={() => setSelectedTrackId(isSel ? null : trk.id)}
                    className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono shrink-0 cursor-pointer border transition-colors ${
                      isSel
                        ? 'bg-amber-100 text-amber-950 border-white font-bold shadow-xs'
                        : 'bg-black/35 text-amber-100/85 border-amber-300/20 hover:bg-black/55'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: trk.color }}
                    />
                    <span>{trk.id}</span>
                    <span className="opacity-65">({trk.count})</span>
                  </button>
                );
              })}
            </div>

            {availableTracks.length > 3 && !isIphonePortrait && (
              <button
                type="button"
                aria-label="Scroll Tab Tracks Right"
                onClick={() =>
                  trackPillsRef.current?.scrollBy({ left: 180, behavior: 'smooth' })
                }
                className="px-1.5 py-0.5 rounded bg-black/40 border border-amber-300/25 text-amber-100 hover:bg-black/60 text-[10px] font-mono cursor-pointer shrink-0"
                title="Scroll instrument list right"
              >
                ▶
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 shrink-0 ml-auto">
          {!isTiktokCleanHud && (
            <>
              {/* Guitar Scroll Color Theme Selector + Custom Hex Color Picker */}
              <div className="flex items-center gap-1 bg-black/45 border border-amber-300/30 rounded px-1.5 py-0.5 font-mono">
                <span className="text-[10px] text-amber-200/90 hidden sm:inline">
                  Scroll Color:
                </span>
                <select
                  aria-label="Guitar Scroll Color Theme"
                  value={scrollThemeId}
                  onChange={(e) =>
                    handleSelectScrollTheme(e.target.value as GuitarScrollThemeId)
                  }
                  className={`bg-black/50 border border-amber-300/30 text-amber-100 text-[11px] rounded px-1 py-0.5 outline-none cursor-pointer ${
                    isIphonePortrait ? 'max-w-[112px] truncate' : ''
                  }`}
                  title="Change Guitar Scroll Background & Staff Color Theme"
                >
                  {Object.values(GUITAR_SCROLL_THEMES).map((thm) => (
                    <option key={thm.id} value={thm.id}>
                      {thm.label}
                    </option>
                  ))}
                  <option value="custom">Custom Color ({customScrollHex})</option>
                </select>
                <input
                  type="color"
                  aria-label="Custom Guitar Scroll Color"
                  value={activePalette.primaryHex}
                  onChange={(e) => handleCustomHexChange(e.target.value)}
                  className="w-4 h-4 rounded border border-amber-200/40 bg-transparent cursor-pointer p-0"
                  title="Pick Custom Guitar Scroll Color"
                />
              </div>

              <div className="flex items-center gap-0.5 shrink-0 bg-black/45 border border-amber-300/30 rounded px-1 py-0.5 font-mono">
                <button
                  type="button"
                  aria-label="Tab Zoom Out"
                  onClick={() =>
                    setZoomLevel((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))
                  }
                  className="text-amber-200 hover:text-white px-1 py-0.5 text-xs font-bold cursor-pointer"
                  title="Zoom Out (or Pinch In on Trackpad)"
                >
                  -
                </button>
                <button
                  type="button"
                  aria-label="Tab Reset Zoom"
                  onClick={() => setZoomLevel(1.0)}
                  className="text-amber-100 hover:text-white px-1 py-0.5 text-[10px] cursor-pointer min-w-[38px] text-center"
                  title="Reset Zoom to 100%"
                >
                  {Math.round(zoomLevel * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Tab Zoom In"
                  onClick={() =>
                    setZoomLevel((z) => Math.min(3.0, Number((z + 0.15).toFixed(2))))
                  }
                  className="text-amber-200 hover:text-white px-1 py-0.5 text-xs font-bold cursor-pointer"
                  title="Zoom In (or Pinch Out on Trackpad)"
                >
                  +
                </button>
                <div className="w-px h-3.5 bg-amber-300/25 mx-0.5" />
                <button
                  type="button"
                  aria-label="Fit All Tab View"
                  onClick={handleFitAll}
                  className="text-emerald-300 hover:text-emerald-200 px-1 py-0.5 text-[10px] font-semibold cursor-pointer"
                  title="Fit all instrument tab staves and measures into view"
                >
                  Fit All
                </button>
              </div>
            </>
          )}

          <button
            type="button"
            data-testid="tab-tiktok-hud-btn"
            aria-label="Toggle Clean TikTok Recording HUD"
            aria-pressed={isTiktokCleanHud}
            onClick={() => setIsTiktokCleanHud((prev) => !prev)}
            className={`px-2 py-0.5 text-[11px] font-mono rounded border cursor-pointer transition-colors shrink-0 ${
              isTiktokCleanHud
                ? 'bg-pink-500/30 border-pink-300 text-pink-100 font-bold'
                : 'bg-black/45 border-amber-300/30 text-amber-100 hover:bg-amber-500/20'
            }`}
            title="Hide secondary toolbars for clean 9:16 vertical screen capture"
          >
            {isTiktokCleanHud ? 'Clean HUD: ON' : 'Clean HUD'}
          </button>

          <button
            type="button"
            data-testid="tab-rotate-iphone15pro-btn"
            aria-label="Toggle iPhone 15 Pro Vertical Portrait in Tab View"
            aria-pressed={isIphonePortrait}
            onClick={handleToggleIphonePortraitInTab}
            className={`px-2 py-0.5 text-[11px] font-mono rounded border cursor-pointer transition-colors shrink-0 ${
              isIphonePortrait
                ? 'bg-cyan-500/30 border-cyan-300 text-cyan-100 font-bold'
                : 'bg-black/45 border-amber-300/30 text-amber-100 hover:bg-amber-500/20'
            }`}
            title="Rotate to vertical 9:16 portrait resolution (393×852 / 1179×2556) in normal or Fullscreen view"
          >
            {isIphonePortrait ? 'Portrait (393×852)' : 'Rotate Portrait'}
          </button>

          <button
            type="button"
            data-testid="tab-fullscreen-btn"
            aria-label="Toggle Tab View Fullscreen"
            aria-pressed={isFullscreen}
            onClick={toggleFullscreen}
            className={`px-2 py-0.5 text-[11px] font-mono rounded border cursor-pointer transition-colors shrink-0 ${
              isFullscreen
                ? 'bg-amber-500/30 border-amber-300 text-white font-bold'
                : 'bg-black/45 border-amber-300/30 text-amber-100 hover:bg-amber-500/20'
            }`}
            title={isFullscreen ? 'Exit Tab Fullscreen' : 'Enter Tab Fullscreen'}
          >
            {isFullscreen ? 'Exit Full' : 'Fullscreen'}
          </button>
        </div>
      </div>

      {/* Locked-Height Top Hero Chord & Fretboard Stage Banner (Zero Vertical Bounce) */}
      <div
        data-testid="tab-hero-chord-stage"
        style={{ contain: 'layout paint' }}
        className="h-[92px] min-h-[92px] max-h-[92px] px-3 flex items-center justify-between gap-2.5 border-b border-white/15 bg-black/25 shrink-0 overflow-hidden z-10"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
          <div
            data-testid="active-chord-symbol"
            className="w-14 shrink-0 flex items-baseline justify-center tracking-tight drop-shadow-[0_2px_12px_rgba(255,255,255,0.3)] truncate whitespace-nowrap overflow-hidden"
          >
            <span className="text-2xl sm:text-3xl font-black text-white font-sans truncate">
              {liveSymbol ? liveSymbol.rootLetter : '—'}
            </span>
            {liveSymbol?.rootAccidental && (
              <span className="text-lg sm:text-xl font-semibold text-amber-100 mr-0.5">
                {liveSymbol.rootAccidental}
              </span>
            )}
            <span className="text-lg sm:text-xl font-medium text-amber-100/95 truncate">
              {liveSymbol ? liveSymbol.quality : ''}
            </span>
          </div>

          <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
            <span className="text-[11px] font-mono uppercase tracking-wider text-amber-200/90 truncate whitespace-nowrap">
              {selectedTrackId
                ? `Isolated: ${selectedTrackId.toUpperCase()}`
                : `Tab Staves (${visibleTracks.length} Tracks)`}
            </span>
            <span className="text-[11px] font-mono text-amber-100/80 truncate whitespace-nowrap">
              {livePlayheadMidis.length > 0
                ? `M${Math.floor(currentWhole) + 1} • Notes: ${livePlayheadMidis
                    .map((m) => formatMidiPitchDisplay(m, preferFlats))
                    .join(' – ')}`
                : 'No Active Notes at Playhead'}
            </span>
          </div>
        </div>

        {/* Reference 6-String Guitar Fretboard Diagram */}
        <div
          data-testid="guitar-fretboard-diagram"
          className="w-[178px] h-[74px] min-h-[74px] max-h-[74px] shrink-0 overflow-hidden flex items-center justify-between px-2.5 rounded-lg border border-amber-200/25 bg-black/30"
        >
          <div className="flex flex-col items-end">
            <span className="text-[9px] font-sans font-bold tracking-[0.2em] text-amber-200 uppercase">
              GUITAR
            </span>
            {liveGuitar && liveGuitar.baseFret > 1 && (
              <span
                data-testid="guitar-base-fret"
                className="text-[10px] font-mono font-bold text-white"
              >
                {liveGuitar.baseFret}fr
              </span>
            )}
          </div>

          <svg
            width={116}
            height={54}
            viewBox="0 0 200 130"
            aria-label="6-String Guitar Chord Diagram"
          >
            {Array.from({ length: 5 }).map((_, fIdx) => {
              const y = 18 + fIdx * 20;
              return (
                <line
                  key={`fret-${fIdx}`}
                  x1={25}
                  y1={y}
                  x2={175}
                  y2={y}
                  stroke="rgba(255, 247, 237, 0.85)"
                  strokeWidth={
                    fIdx === 0 && (!liveGuitar || liveGuitar.baseFret === 1) ? 3 : 1.3
                  }
                />
              );
            })}

            {(liveGuitar?.strings || []).map((str, sIdx) => {
              const x = 25 + sIdx * 30;
              const baseFret = liveGuitar?.baseFret || 1;
              return (
                <g key={`str-${str.stringNumber}`}>
                  <line
                    x1={x}
                    y1={18}
                    x2={x}
                    y2={98}
                    stroke="rgba(255, 247, 237, 0.85)"
                    strokeWidth={1.3}
                  />
                  {str.fret === 'x' && (
                    <text
                      x={x}
                      y={12}
                      textAnchor="middle"
                      className="fill-amber-100/90 font-sans text-[11px] font-bold"
                    >
                      ×
                    </text>
                  )}
                  {str.fret === 0 && (
                    <circle
                      cx={x}
                      cy={10}
                      r={3.5}
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth={1.5}
                    />
                  )}
                  {typeof str.fret === 'number' && str.fret > 0 && (
                    <circle
                      cx={x}
                      cy={18 + (str.fret - baseFret + 0.5) * 20}
                      r={6}
                      fill="#FFFFFF"
                    />
                  )}
                  {str.noteLabel && (
                    <text
                      x={x}
                      y={118}
                      textAnchor="middle"
                      className="fill-white font-sans text-[11px] font-semibold"
                    >
                      {str.noteLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Main Scrollable & Pinch-Zoomable Multi-Instrument Tab Staff Viewport */}
      <div
        ref={scrollViewportRef}
        data-testid="tab-flow-scroll-viewport"
        className="flex-1 w-full overflow-auto relative no-scrollbar [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]"
      >
        <div
          className="relative min-w-full"
          style={{ width: `${headerWidthPx + timelineWidthPx}px` }}
        >
          {/* Sticky Top Measure & Chord Ruler */}
          <div
            style={{ backgroundColor: activePalette.headerBg }}
            className="flex sticky top-0 z-30 bg-[#3B1503] border-b border-amber-200/25 h-7 min-h-[28px] max-h-[28px] shrink-0 overflow-hidden whitespace-nowrap items-center"
          >
            {!isIphonePortrait && (
              <div
                style={{ width: `${headerWidthPx}px`, backgroundColor: activePalette.headerBg }}
                className="sticky left-0 z-40 bg-[#3B1503] h-full px-3 border-r border-amber-200/25 flex items-center justify-between text-[10px] font-mono text-amber-200/90 uppercase tracking-wider shrink-0"
              >
                <span>Instrument / Fretboard</span>
                <span>6-Str Tab</span>
              </div>
            )}

            <div className="relative h-full overflow-hidden" style={{ width: `${timelineWidthPx}px` }}>
              {culledMeasures.map((mIdx) => {
                const x = effectiveHitZoneX + mIdx * wholeNoteScale;
                const sliceAtMeasure = measureToChordSlice.get(mIdx);
                return (
                  <div
                    key={mIdx}
                    style={{ left: `${x}px` }}
                    className="absolute top-0 bottom-0 border-l border-amber-200/25 pl-1.5 flex items-center gap-1.5 pointer-events-none"
                  >
                    <span className="text-[10px] font-mono font-bold text-amber-200/90">
                      M{mIdx + 1}
                    </span>
                    {sliceAtMeasure && wholeNoteScale >= 84 && (
                      <span className="text-[10px] font-sans font-bold px-1.5 py-0.2 rounded bg-white/15 text-white truncate max-w-[68px]">
                        {sliceAtMeasure.symbol.fullText}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Dedicated Per-Instrument 6-String Tab Staff Rows (ALL rows stay mounted; notes frustum-culled) */}
          {visibleTracks.map((track) => {
            const tData = indexedTracksMap.get(track.id);
            const activeTrackItems = tData
              ? tData.index.queryPoint(currentWhole, TAB_ACTIVE_POINT_OPTS)
              : [];
            const fallbackTrackItems =
              activeTrackItems.length > 0 ? activeTrackItems : tData?.initialItems || [];

            const trackActiveMidis = Array.from(
              new Set<number>(fallbackTrackItems.map((it) => Math.round(it.startMidi)))
            ).sort((a, b) => a - b);

            const midiCacheKey = trackActiveMidis.join(',');
            let cachedHarmony = trackHarmonyCacheRef.current.get(midiCacheKey);
            if (!cachedHarmony) {
              cachedHarmony = {
                symbol:
                  trackActiveMidis.length > 0
                    ? detectChordSymbol(trackActiveMidis, preferFlats)
                    : null,
                guitar: computeGuitarVoicing(trackActiveMidis, preferFlats),
              };
              if (trackHarmonyCacheRef.current.size > 512) {
                trackHarmonyCacheRef.current.clear();
              }
              trackHarmonyCacheRef.current.set(midiCacheKey, cachedHarmony);
            }
            const trackChordSymbol = cachedHarmony.symbol;
            const trackGuitarVoicing = cachedHarmony.guitar;

            const precomputedGeom = culledTrackGeometry.get(track.id);
            const effectiveMinMidi = precomputedGeom?.effectiveMinMidi ?? 48;
            const effectiveMaxMidi = precomputedGeom?.effectiveMaxMidi ?? 72;
            const renderedItems = precomputedGeom?.renderedItems || [];
            const sanitizedTrackId = track.id.replace(/[^a-zA-Z0-9_-]/g, '_');
            const clipPathId = `tab-played-clip-${clipIdPrefix}-${sanitizedTrackId}`;

            const topPad = 16;
            const bottomPad = 16;
            const usableH = Math.max(44, staffHeightPx - topPad - bottomPad);
            const stringSpacing = usableH / 5;
            const stringIndexToY = (sIdx: number) =>
              Number((topPad + Math.max(0, Math.min(5, sIdx)) * stringSpacing).toFixed(1));

            const trackMidiToY = (midiVal: number): number => {
              const norm =
                (midiVal - effectiveMinMidi) /
                Math.max(1, effectiveMaxMidi - effectiveMinMidi);
              const clampedNorm = Math.max(0, Math.min(1, norm));
              return Number((topPad + (1 - clampedNorm) * usableH).toFixed(1));
            };

            const sortedOrbs = [...fallbackTrackItems]
              .map((item) => {
                const exactMidi = evaluateTrackedEventMidiAtWhole(item, currentWhole);
                const orbY = trackMidiToY(exactMidi);
                return {
                  item,
                  exactMidi,
                  orbY,
                  labelY: orbY,
                  orbLabel: formatMidiPitchDisplay(Math.round(item.startMidi), preferFlats),
                };
              })
              .sort((a, b) => a.orbY - b.orbY);

            const minLabelGapPx = 12;
            for (let k = 1; k < sortedOrbs.length; k++) {
              if (sortedOrbs[k].labelY - sortedOrbs[k - 1].labelY < minLabelGapPx) {
                sortedOrbs[k].labelY = sortedOrbs[k - 1].labelY + minLabelGapPx;
              }
            }

            return (
              <div
                key={track.id}
                data-testid={`instrument-tab-staff-${track.id}`}
                style={{
                  height: isIphonePortrait ? `${staffHeightPx + 32}px` : `${staffHeightPx}px`,
                  minHeight: isIphonePortrait ? `${staffHeightPx + 32}px` : `${staffHeightPx}px`,
                  maxHeight: isIphonePortrait ? `${staffHeightPx + 32}px` : `${staffHeightPx}px`,
                }}
                className={`${
                  isIphonePortrait ? 'flex flex-col w-full' : 'flex flex-row'
                } border-b border-amber-100/20 relative bg-black/10 hover:bg-black/20 transition-colors overflow-hidden`}
              >
                {isIphonePortrait ? (
                  /* Full-Width Compact Top Track Ribbon in Vertical iPhone 15 Pro Mode (Locked 32px Single-Line Height!) */
                  <div
                    data-testid={`portrait-track-header-${track.id}`}
                    style={{
                      borderLeft: `4px solid ${track.color}`,
                      backgroundColor: activePalette.headerBg,
                      contain: 'layout paint',
                    }}
                    className="sticky left-0 z-20 h-8 min-h-[32px] max-h-[32px] w-full px-3 bg-black/45 border-b border-white/10 flex items-center justify-between gap-2 shrink-0 overflow-hidden whitespace-nowrap"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: track.color }}
                      />
                      <span className="text-xs font-bold text-white truncate shrink-0 max-w-[185px]">
                        {track.name}
                      </span>
                      <span className="text-xs font-mono font-bold text-amber-300 shrink-0 whitespace-nowrap">
                        · {trackChordSymbol ? trackChordSymbol.fullText : '-'}
                      </span>
                      <span className="text-[10px] font-mono text-amber-100/75 truncate min-w-0 flex-1 whitespace-nowrap">
                        {trackActiveMidis.length > 0
                          ? trackActiveMidis
                              .slice(0, 3)
                              .map((m) => formatMidiPitchDisplay(m, preferFlats))
                              .join(' ')
                          : ''}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <svg
                        data-testid={`mini-fretboard-${track.id}`}
                        width={46}
                        height={24}
                        viewBox="0 0 130 76"
                        className="shrink-0 bg-black/30 rounded p-0.5 border border-amber-200/20"
                      >
                        {Array.from({ length: 4 }).map((_, fIdx) => (
                          <line
                            key={fIdx}
                            x1={15}
                            y1={12 + fIdx * 16}
                            x2={115}
                            y2={12 + fIdx * 16}
                            stroke="rgba(255,247,237,0.65)"
                            strokeWidth={fIdx === 0 ? 2 : 1}
                          />
                        ))}
                        {trackGuitarVoicing.strings.map((st, sIdx) => {
                          const x = 15 + sIdx * 20;
                          const bf = trackGuitarVoicing.baseFret || 1;
                          return (
                            <g key={sIdx}>
                              <line
                                x1={x}
                                y1={12}
                                x2={x}
                                y2={60}
                                stroke="rgba(255,247,237,0.65)"
                                strokeWidth={1}
                              />
                              {typeof st.fret === 'number' && st.fret > 0 && (
                                <circle
                                  cx={x}
                                  cy={12 + Math.min(3.5, Math.max(0.5, st.fret - bf + 0.5)) * 16}
                                  r={5}
                                  fill={track.color}
                                />
                              )}
                            </g>
                          );
                        })}
                      </svg>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedTrackId(selectedTrackId === track.id ? null : track.id)
                        }
                        className="px-2 py-0.5 rounded bg-black/45 hover:bg-white/20 text-[10px] font-mono text-amber-200 border border-amber-300/30 cursor-pointer shrink-0"
                        title="Isolate or restore this instrument tab staff"
                      >
                        {selectedTrackId === track.id ? 'All' : 'Focus'}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Desktop Opaque Sticky Left Per-Instrument Header + Mini 6-String Fretboard */
                  <div
                    style={{
                      width: `${headerWidthPx}px`,
                      borderLeft: `4px solid ${track.color}`,
                      backgroundColor: activePalette.headerBg,
                    }}
                    className="sticky left-0 z-20 bg-[#3B1503] shadow-[4px_0_12px_rgba(0,0,0,0.45)] border-r border-amber-200/25 px-2.5 py-1.5 flex flex-col justify-between shrink-0"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: track.color }}
                        />
                        <span className="font-mono font-bold text-xs text-white truncate">
                          {track.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedTrackId(selectedTrackId === track.id ? null : track.id)
                        }
                        className="px-1.5 py-0.2 rounded bg-black/40 hover:bg-white/20 text-[9px] font-mono text-amber-200 border border-amber-300/25 cursor-pointer shrink-0"
                        title="Isolate or restore this instrument tab staff"
                      >
                        {selectedTrackId === track.id ? 'All' : 'Focus'}
                      </button>
                    </div>

                    {/* Per-Instrument Active Chord & Octave-Folded Mini 6-String Fretboard */}
                    <div className="flex items-center justify-between gap-2 my-auto">
                      <div className="min-w-0">
                        <div className="text-sm font-sans font-bold text-amber-100 truncate">
                          {trackChordSymbol ? trackChordSymbol.fullText : '—'}
                        </div>
                        <div className="text-[9px] font-mono text-amber-200/75 truncate">
                          {trackActiveMidis.length > 0
                            ? trackActiveMidis
                                .slice(0, 4)
                                .map((m) => formatMidiPitchDisplay(m, preferFlats))
                                .join(' ')
                            : `${track.id} (${track.count}n)`}
                        </div>
                      </div>

                      <svg
                        data-testid={`mini-fretboard-${track.id}`}
                        width={64}
                        height={36}
                        viewBox="0 0 130 76"
                        className="shrink-0 bg-black/30 rounded p-0.5 border border-amber-200/20"
                      >
                        {Array.from({ length: 4 }).map((_, fIdx) => (
                          <line
                            key={fIdx}
                            x1={15}
                            y1={12 + fIdx * 16}
                            x2={115}
                            y2={12 + fIdx * 16}
                            stroke="rgba(255,247,237,0.65)"
                            strokeWidth={fIdx === 0 ? 2 : 1}
                          />
                        ))}
                        {trackGuitarVoicing.strings.map((st, sIdx) => {
                          const x = 15 + sIdx * 20;
                          const bf = trackGuitarVoicing.baseFret || 1;
                          return (
                            <g key={sIdx}>
                              <line
                                x1={x}
                                y1={12}
                                x2={x}
                                y2={60}
                                stroke="rgba(255,247,237,0.65)"
                                strokeWidth={1}
                              />
                              {st.fret === 0 && (
                                <circle
                                  cx={x}
                                  cy={6}
                                  r={3}
                                  fill="none"
                                  stroke={track.color}
                                  strokeWidth={1.5}
                                />
                              )}
                              {typeof st.fret === 'number' && st.fret > 0 && (
                                <circle
                                  cx={x}
                                  cy={12 + Math.min(3.5, Math.max(0.5, st.fret - bf + 0.5)) * 16}
                                  r={4.5}
                                  fill={track.color}
                                />
                              )}
                            </g>
                          );
                        })}
                      </svg>
                    </div>

                    <div className="flex items-center justify-between text-[8px] font-mono text-amber-200/60">
                      <span>{track.id}</span>
                      <span>e B G D A E</span>
                    </div>
                  </div>
                )}

                {/* Windowed Horizontal 6-String Tab Staff & Proportional Beat Bars (GPU Layer-Safe) */}
                <div
                  className="relative overflow-hidden"
                  style={{ width: `${timelineWidthPx}px` }}
                >
                  <svg
                    data-testid={`tab-staff-${track.id}`}
                    width={visWidth}
                    height={staffHeightPx}
                    viewBox={`${cullMinX} 0 ${visWidth} ${staffHeightPx}`}
                    style={{ transform: `translate3d(${cullMinX}px, 0, 0)` }}
                    className="block"
                    aria-label={`Tab Staff for ${track.id}`}
                  >
                    <defs>
                      <clipPath id={clipPathId}>
                        <rect
                          ref={bindClipRect(track.id)}
                          x={0}
                          y={0}
                          width={Math.max(0, livePlayheadX)}
                          height={staffHeightPx}
                        />
                      </clipPath>
                    </defs>

                    {/* 6 Horizontal Guitar Tab Reference Lines (spanned over visible frustum) */}
                    {TAB_STAFF_STRING_LABELS.map((sLabel, sIdx) => {
                      const y = stringIndexToY(sIdx);
                      return (
                        <g key={sIdx}>
                          <line
                            x1={cullMinX}
                            y1={y}
                            x2={cullMaxX}
                            y2={y}
                            stroke="rgba(255, 237, 213, 0.28)"
                            strokeWidth={sIdx >= 4 ? 1.25 : 0.9}
                          />
                          <text
                            x={cullMinX + (isIphonePortrait ? 8 : 4)}
                            y={y + 3}
                            className="fill-amber-200/70 font-mono text-[9.5px] font-semibold"
                          >
                            {sLabel}
                          </text>
                        </g>
                      );
                    })}

                    {/* Culled Vertical Measure & Quarter-Beat Grid Lines */}
                    {culledBeats.map((bIdx) => {
                      const isBar = bIdx % 4 === 0;
                      const x = effectiveHitZoneX + (bIdx / 4) * wholeNoteScale;
                      return (
                        <line
                          key={bIdx}
                          x1={x}
                          y1={topPad - 4}
                          x2={x}
                          y2={staffHeightPx - bottomPad + 4}
                          stroke={
                            isBar
                              ? 'rgba(255, 237, 213, 0.35)'
                              : 'rgba(255, 237, 213, 0.12)'
                          }
                          strokeWidth={isBar ? 1.3 : 0.6}
                        />
                      );
                    })}

                    {/* Frustum-Culled Proportional Beat Bars, Detune Shimmer Envelopes & Explicit Slides */}
                    {renderedItems.map(
                      ({
                        item,
                        xStart,
                        wPx,
                        yStart,
                        dPath,
                        detuneWavePath,
                        pitchText,
                        badgeW,
                      }) => (
                        <g key={item.id} data-testid={`tab-note-${item.id}`}>
                          {/* Proportional Beat Duration Bar */}
                          <path
                            d={dPath}
                            fill="none"
                            stroke={track.color}
                            strokeOpacity={0.62}
                            strokeWidth={2.6}
                            strokeLinecap="butt"
                          />
                          {detuneWavePath && (
                            <path
                              data-testid={`detune-wave-${item.trackId}`}
                              d={detuneWavePath}
                              fill="none"
                              stroke="#FDE047"
                              strokeOpacity={0.85}
                              strokeWidth={1.8}
                            />
                          )}

                          {/* Beat Onset Pill (Always visible; scales width to wPx so dense notes never overlap) */}
                          <rect
                            x={xStart + 1}
                            y={yStart - 6.5}
                            width={badgeW}
                            height={13}
                            rx={2.5}
                            fill={activePalette.pillBg}
                            stroke={track.color}
                            strokeWidth={1}
                          />
                          {wPx >= 13 && (
                            <text
                              x={xStart + 3.5}
                              y={yStart + 3}
                              className="fill-white font-mono text-[8.5px] font-bold pointer-events-none"
                            >
                              {wPx >= 44 ? `${item.fret} ${pitchText}` : `${item.fret}`}
                            </text>
                          )}
                        </g>
                      )
                    )}

                    {/* Single Clipped Played-State Overlay Group (0 per-note CSS clipPath recalc!) */}
                    {renderedItems.length > 0 && (
                      <g clipPath={`url(#${clipPathId})`} className="pointer-events-none">
                        {renderedItems.map(({ item, dPath }) => (
                          <path
                            key={`played-${item.id}`}
                            d={dPath}
                            fill="none"
                            stroke={activePalette.playedLineColor}
                            strokeWidth={3.4}
                            strokeLinecap="butt"
                          />
                        ))}
                      </g>
                    )}

                    {/* Always-Mounted Local-Origin Glowing Hit-Zone Highway Bar, Playhead Line & Synced Voice Orbs */}
                    <g
                      ref={bindPlayheadGroup(track.id)}
                      transform={`translate(${livePlayheadX}, 0)`}
                      className="pointer-events-none"
                    >
                      {isIphonePortrait && (
                        <line
                          x1={0}
                          y1={0}
                          x2={0}
                          y2={staffHeightPx}
                          stroke={activePalette.playedLineColor}
                          strokeOpacity={0.22}
                          strokeWidth={6}
                        />
                      )}
                      <line
                        x1={0}
                        y1={0}
                        x2={0}
                        y2={staffHeightPx}
                        stroke="#FFFFFF"
                        strokeOpacity={0.85}
                        strokeWidth={1.8}
                      />

                      {sortedOrbs.map(({ item, orbY, labelY, orbLabel }) => {
                        const orbIdx = globalOrbCounter++;
                        const localTagX = livePlayheadX >= 42 ? -38 : 8;
                        return (
                          <g
                            key={`orb-${item.id}`}
                            data-testid={`voice-orb-${orbIdx}`}
                          >
                            <circle
                              cx={0}
                              cy={orbY}
                              r={7}
                              fill={track.color}
                              fillOpacity={0.6}
                            />
                            <circle cx={0} cy={orbY} r={4} fill="#FFFFFF" />
                            <rect
                              x={localTagX}
                              y={labelY - 6.5}
                              width={32}
                              height={12}
                              rx={3}
                              fill="rgba(20, 7, 1, 0.92)"
                              stroke="#FFFFFF"
                              strokeOpacity={0.4}
                              strokeWidth={0.7}
                            />
                            <text
                              x={localTagX + 3.5}
                              y={labelY + 2.5}
                              className="fill-amber-200 font-mono text-[9px] font-bold"
                            >
                              {orbLabel}
                            </text>
                          </g>
                        );
                      })}
                    </g>
                  </svg>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});

export default TabChordFlowView;
