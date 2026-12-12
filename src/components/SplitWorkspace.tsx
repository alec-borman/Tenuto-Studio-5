import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import WebGPUCanvas from './WebGPUCanvas';
import Inspector from './Inspector';
import Mixer, { ASTState } from './Mixer';
import CodeEditor from './CodeEditor';
import Transport, { MainStudioView, BottomDockTab } from './Transport';
import SessionView from './SessionView';
import ArrangementView, { ArrangementViewProps } from './ArrangementView';
import DeviceChainDock, {
  DeviceSeatingToggleValue,
  DeviceSoundFontTierChoice,
  LoadedSoundFontSummary,
  toCanonicalOrchestralTier,
  toDeviceTierChoice,
} from './DeviceChainDock';
import TabChordFlowView from './TabChordFlowView';
import { CommandManager } from '../commands/CommandManager';
import { ASTCommand } from '../commands/ASTCommand';
import { AudioContextManager } from '../audio/AudioContextManager';
import { PlaybackOrchestrator } from '../audio/PlaybackOrchestrator';
import { ASTSerializer } from '../parser/ASTSerializer';
import { CompiledScore } from '../parser/DocumentParser';
import { TCALManager } from '../audio/TCALManager';
import { IncrementalCompiler } from '../parser/IncrementalCompiler';
import { TopologicalMutator } from '../mutator/TopologicalMutator';
import { StudioAudioEngine } from '../audio/StudioAudioEngine';
import { AutomationLane } from '../audio/AutomationEngine';
import { MetronomeAndCaptureEngine } from '../audio/MetronomeAndCaptureEngine';
import { SuperColliderEngine } from '../audio/scsynth/SuperColliderEngine';
import { StrudelAndMusicXmlExporter } from '../audio/export/StrudelAndMusicXmlExporter';
import {
  MidiTransformAndGeneratorEngine,
  MidiTransformType,
  MidiGeneratorType,
} from '../mutator/MidiTransformAndGeneratorEngine';
import { DebouncedCodeMemory } from '../utils/DebouncedCodeMemory';
import { usePlaybackAutoHideTopBar } from '../utils/usePlaybackAutoHideTopBar';
import { useDisplayRefreshRate } from '../utils/useDisplayRefreshRate';
import { PlayheadBus, PlayheadSnapshot } from '../utils/IntervalTimeIndex';
import {
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type AudioTierStatus,
  type OrchestralTelemetrySnapshot,
} from '../audio/orchestra/types';

export const IPHONE_15_PRO_STORAGE_KEY = 'tenuto_viewport_iphone15pro_v1';

export const IPHONE_15_PRO_VIEWPORT = {
  device: 'iPhone 15 Pro',
  logicalWidthPx: 393,
  logicalHeightPx: 852,
  physicalWidthPx: 1179,
  physicalHeightPx: 2556,
  devicePixelRatio: 3,
} as const;

const SYNC_COMPILE_MAX_LINES = 250;
const SYNC_COMPILE_MAX_CHARS = 12_000;
const LARGE_SCORE_DEBOUNCE_MS = 180;
const UNDO_BATCH_WINDOW_MS = 600;
const UNDO_BATCH_MAX_DELTA_CHARS = 64;
const EMPTY_AUTOMATION_LANES: AutomationLane[] = [];

export function shouldCompileSynchronously(code: string, isTestEnv: boolean): boolean {
  if (isTestEnv) return true;
  if (code.length > SYNC_COMPILE_MAX_CHARS) return false;
  let lineCount = 1;
  for (let i = 0; i < code.length; i++) {
    if (code.charCodeAt(i) === 10) {
      lineCount++;
      if (lineCount > SYNC_COMPILE_MAX_LINES) return false;
    }
  }
  return true;
}

interface ScoreMetaState {
  title: string;
  tempo: number;
  time: string;
  key?: string;
  scale?: string;
}

function areScoreMetasEqual(a: ScoreMetaState, b: ScoreMetaState): boolean {
  return (
    a.title === b.title &&
    a.tempo === b.tempo &&
    a.time === b.time &&
    a.key === b.key &&
    a.scale === b.scale
  );
}

function areRecordShallowEqual(
  a?: Record<string, number>,
  b?: Record<string, number>
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areAstStatesStructurallyEqual(a: ASTState, b: ASTState): boolean {
  if (a.meta.sidechain !== b.meta.sidechain) return false;
  if (a.tracks.length !== b.tracks.length) return false;
  for (let i = 0; i < a.tracks.length; i++) {
    const ta = a.tracks[i];
    const tb = b.tracks[i];
    if (
      ta.id !== tb.id ||
      ta.name !== tb.name ||
      ta.volume !== tb.volume ||
      ta.pan !== tb.pan ||
      Boolean(ta.isReturn) !== Boolean(tb.isReturn) ||
      !areStringArraysEqual(ta.fx, tb.fx) ||
      !areRecordShallowEqual(ta.sends, tb.sends)
    ) {
      return false;
    }
  }
  return true;
}

/* =========================================================================
 * React.memo Leaf Wrappers for Unowned Components (0 Hz SplitWorkspace renders)
 * ========================================================================= */

type TransportPropType = Parameters<typeof Transport>[0];

type PlayheadBoundTransportProps = Omit<
  TransportPropType,
  'currentBeat' | 'displayRefreshRateHz' | 'audioTierStatus'
> & {
  playheadBus: PlayheadBus;
  idleRefreshRateHz: number;
  studioAudio: StudioAudioEngine;
};

const PlayheadBoundTransport = React.memo(function PlayheadBoundTransport({
  playheadBus,
  idleRefreshRateHz,
  studioAudio,
  ...rest
}: PlayheadBoundTransportProps) {
  const [clock, setClock] = useState<{ beat: number; hz: number }>(() => {
    const snap = playheadBus.getSnapshot();
    return {
      beat: Math.floor(snap.quarterBeat),
      hz: snap.isPlaying && snap.refreshRateHz > 0 ? snap.refreshRateHz : idleRefreshRateHz,
    };
  });
  const [audioTierStatus, setAudioTierStatus] = useState<AudioTierStatus>(() =>
    studioAudio.getAudioTierStatus()
  );

  useEffect(() => {
    setAudioTierStatus(studioAudio.getAudioTierStatus());
    return studioAudio.subscribeAudioTierStatus((nextStatus) => {
      setAudioTierStatus((prev) => (prev === nextStatus ? prev : nextStatus));
    });
  }, [studioAudio]);

  useEffect(() => {
    const sync = (snap: Readonly<PlayheadSnapshot>) => {
      const nextBeat = Math.floor(snap.quarterBeat);
      const nextHz =
        snap.isPlaying && snap.refreshRateHz > 0 ? snap.refreshRateHz : idleRefreshRateHz;
      setClock((prev) =>
        prev.beat === nextBeat && prev.hz === nextHz ? prev : { beat: nextBeat, hz: nextHz }
      );
    };

    const unsubBeat = playheadBus.subscribeBeat(sync, true);
    const unsubMeta = playheadBus.subscribeTransportMeta(sync, false);
    return () => {
      unsubBeat();
      unsubMeta();
    };
  }, [playheadBus, idleRefreshRateHz]);

  return (
    <Transport
      {...rest}
      currentBeat={clock.beat}
      displayRefreshRateHz={clock.hz}
      audioTierStatus={audioTierStatus}
    />
  );
});

interface PlayheadBoundMixerProps {
  baseAstState: ASTState;
  playheadBus: PlayheadBus;
  studioAudio: StudioAudioEngine;
  compiledScore: CompiledScore | null;
  isMeterActive: boolean;
  isPlaying: boolean;
  onUpdateAST: (payload: any) => void;
  onToggleMute: (trackId: string) => void;
  onToggleSolo: (trackId: string) => void;
  onToggleArm: (trackId: string) => void;
  onToggleGroupMute: (groupId: string) => void;
  onToggleGroupSolo: (groupId: string) => void;
  onInspectTrackDevices: (trackId: string) => void;
}

const PlayheadBoundMixer = React.memo(function PlayheadBoundMixer({
  baseAstState,
  playheadBus,
  studioAudio,
  compiledScore,
  isMeterActive,
  isPlaying,
  onUpdateAST,
  onToggleMute,
  onToggleSolo,
  onToggleArm,
  onToggleGroupMute,
  onToggleGroupSolo,
  onInspectTrackDevices,
}: PlayheadBoundMixerProps) {
  const [meterBeat, setMeterBeat] = useState<number>(0);

  useEffect(() => {
    if (!isMeterActive || !isPlaying) {
      setMeterBeat((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const sync = (snap: Readonly<PlayheadSnapshot>) => {
      const quantized = Math.round(snap.quarterBeat * 2) / 2;
      setMeterBeat((prev) => (prev === quantized ? prev : quantized));
    };
    return playheadBus.subscribeBeat(sync, true);
  }, [playheadBus, isMeterActive, isPlaying]);

  const enrichedAstState = useMemo<ASTState>(() => {
    if (!isMeterActive) {
      return baseAstState;
    }
    const meterMap = studioAudio.getTrackMeterLevels(compiledScore, meterBeat);
    return {
      ...baseAstState,
      tracks: baseAstState.tracks.map((t) => {
        const m = meterMap[t.id];
        return {
          ...t,
          peakDb: m?.peakDb,
          rmsDb: m?.rmsDb,
          peakNorm: m?.peakNorm,
          rmsNorm: m?.rmsNorm,
          clipping: m?.clipping,
        };
      }),
    };
  }, [baseAstState, isMeterActive, studioAudio, compiledScore, meterBeat]);

  return (
    <Mixer
      astState={enrichedAstState}
      onUpdateAST={onUpdateAST}
      onToggleMute={onToggleMute}
      onToggleSolo={onToggleSolo}
      onToggleArm={onToggleArm}
      onToggleGroupMute={onToggleGroupMute}
      onToggleGroupSolo={onToggleGroupSolo}
      onInspectTrackDevices={onInspectTrackDevices}
    />
  );
});

const LARGE_SCORE_ARRANGEMENT_EVENT_THRESHOLD = 500;

interface PlayheadBoundArrangementViewProps extends Omit<ArrangementViewProps, 'playheadBeat'> {
  playheadBus: PlayheadBus;
}

const PlayheadBoundArrangementView = React.memo(function PlayheadBoundArrangementView({
  playheadBus,
  score,
  ...rest
}: PlayheadBoundArrangementViewProps) {
  const isLargeScore = (score?.events?.length ?? 0) > LARGE_SCORE_ARRANGEMENT_EVENT_THRESHOLD;
  const [beat, setBeat] = useState<number>(() => playheadBus.getSnapshot().quarterBeat);

  useEffect(() => {
    if (isLargeScore) {
      const syncMeasure = (snap: Readonly<PlayheadSnapshot>) => {
        const next = Math.round(snap.quarterBeat * 4) / 4;
        setBeat((prev) => (prev === next ? prev : next));
      };
      return playheadBus.subscribeMeasure(syncMeasure, true);
    }

    let lastEmitTs = 0;
    const sync = (snap: Readonly<PlayheadSnapshot>) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!snap.isPlaying || now - lastEmitTs >= 50) {
        lastEmitTs = now;
        const next = Math.round(snap.quarterBeat * 4) / 4;
        setBeat((prev) => (prev === next ? prev : next));
      }
    };
    const unsubFrame = playheadBus.subscribeFrame(sync, true);
    const unsubBeat = playheadBus.subscribeBeat((snap) => {
      const next = Math.round(snap.quarterBeat * 4) / 4;
      setBeat((prev) => (prev === next ? prev : next));
    }, false);
    return () => {
      unsubFrame();
      unsubBeat();
    };
  }, [playheadBus, isLargeScore]);

  return <ArrangementView {...rest} score={score} playheadBeat={beat} />;
});

const MemoSessionView = React.memo(SessionView);

export default function SplitWorkspace() {
  const codeMemory = useMemo(() => new DebouncedCodeMemory(), []);
  const [sourceCode, setSourceCode] = useState<string>(() => codeMemory.load('pno: c4:4'));
  const [memoryStatus, setMemoryStatus] = useState<'saved' | 'saving'>('saved');
  const isInitialCodeMount = useRef<boolean>(true);
  const [activeSelection, setActiveSelection] = useState<any>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isLooping, setIsLooping] = useState<boolean>(false);
  const [masterVolume, setMasterVolume] = useState<number>(80);
  const displayRefreshTelemetry = useDisplayRefreshRate();
  const [activeMainView, setActiveMainView] = useState<MainStudioView>('piano_roll');
  const [activeBottomDock, setActiveBottomDock] = useState<BottomDockTab>(null);
  const [isCodeVisible, setIsCodeVisible] = useState<boolean>(true);
  const [compiledScoreState, setCompiledScoreState] = useState<CompiledScore | null>(null);
  const [isCompilingLargeScore, setIsCompilingLargeScore] = useState<boolean>(false);
  const [soundFontTier, setSoundFontTier] = useState<DeviceSoundFontTierChoice>('auto');
  const [seatingPreset, setSeatingPreset] = useState<DeviceSeatingToggleValue>('american');
  const [loadedSoundBank, setLoadedSoundBank] = useState<LoadedSoundFontSummary | null>(null);
  const [soundFontUploadError, setSoundFontUploadError] = useState<string | null>(null);
  const [isUploadingSoundFont, setIsUploadingSoundFont] = useState<boolean>(false);
  const soundFontTierRef = useRef<DeviceSoundFontTierChoice>(soundFontTier);
  soundFontTierRef.current = soundFontTier;
  const loadedSoundBankRef = useRef<LoadedSoundFontSummary | null>(loadedSoundBank);
  loadedSoundBankRef.current = loadedSoundBank;
  const preUploadSoundFontTierRef = useRef<DeviceSoundFontTierChoice | null>(null);
  const [activeClipsByTrack, setActiveClipsByTrack] = useState<Record<string, string>>({});
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [deviceDockTrackId, setDeviceDockTrackId] = useState<string | null>(null);
  const [mutedTracks, setMutedTracks] = useState<string[]>([]);
  const [soloedTracks, setSoloedTracks] = useState<string[]>([]);
  const [armedTracks, setArmedTracks] = useState<string[]>([]);
  const [mutedGroups, setMutedGroups] = useState<string[]>([]);
  const [soloedGroups, setSoloedGroups] = useState<string[]>([]);
  const [loopStartMeasure, setLoopStartMeasure] = useState<number | null>(null);
  const [loopEndMeasure, setLoopEndMeasure] = useState<number | null>(null);
  const [isMetronomeEnabled, setIsMetronomeEnabled] = useState<boolean>(false);
  const [countInBars, setCountInBars] = useState<number>(0);
  const viewportShellRef = useRef<HTMLDivElement>(null);
  const workspaceRootRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isAppFullscreen, setIsAppFullscreen] = useState<boolean>(false);
  const [mobileFocusPane, setMobileFocusPane] = useState<'code' | 'visual'>('visual');
  const [isIphonePortrait, setIsIphonePortrait] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(IPHONE_15_PRO_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const isAudioInitialized = useRef<boolean>(false);
  const { isTopBarHidden, revealTopBar } = usePlaybackAutoHideTopBar(isPlaying);
  const [predownloadState, setPredownloadState] = useState<{
    status: 'idle' | 'downloading' | 'ready' | 'error';
    percent?: number;
    label?: string;
  }>({ status: 'idle' });

  const isImmersiveStage = isIphonePortrait || isAppFullscreen || isFullscreen;

  const handleSetIphonePortrait = (next: boolean) => {
    setIsIphonePortrait(next);
    try {
      window.localStorage?.setItem(IPHONE_15_PRO_STORAGE_KEY, String(next));
      window.dispatchEvent(
        new CustomEvent('tenuto:iphone-viewport-change', { detail: { isIphonePortrait: next } })
      );
    } catch {
      // Ignore storage or event dispatch errors
    }
  };

  const handleUndoRotation = () => {
    setIsIphonePortrait(false);
    try {
      window.localStorage?.setItem(IPHONE_15_PRO_STORAGE_KEY, 'false');
      window.dispatchEvent(
        new CustomEvent('tenuto:iphone-viewport-change', { detail: { isIphonePortrait: false } })
      );
    } catch {
      // Ignore storage errors
    }
  };

  const handleExitAllImmersive = () => {
    setIsIphonePortrait(false);
    setIsAppFullscreen(false);
    setIsFullscreen(false);
    try {
      window.localStorage?.setItem(IPHONE_15_PRO_STORAGE_KEY, 'false');
      window.dispatchEvent(
        new CustomEvent('tenuto:iphone-viewport-change', { detail: { isIphonePortrait: false } })
      );
      window.dispatchEvent(new CustomEvent('tenuto:exit-fullscreen'));
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Ignore fullscreen/storage errors
    }
  };

  useEffect(() => {
    const onCustomViewportChange = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail && typeof detail.isIphonePortrait === 'boolean') {
        setIsIphonePortrait(detail.isIphonePortrait);
      }
    };
    const onFullscreenChange = () => {
      const activeFs = Boolean(
        document.fullscreenElement || (document as any).webkitFullscreenElement
      );
      setIsAppFullscreen(activeFs);
      if (!activeFs) {
        setIsFullscreen(false);
      }
    };
    const onExitFullscreenCustom = () => {
      setIsAppFullscreen(false);
      setIsFullscreen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleExitAllImmersive();
      }
    };
    window.addEventListener('tenuto:iphone-viewport-change', onCustomViewportChange);
    window.addEventListener('tenuto:exit-fullscreen', onExitFullscreenCustom);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      window.removeEventListener('tenuto:iphone-viewport-change', onCustomViewportChange);
      window.removeEventListener('tenuto:exit-fullscreen', onExitFullscreenCustom);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, []);

  const [astState, setAstState] = useState<ASTState>({
    tracks: [{ id: 'vox', volume: 100, fx: [] }],
    meta: { sidechain: null },
  });

  const commandManager = useMemo(() => new CommandManager(), []);
  const audioManager = useMemo(() => new AudioContextManager(), []);
  const serializer = useMemo(() => new ASTSerializer(), []);
  const incrementalCompiler = useMemo(() => new IncrementalCompiler(serializer), [serializer]);
  const playbackOrchestrator = useMemo(
    () => new PlaybackOrchestrator(new TCALManager(), audioManager),
    [audioManager]
  );
  const topologicalMutator = useMemo(() => new TopologicalMutator(), []);
  const studioAudio = useMemo(() => new StudioAudioEngine(), []);
  const playheadBus = useMemo(() => new PlayheadBus(), []);
  const metronomeCapture = useMemo(() => new MetronomeAndCaptureEngine(), []);

  const [compiledEvents, setCompiledEvents] = useState<any[]>([]);
  const [scoreMeta, setScoreMeta] = useState<ScoreMetaState>({
    title: 'Sketch',
    tempo: 120,
    time: '4/4',
    key: 'C',
    scale: 'chromatic',
  });

  // Latest-value refs to keep child callbacks referentially stable across renders
  const sourceCodeRef = useRef<string>(sourceCode);
  sourceCodeRef.current = sourceCode;
  const compiledScoreRef = useRef<CompiledScore | null>(compiledScoreState);
  compiledScoreRef.current = compiledScoreState;
  const compiledEventsRef = useRef<any[]>(compiledEvents);
  compiledEventsRef.current = compiledEvents;
  const astStateRef = useRef<ASTState>(astState);
  astStateRef.current = astState;
  const scoreMetaRef = useRef<ScoreMetaState>(scoreMeta);
  scoreMetaRef.current = scoreMeta;
  const activeSelectionRef = useRef<any>(activeSelection);
  activeSelectionRef.current = activeSelection;
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;
  const isLoopingRef = useRef<boolean>(isLooping);
  isLoopingRef.current = isLooping;
  const loopEndMeasureRef = useRef<number | null>(loopEndMeasure);
  loopEndMeasureRef.current = loopEndMeasure;
  const isMetronomeEnabledRef = useRef<boolean>(isMetronomeEnabled);
  isMetronomeEnabledRef.current = isMetronomeEnabled;
  const isFullscreenRef = useRef<boolean>(isFullscreen);
  isFullscreenRef.current = isFullscreen;
  const isIphonePortraitRef = useRef<boolean>(isIphonePortrait);
  isIphonePortraitRef.current = isIphonePortrait;
  const activeMainViewRef = useRef<MainStudioView>(activeMainView);
  activeMainViewRef.current = activeMainView;
  const mobileFocusPaneRef = useRef<'code' | 'visual'>(mobileFocusPane);
  mobileFocusPaneRef.current = mobileFocusPane;
  const compileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCompiledCodeRef = useRef<string>('');
  const editBatchRef = useRef<{
    startedAt: number;
    lastAt: number;
    latestCode: string;
    prevCode: string;
  } | null>(null);

  // Zero-Hz root playhead bridge: `studioAudio.subscribePlayhead` -> `playheadBus.publish(...)` (0 root setState/tick!)
  useEffect(() => {
    const unsubAudio = studioAudio.subscribePlayhead(
      (beat, seconds, _measure, _beatInMeasure, playing, bpm) => {
        playheadBus.publish(beat, playing, seconds, bpm);
      }
    );

    const unsubMeta = playheadBus.subscribeTransportMeta((snap) => {
      if (snap.isPlaying) {
        if (snap.tempoBpm > 0) {
          setScoreMeta((prev) =>
            prev.tempo === snap.tempoBpm ? prev : { ...prev, tempo: snap.tempoBpm }
          );
        }
      } else {
        setIsPlaying((prev) => (prev ? false : prev));
        const baseTempo = compiledScoreRef.current?.meta?.tempo || snap.tempoBpm;
        if (baseTempo) {
          setScoreMeta((prev) => (prev.tempo === baseTempo ? prev : { ...prev, tempo: baseTempo }));
        }
      }
    });

    return () => {
      unsubAudio();
      unsubMeta();
    };
  }, [studioAudio, playheadBus]);

  useEffect(() => {
    return () => {
      studioAudio.stop();
    };
  }, [studioAudio]);

  useEffect(() => {
    if (isInitialCodeMount.current) {
      isInitialCodeMount.current = false;
      return;
    }
    setMemoryStatus('saving');
    setPredownloadState((prev) => (prev.status === 'ready' ? { status: 'idle' } : prev));
    codeMemory.scheduleSave(sourceCode, () => {
      setMemoryStatus('saved');
    });
  }, [sourceCode, codeMemory]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      codeMemory.flush();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      codeMemory.cancelPending();
    };
  }, [codeMemory]);

  useEffect(() => {
    const onFsChange = () => {
      const fsElement =
        document.fullscreenElement || (document as any).webkitFullscreenElement;
      if (fsElement) {
        setIsFullscreen(true);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const nextFs = !isFullscreenRef.current;
    setIsFullscreen(nextFs);
    setIsAppFullscreen(nextFs);
    try {
      const fsElement =
        document.fullscreenElement || (document as any).webkitFullscreenElement;
      if (nextFs && !fsElement) {
        const targetEl =
          viewportShellRef.current || workspaceRootRef.current || document.documentElement;
        if (typeof targetEl.requestFullscreen === 'function') {
          await targetEl.requestFullscreen();
        } else if (typeof (targetEl as any).webkitRequestFullscreen === 'function') {
          await (targetEl as any).webkitRequestFullscreen();
        }
      } else if (!nextFs && fsElement) {
        if (typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        } else if (typeof (document as any).webkitExitFullscreen === 'function') {
          await (document as any).webkitExitFullscreen();
        }
      }
    } catch {
      // Fallback: `.tenuto-fullscreen-active` CSS class still maximizes the studio inside restricted iframes or iOS Safari
    }
  }, []);

  const handleResetCodeMemory = useCallback(() => {
    editBatchRef.current = null;
    codeMemory.clear();
    setMemoryStatus('saved');
    sourceCodeRef.current = 'pno: c4:4';
    setSourceCode('pno: c4:4');
  }, [codeMemory]);

  const applyCompiledResult = useCallback(
    (codeToCompile: string, useTransitionCommit: boolean): CompiledScore | null => {
      try {
        const parsedEvents = incrementalCompiler.update(codeToCompile);
        const compiledScore = incrementalCompiler.getLastCompiledScore();
        lastCompiledCodeRef.current = codeToCompile;
        compiledEventsRef.current = parsedEvents;
        if (compiledScore) {
          compiledScoreRef.current = compiledScore;
        }

        const commit = () => {
          setCompiledEvents(parsedEvents);
          if (compiledScore) {
            setCompiledScoreState(compiledScore);

            const nextMeta: ScoreMetaState = {
              title: compiledScore.meta.title || 'Sketch',
              tempo: compiledScore.meta.tempo || 120,
              time: compiledScore.meta.time || '4/4',
              key: compiledScore.meta.key || 'C',
              scale: compiledScore.meta.scale || 'chromatic',
            };
            setScoreMeta((prev) => (areScoreMetasEqual(prev, nextMeta) ? prev : nextMeta));

            if (compiledScore.meta.seating) {
              const normSeating = normalizeSeatingPreset(compiledScore.meta.seating);
              setSeatingPreset((prev) => (prev === normSeating ? prev : normSeating));
              studioAudio.setOrchestralSeating(normSeating);
            }
            if (compiledScore.meta.soundfontTier) {
              const normTier = toDeviceTierChoice(compiledScore.meta.soundfontTier);
              setSoundFontTier((prev) => (prev === normTier ? prev : normTier));
              studioAudio.setOrchestralTier(normTier);
            }

            if (
              codeToCompile !== 'pno: c4:4' &&
              compiledScore.defs.length > 0 &&
              /\b(tenuto|def|measure)\b/i.test(codeToCompile)
            ) {
              const nextAst: ASTState = {
                tracks: compiledScore.defs.map((d) => ({
                  id: d.id,
                  name: d.name,
                  volume: d.volume,
                  pan: d.pan,
                  fx: d.fx,
                  sends: d.sends,
                  isReturn: d.isReturn,
                })),
                meta: { sidechain: compiledScore.meta.sidechain },
              };
              setAstState((prev) =>
                areAstStatesStructurallyEqual(prev, nextAst) ? prev : nextAst
              );
            }
          }
          setIsCompilingLargeScore(false);
        };

        if (useTransitionCommit && typeof React.startTransition === 'function') {
          React.startTransition(commit);
        } else {
          commit();
        }
        return compiledScore;
      } catch {
        setIsCompilingLargeScore(false);
        return compiledScoreRef.current;
      }
    },
    [incrementalCompiler, studioAudio]
  );

  const flushPendingCompile = useCallback((): CompiledScore => {
    if (compileTimerRef.current !== null) {
      clearTimeout(compileTimerRef.current);
      compileTimerRef.current = null;
    }
    const curCode = sourceCodeRef.current;
    if (lastCompiledCodeRef.current !== curCode || !compiledScoreRef.current) {
      const fresh = applyCompiledResult(curCode, false);
      if (fresh) return fresh;
    }
    return (
      compiledScoreRef.current ||
      incrementalCompiler.getLastCompiledScore() ||
      incrementalCompiler.compileDocument(curCode)
    );
  }, [applyCompiledResult, incrementalCompiler]);

  useEffect(() => {
    if (compileTimerRef.current !== null) {
      clearTimeout(compileTimerRef.current);
      compileTimerRef.current = null;
    }

    const isTestEnv = studioAudio.soundfontLoader.isTestEnvironment();
    if (shouldCompileSynchronously(sourceCode, isTestEnv)) {
      applyCompiledResult(sourceCode, false);
      return;
    }

    setIsCompilingLargeScore(true);
    compileTimerRef.current = setTimeout(() => {
      compileTimerRef.current = null;
      applyCompiledResult(sourceCode, true);
    }, LARGE_SCORE_DEBOUNCE_MS);

    return () => {
      if (compileTimerRef.current !== null) {
        clearTimeout(compileTimerRef.current);
        compileTimerRef.current = null;
      }
    };
  }, [sourceCode, studioAudio, applyCompiledResult]);

  const handleTogglePlay = useCallback(async () => {
    const nextPlaying = !isPlayingRef.current;
    if (nextPlaying) {
      // Unlock WebAudio synchronously inside the immediate user-gesture stack frame
      // BEFORE any async worklet/sample fetch awaits can expire browser gesture activation!
      studioAudio.unlockAudioContext();
    }

    const isTestEnv = studioAudio.soundfontLoader.isTestEnvironment();

    if (!isAudioInitialized.current) {
      isAudioInitialized.current = true;
      if (isTestEnv) {
        try {
          Promise.resolve(audioManager.initialize()).catch(() => {});
        } catch {
          // Continue to StudioAudioEngine when legacy worklet file is absent
        }
      }
    }

    setIsPlaying(nextPlaying);

    if (nextPlaying) {
      const compiledScore = flushPendingCompile();
      if (isTestEnv) {
        try {
          Promise.resolve(playbackOrchestrator.compileAndPlay(compiledEventsRef.current)).catch(
            () => {}
          );
        } catch {
          // Ignore legacy buffer limit
        }
      }
      try {
        await studioAudio.playScore(compiledScore);
      } catch (err) {
        console.warn('Playback warning:', err);
      }
    } else {
      studioAudio.stop();
      playheadBus.reset(compiledScoreRef.current?.meta?.tempo);
    }
  }, [studioAudio, audioManager, playbackOrchestrator, flushPendingCompile, playheadBus]);

  const togglePlayRef = useRef(handleTogglePlay);
  togglePlayRef.current = handleTogglePlay;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      const isEditingText =
        activeTag === 'textarea' ||
        activeTag === 'input' ||
        activeTag === 'select' ||
        Boolean((document.activeElement as HTMLElement | null)?.closest?.('.monaco-editor'));

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        editBatchRef.current = null;
        if (e.shiftKey) {
          commandManager.redo();
        } else {
          commandManager.undo();
        }
      }
      if (e.code === 'Space' && !isEditingText) {
        e.preventDefault();
        if (activeTag === 'button') {
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
        togglePlayRef.current();
      }
      if (e.key === 'Tab' && !isEditingText) {
        e.preventDefault();
        setActiveMainView((prev) =>
          prev === 'session' ? 'arrangement' : prev === 'arrangement' ? 'piano_roll' : 'session'
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [commandManager]);

  const handleStop = useCallback(() => {
    studioAudio.stop();
    playheadBus.reset(compiledScoreRef.current?.meta?.tempo);
    setIsPlaying(false);
  }, [studioAudio, playheadBus]);

  const handleToggleLoop = useCallback(() => {
    const next = !isLoopingRef.current;
    setIsLooping(next);
    studioAudio.setLoop(next);
  }, [studioAudio]);

  const handleMasterVolumeChange = useCallback(
    (volPercent: number) => {
      setMasterVolume(volPercent);
      studioAudio.setMasterVolume(volPercent / 100);
    },
    [studioAudio]
  );

  const handleKeyScaleChange = useCallback(
    (newKey: string, newScale: string) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      setScoreMeta((prev) => ({ ...prev, key: newKey, scale: newScale }));
      let nextCode = topologicalMutator.applyMixerMutationToSource(curCode, {
        mutationType: 'META_UPDATE',
        metaKey: 'key',
        metaValue: newKey,
      });
      nextCode = topologicalMutator.applyMixerMutationToSource(nextCode, {
        mutationType: 'META_UPDATE',
        metaKey: 'scale',
        metaValue: newScale,
      });
      if (nextCode !== curCode) {
        const prevCode = curCode;
        commandManager.executeCommand({
          execute: () => {
            sourceCodeRef.current = nextCode;
            setSourceCode(nextCode);
          },
          undo: () => {
            sourceCodeRef.current = prevCode;
            setSourceCode(prevCode);
          },
        });
      }
    },
    [topologicalMutator, commandManager]
  );

  const handlePredownloadScore = useCallback(async () => {
    try {
      studioAudio.unlockAudioContext();
      setPredownloadState({ status: 'downloading', percent: 0, label: 'Starting...' });
      const compiledScore = flushPendingCompile();
      await studioAudio.predownloadAndCacheScore(compiledScore, (prog) => {
        setPredownloadState({
          status: prog.done ? 'ready' : 'downloading',
          percent: prog.percent,
          label: prog.label,
        });
      });
      setPredownloadState({ status: 'ready', percent: 100, label: 'Cached Offline' });
    } catch {
      setPredownloadState({ status: 'error', label: 'Retry Cache' });
    }
  }, [studioAudio, flushPendingCompile]);

  const handleExportWav = useCallback(async () => {
    try {
      const compiledScore = flushPendingCompile();
      const wavBlob = await studioAudio.exportWavBlob(compiledScore);
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(scoreMetaRef.current.title || 'tenuto_score').toLowerCase().replace(/\s+/g, '_')}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('WAV Export failed:', e);
    }
  }, [studioAudio, flushPendingCompile]);

  const handleExportScd = useCallback(() => {
    try {
      const compiledScore = flushPendingCompile();
      const scdSource = SuperColliderEngine.exportSuperColliderScd(compiledScore);
      const scdBlob = new Blob([scdSource], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(scdBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(scoreMetaRef.current.title || 'tenuto_score').toLowerCase().replace(/\s+/g, '_')}.scd`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('SuperCollider .scd Export failed:', e);
    }
  }, [flushPendingCompile]);

  const handleExportStrudel = useCallback(() => {
    try {
      const compiledScore = flushPendingCompile();
      const strudelCode = StrudelAndMusicXmlExporter.compileScoreToStrudel(compiledScore);
      const blob = new Blob([strudelCode], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(scoreMetaRef.current.title || 'tenuto_score').toLowerCase().replace(/\s+/g, '_')}.strudel`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('Strudel .strudel Export failed:', e);
    }
  }, [flushPendingCompile]);

  const handleExportMusicXml = useCallback(() => {
    try {
      const compiledScore = flushPendingCompile();
      const xmlCode = StrudelAndMusicXmlExporter.compileScoreToMusicXml(compiledScore);
      const blob = new Blob([xmlCode], { type: 'application/vnd.recordare.musicxml+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(scoreMetaRef.current.title || 'tenuto_score').toLowerCase().replace(/\s+/g, '_')}.musicxml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('MusicXML .musicxml Export failed:', e);
    }
  }, [flushPendingCompile]);

  const handleUpdateAST = useCallback(
    (newStatePayload: any) => {
      editBatchRef.current = null;
      const curAst = astStateRef.current;
      const prevState = { ...curAst };
      const nextState = { ...curAst, ...newStatePayload };
      const prevCode = sourceCodeRef.current;
      const nextCode =
        newStatePayload && newStatePayload.mutationType
          ? topologicalMutator.applyMixerMutationToSource(prevCode, newStatePayload)
          : prevCode;

      if (newStatePayload?.mutationType === 'VOLUME_UPDATE' && newStatePayload.trackId) {
        studioAudio.setTrackVolume(newStatePayload.trackId, Number(newStatePayload.value));
      } else if (newStatePayload?.mutationType === 'PAN_UPDATE' && newStatePayload.trackId) {
        studioAudio.setTrackPan(newStatePayload.trackId, Number(newStatePayload.value));
      } else if (
        newStatePayload?.mutationType === 'SEND_UPDATE' &&
        newStatePayload.trackId &&
        newStatePayload.sendId
      ) {
        const lvl = Number(newStatePayload.sendLevel ?? 0);
        const mode = newStatePayload.sendMode || 'post';
        try {
          studioAudio.setTrackSend(newStatePayload.trackId, newStatePayload.sendId, lvl, mode);
        } catch {
          // Ignore circular send route
        }
        nextState.tracks = curAst.tracks.map((t) =>
          t.id === newStatePayload.trackId
            ? {
                ...t,
                sends: { ...(t.sends || {}), [newStatePayload.sendId]: lvl },
                sendModes: { ...(t.sendModes || {}), [newStatePayload.sendId]: mode },
              }
            : t
        );
      } else if (newStatePayload?.mutationType === 'GROUP_VOLUME_UPDATE' && newStatePayload.groupId) {
        studioAudio.setGroupVolume(newStatePayload.groupId, Number(newStatePayload.value));
      } else if (
        newStatePayload?.mutationType === 'META_SIDECHAIN_TAP_UPDATE' &&
        newStatePayload.tapMode
      ) {
        studioAudio.setSidechainTapMode(newStatePayload.tapMode);
      } else if (newStatePayload?.mutationType === 'META_UPDATE') {
        if (newStatePayload.metaKey === 'seating') {
          const norm = normalizeSeatingPreset(String(newStatePayload.metaValue ?? ''));
          setSeatingPreset(norm);
          studioAudio.setOrchestralSeating(norm);
        } else if (newStatePayload.metaKey === 'soundfont_tier') {
          const norm = normalizeOrchestralTier(String(newStatePayload.metaValue ?? ''));
          setSoundFontTier(norm);
          studioAudio.setOrchestralTier(norm);
        }
      }

      commandManager.executeCommand({
        execute: () => {
          setAstState(nextState);
          if (nextCode !== prevCode) {
            sourceCodeRef.current = nextCode;
            setSourceCode(nextCode);
          }
        },
        undo: () => {
          setAstState(prevState);
          if (nextCode !== prevCode) {
            sourceCodeRef.current = prevCode;
            setSourceCode(prevCode);
          }
        },
      });
    },
    [topologicalMutator, studioAudio, commandManager]
  );

  const handleToggleBottomDock = useCallback((tab: 'mixer' | 'devices' | 'inspector') => {
    setActiveBottomDock((prev) => (prev === tab ? null : tab));
  }, []);

  const handleLaunchClip = useCallback(
    async (clip: any) => {
      studioAudio.unlockAudioContext();
      setSelectedClipId(clip.id);
      setActiveClipsByTrack((prev) => ({ ...prev, [clip.trackId]: clip.id }));
      setIsPlaying(true);
      try {
        const compiledScore = flushPendingCompile();
        await studioAudio.launchClip(compiledScore, clip.id, clip.trackId, clip.events || []);
      } catch {
        // Ignore WebAudio absence in headless JSDOM tests
      }
    },
    [studioAudio, flushPendingCompile]
  );

  const handleLaunchScene = useCallback(
    async (sceneIndex: number, clipsInScene: any[], sceneTempo?: number) => {
      studioAudio.unlockAudioContext();
      const nextMap: Record<string, string> = {};
      const combinedEvents: any[] = [];
      for (const c of clipsInScene) {
        nextMap[c.trackId] = c.id;
        if (c.events) combinedEvents.push(...c.events);
      }
      setActiveClipsByTrack(nextMap);
      setIsPlaying(true);
      try {
        const compiledScore = flushPendingCompile();
        await studioAudio.launchScene(
          compiledScore,
          sceneIndex,
          combinedEvents,
          nextMap,
          sceneTempo
        );
      } catch {
        // Ignore WebAudio absence in headless JSDOM tests
      }
    },
    [studioAudio, flushPendingCompile]
  );

  const handleStopTrackClip = useCallback(
    (trackId: string) => {
      studioAudio.stopTrackClip(trackId);
      setActiveClipsByTrack((prev) => {
        const next = { ...prev };
        delete next[trackId];
        if (Object.keys(next).length === 0) {
          setIsPlaying(false);
        }
        return next;
      });
    },
    [studioAudio]
  );

  const handleStopAllClips = useCallback(() => {
    studioAudio.stop();
    playheadBus.reset(compiledScoreRef.current?.meta?.tempo);
    setActiveClipsByTrack({});
    setIsPlaying(false);
  }, [studioAudio, playheadBus]);

  const handleQuantizeLaunchChange = useCallback(
    (quantize: string) => {
      handleUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'quantize_launch',
        metaValue: quantize,
      });
    },
    [handleUpdateAST]
  );

  const handleCodeEdit = useCallback(
    (nextCode: string) => {
      const prevCode = sourceCodeRef.current;
      sourceCodeRef.current = nextCode;
      const isTestEnv = studioAudio.soundfontLoader.isTestEnvironment();

      if (!isTestEnv && prevCode.length > SYNC_COMPILE_MAX_CHARS) {
        const now = Date.now();
        const batch = editBatchRef.current;
        if (
          batch &&
          now - batch.lastAt < UNDO_BATCH_WINDOW_MS &&
          Math.abs(nextCode.length - batch.latestCode.length) < UNDO_BATCH_MAX_DELTA_CHARS
        ) {
          batch.latestCode = nextCode;
          batch.lastAt = now;
          setSourceCode(nextCode);
          return;
        }
        const newBatch = {
          startedAt: now,
          lastAt: now,
          latestCode: nextCode,
          prevCode,
        };
        editBatchRef.current = newBatch;
        commandManager.executeCommand({
          execute: () => {
            sourceCodeRef.current = newBatch.latestCode;
            setSourceCode(newBatch.latestCode);
          },
          undo: () => {
            sourceCodeRef.current = newBatch.prevCode;
            setSourceCode(newBatch.prevCode);
          },
        });
        return;
      }

      editBatchRef.current = null;
      commandManager.executeCommand({
        execute: () => {
          sourceCodeRef.current = nextCode;
          setSourceCode(nextCode);
        },
        undo: () => {
          sourceCodeRef.current = prevCode;
          setSourceCode(prevCode);
        },
      });
    },
    [studioAudio, commandManager]
  );

  const handleSelectPreset = useCallback(
    (presetCode: string) => {
      editBatchRef.current = null;
      handleCodeEdit(presetCode);
    },
    [handleCodeEdit]
  );

  const handleCreateClipInSlot = useCallback(
    (trackId: string, sceneIndex: number) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      const newClipId = `${trackId}_s${sceneIndex}`;
      const snippet = `\n  clip ${newClipId} "${trackId.toUpperCase()} Scene ${sceneIndex}" track=${trackId} scene=${sceneIndex} bars=1 {\n    c4:4 e4:4 g4:2\n  }\n`;
      const lastBraceIdx = curCode.lastIndexOf('}');
      const nextCode =
        lastBraceIdx !== -1
          ? curCode.slice(0, lastBraceIdx) + snippet + curCode.slice(lastBraceIdx)
          : `${curCode}\n${snippet}`;
      handleCodeEdit(nextCode);
    },
    [handleCodeEdit]
  );

  const handleToggleTrackMute = useCallback(
    (trackId: string) => {
      studioAudio.toggleTrackMute(trackId);
      setMutedTracks(studioAudio.getMutedTracks());
    },
    [studioAudio]
  );

  const handleToggleTrackSolo = useCallback(
    (trackId: string) => {
      studioAudio.toggleTrackSolo(trackId);
      setSoloedTracks(studioAudio.getSoloedTracks());
    },
    [studioAudio]
  );

  const handleToggleTrackArm = useCallback(
    (trackId: string) => {
      studioAudio.toggleTrackArm(trackId);
      setArmedTracks(studioAudio.getArmedTracks());
    },
    [studioAudio]
  );

  const handleToggleGroupMute = useCallback(
    (groupId: string) => {
      studioAudio.toggleGroupMute(groupId);
      setMutedGroups(studioAudio.getMutedGroups());
    },
    [studioAudio]
  );

  const handleToggleGroupSolo = useCallback(
    (groupId: string) => {
      studioAudio.toggleGroupSolo(groupId);
      setSoloedGroups(studioAudio.getSoloedGroups());
    },
    [studioAudio]
  );

  const handleSeekToMeasure = useCallback(
    async (measureNumber: number) => {
      playheadBus.seek(Math.max(0, (measureNumber - 1) * 4));
      if (isPlayingRef.current) {
        studioAudio.unlockAudioContext();
        try {
          const compiledScore = flushPendingCompile();
          await studioAudio.seekToMeasure(compiledScore, measureNumber, loopEndMeasureRef.current);
        } catch {
          // Ignore WebAudio absence in headless JSDOM tests
        }
      }
    },
    [playheadBus, studioAudio, flushPendingCompile]
  );

  const handleLoopRangeChange = useCallback(
    (startM: number | null, endM: number | null) => {
      setLoopStartMeasure(startM);
      setLoopEndMeasure(endM);
      studioAudio.setArrangementLoopRange(startM, endM);
      if (startM !== null && endM !== null) {
        setIsLooping(true);
        studioAudio.setLoop(true);
      }
    },
    [studioAudio]
  );

  const handleAddLocator = useCallback(
    (name: string, measureNumber: number) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      const snippet = `\n  locator "${name}" at measure ${measureNumber}\n`;
      const firstMeasureIdx = curCode.search(/\bmeasure\s+\d+/i);
      const nextCode =
        firstMeasureIdx !== -1
          ? curCode.slice(0, firstMeasureIdx) + snippet + '  ' + curCode.slice(firstMeasureIdx)
          : `${curCode}\n${snippet}`;
      handleCodeEdit(nextCode);
    },
    [handleCodeEdit]
  );

  const handleToggleMetronome = useCallback(() => {
    const next = !isMetronomeEnabledRef.current;
    setIsMetronomeEnabled(next);
    studioAudio.setMetronomeEnabled(next);
  }, [studioAudio]);

  const handleCountInBarsChange = useCallback(
    (bars: number) => {
      setCountInBars(bars);
      studioAudio.setCountInBars(bars);
    },
    [studioAudio]
  );

  const handleTapTempo = useCallback(() => {
    const detectedBpm = metronomeCapture.registerTap(Date.now());
    if (detectedBpm !== null) {
      setScoreMeta((prev) => ({ ...prev, tempo: detectedBpm }));
      handleUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'tempo',
        metaValue: detectedBpm,
      });
    }
  }, [metronomeCapture, handleUpdateAST]);

  const handleCaptureMidi = useCallback(() => {
    editBatchRef.current = null;
    const curScore = compiledScoreRef.current;
    const curCode = sourceCodeRef.current;
    const firstTrackId = curScore?.defs?.[0]?.id || 'pno';
    const existingMeasures = (curScore?.events || []).reduce(
      (maxM: number, ev: any) => Math.max(maxM, ev.measureNumber || 1),
      0
    );
    const nextMeasureNum = existingMeasures + 1;
    const captured = metronomeCapture.flushCapturedNotesToTenutoMeasure(
      scoreMetaRef.current.tempo || 120,
      firstTrackId,
      nextMeasureNum
    );
    if (!captured) return;

    if (/\btenuto\b/i.test(curCode) || /\bmeasure\s+\d+/i.test(curCode)) {
      const lastBraceIdx = curCode.lastIndexOf('}');
      const nextCode =
        lastBraceIdx !== -1
          ? `${curCode.slice(0, lastBraceIdx)}\n${captured.measureCode}\n}`
          : `${curCode}\n${captured.measureCode}`;
      handleCodeEdit(nextCode);
    } else {
      const nextCode = `${curCode.trim()} ${captured.tokens.join(' ')}`;
      handleCodeEdit(nextCode);
    }
  }, [metronomeCapture, handleCodeEdit]);

  const handlePasteTenFromClipboard = useCallback(async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        const clipText = await navigator.clipboard.readText();
        if (clipText && clipText.trim().length > 0) {
          editBatchRef.current = null;
          handleCodeEdit(clipText);
          setIsCodeVisible(true);
        }
      }
    } catch {
      // Browser requires explicit user gesture or native long-press inside textarea
    }
  }, [handleCodeEdit]);

  const handleCanvasMutation = useCallback(
    (eventData: any, deltaX: number, semitoneDelta: number = 0, zScale: number = 100) => {
      if (!eventData || !eventData.rawToken) return;
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      try {
        const preferFlats = ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb'].includes(
          scoreMetaRef.current.key || ''
        );

        if (eventData.isBeatWideMutation && semitoneDelta !== 0) {
          const beatWhole =
            typeof eventData.beatStartWhole === 'number'
              ? eventData.beatStartWhole
              : eventData.startTime
                ? eventData.startTime.numerator /
                  Math.max(1, eventData.startTime.denominator)
                : 0;
          const nextCode = topologicalMutator.transposeBeatEventsInSource(
            curCode,
            compiledEventsRef.current,
            beatWhole,
            semitoneDelta,
            preferFlats
          );
          if (nextCode === curCode) return;
          const prevCode = curCode;
          const cmd = new ASTCommand(nextCode);
          cmd.execute = () => {
            sourceCodeRef.current = nextCode;
            setSourceCode(nextCode);
          };
          cmd.undo = () => {
            sourceCodeRef.current = prevCode;
            setSourceCode(prevCode);
          };
          commandManager.executeCommand(cmd);
          return;
        }

        let mutatedToken = eventData.rawToken;
        if (deltaX !== 0) {
          mutatedToken = topologicalMutator.resizeDuration(
            mutatedToken,
            deltaX,
            zScale,
            eventData.duration
          );
        }
        if (semitoneDelta !== 0) {
          mutatedToken = topologicalMutator.transposePitch(
            mutatedToken,
            semitoneDelta,
            preferFlats,
            eventData.pitch?.midi
          );
        }
        if (mutatedToken === eventData.rawToken) return;

        const nextCode = topologicalMutator.replaceEventInSource(
          curCode,
          eventData,
          mutatedToken
        );
        const prevCode = curCode;
        const cmd = new ASTCommand(nextCode);
        cmd.execute = () => {
          sourceCodeRef.current = nextCode;
          setSourceCode(nextCode);
        };
        cmd.undo = () => {
          sourceCodeRef.current = prevCode;
          setSourceCode(prevCode);
        };
        commandManager.executeCommand(cmd);
      } catch {
        // Ignore invalid resize or transpose bounds
      }
    },
    [topologicalMutator, commandManager]
  );

  const handleInspectorUpdate = useCallback(
    (updates: any) => {
      const curSelection = activeSelectionRef.current;
      if (!curSelection || !curSelection.rawToken) return;
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      try {
        let mutatedToken = curSelection.rawToken;
        if (typeof updates.transposeSemitones === 'number' && updates.transposeSemitones !== 0) {
          mutatedToken = topologicalMutator.transposePitch(
            mutatedToken,
            updates.transposeSemitones
          );
        } else {
          mutatedToken = topologicalMutator.mutateTokenModifiers(mutatedToken, {
            duration: updates.duration,
            velocity: updates.velocity,
            pan: updates.pan,
            chance: updates.chance,
            articulation: updates.articulation,
            mute: updates.mute,
            bowTechnique: updates.bowTechnique,
            dynamicAccent: updates.dynamicAccent,
            vibratoMode: updates.vibratoMode,
            niente: updates.niente,
            flutterTongue: updates.flutterTongue,
            harmonics: updates.harmonics,
            portamento: updates.portamento,
            detune: updates.detune,
            lyric: updates.lyric,
            swell: updates.swell,
            ornament: updates.ornament as any,
            pullMs: updates.pullMs,
          });
        }
        const nextCode = topologicalMutator.replaceEventInSource(curCode, curSelection, mutatedToken);
        const prevCode = curCode;
        const nextSelection = {
          ...curSelection,
          ...updates,
          rawToken: mutatedToken,
          sourceEndOffset:
            typeof curSelection.sourceStartOffset === 'number'
              ? curSelection.sourceStartOffset + mutatedToken.length
              : undefined,
        };
        const prevSelection = { ...curSelection };

        commandManager.executeCommand({
          execute: () => {
            sourceCodeRef.current = nextCode;
            setSourceCode(nextCode);
            setActiveSelection(nextSelection);
          },
          undo: () => {
            sourceCodeRef.current = prevCode;
            setSourceCode(prevCode);
            setActiveSelection(prevSelection);
          },
        });
      } catch {
        // Ignore invalid inspector token updates
      }
    },
    [topologicalMutator, commandManager]
  );

  const handleCommitAutomation = useCallback(
    (
      trackId: string,
      measureNumber: number,
      param: string,
      values: number[],
      curve: string
    ) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      const nextCode = topologicalMutator.upsertTrackAutomationInSource(
        curCode,
        trackId,
        measureNumber,
        param,
        values,
        curve
      );
      if (nextCode !== curCode) {
        handleCodeEdit(nextCode);
      }
    },
    [topologicalMutator, handleCodeEdit]
  );

  const handleApplyMidiTransform = useCallback(
    (transform: MidiTransformType, targetTrackId?: string | null) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      const nextCode = MidiTransformAndGeneratorEngine.applyTransformToSource(
        curCode,
        transform,
        targetTrackId
      );
      if (nextCode !== curCode) {
        handleCodeEdit(nextCode);
      }
    },
    [handleCodeEdit]
  );

  const handleGenerateMidiPattern = useCallback(
    (generator: MidiGeneratorType, targetTrackId?: string | null) => {
      editBatchRef.current = null;
      const curCode = sourceCodeRef.current;
      const curScore = compiledScoreRef.current;
      const activeTrack = targetTrackId || curScore?.defs?.[0]?.id || 'pno';
      const trackDef = (curScore?.defs || []).find((d: any) => d.id === activeTrack);
      const isGrid = trackDef?.style === 'grid';
      const nextCode = MidiTransformAndGeneratorEngine.injectGeneratedPatternIntoSource(
        curCode,
        generator,
        activeTrack,
        scoreMetaRef.current.key || 'C',
        scoreMetaRef.current.scale || 'minor',
        isGrid
      );
      if (nextCode !== curCode) {
        handleCodeEdit(nextCode);
      }
    },
    [handleCodeEdit]
  );

  // Orchestral DeviceChainDock callbacks
  const handleSoundFontTierChange = useCallback(
    (choice: DeviceSoundFontTierChoice) => {
      const canonical = toCanonicalOrchestralTier(choice);
      setSoundFontTier(canonical);
      studioAudio.setOrchestralTier(canonical);
      handleUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'soundfont_tier',
        metaValue: canonical,
      });
    },
    [studioAudio, handleUpdateAST]
  );

  const handleSeatingPresetChange = useCallback(
    (preset: DeviceSeatingToggleValue) => {
      const norm = normalizeSeatingPreset(preset);
      setSeatingPreset(norm);
      studioAudio.setOrchestralSeating(norm);
      handleUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'seating',
        metaValue: norm,
      });
    },
    [studioAudio, handleUpdateAST]
  );

  const handleUploadSoundFont = useCallback(
    async (file: File) => {
      setIsUploadingSoundFont(true);
      setSoundFontUploadError(null);
      try {
        const buf = await file.arrayBuffer();
        const info = await studioAudio.loadUserSoundFontBuffer(buf, file.name);
        if (!loadedSoundBankRef.current) {
          const scoreMetaTier = compiledScoreRef.current?.meta?.soundfontTier;
          preUploadSoundFontTierRef.current = scoreMetaTier
            ? toDeviceTierChoice(scoreMetaTier)
            : soundFontTierRef.current !== 'spessasynth'
              ? soundFontTierRef.current
              : 'auto';
        }
        setLoadedSoundBank({
          id: info.id,
          name: info.name,
          format: info.format,
          byteLength: info.byteLength,
          presetCount: info.presets?.length ?? 0,
          source: 'file',
        });
        handleSoundFontTierChange('spessasynth');
      } catch (err) {
        setSoundFontUploadError(
          err instanceof Error ? err.message : 'Invalid SoundFont file'
        );
      } finally {
        setIsUploadingSoundFont(false);
      }
    },
    [studioAudio, handleSoundFontTierChange]
  );

  const handleClearSoundFont = useCallback(() => {
    studioAudio.clearUserSoundFont();
    setLoadedSoundBank(null);
    setSoundFontUploadError(null);
    const preUploadTier = preUploadSoundFontTierRef.current;
    preUploadSoundFontTierRef.current = null;
    const scoreMetaTier = compiledScoreRef.current?.meta?.soundfontTier;
    if (
      soundFontTierRef.current === 'spessasynth' ||
      (scoreMetaTier && toDeviceTierChoice(scoreMetaTier) === 'spessasynth')
    ) {
      const scoreFallback =
        scoreMetaTier && toDeviceTierChoice(scoreMetaTier) !== 'spessasynth'
          ? toDeviceTierChoice(scoreMetaTier)
          : null;
      const revertedTier: DeviceSoundFontTierChoice =
        preUploadTier && preUploadTier !== 'spessasynth'
          ? preUploadTier
          : scoreFallback ?? 'auto';
      handleSoundFontTierChange(revertedTier);
    }
  }, [studioAudio, handleSoundFontTierChange]);

  const getOrchestralTelemetry = useCallback((): OrchestralTelemetrySnapshot => {
    return studioAudio.getOrchestralTelemetry();
  }, [studioAudio]);

  // Stable UI callbacks for Transport/Session/Arrangement/Inspector/Mixer
  const handleMainViewChange = useCallback((view: MainStudioView) => {
    setActiveMainView(view);
    setMobileFocusPane('visual');
  }, []);

  const handleToggleCodeVisible = useCallback(() => {
    setIsCodeVisible((prev) => {
      const next = !prev;
      if (next && mobileFocusPaneRef.current === 'visual') {
        setMobileFocusPane('code');
      }
      return next;
    });
  }, []);

  const handleToggleIphonePortraitStable = useCallback(() => {
    const next = !isIphonePortraitRef.current;
    handleSetIphonePortrait(next);
    if (
      next &&
      activeMainViewRef.current !== 'tab_flow' &&
      activeMainViewRef.current !== 'piano_roll'
    ) {
      setActiveMainView('tab_flow');
    }
  }, []);

  const handleSelectClip = useCallback((clip: any) => {
    setSelectedClipId(clip.id);
  }, []);

  const handleOpenTrackInPianoRoll = useCallback(() => {
    setActiveMainView('piano_roll');
  }, []);

  const handleUpdateScoreMeta = useCallback(
    (key: string, val: string | number | boolean) => {
      handleUpdateAST({ mutationType: 'META_UPDATE', metaKey: key, metaValue: val });
    },
    [handleUpdateAST]
  );

  const handleInspectTrackDevices = useCallback((trackId: string) => {
    setDeviceDockTrackId(trackId);
    setActiveBottomDock('devices');
  }, []);

  // Base Mixer AST state (no playheadBeat — meter polling lives inside <PlayheadBoundMixer />)
  const baseMixerAstState = useMemo<ASTState>(() => {
    return {
      ...astState,
      tracks: astState.tracks.map((t) => ({
        ...t,
        muted: mutedTracks.includes(t.id),
        soloed: soloedTracks.includes(t.id),
        armed: armedTracks.includes(t.id),
      })),
      groups: (compiledScoreState?.groups || []).map((g: any) => ({
        id: g.id,
        name: g.name,
        trackIds: g.trackIds || [],
        volume: g.volume ?? 100,
        fx: g.fx || [],
        muted: mutedGroups.includes(g.id),
        soloed: soloedGroups.includes(g.id),
      })),
      meta: {
        ...astState.meta,
        sidechainTap: compiledScoreState?.meta?.sidechainTap || studioAudio.getSidechainTapMode(),
      },
    };
  }, [
    astState,
    compiledScoreState,
    mutedTracks,
    soloedTracks,
    armedTracks,
    mutedGroups,
    soloedGroups,
    studioAudio,
  ]);

  return (
    <div
      ref={viewportShellRef}
      data-testid="tenuto-app-viewport-shell"
      data-viewport-mode={isIphonePortrait ? 'iphone-15-pro-portrait' : 'desktop-landscape'}
      data-fullscreen-active={isAppFullscreen || isFullscreen ? 'true' : 'false'}
      data-logical-resolution={
        isIphonePortrait
          ? `${IPHONE_15_PRO_VIEWPORT.logicalWidthPx}x${IPHONE_15_PRO_VIEWPORT.logicalHeightPx}`
          : '100vwx100vh'
      }
      data-native-resolution={
        isIphonePortrait
          ? `${IPHONE_15_PRO_VIEWPORT.physicalWidthPx}x${IPHONE_15_PRO_VIEWPORT.physicalHeightPx}`
          : 'desktop'
      }
      className={
        isIphonePortrait
          ? 'min-h-screen w-screen bg-black text-slate-100 flex items-center justify-center p-2 font-sans overflow-auto'
          : 'h-screen w-screen bg-slate-950 text-slate-100 flex flex-col font-sans overflow-hidden'
      }
    >
      <div
        data-testid="tenuto-viewport-frame"
        style={
          isIphonePortrait
            ? {
                width: `${IPHONE_15_PRO_VIEWPORT.logicalWidthPx}px`,
                height: `${IPHONE_15_PRO_VIEWPORT.logicalHeightPx}px`,
                maxWidth: `${IPHONE_15_PRO_VIEWPORT.logicalWidthPx}px`,
                maxHeight: isAppFullscreen ? '96vh' : `${IPHONE_15_PRO_VIEWPORT.logicalHeightPx}px`,
                aspectRatio: '393 / 852',
                transform: 'translateZ(0)',
              }
            : undefined
        }
        className={
          isIphonePortrait
            ? 'bg-slate-950 text-slate-100 flex flex-col overflow-hidden rounded-[44px] border-[6px] border-slate-700/90 shadow-2xl relative shrink-0'
            : 'h-full w-full flex flex-col overflow-hidden'
        }
      >
        <div
          data-testid="app-top-bar-hover-zone"
          onMouseEnter={revealTopBar}
          onMouseMove={revealTopBar}
          className={`absolute top-0 left-0 right-0 h-8 z-[90] ${
            isTopBarHidden ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        />

        {isIphonePortrait && (
          <div
            data-testid="iphone15pro-dynamic-island-bar"
            className="sr-only"
          />
        )}

        {isImmersiveStage && (
          <div
            data-testid="floating-stage-controls"
            data-topbar-hidden={isTopBarHidden ? 'true' : 'false'}
            onMouseEnter={revealTopBar}
            onMouseMove={revealTopBar}
            className={`${
              isTopBarHidden
                ? 'max-h-0 opacity-0 -translate-y-4 pointer-events-none border-0 py-0'
                : 'h-10 min-h-[40px] max-h-[40px] opacity-100 translate-y-0 pointer-events-auto border-b border-white/15'
            } w-full z-[100] flex items-center justify-between gap-1.5 bg-zinc-950/95 px-2.5 shrink-0 select-none overflow-hidden transition-all duration-200`}
          >
            <button
              type="button"
              data-testid="stage-transport-toggle-btn"
              aria-label={isPlaying ? 'Stop Audio' : 'Start Audio'}
              onClick={handleTogglePlay}
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors shrink-0 whitespace-nowrap ${
                isPlaying
                  ? 'bg-red-500 text-white'
                  : 'bg-emerald-500 text-black hover:bg-emerald-400'
              }`}
            >
              {isPlaying ? '■ Stop' : '▶ Start'}
            </button>

            <button
              type="button"
              data-testid="stage-view-switch-btn"
              aria-label="Switch Between Guitar Tab and Piano Roll"
              onClick={() =>
                setActiveMainView((prev) => (prev === 'tab_flow' ? 'piano_roll' : 'tab_flow'))
              }
              className="px-2.5 py-1 rounded-full text-[11px] font-mono bg-zinc-800 hover:bg-zinc-700 text-amber-200 border border-amber-400/30 cursor-pointer shrink-0 whitespace-nowrap"
            >
              {activeMainView === 'tab_flow' ? 'View: Guitar Tab' : 'View: Scroll Roll'}
            </button>

            <button
              type="button"
              data-testid="stage-paste-ten-btn"
              aria-label="Paste Tenuto Score from Clipboard"
              onClick={handlePasteTenFromClipboard}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-400 text-black hover:bg-amber-300 cursor-pointer shadow-xs shrink-0 whitespace-nowrap"
              title="Paste .ten code from clipboard"
            >
              📋 Paste .ten
            </button>

            <button
              type="button"
              data-testid="stage-predownload-btn"
              aria-label="Pre-Download Score Offline"
              onClick={handlePredownloadScore}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-500 text-black hover:bg-sky-400 cursor-pointer shadow-xs shrink-0 whitespace-nowrap"
              title="Pre-download SoundFont banks and pre-bake synth voices for offline playback"
            >
              {predownloadState.status === 'ready'
                ? '✓ Cached'
                : predownloadState.status === 'downloading'
                  ? `⏳ ${predownloadState.percent ?? 0}%`
                  : '⬇ Cache'}
            </button>

            {isIphonePortrait && (
              <button
                type="button"
                data-testid="undo-rotation-btn"
                aria-label="Undo iPhone Rotation"
                onClick={handleUndoRotation}
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-cyan-400 text-black hover:bg-cyan-300 cursor-pointer shadow-xs shrink-0 whitespace-nowrap"
                title="Undo vertical iPhone rotation and return to desktop view (Esc)"
              >
                ↺ Undo Rotation
              </button>
            )}

            <button
              type="button"
              data-testid="exit-fullscreen-btn"
              aria-label="Exit Fullscreen and Portrait Mode"
              onClick={handleExitAllImmersive}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-600 text-white hover:bg-rose-500 cursor-pointer shadow-xs shrink-0 whitespace-nowrap"
              title="Exit Fullscreen / Portrait Mode (Press Esc)"
            >
              ✕ Exit (Esc)
            </button>
          </div>
        )}

        <div
          ref={workspaceRootRef}
          data-testid="studio-workspace-root"
          className={`${
            isFullscreen ? 'tenuto-fullscreen-active' : ''
          } flex-1 w-full max-w-[100vw] bg-slate-950 text-slate-100 overflow-hidden flex flex-col min-h-0`}
        >
          {/* Top Bar: Transport Controls & Demo Selector (Collapsed in Immersive Mode; Locked in Desktop Mode to prevent layout bounce) */}
          <div
            data-testid="app-top-header"
            data-topbar-hidden={isTopBarHidden ? 'true' : 'false'}
            onMouseEnter={revealTopBar}
            onMouseMove={revealTopBar}
            className={isImmersiveStage ? 'sr-only' : 'shrink-0'}
          >
            <PlayheadBoundTransport
              playheadBus={playheadBus}
              idleRefreshRateHz={displayRefreshTelemetry.snappedHz}
              studioAudio={studioAudio}
              isPlaying={isPlaying}
              onTogglePlay={handleTogglePlay}
              onStop={handleStop}
              isLooping={isLooping}
              onToggleLoop={handleToggleLoop}
              tempo={scoreMeta.tempo}
              timeSignature={scoreMeta.time}
              title={scoreMeta.title}
              rootKey={scoreMeta.key}
              scaleName={scoreMeta.scale}
              onKeyScaleChange={handleKeyScaleChange}
              onSelectPreset={handleSelectPreset}
              onPredownloadScore={handlePredownloadScore}
              predownloadState={predownloadState}
              onExportWav={handleExportWav}
              onExportScd={handleExportScd}
              onExportStrudel={handleExportStrudel}
              onExportMusicXml={handleExportMusicXml}
              masterVolume={masterVolume}
              onMasterVolumeChange={handleMasterVolumeChange}
              activeMainView={activeMainView}
              onMainViewChange={handleMainViewChange}
              activeBottomDock={activeBottomDock}
              onToggleBottomDock={handleToggleBottomDock}
              isCodeVisible={isCodeVisible}
              onToggleCodeVisible={handleToggleCodeVisible}
              isMetronomeEnabled={isMetronomeEnabled}
              onToggleMetronome={handleToggleMetronome}
              countInBars={countInBars}
              onCountInBarsChange={handleCountInBarsChange}
              onTapTempo={handleTapTempo}
              onCaptureMidi={handleCaptureMidi}
              isFullscreen={isFullscreen}
              onToggleFullscreen={handleToggleFullscreen}
              isIphonePortrait={isIphonePortrait}
              onToggleIphonePortrait={handleToggleIphonePortraitStable}
            />
          </div>

          {/* Main Split Workspace (100% Dedicated Stage in Portrait/Fullscreen Mode, Responsive Grid in Desktop Mode) */}
          <main
            data-testid="tenuto-main-workspace"
            className={`flex-1 ${
              isImmersiveStage
                ? 'flex flex-col'
                : `grid ${isCodeVisible ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`
            } min-h-0 overflow-hidden`}
          >
            {/* Left Side: Tenuto Code Editor */}
            <section
              data-testid="code-editor-pane"
              className={`${
                isImmersiveStage ? 'sr-only' : isCodeVisible ? 'flex' : 'hidden'
              } ${
                !isImmersiveStage && mobileFocusPane === 'visual' ? 'max-md:hidden' : ''
              } h-full w-full border-r border-slate-800 bg-[#0B0F19] flex-col min-h-0 overflow-hidden`}
            >
          <div className="h-8 bg-slate-900 border-b border-slate-800 px-4 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] uppercase font-semibold tracking-wider text-slate-400">
                Tenuto Source Code (.ten)
              </span>
              <span
                data-testid="code-memory-status"
                className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                  memoryStatus === 'saving'
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                }`}
                title="Debounced LocalStorage Code Memory (500ms)"
              >
                {memoryStatus === 'saving' ? '● Saving...' : '✓ Saved'}
              </span>
              {isCompilingLargeScore && (
                <span
                  data-testid="large-score-compiling-badge"
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded border bg-sky-500/15 border-sky-500/40 text-sky-300"
                >
                  ⟳ Compiling...
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono text-slate-500 hidden sm:inline">
                Single Source of Truth • Tab switches View
              </span>
              <button
                type="button"
                data-testid="paste-ten-code-btn"
                aria-label="Paste Tenuto Code from Clipboard"
                onClick={handlePasteTenFromClipboard}
                className="text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 transition-colors cursor-pointer"
                title="One-tap paste .ten score from clipboard (Mobile & Desktop)"
              >
                📋 Paste .ten
              </button>
              <button
                type="button"
                aria-label="Reset Code Memory"
                onClick={handleResetCodeMemory}
                className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-950 hover:bg-rose-950/50 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300 transition-colors cursor-pointer"
                title="Clear saved code memory and restore default sketch"
              >
                Reset Memory
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-hidden">
            <CodeEditor
              code={sourceCode}
              onChange={handleCodeEdit}
              events={compiledEvents}
              playheadBus={playheadBus}
              isVisible={!isImmersiveStage && isCodeVisible}
              isPlaying={isPlaying}
            />
          </div>
        </section>

        {/* Right Side: Multi-View DAW Viewport (100% Dedicated Stage in Portrait/Fullscreen Mode) */}
        <section
          data-testid="visual-studio-pane"
          className={`${
            !isImmersiveStage && isCodeVisible && mobileFocusPane === 'code'
              ? 'max-md:hidden'
              : 'flex'
          } flex-1 h-full w-full bg-slate-950 flex-col min-h-0 overflow-hidden`}
        >
          <div
            className={
              isImmersiveStage
                ? 'sr-only'
                : 'h-8 bg-slate-900 border-b border-slate-800 px-4 flex items-center justify-between shrink-0'
            }
          >
            <span className="text-[11px] uppercase font-semibold tracking-wider text-slate-400">
              {activeMainView === 'session'
                ? 'Session View (Clip & Scene Matrix)'
                : activeMainView === 'arrangement'
                  ? 'Arrangement View (Timeline & Locators)'
                  : activeMainView === 'tab_flow'
                    ? 'Tab & Voice-Leading Chord Flow'
                    : 'Scrolling Piano Roll View'}
            </span>
            <span className="text-[11px] font-mono text-emerald-400">
              {compiledEvents.length} Notes Compiled
            </span>
          </div>

          <div className="flex-1 relative overflow-hidden">
            {/* Piano Roll View (Always mounted for test compatibility; visible when activeMainView === 'piano_roll') */}
            <div
              className={
                activeMainView === 'piano_roll' ? 'w-full h-full' : 'hidden'
              }
            >
              <WebGPUCanvas
                onSelect={setActiveSelection}
                onMutation={handleCanvasMutation}
                events={compiledEvents}
                playheadBus={playheadBus}
                isActiveView={activeMainView === 'piano_roll'}
                isPlaying={activeMainView === 'piano_roll' ? isPlaying : false}
                rootKey={scoreMeta.key}
                scaleName={scoreMeta.scale}
                automationLanes={compiledScoreState?.automationLanes || EMPTY_AUTOMATION_LANES}
                onCommitAutomation={handleCommitAutomation}
                onApplyMidiTransform={handleApplyMidiTransform}
                onGenerateMidiPattern={handleGenerateMidiPattern}
              />
            </div>

            {activeMainView === 'tab_flow' && (
              <TabChordFlowView
                score={compiledScoreState}
                events={compiledEvents}
                playheadBus={playheadBus}
                isPlaying={isPlaying}
                rootKey={scoreMeta.key}
              />
            )}

            {/* Session View Container */}
            {activeMainView === 'session' && (
              <MemoSessionView
                score={compiledScoreState}
                activeClipsByTrack={activeClipsByTrack}
                selectedClipId={selectedClipId}
                quantizeLaunch={compiledScoreState?.meta?.quantizeLaunch || '1/1'}
                onQuantizeLaunchChange={handleQuantizeLaunchChange}
                onLaunchClip={handleLaunchClip}
                onStopTrackClip={handleStopTrackClip}
                onStopAllClips={handleStopAllClips}
                onLaunchScene={handleLaunchScene}
                onSelectClip={handleSelectClip}
                onCreateClipInSlot={handleCreateClipInSlot}
              />
            )}

            {/* Arrangement View Container */}
            {activeMainView === 'arrangement' && (
              <PlayheadBoundArrangementView
                playheadBus={playheadBus}
                score={compiledScoreState}
                isPlaying={isPlaying}
                mutedTracks={mutedTracks}
                soloedTracks={soloedTracks}
                loopStartMeasure={loopStartMeasure}
                loopEndMeasure={loopEndMeasure}
                onToggleTrackMute={handleToggleTrackMute}
                onToggleTrackSolo={handleToggleTrackSolo}
                onSeekToMeasure={handleSeekToMeasure}
                onLoopRangeChange={handleLoopRangeChange}
                onAddLocator={handleAddLocator}
                onOpenTrackInPianoRoll={handleOpenTrackInPianoRoll}
                onCommitAutomation={handleCommitAutomation}
              />
            )}
          </div>
        </section>
      </main>

      {/* Bottom Studio Dock (sr-only when closed or in Immersive Portrait/Fullscreen Mode) */}
      <div
        data-testid="bottom-studio-dock"
        className={
          activeBottomDock && !isImmersiveStage
            ? 'h-64 md:h-80 w-full bg-slate-900 border-t border-slate-800 flex flex-row overflow-x-auto shrink-0 z-20'
            : 'sr-only'
        }
        aria-hidden={!activeBottomDock || isImmersiveStage}
      >
        <div className="sr-only" data-testid="command-history-panel">
          Command Manager / History
        </div>
        <div className="sr-only" data-testid="engine-status-panel">
          Playback Orchestrator
        </div>
        <div
          className={
            activeBottomDock === 'inspector' ? 'flex w-full h-full' : activeBottomDock ? 'hidden' : ''
          }
        >
          <Inspector
            selection={activeSelection}
            onUpdate={handleInspectorUpdate}
            score={compiledScoreState}
            onSelectEventFromInspector={setActiveSelection}
            onUpdateScoreMeta={handleUpdateScoreMeta}
            isActive={activeBottomDock === 'inspector' && !isImmersiveStage}
          />
        </div>
        <div
          className={
            activeBottomDock === 'devices' ? 'flex w-full h-full' : 'hidden'
          }
        >
          <DeviceChainDock
            score={compiledScoreState}
            selectedTrackId={deviceDockTrackId}
            onSelectTrack={setDeviceDockTrackId}
            onUpdateAST={handleUpdateAST}
            isActive={activeBottomDock === 'devices' && !isImmersiveStage}
            soundFontTier={soundFontTier}
            onSoundFontTierChange={handleSoundFontTierChange}
            seatingPreset={seatingPreset}
            onSeatingPresetChange={handleSeatingPresetChange}
            loadedSoundBank={loadedSoundBank}
            soundFontUploadError={soundFontUploadError}
            isUploadingSoundFont={isUploadingSoundFont}
            onUploadSoundFont={handleUploadSoundFont}
            onClearSoundFont={handleClearSoundFont}
            getOrchestralTelemetry={getOrchestralTelemetry}
          />
        </div>
        <div
          className={
            activeBottomDock === 'mixer'
              ? 'flex w-full h-full'
              : activeBottomDock
                ? 'hidden'
                : ''
          }
        >
          <PlayheadBoundMixer
            baseAstState={baseMixerAstState}
            playheadBus={playheadBus}
            studioAudio={studioAudio}
            compiledScore={compiledScoreState}
            isMeterActive={activeBottomDock === 'mixer' && !isImmersiveStage}
            isPlaying={isPlaying}
            onUpdateAST={handleUpdateAST}
            onToggleMute={handleToggleTrackMute}
            onToggleSolo={handleToggleTrackSolo}
            onToggleArm={handleToggleTrackArm}
            onToggleGroupMute={handleToggleGroupMute}
            onToggleGroupSolo={handleToggleGroupSolo}
            onInspectTrackDevices={handleInspectTrackDevices}
          />
        </div>
      </div>

      {/* Responsive Mobile Bottom Navigation Bar (Collapsed in Immersive Portrait/Fullscreen Mode) */}
      <nav
        data-testid="mobile-bottom-nav"
        aria-label="Mobile Studio Navigation"
        className={
          isImmersiveStage
            ? 'sr-only'
            : 'md:hidden h-11 w-full bg-slate-950 border-t border-slate-800 px-2 flex items-center justify-between gap-1 overflow-x-auto no-scrollbar shrink-0 z-30 select-none'
        }
      >
        <button
          type="button"
          aria-label="Mobile View Code Editor"
          onClick={() => {
            setIsCodeVisible(true);
            setMobileFocusPane('code');
            setActiveBottomDock(null);
          }}
          className={`px-2.5 py-1 rounded text-[11px] font-mono font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
            isCodeVisible && mobileFocusPane === 'code'
              ? 'bg-blue-600 text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Code
        </button>

        {(
          [
            { id: 'piano_roll', label: 'Roll', aria: 'Mobile View Piano Roll' },
            { id: 'tab_flow', label: 'Tab', aria: 'Mobile View Tab Flow' },
            { id: 'session', label: 'Session', aria: 'Mobile View Session' },
            { id: 'arrangement', label: 'Arrange', aria: 'Mobile View Arrangement' },
          ] as const
        ).map((v) => (
          <button
            key={v.id}
            type="button"
            aria-label={v.aria}
            onClick={() => {
              setActiveMainView(v.id);
              setMobileFocusPane('visual');
            }}
            className={`px-2.5 py-1 rounded text-[11px] font-mono font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              mobileFocusPane === 'visual' && activeMainView === v.id
                ? 'bg-emerald-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {v.label}
          </button>
        ))}

        <div className="w-px h-4 bg-slate-800 shrink-0 mx-0.5" />

        {(
          [
            { id: 'mixer', label: 'Mixer', aria: 'Mobile Dock Mixer' },
            { id: 'devices', label: 'FX', aria: 'Mobile Dock Devices' },
            { id: 'inspector', label: 'Inspect', aria: 'Mobile Dock Inspector' },
          ] as const
        ).map((d) => (
          <button
            key={d.id}
            type="button"
            aria-label={d.aria}
            onClick={() => handleToggleBottomDock(d.id)}
            className={`px-2 py-1 rounded text-[11px] font-mono font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              activeBottomDock === d.id
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {d.label}
          </button>
        ))}
      </nav>
        </div>
      </div>
    </div>
  );
}
