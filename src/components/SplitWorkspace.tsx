import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WebGPUCanvas from './WebGPUCanvas';
import Inspector, { SelectionData } from './Inspector';
import Mixer, { ASTState } from './Mixer';
import CodeEditor from './CodeEditor';
import Transport, { BottomDockTab, MainStudioView } from './Transport';
import SessionView from './SessionView';
import ArrangementView from './ArrangementView';
import PublishedSongsModal from './PublishedSongsModal';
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
import { IncrementalCompiler } from '../parser/IncrementalCompiler';
import { CompiledScore, ClipDefinition } from '../parser/DocumentParser';
import { ASTSerializer, AtomicEvent } from '../parser/ASTSerializer';
import { TopologicalMutator } from '../mutator/TopologicalMutator';
import { StudioAudioEngine } from '../audio/StudioAudioEngine';
import { AutomationCurveType } from '../audio/AutomationEngine';
import {
  MidiGeneratorType,
  MidiTransformAndGeneratorEngine,
  MidiTransformType,
} from '../mutator/MidiTransformAndGeneratorEngine';
import { DebouncedCodeMemory } from '../utils/DebouncedCodeMemory';
import { useDisplayRefreshRate } from '../utils/useDisplayRefreshRate';
import { PlayheadBus } from '../utils/IntervalTimeIndex';
import {
  type AudioTierStatus,
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type SeatingPreset,
} from '../audio/orchestra/types';
import { PRESET_SCORES } from '../presets/presetScores';
import { PUBLISHED_SONGS } from '../published/publishedSongs';

export const IPHONE_15_PRO_STORAGE_KEY = 'tenuto_iphone_15_pro_portrait_v1';
export const IPHONE_15_PRO_VIEWPORT = { width: 393, height: 852, nativeWidth: 1179, nativeHeight: 2556 } as const;

const DEFAULT_SCORE = PUBLISHED_SONGS[0]?.code || PRESET_SCORES[0]?.code || '';

export default function SplitWorkspace() {
  const [sourceCode, setSourceCode] = useState<string>(DEFAULT_SCORE);
  const [isSaved, setIsSaved] = useState<boolean>(true);
  const [compiledScore, setCompiledScore] = useState<CompiledScore | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [masterVolume, setMasterVolume] = useState(80);
  const [activeMainView, setActiveMainView] = useState<MainStudioView>('piano_roll');
  const [activeBottomDock, setActiveBottomDock] = useState<BottomDockTab>(null);
  const [isCodeVisible, setIsCodeVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isIphonePortrait, setIsIphonePortrait] = useState(false);
  const [isPublishedModalOpen, setIsPublishedModalOpen] = useState(false);
  const [activeSelection, setActiveSelection] = useState<SelectionData | null>(null);
  const [deviceTrackId, setDeviceTrackId] = useState<string | null>(null);
  const [mutedTracks, setMutedTracks] = useState<string[]>([]);
  const [soloedTracks, setSoloedTracks] = useState<string[]>([]);
  const [armedTracks, setArmedTracks] = useState<string[]>([]);
  const [mutedGroups, setMutedGroups] = useState<string[]>([]);
  const [soloedGroups, setSoloedGroups] = useState<string[]>([]);
  const [activeClipsByTrack, setActiveClipsByTrack] = useState<Record<string, string>>({});
  const [loopStartMeasure, setLoopStartMeasure] = useState<number | null>(null);
  const [loopEndMeasure, setLoopEndMeasure] = useState<number | null>(null);
  const [soundFontTier, setSoundFontTier] = useState<DeviceSoundFontTierChoice>('auto');
  const [seatingPreset, setSeatingPreset] = useState<SeatingPreset>('american');
  const [loadedSoundBank, setLoadedSoundBank] = useState<LoadedSoundFontSummary | null>(null);
  const [soundFontUploadError, setSoundFontUploadError] = useState<string | null>(null);
  const [isUploadingSoundFont, setIsUploadingSoundFont] = useState(false);
  const [currentBeat, setCurrentBeat] = useState(0);
  const [audioTierStatus, setAudioTierStatus] = useState<AudioTierStatus>('fallback_procedural');

  const studioAudio = useMemo(() => new StudioAudioEngine(), []);
  const compiler = useMemo(() => new IncrementalCompiler(new ASTSerializer()), []);
  const mutator = useMemo(() => new TopologicalMutator(), []);
  const commandManager = useMemo(() => new CommandManager(), []);
  const playheadBus = useMemo(() => new PlayheadBus(), []);
  const debouncer = useMemo(() => new DebouncedCodeMemory(undefined, 150), []);
  const { snappedHz: refreshRateHz } = useDisplayRefreshRate();

  const sourceCodeRef = useRef(sourceCode);
  sourceCodeRef.current = sourceCode;
  const compiledScoreRef = useRef(compiledScore);
  compiledScoreRef.current = compiledScore;

  const compileAndApply = useCallback((code: string): CompiledScore => {
    const res = compiler.compileDocument(code);
    setCompiledScore(res);
    compiledScoreRef.current = res;
    if (res.meta?.seating) {
      const s = normalizeSeatingPreset(res.meta.seating);
      setSeatingPreset(s);
      studioAudio.setOrchestralSeating(s);
    }
    if (res.meta?.soundfontTier) {
      const t = normalizeOrchestralTier(res.meta.soundfontTier);
      setSoundFontTier(toDeviceTierChoice(t));
      studioAudio.setOrchestralTier(t);
    }
    return res;
  }, [compiler, studioAudio]);

  useEffect(() => {
    const initial = debouncer.load(DEFAULT_SCORE);
    setSourceCode(initial);
    compileAndApply(initial);
  }, []);

  useEffect(() => {
    setAudioTierStatus(studioAudio.getAudioTierStatus());
    const unsubTier = studioAudio.subscribeAudioTierStatus(setAudioTierStatus);
    const unsubPlayhead = studioAudio.subscribePlayhead((beat, sec, _m, _bim, playing, bpm) => {
      playheadBus.publish(beat, playing, sec, bpm, refreshRateHz);
      setIsPlaying(playing);
    });
    const unsubBeat = playheadBus.subscribeBeat((snap) => setCurrentBeat(snap.quarterBeat));
    return () => {
      unsubTier();
      unsubPlayhead();
      unsubBeat();
      studioAudio.dispose();
    };
  }, [studioAudio, playheadBus, refreshRateHz]);

  const handleCodeEdit = useCallback((nextCode: string) => {
    setSourceCode(nextCode);
    setIsSaved(false);
    debouncer.scheduleSave(nextCode, (saved) => {
      compileAndApply(saved);
      setIsSaved(true);
    });
  }, [debouncer, compileAndApply]);

  const commitCode = useCallback((nextCode: string) => {
    const prev = sourceCodeRef.current;
    if (prev === nextCode) return;
    const apply = (c: string) => {
      setSourceCode(c);
      compileAndApply(c);
      debouncer.scheduleSave(c, () => setIsSaved(true));
    };
    commandManager.execute(new ASTCommand(nextCode, prev, apply, apply));
  }, [commandManager, compileAndApply, debouncer]);

  const handleResetMemory = useCallback(() => {
    studioAudio.stop();
    setIsPlaying(false);
    debouncer.clear();
    setSourceCode(DEFAULT_SCORE);
    compileAndApply(DEFAULT_SCORE);
    setIsSaved(true);
  }, [studioAudio, debouncer, compileAndApply]);

  const handlePasteCode = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim().length > 0) {
          studioAudio.stop();
          setIsPlaying(false);
          commitCode(text);
        }
      }
    } catch {
      // Clipboard permission unavailable in sandboxed iframe; ignore gracefully
    }
  }, [studioAudio, commitCode]);

  const handleTogglePlay = useCallback(async () => {
    if (isPlaying) {
      studioAudio.stop();
      setIsPlaying(false);
      return;
    }
    const score = compileAndApply(sourceCodeRef.current);
    studioAudio.unlockAudioContext();
    setIsPlaying(true);
    await studioAudio.playScore(score);
  }, [isPlaying, studioAudio, compileAndApply]);

  const handleStop = useCallback(() => {
    studioAudio.stop();
    setIsPlaying(false);
    playheadBus.reset(compiledScoreRef.current?.meta?.tempo || 120);
  }, [studioAudio, playheadBus]);

  const handleToggleLoop = useCallback(() => {
    setIsLooping((prev) => {
      studioAudio.setLoop(!prev);
      return !prev;
    });
  }, [studioAudio]);

  const handleMasterVolumeChange = useCallback((vol: number) => {
    setMasterVolume(vol);
    studioAudio.setMasterVolume(vol / 100);
  }, [studioAudio]);

  const handleSelectPreset = useCallback((code: string) => {
    studioAudio.stop();
    setIsPlaying(false);
    setSourceCode(code);
    compileAndApply(code);
    debouncer.scheduleSave(code, () => setIsSaved(true));
  }, [studioAudio, compileAndApply, debouncer]);

  const handleExportWav = useCallback(async () => {
    const score = compileAndApply(sourceCodeRef.current);
    const blob = await studioAudio.exportWavBlob(score);
    if (typeof URL?.createObjectURL === 'function' && typeof document !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(score.meta?.title || 'tenuto-score').replace(/[^a-z0-9_-]+/gi, '_')}.wav`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  }, [studioAudio, compileAndApply]);

  const handleUpdateAST = useCallback((payload: any) => {
    if (!payload) return;
    if (payload.type === 'UPDATE_VOLUME' && payload.trackId) {
      studioAudio.setTrackVolume(payload.trackId, Number(payload.value));
    } else if (payload.type === 'UPDATE_PAN' && payload.trackId) {
      studioAudio.setTrackPan(payload.trackId, Number(payload.value));
    } else if (payload.type === 'UPDATE_GROUP_VOLUME' && payload.groupId) {
      studioAudio.setGroupVolume(payload.groupId, Number(payload.value));
    }
    const updated = mutator.applyMutation(sourceCodeRef.current, payload);
    if (updated && updated !== sourceCodeRef.current) commitCode(updated);
  }, [studioAudio, mutator, commitCode]);

  const handleUpdateScoreMeta = useCallback((key: string, value: string | number | boolean) => {
    const updated = mutator.updateMetaProperty(sourceCodeRef.current, key, value);
    if (updated !== sourceCodeRef.current) commitCode(updated);
  }, [mutator, commitCode]);

  const handleKeyScaleChange = useCallback((newKey: string, newScale: string) => {
    let code = mutator.updateMetaProperty(sourceCodeRef.current, 'key', newKey);
    code = mutator.updateMetaProperty(code, 'scale', newScale);
    commitCode(code);
  }, [mutator, commitCode]);

  const handleCanvasMutation = useCallback((eventData: any, _dx: number, semitoneDelta?: number) => {
    if (!eventData || !semitoneDelta) return;
    const updated = mutator.transposeEvent(sourceCodeRef.current, eventData, semitoneDelta);
    if (updated !== sourceCodeRef.current) commitCode(updated);
  }, [mutator, commitCode]);

  const handleInspectorUpdate = useCallback((updates: Partial<SelectionData>) => {
    if (!activeSelection) return;
    setActiveSelection({ ...activeSelection, ...updates });
    const updated = mutator.updateEventModifiers(sourceCodeRef.current, activeSelection, updates);
    if (updated !== sourceCodeRef.current) commitCode(updated);
  }, [activeSelection, mutator, commitCode]);

  const handleApplyMidiTransform = useCallback((transform: MidiTransformType, trackId?: string | null) => {
    const next = MidiTransformAndGeneratorEngine.applyTransformToSource(sourceCodeRef.current, transform, trackId);
    if (next !== sourceCodeRef.current) commitCode(next);
  }, [commitCode]);

  const handleGenerateMidiPattern = useCallback((gen: MidiGeneratorType, trackId?: string | null) => {
    const score = compiledScoreRef.current;
    const targetTrack = trackId || score?.defs?.[0]?.id || 'pno';
    const def = score?.defs?.find((d) => d.id === targetTrack);
    const next = MidiTransformAndGeneratorEngine.generatePatternIntoSource(sourceCodeRef.current, gen, {
      targetTrackId: targetTrack,
      rootKey: score?.meta?.key || 'C',
      scaleName: score?.meta?.scale || 'minor',
      isGridTrack: def?.style === 'grid',
    });
    if (next !== sourceCodeRef.current) commitCode(next);
  }, [commitCode]);

  const handleCommitAutomation = useCallback(
    (trackId: string, measureNumber: number, param: string, values: number[], curve: AutomationCurveType) => {
      const updated = mutator.upsertAutomationLane(sourceCodeRef.current, trackId, measureNumber, param, values, curve);
      if (updated !== sourceCodeRef.current) commitCode(updated);
    },
    [mutator, commitCode]
  );

  const handleUploadSoundFont = useCallback(async (file: File) => {
    setIsUploadingSoundFont(true);
    setSoundFontUploadError(null);
    try {
      const buf = await file.arrayBuffer();
      const info = await studioAudio.loadUserSoundFontBuffer(buf, file.name);
      setLoadedSoundBank({
        id: info.id,
        name: info.name,
        format: info.format,
        byteLength: info.byteLength,
        presetCount: info.presets.length,
        source: info.source,
      });
      setSoundFontTier('spessasynth');
      studioAudio.setOrchestralTier('spessasynth');
    } catch (err) {
      setSoundFontUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUploadingSoundFont(false);
    }
  }, [studioAudio]);

  const astState: ASTState = useMemo(() => {
    const score = compiledScore;
    return {
      tracks: (score?.defs || []).map((d) => ({
        id: d.id,
        name: d.name,
        volume: typeof d.volume === 'number' ? d.volume : 1,
        pan: studioAudio.getTrackPan(d.id) ?? d.pan ?? 0,
        fx: d.fx || [],
        sends: d.sends,
        isReturn: d.isReturn,
        muted: mutedTracks.includes(d.id),
        soloed: soloedTracks.includes(d.id),
        armed: armedTracks.includes(d.id),
      })),
      groups: (score?.groups || []).map((g) => ({
        id: g.id,
        name: g.name,
        trackIds: g.trackIds || [],
        volume: studioAudio.getGroupVolume(g.id),
        fx: g.fx || [],
        muted: mutedGroups.includes(g.id),
        soloed: soloedGroups.includes(g.id),
      })),
      meta: {
        sidechain: score?.meta?.sidechain ?? null,
        sidechainTap: score?.meta?.sidechainTap ?? studioAudio.getSidechainTapMode(),
      },
    };
  }, [compiledScore, studioAudio, mutedTracks, soloedTracks, armedTracks, mutedGroups, soloedGroups]);

  const events: AtomicEvent[] = compiledScore?.events ?? [];

  return (
    <div
      className={`flex flex-col bg-[#060913] text-slate-100 overflow-hidden ${
        isIphonePortrait
          ? 'w-[393px] h-[852px] mx-auto my-2 rounded-3xl border-4 border-slate-700'
          : isFullscreen
            ? 'tenuto-fullscreen-active'
            : 'w-screen h-screen'
      }`}
    >
      <Transport
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        onStop={handleStop}
        isLooping={isLooping}
        onToggleLoop={handleToggleLoop}
        tempo={compiledScore?.meta?.tempo || 120}
        timeSignature={compiledScore?.meta?.time || '4/4'}
        title={compiledScore?.meta?.title || 'Tenuto Studio 5'}
        currentBeat={currentBeat}
        rootKey={compiledScore?.meta?.key || 'C'}
        scaleName={compiledScore?.meta?.scale || 'chromatic'}
        onKeyScaleChange={handleKeyScaleChange}
        masterVolume={masterVolume}
        onMasterVolumeChange={handleMasterVolumeChange}
        onSelectPreset={handleSelectPreset}
        onOpenPublishedSongs={() => setIsPublishedModalOpen(true)}
        onExportWav={handleExportWav}
        activeMainView={activeMainView}
        onMainViewChange={setActiveMainView}
        activeBottomDock={activeBottomDock}
        onToggleBottomDock={(tab) => setActiveBottomDock((cur) => (cur === tab ? null : tab))}
        isCodeVisible={isCodeVisible}
        onToggleCodeVisible={() => setIsCodeVisible((v) => !v)}
        isFullscreen={isFullscreen}
        onToggleFullscreen={() => setIsFullscreen((v) => !v)}
        isIphonePortrait={isIphonePortrait}
        onToggleIphonePortrait={() => setIsIphonePortrait((v) => !v)}
        displayRefreshRateHz={refreshRateHz}
        audioTierStatus={audioTierStatus}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {isCodeVisible && !isFullscreen && (
          <div className="w-[49%] min-w-[280px] max-w-[960px] border-r border-slate-800/90 flex flex-col min-h-0 bg-[#060913]">
            <CodeEditor
              code={sourceCode}
              onChange={handleCodeEdit}
              events={events}
              playheadBus={playheadBus}
              isVisible={isCodeVisible}
              isPlaying={isPlaying}
              isSaved={isSaved}
              onPasteCode={handlePasteCode}
              onResetMemory={handleResetMemory}
            />
          </div>
        )}

        <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#070b15]">
          <div className="flex-1 min-h-0 overflow-hidden">
            {activeMainView === 'piano_roll' && (
              <WebGPUCanvas
                events={events}
                trackDefs={compiledScore?.defs}
                playheadBeat={currentBeat}
                isPlaying={isPlaying}
                playheadBus={playheadBus}
                isActiveView={activeMainView === 'piano_roll'}
                rootKey={compiledScore?.meta?.key}
                scaleName={compiledScore?.meta?.scale}
                automationLanes={compiledScore?.automationLanes || []}
                onSelect={setActiveSelection}
                onMutation={handleCanvasMutation}
                onCommitAutomation={handleCommitAutomation}
                onApplyMidiTransform={handleApplyMidiTransform}
                onGenerateMidiPattern={handleGenerateMidiPattern}
              />
            )}
            {activeMainView === 'tab_flow' && (
              <TabChordFlowView
                score={compiledScore}
                events={events}
                playheadBeat={currentBeat}
                playheadBus={playheadBus}
                isPlaying={isPlaying}
                rootKey={compiledScore?.meta?.key}
                onToggleIphonePortrait={() => setIsIphonePortrait((v) => !v)}
                onToggleFullscreen={() => setIsFullscreen((v) => !v)}
              />
            )}
            {activeMainView === 'arrangement' && (
              <ArrangementView
                score={compiledScore}
                playheadBeat={currentBeat}
                isPlaying={isPlaying}
                mutedTracks={mutedTracks}
                soloedTracks={soloedTracks}
                loopStartMeasure={loopStartMeasure}
                loopEndMeasure={loopEndMeasure}
                onToggleTrackMute={(id) => { studioAudio.toggleTrackMute(id); setMutedTracks(studioAudio.getMutedTracks()); }}
                onToggleTrackSolo={(id) => { studioAudio.toggleTrackSolo(id); setSoloedTracks(studioAudio.getSoloedTracks()); }}
                onSeekToMeasure={(m) => { if (compiledScore) void studioAudio.seekToMeasure(compiledScore, m, loopEndMeasure); }}
                onLoopRangeChange={(s, e) => { setLoopStartMeasure(s); setLoopEndMeasure(e); studioAudio.setArrangementLoopRange(s, e); studioAudio.setLoop(Boolean(s && e)); }}
                onOpenTrackInPianoRoll={() => setActiveMainView('piano_roll')}
                onCommitAutomation={handleCommitAutomation}
              />
            )}
            {activeMainView === 'session' && (
              <SessionView
                score={compiledScore}
                activeClipsByTrack={activeClipsByTrack}
                onLaunchClip={async (clip: ClipDefinition) => {
                  const score = compileAndApply(sourceCodeRef.current);
                  studioAudio.unlockAudioContext();
                  await studioAudio.launchClip(score, clip.id, clip.trackId, clip.events || []);
                  setActiveClipsByTrack(studioAudio.getActiveClipsByTrack());
                }}
                onStopTrackClip={(tid) => { studioAudio.stopTrackClip(tid); setActiveClipsByTrack(studioAudio.getActiveClipsByTrack()); }}
                onStopAllClips={handleStop}
                onLaunchScene={async (idx, clips, tempo) => {
                  const score = compileAndApply(sourceCodeRef.current);
                  studioAudio.unlockAudioContext();
                  const combined = clips.flatMap((c) => c.events || []);
                  const map = Object.fromEntries(clips.map((c) => [c.trackId, c.id]));
                  await studioAudio.launchScene(score, idx, combined, map, tempo);
                  setActiveClipsByTrack(studioAudio.getActiveClipsByTrack());
                }}
              />
            )}
          </div>

          {activeBottomDock && !isFullscreen && (
            <div className="h-52 border-t border-slate-800 shrink-0 overflow-hidden bg-[#080d1a]">
              {activeBottomDock === 'mixer' && (
                <Mixer
                  astState={astState}
                  onUpdateAST={handleUpdateAST}
                  onToggleMute={(id) => { studioAudio.toggleTrackMute(id); setMutedTracks(studioAudio.getMutedTracks()); }}
                  onToggleSolo={(id) => { studioAudio.toggleTrackSolo(id); setSoloedTracks(studioAudio.getSoloedTracks()); }}
                  onToggleArm={(id) => { studioAudio.toggleTrackArm(id); setArmedTracks(studioAudio.getArmedTracks()); }}
                  onToggleGroupMute={(id) => { studioAudio.toggleGroupMute(id); setMutedGroups(studioAudio.getMutedGroups()); }}
                  onToggleGroupSolo={(id) => { studioAudio.toggleGroupSolo(id); setSoloedGroups(studioAudio.getSoloedGroups()); }}
                  onInspectTrackDevices={(id) => { setDeviceTrackId(id); setActiveBottomDock('devices'); }}
                />
              )}
              {activeBottomDock === 'devices' && (
                <DeviceChainDock
                  score={compiledScore}
                  selectedTrackId={deviceTrackId}
                  onSelectTrack={setDeviceTrackId}
                  onUpdateAST={handleUpdateAST}
                  isActive={activeBottomDock === 'devices'}
                  soundFontTier={soundFontTier}
                  onSoundFontTierChange={(tier) => {
                    const canon = toCanonicalOrchestralTier(tier);
                    setSoundFontTier(tier);
                    studioAudio.setOrchestralTier(canon);
                  }}
                  seatingPreset={seatingPreset}
                  onSeatingPresetChange={(preset: DeviceSeatingToggleValue) => {
                    setSeatingPreset(preset);
                    studioAudio.setOrchestralSeating(preset);
                  }}
                  loadedSoundBank={loadedSoundBank}
                  soundFontUploadError={soundFontUploadError}
                  isUploadingSoundFont={isUploadingSoundFont}
                  onUploadSoundFont={handleUploadSoundFont}
                  onClearSoundFont={() => { studioAudio.clearUserSoundFont(); setLoadedSoundBank(null); }}
                  getOrchestralTelemetry={() => studioAudio.getOrchestralTelemetry()}
                />
              )}
              {activeBottomDock === 'inspector' && (
                <Inspector
                  selection={activeSelection}
                  onUpdate={handleInspectorUpdate}
                  score={compiledScore}
                  onSelectEventFromInspector={setActiveSelection}
                  onUpdateScoreMeta={handleUpdateScoreMeta}
                  isActive={activeBottomDock === 'inspector'}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <PublishedSongsModal
        isOpen={isPublishedModalOpen}
        onClose={() => setIsPublishedModalOpen(false)}
        onLoadIntoEditor={(code) => handleSelectPreset(code)}
      />
    </div>
  );
}
