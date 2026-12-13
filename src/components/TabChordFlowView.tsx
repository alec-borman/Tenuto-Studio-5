import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CompiledScore } from '../parser/DocumentParser';
import { AtomicEvent } from '../parser/ASTSerializer';
import { PlayheadBus } from '../utils/IntervalTimeIndex';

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
}

export type GuitarScrollThemeId = 'obsidian' | 'amber' | 'emerald' | 'midnight';

export interface GuitarScrollPalette {
  id: string;
  label: string;
  bg: string;
  stringColor: string;
  playheadColor: string;
  noteFill: string;
  noteText: string;
}

export const GUITAR_SCROLL_THEMES: Record<GuitarScrollThemeId, GuitarScrollPalette> = {
  obsidian: { id: 'obsidian', label: 'Obsidian', bg: '#0d1117', stringColor: '#30363d', playheadColor: '#38bdf8', noteFill: '#0ea5e9', noteText: '#ffffff' },
  amber: { id: 'amber', label: 'Warm Amber', bg: '#16110c', stringColor: '#443527', playheadColor: '#f59e0b', noteFill: '#d97706', noteText: '#111827' },
  emerald: { id: 'emerald', label: 'Emerald', bg: '#091512', stringColor: '#1f4037', playheadColor: '#34d399', noteFill: '#10b981', noteText: '#052e16' },
  midnight: { id: 'midnight', label: 'Midnight', bg: '#0f1024', stringColor: '#312e81', playheadColor: '#a78bfa', noteFill: '#7c3aed', noteText: '#ffffff' },
};

export function buildCustomGuitarScrollPalette(accent: string, bg = '#0d1117'): GuitarScrollPalette {
  return { id: 'custom', label: 'Custom', bg, stringColor: '#334155', playheadColor: accent, noteFill: accent, noteText: '#ffffff' };
}

const STANDARD_TUNING = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4
const STRING_NAMES = ['E', 'A', 'D', 'G', 'B', 'e'];
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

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
  ['maj7', [0, 4, 7, 11]], ['m7', [0, 3, 7, 10]], ['7', [0, 4, 7, 10]], ['m7b5', [0, 3, 6, 10]],
  ['dim7', [0, 3, 6, 9]], ['', [0, 4, 7]], ['m', [0, 3, 7]], ['dim', [0, 3, 6]],
  ['aug', [0, 4, 8]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['5', [0, 7]],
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
    const key = Math.round(st * 16);
    const cur = buckets.get(key) ?? { startWhole: st, endWhole: st + dur, midis: [] };
    cur.endWhole = Math.max(cur.endWhole, st + dur);
    cur.midis.push(ev.pitch.midi);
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
  const byTime = new Map<number, AtomicEvent[]>();
  for (const ev of events || []) {
    if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
    const key = Math.round((ev.startTime.numerator / Math.max(1, ev.startTime.denominator)) * 64);
    const list = byTime.get(key) ?? [];
    list.push(ev);
    byTime.set(key, list);
  }
  const out: TrackedVoiceEvent[] = [];
  for (const group of byTime.values()) {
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

const TabChordFlowView = React.memo(function TabChordFlowView({
  score,
  events,
  playheadBeat = 0,
  playheadBus,
}: TabChordFlowViewProps) {
  const [themeId, setThemeId] = useState<GuitarScrollThemeId>('obsidian');
  const [selectedTrack, setSelectedTrack] = useState<string>('all');
  const [liveBeat, setLiveBeat] = useState<number>(playheadBeat);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const palette = GUITAR_SCROLL_THEMES[themeId];

  useEffect(() => { setLiveBeat(playheadBeat); }, [playheadBeat]);

  const filteredEvents = useMemo(
    () => (selectedTrack === 'all' ? events : events.filter((e) => e.trackId === selectedTrack)),
    [events, selectedTrack]
  );

  const slices = useMemo(() => extractCodeChordSlices(filteredEvents), [filteredEvents]);
  const tabEvents = useMemo(() => buildTrueVoiceTrajectories(filteredEvents), [filteredEvents]);

  const currentWhole = liveBeat / 4;
  const activeSlice = useMemo(() => {
    for (let i = slices.length - 1; i >= 0; i--) {
      if (slices[i].startWhole <= currentWhole + 0.01) return slices[i];
    }
    return slices[0] ?? null;
  }, [slices, currentWhole]);

  useEffect(() => {
    const draw = (beat: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, w, h);

      const pxPerBeat = 72;
      const playheadX = 110;
      const topPad = 36;
      const rowGap = (h - topPad * 2) / 5;

      // 6 guitar strings (high e at top, low E at bottom)
      ctx.font = '11px monospace';
      for (let s = 0; s < 6; s++) {
        const y = topPad + (5 - s) * rowGap;
        ctx.strokeStyle = palette.stringColor;
        ctx.lineWidth = 1 + (5 - s) * 0.15;
        ctx.beginPath();
        ctx.moveTo(32, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(STRING_NAMES[s], 12, y + 4);
      }

      // Playhead line
      ctx.strokeStyle = palette.playheadColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playheadX, 14);
      ctx.lineTo(playheadX, h - 14);
      ctx.stroke();

      // Notes in viewport
      const minWhole = (beat - playheadX / pxPerBeat) / 4 - 0.5;
      const maxWhole = (beat + (w - playheadX) / pxPerBeat) / 4 + 0.5;
      ctx.font = 'bold 11px monospace';
      for (const ev of tabEvents) {
        if (ev.endWhole < minWhole || ev.startWhole > maxWhole) continue;
        const x = playheadX + (ev.startWhole * 4 - beat) * pxPerBeat;
        const y = topPad + (5 - ev.stringIndex) * rowGap;
        const durW = Math.max(20, (ev.endWhole - ev.startWhole) * 4 * pxPerBeat);
        const isActive = ev.startWhole <= beat / 4 && ev.endWhole >= beat / 4;
        ctx.fillStyle = isActive ? palette.playheadColor : palette.noteFill;
        ctx.globalAlpha = isActive ? 1 : 0.78;
        ctx.beginPath();
        ctx.roundRect(x, y - 10, Math.min(durW, 48), 20, 6);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = palette.noteText;
        ctx.fillText(String(ev.fret), x + 6, y + 4);
      }
    };

    draw(liveBeat);
    if (!playheadBus) return;
    return playheadBus.subscribe((snap) => {
      draw(snap.quarterBeat);
      if (Math.abs(snap.quarterBeat - liveBeat) > 0.25) setLiveBeat(snap.quarterBeat);
    });
  }, [tabEvents, palette, liveBeat, playheadBus]);

  return (
    <div className="flex flex-col h-full bg-[#0d1117] text-zinc-100 select-none">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-zinc-800 bg-zinc-950/90 text-xs gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-sky-400">Tab & Chord Flow</span>
          <select
            aria-label="Filter Tab Track"
            value={selectedTrack}
            onChange={(e) => setSelectedTrack(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-zinc-200"
          >
            <option value="all">All Tracks ({score?.defs?.length ?? 0})</option>
            {(score?.defs || []).map((d) => (
              <option key={d.id} value={d.id}>{d.name || d.id}</option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-zinc-400">Chord:</span>
          <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-mono font-bold">
            {activeSlice?.chord.symbol ?? 'N.C.'}
          </span>
          <select
            aria-label="Guitar Tab Theme"
            value={themeId}
            onChange={(e) => setThemeId(e.target.value as GuitarScrollThemeId)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-zinc-200"
          >
            {Object.values(GUITAR_SCROLL_THEMES).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex-1 relative overflow-hidden">
          <canvas ref={canvasRef} width={960} height={240} className="w-full h-full block" />
        </div>
        {activeSlice && (
          <div className="w-40 border-l border-zinc-800 bg-zinc-950/80 p-3 flex flex-col items-center justify-center gap-2 shrink-0">
            <div className="text-lg font-bold font-mono text-sky-300">{activeSlice.chord.symbol}</div>
            <div className="grid grid-cols-6 gap-1.5 text-[10px] font-mono text-center">
              {activeSlice.voicing.strings.map((s) => (
                <div key={s.stringIndex} className="flex flex-col items-center">
                  <span className="text-zinc-500">{STRING_NAMES[s.stringIndex]}</span>
                  <span className="mt-1 px-1 py-0.5 rounded bg-zinc-800 text-zinc-100">
                    {s.fret === null ? 'x' : s.fret}
                  </span>
                </div>
              ))}
            </div>
            <div className="text-[10px] text-zinc-500 font-mono">
              {activeSlice.midis.slice(0, 6).map(formatMidiPitchDisplay).join(' ')}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export default TabChordFlowView;
