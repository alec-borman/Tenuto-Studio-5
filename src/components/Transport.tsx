import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Code2,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Smartphone,
  Square,
  Volume2,
} from 'lucide-react';
import { PRESET_SCORES } from '../presets/presetScores';
import { DEFAULT_MASTER_VOLUME_PERCENT } from '../audio/masterGain';
import type { AudioTierStatus } from '../audio/orchestra/types';

export type MainStudioView = 'piano_roll' | 'tab_flow' | 'session' | 'arrangement';
export type BottomDockTab = 'mixer' | 'devices' | 'inspector' | null;

function formatClockSec(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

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
  currentTimeSec?: number;
  totalDurationSec?: number;
  onScrubStart?: () => void;
  onScrubMove?: (targetSec: number) => void;
  onScrubCommit?: (targetSec: number) => void;
  rootKey?: string;
  scaleName?: string;
  onKeyScaleChange?: (newKey: string, newScale: string) => void;
  masterVolume?: number;
  onMasterVolumeChange?: (newVolume: number) => void;
  onSelectPreset?: (code: string) => void;
  onOpenPublishedSongs?: () => void;
  onExportWav?: () => void;
  onExportScd?: () => void;
  onExportStrudel?: () => void;
  onExportMusicXml?: () => void;
  activeMainView?: MainStudioView;
  onMainViewChange?: (view: MainStudioView) => void;
  activeBottomDock?: BottomDockTab;
  onToggleBottomDock?: (tab: 'mixer' | 'devices' | 'inspector') => void;
  isCodeVisible?: boolean;
  onToggleCodeVisible?: () => void;
  isMetronomeEnabled?: boolean;
  onToggleMetronome?: () => void;
  countInBars?: number;
  onCountInBarsChange?: (bars: number) => void;
  onTapTempo?: () => void;
  onCaptureMidi?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  isIphonePortrait?: boolean;
  onToggleIphonePortrait?: () => void;
  onPredownloadScore?: () => void;
  predownloadState?: {
    status: 'idle' | 'downloading' | 'ready' | 'error';
    percent?: number;
    label?: string;
  };
  displayRefreshRateHz?: number;
  audioTierStatus?: AudioTierStatus;
}

function TransportInner({
  isPlaying,
  onTogglePlay,
  onStop,
  tempo = 120,
  timeSignature = '4/4',
  title = 'Untitled Score',
  currentBeat = 0,
  currentTimeSec = 0,
  totalDurationSec = 0,
  onScrubStart,
  onScrubMove,
  onScrubCommit,
  rootKey = 'C',
  scaleName = 'chromatic',
  onKeyScaleChange,
  masterVolume = DEFAULT_MASTER_VOLUME_PERCENT,
  onMasterVolumeChange,
  onSelectPreset,
  onOpenPublishedSongs,
  onExportWav,
  onExportScd,
  onExportStrudel,
  onExportMusicXml,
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
}: TransportProps) {
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const scrubSecRef = useRef<number | null>(null);
  const isScrubbingRef = useRef<boolean>(false);

  const measureNum = Math.floor(currentBeat / 4) + 1;
  const beatInMeasure = Math.floor(currentBeat % 4) + 1;
  const displayedSec = scrubSec !== null ? scrubSec : currentTimeSec;
  const hasSecondTier = Boolean(
    onMainViewChange || onToggleBottomDock || onToggleCodeVisible || onKeyScaleChange
  );

  const exportItems = [
    onExportWav
      ? { id: 'wav', testId: 'export-wav-btn', label: 'Audio (.wav)', onClick: onExportWav }
      : null,
    onExportScd
      ? { id: 'scd', testId: 'export-scd-btn', label: 'SuperCollider (.scd)', onClick: onExportScd }
      : null,
    onExportStrudel
      ? {
          id: 'strudel',
          testId: 'export-strudel-btn',
          label: 'Strudel (.strudel)',
          onClick: onExportStrudel,
        }
      : null,
    onExportMusicXml
      ? {
          id: 'musicxml',
          testId: 'export-musicxml-btn',
          label: 'MusicXML (.musicxml)',
          onClick: onExportMusicXml,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isExportMenuOpen]);

  useEffect(() => {
    if (scrubSec === null || !isScrubbingRef.current) return;
    const handleGlobalPointerUp = () => {
      if (!isScrubbingRef.current) return;
      isScrubbingRef.current = false;
      const finalSec = scrubSecRef.current ?? currentTimeSec;
      scrubSecRef.current = null;
      setScrubSec(null);
      onScrubCommit?.(finalSec);
    };
    window.addEventListener('pointerup', handleGlobalPointerUp);
    window.addEventListener('pointercancel', handleGlobalPointerUp);
    return () => {
      window.removeEventListener('pointerup', handleGlobalPointerUp);
      window.removeEventListener('pointercancel', handleGlobalPointerUp);
    };
  }, [scrubSec, currentTimeSec, onScrubCommit]);

  return (
    <header className="w-full bg-slate-900 border-b border-slate-800 flex flex-col shrink-0 z-20 relative select-none">
      {/* Tier 1: Primary Transport & Studio Controls */}
      <div
        className={`${
          isIphonePortrait
            ? 'min-h-10 py-1.5 px-2.5 flex flex-wrap items-center justify-between gap-2'
            : 'h-11 px-4 flex items-center justify-between gap-4'
        } w-full`}
      >
        {/* Left: Brand & Demo Score Selector */}
        <div className="flex items-center gap-3 shrink-0 min-w-0">
          <div className="font-ui text-sm font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
            Tenuto<span className="text-blue-400">Studio</span>5
          </div>

          {onSelectPreset && (
            <select
              aria-label="Load Preset Song"
              defaultValue=""
              onChange={(e) => {
                const preset = PRESET_SCORES.find((p) => p.id === e.target.value);
                if (preset) onSelectPreset(preset.code);
              }}
              className={`bg-slate-950 border border-slate-800 hover:border-slate-700 text-slate-200 rounded-md outline-none focus:border-blue-500 transition-colors truncate cursor-pointer ${
                isIphonePortrait
                  ? 'max-w-[130px] text-[11px] px-2 py-1'
                  : 'max-w-[210px] text-xs px-2.5 py-1'
              }`}
            >
              <option value="" disabled>
                Load Demo Score...
              </option>
              {PRESET_SCORES.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.title} ({preset.genre})
                </option>
              ))}
            </select>
          )}

          {onOpenPublishedSongs && (
            <button
              type="button"
              data-testid="open-published-songs-btn"
              aria-label="Open Published Songs and Version Diff"
              onClick={onOpenPublishedSongs}
              className="bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium py-1 px-2.5 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="Browse published .txt compositions and version history"
            >
              Published
            </button>
          )}
        </div>

        {/* Center: Play, Stop & Clean Clock Readout */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            className={`${
              isPlaying ? 'bg-amber-600 hover:bg-amber-500' : 'bg-blue-600 hover:bg-blue-500'
            } inline-flex items-center gap-1.5 transition-colors text-white font-semibold ${
              isIphonePortrait ? 'py-1 px-3 text-[11px]' : 'py-1 px-3.5 text-xs'
            } rounded-md cursor-pointer whitespace-nowrap shrink-0`}
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            )}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          {onStop && (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-medium py-1 px-2.5 rounded-md text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          )}

          <div className="flex items-center gap-2 pl-2 text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap shrink-0">
            {!hasSecondTier && (
              <>
                <span className="text-slate-300 truncate max-w-[140px]" title={title}>
                  {title}
                </span>
                <span className="text-slate-600" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <span className="text-slate-100 font-medium">{tempo} BPM</span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-400">{timeSignature}</span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="text-blue-400 font-medium">
              M{measureNum}:{beatInMeasure}
            </span>
          </div>

          {totalDurationSec > 0 && onScrubCommit && (
            <div className="flex items-center gap-1.5 pl-2 whitespace-nowrap shrink-0">
              <input
                type="range"
                data-testid="transport-scrubber"
                aria-label="Playback Position"
                min={0}
                max={totalDurationSec}
                step={0.05}
                value={Math.min(totalDurationSec, Math.max(0, displayedSec))}
                onPointerDown={(e) => {
                  isScrubbingRef.current = true;
                  const val = parseFloat(e.currentTarget.value);
                  scrubSecRef.current = val;
                  setScrubSec(val);
                  onScrubStart?.();
                }}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  scrubSecRef.current = val;
                  setScrubSec(val);
                  onScrubMove?.(val);
                }}
                onPointerUp={(e) => {
                  if (!isScrubbingRef.current) return;
                  isScrubbingRef.current = false;
                  const finalSec = scrubSecRef.current ?? parseFloat(e.currentTarget.value);
                  scrubSecRef.current = null;
                  setScrubSec(null);
                  onScrubCommit(finalSec);
                }}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'ArrowUp' ||
                    e.key === 'ArrowDown' ||
                    e.key === 'Home' ||
                    e.key === 'End' ||
                    e.key === 'PageUp' ||
                    e.key === 'PageDown'
                  ) {
                    const finalSec = parseFloat(e.currentTarget.value);
                    scrubSecRef.current = null;
                    setScrubSec(null);
                    onScrubCommit(finalSec);
                  }
                }}
                className={`${
                  isIphonePortrait ? 'w-20' : 'w-28 lg:w-36'
                } h-1.5 accent-blue-500 cursor-pointer`}
              />
              <span
                data-testid="transport-time-readout"
                className="text-[11px] font-mono tabular-nums text-slate-400"
              >
                {formatClockSec(displayedSec)} / {formatClockSec(totalDurationSec)}
              </span>
            </div>
          )}
        </div>

        {/* Right: Master Volume, Export Menu, Portrait & Fullscreen */}
        <div className="flex items-center gap-2 shrink-0">
          {onMasterVolumeChange && !isIphonePortrait && (
            <div className="flex items-center gap-2 px-2 py-1 whitespace-nowrap">
              <label
                htmlFor="master-volume-slider"
                className="inline-flex items-center gap-1 text-xs text-slate-400 cursor-pointer"
                title="Master Volume"
              >
                <Volume2 className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span className="sr-only">Master Volume</span>
              </label>
              <input
                id="master-volume-slider"
                type="range"
                aria-label="Master Volume"
                min="0"
                max="200"
                value={masterVolume}
                onChange={(e) => onMasterVolumeChange(parseInt(e.target.value, 10))}
                className="w-20 accent-blue-500 cursor-pointer"
              />
              <span className="text-xs font-mono tabular-nums text-slate-300 w-9 text-right">
                {masterVolume}%
              </span>
            </div>
          )}

          {exportItems.length > 0 && (
            <div ref={exportMenuRef} className="relative shrink-0">
              <button
                type="button"
                aria-label="Export Score"
                aria-expanded={isExportMenuOpen}
                aria-haspopup="menu"
                onClick={() => setIsExportMenuOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium py-1 px-2.5 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span>Export</span>
                <ChevronDown className="w-3 h-3 text-slate-400" aria-hidden="true" />
              </button>

              {isExportMenuOpen && (
                <div
                  role="menu"
                  aria-label="Export formats"
                  className="absolute right-0 mt-1.5 w-48 rounded-md bg-slate-900 border border-slate-700 shadow-xl py-1 z-50"
                >
                  {exportItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      data-testid={item.testId}
                      onClick={() => {
                        setIsExportMenuOpen(false);
                        item.onClick();
                      }}
                      className="w-full text-left px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {onToggleIphonePortrait && (
            <button
              type="button"
              data-testid="viewport-rotate-iphone15pro-btn"
              aria-label="Rotate to iPhone 15 Pro Vertical Portrait Viewport"
              aria-pressed={isIphonePortrait}
              onClick={onToggleIphonePortrait}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors border cursor-pointer whitespace-nowrap shrink-0 ${
                isIphonePortrait
                  ? 'bg-blue-600/20 text-blue-300 border-blue-500/50'
                  : 'bg-slate-950 hover:bg-slate-800 text-slate-300 border-slate-800'
              }`}
              title="Rotate interface to vertical 9:16 portrait resolution (393×852 logical)"
            >
              <Smartphone
                className={`w-3.5 h-3.5 transition-transform ${
                  isIphonePortrait ? 'rotate-0 text-blue-300' : '-rotate-90 text-slate-400'
                }`}
                aria-hidden="true"
              />
              <span>{isIphonePortrait ? 'Portrait 9:16' : 'Portrait'}</span>
            </button>
          )}

          {onToggleFullscreen && (
            <button
              type="button"
              aria-label="Toggle Fullscreen"
              onClick={onToggleFullscreen}
              className={`${
                isFullscreen
                  ? 'bg-blue-600/25 border-blue-500/60 text-blue-200'
                  : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300'
              } inline-flex items-center gap-1.5 border text-xs font-medium py-1 px-2.5 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0`}
              title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Enter Fullscreen Studio Mode'}
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{isFullscreen ? 'Exit Full' : 'Fullscreen'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Tier 2: Workspace Navigation, Key/Scale & Bottom Docks */}
      {hasSecondTier && (
        <div
          className={`${
            isIphonePortrait
              ? 'min-h-8 py-1 px-2.5 flex flex-wrap items-center justify-between gap-1.5'
              : 'h-9 px-4 flex items-center justify-between gap-4'
          } w-full bg-slate-950/90 border-t border-slate-800/80`}
        >
          {/* Left: Code Editor Toggle, Active Score Title & Key/Scale */}
          <div className="flex items-center gap-3 shrink-0 min-w-0">
            {onToggleCodeVisible && (
              <button
                type="button"
                aria-label="Toggle Code Editor"
                onClick={onToggleCodeVisible}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isCodeVisible !== false
                    ? 'bg-slate-800 border-slate-700 text-slate-100'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
                title="Show/Hide Tenuto Code Editor"
              >
                <Code2 className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span>{isCodeVisible !== false ? 'Hide Code' : 'Show Code'}</span>
              </button>
            )}

            <span
              className="text-xs font-medium text-slate-300 truncate max-w-[190px]"
              title={title}
            >
              {title}
            </span>

            {onKeyScaleChange && (
              <div className="flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0">
                <span className="text-slate-500">Key</span>
                <select
                  aria-label="Key Signature"
                  value={rootKey || 'C'}
                  onChange={(e) => onKeyScaleChange(e.target.value, scaleName || 'chromatic')}
                  className="bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-200 text-xs rounded px-1.5 py-0.5 outline-none cursor-pointer"
                >
                  {['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'].map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Scale Mode"
                  value={scaleName || 'chromatic'}
                  onChange={(e) => onKeyScaleChange(rootKey || 'C', e.target.value)}
                  className="bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 text-xs rounded px-1.5 py-0.5 outline-none cursor-pointer"
                >
                  <option value="chromatic">Chromatic</option>
                  <option value="major">Major</option>
                  <option value="minor">Minor</option>
                  <option value="harmonic_minor">Harmonic Minor</option>
                  <option value="dorian">Dorian</option>
                  <option value="phrygian">Phrygian</option>
                  <option value="lydian">Lydian</option>
                  <option value="mixolydian">Mixolydian</option>
                  <option value="minor_pentatonic">Minor Pentatonic</option>
                  <option value="blues">Blues</option>
                </select>
              </div>
            )}
          </div>

          {/* Center: Main Studio View Switcher */}
          <div className="flex items-center shrink-0">
            {onMainViewChange && (
              <div
                role="group"
                aria-label="Main Studio View Switcher"
                className="flex items-center bg-slate-900 border border-slate-800 rounded-md p-0.5 text-xs whitespace-nowrap"
              >
                {(
                  [
                    { id: 'piano_roll', label: 'Piano Roll' },
                    { id: 'tab_flow', label: 'Tab / Chord Flow' },
                    { id: 'session', label: 'Session' },
                    { id: 'arrangement', label: 'Arrangement' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-label={`Switch to ${tab.label} View`}
                    onClick={() => onMainViewChange(tab.id)}
                    className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer whitespace-nowrap ${
                      (activeMainView || 'piano_roll') === tab.id
                        ? 'bg-blue-600 text-white font-medium'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right: Bottom Studio Dock Switcher */}
          <div className="flex items-center shrink-0">
            {onToggleBottomDock && (
              <div
                role="group"
                aria-label="Bottom Studio Dock Switcher"
                className="flex items-center bg-slate-900 border border-slate-800 rounded-md p-0.5 text-xs whitespace-nowrap"
              >
                {(
                  [
                    { id: 'mixer', label: 'Mixer' },
                    { id: 'devices', label: 'Devices' },
                    { id: 'inspector', label: 'Inspector' },
                  ] as const
                ).map((dock) => (
                  <button
                    key={dock.id}
                    type="button"
                    aria-label={`Toggle ${dock.label} Dock`}
                    onClick={() => onToggleBottomDock(dock.id)}
                    className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer whitespace-nowrap ${
                      activeBottomDock === dock.id
                        ? 'bg-slate-700 text-white font-medium'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {dock.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

const Transport = React.memo(TransportInner);
export default Transport;
