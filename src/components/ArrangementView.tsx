import React, { useMemo } from 'react';
import { CompiledScore, TrackDefinition } from '../parser/DocumentParser';
import { AutomationCurveType } from '../audio/AutomationEngine';

export interface ArrangementViewProps {
  score: CompiledScore | null;
  playheadBeat?: number;
  isPlaying?: boolean;
  mutedTracks?: string[];
  soloedTracks?: string[];
  loopStartMeasure?: number | null;
  loopEndMeasure?: number | null;
  onToggleTrackMute?: (trackId: string) => void;
  onToggleTrackSolo?: (trackId: string) => void;
  onSeekToMeasure?: (measureNumber: number) => void;
  onLoopRangeChange?: (startMeasure: number | null, endMeasure: number | null) => void;
  onAddLocator?: (name: string, measureNumber: number) => void;
  onOpenTrackInPianoRoll?: (trackId: string) => void;
  onCommitAutomation?: (
    trackId: string,
    measureNumber: number,
    param: string,
    values: number[],
    curve: AutomationCurveType
  ) => void;
}

export default function ArrangementView({
  score,
  playheadBeat = 0,
  mutedTracks = [],
  soloedTracks = [],
  loopStartMeasure,
  loopEndMeasure,
  onToggleTrackMute,
  onToggleTrackSolo,
  onSeekToMeasure,
  onLoopRangeChange,
  onOpenTrackInPianoRoll,
}: ArrangementViewProps) {
  const tracks: TrackDefinition[] = score?.defs ?? [];
  const totalMeasures = useMemo(() => {
    let maxM = 4;
    for (const ev of score?.events || []) {
      const m = ev.measureNumber ?? (ev.startTime ? Math.floor(ev.startTime.numerator / Math.max(1, ev.startTime.denominator)) + 1 : 1);
      if (m > maxM) maxM = m;
    }
    return Math.min(64, maxM);
  }, [score]);

  const activeByTrackMeasure = useMemo(() => {
    const map = new Map<string, Set<number>>();
    for (const ev of score?.events || []) {
      if (ev.pitch?.isRest || ev.pitch?.isSpacer) continue;
      const tid = ev.trackId || 'pno';
      const m = ev.measureNumber ?? (ev.startTime ? Math.floor(ev.startTime.numerator / Math.max(1, ev.startTime.denominator)) + 1 : 1);
      let s = map.get(tid);
      if (!s) { s = new Set(); map.set(tid, s); }
      s.add(m);
    }
    return map;
  }, [score]);

  const currentMeasure = Math.floor(playheadBeat / 4) + 1;
  const measures = Array.from({ length: totalMeasures }, (_, i) => i + 1);

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100 text-xs overflow-auto select-none">
      <div className="flex items-center border-b border-zinc-800 bg-zinc-900/90 sticky top-0 z-10">
        <div className="w-44 shrink-0 px-3 py-1.5 font-semibold text-sky-400 border-r border-zinc-800">
          Arrangement ({tracks.length})
        </div>
        <div className="flex">
          {measures.map((m) => {
            const inLoop = loopStartMeasure && loopEndMeasure && m >= loopStartMeasure && m <= loopEndMeasure;
            return (
              <button
                key={m}
                type="button"
                onClick={() => onSeekToMeasure?.(m)}
                onDoubleClick={() => onLoopRangeChange?.(m, Math.min(totalMeasures, m + 3))}
                className={`w-12 shrink-0 py-1.5 text-center font-mono border-r border-zinc-800/80 hover:bg-zinc-800 ${
                  m === currentMeasure ? 'bg-sky-600/40 text-sky-200 font-bold' : inLoop ? 'bg-amber-500/20 text-amber-200' : 'text-zinc-400'
                }`}
              >
                {m}
              </button>
            );
          })}
        </div>
      </div>

      {tracks.map((t) => {
        const muted = mutedTracks.includes(t.id);
        const soloed = soloedTracks.includes(t.id);
        const activeMeasures = activeByTrackMeasure.get(t.id);
        return (
          <div key={t.id} className="flex items-center border-b border-zinc-800/60 hover:bg-zinc-900/40">
            <div className="w-44 shrink-0 px-2 py-1.5 border-r border-zinc-800 flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => onOpenTrackInPianoRoll?.(t.id)}
                className="truncate text-left font-medium hover:text-sky-300"
                title={t.name || t.id}
              >
                {t.name || t.id}
              </button>
              <div className="flex gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onToggleTrackMute?.(t.id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${muted ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-400'}`}
                >
                  M
                </button>
                <button
                  type="button"
                  onClick={() => onToggleTrackSolo?.(t.id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${soloed ? 'bg-sky-600 text-white' : 'bg-zinc-800 text-zinc-400'}`}
                >
                  S
                </button>
              </div>
            </div>
            <div className="flex">
              {measures.map((m) => {
                const hasNotes = activeMeasures?.has(m);
                return (
                  <div
                    key={m}
                    onClick={() => onSeekToMeasure?.(m)}
                    className={`w-12 h-7 shrink-0 border-r border-zinc-900 p-0.5 cursor-pointer ${
                      m === currentMeasure ? 'bg-sky-500/10' : ''
                    }`}
                  >
                    {hasNotes && <div className="w-full h-full rounded-sm bg-sky-500/60 border border-sky-400/50" />}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
