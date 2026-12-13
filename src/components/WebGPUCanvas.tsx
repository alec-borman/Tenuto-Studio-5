import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { isMidiInScale } from '../parser/PitchEngine';
import AutomationLaneEditor from './AutomationLaneEditor';
import { AutomationCurveType, AutomationLane } from '../audio/AutomationEngine';
import { MidiGeneratorType, MidiTransformType } from '../mutator/MidiTransformAndGeneratorEngine';
import { IntervalTimeIndex, PlayheadBus } from '../utils/IntervalTimeIndex';

export function calculateProjectionCoordinates(
  event: any,
  startTime: { numerator: number; denominator: number },
  zScale: number,
  rowHeight: number
) {
  const startFraction = startTime.numerator / Math.max(1, startTime.denominator);
  const durationFraction = event.duration.numerator / Math.max(1, event.duration.denominator);
  return {
    x: startFraction * zScale,
    y: (127 - event.pitch.midi) * rowHeight,
    width: durationFraction * zScale,
  };
}

// Rich orchestral track palette matching Tenuto Studio 5 Piano Roll
const TRACK_PALETTE = [
  '#7c6df2', // indigo-violet (vln1)
  '#818cf8', // periwinkle (vln2)
  '#2dd4bf', // bright teal (vla)
  '#eab308', // warm gold (vc)
  '#f59e0b', // amber (cb)
  '#38bdf8', // sky blue (fl)
  '#34d399', // emerald (ob)
  '#a78bfa', // lavender (cl)
  '#fb923c', // warm orange (bsn)
  '#facc15', // horn gold (hn)
  '#fb7185', // coral (tpt)
  '#60a5fa', // cornflower (tbn)
  '#c084fc', // orchid
  '#4ade80', // mint
];

export function colorForTrackIndex(index: number): string {
  return TRACK_PALETTE[((index % TRACK_PALETTE.length) + TRACK_PALETTE.length) % TRACK_PALETTE.length];
}

const NOTE_NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];
const KEY_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function formatNotePillLabel(ev: any): { text: string; ramp: 'cresc' | 'dim' | null } {
  const midi = Math.round(ev.pitch?.midi ?? 60);
  const pc = ((midi % 12) + 12) % 12;
  const oct = Math.floor(midi / 12) - 1;
  const raw = String(ev.rawToken || '').toLowerCase();
  const baseName = `${NOTE_NAMES[pc]}${oct}`;

  let ramp: 'cresc' | 'dim' | null = null;
  let glyph = '';
  if (raw.includes('.cresc')) {
    ramp = 'cresc';
    glyph = ' <';
  } else if (raw.includes('.dim') || raw.includes('.decresc')) {
    ramp = 'dim';
    glyph = ' >';
  } else if (raw.includes('.vib')) {
    glyph = ' ~';
  }
  return { text: `${baseName}${glyph}`, ramp };
}

const WebGPUCanvas = React.memo(function WebGPUCanvas({
  events = [],
  trackDefs = [],
  playheadBeat = 0,
  isPlaying = false,
  playheadBus,
  isActiveView = true,
  rootKey = 'C',
  scaleName = 'major',
  automationLanes = [],
  onMutation,
  onSelect,
  onCommitAutomation,
  onApplyMidiTransform,
  onGenerateMidiPattern,
}: {
  events?: any[];
  trackDefs?: Array<{ id: string; name?: string }>;
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  isActiveView?: boolean;
  rootKey?: string;
  scaleName?: string;
  automationLanes?: AutomationLane[];
  onMutation?: (eventData: any, deltaX: number, semitoneDelta?: number, zScale?: number) => void;
  onSelect?: (nodeData: any) => void;
  onCommitAutomation?: (trackId: string, measureNumber: number, param: string, values: number[], curve: AutomationCurveType) => void;
  onApplyMidiTransform?: (transform: MidiTransformType, trackId?: string | null) => void;
  onGenerateMidiPattern?: (generator: MidiGeneratorType, trackId?: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipStripRef = useRef<HTMLDivElement | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<string>('all');
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [showAutomation, setShowAutomation] = useState<boolean>(false);
  const [showMidiTools, setShowMidiTools] = useState<boolean>(false);
  const [viewportBeat, setViewportBeat] = useState<number>(0);
  const [selectedAstId, setSelectedAstId] = useState<string | null>(null);

  const pxPerWhole = useMemo(() => Math.round(240 * (zoomPct / 100)), [zoomPct]);

  const playable = useMemo(() => {
    return (events || []).filter((e) => e?.pitch && !e.pitch.isRest && !e.pitch.isSpacer && e.startTime);
  }, [events]);

  const trackMeta = useMemo(() => {
    const counts = new Map<string, number>();
    const order: string[] = [];
    for (const d of trackDefs || []) {
      if (!counts.has(d.id)) {
        counts.set(d.id, 0);
        order.push(d.id);
      }
    }
    for (const e of playable) {
      const id = e.trackId || 'pno';
      if (!counts.has(id)) order.push(id);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return order
      .filter((id) => (counts.get(id) || 0) > 0)
      .map((id, idx) => ({
        id,
        count: counts.get(id) || 0,
        color: colorForTrackIndex(idx),
      }));
  }, [playable, trackDefs]);

  const trackColorMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of trackMeta) m.set(t.id, t.color);
    return m;
  }, [trackMeta]);

  const filtered = useMemo(
    () => (selectedTrack === 'all' ? playable : playable.filter((e) => (e.trackId || 'pno') === selectedTrack)),
    [playable, selectedTrack]
  );

  const timeIndex = useMemo(() => IntervalTimeIndex.fromEvents(filtered), [filtered]);

  const pitchBounds = useMemo(() => {
    let minM = 48;
    let maxM = 84;
    if (filtered.length > 0) {
      minM = 127;
      maxM = 0;
      for (const e of filtered) {
        const m = e.pitch.midi;
        if (m < minM) minM = m;
        if (m > maxM) maxM = m;
      }
      // Keep a comfortable viewport span (~38-48 semitones) so note pills stay crisp and legible
      if (maxM - minM < 28) {
        const mid = Math.round((minM + maxM) / 2);
        minM = mid - 16;
        maxM = mid + 16;
      }
    }
    return { minM: Math.max(21, minM - 2), maxM: Math.min(108, maxM + 3) };
  }, [filtered]);

  const beatRef = useRef<number>(playheadBeat);
  beatRef.current = playheadBeat;
  const visibleScratchRef = useRef<Array<{ event: any; startWhole: number; endWhole: number }>>([]);

  useEffect(() => {
    if (!isActiveView) return;

    const draw = (currentBeat: number) => {
      const canvas = canvasRef.current;
      const box = containerRef.current;
      if (!canvas || !box) return;

      const cssW = Math.max(320, box.clientWidth || 960);
      const cssH = Math.max(240, box.clientHeight || 560);
      const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);

      const rulerH = 24;
      const keyGutter = 46;
      const plotH = Math.max(120, cssH - rulerH);
      const pxPerBeat = pxPerWhole / 4;
      const scrollBeat = isPlaying ? Math.max(0, currentBeat - 1.5) : viewportBeat;
      const visibleBeats = (cssW - keyGutter) / pxPerBeat;
      const minWhole = scrollBeat / 4 - 0.5;
      const maxWhole = (scrollBeat + visibleBeats) / 4 + 0.5;

      const rows = Math.max(18, pitchBounds.maxM - pitchBounds.minM + 1);
      const rowH = plotH / rows;

      // Deep midnight canvas fill
      ctx.fillStyle = '#060a14';
      ctx.fillRect(0, 0, cssW, cssH);

      // Horizontal piano lane grid + left piano keybed
      for (let m = pitchBounds.minM; m <= pitchBounds.maxM; m++) {
        const y = rulerH + (pitchBounds.maxM - m) * rowH;
        const pc = ((m % 12) + 12) % 12;
        const isBlack = pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
        const inScale = isMidiInScale(m, rootKey, scaleName);

        ctx.fillStyle = isBlack ? '#070b15' : inScale ? '#0c1322' : '#090f1d';
        ctx.fillRect(keyGutter, y, cssW - keyGutter, rowH);

        // Subtle horizontal hairline divider
        ctx.fillStyle = pc === 0 ? '#1e2b45' : '#111a2d';
        ctx.fillRect(keyGutter, y + rowH - 0.5, cssW - keyGutter, pc === 0 ? 1 : 0.5);

        // Keybed block
        ctx.fillStyle = isBlack ? '#0f1626' : '#1b2438';
        ctx.fillRect(0, y, keyGutter - 1, Math.max(1, rowH - 0.5));
        if (pc === 0 || pc === 5 || pc === 9) {
          ctx.fillStyle = pc === 0 ? '#94a3b8' : '#64748b';
          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`${KEY_NAMES[pc]}${Math.floor(m / 12) - 1}`, 22, y + Math.min(rowH - 2, rowH * 0.72));
        }
      }

      // Vertical gutter divider
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(keyGutter - 1, rulerH, 1, plotH);

      // Top Measure Ruler background
      ctx.fillStyle = '#090f1e';
      ctx.fillRect(0, 0, cssW, rulerH);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, rulerH - 1, cssW, 1);

      // Measure & beat gridlines (O(visible beats))
      const firstBeat = Math.max(0, Math.floor(scrollBeat));
      const lastBeat = Math.ceil(scrollBeat + visibleBeats);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = keyGutter + (b - scrollBeat) * pxPerBeat;
        if (x < keyGutter) continue;
        const isBar = b % 4 === 0;
        ctx.strokeStyle = isBar ? '#283650' : '#121b2e';
        ctx.lineWidth = isBar ? 1 : 0.6;
        ctx.beginPath();
        ctx.moveTo(x, isBar ? 0 : rulerH);
        ctx.lineTo(x, cssH);
        ctx.stroke();

        if (isBar) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`M${b / 4 + 1}`, x + 4, 15);
        }
      }

      // Query only visible notes in O(log N + K)
      const visible = timeIndex.queryRangeInto(minWhole, maxWhole, visibleScratchRef.current);
      const pillH = Math.max(8, Math.min(18, rowH - 2));
      const radius = Math.min(5, pillH * 0.35);

      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (let i = 0; i < visible.length; i++) {
        const item = visible[i];
        const ev = item.event;
        const stWhole = item.startWhole;
        const durWhole = Math.max(1 / 32, item.endWhole - stWhole);
        const rawX = keyGutter + (stWhole * 4 - scrollBeat) * pxPerBeat;
        const rawW = Math.max(8, durWhole * pxPerWhole - 2);
        const x = Math.max(keyGutter + 1, rawX);
        const nw = Math.max(4, rawX + rawW - x);
        if (x > cssW || nw <= 1) continue;

        const y = rulerH + (pitchBounds.maxM - ev.pitch.midi) * rowH + (rowH - pillH) * 0.5;
        const activeNow = isPlaying && currentBeat / 4 >= stWhole && currentBeat / 4 <= item.endWhole;
        const isSel = selectedAstId && ev.astNodeId === selectedAstId;
        const baseColor = trackColorMap.get(ev.trackId || 'pno') || '#7c6df2';
        const { text, ramp } = formatNotePillLabel(ev);

        // Fill note pill (with crescendo/diminuendo ramp gradient when applicable)
        if (ramp) {
          const grad = ctx.createLinearGradient(x, y, x + nw, y);
          if (ramp === 'cresc') {
            grad.addColorStop(0, `${baseColor}48`);
            grad.addColorStop(1, baseColor);
          } else {
            grad.addColorStop(0, baseColor);
            grad.addColorStop(1, `${baseColor}48`);
          }
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = baseColor;
        }

        ctx.beginPath();
        ctx.roundRect(x, y, nw, pillH, radius);
        ctx.fill();

        // Subtle crisp border + active glow
        ctx.strokeStyle = activeNow ? '#6ee7b7' : isSel ? '#facc15' : 'rgba(255,255,255,0.22)';
        ctx.lineWidth = activeNow || isSel ? 1.5 : 0.8;
        ctx.stroke();

        // Crisp note text inside pill
        if (nw >= 24 && pillH >= 10) {
          ctx.fillStyle = activeNow ? '#ffffff' : '#0b1120';
          // Use light text for indigo/violet tracks, crisp dark or white for contrast
          const darkFill = baseColor === '#7c6df2' || baseColor === '#818cf8' || baseColor === '#60a5fa' || baseColor === '#a78bfa';
          ctx.fillStyle = darkFill || activeNow ? '#f8fafc' : '#090d16';
          ctx.save();
          ctx.beginPath();
          ctx.rect(x + 3, y, nw - 6, pillH);
          ctx.clip();
          ctx.fillText(text, x + 5, y + pillH * 0.72);
          ctx.restore();
        }
      }

      // Bright Emerald Playhead Cursor
      const px = keyGutter + (currentBeat - scrollBeat) * pxPerBeat;
      if (px >= keyGutter && px <= cssW) {
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.28)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, cssH);
        ctx.stroke();

        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, cssH);
        ctx.stroke();
      }

      ctx.restore();
    };

    draw(beatRef.current);
    const onResize = () => draw(beatRef.current);
    if (typeof window !== 'undefined') window.addEventListener('resize', onResize);
    const unsub = playheadBus ? playheadBus.subscribe((snap) => draw(snap.quarterBeat)) : undefined;
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
      unsub?.();
    };
  }, [isActiveView, timeIndex, pxPerWhole, viewportBeat, pitchBounds, isPlaying, rootKey, scaleName, selectedAstId, playheadBus, trackColorMap]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const keyGutter = 46;
    const rulerH = 24;
    if (cx < keyGutter || cy < rulerH) return;

    const scrollBeat = isPlaying ? Math.max(0, beatRef.current - 1.5) : viewportBeat;
    const clickWhole = (scrollBeat + (cx - keyGutter) / (pxPerWhole / 4)) / 4;
    const rows = Math.max(18, pitchBounds.maxM - pitchBounds.minM + 1);
    const clickMidi = Math.round(pitchBounds.maxM - ((cy - rulerH) / Math.max(1, rect.height - rulerH)) * rows);

    const nearby = timeIndex.queryRange(clickWhole - 0.125, clickWhole + 0.125);
    const hit = nearby.find((it) => Math.abs(it.event.pitch.midi - clickMidi) <= 1)?.event;
    if (hit) {
      setSelectedAstId(hit.astNodeId || null);
      onSelect?.({
        type: 'note',
        rawToken: hit.rawToken || hit.pitch.noteName,
        trackId: hit.trackId,
        duration: `${hit.duration?.numerator ?? 1}/${hit.duration?.denominator ?? 4}`,
        velocity: hit.physics?.velocity ?? hit.velocity ?? 90,
        line: hit.line ?? 1,
        col: hit.col ?? 1,
        articulation: hit.physics?.articulation || '',
        sourceStartOffset: hit.sourceStartOffset,
        sourceEndOffset: hit.sourceEndOffset,
      });
      if (e.shiftKey && onMutation) {
        onMutation(hit, 0, e.altKey ? -1 : 1, pxPerWhole);
      }
    }
  };

  const scrollChips = (dir: -1 | 1) => {
    chipStripRef.current?.scrollBy({ left: dir * 180, behavior: 'smooth' });
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#060a14] text-slate-100 select-none overflow-hidden">
      {/* Piano Roll Header Row 1 */}
      <div className="h-9 px-3 bg-[#0b1120] border-b border-slate-800/90 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap">
          SCROLLING PIANO ROLL VIEW
        </span>
        <span className="text-xs font-mono font-semibold text-emerald-400 tabular-nums whitespace-nowrap">
          {playable.length} Notes Compiled
        </span>
      </div>

      {/* Piano Roll Header Row 2: Track Chips & Controls */}
      <div className="px-3 py-1.5 bg-[#080d1a] border-b border-slate-800/90 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setSelectedTrack('all')}
            className={`px-2.5 py-1 rounded text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              selectedTrack === 'all'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-[#0f172a] border border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            All Instruments ({trackMeta.length})
          </button>

          <select
            aria-label="Filter Piano Roll Track"
            value={selectedTrack}
            onChange={(e) => setSelectedTrack(e.target.value)}
            className="bg-[#0f172a] border border-slate-700/80 text-slate-200 rounded px-2 py-1 text-xs cursor-pointer shrink-0 outline-none max-w-[160px]"
          >
            <option value="all">Jump to Track ({trackMeta.length})...</option>
            {trackMeta.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} ({t.count})
              </option>
            ))}
          </select>

          <button
            type="button"
            aria-label="Scroll Tracks Left"
            onClick={() => scrollChips(-1)}
            className="p-1 rounded bg-[#0f172a] border border-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          <div
            ref={chipStripRef}
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1"
          >
            {trackMeta.map((t) => {
              const active = selectedTrack === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTrack(active ? 'all' : t.id)}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-mono cursor-pointer shrink-0 border transition-colors ${
                    active
                      ? 'bg-blue-950/80 border-blue-500 text-white font-semibold'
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
            aria-label="Scroll Tracks Right"
            onClick={() => scrollChips(1)}
            className="p-1 rounded bg-[#0f172a] border border-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right Zoom / Fit / Clip Env / MIDI Tools */}
        <div className="flex items-center gap-1.5 shrink-0 text-xs">
          <div className="flex items-center bg-[#0c1324] border border-slate-800 rounded px-1 py-0.5 font-mono tabular-nums">
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.max(40, z - 20))}
              className="px-1.5 text-slate-300 hover:text-white cursor-pointer"
            >
              -
            </button>
            <span className="px-1 text-[11px] text-slate-200">{zoomPct}%</span>
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.min(260, z + 20))}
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
            className="px-2 py-1 rounded bg-[#0c1324] hover:bg-[#152038] border border-slate-800 text-emerald-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Fit All
          </button>

          <button
            type="button"
            onClick={() => setShowAutomation((v) => !v)}
            className={`px-2 py-1 rounded border font-medium cursor-pointer whitespace-nowrap transition-colors ${
              showAutomation
                ? 'bg-sky-600/30 border-sky-400 text-sky-200'
                : 'bg-[#0c1324] hover:bg-[#152038] border-slate-800 text-sky-300'
            }`}
          >
            Clip Env
          </button>

          <button
            type="button"
            onClick={() => setShowMidiTools((v) => !v)}
            className={`px-2 py-1 rounded border font-medium cursor-pointer whitespace-nowrap transition-colors ${
              showMidiTools
                ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200'
                : 'bg-[#0c1324] hover:bg-[#152038] border-slate-800 text-indigo-300'
            }`}
          >
            MIDI Tools
          </button>
        </div>
      </div>

      {/* Expandable MIDI Tools Drawer */}
      {showMidiTools && (
        <div className="px-3 py-1.5 bg-[#0a1020] border-b border-slate-800 flex flex-wrap items-center gap-2 text-xs shrink-0">
          {onApplyMidiTransform && (
            <select
              aria-label="MIDI Transform"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) {
                  onApplyMidiTransform(e.target.value as MidiTransformType, selectedTrack === 'all' ? null : selectedTrack);
                }
                e.target.value = '';
              }}
              className="bg-[#0f172a] border border-slate-700 rounded px-2 py-1 text-slate-200"
            >
              <option value="">Transform Notes...</option>
              <option value="arpeggiate">Arpeggiate</option>
              <option value="strum">Strum</option>
              <option value="connect_legato">Connect Legato</option>
              <option value="humanize">Humanize</option>
              <option value="negative_harmony">Negative Harmony</option>
            </select>
          )}
          {onGenerateMidiPattern && (
            <select
              aria-label="MIDI Generator"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) {
                  onGenerateMidiPattern(e.target.value as MidiGeneratorType, selectedTrack === 'all' ? null : selectedTrack);
                }
                e.target.value = '';
              }}
              className="bg-[#0f172a] border border-slate-700 rounded px-2 py-1 text-slate-200"
            >
              <option value="">Generate Pattern...</option>
              <option value="stacks">Chord Stacks</option>
              <option value="seed_melody">Seed Melody</option>
              <option value="rhythm_groove">Rhythm Groove</option>
              <option value="dubstep_brostep">Dubstep Pattern</option>
            </select>
          )}
          <span className="text-[11px] text-slate-400">
            Scroll wheel to scrub • Shift+Click note to transpose (+1st / +Alt -1st)
          </span>
        </div>
      )}

      {/* High-FPS O(log N + K) Piano Roll Canvas */}
      <div ref={containerRef} className="flex-1 relative min-h-0 overflow-hidden">
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          onWheel={(e) => {
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            setViewportBeat((b) => Math.max(0, b + delta * 0.015));
          }}
          className="w-full h-full block cursor-crosshair"
        />
      </div>

      {/* Expandable Clip Automation Drawer */}
      {showAutomation && (
        <div className="h-32 border-t border-slate-800 bg-[#080d1a] shrink-0">
          <AutomationLaneEditor
            lanes={automationLanes}
            trackId={selectedTrack === 'all' ? (trackMeta[0]?.id || 'pno') : selectedTrack}
            onCommitAutomation={onCommitAutomation}
          />
        </div>
      )}
    </div>
  );
});

export default WebGPUCanvas;
