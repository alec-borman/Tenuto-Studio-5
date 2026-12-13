import React, { useEffect, useMemo, useRef, useState } from 'react';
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

const PALETTE = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb7185', '#2dd4bf', '#818cf8'];

function colorForTrack(trackId: string): string {
  let h = 0;
  for (let i = 0; i < trackId.length; i++) h = (h * 31 + trackId.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const WebGPUCanvas = React.memo(function WebGPUCanvas({
  events = [],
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
  const [selectedTrack, setSelectedTrack] = useState<string>('all');
  const [zoom, setZoom] = useState<number>(180);
  const [showAutomation, setShowAutomation] = useState<boolean>(false);
  const [viewportBeat, setViewportBeat] = useState<number>(0);
  const [selectedAstId, setSelectedAstId] = useState<string | null>(null);

  const playable = useMemo(() => {
    return (events || []).filter((e) => e?.pitch && !e.pitch.isRest && !e.pitch.isSpacer && e.startTime);
  }, [events]);

  const trackIds = useMemo(() => {
    const s = new Set<string>();
    for (const e of playable) s.add(e.trackId || 'pno');
    return [...s];
  }, [playable]);

  const filtered = useMemo(
    () => (selectedTrack === 'all' ? playable : playable.filter((e) => (e.trackId || 'pno') === selectedTrack)),
    [playable, selectedTrack]
  );

  const timeIndex = useMemo(() => {
    return IntervalTimeIndex.fromEvents(filtered);
  }, [filtered]);

  const pitchBounds = useMemo(() => {
    let minM = 48, maxM = 84;
    for (const e of filtered) {
      const m = e.pitch.midi;
      if (m < minM) minM = m;
      if (m > maxM) maxM = m;
    }
    return { minM: Math.max(21, minM - 4), maxM: Math.min(108, maxM + 4) };
  }, [filtered]);

  const beatRef = useRef<number>(playheadBeat);
  beatRef.current = playheadBeat;

  useEffect(() => {
    if (!isActiveView) return;
    const draw = (currentBeat: number) => {
      const canvas = canvasRef.current;
      const box = containerRef.current;
      if (!canvas || !box) return;
      const w = Math.max(320, Math.min(2400, box.clientWidth || 960));
      const h = Math.max(200, Math.min(1200, box.clientHeight || 420));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const keyGutter = 46;
      const pxPerWhole = zoom;
      const pxPerBeat = pxPerWhole / 4;
      const scrollBeat = isPlaying ? Math.max(0, currentBeat - 3) : viewportBeat;
      const visibleBeats = (w - keyGutter) / pxPerBeat;
      const minWhole = scrollBeat / 4 - 0.5;
      const maxWhole = (scrollBeat + visibleBeats) / 4 + 0.5;

      const rows = Math.max(12, pitchBounds.maxM - pitchBounds.minM + 1);
      const rowH = h / rows;

      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, 0, w, h);

      // Piano rows & key gutter
      for (let m = pitchBounds.minM; m <= pitchBounds.maxM; m++) {
        const y = (pitchBounds.maxM - m) * rowH;
        const pc = ((m % 12) + 12) % 12;
        const isBlack = [1, 3, 6, 8, 10].includes(pc);
        const inScale = isMidiInScale(m, rootKey, scaleName);
        ctx.fillStyle = isBlack ? '#0d1320' : inScale ? '#131c2e' : '#0f1624';
        ctx.fillRect(keyGutter, y, w - keyGutter, rowH - 0.5);

        ctx.fillStyle = isBlack ? '#18181b' : '#27272a';
        ctx.fillRect(0, y, keyGutter - 1, rowH - 0.5);
        if (pc === 0 || rowH >= 12) {
          ctx.fillStyle = pc === 0 ? '#7dd3fc' : '#94a3b8';
          ctx.font = '10px monospace';
          ctx.fillText(`${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1}`, 4, y + Math.min(rowH - 2, 10));
        }
      }

      // Measure & beat gridlines (viewport-bounded — O(visible beats))
      const firstBeat = Math.max(0, Math.floor(scrollBeat));
      const lastBeat = Math.ceil(scrollBeat + visibleBeats);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = keyGutter + (b - scrollBeat) * pxPerBeat;
        const isBar = b % 4 === 0;
        ctx.strokeStyle = isBar ? '#334155' : '#1e293b';
        ctx.lineWidth = isBar ? 1.2 : 0.6;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
        if (isBar) {
          ctx.fillStyle = '#64748b';
          ctx.font = '10px monospace';
          ctx.fillText(`M${b / 4 + 1}`, x + 3, 11);
        }
      }

      // Query only visible notes in O(log N + K)
      const visible = timeIndex.queryRange(minWhole, maxWhole);
      for (const item of visible) {
        const ev = item.event;
        const stWhole = item.startWhole;
        const durWhole = Math.max(1 / 32, item.endWhole - item.startWhole);
        const x = keyGutter + (stWhole * 4 - scrollBeat) * pxPerBeat;
        const nw = Math.max(4, durWhole * pxPerWhole - 1);
        const y = (pitchBounds.maxM - ev.pitch.midi) * rowH;
        const activeNow = isPlaying && currentBeat / 4 >= stWhole && currentBeat / 4 <= item.endWhole;
        const isSel = selectedAstId && ev.astNodeId === selectedAstId;
        ctx.fillStyle = activeNow ? '#ffffff' : colorForTrack(ev.trackId || 'pno');
        ctx.globalAlpha = activeNow ? 1 : 0.85;
        ctx.fillRect(Math.max(keyGutter, x), y + 1, nw, Math.max(3, rowH - 2));
        if (isSel) {
          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(Math.max(keyGutter, x), y + 1, nw, Math.max(3, rowH - 2));
        }
        ctx.globalAlpha = 1;
      }

      // Playhead cursor
      const px = keyGutter + (currentBeat - scrollBeat) * pxPerBeat;
      if (px >= keyGutter && px <= w) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
      }
    };

    draw(beatRef.current);
    if (!playheadBus) return;
    return playheadBus.subscribe((snap) => draw(snap.quarterBeat));
  }, [isActiveView, timeIndex, zoom, viewportBeat, pitchBounds, isPlaying, rootKey, scaleName, selectedAstId, playheadBus]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const keyGutter = 46;
    if (cx < keyGutter) return;
    const scrollBeat = isPlaying ? Math.max(0, beatRef.current - 3) : viewportBeat;
    const clickWhole = (scrollBeat + (cx - keyGutter) / (zoom / 4)) / 4;
    const rows = Math.max(12, pitchBounds.maxM - pitchBounds.minM + 1);
    const clickMidi = Math.round(pitchBounds.maxM - (cy / rect.height) * rows);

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
        onMutation(hit, 0, e.altKey ? -1 : 1, zoom);
      }
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#090d16] text-zinc-100 select-none overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-zinc-950 border-b border-zinc-800 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-sky-400">Piano Roll</span>
          <select
            aria-label="Filter Piano Roll Track"
            value={selectedTrack}
            onChange={(e) => setSelectedTrack(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5"
          >
            <option value="all">All Instruments ({trackIds.length})</option>
            {trackIds.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          <label className="flex items-center gap-1 text-zinc-400">
            Zoom
            <input
              type="range"
              min={80}
              max={420}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-20 accent-sky-400"
            />
          </label>
          <button
            type="button"
            onClick={() => setViewportBeat((b) => Math.max(0, b - 4))}
            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700"
          >
            ◀
          </button>
          <button
            type="button"
            onClick={() => setViewportBeat((b) => b + 4)}
            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700"
          >
            ▶
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {onApplyMidiTransform && (
            <select
              aria-label="MIDI Transform"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) onApplyMidiTransform(e.target.value as MidiTransformType, selectedTrack === 'all' ? null : selectedTrack);
                e.target.value = '';
              }}
              className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5"
            >
              <option value="">Transform…</option>
              <option value="arpeggiate">Arpeggiate</option>
              <option value="strum">Strum</option>
              <option value="connect_legato">Legato</option>
              <option value="humanize">Humanize</option>
              <option value="negative_harmony">Negative Harmony</option>
            </select>
          )}
          {onGenerateMidiPattern && (
            <select
              aria-label="MIDI Generator"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) onGenerateMidiPattern(e.target.value as MidiGeneratorType, selectedTrack === 'all' ? null : selectedTrack);
                e.target.value = '';
              }}
              className="bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5"
            >
              <option value="">Generate…</option>
              <option value="stacks">Chord Stacks</option>
              <option value="seed_melody">Seed Melody</option>
              <option value="rhythm_groove">Rhythm Groove</option>
              <option value="dubstep_brostep">Dubstep Pattern</option>
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowAutomation((v) => !v)}
            className={`px-2 py-0.5 rounded ${showAutomation ? 'bg-sky-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
          >
            Automation
          </button>
        </div>
      </div>

      <div ref={containerRef} className="flex-1 relative min-h-0 overflow-hidden">
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          onWheel={(e) => setViewportBeat((b) => Math.max(0, b + (e.deltaX || e.deltaY) * 0.02))}
          className="w-full h-full block cursor-crosshair"
        />
      </div>

      {showAutomation && (
        <div className="h-32 border-t border-zinc-800 bg-zinc-950 shrink-0">
          <AutomationLaneEditor
            lanes={automationLanes}
            trackId={selectedTrack === 'all' ? (trackIds[0] || 'pno') : selectedTrack}
            onCommitAutomation={onCommitAutomation}
          />
        </div>
      )}
    </div>
  );
});

export default WebGPUCanvas;
