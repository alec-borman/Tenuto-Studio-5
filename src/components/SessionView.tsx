import React, { useMemo } from 'react';
import { ClipDefinition, CompiledScore, TrackDefinition } from '../parser/DocumentParser';

export interface SessionViewProps {
  score: CompiledScore | null;
  activeClipsByTrack: Record<string, string>;
  selectedClipId?: string | null;
  quantizeLaunch?: string;
  onQuantizeLaunchChange?: (quantize: string) => void;
  onLaunchClip: (clip: ClipDefinition) => void;
  onStopTrackClip: (trackId: string) => void;
  onStopAllClips: () => void;
  onLaunchScene: (sceneIndex: number, clips: ClipDefinition[], sceneTempo?: number) => void;
  onSelectClip?: (clip: ClipDefinition) => void;
  onCreateClipInSlot?: (trackId: string, sceneIndex: number) => void;
  onTriggerFollowAction?: (clip: ClipDefinition, nextClip: ClipDefinition | null) => void;
}

export default function SessionView({
  score,
  activeClipsByTrack,
  selectedClipId,
  quantizeLaunch = '1 Bar',
  onQuantizeLaunchChange,
  onLaunchClip,
  onStopTrackClip,
  onStopAllClips,
  onLaunchScene,
  onSelectClip,
  onCreateClipInSlot,
}: SessionViewProps) {
  const tracks: TrackDefinition[] = score?.defs ?? [];
  const clips: ClipDefinition[] = score?.clips ?? [];
  const scenes = useMemo(() => {
    if (score?.scenes?.length) return score.scenes;
    const maxIdx = clips.reduce((m, c) => Math.max(m, c.sceneIndex ?? 0), 3);
    return Array.from({ length: maxIdx + 1 }, (_, i) => ({ index: i, name: `Scene ${i + 1}`, tempo: undefined }));
  }, [score, clips]);

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100 text-xs overflow-auto p-3 gap-3 select-none">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-sky-400">Session Clip Matrix</span>
        <div className="flex items-center gap-2">
          <select
            aria-label="Launch Quantization"
            value={quantizeLaunch}
            onChange={(e) => onQuantizeLaunchChange?.(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5"
          >
            <option value="None">None</option>
            <option value="1/4">1/4</option>
            <option value="1 Bar">1 Bar</option>
            <option value="2 Bars">2 Bars</option>
          </select>
          <button
            type="button"
            onClick={onStopAllClips}
            className="px-2 py-0.5 rounded bg-rose-700 hover:bg-rose-600 text-white font-medium"
          >
            Stop All
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="border-collapse w-full">
          <thead>
            <tr>
              {tracks.map((t) => (
                <th key={t.id} className="border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-left min-w-28">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate">{t.name || t.id}</span>
                    <button
                      type="button"
                      onClick={() => onStopTrackClip(t.id)}
                      className="px-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px]"
                      title="Stop Track"
                    >
                      ■
                    </button>
                  </div>
                </th>
              ))}
              <th className="border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-left w-28">Scenes</th>
            </tr>
          </thead>
          <tbody>
            {scenes.map((scene, sIdx) => {
              const sceneClips = clips.filter((c) => (c.sceneIndex ?? 0) === sIdx);
              return (
                <tr key={sIdx}>
                  {tracks.map((t) => {
                    const clip = sceneClips.find((c) => c.trackId === t.id);
                    const isActive = clip && activeClipsByTrack[t.id] === clip.id;
                    const isSel = clip && selectedClipId === clip.id;
                    return (
                      <td key={t.id} className="border border-zinc-800/80 p-1">
                        {clip ? (
                          <button
                            type="button"
                            onClick={() => { onSelectClip?.(clip); onLaunchClip(clip); }}
                            className={`w-full px-2 py-1.5 rounded text-left truncate font-medium ${
                              isActive
                                ? 'bg-emerald-600 text-white'
                                : isSel
                                  ? 'bg-sky-700 text-white'
                                  : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                            }`}
                          >
                            ▶ {clip.name || clip.id}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onCreateClipInSlot?.(t.id, sIdx)}
                            className="w-full py-1.5 rounded bg-zinc-900/50 hover:bg-zinc-800 text-zinc-600"
                          >
                            +
                          </button>
                        )}
                      </td>
                    );
                  })}
                  <td className="border border-zinc-800/80 p-1">
                    <button
                      type="button"
                      onClick={() => onLaunchScene(sIdx, sceneClips, scene.tempo)}
                      className="w-full px-2 py-1.5 rounded bg-indigo-700/80 hover:bg-indigo-600 text-white font-medium truncate"
                    >
                      ▶ {scene.name || `Scene ${sIdx + 1}`}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
