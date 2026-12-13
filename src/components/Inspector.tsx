import React from 'react';
import { CompiledScore } from '../parser/DocumentParser';
import type { BowTechnique, DynamicAccentType, MuteType, VibratoMode } from '../audio/orchestra/types';

export interface SelectionData {
  type: string;
  duration: string;
  velocity: number;
  line: number;
  col: number;
  rawToken?: string;
  trackId?: string;
  articulation?: string;
  mute?: MuteType | '';
  bowTechnique?: BowTechnique | '';
  dynamicAccent?: DynamicAccentType | '';
  vibratoMode?: VibratoMode | '';
  niente?: boolean;
  flutterTongue?: boolean;
  harmonics?: boolean;
  portamento?: boolean;
  fromMacro?: boolean;
  chance?: number;
  pan?: number;
  lyric?: string;
  swell?: 'crescendo' | 'diminuendo' | '';
  ornament?: string;
  pullMs?: number;
  detune?: number;
  transposeSemitones?: number;
  sourceStartOffset?: number;
  sourceEndOffset?: number;
}

interface InspectorProps {
  selection?: SelectionData | null;
  onUpdate?: (updates: Partial<SelectionData>) => void;
  score?: CompiledScore | null;
  onSelectEventFromInspector?: (eventSelection: SelectionData) => void;
  onUpdateScoreMeta?: (metaKey: string, metaValue: string | number | boolean) => void;
  isActive?: boolean;
}

const Inspector = React.memo(function Inspector({
  selection,
  onUpdate,
  score,
  onUpdateScoreMeta,
  isActive = true,
}: InspectorProps) {
  if (!isActive) return null;

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100 text-xs p-3 gap-3 overflow-y-auto">
      {selection ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-zinc-400">Token / Track</span>
            <span className="font-mono text-sky-300">{selection.rawToken || selection.type} ({selection.trackId || 'track'})</span>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Velocity ({selection.velocity})</span>
            <input
              type="range"
              aria-label="Note Velocity"
              min={1}
              max={127}
              value={selection.velocity}
              onChange={(e) => onUpdate?.({ velocity: Number(e.target.value) })}
              className="accent-sky-400"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Articulation</span>
            <select
              aria-label="Note Articulation"
              value={selection.articulation || ''}
              onChange={(e) => onUpdate?.({ articulation: e.target.value })}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1"
            >
              <option value="">Normal</option>
              <option value="stacc">Staccato</option>
              <option value="legato">Legato</option>
              <option value="tenuto">Tenuto</option>
              <option value="marc">Marcato</option>
              <option value="pizz">Pizzicato</option>
              <option value="trem">Tremolo</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Mute / Bow</span>
            <select
              aria-label="Mute Technique"
              value={selection.mute || ''}
              onChange={(e) => onUpdate?.({ mute: e.target.value as MuteType | '' })}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1"
            >
              <option value="">Open</option>
              <option value="con_sord">Con Sordino</option>
              <option value="straight_mute">Straight Mute</option>
              <option value="cup_mute">Cup Mute</option>
              <option value="stopped">Stopped Horn</option>
            </select>
          </label>
        </div>
      ) : (
        <div className="text-zinc-400">Select a note on the Piano Roll to inspect articulation, dynamics, and expression.</div>
      )}

      {score?.meta && (
        <div className="pt-2 border-t border-zinc-800 grid grid-cols-2 md:grid-cols-4 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Score Title</span>
            <input
              type="text"
              value={score.meta.title || ''}
              onChange={(e) => onUpdateScoreMeta?.('title', e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Tempo (BPM)</span>
            <input
              type="number"
              min={20}
              max={320}
              value={score.meta.tempo || 120}
              onChange={(e) => onUpdateScoreMeta?.('tempo', Number(e.target.value))}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Key</span>
            <input
              type="text"
              value={score.meta.key || 'C'}
              onChange={(e) => onUpdateScoreMeta?.('key', e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-zinc-400">Time Signature</span>
            <input
              type="text"
              value={score.meta.time || '4/4'}
              onChange={(e) => onUpdateScoreMeta?.('time', e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono"
            />
          </label>
        </div>
      )}
    </div>
  );
});

export default Inspector;
