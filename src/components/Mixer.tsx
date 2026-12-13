import React from 'react';

export interface MixerTrackState {
  id: string;
  name?: string;
  volume: number;
  pan?: number;
  panLeft?: number;
  panRight?: number;
  splitPan?: boolean;
  fx: string[];
  sends?: Record<string, number>;
  sendModes?: Record<string, 'pre' | 'post'>;
  muted?: boolean;
  soloed?: boolean;
  armed?: boolean;
  isReturn?: boolean;
  peakDb?: number;
  rmsDb?: number;
  peakNorm?: number;
  rmsNorm?: number;
  clipping?: boolean;
}

export interface MixerGroupState {
  id: string;
  name: string;
  trackIds: string[];
  volume: number;
  fx: string[];
  muted?: boolean;
  soloed?: boolean;
}

export interface ASTState {
  tracks: MixerTrackState[];
  groups?: MixerGroupState[];
  meta: {
    sidechain: string | null;
    sidechainTap?: 'pre_fx' | 'post_fx' | 'post_mixer' | string;
  };
}

interface MixerProps {
  astState: ASTState;
  onUpdateAST: (payload: any) => void;
  onToggleMute?: (trackId: string) => void;
  onToggleSolo?: (trackId: string) => void;
  onToggleArm?: (trackId: string) => void;
  onToggleGroupMute?: (groupId: string) => void;
  onToggleGroupSolo?: (groupId: string) => void;
  onInspectTrackDevices?: (trackId: string) => void;
}

export function midiVolumeToDbString(volume: number): string {
  const norm = volume > 2 ? volume / 127 : volume;
  if (norm <= 0.0001) return '-∞ dB';
  const db = 20 * Math.log10(norm);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export default function Mixer({
  astState,
  onUpdateAST,
  onToggleMute,
  onToggleSolo,
  onToggleArm,
  onToggleGroupMute,
  onToggleGroupSolo,
  onInspectTrackDevices,
}: MixerProps) {
  const tracks = astState?.tracks || [];
  const groups = astState?.groups || [];

  return (
    <div className="flex h-full bg-zinc-950 text-zinc-100 overflow-x-auto p-2 gap-2 text-xs select-none">
      {groups.map((g) => (
        <div key={g.id} className="w-32 shrink-0 rounded bg-indigo-950/30 border border-indigo-800/50 p-2 flex flex-col gap-2">
          <div className="font-semibold text-indigo-300 truncate">{g.name || g.id}</div>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => onToggleGroupMute?.(g.id)}
              className={`flex-1 py-0.5 rounded font-bold ${g.muted ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
            >
              M
            </button>
            <button
              type="button"
              onClick={() => onToggleGroupSolo?.(g.id)}
              className={`flex-1 py-0.5 rounded font-bold ${g.soloed ? 'bg-sky-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
            >
              S
            </button>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-mono text-zinc-400">{midiVolumeToDbString(g.volume)}</span>
            <input
              type="range"
              aria-label={`${g.name || g.id} Group Volume`}
              min={0}
              max={1.5}
              step={0.01}
              value={g.volume}
              onChange={(e) => onUpdateAST({ type: 'UPDATE_GROUP_VOLUME', groupId: g.id, value: Number(e.target.value) })}
              className="accent-indigo-400"
            />
          </label>
        </div>
      ))}

      {tracks.map((t) => {
        const volVal = t.volume > 2 ? t.volume / 100 : t.volume;
        const meterPct = Math.round(Math.max(0, Math.min(1, t.peakNorm ?? 0)) * 100);
        return (
          <div
            key={t.id}
            className={`w-36 shrink-0 rounded border p-2 flex flex-col gap-2 ${
              t.isReturn ? 'bg-emerald-950/25 border-emerald-800/50' : 'bg-zinc-900 border-zinc-800'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold truncate" title={t.name || t.id}>{t.name || t.id}</span>
              <button
                type="button"
                onClick={() => onInspectTrackDevices?.(t.id)}
                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-sky-300"
              >
                FX
              </button>
            </div>

            <div className="flex gap-1">
              <button
                type="button"
                aria-label={`Mute ${t.id}`}
                onClick={() => onToggleMute?.(t.id)}
                className={`flex-1 py-0.5 rounded font-bold ${t.muted ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
              >
                M
              </button>
              <button
                type="button"
                aria-label={`Solo ${t.id}`}
                onClick={() => onToggleSolo?.(t.id)}
                className={`flex-1 py-0.5 rounded font-bold ${t.soloed ? 'bg-sky-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
              >
                S
              </button>
              <button
                type="button"
                aria-label={`Arm ${t.id}`}
                onClick={() => onToggleArm?.(t.id)}
                className={`flex-1 py-0.5 rounded font-bold ${t.armed ? 'bg-rose-600 text-white' : 'bg-zinc-800 text-zinc-300'}`}
              >
                R
              </button>
            </div>

            <div className="h-1.5 w-full bg-zinc-950 rounded overflow-hidden">
              <div
                className={`h-full transition-all duration-75 ${t.clipping ? 'bg-red-500' : 'bg-emerald-400'}`}
                style={{ width: `${meterPct}%` }}
              />
            </div>

            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] font-mono text-zinc-400">Vol {midiVolumeToDbString(volVal)}</span>
              <input
                type="range"
                aria-label={`Volume ${t.id}`}
                min={0}
                max={1.5}
                step={0.01}
                value={volVal}
                onChange={(e) => onUpdateAST({ type: 'UPDATE_VOLUME', trackId: t.id, value: Number(e.target.value) })}
                className="accent-sky-400"
              />
            </label>

            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] font-mono text-zinc-400">Pan {((t.pan ?? 0) * 100).toFixed(0)}</span>
              <input
                type="range"
                aria-label={`Pan ${t.id}`}
                min={-1}
                max={1}
                step={0.05}
                value={t.pan ?? 0}
                onChange={(e) => onUpdateAST({ type: 'UPDATE_PAN', trackId: t.id, value: Number(e.target.value) })}
                className="accent-zinc-400"
              />
            </label>
          </div>
        );
      })}
    </div>
  );
}
