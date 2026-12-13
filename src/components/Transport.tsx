import React from 'react';
import { Smartphone } from 'lucide-react';
import { PRESET_SCORES } from '../presets/presetScores';
import type { AudioTierStatus } from '../audio/orchestra/types';

export type MainStudioView = 'piano_roll' | 'tab_flow' | 'session' | 'arrangement';
export type BottomDockTab = 'mixer' | 'devices' | 'inspector' | null;

interface TransportProps {
  isPlaying: boolean;
  onTogglePlay: () => void;
  onStop?: () => void;
  isLooping?: boolean;
  onToggleLoop?: () => void;
  tempo?: number;
  timeSignature?: string;
  title?: string;
  currentBeat?: number;
  rootKey?: string;
  scaleName?: string;
  onKeyScaleChange?: (newKey: string, newScale: string) => void;
  masterVolume?: number;
  onMasterVolumeChange?: (newVolume: number) => void;
  onSelectPreset?: (code: string) => void;
  onExportWav?: () => void;
  activeMainView?: MainStudioView;
  onMainViewChange?: (view: MainStudioView) => void;
  activeBottomDock?: BottomDockTab;
  onToggleBottomDock?: (tab: 'mixer' | 'devices' | 'inspector') => void;
  isCodeVisible?: boolean;
  onToggleCodeVisible?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  isIphonePortrait?: boolean;
  onToggleIphonePortrait?: () => void;
  displayRefreshRateHz?: number;
  audioTierStatus?: AudioTierStatus;
}

const TIER_META: Record<AudioTierStatus, { label: string; cls: string }> = {
  tier2_sfz: { label: 'Tier 2: SFZ', cls: 'text-emerald-300' },
  tier1_sf3: { label: 'Tier 1: SF3', cls: 'text-sky-300' },
  loading_sf3: { label: 'Loading SF3...', cls: 'text-amber-300' },
  fallback_procedural: { label: 'Fallback: Procedural', cls: 'text-slate-400' },
};

const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SCALES = [
  ['chromatic', 'Chromatic'], ['major', 'Major'], ['minor', 'Minor'],
  ['harmonic_minor', 'Harmonic Minor'], ['dorian', 'Dorian'], ['phrygian', 'Phrygian'],
  ['lydian', 'Lydian'], ['mixolydian', 'Mixolydian'], ['minor_pentatonic', 'Minor Pentatonic'], ['blues', 'Blues'],
];

const Transport = React.memo(function Transport({
  isPlaying, onTogglePlay, onStop, isLooping = false, onToggleLoop,
  tempo = 120, timeSignature = '4/4', title = 'Untitled Score', currentBeat = 0,
  rootKey = 'C', scaleName = 'chromatic', onKeyScaleChange,
  masterVolume = 80, onMasterVolumeChange, onSelectPreset, onExportWav,
  activeMainView = 'piano_roll', onMainViewChange, activeBottomDock = null, onToggleBottomDock,
  isCodeVisible = true, onToggleCodeVisible, isFullscreen = false, onToggleFullscreen,
  isIphonePortrait = false, onToggleIphonePortrait, displayRefreshRateHz = 60,
  audioTierStatus = 'fallback_procedural',
}: TransportProps) {
  const measureNum = Math.floor(currentBeat / 4) + 1;
  const beatInMeasure = Math.floor(currentBeat % 4) + 1;
  const badge = TIER_META[audioTierStatus] ?? TIER_META.fallback_procedural;
  const hasTier2 = Boolean(onMainViewChange || onToggleBottomDock || onToggleCodeVisible || onKeyScaleChange);

  return (
    <header className="w-full bg-slate-900 border-b border-slate-800 flex flex-col shrink-0 shadow-lg z-20 select-none">
      <div className="min-h-11 px-3 py-1 flex flex-wrap items-center justify-between gap-2 w-full">
        <div className="flex items-center gap-2 shrink-0">
          <div className="text-xs font-semibold tracking-wider text-slate-200 flex items-center">
            <span className="w-2 h-2 rounded-full bg-blue-500 mr-1.5" />
            Tenuto<span className="text-blue-500 font-bold px-0.5">Studio</span>5
          </div>
          {onSelectPreset && (
            <select
              aria-label="Load Preset Song"
              defaultValue=""
              onChange={(e) => {
                const p = PRESET_SCORES.find((x) => x.id === e.target.value);
                if (p) onSelectPreset(p.code);
              }}
              className="bg-slate-950 border border-slate-700 text-slate-300 rounded-md text-xs px-2 py-1 max-w-[190px] truncate cursor-pointer"
            >
              <option value="" disabled>Load Demo Score...</option>
              {PRESET_SCORES.map((p) => (
                <option key={p.id} value={p.id}>{p.title} ({p.genre})</option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            className={`${isPlaying ? 'bg-amber-600 hover:bg-amber-500' : 'bg-blue-600 hover:bg-blue-500'} text-white font-bold py-1 px-4 text-xs rounded-md uppercase cursor-pointer`}
          >
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          {onStop && (
            <button type="button" onClick={onStop} className="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 font-semibold py-1 px-2.5 rounded-md text-xs uppercase cursor-pointer">
              Stop
            </button>
          )}
          {onToggleLoop && (
            <button
              type="button"
              onClick={onToggleLoop}
              className={`${isLooping ? 'bg-indigo-600/30 border-indigo-500 text-indigo-300' : 'bg-slate-950 border-slate-800 text-slate-400'} border font-semibold py-1 px-2.5 rounded-md text-xs uppercase cursor-pointer`}
            >
              Loop
            </button>
          )}
          <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1 text-xs font-mono">
            <span className="text-emerald-400 font-semibold">{tempo} BPM</span>
            <span className="text-slate-400">{timeSignature}</span>
            <span className="text-blue-400 font-semibold">M{measureNum}:{beatInMeasure}</span>
            <span data-testid="display-refresh-rate-badge" className="text-cyan-400 font-semibold">{displayRefreshRateHz} Hz</span>
            <span data-testid="audio-tier-badge" className={`${badge.cls} font-semibold`}>{badge.label}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onMasterVolumeChange && !isIphonePortrait && (
            <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-[11px] font-mono">
              <span className="text-slate-400">Vol</span>
              <input
                type="range"
                aria-label="Master Volume"
                min={0}
                max={200}
                value={masterVolume}
                onChange={(e) => onMasterVolumeChange(parseInt(e.target.value, 10))}
                className="w-16 accent-blue-500 cursor-pointer"
              />
              <span className="text-slate-300 w-8 text-right">{masterVolume}%</span>
            </div>
          )}
          {onExportWav && (
            <button type="button" onClick={onExportWav} className="bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/50 text-emerald-300 text-xs font-semibold py-1 px-3 rounded-md cursor-pointer">
              Export WAV
            </button>
          )}
          {onToggleIphonePortrait && (
            <button
              type="button"
              data-testid="viewport-rotate-iphone15pro-btn"
              aria-label="Rotate to iPhone 15 Pro Vertical Portrait Viewport"
              aria-pressed={isIphonePortrait}
              onClick={onToggleIphonePortrait}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold border cursor-pointer ${isIphonePortrait ? 'bg-cyan-500/20 text-cyan-300 border-cyan-400/50' : 'bg-slate-950 text-slate-300 border-slate-700'}`}
            >
              <Smartphone className={`w-3.5 h-3.5 ${isIphonePortrait ? 'rotate-0' : '-rotate-90'}`} />
              <span>{isIphonePortrait ? 'Portrait' : '9:16'}</span>
            </button>
          )}
          {onToggleFullscreen && (
            <button type="button" aria-label="Toggle Fullscreen" onClick={onToggleFullscreen} className="bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 text-xs font-semibold py-1 px-2.5 rounded-md cursor-pointer">
              {isFullscreen ? 'Exit Full' : 'Fullscreen'}
            </button>
          )}
        </div>
      </div>

      {hasTier2 && (
        <div className="min-h-9 px-3 py-1 flex flex-wrap items-center justify-between gap-2 bg-slate-950/90 border-t border-slate-800/80 text-[11px] font-mono">
          <div className="flex flex-wrap items-center gap-2">
            {onToggleCodeVisible && (
              <button type="button" aria-label="Toggle Code Editor" onClick={onToggleCodeVisible} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-blue-300 cursor-pointer">
                {isCodeVisible ? 'Hide .ten Code' : 'Show .ten Code'}
              </button>
            )}
            <span className="text-slate-300 font-semibold truncate max-w-[200px]" title={title}>{title}</span>
            {onKeyScaleChange && (
              <div className="flex items-center gap-1">
                <select aria-label="Key Signature" value={rootKey} onChange={(e) => onKeyScaleChange(e.target.value, scaleName)} className="bg-slate-900 border border-slate-700 text-amber-300 rounded px-1">
                  {KEYS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
                <select aria-label="Scale Mode" value={scaleName} onChange={(e) => onKeyScaleChange(rootKey, e.target.value)} className="bg-slate-900 border border-slate-700 text-cyan-300 rounded px-1">
                  {SCALES.map(([id, lbl]) => <option key={id} value={id}>{lbl}</option>)}
                </select>
              </div>
            )}
          </div>

          {onMainViewChange && (
            <div role="group" aria-label="Main Studio View Switcher" className="flex items-center bg-slate-900 border border-slate-800 rounded-md p-0.5">
              {([['piano_roll', 'Piano Roll'], ['tab_flow', 'Tab / Chord Flow'], ['session', 'Session'], ['arrangement', 'Arrangement']] as const).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Switch to ${lbl} View`}
                  onClick={() => onMainViewChange(id)}
                  className={`px-2.5 py-0.5 rounded cursor-pointer ${activeMainView === id ? 'bg-blue-600 text-white font-semibold' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}

          {onToggleBottomDock && (
            <div role="group" aria-label="Bottom Studio Dock Switcher" className="flex items-center bg-slate-900 border border-slate-800 rounded-md p-0.5">
              {([['mixer', 'Mixer'], ['devices', 'Devices'], ['inspector', 'Inspector']] as const).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Toggle ${lbl} Dock`}
                  onClick={() => onToggleBottomDock(id)}
                  className={`px-2.5 py-0.5 rounded cursor-pointer ${activeBottomDock === id ? 'bg-indigo-600 text-white font-semibold' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </header>
  );
});

export default Transport;
