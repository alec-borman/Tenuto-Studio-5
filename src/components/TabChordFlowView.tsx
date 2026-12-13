import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CompiledScore } from '../parser/DocumentParser';
import { AtomicEvent } from '../parser/ASTSerializer';
import { IntervalTimeIndex, PlayheadBus } from '../utils/IntervalTimeIndex';
import { colorForTrackIndex } from './WebGPUCanvas';

export interface ChordSymbolInfo {
  root: string;
  quality: string;
  symbol: string;
  pitchClasses: number[];
}

export interface GuitarStringState {
  stringIndex: number;
  openMidi: number;
  fret: number | null;
  midi: number | null;
}

export interface GuitarVoicingDiagram {
  chord: ChordSymbolInfo;
  strings: GuitarStringState[];
  baseFret: number;
}

export interface ChordFlowSlice {
  startWhole: number;
  endWhole: number;
  midis: number[];
  chord: ChordSymbolInfo;
  voicing: GuitarVoicingDiagram;
}

export interface TrackedVoiceEvent {
  trackId: string;
  startWhole: number;
  endWhole: number;
  midi: number;
  bendCurve?: number[];
  stringIndex: number;
  fret: number;
}

export interface TabChordFlowViewProps {
  score: CompiledScore | null;
  events: AtomicEvent[];
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  rootKey?: string;
  onToggleIphonePortrait?: () => void;
  onToggleFullscreen?: () => void;
}

export type GuitarScrollThemeId = 'midnight' | 'obsidian' | 'amber' | 'emerald';

export interface GuitarScrollPalette {
  id: string;
  label: string;
  bg: string;
  bgGlow: string;
  bgEdge: string;
  swatch: string;
  stringColor: string;
  playheadColor: string;
  noteFill: string;
  noteText: string;
}

export const GUITAR_SCROLL_THEMES: Record<GuitarScrollThemeId, GuitarScrollPalette> = {
  midnight: {
    id: 'midnight',
    label: 'Midnight Indigo',
    bg: '#091433',
    bgGlow: '#1b3b8c',
    bgEdge: '#070f26',
    swatch: '#1d4ed8',
    stringColor: 'rgba(148, 163, 184, 0.36)',
    playheadColor: '#10b981',
    noteFill: '#1e3a8a',
    noteText: '#f8fafc',
  },
  obsidian: {
    id: 'obsidian',
    label: 'Obsidian Slate',
    bg: '#0b101a',
    bgGlow: '#172236',
    bgEdge: '#070a12',
    swatch: '#334155',
    stringColor: 'rgba(148, 163, 184, 0.3)',
    playheadColor: '#38bdf8',
    noteFill: '#0ea5e9',
    noteText: '#ffffff',
  },
  amber: {
    id: 'amber',
    label: 'Warm Amber',
    bg: '#191109',
    bgGlow: '#3d2710',
    bgEdge: '#100a05',
    swatch: '#b45309',
    stringColor: 'rgba(245, 158, 11, 0.32)',
    playheadColor: '#fbbf24',
    noteFill: '#d97706',
    noteText: '#fef3c7',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald Stage',
    bg: '#071713',
    bgGlow: '#0f3b2e',
    bgEdge: '#050f0c',
    swatch: '#047857',
    stringColor: 'rgba(52, 211, 153, 0.32)',
    playheadColor: '#34d399',
    noteFill: '#10b981',
    noteText: '#ecfdf5',
  },
};

export function buildCustomGuitarScrollPalette(accent: string, bg = '#091433'): GuitarScrollPalette {
  return {
    id: 'custom',
    label: 'Custom',
    bg,
    bgGlow: accent,
    bgEdge: '#060a14',
    swatch: accent,
    stringColor: '#334155',
    playheadColor: accent,
    noteFill: accent,
    noteText: '#ffffff',
  };
}

const STANDARD_TUNING = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4
const STRING_NAMES = ['E', 'A', 'D', 'G', 'B', 'e'];
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const ROW_HEIGHT = 114;

export function foldMidiIntoGuitarRange(midi: number): number {
  let m = Math.round(midi);
  while (m < 40) m += 12;
  while (m > 84) m -= 12;
  return m;
}

export function formatPitchClassDisplay(pc: number): string {
  return NOTE_NAMES[((Math.round(pc) % 12) + 12) % 12];
}

export function formatMidiPitchDisplay(midi: number): string {
  const m = Math.round(midi);
  return `${formatPitchClassDisplay(m)}${Math.floor(m / 12) - 1}`;
}

export function allocateNotesToTabStrings(midis: number[]): Array<{ midi: number; stringIndex: number; fret: number }> {
  const used = new Set<number>();
  const sorted = [...midis].map(foldMidiIntoGuitarRange).sort((a, b) => a - b);
  const out: Array<{ midi: number; stringIndex: number; fret: number }> = [];
  for (const m of sorted) {
    let bestStr = -1;
    let bestFret = 99;
    for (let s = 0; s < STANDARD_TUNING.length; s++) {
      if (used.has(s)) continue;
      const fret = m - STANDARD_TUNING[s];
      if (fret >= 0 && fret <= 22 && fret < bestFret) {
        bestFret = fret;
        bestStr = s;
      }
    }
    if (bestStr === -1) {
      bestStr = Math.min(5, Math.max(0, Math.floor((m - 40) / 7)));
      bestFret = Math.max(0, Math.min(22, m - STANDARD_TUNING[bestStr]));
    }
    used.add(bestStr);
    out.push({ midi: m, stringIndex: bestStr, fret: bestFret });
  }
  return out;
}

const CHORD_TEMPLATES: ReadonlyArray<[string, number[]]> = [
  ['maj9', [0, 4, 7, 11, 2]],
  ['maj7', [0, 4, 7, 11]],
  ['m7', [0, 3, 7, 10]],
  ['7sus4', [0, 5, 7, 10]],
  ['7', [0, 4, 7, 10]],
  ['m7b5', [0, 3, 6, 10]],
  ['dim7', [0, 3, 6, 9]],
  ['', [0, 4, 7]],
  ['m', [0, 3, 7]],
  ['dim', [0, 3, 6]],
  ['aug', [0, 4, 8]],
  ['sus4', [0, 5, 7]],
  ['sus2', [0, 2, 7]],
  ['5', [0, 7]],
];

export function detectChordSymbol(midis: number[]): ChordSymbolInfo {
  const pcs = [...new Set(midis.map((m) => ((Math.round(m) % 12) + 12) % 12))].sort((a, b) => a - b);
  if (pcs.length === 0) return { root: '-', quality: '', symbol: 'N.C.', pitchClasses: [] };
  if (pcs.length === 1) {
    const r = formatPitchClassDisplay(pcs[0]);
    return { root: r, quality: '', symbol: r, pitchClasses: pcs };
  }
  const pcSet = new Set(pcs);
  let best = { root: formatPitchClassDisplay(pcs[0]), quality: '', score: -1 };
  for (const rootPc of pcs) {
    for (const [qual, ivs] of CHORD_TEMPLATES) {
      let hits = 0;
      for (const iv of ivs) if (pcSet.has((rootPc + iv) % 12)) hits++;
      const score = hits * 3 - Math.abs(ivs.length - pcs.length);
      if (hits >= Math.min(2, ivs.length) && score > best.score) {
        best = { root: formatPitchClassDisplay(rootPc), quality: qual, score };
      }
    }
  }
  return { root: best.root, quality: best.quality, symbol: `${best.root}${best.quality}`, pitchClasses: pcs };
}

export function computeGuitarVoicing(midis: number[]): GuitarVoicingDiagram {
  const chord = detectChordSymbol(midis);
  const alloc = allocateNotesToTabStrings(midis);
  const byStr = new Map(alloc.map((a) => [a.stringIndex, a]));
  const strings: GuitarStringState[] = STANDARD_TUNING.map((openMidi, s) => {
    const hit = byStr.get(s);
    return { stringIndex: s, openMidi, fret: hit ? hit.fret : null, midi: hit ? hit.midi : null };
  });
  const nonZeroFrets = strings.map((s) => s.fret).filter((f): f is number => f !== null && f > 0);
  const baseFret = nonZeroFrets.length > 0 ? Math.max(1, Math.min(...nonZeroFrets)) : 1;
  return { chord, strings, baseFret };
}

export function extractCodeChordSlices(events: AtomicEvent[]): ChordFlowSlice[] {
  const buckets = new Map<number, { startWhole: number; endWhole: number; midis: number[] }>();
  for (const ev of events || []) {
    if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
    const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
    const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
    const key = Math.round(st * 4);
    const cur = buckets.get(key) ?? { startWhole: st, endWhole: st + dur, midis: [] };
    cur.endWhole = Math.max(cur.endWhole, st + dur);
    if (cur.midis.length < 16) cur.midis.push(ev.pitch.midi);
    buckets.set(key, cur);
  }
  return [...buckets.values()]
    .sort((a, b) => a.startWhole - b.startWhole)
    .map((b) => ({
      startWhole: b.startWhole,
      endWhole: b.endWhole,
      midis: b.midis,
      chord: detectChordSymbol(b.midis),
      voicing: computeGuitarVoicing(b.midis),
    }));
}

export function buildTrueVoiceTrajectories(events: AtomicEvent[]): TrackedVoiceEvent[] {
  const byTimeAndTrack = new Map<string, AtomicEvent[]>();
  for (const ev of events || []) {
    if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
    const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
    const tid = ev.trackId || 'gtr';
    const key = `${tid}:${Math.round(st * 64)}`;
    const list = byTimeAndTrack.get(key) ?? [];
    list.push(ev);
    byTimeAndTrack.set(key, list);
  }
  const out: TrackedVoiceEvent[] = [];
  for (const group of byTimeAndTrack.values()) {
    const alloc = allocateNotesToTabStrings(group.map((e) => e.pitch.midi));
    group.forEach((ev, idx) => {
      const st = ev.startTime!.numerator / Math.max(1, ev.startTime!.denominator);
      const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
      const a = alloc[idx] ?? { stringIndex: 2, fret: 0, midi: ev.pitch.midi };
      out.push({
        trackId: ev.trackId || 'gtr',
        startWhole: st,
        endWhole: st + dur,
        midi: ev.pitch.midi,
        bendCurve: ev.physics?.mpe?.bend,
        stringIndex: a.stringIndex,
        fret: a.fret,
      });
    });
  }
  return out.sort((a, b) => a.startWhole - b.startWhole);
}

export function evaluateTrackedEventMidiAtWhole(ev: TrackedVoiceEvent, whole: number): number {
  if (!ev.bendCurve || ev.bendCurve.length < 2) return ev.midi;
  const span = Math.max(1e-6, ev.endWhole - ev.startWhole);
  const t01 = Math.max(0, Math.min(1, (whole - ev.startWhole) / span));
  const scaled = t01 * (ev.bendCurve.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const a = ev.bendCurve[idx] ?? 0;
  const b = ev.bendCurve[Math.min(ev.bendCurve.length - 1, idx + 1)] ?? a;
  return ev.midi + a + (b - a) * frac;
}

/** Compact inline SVG 6-string fretboard diagram (used in Hero Banner and each Track Row) */
function MiniFretboardSvg({
  voicing,
  accentColor = '#38bdf8',
  compact = false,
}: {
  voicing: GuitarVoicingDiagram | null;
  accentColor?: string;
  compact?: boolean;
}) {
  const w = compact ? 58 : 74;
  const h = compact ? 36 : 48;
  const padX = 7;
  const padTop = compact ? 6 : 8;
  const padBot = compact ? 5 : 13;
  const gridW = w - padX * 2;
  const gridH = h - padTop - padBot;
  const baseFret = voicing?.baseFret ?? 1;

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible">
      {/* Fretboard box background */}
      <rect x={padX} y={padTop} width={gridW} height={gridH} rx={2} fill="#050912" stroke="#1e293b" strokeWidth={0.8} />
      {/* 5 horizontal fret lines */}
      {[0, 1, 2, 3, 4].map((f) => {
        const y = padTop + (f / 4) * gridH;
        return (
          <line
            key={f}
            x1={padX}
            y1={y}
            x2={padX + gridW}
            y2={y}
            stroke={f === 0 && baseFret === 1 ? '#64748b' : '#243045'}
            strokeWidth={f === 0 && baseFret === 1 ? 1.8 : 0.7}
          />
        );
      })}
      {/* 6 vertical string lines */}
      {[0, 1, 2, 3, 4, 5].map((s) => {
        const x = padX + (s / 5) * gridW;
        const st = voicing?.strings[s];
        const fret = st?.fret ?? null;
        const rel = fret !== null && fret > 0 ? Math.min(4, Math.max(1, fret - baseFret + 1)) : 0;
        return (
          <g key={s}>
            <line x1={x} y1={padTop} x2={x} y2={padTop + gridH} stroke="#334155" strokeWidth={0.75} />
            {fret === 0 && (
              <circle cx={x} cy={padTop - 3} r={1.8} fill="none" stroke={accentColor} strokeWidth={1} />
            )}
            {fret !== null && fret > 0 && (
              <circle
                cx={x}
                cy={padTop + ((rel - 0.5) / 4) * gridH}
                r={compact ? 2.2 : 2.8}
                fill={compact ? accentColor : '#f8fafc'}
              />
            )}
            {!compact && st?.midi !== null && st?.midi !== undefined && (
              <text
                x={x}
                y={h - 2}
                textAnchor="middle"
                fill="#94a3b8"
                fontSize="7"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {formatPitchClassDisplay(st.midi)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

interface TrackStaveMeta {
  id: string;
  name: string;
  color: string;
  count: number;
  index: IntervalTimeIndex<TrackedVoiceEvent>;
}

const TabChordFlowView = React.memo(function TabChordFlowView({
  score,
  events,
  playheadBeat = 0,
  isPlaying = false,
  playheadBus,
  onToggleIphonePortrait,
  onToggleFullscreen,
}: TabChordFlowViewProps) {
  const [themeId, setThemeId] = useState<GuitarScrollThemeId>('midnight');
  const [selectedTrack, setSelectedTrack] = useState<string>('all');
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [cleanHud, setCleanHud] = useState<boolean>(false);
  const [viewportBeat, setViewportBeat] = useState<number>(0);
  const [liveBeat, setLiveBeat] = useState<number>(playheadBeat);
  const [scrollTop, setScrollTop] = useState<number>(0);

  const chipStripRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const staveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const beatRef = useRef<number>(playheadBeat);
  beatRef.current = playheadBeat;

  const palette = GUITAR_SCROLL_THEMES[themeId];
  const pxPerWhole = useMemo(() => Math.round(256 * (zoomPct / 100)), [zoomPct]);

  useEffect(() => {
    setLiveBeat(playheadBeat);
  }, [playheadBeat]);

  const playableEvents = useMemo(
    () => (events || []).filter((e) => e?.pitch && !e.pitch.isRest && !e.pitch.isSpacer && e.startTime),
    [events]
  );

  // Build per-track IntervalTimeIndex for O(log N + K) rendering across 48+ tracks
  const allTrackStaves: TrackStaveMeta[] = useMemo(() => {
    const byTrack = new Map<string, AtomicEvent[]>();
    const nameMap = new Map<string, string>();
    const order: string[] = [];

    for (const d of score?.defs || []) {
      nameMap.set(d.id, d.name || d.id);
      if (!byTrack.has(d.id)) {
        byTrack.set(d.id, []);
        order.push(d.id);
      }
    }
    for (const ev of playableEvents) {
      const tid = ev.trackId || 'gtr';
      if (!byTrack.has(tid)) {
        byTrack.set(tid, []);
        order.push(tid);
      }
      byTrack.get(tid)!.push(ev);
    }

    return order
      .filter((id) => (byTrack.get(id)?.length ?? 0) > 0)
      .map((id, idx) => {
        const tracked = buildTrueVoiceTrajectories(byTrack.get(id) || []);
        return {
          id,
          name: nameMap.get(id) || id,
          color: colorForTrackIndex(idx),
          count: tracked.length,
          index: new IntervalTimeIndex(tracked, (t) => t.startWhole, (t) => t.endWhole),
        };
      });
  }, [playableEvents, score?.defs]);

  const visibleTracks = useMemo(
    () => (selectedTrack === 'all' ? allTrackStaves : allTrackStaves.filter((t) => t.id === selectedTrack)),
    [allTrackStaves, selectedTrack]
  );

  // Measure-level chord labels for the ruler (M1 [D5], M2 [Dmaj9], ...)
  const measureChords = useMemo(() => {
    const byMeasure = new Map<number, number[]>();
    const src = selectedTrack === 'all' ? playableEvents : playableEvents.filter((e) => e.trackId === selectedTrack);
    for (const ev of src) {
      const st = ev.startTime!.numerator / Math.max(1, ev.startTime!.denominator);
      const m = Math.floor(st);
      const arr = byMeasure.get(m) ?? [];
      if (arr.length < 12) arr.push(ev.pitch.midi);
      byMeasure.set(m, arr);
    }
    const out = new Map<number, string>();
    for (const [m, midis] of byMeasure.entries()) {
      out.set(m, detectChordSymbol(midis).symbol);
    }
    return out;
  }, [playableEvents, selectedTrack]);

  // Active chord & voicing at current playhead (fast O(log N + K) across visible tracks)
  const currentWhole = liveBeat / 4;
  const activeHeroInfo = useMemo(() => {
    const midis: number[] = [];
    for (const t of visibleTracks) {
      const hits = t.index.queryPoint(currentWhole, { inclusiveEnd: true, startEps: 0.02 });
      for (const h of hits) {
        if (midis.length < 12) midis.push(h.midi);
      }
    }
    if (midis.length === 0) {
      for (const t of visibleTracks) {
        const first = t.index.getSortedItems()[0];
        if (first && midis.length < 10) midis.push(first.midi);
      }
    }
    const uniqueSorted = [...new Set(midis)].sort((a, b) => a - b);
    return {
      measure: Math.floor(currentWhole) + 1,
      midis: uniqueSorted,
      voicing: computeGuitarVoicing(uniqueSorted),
    };
  }, [visibleTracks, currentWhole]);

  const scratchRef = useRef<TrackedVoiceEvent[]>([]);

  // High-FPS synchronized Canvas2D draw for both Measure Ruler and Multi-Track Staves
  useEffect(() => {
    const drawAll = (beat: number) => {
      const scrollBeat = isPlaying ? Math.max(0, beat - 0.5) : viewportBeat;
      const pxPerBeat = pxPerWhole / 4;
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

      // 1. Measure & Chord Badge Ruler
      const ruler = rulerCanvasRef.current;
      if (ruler && ruler.parentElement) {
        const rw = Math.max(240, ruler.parentElement.clientWidth || 720);
        const rh = 28;
        if (ruler.width !== Math.round(rw * dpr)) ruler.width = Math.round(rw * dpr);
        if (ruler.height !== Math.round(rh * dpr)) ruler.height = Math.round(rh * dpr);
        const rctx = ruler.getContext('2d');
        if (rctx) {
          rctx.save();
          rctx.scale(dpr, dpr);
          rctx.fillStyle = '#080d1a';
          rctx.fillRect(0, 0, rw, rh);

          const leftPad = 24;
          const visBeats = (rw - leftPad) / pxPerBeat;
          const firstBar = Math.max(0, Math.floor(scrollBeat / 4));
          const lastBar = Math.ceil((scrollBeat + visBeats) / 4);

          for (let bar = firstBar; bar <= lastBar; bar++) {
            const x = leftPad + (bar * 4 - scrollBeat) * pxPerBeat;
            if (x < -40 || x > rw) continue;
            rctx.fillStyle = '#94a3b8';
            rctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
            const mText = `M${bar + 1}`;
            rctx.fillText(mText, x + 4, 17);

            const sym = measureChords.get(bar);
            if (sym && sym !== 'N.C.') {
              const bx = x + 28;
              const tw = Math.max(24, sym.length * 6.5 + 10);
              rctx.fillStyle = '#172554';
              rctx.strokeStyle = '#3b82f6';
              rctx.lineWidth = 0.8;
              rctx.beginPath();
              rctx.roundRect(bx, 6, tw, 16, 4);
              rctx.fill();
              rctx.stroke();

              rctx.fillStyle = '#e0f2fe';
              rctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
              rctx.fillText(sym, bx + 5, 17);
            }
          }
          rctx.restore();
        }
      }

      // 2. Viewport-Virtualised Multi-Track 6-String Tab Staves Canvas
      const canvas = staveCanvasRef.current;
      const wrap = scrollWrapRef.current;
      if (!canvas || !wrap) return;
      const cw = Math.max(240, canvas.parentElement?.clientWidth || 720);
      const ch = Math.max(240, wrap.clientHeight || 480);
      canvas.style.width = `${cw}px`;
      canvas.style.height = `${ch}px`;
      if (canvas.width !== Math.round(cw * dpr)) canvas.width = Math.round(cw * dpr);
      if (canvas.height !== Math.round(ch * dpr)) canvas.height = Math.round(ch * dpr);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      ctx.fillStyle = palette.bgEdge;
      ctx.fillRect(0, 0, cw, ch);

      const curScrollTop = wrap.scrollTop || 0;
      const startRow = Math.max(0, Math.floor(curScrollTop / ROW_HEIGHT));
      const endRow = Math.min(visibleTracks.length - 1, Math.ceil((curScrollTop + ch) / ROW_HEIGHT));

      const leftPad = 24;
      const visBeats = (cw - leftPad) / pxPerBeat;
      const minWhole = scrollBeat / 4 - 0.5;
      const maxWhole = (scrollBeat + visBeats) / 4 + 0.5;
      const firstBar = Math.max(0, Math.floor(scrollBeat / 4));
      const lastBar = Math.ceil((scrollBeat + visBeats) / 4);

      for (let r = startRow; r <= endRow; r++) {
        const track = visibleTracks[r];
        if (!track) continue;
        const rowY = r * ROW_HEIGHT - curScrollTop;

        // Luminous Midnight Indigo stave backdrop gradient
        const grad = ctx.createRadialGradient(
          cw * 0.28,
          rowY + ROW_HEIGHT * 0.5,
          12,
          cw * 0.28,
          rowY + ROW_HEIGHT * 0.5,
          cw * 0.85
        );
        grad.addColorStop(0, palette.bgGlow);
        grad.addColorStop(0.65, palette.bg);
        grad.addColorStop(1, palette.bgEdge);
        ctx.fillStyle = grad;
        ctx.fillRect(0, rowY, cw, ROW_HEIGHT);

        // Row bottom divider
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(0, rowY + ROW_HEIGHT - 1, cw, 1);

        const staveTop = rowY + 18;
        const staveBot = rowY + ROW_HEIGHT - 18;
        const stringStep = (staveBot - staveTop) / 5;

        // 6 Guitar strings + left e B G D A E labels
        ctx.font = '600 9px ui-monospace, SFMono-Regular, monospace';
        for (let s = 0; s < 6; s++) {
          const sy = staveTop + (5 - s) * stringStep;
          ctx.strokeStyle = palette.stringColor;
          ctx.lineWidth = 0.9 + (5 - s) * 0.08;
          ctx.beginPath();
          ctx.moveTo(leftPad, sy);
          ctx.lineTo(cw, sy);
          ctx.stroke();

          ctx.fillStyle = '#94a3b8';
          ctx.fillText(STRING_NAMES[s], 8, sy + 3);
        }

        // Measure bar lines
        for (let bar = firstBar; bar <= lastBar; bar++) {
          const bx = leftPad + (bar * 4 - scrollBeat) * pxPerBeat;
          if (bx < leftPad || bx > cw) continue;
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(bx, staveTop - 4);
          ctx.lineTo(bx, staveBot + 4);
          ctx.stroke();
        }

        // Visible fret + pitch badges (O(log N + K))
        const visibleNotes = track.index.queryRangeInto(minWhole, maxWhole, scratchRef.current);
        ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
        for (let i = 0; i < visibleNotes.length; i++) {
          const ev = visibleNotes[i];
          const nx = leftPad + (ev.startWhole * 4 - scrollBeat) * pxPerBeat;
          const durPx = Math.max(12, (ev.endWhole - ev.startWhole) * pxPerWhole - 2);
          if (nx + durPx < leftPad || nx > cw) continue;

          const sy = staveTop + (5 - ev.stringIndex) * stringStep;
          const activeNow = isPlaying && beat / 4 >= ev.startWhole && beat / 4 <= ev.endWhole;

          // Colored sustain tail bar along string
          ctx.fillStyle = activeNow ? '#6ee7b7' : track.color;
          ctx.globalAlpha = activeNow ? 0.9 : 0.55;
          ctx.fillRect(Math.max(leftPad, nx), sy - 1.5, Math.max(4, durPx), 3);
          ctx.globalAlpha = 1;

          // Crisp fret + note pill badge (e.g. "5 A4", "13 F5", "D4")
          const pitchLbl = formatMidiPitchDisplay(ev.midi);
          const badgeText = ev.fret > 0 ? `${ev.fret} ${pitchLbl}` : pitchLbl;
          const badgeW = Math.min(Math.max(24, badgeText.length * 5.8 + 8), Math.max(28, durPx));
          const badgeX = Math.max(leftPad, nx);

          ctx.fillStyle = activeNow ? '#065f46' : '#081229';
          ctx.strokeStyle = activeNow ? '#34d399' : track.color;
          ctx.lineWidth = activeNow ? 1.4 : 1;
          ctx.beginPath();
          ctx.roundRect(badgeX, sy - 7.5, badgeW, 15, 3);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.save();
          ctx.beginPath();
          ctx.rect(badgeX + 2, sy - 7.5, badgeW - 4, 15);
          ctx.clip();
          ctx.fillText(badgeText, badgeX + 4, sy + 3);
          ctx.restore();
        }
      }

      // Bright Emerald Playhead Line spanning all staves
      const px = leftPad + (beat - scrollBeat) * pxPerBeat;
      if (px >= leftPad && px <= cw) {
        ctx.strokeStyle = palette.playheadColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, ch);
        ctx.stroke();
      }

      ctx.restore();
    };

    drawAll(beatRef.current);
    const onResize = () => drawAll(beatRef.current);
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize);
    const unsub = playheadBus
      ? playheadBus.subscribe((snap) => {
          beatRef.current = snap.quarterBeat;
          drawAll(snap.quarterBeat);
          if (Math.abs(snap.quarterBeat - liveBeat) >= 0.5) {
            setLiveBeat(snap.quarterBeat);
          }
        })
      : undefined;

    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
      unsub?.();
    };
  }, [visibleTracks, palette, pxPerWhole, viewportBeat, isPlaying, playheadBus, measureChords, scrollTop, liveBeat]);

  const scrollChips = (dir: -1 | 1) => {
    chipStripRef.current?.scrollBy({ left: dir * 200, behavior: 'smooth' });
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#060a14] text-slate-100 select-none overflow-hidden">
      {/* Header Row 1 */}
      <div className="h-9 px-3 bg-[#0b1120] border-b border-slate-800/90 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap">
          TAB & VOICE-LEADING CHORD FLOW
        </span>
        <div className="flex items-center gap-3">
          {cleanHud && (
            <button
              type="button"
              onClick={() => setCleanHud(false)}
              className="px-2 py-0.5 rounded bg-blue-600/20 border border-blue-500/50 text-blue-300 text-[11px] font-medium cursor-pointer"
            >
              Show HUD
            </button>
          )}
          <span className="text-xs font-mono font-semibold text-emerald-400 tabular-nums whitespace-nowrap">
            {playableEvents.length} Notes Compiled
          </span>
        </div>
      </div>

      {/* Header Row 2: Track Filter Bar + Scroll Theme & View Controls */}
      {!cleanHud && (
        <div className="px-3 py-2 bg-[#080d1a] border-b border-slate-800/90 flex flex-col gap-2 shrink-0">
          {/* Sub-row A: All button + Dropdown + Track Chips */}
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedTrack('all')}
              className={`px-2.5 py-1 rounded text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                selectedTrack === 'all'
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'bg-[#0f172a] border border-slate-700 text-slate-200 hover:text-white'
              }`}
            >
              All ({allTrackStaves.length})
            </button>

            <select
              aria-label="Filter Tab Track"
              value={selectedTrack}
              onChange={(e) => setSelectedTrack(e.target.value)}
              className="bg-[#0f172a] border border-slate-700/80 text-slate-200 rounded px-2 py-1 text-xs cursor-pointer shrink-0 outline-none max-w-[175px]"
            >
              <option value="all">All Instruments ({allTrackStaves.length})</option>
              {allTrackStaves.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.count})
                </option>
              ))}
            </select>

            <button
              type="button"
              aria-label="Scroll Tab Tracks Left"
              onClick={() => scrollChips(-1)}
              className="p-1 rounded bg-[#0f172a] border border-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            <div
              ref={chipStripRef}
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1"
            >
              {allTrackStaves.map((t) => {
                const active = selectedTrack === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTrack(active ? 'all' : t.id)}
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer shrink-0 border transition-colors ${
                      active
                        ? 'bg-blue-950/80 border-blue-400 text-white font-semibold'
                        : 'bg-[#0c1324] border-slate-800 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                    <span>{t.id}</span>
                    <span className="text-slate-500">({t.count})</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-label="Scroll Tab Tracks Right"
              onClick={() => scrollChips(1)}
              className="p-1 rounded bg-[#0f172a] border border-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Sub-row B: Scroll Color, Zoom, Fit All, Clean HUD, Rotate, Fullscreen */}
          <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs">
            <div className="flex items-center gap-1.5 bg-[#0c1324] border border-slate-800 rounded px-2 py-0.5">
              <span className="text-slate-400 text-[11px]">Scroll Color:</span>
              <select
                aria-label="Guitar Tab Theme"
                value={themeId}
                onChange={(e) => setThemeId(e.target.value as GuitarScrollThemeId)}
                className="bg-transparent text-slate-100 text-[11px] font-medium cursor-pointer outline-none"
              >
                {Object.values(GUITAR_SCROLL_THEMES).map((t) => (
                  <option key={t.id} value={t.id} className="bg-slate-900 text-slate-100">
                    {t.label}
                  </option>
                ))}
              </select>
              <span
                className="w-3 h-3 rounded-sm border border-slate-500 shrink-0"
                style={{ backgroundColor: palette.swatch }}
              />
            </div>

            <div className="flex items-center bg-[#0c1324] border border-slate-800 rounded px-1 py-0.5 font-mono tabular-nums">
              <button
                type="button"
                onClick={() => setZoomPct((z) => Math.max(50, z - 20))}
                className="px-1.5 text-slate-300 hover:text-white cursor-pointer"
              >
                -
              </button>
              <span className="px-1 text-[11px] text-slate-200">{zoomPct}%</span>
              <button
                type="button"
                onClick={() => setZoomPct((z) => Math.min(240, z + 20))}
                className="px-1.5 text-slate-300 hover:text-white cursor-pointer"
              >
                +
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setZoomPct(100);
                setViewportBeat(0);
                setSelectedTrack('all');
              }}
              className="px-2 py-0.5 rounded bg-[#0c1324] hover:bg-[#152038] border border-slate-800 text-emerald-300 text-[11px] font-medium cursor-pointer"
            >
              Fit All
            </button>

            <button
              type="button"
              onClick={() => setCleanHud(true)}
              className="px-2 py-0.5 rounded bg-[#0c1324] hover:bg-[#152038] border border-slate-800 text-slate-300 text-[11px] font-medium cursor-pointer"
            >
              Clean HUD
            </button>

            {onToggleIphonePortrait && (
              <button
                type="button"
                onClick={onToggleIphonePortrait}
                className="px-2 py-0.5 rounded bg-[#0c1324] hover:bg-[#152038] border border-slate-800 text-slate-300 text-[11px] font-medium cursor-pointer"
              >
                Rotate Portrait
              </button>
            )}

            {onToggleFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                className="px-2 py-0.5 rounded bg-[#0c1324] hover:bg-[#152038] border border-slate-800 text-slate-300 text-[11px] font-medium cursor-pointer"
              >
                Fullscreen
              </button>
            )}
          </div>
        </div>
      )}

      {/* Hero Chord & Guitar Voicing Banner */}
      <div className="px-4 py-2.5 bg-gradient-to-r from-[#090f1e] via-[#0d162c] to-[#090f1e] border-b border-slate-800/90 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <div className="text-2xl font-extrabold font-mono text-white tracking-tight shrink-0 min-w-[64px]">
            {activeHeroInfo.voicing.chord.symbol}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              TAB STAVES ({visibleTracks.length} {visibleTracks.length === 1 ? 'TRACK' : 'TRACKS'})
            </span>
            <span className="text-xs font-mono text-slate-300 truncate">
              M{activeHeroInfo.measure} • Notes:{' '}
              {activeHeroInfo.midis.length > 0
                ? activeHeroInfo.midis.slice(0, 7).map(formatMidiPitchDisplay).join(' - ')
                : '—'}
            </span>
          </div>
        </div>

        {/* Hero Guitar Chord Diagram Card */}
        <div className="bg-[#060a14] border border-slate-700/80 rounded-lg px-3 py-1.5 flex items-center gap-3 shrink-0">
          <div className="flex flex-col items-end font-mono leading-tight">
            <span className="text-[9px] font-bold uppercase tracking-wider text-amber-400">GUITAR</span>
            <span className="text-[11px] text-slate-300">{activeHeroInfo.voicing.baseFret}fr</span>
          </div>
          <MiniFretboardSvg voicing={activeHeroInfo.voicing} />
        </div>
      </div>

      {/* Synchronized Sticky Table Header */}
      <div className="h-7 bg-[#080d1a] border-b border-slate-800 flex items-center shrink-0">
        <div className="w-[216px] px-3 border-r border-slate-800 flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400 shrink-0">
          <span>INSTRUMENT / FRETBOARD</span>
          <span className="text-slate-500">6-STR TAB</span>
        </div>
        <div className="flex-1 h-full overflow-hidden">
          <canvas ref={rulerCanvasRef} className="w-full h-full block" />
        </div>
      </div>

      {/* Multi-Track Synchronized Scrolling Body */}
      <div
        ref={scrollWrapRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onWheel={(e) => {
          if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            setViewportBeat((b) => Math.max(0, b + delta * 0.015));
          }
        }}
        className="flex-1 overflow-y-auto min-h-0 flex relative bg-[#060a14]"
      >
        {/* Left Instrument & Mini Fretboard Column */}
        <div className="w-[216px] shrink-0 border-r border-slate-800 bg-[#080d19]">
          {visibleTracks.map((track) => {
            const activeNotes = track.index.queryPoint(currentWhole, { inclusiveEnd: true, startEps: 0.02 });
            const primary = activeNotes[0] ?? null;
            const trackVoicing = primary ? computeGuitarVoicing(activeNotes.map((n) => n.midi)) : null;
            const isFocused = selectedTrack === track.id;

            return (
              <div
                key={track.id}
                style={{ height: `${ROW_HEIGHT}px` }}
                className="px-3 py-2 border-b border-slate-800/80 flex flex-col justify-between bg-[#080e1c] hover:bg-[#0c1428] transition-colors"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: track.color }} />
                    <span className="text-xs font-semibold text-slate-100 truncate" title={track.name}>
                      {track.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedTrack(isFocused ? 'all' : track.id)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer shrink-0 transition-colors ${
                      isFocused
                        ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                        : 'bg-[#0b1222] border-slate-700/80 text-amber-300/90 hover:border-amber-400/60'
                    }`}
                  >
                    {isFocused ? 'All' : 'Focus'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 my-0.5">
                  <div className="flex flex-col leading-tight min-w-0">
                    <span className="text-sm font-bold font-mono text-white">
                      {primary ? formatPitchClassDisplay(primary.midi) : '—'}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 truncate">
                      {primary ? formatMidiPitchDisplay(primary.midi) : `${track.id} (${track.count}n)`}
                    </span>
                  </div>
                  <MiniFretboardSvg voicing={trackVoicing} accentColor={track.color} compact />
                </div>

                <div className="flex items-center justify-between text-[9px] font-mono text-slate-500">
                  <span className="truncate">{track.id}</span>
                  <span className="tracking-widest">e B G D A E</span>
                </div>
              </div>
            );
          })}
          {visibleTracks.length === 0 && (
            <div className="p-4 text-xs text-slate-500 font-mono">No tracks compiled.</div>
          )}
        </div>

        {/* Right Sticky Viewport-Sized Canvas2D Stave Plane */}
        <div
          className="flex-1 min-w-0 relative"
          style={{ height: `${Math.max(ROW_HEIGHT * visibleTracks.length, 320)}px` }}
        >
          <canvas
            ref={staveCanvasRef}
            className="sticky top-0 left-0 block"
          />
        </div>
      </div>
    </div>
  );
});

export default TabChordFlowView;
