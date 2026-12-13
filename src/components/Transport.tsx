import React from 'react';
import { BookOpen, Eye, EyeOff, Maximize2, Minimize2, Smartphone } from 'lucide-react';
import { PRESET_SCORES } from '../presets/presetScores';
import { PUBLISHED_SONGS } from '../published/publishedSongs';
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
  onOpenPublishedSongs?: () => void;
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
  ['chromatic', 'Chromatic'],
  ['major', 'Major'],
  ['minor', 'Minor'],
  ['harmonic_minor', 'Harmonic Minor'],
  ['dorian', 'Dorian'],
  ['phrygian', 'Phrygian'],
  ['lydian', 'Lydian'],
  ['mixolydian', 'Mixolydian'],
  ['minor_pentatonic', 'Minor Pentatonic'],
  ['blues', 'Blues'],
];

const Transport = React.memo(function Transport({
  isPlaying,
  onTogglePlay,
  onStop,
  isLooping = false,
  onToggleLoop,
  tempo = 120,
  timeSignature = '4/4',
  title = 'Untitled Score',
  currentBeat = 0,
  rootKey = 'C',
  scaleName = 'chromatic',
  onKeyScaleChange,
  masterVolume = 80,
  onMasterVolumeChange,
  onSelectPreset,
  onOpenPublishedSongs,
  onExportWav,
  activeMainView = 'piano_roll',
  onMainViewChange,
  activeBottomDock = null,
  onToggleBottomDock,
  isCodeVisible = true,
  onToggleCodeVisible,
  isFullscreen = false,
  onToggleFullscreen,
  isIphonePortrait = false,
  onToggleIphonePortrait,
  displayRefreshRateHz = 60,
  audioTierStatus = 'fallback_procedural',
}: TransportProps) {
  const measureNum = Math.floor(currentBeat / 4) + 1;
  const beatInMeasure = Math.floor(currentBeat % 4) + 1;
  const badge = TIER_META[audioTierStatus] ?? TIER_META.fallback_procedural;
  const hasTier2 = Boolean(onMainViewChange || onToggleBottomDock || onToggleCodeVisible || onKeyScaleChange);

  return (
    <header className="w-full bg-[#0b1120] border-b border-slate-800/90 flex flex-col shrink-0 shadow-lg z-20 select-none">
      {/* Row 1: Primary Transport & Studio Controls */}
      <div className="min-h-11 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 w-full">
        {/* Brand + Score Selector */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="text-[13px] font-semibold tracking-wide text-slate-100 flex items-center whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-blue-500 mr-2 shadow-[0_0_8px_rgba(59,130,246,0.8)]" />
            <span>Tenuto</span>
            <span className="text-blue-400 font-bold px-1">Studio</span>
            <span>5</span>
          </div>

          {onSelectPreset && (
            <select
              aria-label="Load Preset Song"
              defaultValue=""
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith('pub:')) {
                  const s = PUBLISHED_SONGS.find((x) => `pub:${x.id}` === val);
                  if (s) onSelectPreset(s.code);
                } else {
                  const p = PRESET_SCORES.find((x) => x.id === val);
                  if (p) onSelectPreset(p.code);
                }
                e.target.value = '';
              }}
              className="bg-[#060b16] hover:bg-[#0b1325] border border-slate-700/80 text-slate-200 rounded-md text-xs px-2.5 py-1.5 max-w-[205px] truncate cursor-pointer outline-none focus:border-blue-500 transition-colors"
            >
              <option value="" disabled>Load Demo Score...</option>
              {PUBLISHED_SONGS.length > 0 && (
                <optgroup label="Published Compositions">
                  {PUBLISHED_SONGS.map((s) => (
                    <option key={`pub:${s.id}`} value={`pub:${s.id}`}>
                      {s.title} (v{s.version})
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Studio Demo Scores">
                {PRESET_SCORES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.genre})
                  </option>
                ))}
              </optgroup>
            </select>
          )}
        </div>

        {/* Center Playback Controls & Telemetry Readout */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            className={`${
              isPlaying
                ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-[0_0_12px_rgba(245,158,11,0.35)]'
                : 'bg-blue-600 hover:bg-blue-500 text-white shadow-[0_0_12px_rgba(37,99,235,0.35)]'
            } font-bold py-1.5 px-4 text-xs rounded-md uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap`}
          >
            {isPlaying ? 'Pause' : 'Play'}
          </button>

          {onStop && (
            <button
              type="button"
              onClick={onStop}
              className="bg-[#182032] hover:bg-[#232f47] border border-slate-700/90 text-slate-200 font-semibold py-1.5 px-3 rounded-md text-xs uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap"
            >
              Stop
            </button>
          )}

          {onToggleLoop && (
            <button
              type="button"
              onClick={onToggleLoop}
              className={`${
                isLooping
                  ? 'bg-indigo-600/30 border-indigo-400/80 text-indigo-200'
                  : 'bg-[#080d1a] hover:bg-[#10182b] border-slate-700/80 text-slate-300'
              } border font-semibold py-1.5 px-3 rounded-md text-xs uppercase tracking-wide cursor-pointer transition-colors whitespace-nowrap`}
            >
              Loop
            </button>
          )}

          <div className="flex items-center gap-2 bg-[#060a14] border border-slate-800 rounded-md px-3 py-1.5 text-xs font-mono tabular-nums">
            <span className="text-emerald-400 font-bold">{tempo} BPM</span>
            <span className="text-slate-300">{timeSignature}</span>
            <span className="text-slate-700" aria-hidden="true">|</span>
            <span className="text-sky-400 font-bold">M{measureNum}:{beatInMeasure}</span>
            <span className="text-slate-700" aria-hidden="true">|</span>
            <span data-testid="display-refresh-rate-badge" className="text-cyan-400 font-semibold">
              {displayRefreshRateHz} Hz
            </span>
            <span className="text-slate-700" aria-hidden="true">|</span>
            <span data-testid="audio-tier-badge" className={`${badge.cls} font-semibold`}>
              {badge.label}
            </span>
          </div>
        </div>

        {/* Right Utility & Export Controls */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onMasterVolumeChange && !isIphonePortrait && (
            <div className="flex items-center gap-2 bg-[#060a14] border border-slate-800 rounded-md px-2.5 py-1 text-[11px] font-mono tabular-nums">
              <span className="text-slate-400">Vol</span>
              <input
                type="range"
                aria-label="Master Volume"
                min={0}
                max={200}
                value={masterVolume}
                onChange={(e) => onMasterVolumeChange(parseInt(e.target.value, 10))}
                className="w-16 accent-blue-500 cursor-pointer h-1.5"
              />
              <span className="text-slate-200 w-8 text-right">{masterVolume}%</span>
            </div>
          )}

          {onOpenPublishedSongs && (
            <button
              type="button"
              onClick={onOpenPublishedSongs}
              className="flex items-center gap-1.5 bg-violet-950/50 hover:bg-violet-900/50 border border-violet-500/40 text-violet-200 text-xs font-semibold py-1.5 px-2.5 rounded-md cursor-pointer transition-colors whitespace-nowrap"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Published</span>
            </button>
          )}

          {onExportWav && (
            <button
              type="button"
              onClick={onExportWav}
              className="bg-teal-950/60 hover:bg-teal-900/60 border border-teal-500/40 text-teal-300 text-xs font-semibold py-1.5 px-3 rounded-md cursor-pointer transition-colors whitespace-nowrap"
            >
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
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border cursor-pointer transition-colors whitespace-nowrap ${
                isIphonePortrait
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                  : 'bg-[#080d1a] hover:bg-[#11192d] text-slate-200 border-slate-700/80'
              }`}
            >
              <Smartphone className={`w-3.5 h-3.5 ${isIphonePortrait ? 'rotate-0' : '-rotate-90'}`} />
              <span>{isIphonePortrait ? 'Portrait 9:16' : 'Rotate Portrait 9:16'}</span>
            </button>
          )}

          {onToggleFullscreen && (
            <button
              type="button"
              aria-label="Toggle Fullscreen"
              onClick={onToggleFullscreen}
              className="flex items-center gap-1.5 bg-[#080d1a] hover:bg-[#11192d] border border-slate-700/80 text-slate-200 text-xs font-medium py-1.5 px-2.5 rounded-md cursor-pointer transition-colors whitespace-nowrap"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span>{isFullscreen ? 'Exit Full' : 'Fullscreen'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Secondary Context Bar (Code Toggle, Score Meta, Main Views, Bottom Docks) */}
      {hasTier2 && (
        <div className="min-h-10 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 bg-[#070c17] border-t border-slate-800/80 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {onToggleCodeVisible && (
              <button
                type="button"
                aria-label="Toggle Code Editor"
                onClick={onToggleCodeVisible}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  isCodeVisible
                    ? 'bg-blue-950/50 border-blue-600/60 text-blue-300 hover:bg-blue-900/50'
                    : 'bg-[#0c1324] border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                {isCodeVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{isCodeVisible ? 'Hide .ten Code' : 'Show .ten Code'}</span>
              </button>
            )}

            <div className="flex items-center gap-1.5 bg-[#0b1120] border border-slate-800 rounded-md px-2.5 py-1 text-xs">
              <span className="text-slate-400">Score:</span>
              <span className="text-slate-100 font-semibold truncate max-w-[240px]" title={title}>
                {title}
              </span>
            </div>

            {onKeyScaleChange && (
              <div className="flex items-center gap-1.5 bg-[#0b1120] border border-slate-800 rounded-md px-2 py-0.5 text-xs">
                <span className="text-slate-400">Key:</span>
                <select
                  aria-label="Key Signature"
                  value={rootKey}
                  onChange={(e) => onKeyScaleChange(e.target.value, scaleName)}
                  className="bg-[#060a14] border border-slate-700/80 text-amber-300 font-semibold rounded px-1.5 py-0.5 cursor-pointer outline-none"
                >
                  {KEYS.map((k) => (
                    <option key={k} value={k}>{k}</option>
                  ))}
                </select>
                <select
                  aria-label="Scale Mode"
                  value={scaleName}
                  onChange={(e) => onKeyScaleChange(rootKey, e.target.value)}
                  className="bg-[#060a14] border border-slate-700/80 text-sky-300 rounded px-1.5 py-0.5 cursor-pointer outline-none"
                >
                  {SCALES.map(([id, lbl]) => (
                    <option key={id} value={id}>{lbl}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Main Studio View Switcher */}
          {onMainViewChange && (
            <div
              role="group"
              aria-label="Main Studio View Switcher"
              className="flex items-center bg-[#0b1120] border border-slate-800 rounded-md p-0.5 gap-0.5"
            >
              {([
                ['piano_roll', 'Piano Roll'],
                ['tab_flow', 'Tab / Chord Flow'],
                ['session', 'Session'],
                ['arrangement', 'Arrangement'],
              ] as const).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Switch to ${lbl} View`}
                  onClick={() => onMainViewChange(id)}
                  className={`px-3 py-1 rounded text-xs cursor-pointer transition-colors whitespace-nowrap ${
                    activeMainView === id
                      ? 'bg-blue-600 text-white font-semibold shadow-sm'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}

          {/* Bottom Dock Switcher */}
          {onToggleBottomDock && (
            <div
              role="group"
              aria-label="Bottom Studio Dock Switcher"
              className="flex items-center bg-[#0b1120] border border-slate-800 rounded-md px-2 py-0.5 gap-1"
            >
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mr-0.5">DOCK:</span>
              {([
                ['mixer', 'Mixer'],
                ['devices', 'Devices'],
                ['inspector', 'Inspector'],
              ] as const).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Toggle ${lbl} Dock`}
                  onClick={() => onToggleBottomDock(id)}
                  className={`px-2 py-0.5 rounded text-xs cursor-pointer transition-colors whitespace-nowrap ${
                    activeBottomDock === id
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
                  }`}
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
