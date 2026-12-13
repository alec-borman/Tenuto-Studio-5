import React, { useMemo, useRef } from 'react';
import { CompiledScore, TrackDefinition } from '../parser/DocumentParser';
import { AbletonSynthSuite } from '../audio/synths/AbletonSynthSuite';
import { ABLETON_AUDIO_FX_NAMES } from '../audio/fx/AbletonAudioFxEngine';
import {
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type OrchestralTelemetrySnapshot,
  type OrchestralTier,
  type SeatingPreset,
} from '../audio/orchestra/types';

export type DeviceSoundFontTierChoice = OrchestralTier;
export type DeviceSeatingToggleValue = SeatingPreset;

export interface LoadedSoundFontSummary {
  id: string;
  name: string;
  format: 'sf2' | 'sf3';
  byteLength: number;
  presetCount: number;
  source: 'builtin' | 'file' | 'url' | 'buffer';
}

export type DeviceTelemetryInput = OrchestralTelemetrySnapshot & {
  sampleRamMiB?: number;
  sampleRamCapMiB?: number;
};

export function toDeviceTierChoice(tier?: string): DeviceSoundFontTierChoice {
  return normalizeOrchestralTier(tier);
}

export function toCanonicalOrchestralTier(choice: string): OrchestralTier {
  return normalizeOrchestralTier(choice);
}

export interface DeviceChainDockProps {
  score: CompiledScore | null;
  selectedTrackId?: string | null;
  onSelectTrack?: (trackId: string) => void;
  onUpdateAST: (payload: any) => void;
  isActive?: boolean;
  soundFontTier?: DeviceSoundFontTierChoice | string;
  onSoundFontTierChange?: (tier: DeviceSoundFontTierChoice) => void;
  seatingPreset?: SeatingPreset | string;
  onSeatingPresetChange?: (preset: DeviceSeatingToggleValue) => void;
  loadedSoundBank?: LoadedSoundFontSummary | null;
  soundFontUploadError?: string | null;
  isUploadingSoundFont?: boolean;
  onUploadSoundFont?: (file: File) => void | Promise<void>;
  onClearSoundFont?: () => void;
  getOrchestralTelemetry?: () => DeviceTelemetryInput;
  telemetry?: DeviceTelemetryInput;
}

const DeviceChainDock = React.memo(function DeviceChainDock({
  score,
  selectedTrackId,
  onSelectTrack,
  onUpdateAST,
  isActive = true,
  soundFontTier = 'auto',
  onSoundFontTierChange,
  seatingPreset = 'american',
  onSeatingPresetChange,
  loadedSoundBank,
  soundFontUploadError,
  isUploadingSoundFont,
  onUploadSoundFont,
  onClearSoundFont,
  getOrchestralTelemetry,
  telemetry,
}: DeviceChainDockProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tracks: TrackDefinition[] = score?.defs ?? [];
  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === selectedTrackId) ?? tracks[0] ?? null,
    [tracks, selectedTrackId]
  );

  if (!isActive) return null;

  const engineSpec = AbletonSynthSuite.getEngineDisplaySpec(activeTrack?.patch);
  const normTier = normalizeOrchestralTier(soundFontTier);
  const normSeating = normalizeSeatingPreset(seatingPreset);
  const liveTelemetry = telemetry ?? getOrchestralTelemetry?.();

  return (
    <div className="flex flex-col h-full bg-zinc-950 text-zinc-100 text-xs overflow-y-auto p-3 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-zinc-300">Track:</span>
          <select
            aria-label="Select Device Track"
            value={activeTrack?.id ?? ''}
            onChange={(e) => onSelectTrack?.(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
          >
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>{t.name || t.id} ({t.patch})</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Audio Engine Tier"
            value={normTier}
            onChange={(e) => onSoundFontTierChange?.(normalizeOrchestralTier(e.target.value))}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200"
          >
            <option value="auto">Auto (Tier 1 SF3)</option>
            <option value="spessasynth">SpessaSynth SF3/SF2</option>
            <option value="procedural">Procedural Synth</option>
          </select>

          <select
            aria-label="Orchestral Seating"
            value={normSeating}
            onChange={(e) => onSeatingPresetChange?.(normalizeSeatingPreset(e.target.value))}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200"
          >
            <option value="american">American Seating</option>
            <option value="european">European Seating</option>
          </select>

          <input
            ref={fileInputRef}
            type="file"
            accept=".sf2,.sf3"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onUploadSoundFont?.(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={isUploadingSoundFont}
            onClick={() => fileInputRef.current?.click()}
            className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium disabled:opacity-50"
          >
            {isUploadingSoundFont ? 'Loading…' : 'Load .sf2/.sf3'}
          </button>
          {loadedSoundBank && (
            <button
              type="button"
              onClick={onClearSoundFont}
              className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
            >
              Clear Bank
            </button>
          )}
        </div>
      </div>

      {soundFontUploadError && (
        <div className="px-2 py-1 rounded bg-red-950/70 border border-red-700 text-red-200">
          {soundFontUploadError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="p-3 rounded bg-zinc-900 border border-zinc-800 flex flex-col gap-1">
          <div className="text-[11px] uppercase tracking-wide text-zinc-400">Instrument Engine</div>
          <div className="font-semibold text-sky-300">{engineSpec.engineLabel}</div>
          <div className="text-zinc-400">{engineSpec.topologySummary}</div>
          <div className="text-zinc-500 mt-1">
            Bank: {loadedSoundBank?.name ?? liveTelemetry?.loadedBankName ?? 'MS Basic SF3'}
          </div>
        </div>

        <div className="p-3 rounded bg-zinc-900 border border-zinc-800 flex flex-col gap-2">
          <div className="text-[11px] uppercase tracking-wide text-zinc-400">
            Track Macros ({engineSpec.primaryMacroLabel})
          </div>
          {activeTrack ? (
            <div className="grid grid-cols-2 gap-2">
              {Object.entries({ cutoff: 3200, resonance: 1, drive: 0, sub_level: 0, ...(activeTrack.macros || {}) })
                .slice(0, 4)
                .map(([key, val]) => (
                  <label key={key} className="flex flex-col gap-0.5">
                    <span className="text-zinc-400 font-mono">{key}: {val}</span>
                    <input
                      type="range"
                      min={0}
                      max={key === 'cutoff' ? 12000 : 100}
                      value={Number(val) || 0}
                      onChange={(e) =>
                        onUpdateAST({
                          type: 'UPDATE_MACRO',
                          trackId: activeTrack.id,
                          macroKey: key,
                          value: Number(e.target.value),
                        })
                      }
                      className="accent-sky-500"
                    />
                  </label>
                ))}
            </div>
          ) : (
            <span className="text-zinc-500">No track selected</span>
          )}
        </div>

        <div className="p-3 rounded bg-zinc-900 border border-zinc-800 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wide text-zinc-400">FX Chain</span>
            {activeTrack && (
              <select
                aria-label="Add Audio FX"
                defaultValue=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  onUpdateAST({ type: 'ADD_FX', trackId: activeTrack.id, fxType: e.target.value });
                  e.target.value = '';
                }}
                className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-0.5 text-[11px]"
              >
                <option value="">+ Add FX</option>
                {ABLETON_AUDIO_FX_NAMES.map((fx) => (
                  <option key={fx} value={fx}>{fx}</option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(activeTrack?.fxChain?.length ? activeTrack.fxChain.map((f) => f.type) : activeTrack?.fx || []).map(
              (fx, i) => (
                <span key={`${fx}-${i}`} className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono">
                  {fx}
                </span>
              )
            )}
            {!(activeTrack?.fxChain?.length || activeTrack?.fx?.length) && (
              <span className="text-zinc-500">Dry signal path</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default DeviceChainDock;
