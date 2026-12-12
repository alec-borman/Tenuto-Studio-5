import { CompiledScore, TrackDefinition, ClipDefinition, RubatoSegment } from '../parser/DocumentParser';
import { AtomicEvent } from '../parser/ASTSerializer';
import {
  integrateLinearTempoRampSeconds,
  invertLinearTempoRampWhole,
} from '../parser/TemporalEngine';
import {
  SoundfontBankLoader,
  resolveSoundfontInstrument,
  isSustainingOrchestralInstrument,
  isEnsembleSectionTrack,
} from './SoundfontLibrary';
import {
  AutomationLane,
  compileAutomationLanes,
  evaluateAutomationLaneAt,
  ccOrValueToCutoffHz,
  ccOrValueToPan,
  ccOrValueToVolumeScalar,
} from './AutomationEngine';
import { GrooveEngine } from './GrooveEngine';
import { PhonemeEngine } from './PhonemeEngine';
import { FollowActionEngine } from './FollowActionEngine';
import { MetronomeAndCaptureEngine } from './MetronomeAndCaptureEngine';
import { SpatialAudioMatrix, SendTapMode, CONCERT_HALL_BUS_URIS } from './SpatialAudioMatrix';
import { WavetableEngine } from './synths/WavetableEngine';
import { AbletonSynthSuite } from './synths/AbletonSynthSuite';
import { SamplerAndDrumRackEngine } from './synths/SamplerAndDrumRackEngine';
import { ContinuousSynthEngine } from './synths/ContinuousSynthEngine';
import { renderContinuousVoicePcm } from './synths/renderContinuousVoicePcm';
import { AbletonAudioFxEngine } from './fx/AbletonAudioFxEngine';
import { VoiceBakePool } from './VoiceBakePool';
import { VoicePcmRingBuffer } from './AudioRingBuffer';
import { playbackDiag } from './PlaybackDiagnostics';
import { estimateRefreshRateFromDeltas } from '../utils/useDisplayRefreshRate';
import {
  BOW_CODE,
  CURVE_CODE,
  FAMILY_CODE,
  MUTE_CODE,
  normalizeBowTechnique,
  normalizeMuteType,
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type AudioTierStatus,
  type BowTechnique,
  type DynamicCurveType,
  type DynamicsControlState,
  type MuteType,
  type OrchestralFamily,
  type OrchestralTelemetrySnapshot,
  type OrchestralTier,
  type PlayheadTickListener,
  type ResolvedOrchestralTier,
  type SeatingPreset,
  type StagePosition3D,
} from './orchestra/types';
import {
  ConcertHallStageProcessor,
  computeDirectReverbScaling,
  computeSectionIsmReflections,
  getSectionStageSpec,
  resolveSectionFromTrackMeta,
  type OrchestralSectionId,
} from './orchestra/ConcertHallStage';
import {
  CoreCommandOpcode,
  detectDefaultMaxVoices,
  encodeNoteOnToFlatBuffer,
  ENGINE_QUANTUM_FRAMES,
  getSectionIndex,
  ORCHESTRA_CMD_STRIDE,
  ORCHESTRA_MSG_TYPES,
  OrchestralEngineCore,
  packCommandFlags,
  prepareBuiltinInstrumentZonesForWorklet,
  resolveVoicePriorityRole,
  type CoreNoteOnCommand,
} from './orchestra/OrchestralEngineCore';
import {
  DYNAMIC_MARK_TO_D,
  evaluateDynamicCurve,
  evaluateDynamicCurveScalar,
} from './orchestra/OrchestralDynamicsDsp';
import {
  findPhaseMatchedStartSample,
  planArticulationTimeline,
  type ArticulationEventInput,
  type ArticulationPlan,
} from './orchestra/PerformanceArticulationEngine';
import { OpfsSampleCache } from './orchestra/OpfsSampleCache';
import {
  SpessaSynthAdapter,
  type BuiltinSoundBankId,
  type LoadedSoundBankInfo,
  type SpessaMidiEvent,
} from './orchestra/SpessaSynthAdapter';
import { SpessaSynthProcessor, type MIDIController } from 'spessasynth_core';

/** Replaced at Vite dev/build time with the IIFE-bundled TenutoProcessor.ts worklet source. */
const TENUTO_WORKLET_BUNDLE_CODE: string = '__TENUTO_WORKLET_BUNDLE_PLACEHOLDER__';

export interface ChunkedExportOptions {
  sampleRate?: number;
  chunkFrames?: number;
  normalizationMode?: 'auto' | 'two_pass' | 'peak_limited' | 'none';
  onInt16Chunk?: (chunk: Int16Array, chunkIndex: number, totalChunks: number) => void | Promise<void>;
  onProgress?: (progress: {
    percent: number;
    chunkIndex: number;
    totalChunks: number;
    phase: 'pass1' | 'render' | 'done';
  }) => void;
  signal?: AbortSignal;
}

export interface ChunkedWavResult {
  blob: Blob;
  sampleRate: number;
  totalFrames: number;
  totalSeconds: number;
  totalQuarterBeats: number;
  peakLinear: number;
  normGainApplied: number;
  peakWorkingRamBytes: number;
}

/**
 * Lightweight 30-line internal interval index for O(log E + K) meter scans (zero W4.5 imports).
 */
interface InternalEventTimeIndex {
  events: AtomicEvent[];
  starts: Float64Array;
  ends: Float64Array;
  prefixMaxEnd: Float64Array;
}

function buildInternalEventTimeIndex(rawEvents: AtomicEvent[]): InternalEventTimeIndex {
  const playable: AtomicEvent[] = [];
  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    if (!ev || ev.pitch?.isRest || ev.pitch?.isSpacer) continue;
    playable.push(ev);
  }
  playable.sort((a, b) => {
    const sa = a.startTime ? a.startTime.numerator / a.startTime.denominator : 0;
    const sb = b.startTime ? b.startTime.numerator / b.startTime.denominator : 0;
    return sa - sb;
  });
  const n = playable.length;
  const starts = new Float64Array(n);
  const ends = new Float64Array(n);
  const prefixMaxEnd = new Float64Array(n);
  let maxEnd = -Infinity;
  for (let i = 0; i < n; i++) {
    const ev = playable[i];
    const st = ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0;
    const dur = ev.duration ? ev.duration.numerator / ev.duration.denominator : 0.25;
    const en = st + dur;
    starts[i] = st;
    ends[i] = en;
    if (en > maxEnd) maxEnd = en;
    prefixMaxEnd[i] = maxEnd;
  }
  return { events: playable, starts, ends, prefixMaxEnd };
}

function queryInternalEventTimeIndex(
  index: InternalEventTimeIndex,
  rangeStart: number,
  rangeEnd: number,
  visitor: (ev: AtomicEvent, st: number, dur: number) => void
): void {
  const n = index.events.length;
  if (n === 0) return;
  const { starts, ends, prefixMaxEnd, events } = index;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= rangeEnd) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo - 1; i >= 0; i--) {
    if (prefixMaxEnd[i] < rangeStart) break;
    if (ends[i] >= rangeStart) {
      visitor(events[i], starts[i], ends[i] - starts[i]);
    }
  }
}

/**
 * Stateful streaming Concertgebouw diffuser for non-orchestral stems:
 * replaces the legacy 849 MiB `dryL/dryR` copy with a 16 KiB (2048-frame) stereo circular ER ring.
 */
class LegacyHallDiffuserState {
  private readonly combLensL: number[];
  private readonly combLensR: number[];
  private readonly combBufsL: Float32Array[];
  private readonly combBufsR: Float32Array[];
  private readonly combIdxL = new Int32Array(6);
  private readonly combIdxR = new Int32Array(6);
  private readonly combLpL = new Float32Array(6);
  private readonly combLpR = new Float32Array(6);
  private readonly combGains = [0.88, 0.87, 0.86, 0.85, 0.84, 0.83];

  private readonly ap1LenL: number;
  private readonly ap1LenR: number;
  private readonly ap2LenL: number;
  private readonly ap2LenR: number;
  private readonly ap1BufL: Float32Array;
  private readonly ap1BufR: Float32Array;
  private readonly ap2BufL: Float32Array;
  private readonly ap2BufR: Float32Array;
  private ap1IdxL = 0;
  private ap1IdxR = 0;
  private ap2IdxL = 0;
  private ap2IdxR = 0;

  private readonly erRingL: Float32Array;
  private readonly erRingR: Float32Array;
  private readonly erMask: number;
  private erWriteIdx = 0;
  private readonly er1: number;
  private readonly er2: number;

  constructor(sampleRate: number) {
    const combTimesSec = [0.0437, 0.0531, 0.0613, 0.0709, 0.0809, 0.0919];
    this.combLensL = combTimesSec.map((t) => Math.max(8, Math.floor(t * sampleRate)));
    this.combLensR = combTimesSec.map((t) => Math.max(8, Math.floor((t + 0.0013) * sampleRate)));
    this.combBufsL = this.combLensL.map((l) => new Float32Array(l));
    this.combBufsR = this.combLensR.map((l) => new Float32Array(l));

    this.ap1LenL = Math.max(8, Math.floor(0.0113 * sampleRate));
    this.ap1LenR = Math.max(8, Math.floor(0.0121 * sampleRate));
    this.ap2LenL = Math.max(8, Math.floor(0.0037 * sampleRate));
    this.ap2LenR = Math.max(8, Math.floor(0.0043 * sampleRate));
    this.ap1BufL = new Float32Array(this.ap1LenL);
    this.ap1BufR = new Float32Array(this.ap1LenR);
    this.ap2BufL = new Float32Array(this.ap2LenL);
    this.ap2BufR = new Float32Array(this.ap2LenR);

    this.er1 = Math.max(1, Math.floor(0.019 * sampleRate));
    this.er2 = Math.max(1, Math.floor(0.034 * sampleRate));
    let erCap = 2048;
    while (erCap <= this.er2 + 4) erCap <<= 1;
    this.erRingL = new Float32Array(erCap);
    this.erRingR = new Float32Array(erCap);
    this.erMask = erCap - 1;
  }

  public processChunk(left: Float32Array, right: Float32Array, len: number): void {
    const erMask = this.erMask;
    const er1 = this.er1;
    const er2 = this.er2;
    const erRingL = this.erRingL;
    const erRingR = this.erRingR;
    let erW = this.erWriteIdx;

    for (let i = 0; i < len; i++) {
      const inL = left[i];
      const inR = right[i];
      erRingL[erW] = inL;
      erRingR[erW] = inR;

      const hallInL = inL * 0.75 + inR * 0.25;
      const hallInR = inR * 0.75 + inL * 0.25;
      let wetL = 0;
      let wetR = 0;

      for (let c = 0; c < 6; c++) {
        const bufL = this.combBufsL[c];
        const idxL = this.combIdxL[c];
        const delayedL = bufL[idxL];
        this.combLpL[c] = delayedL * 0.68 + this.combLpL[c] * 0.32;
        bufL[idxL] = hallInL + this.combLpL[c] * this.combGains[c];
        this.combIdxL[c] = idxL + 1 >= this.combLensL[c] ? 0 : idxL + 1;
        wetL += delayedL;

        const bufR = this.combBufsR[c];
        const idxR = this.combIdxR[c];
        const delayedR = bufR[idxR];
        this.combLpR[c] = delayedR * 0.68 + this.combLpR[c] * 0.32;
        bufR[idxR] = hallInR + this.combLpR[c] * this.combGains[c];
        this.combIdxR[c] = idxR + 1 >= this.combLensR[c] ? 0 : idxR + 1;
        wetR += delayedR;
      }

      wetL *= 0.16;
      wetR *= 0.16;

      const dAp1L = this.ap1BufL[this.ap1IdxL];
      const outAp1L = -0.5 * wetL + dAp1L;
      this.ap1BufL[this.ap1IdxL] = wetL + 0.5 * dAp1L;
      if (++this.ap1IdxL >= this.ap1LenL) this.ap1IdxL = 0;

      const dAp1R = this.ap1BufR[this.ap1IdxR];
      const outAp1R = -0.5 * wetR + dAp1R;
      this.ap1BufR[this.ap1IdxR] = wetR + 0.5 * dAp1R;
      if (++this.ap1IdxR >= this.ap1LenR) this.ap1IdxR = 0;

      const dAp2L = this.ap2BufL[this.ap2IdxL];
      const outAp2L = -0.5 * outAp1L + dAp2L;
      this.ap2BufL[this.ap2IdxL] = outAp1L + 0.5 * dAp2L;
      if (++this.ap2IdxL >= this.ap2LenL) this.ap2IdxL = 0;

      const dAp2R = this.ap2BufR[this.ap2IdxR];
      const outAp2R = -0.5 * outAp1R + dAp2R;
      this.ap2BufR[this.ap2IdxR] = outAp1R + 0.5 * dAp2R;
      if (++this.ap2IdxR >= this.ap2LenR) this.ap2IdxR = 0;

      const earlyL = erRingR[(erW - er1) & erMask] * 0.09 + erRingL[(erW - er2) & erMask] * 0.07;
      const earlyR = erRingL[(erW - er1) & erMask] * 0.09 + erRingR[(erW - er2) & erMask] * 0.07;

      left[i] = inL + earlyL + outAp2L * 0.34;
      right[i] = inR + earlyR + outAp2R * 0.34;
      erW = (erW + 1) & erMask;
    }

    this.erWriteIdx = erW;
  }
}

function classifyOrchestralFamilyFromName(
  sfInstrument?: string | null,
  patch?: string,
  sectionId?: OrchestralSectionId
): OrchestralFamily {
  const s = `${sfInstrument || ''} ${patch || ''} ${sectionId || ''}`.toLowerCase();
  if (
    /(violin|viola|cello|contrabass|string|vln|vla|\bvc\b|\bcb\b|pizz)/.test(s)
  ) {
    return 'strings';
  }
  if (/(trumpet|horn|trombone|tuba|brass|cornet|flugel)/.test(s) && !s.includes('english_horn')) {
    return 'brass';
  }
  if (/(flute|piccolo|oboe|english_horn|clarinet|bassoon|woodwind|sax)/.test(s)) {
    return 'woodwinds';
  }
  if (/(timpani|percussion|mallet|glock|marimba|xylo|vibra|cymbal|taiko|bell)/.test(s)) {
    return 'percussion';
  }
  if (/(choir|chorus|soprano|alto|tenor|vocal|voice|satb)/.test(s)) {
    return 'choir';
  }
  if (s.includes('harp')) return 'harp';
  return 'keyboard';
}

function buildWavHeader(totalFrames: number, sampleRate: number, numChannels: number = 2): ArrayBuffer {
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = totalFrames * blockAlign;
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return header;
}

function yieldCooperative(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface PlaybackProgress {
  isPlaying: boolean;
  currentQuarterBeat: number;
  totalQuarterBeats: number;
  currentTimeSec: number;
  totalDurationSec: number;
  currentTempoBpm?: number;
  currentRefreshRateHz?: number;
}

interface ScheduledNoteEvent {
  event: AtomicEvent;
  def?: TrackDefinition;
  startSec: number;
  durSec: number;
  freq: number;
  midi: number;
  gridKey?: string;
  style: string;
  patch: string;
  sfInstrument?: string | null;
  amp: number;
  startAmp: number;
  endAmp: number;
  swell?: 'crescendo' | 'diminuendo';
  pan: number;
  isPhraseContinuation?: boolean;
  hasNextConnectedNote?: boolean;
  noteIndexInTrack?: number;
  isEnsembleSection?: boolean;
  normalizedVelocity?: number;
  cutoffHzOverride?: number;
  reverbSendGain?: number;
  chordVoices?: Array<{
    freq: number;
    midi: number;
    amp: number;
    mpeBend?: number[];
  }>;
  prebakedBuffer?: AudioBuffer;
  pcmStats?: { peak: number; rms: number; nanCount: number };
  cacheKey?: string;
  isBaked?: boolean;
  voiceSeed?: number;
  enginePath?:
    | 'orchestra'
    | 'continuous_synth'
    | 'sampler_granulator'
    | 'ableton_synth'
    | 'drum'
    | 'legacy_fallback';
  orchestralFamily?: OrchestralFamily;
  sectionId?: OrchestralSectionId;
  stagePosition?: StagePosition3D;
  dynamicsState?: DynamicsControlState;
  curveType?: DynamicCurveType;
  startDynD?: number;
  endDynD?: number;
  startExprE?: number;
  endExprE?: number;
  cc21Curve?: ReadonlyArray<{ timeSec: number; value01: number }>;
  articulationPlan?: ArticulationPlan;
  trackSlot?: number;
  bypassOrchestraCore?: boolean;
}

interface ActiveVoiceCleanup {
  fadeOutAndStop: (now: number) => void;
  stopAndDisconnect: () => void;
}

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterDcFilter: BiquadFilterNode | null = null;
  private dryBus: GainNode | null = null;
  private drumBus: GainNode | null = null;
  private reverbSendBus: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbWetGain: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private dryAnalyser: AnalyserNode | null = null;
  private drumAnalyser: AnalyserNode | null = null;
  private analyserScratch: Float32Array = new Float32Array(256);
  private activeVoices: Set<ActiveVoiceCleanup> = new Set();
  private activeVoiceMeta: Map<ActiveVoiceCleanup, { startTime: number; endTime: number }> =
    new Map();
  private activeChokeGroups: Map<string, ActiveVoiceCleanup> = new Map();
  private rafId: number | null = null;
  private schedulerIntervalId: number | null = null;
  private startContextTime: number = 0;
  private scoreDurationSec: number = 0;
  private totalQuarterBeats: number = 4;
  private tempoBpm: number = 120;
  private isPlaying: boolean = false;
  private isLooping: boolean = false;
  private trackVolumes: Map<string, number> = new Map();
  private mutedTracks: Set<string> = new Set();
  private soloedTracks: Set<string> = new Set();
  private trackPans: Map<string, number> = new Map();
  private armedTracks: Set<string> = new Set();
  private groupVolumes: Map<string, number> = new Map();
  private mutedGroups: Set<string> = new Set();
  private soloedGroups: Set<string> = new Set();
  private sidechainTapMode: 'pre_fx' | 'post_fx' | 'post_mixer' = 'post_fx';
  private polyphonyScalar: number = 1.0;
  private masterVolumeScalar: number = 0.8;

  private scheduledTimeline: ScheduledNoteEvent[] = [];
  private prebakedScoreSignature: string | null = null;
  private cachedMasterMixBuffer: AudioBuffer | null = null;
  private cachedMasterMixSignature: string | null = null;
  private nextScheduleIndex: number = 0;
  private activeClipIdsByTrack: Map<string, string> = new Map();
  private queuedClipIdsByTrack: Map<string, string> = new Map();
  private loopStartMeasure: number | null = null;
  private loopEndMeasure: number | null = null;
  private isMetronomeEnabled: boolean = false;
  private countInBars: number = 0;
  private trackSends: Map<string, Map<string, { level: number; mode: SendTapMode }>> = new Map();
  /** Off-main-thread synth renderer. `undefined` = not created yet, `null` = unavailable (falls back to main thread). */
  private bakePool: VoiceBakePool | null | undefined = undefined;
  private pendingBakes: Set<ScheduledNoteEvent> = new Set();
  private pendingBakeKeys: Map<string, Promise<void>> = new Map();
  private voicesAwaitingBake: Set<ScheduledNoteEvent> = new Set();
  private drumBufferCache: Map<string, AudioBuffer> = new Map();
  public readonly voiceRingBuffer = new VoicePcmRingBuffer(512, 48000 * 600);
  private static readonly MAX_BAKES_IN_FLIGHT = 48;
  private static readonly EXPLICIT_SYNTH_PATCH_RE =
    /(supersaw|hyper_saw|reese|sub_bass|808|acid|303|wavetable|serum|vital|fm_bell|dx7|pluck_synth|arp_synth|lead_synth|pad_synth|noise_riser|analog_lead|poly_synth|operator|drift|meld|granulator|simpler)/i;

  // v5.7.2 Three-Tier Orchestral Engine & Performance Subsystems
  private orchestralTier: OrchestralTier = 'auto';
  private seatingPreset: SeatingPreset = 'american';
  private opfsSampleCache: OpfsSampleCache | null = null;
  private spessaAdapter: SpessaSynthAdapter | null = null;
  private orchestralCore: OrchestralEngineCore | null = null;
  private orchestralWorkletNode: AudioWorkletNode | null = null;
  private orchestralOutputBus: GainNode | null = null;
  private orchestralWorkletCtx: AudioContext | null = null;
  private orchestralWorkletReady: boolean = false;
  private workletHydratedInstruments: Map<string, Set<number>> = new Map();
  private workletHydratedRegions: Map<string, Set<string>> = new Map();
  private workletZoneAckResolvers: Map<number, () => void> = new Map();
  private nextWorkletZoneReqId: number = 1;
  private workletEpochContextTime: number = 0;
  private activeScoreSoundfontTier: OrchestralTier | null = null;
  private spessaOutputBus: GainNode | null = null;
  private spessaLiveAttachedCtx: BaseAudioContext | null = null;
  private spessaLiveTrackChannels: Map<string, number> = new Map();
  private spessaLiveTimers: Set<ReturnType<typeof setTimeout>> = new Set();
  private spessaActiveNoteCounts: Map<string, number> = new Map();
  private static orchestralWorkletContexts = new WeakSet<BaseAudioContext>();
  private static orchestralWorkletBlobUrl: string | null = null;
  private readonly workletCmdScratch = new Float64Array(ORCHESTRA_CMD_STRIDE);
  private workletBatchBuffer = new Float64Array(ORCHESTRA_CMD_STRIDE * 64);
  private workletBatchCount: number = 0;
  private inSchedulerTickBatch: boolean = false;
  private audioTierStatus: AudioTierStatus = 'fallback_procedural';
  private audioTierListeners: Set<(status: AudioTierStatus) => void> = new Set();
  private workletMaxQuantumMs: number = 0;
  private schedulerWarnedErrors: Set<string> = new Set();

  private timelineHasContinuousSynth: boolean = false;
  private timelineHasOrchestralTracks: boolean = false;
  private nextBakeScanIndex: number = 0;
  private cachedAudioBuffersByCtx: WeakMap<
    BaseAudioContext,
    { map: Map<string, { buf: AudioBuffer; bytes: number }>; totalBytes: number }
  > = new WeakMap();
  private meterIndexCache: WeakMap<AtomicEvent[], InternalEventTimeIndex> = new WeakMap();
  private playheadListeners: Set<PlayheadTickListener> = new Set();
  private readonly swellCurveScratch33 = new Float32Array(33);
  private lastQuantumMs: number = 0;

  public routingMatrix = new SpatialAudioMatrix();
  public soundfontLoader = new SoundfontBankLoader();
  public onProgress?: (progress: PlaybackProgress) => void;
  public onClipFollowTransition?: (trackId: string, nextClip: ClipDefinition | null) => void;

  public setMasterVolume(scalar: number): void {
    this.masterVolumeScalar = Math.max(0, Math.min(2.5, scalar));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(0.48 * this.masterVolumeScalar, this.ctx.currentTime || 0);
    }
  }

  public getMasterVolume(): number {
    return this.masterVolumeScalar;
  }

  /**
   * Lightweight high-frequency playhead subscription decoupled from React root state.
   * Coexists cleanly with legacy `this.onProgress`.
   */
  public subscribePlayhead(listener: PlayheadTickListener): () => void {
    this.playheadListeners.add(listener);
    return () => {
      this.playheadListeners.delete(listener);
    };
  }

  private emitPlayheadTick(
    beat: number,
    seconds: number,
    measure: number,
    beatInMeasure: number,
    isPlaying: boolean,
    bpm: number
  ): void {
    if (this.playheadListeners.size === 0) return;
    for (const listener of this.playheadListeners) {
      try {
        listener(beat, seconds, measure, beatInMeasure, isPlaying, bpm);
      } catch {
        // Isolate subscriber errors from audio transport
      }
    }
  }

  public setOrchestralSeating(preset: SeatingPreset | string): void {
    const norm = normalizeSeatingPreset(preset);
    this.seatingPreset = norm;
    this.orchestralCore?.setSeatingPreset(norm);
    if (this.orchestralWorkletNode && this.orchestralWorkletReady) {
      try {
        this.orchestralWorkletNode.port.postMessage({
          type: ORCHESTRA_MSG_TYPES.CMD,
          commands: [{ op: 'seating', preset: norm }],
        });
      } catch {
        // Ignore worklet port error
      }
    }
  }

  public getOrchestralSeating(): SeatingPreset {
    return this.seatingPreset;
  }

  public setOrchestralTier(tier: OrchestralTier | string): void {
    this.orchestralTier = normalizeOrchestralTier(tier);
    this.cachedMasterMixBuffer = null;
    this.cachedMasterMixSignature = null;
    this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
  }

  public getOrchestralTier(): OrchestralTier {
    return this.orchestralTier;
  }

  public getAudioTierStatus(): AudioTierStatus {
    return this.audioTierStatus;
  }

  public subscribeAudioTierStatus(listener: (status: AudioTierStatus) => void): () => void {
    this.audioTierListeners.add(listener);
    return () => {
      this.audioTierListeners.delete(listener);
    };
  }

  private setAudioTierStatus(next: AudioTierStatus): void {
    if (next === this.audioTierStatus) return;
    this.audioTierStatus = next;
    for (const listener of this.audioTierListeners) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber errors from audio transport
      }
    }
  }

  private computeCurrentAudioTierStatus(): AudioTierStatus {
    const requested = this.activeScoreSoundfontTier ?? this.orchestralTier;
    if (requested === 'procedural') {
      return 'fallback_procedural';
    }
    if (requested !== 'spessasynth' && this.orchestralCore?.hasRealRecordedSamples()) {
      return 'tier2_sfz';
    }
    if (this.spessaAdapter?.getLoadedBankInfo()) {
      return 'tier1_sf3';
    }
    return 'fallback_procedural';
  }

  public getResolvedOrchestralTier(trackDef?: TrackDefinition): ResolvedOrchestralTier {
    const requested = trackDef?.soundfontTier
      ? normalizeOrchestralTier(trackDef.soundfontTier)
      : this.activeScoreSoundfontTier ?? this.orchestralTier;
    const hasRealTier2 = Boolean(this.orchestralCore?.hasRealRecordedSamples());
    const hasSpessaBank = Boolean(this.spessaAdapter?.getLoadedBankInfo());
    if (requested === 'procedural') {
      return 'procedural';
    }
    if (requested === 'spessasynth') {
      return hasSpessaBank ? 'spessasynth' : 'sfz';
    }
    if (requested === 'auto') {
      if (hasRealTier2) return 'sfz';
      if (hasSpessaBank) return 'spessasynth';
    }
    return 'sfz';
  }

  public async loadUserSoundFontBuffer(
    buf: ArrayBuffer,
    name: string = 'User SoundFont.sf2'
  ): Promise<LoadedSoundBankInfo> {
    if (!this.spessaAdapter) {
      this.spessaAdapter = new SpessaSynthAdapter({
        sampleRate: this.ctx?.sampleRate || 48000,
        dryOnly: true,
      });
    }
    const info = await this.spessaAdapter.loadSoundBankFromArrayBuffer(buf, {
      name,
      source: 'buffer',
    });
    this.cachedMasterMixBuffer = null;
    this.cachedMasterMixSignature = null;
    this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
    return info;
  }

  public async uploadSoundfontBank(
    fileOrBuffer: File | ArrayBuffer,
    name?: string
  ): Promise<LoadedSoundBankInfo> {
    if (fileOrBuffer instanceof ArrayBuffer) {
      return this.loadUserSoundFontBuffer(fileOrBuffer, name || 'User SoundFont.sf2');
    }
    const ab = await fileOrBuffer.arrayBuffer();
    return this.loadUserSoundFontBuffer(ab, name || fileOrBuffer.name || 'User SoundFont.sf2');
  }

  public async loadBuiltinSoundfontBank(
    bankId: BuiltinSoundBankId = 'ms_basic',
    options?: {
      onProgress?: (loadedBytes: number, totalBytes: number) => void;
      signal?: AbortSignal;
      fetchImpl?: typeof fetch;
      urls?: readonly string[];
      minRemoteBytes?: number;
    }
  ): Promise<LoadedSoundBankInfo> {
    if (!this.spessaAdapter) {
      this.spessaAdapter = new SpessaSynthAdapter({
        sampleRate: this.ctx?.sampleRate || 48000,
        dryOnly: true,
      });
    }
    this.setAudioTierStatus('loading_sf3');
    try {
      const info = await this.spessaAdapter.loadBuiltinSoundBank(bankId, options);
      this.cachedMasterMixBuffer = null;
      this.cachedMasterMixSignature = null;
      this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
      return info;
    } catch (err) {
      this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
      throw err;
    }
  }

  private clearSpessaLiveTimers(): void {
    for (const timerId of this.spessaLiveTimers) {
      clearTimeout(timerId);
    }
    this.spessaLiveTimers.clear();
    this.spessaActiveNoteCounts.clear();
  }

  public clearUserSoundFont(): void {
    this.clearSpessaLiveTimers();
    if (this.spessaAdapter) {
      this.spessaAdapter.dispose();
      this.spessaAdapter = null;
    }
    try {
      this.spessaOutputBus?.disconnect();
    } catch {
      // Ignore
    }
    this.spessaOutputBus = null;
    this.spessaLiveAttachedCtx = null;
    this.spessaLiveTrackChannels.clear();
    this.cachedMasterMixBuffer = null;
    this.cachedMasterMixSignature = null;
    this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
  }

  public getOrchestralTelemetry(): OrchestralTelemetrySnapshot {
    const coreStats = this.orchestralCore?.getStats();
    const sfStats = this.soundfontLoader.getMemoryStats();
    const opfsStats = this.opfsSampleCache?.getStats();
    const bankInfo = this.spessaAdapter?.getLoadedBankInfo();
    return {
      activeTier: this.getResolvedOrchestralTier(),
      requestedTier: this.orchestralTier,
      activeVoices: (coreStats?.activeLogicalVoices ?? 0) + this.activeVoices.size,
      maxVoices: coreStats?.maxLogicalVoices ?? detectDefaultMaxVoices(),
      sfzZonesLoaded: coreStats?.loadedSfzZones ?? 0,
      sfzCacheRamBytes: (coreStats?.loadedSfzBytes ?? 0) + (opfsStats?.memoryBytes ?? 0),
      soundfontRamBytes: sfStats.totalRamBytes + (bankInfo?.byteLength ?? 0),
      loadedBankName: bankInfo?.name ?? 'Tenuto Clean-Room SFZ / Procedural',
      seating: this.seatingPreset,
      lastQuantumMs: coreStats?.lastQuantumMs ?? this.lastQuantumMs,
      workletActive: this.orchestralWorkletReady,
    };
  }

  public dispose(): void {
    this.stop(false);
    this.clearSpessaLiveTimers();
    try {
      this.orchestralWorkletNode?.disconnect();
      this.orchestralOutputBus?.disconnect();
      this.spessaOutputBus?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.orchestralWorkletNode = null;
    this.orchestralOutputBus = null;
    this.orchestralWorkletCtx = null;
    this.orchestralWorkletReady = false;
    this.workletHydratedInstruments.clear();
    this.workletHydratedRegions.clear();
    for (const resolve of this.workletZoneAckResolvers.values()) {
      resolve();
    }
    this.workletZoneAckResolvers.clear();
    this.activeScoreSoundfontTier = null;
    this.spessaOutputBus = null;
    this.spessaLiveAttachedCtx = null;
    this.spessaLiveTrackChannels.clear();
    this.orchestralCore?.reset(true);
    this.orchestralCore = null;
    this.spessaAdapter?.dispose();
    this.spessaAdapter = null;
    this.bakePool?.dispose();
    this.bakePool = undefined;
    this.playheadListeners.clear();
    this.audioTierListeners.clear();
    this.audioTierStatus = 'fallback_procedural';
  }

  private connectOrchestralBusToMasterAndHall(bus: GainNode | null): void {
    if (!bus) return;
    try {
      bus.disconnect();
    } catch {
      // Ignore
    }
    if (this.masterGain) {
      try {
        bus.connect(this.masterGain);
      } catch {
        // Ignore if bus belongs to a closed context
      }
    }
    if (this.reverbSendBus) {
      try {
        bus.connect(this.reverbSendBus);
      } catch {
        // Ignore if reverbSendBus belongs to a closed context
      }
    }
  }

  private flushOrchestralWorkletBatch(): void {
    if (this.workletBatchCount <= 0 || !this.orchestralWorkletReady || !this.orchestralWorkletNode) {
      this.workletBatchCount = 0;
      return;
    }
    const count = this.workletBatchCount;
    this.workletBatchCount = 0;
    try {
      const payload = this.workletBatchBuffer.slice(0, count * ORCHESTRA_CMD_STRIDE);
      this.orchestralWorkletNode.port.postMessage(
        {
          type: ORCHESTRA_MSG_TYPES.CMD,
          flatBuffer: payload.buffer,
          count,
          useAbsoluteFrame: true,
        },
        [payload.buffer]
      );
    } catch {
      // Ignore worklet port errors
    }
  }

  private async ensureSpessaLiveAttached(ctx: AudioContext): Promise<boolean> {
    if (!this.spessaAdapter || !this.spessaAdapter.getLoadedBankInfo()) {
      return false;
    }
    if (this.soundfontLoader.isTestEnvironment()) {
      return false;
    }
    try {
      if (!this.spessaOutputBus || this.spessaLiveAttachedCtx !== ctx) {
        try {
          this.spessaOutputBus?.disconnect();
        } catch {
          // Ignore
        }
        this.spessaOutputBus = ctx.createGain();
        this.spessaOutputBus.gain.value = 1.0;
        this.connectOrchestralBusToMasterAndHall(this.spessaOutputBus);
        const mode = await this.spessaAdapter.attachAudioContext(ctx, this.spessaOutputBus);
        this.spessaLiveAttachedCtx = ctx;
        return mode === 'worklet';
      }
      this.connectOrchestralBusToMasterAndHall(this.spessaOutputBus);
      return this.spessaAdapter.getMode() === 'worklet';
    } catch {
      return false;
    }
  }

  private hydrateWorkletInstrumentNotes(
    ctx: AudioContext,
    instrumentId: string,
    midiNotes: Iterable<number>
  ): number {
    const sr = ctx.sampleRate || 48000;
    if (!this.orchestralCore || this.orchestralCore.sampleRate !== sr) {
      this.orchestralCore = new OrchestralEngineCore({
        sampleRate: sr,
        maxVoices: detectDefaultMaxVoices(),
        seatingPreset: this.seatingPreset,
      });
    }
    const instIdx = this.orchestralCore.getOrRegisterInstrumentIndex(instrumentId);
    let sentNotes = this.workletHydratedInstruments.get(instrumentId);
    const missing: number[] = [];
    if (!sentNotes) {
      sentNotes = new Set<number>();
      this.workletHydratedInstruments.set(instrumentId, sentNotes);
    }
    for (const rawMidi of midiNotes) {
      const m = Math.max(0, Math.min(127, Math.round(rawMidi)));
      if (!sentNotes.has(m)) {
        sentNotes.add(m);
        missing.push(m);
      }
    }
    if (missing.length > 0 && this.orchestralWorkletReady && this.orchestralWorkletNode) {
      let sentRegions = this.workletHydratedRegions.get(instrumentId);
      const isFirstForInst = !sentRegions;
      if (!sentRegions) {
        sentRegions = new Set<string>();
        this.workletHydratedRegions.set(instrumentId, sentRegions);
      }
      const prepared = prepareBuiltinInstrumentZonesForWorklet(
        instrumentId,
        sr,
        missing,
        sentRegions
      );
      if (isFirstForInst || prepared.zones.length > 0) {
        try {
          this.orchestralWorkletNode.port.postMessage(
            {
              type: ORCHESTRA_MSG_TYPES.ZONE,
              instrumentId,
              manifest: isFirstForInst ? prepared.manifest : undefined,
              zones: prepared.zones,
            },
            prepared.transferables
          );
        } catch {
          // Ignore worklet port error
        }
      }
    }
    return instIdx;
  }

  private async hydrateOrchestralWorkletTimeline(
    ctx: AudioContext,
    timeline: readonly ScheduledNoteEvent[],
    sessionId?: number
  ): Promise<void> {
    if (!this.orchestralWorkletReady || !this.orchestralWorkletNode) return;
    const notesByInst = new Map<string, Set<number>>();
    for (let i = 0; i < timeline.length; i++) {
      const it = timeline[i];
      if (it.enginePath !== 'orchestra' || it.bypassOrchestraCore) continue;
      const instId = it.sfInstrument || it.patch || 'string_ensemble_1';
      let set = notesByInst.get(instId);
      if (!set) {
        set = new Set<number>();
        notesByInst.set(instId, set);
      }
      set.add(Math.max(0, Math.min(127, Math.round(it.midi))));
      if (it.articulationPlan) {
        set.add(Math.max(0, Math.min(127, Math.round(it.articulationPlan.borrowedMidi))));
      }
    }
    if (notesByInst.size === 0) return;

    const sr = ctx.sampleRate || 48000;
    if (!this.orchestralCore || this.orchestralCore.sampleRate !== sr) {
      this.orchestralCore = new OrchestralEngineCore({
        sampleRate: sr,
        maxVoices: detectDefaultMaxVoices(),
        seatingPreset: this.seatingPreset,
      });
    }

    const ackPromises: Promise<void>[] = [];
    for (const [instId, noteSet] of notesByInst.entries()) {
      if (sessionId !== undefined && (!this.isPlaying || this.playbackSessionId !== sessionId)) {
        return;
      }
      // Deterministic index alignment between main-thread orchestralCore and AudioWorklet
      this.orchestralCore.getOrRegisterInstrumentIndex(instId);
      let sent = this.workletHydratedInstruments.get(instId);
      const missing: number[] = [];
      if (!sent) {
        sent = new Set<number>();
        this.workletHydratedInstruments.set(instId, sent);
      }
      for (const m of noteSet) {
        if (!sent.has(m)) {
          sent.add(m);
          missing.push(m);
        }
      }
      if (missing.length === 0) continue;

      let sentRegions = this.workletHydratedRegions.get(instId);
      const isFirstForInst = !sentRegions;
      if (!sentRegions) {
        sentRegions = new Set<string>();
        this.workletHydratedRegions.set(instId, sentRegions);
      }

      // Pre-synthesize Int16 zones on main thread per-instrument & transfer via Transferable [B3]
      const prepared = prepareBuiltinInstrumentZonesForWorklet(instId, sr, missing, sentRegions);
      if (isFirstForInst || prepared.zones.length > 0) {
        const node = this.orchestralWorkletNode;
        if (!node || !this.orchestralWorkletReady) return;
        const reqId = this.nextWorkletZoneReqId++;
        const ackPromise = new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (this.workletZoneAckResolvers.delete(reqId)) {
              resolve();
            }
          }, 5000);
          this.workletZoneAckResolvers.set(reqId, () => {
            clearTimeout(timer);
            resolve();
          });
        });
        ackPromises.push(ackPromise);
        try {
          node.port.postMessage(
            {
              type: ORCHESTRA_MSG_TYPES.ZONE,
              requestId: reqId,
              instrumentId: instId,
              manifest: isFirstForInst ? prepared.manifest : undefined,
              zones: prepared.zones,
            },
            prepared.transferables
          );
        } catch {
          const done = this.workletZoneAckResolvers.get(reqId);
          this.workletZoneAckResolvers.delete(reqId);
          done?.();
        }
        // Cooperative yield between instruments so main thread stays responsive during cold hydration [B3]
        await yieldCooperative();
      }
    }

    if (ackPromises.length > 0) {
      await Promise.all(ackPromises);
    }
  }

  private async initOrchestralWorklet(ctx: AudioContext): Promise<boolean> {
    if (
      this.orchestralWorkletReady &&
      this.orchestralWorkletNode &&
      this.orchestralWorkletCtx === ctx
    ) {
      // Ensure orchestralOutputBus is connected to current masterGain + native hall send on Play #2+ [Repro P0-3]
      this.connectOrchestralBusToMasterAndHall(this.orchestralOutputBus);
      return true;
    }
    if (this.soundfontLoader.isTestEnvironment()) {
      return false;
    }
    const worklet = (ctx as unknown as { audioWorklet?: AudioWorklet }).audioWorklet;
    if (!worklet || typeof worklet.addModule !== 'function' || typeof AudioWorkletNode === 'undefined') {
      return false;
    }
    // Safe fallback when placeholder is unreplaced (e.g. Vitest or raw TS import)
    if (
      !TENUTO_WORKLET_BUNDLE_CODE ||
      TENUTO_WORKLET_BUNDLE_CODE.includes('__TENUTO_WORKLET_BUNDLE_PLACEHOLDER__')
    ) {
      return false;
    }
    try {
      if (!StudioAudioEngine.orchestralWorkletContexts.has(ctx)) {
        if (!StudioAudioEngine.orchestralWorkletBlobUrl) {
          const blob = new Blob([TENUTO_WORKLET_BUNDLE_CODE], { type: 'application/javascript' });
          StudioAudioEngine.orchestralWorkletBlobUrl = URL.createObjectURL(blob);
        }
        await worklet.addModule(StudioAudioEngine.orchestralWorkletBlobUrl);
        StudioAudioEngine.orchestralWorkletContexts.add(ctx);
      }

      if (this.orchestralWorkletNode) {
        try {
          this.orchestralWorkletNode.disconnect();
        } catch {
          // Ignore
        }
      }
      if (this.orchestralOutputBus && this.orchestralWorkletCtx !== ctx) {
        try {
          this.orchestralOutputBus.disconnect();
        } catch {
          // Ignore
        }
        this.orchestralOutputBus = null;
      }
      const node = new AudioWorkletNode(ctx, 'TenutoProcessor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      if (!this.orchestralOutputBus) {
        this.orchestralOutputBus = ctx.createGain();
        this.orchestralOutputBus.gain.value = 1.0;
      }
      node.connect(this.orchestralOutputBus);
      this.connectOrchestralBusToMasterAndHall(this.orchestralOutputBus);
      node.port.onmessage = (ev: MessageEvent) => {
        const msg = ev?.data;
        if (!msg) return;
        if (msg.type === ORCHESTRA_MSG_TYPES.ZONE_READY && typeof msg.requestId === 'number') {
          const resolve = this.workletZoneAckResolvers.get(msg.requestId);
          if (resolve) {
            this.workletZoneAckResolvers.delete(msg.requestId);
            resolve();
          }
        } else if (msg.type === ORCHESTRA_MSG_TYPES.STATS) {
          if (typeof msg.stats?.lastQuantumMs === 'number') {
            this.lastQuantumMs = msg.stats.lastQuantumMs;
          }
          if (typeof msg.maxQuantumMs === 'number' && msg.maxQuantumMs > this.workletMaxQuantumMs) {
            this.workletMaxQuantumMs = msg.maxQuantumMs;
          }
        }
      };
      node.port.postMessage({
        type: ORCHESTRA_MSG_TYPES.INIT,
        sampleRate: ctx.sampleRate || 48000,
        maxVoices: detectDefaultMaxVoices(),
        seatingPreset: this.seatingPreset,
        enableTrueStereoIr: false,
        useAbsoluteFrame: true,
        epochAudioFrame: Math.floor((ctx.currentTime || 0) * (ctx.sampleRate || 48000)),
      });
      this.orchestralWorkletNode = node;
      this.orchestralWorkletCtx = ctx;
      this.orchestralWorkletReady = true;
      this.workletMaxQuantumMs = 0;
      this.workletHydratedInstruments.clear();
      this.workletHydratedRegions.clear();
      for (const resolve of this.workletZoneAckResolvers.values()) {
        resolve();
      }
      this.workletZoneAckResolvers.clear();
      // Reset main-thread orchestralCore so instrument indices match fresh worklet 1-to-1
      this.orchestralCore = new OrchestralEngineCore({
        sampleRate: ctx.sampleRate || 48000,
        maxVoices: detectDefaultMaxVoices(),
        seatingPreset: this.seatingPreset,
        realtimeThread: true,
        enableTrueStereoIr: false,
      });
      return true;
    } catch {
      this.orchestralWorkletReady = false;
      return false;
    }
  }

  private static isNonHallAbletonFx(fxType: string): boolean {
    const t = fxType.toLowerCase();
    return t !== 'concert_hall' && t !== 'signalsmith_reverb';
  }

  /**
   * Shared B7 FX/Return parity guard used identically by RT (`triggerRealtimeVoice`)
   * and Offline (`renderScoreInChunks`): returns true when a `style=standard` track/event
   * carries ANY non-hall Ableton FX (all 17 effects incl. vocoder/reverb/roar/ott/delay)
   * or sends to ANY custom `return` bus carrying non-hall FX.
   */
  private static shouldBypassOrchestraCoreForTrack(
    trackDef: TrackDefinition | undefined,
    ev: AtomicEvent | undefined,
    returnDefsById: ReadonlyMap<string, TrackDefinition>
  ): boolean {
    const activeFx = AbletonAudioFxEngine.resolveActiveFxChain(trackDef, ev);
    if (activeFx.some((f) => StudioAudioEngine.isNonHallAbletonFx(f.type))) {
      return true;
    }
    if (trackDef?.sends) {
      for (const [retId, rawLvl] of Object.entries(trackDef.sends)) {
        const lvl = Number(rawLvl) || 0;
        if (lvl <= 0.001) continue;
        const retDef = returnDefsById.get(retId);
        if (!retDef) continue;
        const retFx = AbletonAudioFxEngine.resolveActiveFxChain(retDef, undefined);
        if (retFx.some((f) => StudioAudioEngine.isNonHallAbletonFx(f.type))) {
          return true;
        }
      }
    }
    return false;
  }

  private classifyEventEnginePath(
    style: string,
    patch: string,
    gridKey: string | undefined,
    sfInstrument: string | null,
    def: TrackDefinition | undefined,
    physics: AtomicEvent['physics'] | undefined
  ): NonNullable<ScheduledNoteEvent['enginePath']> {
    if (style === 'grid' || Boolean(gridKey)) {
      return 'drum';
    }
    if (
      SamplerAndDrumRackEngine.isGranulatorPatch(patch) ||
      SamplerAndDrumRackEngine.isSimplerTrack(style, patch, def)
    ) {
      return 'sampler_granulator';
    }
    // ORCHESTRAL PRECEDENCE — Checked BEFORE ContinuousSynthEngine physics heuristics
    // so orchestral `.flutter`, `.harmonics`, `.trem`, or `.preSwell` NEVER hijack into supersaw!
    const isExplicitSynthPatch = StudioAudioEngine.EXPLICIT_SYNTH_PATCH_RE.test(patch || '');
    const isExplicitOrchestralTier = Boolean(def?.soundfontTier && def.soundfontTier !== 'auto');
    const isOrchestralTrack =
      isExplicitOrchestralTier ||
      (Boolean(sfInstrument) && style !== 'synth' && !isExplicitSynthPatch);
    if (isOrchestralTrack) {
      return 'orchestra';
    }
    if (ContinuousSynthEngine.isContinuousSynthPatch(patch, style, physics)) {
      return 'continuous_synth';
    }
    if (
      patch.includes('wavetable') ||
      patch.includes('supersaw') ||
      patch.includes('flutter') ||
      AbletonSynthSuite.isSupportedPatch(patch)
    ) {
      return 'ableton_synth';
    }
    return 'legacy_fallback';
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || (this.ctx.state as string) === 'closed') {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
      this.rebuildMasterChain(this.ctx);
    } else if (!this.masterGain || !this.dryBus || !this.drumBus) {
      this.rebuildMasterChain(this.ctx);
    } else {
      this.masterGain.gain.setValueAtTime(
        0.48 * this.masterVolumeScalar,
        this.ctx.currentTime || 0
      );
    }
    return this.ctx;
  }

  /**
   * Synchronously creates and unlocks the WebAudio `AudioContext` inside the immediate
   * DOM click/keydown user-gesture stack frame before any `await` boundary can expire
   * Chrome/Safari/Electron user-activation permissions.
   */
  public unlockAudioContext(): AudioContext | null {
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
        const resumePromise = ctx.resume();
        if (resumePromise && typeof resumePromise.catch === 'function') {
          resumePromise.catch(() => {});
        }
      }
      if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const silentSrc = ctx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(ctx.destination);
        silentSrc.start(0);
      }
      return ctx;
    } catch {
      return null;
    }
  }

  /**
   * Builds a strictly feed-forward master bus DAG:
   *   Voices -> dryBus  ----(dry)----> masterGain -> compressor -> destination
   *                \---(send)---> reverbSendBus -> reverbNode -> reverbWetGain -^
   *   Drums  -> drumBus ---(dry)----> masterGain
   *                \---(room)---> reverbSendBus
   * Because masterGain and reverbWetGain NEVER connect back to dryBus or drumBus,
   * positive feedback loops are structurally impossible.
   */
  private rebuildMasterChain(ctx: AudioContext): void {
    try {
      this.dryBus?.disconnect();
      this.drumBus?.disconnect();
      this.reverbSendBus?.disconnect();
      this.reverbNode?.disconnect();
      this.reverbWetGain?.disconnect();
      this.masterGain?.disconnect();
      this.masterDcFilter?.disconnect();
      this.compressorNode?.disconnect();
      this.masterAnalyser?.disconnect();
      this.dryAnalyser?.disconnect();
      this.drumAnalyser?.disconnect();
    } catch {
      // Ignore disconnect errors on old nodes
    }

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.48 * this.masterVolumeScalar;

    let masterOutputNode: AudioNode = this.masterGain;
    if (typeof ctx.createBiquadFilter === 'function') {
      const dcFilter = ctx.createBiquadFilter();
      dcFilter.type = 'highpass';
      const now = ctx.currentTime || 0;
      dcFilter.frequency?.setValueAtTime?.(22, now);
      dcFilter.Q?.setValueAtTime?.(0.707, now);
      this.masterGain.connect(dcFilter);
      masterOutputNode = dcFilter;
      this.masterDcFilter = dcFilter;
    } else {
      this.masterDcFilter = null;
    }

    if (typeof (ctx as unknown as { createDynamicsCompressor?: unknown }).createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      const now = ctx.currentTime || 0;
      comp.threshold?.setValueAtTime?.(-2.4, now);
      comp.knee?.setValueAtTime?.(6, now);
      comp.ratio?.setValueAtTime?.(12.0, now);
      comp.attack?.setValueAtTime?.(0.002, now);
      comp.release?.setValueAtTime?.(0.18, now);
      comp.connect(ctx.destination);
      masterOutputNode.connect(comp);
      this.compressorNode = comp;
    } else {
      masterOutputNode.connect(ctx.destination);
      this.compressorNode = null;
    }

    this.dryBus = ctx.createGain();
    this.dryBus.gain.value = 1.0;
    this.dryBus.connect(this.masterGain);

    this.drumBus = ctx.createGain();
    this.drumBus.gain.value = 1.0;
    this.drumBus.connect(this.masterGain);

    // Attach lightweight real-time AnalyserNode taps so F12 logs show live hardware dBFS/Peak/RMS
    if (typeof (ctx as unknown as { createAnalyser?: unknown }).createAnalyser === 'function') {
      try {
        this.masterAnalyser = ctx.createAnalyser();
        this.masterAnalyser.fftSize = 256;
        (this.compressorNode ?? this.masterGain).connect(this.masterAnalyser);

        this.dryAnalyser = ctx.createAnalyser();
        this.dryAnalyser.fftSize = 256;
        this.dryBus.connect(this.dryAnalyser);

        this.drumAnalyser = ctx.createAnalyser();
        this.drumAnalyser.fftSize = 256;
        this.drumBus.connect(this.drumAnalyser);
      } catch {
        this.masterAnalyser = null;
        this.dryAnalyser = null;
        this.drumAnalyser = null;
      }
    } else {
      this.masterAnalyser = null;
      this.dryAnalyser = null;
      this.drumAnalyser = null;
    }

    this.reverbSendBus = ctx.createGain();
    this.reverbSendBus.gain.value = 0.14;

    if (typeof (ctx as unknown as { createConvolver?: unknown }).createConvolver === 'function') {
      this.reverbNode = this.createImpulseReverb(ctx, 0.95, 3.2);
      this.reverbWetGain = ctx.createGain();
      this.reverbWetGain.gain.value = 0.18;

      this.dryBus.connect(this.reverbSendBus);
      const drumRoom = ctx.createGain();
      drumRoom.gain.value = 0.08;
      this.drumBus.connect(drumRoom);
      drumRoom.connect(this.reverbSendBus);

      this.reverbSendBus.connect(this.reverbNode);
      this.reverbNode.connect(this.reverbWetGain);
      this.reverbWetGain.connect(this.masterGain);
    } else {
      this.reverbNode = null;
      this.reverbWetGain = null;
    }

    // Reconnect persistent orchestral & SpessaSynth worklet output buses to master + native hall send
    if (this.orchestralOutputBus && this.orchestralWorkletCtx === ctx) {
      this.connectOrchestralBusToMasterAndHall(this.orchestralOutputBus);
    }
    if (this.spessaOutputBus && this.spessaLiveAttachedCtx === ctx) {
      this.connectOrchestralBusToMasterAndHall(this.spessaOutputBus);
    }
  }

  private readAnalyserStats(analyser: AnalyserNode | null): {
    peak: number;
    rms: number;
    nanCount: number;
  } {
    if (!analyser || typeof analyser.getFloatTimeDomainData !== 'function') {
      return { peak: 0, rms: 0, nanCount: 0 };
    }
    try {
      const bins = analyser.fftSize || 256;
      if (this.analyserScratch.length < bins) {
        this.analyserScratch = new Float32Array(bins);
      }
      analyser.getFloatTimeDomainData(this.analyserScratch);
      let peak = 0;
      let sumSq = 0;
      let nanCount = 0;
      for (let i = 0; i < bins; i++) {
        const v = this.analyserScratch[i];
        if (!Number.isFinite(v)) {
          nanCount++;
          continue;
        }
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        sumSq += v * v;
      }
      return {
        peak,
        rms: Math.sqrt(sumSq / bins),
        nanCount,
      };
    } catch {
      return { peak: 0, rms: 0, nanCount: 0 };
    }
  }

  private sampleHardwareSignalTelemetry(
    nowCtxSec: number,
    playheadSec: number,
    measure: number,
    beat: number
  ): void {
    if (!this.masterAnalyser) return;
    const master = this.readAnalyserStats(this.masterAnalyser);
    const dry = this.readAnalyserStats(this.dryAnalyser);
    const drum = this.readAnalyserStats(this.drumAnalyser);
    const compRed =
      this.compressorNode && typeof this.compressorNode.reduction === 'number'
        ? this.compressorNode.reduction
        : 0;

    // Count how many scheduled voices are actively sounding right now (startTime <= nowCtxSec <= endTime - 0.15)
    let audibleVoices = 0;
    for (const meta of this.activeVoiceMeta.values()) {
      if (meta.startTime <= nowCtxSec + 0.01 && meta.endTime - 0.25 >= nowCtxSec) {
        audibleVoices++;
      }
    }

    const masterDb =
      master.peak <= 0.000001 ? -120 : Math.round(20 * Math.log10(master.peak) * 10) / 10;

    playbackDiag.recordSignalSample({
      playheadSec,
      measure,
      beat,
      masterPeak: master.peak,
      masterRms: master.rms,
      masterDb,
      dryPeak: dry.peak,
      dryRms: dry.rms,
      drumPeak: drum.peak,
      compReductionDb: compRed,
      nanSamples: master.nanCount + dry.nanCount + drum.nanCount,
      activeVoices: this.activeVoices.size,
      audibleVoices,
    });
  }

  /**
   * Generates a warm, wood-paneled Concertgebouw Hall stereo impulse response:
   * - Discrete lateral early reflections at 19ms, 34ms, 53ms, and 79ms
   * - Exponentially damped 2.1s diffuse tail filtered through a warm 2.4kHz low-pass filter
   *   so strings, brass, and woodwinds blend into a lush acoustic room with zero metallic fizz.
   */
  private createImpulseReverb(ctx: BaseAudioContext, seconds: number = 2.1, decay: number = 3.4): ConvolverNode {
    const convolver = ctx.createConvolver();
    const rate = ctx.sampleRate || 44100;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);

    const earlyReflections = [
      { delaySec: 0.019, gainL: 0.24, gainR: 0.16 },
      { delaySec: 0.034, gainL: 0.15, gainR: 0.22 },
      { delaySec: 0.053, gainL: 0.18, gainR: 0.14 },
      { delaySec: 0.079, gainL: 0.12, gainR: 0.16 },
    ];

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp1 = 0;
      let lp2 = 0;
      const preDelaySamples = Math.floor(0.015 * rate);

      for (let i = preDelaySamples; i < length; i++) {
        const progress = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
        const rawNoise = Math.random() * 2 - 1;
        // Progressive air-absorption low-pass filter: darker as tail decays
        const cutoffAlpha = Math.max(0.06, 0.28 * (1 - 0.65 * progress));
        lp1 += cutoffAlpha * (rawNoise - lp1);
        lp2 += cutoffAlpha * (lp1 - lp2);
        data[i] = lp2 * Math.pow(1 - progress, decay) * 0.26;
      }

      for (const er of earlyReflections) {
        const idx = Math.floor(er.delaySec * rate);
        if (idx < length) {
          data[idx] += ch === 0 ? er.gainL : er.gainR;
        }
      }
    }

    convolver.buffer = impulse;
    return convolver;
  }

  public setTrackVolume(trackId: string, volumeMidi: number): void {
    this.trackVolumes.set(trackId, Math.max(0, Math.min(127, volumeMidi)));
  }

  public setTrackPan(trackId: string, panValue: number): void {
    this.trackPans.set(trackId, Math.max(-1, Math.min(1, panValue)));
  }

  public getTrackPan(trackId: string): number {
    return this.trackPans.get(trackId) ?? 0;
  }

  public toggleTrackArm(trackId: string): boolean {
    if (this.armedTracks.has(trackId)) {
      this.armedTracks.delete(trackId);
      return false;
    }
    this.armedTracks.add(trackId);
    return true;
  }

  public getArmedTracks(): string[] {
    return Array.from(this.armedTracks);
  }

  public setGroupVolume(groupId: string, volumeMidi: number): void {
    this.groupVolumes.set(groupId, Math.max(0, Math.min(127, volumeMidi)));
  }

  public getGroupVolume(groupId: string): number {
    return this.groupVolumes.get(groupId) ?? 100;
  }

  public toggleGroupMute(groupId: string): boolean {
    if (this.mutedGroups.has(groupId)) {
      this.mutedGroups.delete(groupId);
      return false;
    }
    this.mutedGroups.add(groupId);
    return true;
  }

  public toggleGroupSolo(groupId: string): boolean {
    if (this.soloedGroups.has(groupId)) {
      this.soloedGroups.delete(groupId);
      return false;
    }
    this.soloedGroups.add(groupId);
    return true;
  }

  public getMutedGroups(): string[] {
    return Array.from(this.mutedGroups);
  }

  public getSoloedGroups(): string[] {
    return Array.from(this.soloedGroups);
  }

  public setSidechainTapMode(mode: 'pre_fx' | 'post_fx' | 'post_mixer'): void {
    this.sidechainTapMode = mode;
  }

  public getSidechainTapMode(): 'pre_fx' | 'post_fx' | 'post_mixer' {
    return this.sidechainTapMode;
  }

  /**
   * Computes the sidechain ducking gain scalar (in [0.22, 1.0]) at `noteStartSec`
   * when a sidechain trigger transient fires near `noteStartSec`:
   * - `'pre_fx'`: Fixed raw trigger velocity (ignores source track fader and mute)
   * - `'post_fx'`: Scaled by source event velocity & FX drive (ignores source track fader)
   * - `'post_mixer'`: Scaled by source track fader volume (and disabled if source track is muted)
   */
  public computeSidechainDuckScalar(
    noteStartSec: number,
    triggerEvents: Array<{
      timeSec: number;
      velocity: number;
      sourceTrackVol: number;
      sourceMuted: boolean;
      kind?: 'kick' | 'snare';
    }>,
    tapMode: 'pre_fx' | 'post_fx' | 'post_mixer' = this.sidechainTapMode,
    options?: {
      mode?: 'standard' | 'ghost_vca';
      isFastHighpassedLead?: boolean;
    }
  ): number {
    if (triggerEvents.length === 0) return 1.0;

    const isGhostVca = options?.mode === 'ghost_vca';
    let maxDuckDepth = 0;

    for (const trig of triggerEvents) {
      const dt = noteStartSec - trig.timeSec;
      if (isGhostVca) {
        const recoverySec = options?.isFastHighpassedLead
          ? 0.04
          : trig.kind === 'snare'
            ? 0.115
            : 0.075;
        if (dt >= -0.002 && dt <= recoverySec) {
          if (tapMode === 'post_mixer' && trig.sourceMuted) continue;
          let triggerStrength = Math.max(0.35, Math.min(1.0, trig.velocity / 127));
          if (tapMode === 'pre_fx') {
            triggerStrength = Math.max(0.85, triggerStrength);
          } else if (tapMode === 'post_mixer') {
            triggerStrength *= Math.max(0, Math.min(1.27, trig.sourceTrackVol / 100));
          }

          let envelope = 0;
          if (dt < 0) {
            // 2ms linear lookahead pre-transient ramp [-2ms, 0ms]
            envelope = Math.max(0, Math.min(1, (dt + 0.002) / 0.002));
          } else if (dt <= 0.004) {
            envelope = 1.0;
          } else {
            const progress = Math.max(
              0,
              Math.min(1, (dt - 0.004) / Math.max(0.005, recoverySec - 0.004))
            );
            // Smooth S-curve cosine recovery
            envelope = 0.5 * (1 + Math.cos(Math.PI * progress));
          }

          const depth = 0.996 * triggerStrength * envelope;
          if (depth > maxDuckDepth) {
            maxDuckDepth = depth;
          }
        }
        continue;
      }

      if (dt >= -0.01 && dt <= 0.24) {
        if (tapMode === 'post_mixer' && trig.sourceMuted) continue;

        let triggerStrength = Math.max(0.2, Math.min(1.0, trig.velocity / 127));
        if (tapMode === 'pre_fx') {
          triggerStrength = Math.max(0.65, triggerStrength);
        } else if (tapMode === 'post_mixer') {
          triggerStrength *= Math.max(0, Math.min(1.27, trig.sourceTrackVol / 100));
        }

        // Fast attack (0..15ms) and exponential release (15..240ms)
        const envelope = dt <= 0.015 ? 1.0 : Math.exp(-(dt - 0.015) / 0.11);
        const depth = 0.68 * triggerStrength * envelope;
        if (depth > maxDuckDepth) {
          maxDuckDepth = depth;
        }
      }
    }

    return Math.max(isGhostVca ? 0.004 : 0.22, 1.0 - maxDuckDepth);
  }

  public setTrackSend(
    trackId: string,
    returnBusId: string,
    level: number,
    mode: SendTapMode = 'post'
  ): void {
    this.routingMatrix.registerTrackSend(trackId, returnBusId, level, mode);
    let map = this.trackSends.get(trackId);
    if (!map) {
      map = new Map();
      this.trackSends.set(trackId, map);
    }
    map.set(returnBusId, { level: Math.max(0, Math.min(1, level)), mode });
  }

  public getTrackSend(
    trackId: string,
    returnBusId: string
  ): { level: number; mode: SendTapMode } | undefined {
    return this.trackSends.get(trackId)?.get(returnBusId);
  }

  /**
   * Computes deterministic Peak and RMS meter levels (in dBFS, -60 to +6 dB) and normalized
   * meter fill (0..1) for each track at `currentQuarterBeat`.
   */
  public getTrackMeterLevels(
    score: CompiledScore | null,
    currentQuarterBeat: number = 0
  ): Record<string, { peakDb: number; rmsDb: number; peakNorm: number; rmsNorm: number; clipping: boolean }> {
    const levels: Record<
      string,
      { peakDb: number; rmsDb: number; peakNorm: number; rmsNorm: number; clipping: boolean }
    > = {};
    if (!score) return levels;

    const currentWhole = Math.max(0, currentQuarterBeat / 4);

    // O(log E + K) cached interval index query instead of full O(E) scan per frame
    let timeIndex = this.meterIndexCache.get(score.events);
    if (!timeIndex) {
      timeIndex = buildInternalEventTimeIndex(score.events);
      this.meterIndexCache.set(score.events, timeIndex);
    }

    const activeEnergyByTrack = new Map<string, number>();
    queryInternalEventTimeIndex(
      timeIndex,
      currentWhole - 0.08,
      currentWhole + 0.02,
      (ev, st, dur) => {
        if (currentWhole >= st - 0.02 && currentWhole <= st + dur + 0.08) {
          const vel = (ev.physics?.velocity ?? 90) / 127;
          const progress = Math.max(0, Math.min(1, (currentWhole - st) / Math.max(0.05, dur)));
          const decay = Math.exp(-progress * 1.4);
          const tId = ev.trackId || 'pno';
          activeEnergyByTrack.set(tId, (activeEnergyByTrack.get(tId) || 0) + vel * decay);
        }
      }
    );

    for (const def of score.defs) {
      const isMuted =
        this.mutedTracks.has(def.id) ||
        (this.soloedTracks.size > 0 && !this.soloedTracks.has(def.id));

      if (isMuted) {
        levels[def.id] = { peakDb: -60, rmsDb: -60, peakNorm: 0, rmsNorm: 0, clipping: false };
        continue;
      }

      const volMidi = this.trackVolumes.get(def.id) ?? def.volume ?? 100;
      const faderScalar = (volMidi / 100) * this.masterVolumeScalar;
      const activeEnergy = activeEnergyByTrack.get(def.id) || 0;

      if (!this.isPlaying && activeEnergy === 0) {
        // Static preview level based on track fader volume when idle
        const idleNorm = Math.max(0, Math.min(1, (volMidi / 127) * 0.65));
        const idleDb = idleNorm > 0.01 ? Math.max(-48, Math.round(20 * Math.log10(idleNorm))) : -60;
        levels[def.id] = {
          peakDb: idleDb,
          rmsDb: Math.max(-60, idleDb - 4),
          peakNorm: idleNorm,
          rmsNorm: idleNorm * 0.78,
          clipping: idleDb > 0,
        };
        continue;
      }

      const peakLinear = Math.min(1.4, activeEnergy * faderScalar);
      const rmsLinear = peakLinear * 0.72;
      const peakDb =
        peakLinear > 0.001 ? Math.max(-60, Math.min(6, Number((20 * Math.log10(peakLinear)).toFixed(1)))) : -60;
      const rmsDb =
        rmsLinear > 0.001 ? Math.max(-60, Math.min(6, Number((20 * Math.log10(rmsLinear)).toFixed(1)))) : -60;
      const peakNorm = Math.max(0, Math.min(1, (peakDb + 60) / 66));
      const rmsNorm = Math.max(0, Math.min(1, (rmsDb + 60) / 66));

      levels[def.id] = {
        peakDb,
        rmsDb,
        peakNorm,
        rmsNorm,
        clipping: peakDb > 0.0,
      };
    }

    return levels;
  }

  public setLoop(loop: boolean): void {
    this.isLooping = loop;
  }

  public setMetronomeEnabled(enabled: boolean): void {
    this.isMetronomeEnabled = Boolean(enabled);
  }

  public getMetronomeEnabled(): boolean {
    return this.isMetronomeEnabled;
  }

  public setCountInBars(bars: number): void {
    this.countInBars = Math.max(0, Math.min(8, Math.round(bars)));
  }

  public getCountInBars(): number {
    return this.countInBars;
  }

  private safeParamTime(ctx: BaseAudioContext, timeSec: number): number {
    const now = Number.isFinite(ctx.currentTime) ? Math.max(0, ctx.currentTime) : 0;
    return Number.isFinite(timeSec) ? Math.max(now, timeSec) : now;
  }

  private safeExpRamp(
    ctx: BaseAudioContext,
    param: AudioParam,
    value: number,
    endTimeSec: number,
    minTimeSec?: number
  ): void {
    const safeVal = Number.isFinite(value) ? Math.max(0.0001, value) : 0.0001;
    const minT =
      minTimeSec !== undefined && Number.isFinite(minTimeSec)
        ? this.safeParamTime(ctx, minTimeSec)
        : this.safeParamTime(ctx, 0);
    const safeT = Number.isFinite(endTimeSec) ? Math.max(minT, endTimeSec) : minT;
    param.exponentialRampToValueAtTime(safeVal, safeT);
  }

  private logThrottledSchedulerError(contextLabel: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    const key = `${contextLabel}:${msg}`;
    if (this.schedulerWarnedErrors.has(key)) return;
    this.schedulerWarnedErrors.add(key);
    console.warn(`[Tenuto Scheduler] Isolated error in ${contextLabel}: ${msg}`);
  }

  private scheduleMetronomeClick(
    ctx: BaseAudioContext,
    startSec: number,
    frequencyHz: number,
    isDownbeat: boolean
  ): void {
    if (!this.masterGain) return;
    const t0 = this.safeParamTime(ctx, startSec);
    const safeFreq = Number.isFinite(frequencyHz) ? Math.max(40, frequencyHz) : 880;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = isDownbeat ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(safeFreq, t0);
    this.safeExpRamp(ctx, osc.frequency, safeFreq * 0.65, t0 + 0.032, t0);

    const peak = isDownbeat ? 0.35 : 0.2;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + 0.002);
    this.safeExpRamp(ctx, gain.gain, 0.0001, t0 + 0.038, t0 + 0.002);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t0 + 0.045);
  }

  public toggleTrackMute(trackId: string): boolean {
    if (this.mutedTracks.has(trackId)) {
      this.mutedTracks.delete(trackId);
      return false;
    }
    this.mutedTracks.add(trackId);
    return true;
  }

  public toggleTrackSolo(trackId: string): boolean {
    if (this.soloedTracks.has(trackId)) {
      this.soloedTracks.delete(trackId);
      return false;
    }
    this.soloedTracks.add(trackId);
    return true;
  }

  public getMutedTracks(): string[] {
    return Array.from(this.mutedTracks);
  }

  public getSoloedTracks(): string[] {
    return Array.from(this.soloedTracks);
  }

  public setArrangementLoopRange(startMeasure: number | null, endMeasure: number | null): void {
    if (startMeasure !== null && endMeasure !== null && startMeasure >= 1 && endMeasure >= startMeasure) {
      this.loopStartMeasure = Math.round(startMeasure);
      this.loopEndMeasure = Math.round(endMeasure);
    } else {
      this.loopStartMeasure = null;
      this.loopEndMeasure = null;
    }
  }

  public getArrangementLoopRange(): { startMeasure: number | null; endMeasure: number | null } {
    return {
      startMeasure: this.loopStartMeasure,
      endMeasure: this.loopEndMeasure,
    };
  }

  /**
   * Starts or seeks playback from a specific 1-based `measureNumber` (and optionally stops at `endMeasure`).
   */
  public async seekToMeasure(
    score: CompiledScore,
    measureNumber: number,
    endMeasure?: number | null
  ): Promise<void> {
    const startWholeOffset = Math.max(0, measureNumber - 1);
    const maxWholeOffset =
      endMeasure && endMeasure >= measureNumber ? endMeasure : Infinity;

    const shiftedEvents: AtomicEvent[] = [];
    for (const ev of score.events) {
      const st = ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0;
      if (st + 1e-6 >= startWholeOffset && st < maxWholeOffset - 1e-6) {
        const shiftedWhole = Math.max(0, st - startWholeOffset);
        shiftedEvents.push({
          ...ev,
          startTime: {
            numerator: Math.round(shiftedWhole * 1920),
            denominator: 1920,
          },
        });
      }
    }

    const subScore: CompiledScore = {
      ...score,
      events: shiftedEvents,
    };
    await this.playScore(subScore);
  }

  public wholeNoteToSeconds(
    wholeNote: number,
    baseTempo: number,
    tempoMap?: Array<{ startWhole: number; tempo: number }>,
    rubato?: RubatoSegment[]
  ): number {
    if (!Number.isFinite(wholeNote) || wholeNote <= 0) return 0;

    if (rubato && rubato.length > 0) {
      const sorted = [...rubato].sort((a, b) => a.startWhole - b.startWhole);
      let elapsed = 0;
      let cursor = 0;
      let currentBpm = baseTempo > 0 ? baseTempo : 120;

      for (const seg of sorted) {
        if (wholeNote <= cursor) break;
        if (seg.startWhole > cursor) {
          const preSpan = Math.min(wholeNote, seg.startWhole) - cursor;
          elapsed += preSpan * (240 / currentBpm);
          cursor += preSpan;
        }
        if (wholeNote <= seg.startWhole) break;
        const segSpan = Math.max(1e-6, seg.endWhole - seg.startWhole);
        const wInSeg = Math.min(wholeNote, seg.endWhole) - seg.startWhole;
        if (wInSeg > 0) {
          elapsed += integrateLinearTempoRampSeconds(wInSeg, seg.b0, seg.b1, segSpan);
          cursor = Math.min(wholeNote, seg.endWhole);
        }
        currentBpm = seg.b1 > 0 ? seg.b1 : currentBpm;
      }

      if (wholeNote > cursor) {
        elapsed += (wholeNote - cursor) * (240 / currentBpm);
      }
      return elapsed;
    }

    if (!tempoMap || tempoMap.length === 0) {
      return wholeNote * ((60 / baseTempo) * 4);
    }

    let elapsedSec = 0;
    let cursorWhole = 0;
    let currentTempo = baseTempo;

    for (let i = 0; i < tempoMap.length; i++) {
      const entry = tempoMap[i];
      if (entry.startWhole <= cursorWhole) {
        currentTempo = entry.tempo > 0 ? entry.tempo : currentTempo;
        continue;
      }
      if (wholeNote <= entry.startWhole) {
        break;
      }
      const segWhole = entry.startWhole - cursorWhole;
      elapsedSec += segWhole * ((60 / currentTempo) * 4);
      cursorWhole = entry.startWhole;
      currentTempo = entry.tempo > 0 ? entry.tempo : currentTempo;
    }

    if (wholeNote > cursorWhole) {
      elapsedSec += (wholeNote - cursorWhole) * ((60 / currentTempo) * 4);
    }
    return elapsedSec;
  }

  /**
   * Piecewise inverse of `wholeNoteToSeconds`: converts elapsed playback time (`elapsedSec`)
   * back into exact whole-note score position across any number of `meta @{ tempo: ... }` or `rubato` ramps.
   */
  public secondsToWholeNote(
    elapsedSec: number,
    baseTempo: number,
    tempoMap?: Array<{ startWhole: number; tempo: number }>,
    rubato?: RubatoSegment[]
  ): number {
    if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 0;
    const safeBaseTempo = baseTempo > 0 ? baseTempo : 120;

    if (rubato && rubato.length > 0) {
      const sorted = [...rubato].sort((a, b) => a.startWhole - b.startWhole);
      let remainingSec = elapsedSec;
      let cursorWhole = 0;
      let currentBpm = safeBaseTempo;

      for (const seg of sorted) {
        if (seg.startWhole > cursorWhole) {
          const preSpan = seg.startWhole - cursorWhole;
          const preSec = preSpan * (240 / currentBpm);
          if (remainingSec <= preSec) {
            return cursorWhole + remainingSec / (240 / currentBpm);
          }
          remainingSec -= preSec;
          cursorWhole = seg.startWhole;
        }
        const segSpan = Math.max(1e-6, seg.endWhole - seg.startWhole);
        const segSec = integrateLinearTempoRampSeconds(segSpan, seg.b0, seg.b1, segSpan);
        if (remainingSec <= segSec) {
          return seg.startWhole + invertLinearTempoRampWhole(remainingSec, seg.b0, seg.b1, segSpan);
        }
        remainingSec -= segSec;
        cursorWhole = seg.endWhole;
        currentBpm = seg.b1 > 0 ? seg.b1 : currentBpm;
      }

      return cursorWhole + remainingSec / (240 / currentBpm);
    }

    if (!tempoMap || tempoMap.length === 0) {
      return elapsedSec / ((60 / safeBaseTempo) * 4);
    }

    let remainingSec = elapsedSec;
    let cursorWhole = 0;
    let currentTempo = safeBaseTempo;

    for (let i = 0; i < tempoMap.length; i++) {
      const entry = tempoMap[i];
      if (entry.startWhole <= cursorWhole) {
        currentTempo = entry.tempo > 0 ? entry.tempo : currentTempo;
        continue;
      }
      const segWhole = entry.startWhole - cursorWhole;
      const secPerWhole = (60 / currentTempo) * 4;
      const segSec = segWhole * secPerWhole;

      if (remainingSec <= segSec) {
        return cursorWhole + remainingSec / secPerWhole;
      }

      remainingSec -= segSec;
      cursorWhole = entry.startWhole;
      currentTempo = entry.tempo > 0 ? entry.tempo : currentTempo;
    }

    const finalSecPerWhole = (60 / currentTempo) * 4;
    return cursorWhole + remainingSec / finalSecPerWhole;
  }

  /**
   * Returns the active tempo (BPM) at a given whole-note position in the score.
   */
  public getTempoAtWholeNote(
    wholeNote: number,
    baseTempo: number,
    tempoMap?: Array<{ startWhole: number; tempo: number }>
  ): number {
    let activeTempo = baseTempo > 0 ? baseTempo : 120;
    if (!tempoMap || tempoMap.length === 0) return activeTempo;

    for (let i = 0; i < tempoMap.length; i++) {
      const entry = tempoMap[i];
      if (wholeNote + 1e-6 >= entry.startWhole && entry.tempo > 0) {
        activeTempo = entry.tempo;
      } else if (wholeNote + 1e-6 < entry.startWhole) {
        break;
      }
    }
    return activeTempo;
  }

  public calculateScoreDuration(score: CompiledScore): { totalQuarterBeats: number; totalSeconds: number } {
    const tempo = Number(score.meta?.tempo) || 120;
    const rubato = score.meta?.rubato;
    let maxLogicalWhole = 0;
    let maxPhysicalWhole = 0;
    let maxChronoEndSec = 0;

    for (const ev of score.events) {
      const isChrono =
        ev.duration?.timebase === 'seconds' ||
        ev.startTimeChronoSec !== undefined ||
        ev.durationChronoSec !== undefined;
      if (isChrono) {
        const cStart = ev.startTimeChronoSec ?? 0;
        const cDurBase =
          ev.durationChronoSec ??
          (ev.duration?.chronoSeconds
            ? ev.duration.chronoSeconds.numerator /
              Math.max(1, ev.duration.chronoSeconds.denominator)
            : 0.5);
        const cDur = ev.physics?.fermata ? cDurBase * 1.65 : cDurBase;
        if (cStart + cDur > maxChronoEndSec) {
          maxChronoEndSec = cStart + cDur;
        }
      }

      const start = ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0;
      const dur = ev.duration ? ev.duration.numerator / ev.duration.denominator : 0.25;
      if (Number.isFinite(start) && Number.isFinite(dur)) {
        if (start + dur > maxLogicalWhole) {
          maxLogicalWhole = start + dur;
        }
        if (!isChrono) {
          const physicalDur = ev.physics?.fermata ? dur * 1.65 : dur;
          if (start + physicalDur > maxPhysicalWhole) {
            maxPhysicalWhole = start + physicalDur;
          }
        }
      }
    }

    if (maxLogicalWhole <= 0) maxLogicalWhole = 0.25;
    const metricalSeconds =
      maxPhysicalWhole > 0
        ? this.wholeNoteToSeconds(maxPhysicalWhole, tempo, score.meta?.tempoMap, rubato)
        : 0;
    const totalSeconds = Math.max(
      metricalSeconds,
      maxChronoEndSec,
      this.wholeNoteToSeconds(0.25, tempo, score.meta?.tempoMap, rubato)
    );
    return {
      totalQuarterBeats: Math.max(
        maxLogicalWhole * 4,
        this.secondsToWholeNote(maxChronoEndSec, tempo, score.meta?.tempoMap, rubato) * 4
      ),
      totalSeconds,
    };
  }

  /**
   * Evaluates a note's MPE (MIDI Polyphonic Expression) `bend` (semitones), `slide` (0..127),
   * and `pressure` (0..127) breakpoint arrays at normalized note progress `u` in `[0, 1]`.
   */
  public static evaluateMpeAtNormalizedTime(
    mpe: { bend?: number[]; slide?: number[]; pressure?: number[] } | undefined,
    u: number
  ): { bendSemitones: number; slideNorm: number; pressureScalar: number } {
    if (!mpe) {
      return { bendSemitones: 0, slideNorm: 0.5, pressureScalar: 1.0 };
    }

    const interpArray = (arr: number[] | undefined, fallback: number): number => {
      if (!arr || arr.length === 0) return fallback;
      if (arr.length === 1) return arr[0];
      const clampedU = Math.max(0, Math.min(1, u));
      const scaled = clampedU * (arr.length - 1);
      const idx0 = Math.floor(scaled);
      const idx1 = Math.min(arr.length - 1, idx0 + 1);
      const frac = scaled - idx0;
      return arr[idx0] + (arr[idx1] - arr[idx0]) * frac;
    };

    const bendSemitones = Math.max(-24, Math.min(24, interpArray(mpe.bend, 0)));
    const slideRaw = Math.max(0, Math.min(127, interpArray(mpe.slide, 64)));
    const pressureRaw = Math.max(0, Math.min(127, interpArray(mpe.pressure, 90)));

    return {
      bendSemitones,
      slideNorm: slideRaw / 127,
      pressureScalar: 0.5 + 0.65 * (pressureRaw / 127),
    };
  }

  private buildScheduledTimeline(score: CompiledScore): ScheduledNoteEvent[] {
    const tempo = Number(score.meta?.tempo) || 120;
    const tempoMap = score.meta?.tempoMap;
    const secPerWholeNote = (60 / tempo) * 4;
    const defsById = new Map<string, TrackDefinition>();
    const trackOrderById = new Map<string, number>();
    score.defs.forEach((d, idx) => {
      defsById.set(d.id, d);
      trackOrderById.set(d.id, idx);
    });

    this.routingMatrix.clear();
    const activeSeating = normalizeSeatingPreset(score.meta?.seating ?? this.seatingPreset);
    let hasOrchestralDefs = false;
    for (const d of score.defs) {
      this.routingMatrix.createBus(SpatialAudioMatrix.toBusUri(d.id));
    }
    for (const d of score.defs) {
      const defSf = resolveSoundfontInstrument(d.id, d.name, d.patch, d.style, false);
      const isOrchDef =
        Boolean(d.soundfontTier && d.soundfontTier !== 'auto') ||
        (Boolean(defSf) && (d.style || 'standard').toLowerCase() !== 'synth' && !StudioAudioEngine.EXPLICIT_SYNTH_PATCH_RE.test(d.patch || ''));
      if (isOrchDef && (d.style || '').toLowerCase() !== 'grid') {
        if (!hasOrchestralDefs) {
          this.routingMatrix.registerConcertHallBuses();
          hasOrchestralDefs = true;
        }
        const secId = resolveSectionFromTrackMeta(d.id, d.name, defSf ?? undefined, d.patch);
        const spec = getSectionStageSpec(secId, activeSeating);
        const ism = computeSectionIsmReflections(spec.pos, 48000);
        const dr = computeDirectReverbScaling(ism.directDistanceM, spec.diffuseSendBias);
        try {
          this.routingMatrix.registerOrchestralTrackHallSends(
            d.id,
            { x: spec.pos.x, y: spec.pos.y, z: spec.pos.z, section: secId, preset: activeSeating },
            { erSend: dr.earlyReflectionSend, lateSend: dr.lateReverbSend },
            'post'
          );
        } catch {
          // Ignore routing error
        }
      }
      if (d.sends) {
        for (const [retId, sendLvl] of Object.entries(d.sends)) {
          try {
            const override = this.trackSends.get(d.id)?.get(retId);
            this.routingMatrix.registerTrackSend(
              d.id,
              retId,
              override ? override.level : sendLvl,
              override ? override.mode : 'post'
            );
          } catch {
            // Ignore circular send route
          }
        }
      }
    }

    const numTracks = Math.max(1, score.defs.length);
    this.polyphonyScalar =
      numTracks >= 10
        ? 0.62
        : numTracks >= 6
          ? 0.7
          : numTracks >= 4
            ? 0.76
            : numTracks >= 2
              ? 0.85
              : 0.95;

    const automationLanes =
      score.automationLanes && score.automationLanes.length > 0
        ? score.automationLanes
        : compileAutomationLanes(score.events);
    const lanesByTrackAndParam = new Map<string, AutomationLane>();
    for (const lane of automationLanes) {
      lanesByTrackAndParam.set(`${lane.trackId}::${lane.param}`, lane);
    }

    const groovesById = new Map<string, any>();
    if (score.grooves) {
      for (const g of score.grooves) {
        groovesById.set(g.id, g);
      }
    }

    const groupsById = new Map<string, any>();
    for (const g of score.groups || []) {
      groupsById.set(g.id, g);
    }
    const activeTapMode =
      (score.meta?.sidechainTap as 'pre_fx' | 'post_fx' | 'post_mixer') || this.sidechainTapMode;
    const activeSidechainMode = score.meta?.sidechainMode || 'standard';
    const rubato = score.meta?.rubato;

    const sidechainSourceId = score.meta?.sidechain?.toLowerCase();
    const sidechainTriggers: Array<{
      timeSec: number;
      velocity: number;
      sourceTrackVol: number;
      sourceMuted: boolean;
      kind?: 'kick' | 'snare';
    }> = [];

    if (sidechainSourceId) {
      for (const ev of score.events) {
        if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer) continue;
        const tId = ev.trackId || 'pno';
        const def = defsById.get(tId);
        const matchesSource =
          tId.toLowerCase() === sidechainSourceId ||
          def?.groupId?.toLowerCase() === sidechainSourceId ||
          (sidechainSourceId.includes('drum') && (ev.style === 'grid' || def?.style === 'grid'));
        const gk = (ev.pitch.gridKey || '').toLowerCase();
        const isKickHit = ev.pitch.midi === 36 || gk === 'k' || gk === 'bd' || gk === 'kick';
        const isSnareHit =
          ev.pitch.midi === 38 ||
          ev.pitch.midi === 39 ||
          gk === 's' ||
          gk === 'sd' ||
          gk === 'snare' ||
          gk === 'cp' ||
          gk === 'clap';
        const isKickOrTrigger =
          ev.style !== 'grid' && def?.style !== 'grid'
            ? true
            : activeSidechainMode === 'ghost_vca'
              ? isKickHit || isSnareHit
              : isKickHit;

        if (matchesSource && isKickOrTrigger) {
          const isChronoTrig =
            ev.duration?.timebase === 'seconds' || ev.startTimeChronoSec !== undefined;
          const stW = ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0;
          const trigSec = isChronoTrig
            ? (ev.startTimeChronoSec ?? 0)
            : this.wholeNoteToSeconds(stW, tempo, tempoMap, rubato);
          const srcVol = this.trackVolumes.get(tId) ?? def?.volume ?? 100;
          const srcMuted =
            this.mutedTracks.has(tId) ||
            (def?.groupId ? this.mutedGroups.has(def.groupId) : false);
          sidechainTriggers.push({
            timeSec: trigSec,
            velocity: ev.physics?.velocity ?? 100,
            sourceTrackVol: srcVol,
            sourceMuted: srcMuted,
            kind: isSnareHit ? 'snare' : 'kick',
          });
        }
      }
    }

    if (sidechainTriggers.length > 1) {
      sidechainTriggers.sort((a, b) => a.timeSec - b.timeSec);
    }
    const triggerWindowScratch: typeof sidechainTriggers = [];

    const returnDefsById = new Map<string, TrackDefinition>();
    for (const d of score.defs) {
      if (d.style === 'return') returnDefsById.set(d.id, d);
    }

    const list: ScheduledNoteEvent[] = [];
    let hasContSynth = false;
    let hasOrchestra = false;
    const playableEvents = FollowActionEngine.evaluateNoteProbabilities(score.events);

    for (const ev of playableEvents) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer) continue;

      const trackId = ev.trackId || 'pno';
      if (this.soloedTracks.size > 0 && !this.soloedTracks.has(trackId)) continue;
      if (this.mutedTracks.has(trackId)) continue;

      const def = defsById.get(trackId);
      const groupId = def?.groupId;
      if (groupId && this.mutedGroups.has(groupId)) continue;
      if (this.soloedGroups.size > 0 && (!groupId || !this.soloedGroups.has(groupId))) continue;

      const style = (ev.style || def?.style || 'standard').toLowerCase();
      const patch = (ev.patch || def?.patch || 'salamander_grand').toLowerCase();

      const trackVolMidi = this.trackVolumes.get(trackId) ?? def?.volume ?? 100;

      const startWhole = ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0;
      const durWhole = ev.duration ? ev.duration.numerator / ev.duration.denominator : 0.25;
      if (!Number.isFinite(startWhole) || !Number.isFinite(durWhole)) continue;

      const isGrace = Boolean(ev.duration?.isGrace);
      const trackIdx = trackOrderById.get(trackId) ?? 0;
      const isGridOrDrum = style === 'grid' || Boolean(ev.pitch.gridKey);
      const seatingOffsetSec = isGridOrDrum ? 0 : (trackIdx % 7) * 0.0014;

      const isChronoEvent =
        ev.duration?.timebase === 'seconds' ||
        ev.startTimeChronoSec !== undefined ||
        ev.durationChronoSec !== undefined;
      const rawStartSec = isChronoEvent
        ? (ev.startTimeChronoSec ?? 0)
        : this.wholeNoteToSeconds(startWhole, tempo, tempoMap, rubato);
      const chronoDurSec =
        ev.durationChronoSec ??
        (ev.duration?.chronoSeconds
          ? ev.duration.chronoSeconds.numerator /
            Math.max(1, ev.duration.chronoSeconds.denominator)
          : undefined);
      const rawEndSec = isChronoEvent
        ? rawStartSec + (chronoDurSec ?? 0.5)
        : this.wholeNoteToSeconds(startWhole + durWhole, tempo, tempoMap, rubato);

      const groupDef = groupId ? groupsById.get(groupId) : undefined;
      const groupVolMidi = groupId
        ? (this.groupVolumes.get(groupId) ?? groupDef?.volume ?? 100)
        : 100;
      const groupVolScalar = groupVolMidi / 100;

      const isSidechainSource =
        Boolean(sidechainSourceId) &&
        (trackId.toLowerCase() === sidechainSourceId ||
          groupId?.toLowerCase() === sidechainSourceId ||
          ev.style === 'grid' ||
          def?.style === 'grid');
      const hasHighpassCrossover =
        Boolean(
          def?.fxChain?.some(
            (f) =>
              f.type === 'lr4_crossover' &&
              String(f.params?.mode || 'highpass').toLowerCase() === 'highpass'
          )
        ) ||
        Boolean(
          ev.physics?.fx?.some(
            (f) =>
              f.type === 'lr4_crossover' &&
              String(f.params?.mode || 'highpass').toLowerCase() === 'highpass'
          )
        ) ||
        /lead|chord|color/i.test(trackId);
      let rawDuckScalar = 1.0;
      if (!isSidechainSource && sidechainTriggers.length > 0) {
        // O(log T) binary search window passed to locked computeSidechainDuckScalar (bit-identical)
        triggerWindowScratch.length = 0;
        const minTrigSec = rawStartSec - 0.25;
        const maxTrigSec = rawStartSec + 0.02;
        let lo = 0;
        let hi = sidechainTriggers.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (sidechainTriggers[mid].timeSec < minTrigSec) lo = mid + 1;
          else hi = mid;
        }
        for (let ti = lo; ti < sidechainTriggers.length; ti++) {
          const trig = sidechainTriggers[ti];
          if (trig.timeSec > maxTrigSec) break;
          triggerWindowScratch.push(trig);
        }
        if (triggerWindowScratch.length > 0) {
          rawDuckScalar = this.computeSidechainDuckScalar(
            rawStartSec,
            triggerWindowScratch,
            activeTapMode,
            {
              mode: activeSidechainMode,
              isFastHighpassedLead: hasHighpassCrossover,
            }
          );
        }
      }
      const noteSpanSec = Math.max(0.05, rawEndSec - rawStartSec);
      // Short notes (<= 0.6s) take the full transient duckScalar; long sustained half/whole notes (> 0.6s)
      // amortize static attenuation so a Beat 1 kick never crushes a 2.5-second hold by 50%.
      const duckScalar =
        noteSpanSec > 0.6 && activeSidechainMode !== 'ghost_vca'
          ? 1.0 - (1.0 - rawDuckScalar) * Math.min(0.28, 0.2 / noteSpanSec)
          : rawDuckScalar;

      const trackGainScalar =
        (trackVolMidi / 100) * groupVolScalar * duckScalar * 0.78 * this.polyphonyScalar;
      let startSec = rawStartSec + seatingOffsetSec;
      if (isGrace) {
        startSec = Math.max(0, startSec - 0.045);
      }
      if (ev.physics?.pullMs) startSec += ev.physics.pullMs / 1000;
      if (ev.physics?.pushMs) startSec = Math.max(0, startSec - ev.physics.pushMs / 1000);

      let durSec = isGrace ? 0.045 : Math.max(0.05, rawEndSec - rawStartSec);
      const sfInstrument = resolveSoundfontInstrument(
        trackId,
        def?.name,
        ev.patch || def?.patch,
        style,
        ev.physics?.pizz
      );
      const enginePath = this.classifyEventEnginePath(
        style,
        patch,
        ev.pitch.gridKey,
        sfInstrument,
        def,
        ev.physics
      );
      const bypassOrchestraCore =
        enginePath === 'orchestra' &&
        StudioAudioEngine.shouldBypassOrchestraCoreForTrack(def, ev, returnDefsById);
      if (enginePath === 'continuous_synth') hasContSynth = true;
      if (enginePath === 'orchestra' && !bypassOrchestraCore) hasOrchestra = true;
      const isContSynthVoice = enginePath === 'continuous_synth';
      if (ev.physics?.pizz || ev.physics?.bowTechnique === 'pizz') {
        durSec = Math.min(0.16, Math.max(0.045, durSec * 0.35));
      } else if (
        ev.physics?.articulation === 'stacc' ||
        ev.physics?.articulation === 'staccato' ||
        ev.physics?.articulation === 'spicc' ||
        ev.physics?.bowTechnique === 'spicc'
      ) {
        durSec = Math.max(0.045, durSec * 0.48);
      } else if (ev.physics?.legato && !isContSynthVoice) {
        durSec = durSec + Math.min(0.035, durSec * 0.06);
      }

      if (ev.physics?.pedal) {
        durSec = Math.max(durSec * 2.2, Math.min(3.2, secPerWholeNote * 0.75));
      }
      if (ev.physics?.fermata) {
        durSec = durSec * 1.65;
      }

      // Map MIDI velocity (0..127) onto studio dynamic curve, preserving exact 0.0 for .niente
      const isNiente = Boolean(ev.physics?.niente);
      const minAmp = isNiente ? 0.0 : 0.05;
      const velToAudibleCurve = (v: number) =>
        isNiente && v <= 0
          ? 0.0
          : 0.18 + 0.82 * Math.pow(Math.max(1, Math.min(127, v)) / 127, 1.05);

      let vel = ev.physics?.velocity ?? 90;
      if (def?.groove && groovesById.has(def.groove)) {
        const grooved = GrooveEngine.applyGrooveToEvent(
          groovesById.get(def.groove)!,
          startWhole,
          startSec,
          vel,
          tempo,
          list.length
        );
        startSec = grooved.startSec;
        vel = grooved.velocity;
      }

      const normalizedVelocity = isNiente && vel <= 0 ? 0.0 : Math.max(0.1, Math.min(1.0, vel / 127));
      let swell = ev.physics?.swell;
      const startVel =
        ev.physics?.startVelocity ??
        (isNiente && swell === 'crescendo'
          ? 0
          : swell === 'crescendo'
            ? 40
            : swell === 'diminuendo'
              ? 116
              : vel);
      const endVel =
        ev.physics?.endVelocity ??
        (isNiente && swell === 'diminuendo'
          ? 0
          : swell === 'crescendo'
            ? 120
            : swell === 'diminuendo'
              ? 35
              : vel);

      const endWhole = startWhole + durWhole;
      const midWhole = startWhole + durWhole * 0.5;
      const volLane =
        lanesByTrackAndParam.get(`${trackId}::volume`) ||
        lanesByTrackAndParam.get(`${trackId}::expression`);
      const panLane = lanesByTrackAndParam.get(`${trackId}::pan`);
      const cutoffLane = lanesByTrackAndParam.get(`${trackId}::cutoff`);
      const vibLane =
        lanesByTrackAndParam.get(`${trackId}::vibrato`) ||
        lanesByTrackAndParam.get(`${trackId}::cc:21`);

      let autoStartVolScalar = 1.0;
      let autoEndVolScalar = 1.0;
      if (volLane) {
        const isCcVol = volLane.controller !== undefined;
        const vStart = evaluateAutomationLaneAt(volLane, startWhole);
        const vEnd = evaluateAutomationLaneAt(volLane, endWhole);
        if (vStart !== undefined) autoStartVolScalar = ccOrValueToVolumeScalar(vStart, isCcVol);
        if (vEnd !== undefined) autoEndVolScalar = ccOrValueToVolumeScalar(vEnd, isCcVol);
        if (!swell && Math.abs(autoEndVolScalar - autoStartVolScalar) > 0.08) {
          swell = autoEndVolScalar > autoStartVolScalar ? 'crescendo' : 'diminuendo';
        }
      }

      // Decoupled 4-axis orchestral controls: D(t), E(t), V, Vib(t)
      const curveType: DynamicCurveType =
        ev.physics?.dynamicCurve ??
        (ev.physics?.fp
          ? 'fp'
          : ev.physics?.sfz
            ? 'sfz'
            : ev.physics?.rfz
              ? 'rfz'
              : ev.physics?.dynamicAccent === 'subp'
                ? 'subp'
                : swell === 'crescendo'
                  ? isNiente
                    ? 'niente_in'
                    : 'exp_cresc'
                  : swell === 'diminuendo'
                    ? isNiente
                      ? 'niente_out'
                      : 'log_dim'
                    : 'linear');

      const startDynD = Math.max(0.06, Math.min(1.0, Math.max(startVel, 8) / 127));
      const endDynD = Math.max(0.06, Math.min(1.0, Math.max(endVel, 8) / 127));
      const rawExpr = ev.physics?.expression;
      const normExprVal = (v: number): number =>
        Math.max(0.0, Math.min(1.0, v > 1.0 ? v / 127 : v));
      const exprStartPhys =
        typeof rawExpr === 'number'
          ? normExprVal(rawExpr)
          : rawExpr && typeof rawExpr === 'object'
            ? normExprVal(rawExpr.start)
            : 1.0;
      const exprEndPhys =
        typeof rawExpr === 'number'
          ? normExprVal(rawExpr)
          : rawExpr && typeof rawExpr === 'object'
            ? normExprVal(rawExpr.end)
            : 1.0;
      const startExprE =
        curveType === 'niente_in' || (isNiente && swell === 'crescendo')
          ? 0.0
          : Math.max(0.0, Math.min(1.0, exprStartPhys * autoStartVolScalar));
      const endExprE =
        curveType === 'niente_out' || (isNiente && swell === 'diminuendo')
          ? 0.0
          : Math.max(0.0, Math.min(1.0, exprEndPhys * autoEndVolScalar));
      const nonVib = ev.physics?.vibratoMode === 'non_vib' || ev.physics?.vibrato === false;
      let vibCc21 = nonVib ? 0.0 : ev.physics?.vibrato ? 0.8 : 0.45;
      let cc21Curve: Array<{ timeSec: number; value01: number }> | undefined;
      if (!nonVib && vibLane) {
        const rawVib = evaluateAutomationLaneAt(vibLane, midWhole);
        if (rawVib !== undefined) {
          vibCc21 = Math.max(0.0, Math.min(1.0, rawVib > 1.0 ? rawVib / 127 : rawVib));
        }
        const curveSamples = 9;
        const pts: Array<{ timeSec: number; value01: number }> = [];
        let minV = 1.0;
        let maxV = 0.0;
        for (let si = 0; si < curveSamples; si++) {
          const frac = si / (curveSamples - 1);
          const w = startWhole + durWhole * frac;
          const vRaw = evaluateAutomationLaneAt(vibLane, w);
          if (vRaw !== undefined) {
            const v01 = Math.max(0.0, Math.min(1.0, vRaw > 1.0 ? vRaw / 127 : vRaw));
            pts.push({ timeSec: startSec + durSec * frac, value01: v01 });
            if (v01 < minV) minV = v01;
            if (v01 > maxV) maxV = v01;
          }
        }
        if (pts.length >= 2 && maxV - minV > 1e-4) {
          cc21Curve = pts;
        }
      }

      const avgVolScalar = (autoStartVolScalar + autoEndVolScalar) * 0.5;
      const amp = Math.max(minAmp, Math.min(1.4, velToAudibleCurve(vel) * trackGainScalar * avgVolScalar));
      const startAmp = Math.max(
        minAmp,
        Math.min(1.4, velToAudibleCurve(startVel) * trackGainScalar * autoStartVolScalar)
      );
      const endAmp = Math.max(
        minAmp,
        Math.min(1.4, velToAudibleCurve(endVel) * trackGainScalar * autoEndVolScalar)
      );

      let autoPanOverride: number | undefined;
      if (panLane) {
        const rawPan = evaluateAutomationLaneAt(panLane, startWhole);
        if (rawPan !== undefined) {
          autoPanOverride = ccOrValueToPan(rawPan, panLane.controller !== undefined);
        }
      }
      const pan = Math.max(
        -1,
        Math.min(1, ev.physics?.pan ?? autoPanOverride ?? this.trackPans.get(trackId) ?? def?.pan ?? 0)
      );

      let cutoffHzOverride: number | undefined;
      if (cutoffLane) {
        const rawCut = evaluateAutomationLaneAt(cutoffLane, midWhole);
        if (rawCut !== undefined) {
          cutoffHzOverride = ccOrValueToCutoffHz(rawCut);
        }
      } else if (ev.physics?.lyric) {
        const phoneme = PhonemeEngine.decomposeLyric(ev.physics.lyric);
        cutoffHzOverride = phoneme.secondaryVowel
          ? Math.round((phoneme.primaryVowel.f2 + phoneme.secondaryVowel.f2) * 0.5)
          : phoneme.primaryVowel.f2;
      }

      const baseFreq =
        Number.isFinite(ev.pitch.frequency) && ev.pitch.frequency >= 20 && ev.pitch.frequency <= 10000
          ? ev.pitch.frequency
          : 440;
      const pitchShiftSt = ev.physics?.pitchShiftSt ?? 0;
      const freq = pitchShiftSt !== 0 ? baseFreq * Math.pow(2, pitchShiftSt / 12) : baseFreq;

      const isEnsembleSection = isEnsembleSectionTrack(trackId, def?.name, sfInstrument);

      let reverbSendGain = 0;
      const trackSendEntries = this.routingMatrix.getTrackSends(trackId);
      for (const sr of trackSendEntries) {
        if (
          sr.targetBusId === CONCERT_HALL_BUS_URIS.STAGE_ER ||
          sr.targetBusId === CONCERT_HALL_BUS_URIS.HALL_LATE
        ) {
          continue;
        }
        reverbSendGain = Math.max(
          reverbSendGain,
          SpatialAudioMatrix.computeEffectiveSendGain(sr.level, sr.mode, trackVolMidi, false)
        );
      }

      const activeFxChain = AbletonAudioFxEngine.resolveActiveFxChain(def, ev);
      const fxModulated =
        activeFxChain.length > 0
          ? AbletonAudioFxEngine.computeRealtimeChainModulation(
              activeFxChain,
              {
                amp,
                pan,
                freq,
                cutoffHz: cutoffHzOverride,
                reverbSendGain,
              },
              ev.physics?.lyric
            )
          : {
              amp,
              pan,
              freq,
              cutoffHz: cutoffHzOverride,
              reverbSendGain,
            };

      const fxGainRatio = amp > 1e-6 ? fxModulated.amp / amp : 1.0;
      const scaledStartAmp = Math.max(minAmp, Math.min(1.4, startAmp * fxGainRatio));
      const scaledEndAmp = Math.max(minAmp, Math.min(1.4, endAmp * fxGainRatio));

      const sectionId =
        enginePath === 'orchestra'
          ? resolveSectionFromTrackMeta(trackId, def?.name, sfInstrument ?? undefined, patch)
          : undefined;
      const stageSpec = sectionId ? getSectionStageSpec(sectionId, activeSeating) : undefined;
      const orchestralFamily =
        enginePath === 'orchestra'
          ? classifyOrchestralFamilyFromName(sfInstrument, patch, sectionId)
          : undefined;
      const dynamicsState: DynamicsControlState | undefined =
        enginePath === 'orchestra'
          ? {
              dynamics: startDynD,
              expression: startExprE,
              velocity: normalizedVelocity,
              vibrato: vibCc21,
              nonVib,
              curveType,
              accent: ev.physics?.dynamicAccent ?? (ev.physics?.fp ? 'fp' : ev.physics?.sfz ? 'sfz' : ev.physics?.rfz ? 'rfz' : 'none'),
              niente: isNiente,
            }
          : undefined;

      list.push({
        event: ev,
        def,
        startSec,
        durSec,
        freq: fxModulated.freq,
        midi: ev.pitch.midi || 60,
        gridKey: ev.pitch.gridKey,
        style,
        patch,
        sfInstrument,
        amp: fxModulated.amp,
        startAmp: scaledStartAmp,
        endAmp: scaledEndAmp,
        swell,
        pan: fxModulated.pan,
        isEnsembleSection,
        normalizedVelocity,
        cutoffHzOverride: fxModulated.cutoffHz,
        reverbSendGain: fxModulated.reverbSendGain,
        enginePath,
        orchestralFamily,
        sectionId,
        stagePosition: stageSpec ? { x: stageSpec.pos.x, y: stageSpec.pos.y, z: stageSpec.pos.z } : undefined,
        dynamicsState,
        curveType,
        startDynD,
        endDynD,
        startExprE,
        endExprE,
        cc21Curve,
        trackSlot: trackIdx,
        bypassOrchestraCore,
      });
    }

    this.timelineHasContinuousSynth = hasContSynth;
    this.timelineHasOrchestralTracks = hasOrchestra;

    // 1. Sort by trackId then startSec and coalesce simultaneous ContinuousSynthEngine chord notes FIRST
    // so humanizeTimelinePhrasing never mutates earlier chord members' durations before coalescing.
    list.sort((a, b) => {
      if (a.event.trackId !== b.event.trackId) {
        return (a.event.trackId || '').localeCompare(b.event.trackId || '');
      }
      return a.startSec - b.startSec;
    });

    const coalescedList: ScheduledNoteEvent[] = [];
    for (let i = 0; i < list.length; i++) {
      const curr = list[i];
      const isContSynth = curr.enginePath === 'continuous_synth';
      if (!isContSynth) {
        coalescedList.push(curr);
        continue;
      }

      const prev = coalescedList[coalescedList.length - 1];
      if (
        prev &&
        prev.event.trackId === curr.event.trackId &&
        Math.abs(prev.startSec - curr.startSec) < 0.006 &&
        Math.abs(prev.durSec - curr.durSec) < 0.025 &&
        prev.enginePath === 'continuous_synth'
      ) {
        if (!prev.chordVoices) {
          prev.chordVoices = [
            {
              freq: prev.freq,
              midi: prev.midi,
              amp: prev.amp,
              mpeBend: prev.event.physics?.mpe?.bend,
            },
          ];
        }
        prev.chordVoices.push({
          freq: curr.freq,
          midi: curr.midi,
          amp: curr.amp,
          mpeBend: curr.event.physics?.mpe?.bend,
        });
        continue;
      }

      coalescedList.push(curr);
    }

    // 2. Apply phrase legatos and dynamic arches, plus 5-pass PerformanceArticulationEngine planning for orchestra
    this.humanizeTimelinePhrasing(coalescedList);

    if (hasOrchestra) {
      const orchIndices: number[] = [];
      const artInputs: ArticulationEventInput[] = [];
      for (let i = 0; i < coalescedList.length; i++) {
        const it = coalescedList[i];
        if (it.enginePath !== 'orchestra' || it.bypassOrchestraCore) continue;
        orchIndices.push(i);
        artInputs.push({
          event: it.event,
          trackId: it.event.trackId,
          trackName: it.def?.name,
          def: it.def,
          patch: it.patch,
          sfInstrument: it.sfInstrument,
          style: it.style,
          startSec: it.startSec,
          durSec: it.durSec,
          midi: it.midi,
          freq: it.freq,
          amp: it.amp,
          pan: it.pan,
          normalizedVelocity: it.normalizedVelocity,
          isEnsembleSection: it.isEnsembleSection,
          voiceSeed: i + 1,
          cc21Curve: it.cc21Curve,
          hasExternalDynamicCurve:
            (it.endDynD !== undefined && it.startDynD !== undefined && it.endDynD < it.startDynD - 1e-4) ||
            (it.endExprE !== undefined && it.startExprE !== undefined && it.endExprE < it.startExprE - 1e-4),
        });
      }
      if (artInputs.length > 0) {
        const plans = planArticulationTimeline(artInputs);
        for (let k = 0; k < orchIndices.length; k++) {
          const item = coalescedList[orchIndices[k]];
          const plan = plans[k];
          item.articulationPlan = plan;
          item.startSec = plan.plannedStartSec;
          item.durSec = plan.plannedDurSec;
          item.pan = plan.plannedPan;
        }
      }
    }

    coalescedList.sort((a, b) => a.startSec - b.startSec);

    SamplerAndDrumRackEngine.applyDrumRackChokeGroups(coalescedList);
    for (let idx = 0; idx < coalescedList.length; idx++) {
      coalescedList[idx].voiceSeed = idx + 1;
    }
    return coalescedList;
  }

  private getVoiceCacheKey(item: ScheduledNoteEvent, sampleRate: number, tempoBpm: number): string {
    const prefix = `${sampleRate}:${Math.round(tempoBpm * 10)}:`;
    if (item.cacheKey && item.cacheKey.startsWith(prefix)) {
      return item.cacheKey;
    }
    const chordSig =
      item.chordVoices && item.chordVoices.length > 0
        ? item.chordVoices
            .map(
              (v) =>
                `${v.midi}:${Math.round(v.freq * 10)}:${Math.round(v.amp * 20)}:${v.mpeBend ? v.mpeBend.join(',') : ''}`
            )
            .join('|')
        : `${item.midi}:${Math.round(item.freq * 10)}`;
    const macrosSig = item.def?.macros ? JSON.stringify(item.def.macros) : '';
    const fxSig = item.def?.fxChain ? JSON.stringify(item.def.fxChain) : '';
    const physSig = item.event?.physics ? JSON.stringify(item.event.physics) : '';
    const computed = `${prefix}${item.patch}:${item.style}:${chordSig}:${Math.round(item.durSec * 100)}:${Math.round(item.amp * 20)}:${Math.round((item.startAmp ?? item.amp) * 20)}:${Math.round((item.endAmp ?? item.amp) * 20)}:${Math.round(item.pan * 20)}:${item.swell || ''}:${item.cutoffHzOverride ?? ''}:${macrosSig}:${fxSig}:${physSig}`;
    item.cacheKey = computed;
    return computed;
  }

  private storeVoicePcmInCache(
    key: string,
    left: Float32Array,
    right: Float32Array,
    stats?: { peak?: number; rms?: number; nanCount?: number }
  ): void {
    this.voiceRingBuffer.write(key, left, right, stats);
  }

  private createAudioBufferFromPcm(
    ctx: BaseAudioContext,
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
    cacheKey?: string
  ): AudioBuffer {
    const MAX_CTX_CACHE_BYTES = 32 * 1024 * 1024; // 32 MiB byte cap [MGC-12]
    const MAX_CTX_CACHE_ENTRIES = 256;
    if (cacheKey) {
      let store = this.cachedAudioBuffersByCtx.get(ctx);
      if (!store) {
        store = { map: new Map(), totalBytes: 0 };
        this.cachedAudioBuffersByCtx.set(ctx, store);
      }
      const hit = store.map.get(cacheKey);
      if (hit) {
        store.map.delete(cacheKey);
        store.map.set(cacheKey, hit);
        return hit.buf;
      }
      const buf = ctx.createBuffer(2, left.length, sampleRate);
      buf.getChannelData(0).set(left);
      buf.getChannelData(1).set(right);
      const bytes = left.length * 2 * 4;
      if (bytes <= MAX_CTX_CACHE_BYTES) {
        while (
          (store.totalBytes + bytes > MAX_CTX_CACHE_BYTES ||
            store.map.size >= MAX_CTX_CACHE_ENTRIES) &&
          store.map.size > 0
        ) {
          const oldest = store.map.keys().next().value;
          if (!oldest) break;
          const ev = store.map.get(oldest)!;
          store.map.delete(oldest);
          store.totalBytes = Math.max(0, store.totalBytes - ev.bytes);
        }
        store.map.set(cacheKey, { buf, bytes });
        store.totalBytes += bytes;
      }
      return buf;
    }
    const buf = ctx.createBuffer(2, left.length, sampleRate);
    buf.getChannelData(0).set(left);
    buf.getChannelData(1).set(right);
    return buf;
  }

  /**
   * Rolling Lookahead JIT Prebaker backed by `VoicePcmRingBuffer`:
   * Pre-renders ContinuousSynthEngine voices within `[fromSec, toSec]` (capped at `maxVoicesToBake`
   * and `timeBudgetMs`) and evicts finished `prebakedBuffer` instances behind the playhead
   * so pressing Play starts immediately and RAM stays strictly bounded across 60+ measure scores.
   */
  public prebakeContinuousSynthTimeline(
    ctx: BaseAudioContext,
    timeline: ScheduledNoteEvent[],
    tempoBpm: number,
    fromSec: number = 0,
    toSec: number = 14.0,
    maxVoicesToBake: number = 24,
    timeBudgetMs: number = Infinity
  ): void {
    if (!this.timelineHasContinuousSynth) return;
    if (typeof ctx.createBuffer !== 'function') return;
    const sr = ctx.sampleRate || 44100;
    let bakedCount = 0;
    const budgetStart = typeof performance !== 'undefined' ? performance.now() : 0;

    this.voiceRingBuffer.evictTimelineWindow(
      timeline,
      fromSec,
      0.6,
      Math.max(30.0, toSec - fromSec + 10.0),
      this.isLooping
    );

    const startIdx = Math.max(0, Math.min(this.nextBakeScanIndex, timeline.length));
    for (let idx = startIdx; idx < timeline.length; idx++) {
      const item = timeline[idx];
      if (item.startSec + item.durSec < fromSec) {
        if (idx === this.nextBakeScanIndex) this.nextBakeScanIndex = idx + 1;
        continue;
      }
      if (item.startSec > toSec) break;
      if (item.prebakedBuffer) continue;
      if (!this.isContinuousSynthItem(item)) {
        continue;
      }

      const cacheKey = this.getVoiceCacheKey(item, sr, tempoBpm);
      const cachedPcm = this.voiceRingBuffer.get(cacheKey);
      if (cachedPcm) {
        item.prebakedBuffer = this.createAudioBufferFromPcm(
          ctx,
          cachedPcm.left,
          cachedPcm.right,
          sr,
          cacheKey
        );
        item.pcmStats = {
          peak: cachedPcm.peak,
          rms: cachedPcm.rms,
          nanCount: cachedPcm.nanCount,
        };
        continue;
      }

      if (
        timeBudgetMs !== Infinity &&
        bakedCount > 0 &&
        typeof performance !== 'undefined' &&
        performance.now() - budgetStart >= timeBudgetMs
      ) {
        break;
      }

      const { left, right, peak, rms, nanCount } = renderContinuousVoicePcm(
        item,
        sr,
        tempoBpm,
        idx + 1
      );
      this.storeVoicePcmInCache(cacheKey, left, right, { peak, rms, nanCount });
      item.prebakedBuffer = this.createAudioBufferFromPcm(ctx, left, right, sr, cacheKey);
      item.pcmStats = { peak, rms, nanCount };
      bakedCount++;
      if (bakedCount >= maxVoicesToBake) break;
      if (
        timeBudgetMs !== Infinity &&
        typeof performance !== 'undefined' &&
        performance.now() - budgetStart >= timeBudgetMs
      ) {
        break;
      }
    }
  }

  private getBakePool(): VoiceBakePool | null {
    if (!this.timelineHasContinuousSynth) return null;
    if (this.bakePool && this.bakePool.broken) {
      this.bakePool = undefined;
    }
    if (this.bakePool === undefined) {
      this.bakePool = this.soundfontLoader.isTestEnvironment() ? null : VoiceBakePool.create();
    }
    return this.bakePool;
  }

  private isContinuousSynthItem(item: ScheduledNoteEvent): boolean {
    if (item.enginePath !== undefined) {
      return item.enginePath === 'continuous_synth';
    }
    return ContinuousSynthEngine.isContinuousSynthPatch(item.patch, item.style, item.event.physics);
  }

  /**
   * Queues upcoming synth voices in `[fromSec, toSec]` for rendering on the worker pool into
   * `voiceRingBuffer`. First purges any stale queued jobs behind `fromSec` so workers NEVER
   * waste time baking notes that the playhead has already passed.
   */
  private requestWorkerBakes(
    ctx: AudioContext,
    timeline: ScheduledNoteEvent[],
    tempoBpm: number,
    fromSec: number,
    toSec: number
  ): Promise<void>[] {
    if (!this.timelineHasContinuousSynth) return [];
    const sr = ctx.sampleRate || 44100;
    const pool = this.getBakePool();
    if (pool) {
      pool.cancelStaleJobs(fromSec);
    }
    const queued: Promise<void>[] = [];
    const startIdx = Math.max(0, Math.min(this.nextBakeScanIndex, timeline.length));
    for (let idx = startIdx; idx < timeline.length; idx++) {
      const item = timeline[idx];
      if (item.startSec + item.durSec < fromSec) {
        if (idx === this.nextBakeScanIndex) this.nextBakeScanIndex = idx + 1;
        continue;
      }
      if (item.startSec > toSec) break;
      if (item.prebakedBuffer || this.pendingBakes.has(item)) continue;
      if (!this.isContinuousSynthItem(item)) continue;

      const cacheKey = this.getVoiceCacheKey(item, sr, tempoBpm);
      const cachedPcm = this.voiceRingBuffer.get(cacheKey);
      if (cachedPcm) {
        item.prebakedBuffer = this.createAudioBufferFromPcm(
          ctx,
          cachedPcm.left,
          cachedPcm.right,
          sr,
          cacheKey
        );
        item.pcmStats = {
          peak: cachedPcm.peak,
          rms: cachedPcm.rms,
          nanCount: cachedPcm.nanCount,
        };
        continue;
      }

      if (!pool) continue;
      const existingKeyPromise = this.pendingBakeKeys.get(cacheKey);
      if (existingKeyPromise) {
        this.pendingBakes.add(item);
        const mySession = this.playbackSessionId;
        queued.push(
          existingKeyPromise.then(() => {
            this.pendingBakes.delete(item);
            if (mySession !== this.playbackSessionId) return;
            if (!item.prebakedBuffer && this.ctx === ctx && (ctx.state as string) !== 'closed') {
              const pcm = this.voiceRingBuffer.get(cacheKey);
              if (pcm) {
                item.prebakedBuffer = this.createAudioBufferFromPcm(
                  ctx,
                  pcm.left,
                  pcm.right,
                  sr,
                  cacheKey
                );
                item.pcmStats = {
                  peak: pcm.peak,
                  rms: pcm.rms,
                  nanCount: pcm.nanCount,
                };
              }
            }
            if (this.voicesAwaitingBake.has(item)) {
              this.voicesAwaitingBake.delete(item);
              this.triggerDeferredVoice(item);
            }
          })
        );
        continue;
      }

      if (pool.pendingCount >= StudioAudioEngine.MAX_BAKES_IN_FLIGHT) break;
      const isUrgent = item.startSec <= fromSec + 0.5;
      const seed = item.voiceSeed ?? (idx + 1);
      queued.push(this.bakeItemInWorker(ctx, pool, item, tempoBpm, seed, cacheKey, isUrgent));
    }
    return queued;
  }

  private bakeItemInWorker(
    ctx: AudioContext,
    pool: VoiceBakePool,
    item: ScheduledNoteEvent,
    tempoBpm: number,
    voiceSeed: number,
    cacheKey?: string,
    urgent: boolean = false
  ): Promise<void> {
    const sr = ctx.sampleRate || 44100;
    const key = cacheKey ?? this.getVoiceCacheKey(item, sr, tempoBpm);
    const mySession = this.playbackSessionId;
    this.pendingBakes.add(item);
    const {
      prebakedBuffer: _omit,
      pcmStats: _omitStats,
      cacheKey: _omitKey,
      isBaked: _omitBaked,
      ...payload
    } = item;
    let promiseRef: Promise<void> | null = null;
    const finish = () => {
      this.pendingBakes.delete(item);
      if (this.pendingBakeKeys.get(key) === promiseRef) {
        this.pendingBakeKeys.delete(key);
      }
      if (mySession === this.playbackSessionId && this.voicesAwaitingBake.has(item)) {
        this.voicesAwaitingBake.delete(item);
        this.triggerDeferredVoice(item);
      }
    };
    const promise = pool.bake(payload, sr, tempoBpm, voiceSeed, urgent).then(
      ({ left, right, peak, rms, nanCount }) => {
        this.storeVoicePcmInCache(key, left, right, { peak, rms, nanCount });
        item.pcmStats = { peak, rms, nanCount };
        if (
          mySession === this.playbackSessionId &&
          !item.prebakedBuffer &&
          this.ctx === ctx &&
          (ctx.state as string) !== 'closed'
        ) {
          item.prebakedBuffer = this.createAudioBufferFromPcm(ctx, left, right, sr, key);
        }
        finish();
      },
      // On worker failure or stale cancellation, clean up pending state cleanly.
      () => finish()
    );
    promiseRef = promise;
    this.pendingBakeKeys.set(key, promise);
    return promise;
  }

  /**
   * Plays a voice whose worker bake finished after its scheduled start.
   * For short sequencer/arp notes (`durSec <= 0.35s`) that finished within 320ms of `absStart`,
   * plays the full note from `offset = 0` at `now + 0.004` rather than silently dropping it!
   */
  private triggerDeferredVoice(item: ScheduledNoteEvent): void {
    if (!this.isPlaying || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const playheadSec = Math.max(0, now - this.startContextTime);
    const absStart = this.startContextTime + item.startSec;
    const rawLateSec = Math.max(0, now + 0.005 - absStart);

    // Only drop if the note is genuinely ancient (> 400ms past the end of the note)
    if (rawLateSec >= item.durSec + 0.4) {
      playbackDiag.recordVoiceEvent({
        playheadSec,
        measure: (item.event as any).measure || 1,
        beat: (item.event as any).beat || 1,
        trackId: item.event.trackId || 'synth',
        style: item.style,
        patch: item.patch,
        startSec: item.startSec,
        durSec: item.durSec,
        offsetSec: rawLateSec,
        freqHz: item.freq,
        amp: item.amp,
        chordVoices: item.chordVoices ? item.chordVoices.length : 1,
        path: 'deferred_drop',
        pcmPeak: item.pcmStats?.peak,
        pcmRms: item.pcmStats?.rms,
        pcmNanCount: item.pcmStats?.nanCount,
        activeVoices: this.activeVoices.size,
        note: `late=${(rawLateSec * 1000).toFixed(0)}ms`,
      });
      return;
    }

    // For short notes (< 0.4s) that arrived slightly late, start from offset 0 so the transient is heard
    const joinOffset =
      item.durSec <= 0.4
        ? 0
        : Math.min(rawLateSec, Math.max(0, item.durSec - 0.08));

    playbackDiag.recordVoiceEvent({
      playheadSec,
      measure: (item.event as any).measure || 1,
      beat: (item.event as any).beat || 1,
      trackId: item.event.trackId || 'synth',
      style: item.style,
      patch: item.patch,
      startSec: item.startSec,
      durSec: item.durSec,
      offsetSec: joinOffset,
      freqHz: item.freq,
      amp: item.amp,
      chordVoices: item.chordVoices ? item.chordVoices.length : 1,
      path: 'deferred_join',
      pcmPeak: item.pcmStats?.peak,
      pcmRms: item.pcmStats?.rms,
      pcmNanCount: item.pcmStats?.nanCount,
      activeVoices: this.activeVoices.size,
      note: `late=${(rawLateSec * 1000).toFixed(0)}ms`,
    });
    this.triggerRealtimeVoice(ctx, item, Math.max(absStart, now + 0.005), joinOffset, true);
  }

  /** Drops voices whose scheduled end has passed but whose cleanup never removed them. */
  private pruneFinishedVoices(now: number): void {
    for (const [voice, meta] of this.activeVoiceMeta) {
      if (meta.endTime < now - 0.1) {
        this.activeVoices.delete(voice);
        this.activeVoiceMeta.delete(voice);
        try {
          voice.stopAndDisconnect();
        } catch {
          // Ignore
        }
      }
    }
  }

  private prebakeTimelineWindow(
    ctx: BaseAudioContext,
    timeline: ScheduledNoteEvent[],
    tempoBpm: number,
    fromSec: number,
    upToSec: number,
    maxItems: number = 16
  ): void {
    this.prebakeContinuousSynthTimeline(ctx, timeline, tempoBpm, fromSec, upToSec, maxItems);
  }

  /**
   * Detects connected melodic phrases per track so consecutive notes overlap smoothly
   * by 65ms, enter inside the sustained body of the recording (`isPhraseContinuation`),
   * and apply natural human phrase-arch breathing when no explicit swell is written.
   */
  private humanizeTimelinePhrasing(list: ScheduledNoteEvent[]): void {
    const byTrack = new Map<string, ScheduledNoteEvent[]>();
    for (const item of list) {
      if (item.style === 'grid' || item.gridKey) continue;
      const trackId = item.event.trackId || 'pno';
      let arr = byTrack.get(trackId);
      if (!arr) {
        arr = [];
        byTrack.set(trackId, arr);
      }
      arr.push(item);
    }

    for (const notes of byTrack.values()) {
      notes.sort((a, b) => a.startSec - b.startSec);
      for (let i = 0; i < notes.length; i++) {
        notes[i].noteIndexInTrack = i;
      }

      for (let i = 1; i < notes.length; i++) {
        const prev = notes[i - 1];
        const curr = notes[i];
        const prevArt = prev.event.physics?.articulation;
        const prevStacc = prevArt === 'stacc' || prevArt === 'staccato' || Boolean(prev.event.physics?.pizz);
        const prevEnd = prev.startSec + prev.durSec;
        const gap = curr.startSec - prevEnd;

        const prevIsContSynth = prev.enginePath === 'continuous_synth';
        const prevIsOrchestra = prev.enginePath === 'orchestra';

        if ((Math.abs(gap) <= 0.08 || (gap >= -0.15 && gap <= 0.08)) && !prevStacc && curr.startSec > prev.startSec + 0.02) {
          curr.isPhraseContinuation = true;
          prev.hasNextConnectedNote = true;
          if (!prevIsContSynth && !prevIsOrchestra) {
            prev.durSec = Math.max(prev.durSec, curr.startSec - prev.startSec + 0.085);
          }
        } else if (gap > 0.08 && gap <= 1.2 && !prevStacc && !prevIsContSynth && !prevIsOrchestra) {
          // Bridge up to 50% of short rests/breaths so notes taper smoothly rather than slamming shut
          prev.durSec += Math.min(gap * 0.5, 0.38);
        }
      }

      // Phrase Arch Shaping: gently arch dynamics (+8% mid-phrase, -6% cadence) on connected phrases of 3+ notes
      let phraseStart = 0;
      while (phraseStart < notes.length) {
        let phraseEnd = phraseStart;
        while (phraseEnd + 1 < notes.length && notes[phraseEnd + 1].isPhraseContinuation) {
          phraseEnd++;
        }
        const phraseLen = phraseEnd - phraseStart + 1;
        if (phraseLen >= 3) {
          for (let k = phraseStart; k <= phraseEnd; k++) {
            const n = notes[k];
            if (n.swell) continue;
            const pos = (k - phraseStart) / (phraseLen - 1);
            const archScalar = k === phraseEnd ? 0.94 : 1.0 + 0.08 * Math.sin(Math.PI * pos);
            n.amp = Math.max(0.12, Math.min(1.38, n.amp * archScalar));
          }
        }
        phraseStart = phraseEnd + 1;
      }
    }
  }

  private getInstrumentArticulationProfile(
    sfInstrument?: string | null,
    patch?: string,
    physics?: AtomicEvent['physics'],
    isPhraseContinuation?: boolean,
    noteIndexInTrack?: number,
    normalizedVelocity?: number,
    cutoffHzOverride?: number
  ): {
    attackSec: number;
    releaseSec: number;
    sampleOffsetSec: number;
    sustainRatio: number;
    filterCutoffHz: number;
  } {
    const inst = (sfInstrument || patch || '').toLowerCase();
    const isStacc = physics?.articulation === 'stacc' || physics?.articulation === 'staccato';
    const isMarc = physics?.articulation === 'marc' || physics?.articulation === 'accent';
    const isSlurred = Boolean(isPhraseContinuation || physics?.legato);
    const isPizz = Boolean(physics?.pizz) || inst.includes('pizz');
    const velScale = 0.48 + 0.68 * (normalizedVelocity ?? 0.72);
    const rrOffset = ((noteIndexInTrack ?? 0) % 3) * 0.008;
    const applyCutOverride = (defaultCut: number) =>
      cutoffHzOverride !== undefined && Number.isFinite(cutoffHzOverride)
        ? Math.round(Math.max(80, Math.min(16000, cutoffHzOverride)))
        : defaultCut;

    if (isPizz) {
      return {
        attackSec: 0.008,
        releaseSec: 0.09,
        sampleOffsetSec: 0,
        sustainRatio: 0.35,
        filterCutoffHz: applyCutOverride(Math.round(4200 * velScale)),
      };
    }

    // 1. Bowed Strings (Violin, Viola, Cello, Contrabass, String Ensembles)
    if (
      inst.includes('violin') ||
      inst.includes('viola') ||
      inst.includes('cello') ||
      inst.includes('contrabass') ||
      inst.includes('string')
    ) {
      return {
        attackSec: isSlurred ? 0.085 : isStacc ? 0.022 : isMarc ? 0.028 : 0.055,
        releaseSec: isStacc ? 0.26 : 0.78,
        // Skip 95ms-125ms past the recorded bow-scrape transient on connected/legato string notes
        sampleOffsetSec: isSlurred ? 0.105 + rrOffset : isStacc || isMarc ? 0.006 : 0.024 + rrOffset * 0.5,
        sustainRatio: 0.98,
        filterCutoffHz: applyCutOverride(Math.round(4400 * velScale)),
      };
    }

    // 2. Choir & Warm Pads
    if (inst.includes('choir') || inst.includes('voice') || inst.includes('pad')) {
      return {
        attackSec: isSlurred ? 0.095 : 0.068,
        releaseSec: 0.95,
        sampleOffsetSec: isSlurred ? 0.11 + rrOffset : 0.035 + rrOffset * 0.5,
        sustainRatio: 0.98,
        filterCutoffHz: applyCutOverride(Math.round(3800 * velScale)),
      };
    }

    // 3. Woodwinds (Flute, Piccolo, Oboe, English Horn, Clarinet, Bassoon, Sax)
    if (
      inst.includes('flute') ||
      inst.includes('piccolo') ||
      inst.includes('oboe') ||
      inst.includes('english_horn') ||
      inst.includes('clarinet') ||
      inst.includes('bassoon') ||
      inst.includes('sax')
    ) {
      return {
        attackSec: isSlurred ? 0.065 : isStacc ? 0.018 : 0.04,
        releaseSec: isStacc ? 0.24 : 0.65,
        sampleOffsetSec: isSlurred ? 0.098 + rrOffset : isStacc ? 0.005 : 0.018 + rrOffset * 0.5,
        sustainRatio: 0.96,
        filterCutoffHz: applyCutOverride(Math.round(5200 * velScale)),
      };
    }

    // 4. Orchestral Brass (French Horn, Trumpet, Trombone, Tuba, Brass Section)
    if (
      inst.includes('horn') ||
      inst.includes('trumpet') ||
      inst.includes('trombone') ||
      inst.includes('tuba') ||
      inst.includes('brass')
    ) {
      const isWarmBrass = inst.includes('horn') || inst.includes('trombone') || inst.includes('tuba');
      return {
        attackSec: isSlurred ? 0.062 : isStacc || isMarc ? 0.016 : 0.036,
        releaseSec: isStacc ? 0.28 : 0.72,
        sampleOffsetSec: isSlurred ? 0.096 + rrOffset : isStacc || isMarc ? 0.004 : 0.016 + rrOffset * 0.5,
        sustainRatio: 0.98,
        filterCutoffHz: applyCutOverride(Math.round((isWarmBrass ? 3600 : 4600) * velScale)),
      };
    }

    // 5. Pianos, Harps, Timpani, Chromatic Percussion & Plucked Instruments
    return {
      attackSec: isSlurred ? 0.022 : 0.012,
      releaseSec: 0.85,
      sampleOffsetSec: 0,
      sustainRatio: 0.82,
      filterCutoffHz: applyCutOverride(Math.round(6500 * velScale)),
    };
  }

  private triggerRealtimeVoice(
    ctx: AudioContext,
    item: ScheduledNoteEvent,
    absStartSec: number,
    inNoteOffsetSec: number = 0,
    isDeferredJoin: boolean = false
  ): void {
    if (!this.dryBus || !this.drumBus) return;
    const playheadSec = Math.max(0, ctx.currentTime - this.startContextTime);
    const evMeasure = (item.event as any).measureNumber || (item.event as any).measure || 1;
    const evBeat =
      (item.event as any).beat ||
      (item.event.startTime
        ? Number((((item.event.startTime.numerator / item.event.startTime.denominator) % 1) * 4 + 1).toFixed(2))
        : 1);
    const evTrackId = item.event.trackId || 'pno';
    const chordVoicesCount = item.chordVoices ? item.chordVoices.length : 1;

    // Soft-steal the voice with the shortest remaining duration when active voices exceed 128
    // so short 16th-note percussion/ratchet bursts never kill long sustained sub-bass or pad holds.
    if (this.activeVoices.size >= 128) {
      this.pruneFinishedVoices(ctx.currentTime);
    }
    while (this.activeVoices.size >= 128) {
      const nowSec = ctx.currentTime;
      let victim: ActiveVoiceCleanup | undefined;
      let earliestEndTime = Infinity;
      let fallbackVictim: ActiveVoiceCleanup | undefined;
      let fallbackEndTime = Infinity;
      for (const candidate of this.activeVoices) {
        const meta = this.activeVoiceMeta.get(candidate);
        const startTime = meta ? meta.startTime : nowSec;
        const endTime = meta ? meta.endTime : nowSec + 0.3;
        if (startTime <= nowSec) {
          if (endTime < earliestEndTime) {
            earliestEndTime = endTime;
            victim = candidate;
          }
        } else if (endTime < fallbackEndTime) {
          fallbackEndTime = endTime;
          fallbackVictim = candidate;
        }
      }
      victim = victim || fallbackVictim;
      if (!victim) {
        victim = this.activeVoices.values().next().value;
      }
      if (!victim) break;
      this.activeVoices.delete(victim);
      this.activeVoiceMeta.delete(victim);
      victim.fadeOutAndStop(ctx.currentTime);
      playbackDiag.recordVoiceStolen(evTrackId, playheadSec);
    }

    const safeStart = this.safeParamTime(ctx, absStartSec) + (absStartSec <= ctx.currentTime + 0.004 ? 0.006 : 0);
    const durSec = Math.max(0.05, Number.isFinite(item.durSec) ? item.durSec - inNoteOffsetSec : 0.25);
    const orchDurSec = Math.max(0.03, Number.isFinite(item.durSec) ? item.durSec - inNoteOffsetSec : 0.25);
    const isDrumTrack = item.style === 'grid' || Boolean(item.gridKey);
    const targetBus: AudioNode = isDrumTrack ? this.drumBus : this.dryBus;

    // 0. Live Tier 1 SpessaSynth WorkletSynthesizer Dispatch (strict single-engine priority:
    //    Tier 2 real recorded SFZ > Tier 1 SpessaSynth SF3 > Procedural fallback)
    const hasRealTier2Samples = Boolean(this.orchestralCore?.hasRealRecordedSamples());
    if (
      item.enginePath === 'orchestra' &&
      !item.bypassOrchestraCore &&
      this.spessaAdapter &&
      this.spessaAdapter.isLiveBankReady() &&
      this.spessaAdapter.getMode() === 'worklet'
    ) {
      const globalTier = this.activeScoreSoundfontTier ?? this.orchestralTier;
      const effTier =
        item.def?.soundfontTier && item.def.soundfontTier !== 'auto'
          ? normalizeOrchestralTier(item.def.soundfontTier)
          : globalTier;
      const shouldUseSpessa =
        effTier === 'spessasynth' || (effTier === 'auto' && !hasRealTier2Samples);
      if (shouldUseSpessa) {
        this.dispatchSpessaLiveNote(ctx, item, safeStart, orchDurSec);
        return;
      }
    }

    // 1. Unified Real-Time Orchestral Worklet Dispatch (checked BEFORE ContinuousSynth!) [B4, B7, T5]
    if (
      item.enginePath === 'orchestra' &&
      !item.bypassOrchestraCore &&
      this.orchestralWorkletReady &&
      this.orchestralWorkletNode
    ) {
      const sr = ctx.sampleRate || 48000;
      const targetSample = Math.max(0, Math.floor(safeStart * sr));
      const secId = item.sectionId ?? 'viola';
      const fam = item.orchestralFamily ?? 'strings';
      const phys = item.event.physics;
      const instId = item.sfInstrument || item.patch || 'string_ensemble_1';
      const artPlan = item.articulationPlan ?? null;
      const notesToHydrate =
        artPlan && artPlan.borrowedMidi !== item.midi
          ? [item.midi, artPlan.borrowedMidi]
          : [item.midi];
      const instIdx = this.hydrateWorkletInstrumentNotes(ctx, instId, notesToHydrate);
      const vibModeCode =
        phys?.vibratoMode === 'non_vib' || phys?.vibrato === false
          ? 2
          : phys?.vibratoMode === 'vib'
            ? 1
            : 0;
      const flags = packCommandFlags(
        FAMILY_CODE[fam] ?? 0,
        MUTE_CODE[normalizeMuteType(phys?.mute)] ?? 0,
        BOW_CODE[normalizeBowTechnique(phys?.bowTechnique)] ?? 0,
        vibModeCode,
        Boolean(phys?.flutterTongue),
        resolveVoicePriorityRole(
          secId,
          item.midi,
          !item.isEnsembleSection,
          artPlan?.divisiVoiceIndex ?? 0,
          artPlan?.divisiCount ?? 1
        ),
        CURVE_CODE[item.curveType ?? 'linear'] ?? 0,
        Boolean(phys?.fp || phys?.dynamicAccent === 'subp')
      );

      // Batch scheduler-tick worklet commands into a single postMessage per tick when no custom vibCurve is attached
      if (this.inSchedulerTickBatch && !artPlan?.vibratoCc21Points) {
        const neededLen = (this.workletBatchCount + 1) * ORCHESTRA_CMD_STRIDE;
        if (neededLen > this.workletBatchBuffer.length) {
          const grown = new Float64Array(this.workletBatchBuffer.length * 2);
          grown.set(this.workletBatchBuffer);
          this.workletBatchBuffer = grown;
        }
        encodeNoteOnToFlatBuffer(
          this.workletBatchBuffer,
          this.workletBatchCount,
          targetSample,
          item.trackSlot ?? 0,
          getSectionIndex(secId),
          instIdx,
          item.midi,
          Math.round((item.normalizedVelocity ?? 0.7) * 127),
          orchDurSec,
          flags,
          item.startDynD ?? 0.6,
          item.endDynD ?? item.startDynD ?? 0.6,
          item.startExprE ?? 1.0,
          item.endExprE ?? item.startExprE ?? 1.0,
          item.dynamicsState?.vibrato ?? 0.45,
          item.pan,
          item.amp,
          artPlan
        );
        this.workletBatchCount++;
        return;
      }

      encodeNoteOnToFlatBuffer(
        this.workletCmdScratch,
        0,
        targetSample,
        item.trackSlot ?? 0,
        getSectionIndex(secId),
        instIdx,
        item.midi,
        Math.round((item.normalizedVelocity ?? 0.7) * 127),
        orchDurSec,
        flags,
        item.startDynD ?? 0.6,
        item.endDynD ?? item.startDynD ?? 0.6,
        item.startExprE ?? 1.0,
        item.endExprE ?? item.startExprE ?? 1.0,
        item.dynamicsState?.vibrato ?? 0.45,
        item.pan,
        item.amp,
        artPlan
      );
      try {
        this.orchestralWorkletNode.port.postMessage({
          type: ORCHESTRA_MSG_TYPES.CMD,
          flatCommands: this.workletCmdScratch,
          count: 1,
          useAbsoluteFrame: true,
          vibCurve: artPlan?.vibratoCc21Points ?? null,
        });
        return;
      } catch {
        // Fall through to SoundFont fallback if worklet port throws
      }
    }

    // Lazily create transient panner ONLY for branches that own its lifecycle (fixes independentDesk2 orphan leak!)
    let voiceOut: AudioNode = targetBus;
    let pannerNode: StereoPannerNode | null = null;
    const ensurePanner = (): { out: AudioNode; panner: StereoPannerNode | null } => {
      if (!pannerNode && typeof ctx.createStereoPanner === 'function' && item.pan !== 0) {
        pannerNode = ctx.createStereoPanner();
        pannerNode.pan.setValueAtTime(item.pan, safeStart);
        pannerNode.connect(targetBus);
        voiceOut = pannerNode;
      }
      return { out: voiceOut, panner: pannerNode };
    };

    if (isDrumTrack) {
      ensurePanner();
      const key = (item.gridKey || '').toLowerCase();
      const isHammerBlow =
        item.sfInstrument === 'taiko_drum' ||
        item.event.trackId === 'ham' ||
        Boolean(item.def?.name?.toLowerCase().includes('hammer'));

      if (isHammerBlow) {
        this.scheduleDrumHit(ctx, voiceOut, pannerNode, 'hammer', item.midi, safeStart, item.amp);
        playbackDiag.recordVoiceEvent({
          playheadSec,
          measure: evMeasure,
          beat: evBeat,
          trackId: evTrackId,
          style: item.style,
          patch: 'hammer',
          startSec: item.startSec,
          durSec,
          offsetSec: inNoteOffsetSec,
          freqHz: item.freq,
          amp: item.amp,
          chordVoices: 1,
          path: 'drum_synth',
          activeVoices: this.activeVoices.size,
        });
        return;
      }

      const isTimpaniStrike =
        item.sfInstrument === 'timpani' &&
        (key === 'k' || key === 'bd' || key === 'kick' || key === 'lt' || key === 'mt' || key === 'ht' || !key);

      if (isTimpaniStrike) {
        const timpMidi = key === 'ht' ? 52 : key === 'mt' ? 48 : 45;
        const timpSample = this.soundfontLoader.getCachedSampleForNote('timpani', timpMidi);
        if (timpSample) {
          this.scheduleSoundfontBufferVoice(
            ctx,
            voiceOut,
            pannerNode,
            timpSample,
            'timpani',
            safeStart,
            Math.max(0.38, durSec),
            item.amp * 0.95,
            item.swell,
            item.startAmp,
            item.endAmp,
            item.event.physics,
            item.isPhraseContinuation,
            item.noteIndexInTrack,
            item.normalizedVelocity
          );
          playbackDiag.recordVoiceEvent({
            playheadSec,
            measure: evMeasure,
            beat: evBeat,
            trackId: evTrackId,
            style: item.style,
            patch: 'timpani',
            startSec: item.startSec,
            durSec,
            offsetSec: inNoteOffsetSec,
            freqHz: item.freq,
            amp: item.amp,
            chordVoices: 1,
            path: 'soundfont',
            activeVoices: this.activeVoices.size,
          });
          return;
        }
      }

      const chokeGroup = SamplerAndDrumRackEngine.getChokeGroupForDrumKey(key, item.midi);
      const chokeMapKey = chokeGroup > 0 ? `${item.event.trackId || 'drums'}::cg${chokeGroup}` : undefined;
      if (chokeMapKey) {
        const prevChokeVoice = this.activeChokeGroups.get(chokeMapKey);
        if (prevChokeVoice) {
          prevChokeVoice.fadeOutAndStop(safeStart);
          this.activeChokeGroups.delete(chokeMapKey);
        }
      }

      const drumCleanup = this.scheduleDrumHit(ctx, voiceOut, pannerNode, item.gridKey || 'k', item.midi, safeStart, item.amp);
      if (chokeMapKey && drumCleanup) {
        this.activeChokeGroups.set(chokeMapKey, drumCleanup);
      }
      playbackDiag.recordVoiceEvent({
        playheadSec,
        measure: evMeasure,
        beat: evBeat,
        trackId: evTrackId,
        style: item.style,
        patch: `drum:${item.gridKey || 'k'}`,
        startSec: item.startSec,
        durSec,
        offsetSec: inNoteOffsetSec,
        freqHz: item.freq,
        amp: item.amp,
        chordVoices: 1,
        path: 'drum_synth',
        activeVoices: this.activeVoices.size,
      });
      return;
    }

    if (
      SamplerAndDrumRackEngine.isGranulatorPatch(item.patch) ||
      SamplerAndDrumRackEngine.isSimplerTrack(item.style, item.patch, item.def)
    ) {
      ensurePanner();
      const cleanup = SamplerAndDrumRackEngine.scheduleRealtimeGranulatorOrSimplerVoice(
        ctx,
        voiceOut,
        pannerNode,
        item.freq,
        safeStart,
        durSec,
        item.amp,
        item.def,
        item.event,
        item.swell,
        item.startAmp,
        item.endAmp
      );
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, {
        startTime: safeStart,
        endTime: safeStart + durSec + 0.25,
      });
      playbackDiag.recordVoiceEvent({
        playheadSec,
        measure: evMeasure,
        beat: evBeat,
        trackId: evTrackId,
        style: item.style,
        patch: item.patch,
        startSec: item.startSec,
        durSec,
        offsetSec: inNoteOffsetSec,
        freqHz: item.freq,
        amp: item.amp,
        chordVoices: chordVoicesCount,
        path: 'ableton_synth',
        activeVoices: this.activeVoices.size,
      });
      return;
    }

    if (
      item.enginePath !== 'orchestra' &&
      this.isContinuousSynthItem(item)
    ) {
      ensurePanner();
      if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
        let buf = item.prebakedBuffer;
        let triggerPath: 'prebaked' | 'ring_hit' | 'sync_urgent' | 'sync_fallback' | 'deferred_join' =
          isDeferredJoin ? 'deferred_join' : 'prebaked';

        if (!buf) {
          const sr = ctx.sampleRate || 44100;
          const tempo = this.tempoBpm || 120;
          const cacheKey = this.getVoiceCacheKey(item, sr, tempo);
          const cachedPcm = this.voiceRingBuffer.get(cacheKey);
          if (cachedPcm) {
            buf = this.createAudioBufferFromPcm(ctx, cachedPcm.left, cachedPcm.right, sr);
            item.prebakedBuffer = buf;
            item.pcmStats = {
              peak: cachedPcm.peak,
              rms: cachedPcm.rms,
              nanCount: cachedPcm.nanCount,
            };
            triggerPath = isDeferredJoin ? 'deferred_join' : 'ring_hit';
          } else {
            const voiceSeed = item.voiceSeed ?? (item.noteIndexInTrack ?? 0) + 1;
            const pool = this.getBakePool();

            if (pool !== null) {
              // Worker pool is available! Promote to urgent (or dispatch urgently)
              if (this.pendingBakes.has(item)) {
                pool.promoteUrgentBySeed(voiceSeed);
              } else {
                this.bakeItemInWorker(ctx, pool, item, tempo, voiceSeed, cacheKey, true);
              }

              // Sound immediate realtime synth voice so playback never has gaps or silences!
              this.scheduleSynthVoice(
                ctx,
                voiceOut,
                pannerNode,
                item.freq,
                item.patch,
                safeStart,
                durSec,
                item.amp,
                item.swell,
                item.startAmp,
                item.endAmp,
                item.event.physics,
                item.cutoffHzOverride
              );

              playbackDiag.recordVoiceEvent({
                playheadSec,
                measure: evMeasure,
                beat: evBeat,
                trackId: evTrackId,
                style: item.style,
                patch: item.patch,
                startSec: item.startSec,
                durSec,
                offsetSec: inNoteOffsetSec,
                freqHz: item.freq,
                amp: item.amp,
                chordVoices: chordVoicesCount,
                path: 'osc_fallback',
                activeVoices: this.activeVoices.size,
                note: 'worker rendering in background; immediate realtime synth fallback sounding',
              });
              return;
            }

            // Fallback ONLY when Web Workers are completely unavailable (e.g. headless unit tests)
            triggerPath = 'sync_fallback';
            const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const { left: chL, right: chR, peak, rms, nanCount } = renderContinuousVoicePcm(
              item,
              sr,
              tempo,
              voiceSeed
            );
            const bakeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
            this.storeVoicePcmInCache(cacheKey, chL, chR, { peak, rms, nanCount });
            buf = this.createAudioBufferFromPcm(ctx, chL, chR, sr);
            item.prebakedBuffer = buf;
            item.pcmStats = { peak, rms, nanCount };

            playbackDiag.recordSyncBake(
              bakeMs,
              playheadSec,
              evMeasure,
              evBeat,
              evTrackId,
              item.patch,
              item.durSec,
              peak
            );
          }
        }

        if (!isDeferredJoin) {
          playbackDiag.recordVoiceEvent({
            playheadSec,
            measure: evMeasure,
            beat: evBeat,
            trackId: evTrackId,
            style: item.style,
            patch: item.patch,
            startSec: item.startSec,
            durSec,
            offsetSec: inNoteOffsetSec,
            freqHz: item.freq,
            amp: item.amp,
            chordVoices: chordVoicesCount,
            path: triggerPath,
            pcmPeak: item.pcmStats?.peak,
            pcmRms: item.pcmStats?.rms,
            pcmNanCount: item.pcmStats?.nanCount,
            activeVoices: this.activeVoices.size + 1,
          });
        }

        const src = ctx.createBufferSource();
        src.buffer = buf;
        const envGain = ctx.createGain();
        const voiceHeadroomGain = 0.58;
        const safeOffset = Math.max(0, Math.min(inNoteOffsetSec, Math.max(0, buf.duration - 0.04)));
        if (safeOffset > 0.005) {
          envGain.gain.setValueAtTime(0.001, safeStart);
          envGain.gain.linearRampToValueAtTime(voiceHeadroomGain, safeStart + 0.015);
        } else {
          envGain.gain.setValueAtTime(voiceHeadroomGain, safeStart);
        }
        src.connect(envGain);
        envGain.connect(voiceOut);

        let sendTapGain: GainNode | null = null;
        if (
          this.reverbSendBus &&
          item.reverbSendGain !== undefined &&
          item.reverbSendGain > 0.02
        ) {
          sendTapGain = ctx.createGain();
          sendTapGain.gain.setValueAtTime(
            Math.min(0.45, item.reverbSendGain * 0.38),
            safeStart
          );
          envGain.connect(sendTapGain);
          sendTapGain.connect(this.reverbSendBus);
        }

        src.start(safeStart, safeOffset);
        let stopping = false;
        let disconnected = false;
        let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
        const cleanup: ActiveVoiceCleanup = {
          fadeOutAndStop: (now: number) => {
            if (stopping || disconnected) return;
            stopping = true;
            this.activeVoices.delete(cleanup);
            this.activeVoiceMeta.delete(cleanup);
            if (safeStart > now + 0.002) {
              cleanup.stopAndDisconnect();
              return;
            }
            try {
              envGain.gain.cancelScheduledValues?.(now);
              envGain.gain.setTargetAtTime?.(0.0001, now, 0.008);
              src.stop(now + 0.03);
              if (typeof setTimeout === 'function') {
                disconnectTimer = setTimeout(() => cleanup.stopAndDisconnect(), 45);
              }
            } catch {
              cleanup.stopAndDisconnect();
            }
          },
          stopAndDisconnect: () => {
            if (disconnected) return;
            disconnected = true;
            stopping = true;
            if (disconnectTimer !== null) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            this.activeVoices.delete(cleanup);
            this.activeVoiceMeta.delete(cleanup);
            src.onended = null;
            try {
              src.stop();
            } catch {
              // Ignore
            }
            try {
              src.disconnect();
              envGain.disconnect();
              sendTapGain?.disconnect();
              pannerNode?.disconnect();
            } catch {
              // Ignore
            }
          },
        };
        this.activeVoices.add(cleanup);
        const remainingBufDur = Math.max(durSec + 0.28, buf.duration - safeOffset);
        this.activeVoiceMeta.set(cleanup, {
          startTime: safeStart,
          endTime: safeStart + remainingBufDur,
        });
        src.onended = () => cleanup.stopAndDisconnect();
        return;
      }
    }

    if (
      item.enginePath !== 'orchestra' &&
      (item.patch.includes('wavetable') ||
        item.patch.includes('supersaw') ||
        item.patch.includes('flutter'))
    ) {
      ensurePanner();
      const wtParams = WavetableEngine.resolveParams(
        item.def,
        item.event.physics,
        item.cutoffHzOverride
      );
      const cleanup = WavetableEngine.scheduleRealtimeVoice(
        ctx,
        voiceOut,
        pannerNode,
        item.freq,
        safeStart,
        durSec,
        item.amp,
        wtParams,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics
      );
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, {
        startTime: safeStart,
        endTime: safeStart + durSec + 0.35,
      });
      playbackDiag.recordVoiceEvent({
        playheadSec,
        measure: evMeasure,
        beat: evBeat,
        trackId: evTrackId,
        style: item.style,
        patch: item.patch,
        startSec: item.startSec,
        durSec,
        offsetSec: inNoteOffsetSec,
        freqHz: item.freq,
        amp: item.amp,
        chordVoices: chordVoicesCount,
        path: 'wavetable',
        activeVoices: this.activeVoices.size,
      });
      return;
    }

    if (item.enginePath !== 'orchestra' && AbletonSynthSuite.isSupportedPatch(item.patch)) {
      ensurePanner();
      const synthParams = AbletonSynthSuite.resolveParams(
        item.patch,
        item.def,
        item.event.physics,
        item.cutoffHzOverride
      );
      const cleanup = AbletonSynthSuite.scheduleRealtimeVoice(
        ctx,
        voiceOut,
        pannerNode,
        item.freq,
        safeStart,
        durSec,
        item.amp,
        synthParams,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics
      );
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, {
        startTime: safeStart,
        endTime: safeStart + durSec + 0.35,
      });
      playbackDiag.recordVoiceEvent({
        playheadSec,
        measure: evMeasure,
        beat: evBeat,
        trackId: evTrackId,
        style: item.style,
        patch: item.patch,
        startSec: item.startSec,
        durSec,
        offsetSec: inNoteOffsetSec,
        freqHz: item.freq,
        amp: item.amp,
        chordVoices: chordVoicesCount,
        path: 'ableton_synth',
        activeVoices: this.activeVoices.size,
      });
      return;
    }

    if (item.sfInstrument) {
      const cachedSample = this.soundfontLoader.getCachedSampleForNote(item.sfInstrument, item.midi);
      if (cachedSample) {
        const divisiCount = item.articulationPlan?.divisiCount ?? 1;
        const divisiGain = item.articulationPlan?.divisiGainScalar ?? 1.0;
        const effAmp = item.amp * divisiGain;
        const effStartAmp = item.startAmp * divisiGain;
        const effEndAmp = item.endAmp * divisiGain;
        const independentDesk2 =
          item.isEnsembleSection && divisiCount < 2 && this.activeVoices.size < 44
            ? this.soundfontLoader.getIndependentDeskSampleForNote(item.sfInstrument, item.midi)
            : null;

        if (independentDesk2) {
          const desk1Sample = {
            buffer: cachedSample.buffer,
            playbackRate: cachedSample.playbackRate * Math.pow(2, -2.5 / 1200),
          };
          const desk2Sample = {
            buffer: independentDesk2.buffer,
            playbackRate: independentDesk2.playbackRate * Math.pow(2, 3.0 / 1200),
          };

          let desk1Out: AudioNode = targetBus;
          let desk1Panner: StereoPannerNode | null = null;
          let desk2Out: AudioNode = targetBus;
          let desk2Panner: StereoPannerNode | null = null;

          if (typeof ctx.createStereoPanner === 'function') {
            desk1Panner = ctx.createStereoPanner();
            desk1Panner.pan.setValueAtTime(Math.max(-1, Math.min(1, item.pan - 0.08)), safeStart);
            desk1Panner.connect(targetBus);
            desk1Out = desk1Panner;

            desk2Panner = ctx.createStereoPanner();
            desk2Panner.pan.setValueAtTime(Math.max(-1, Math.min(1, item.pan + 0.08)), safeStart + 0.018);
            desk2Panner.connect(targetBus);
            desk2Out = desk2Panner;
          }

          this.scheduleSoundfontBufferVoice(
            ctx,
            desk1Out,
            desk1Panner,
            desk1Sample,
            item.sfInstrument,
            safeStart,
            durSec,
            effAmp * 0.7,
            item.swell,
            effStartAmp * 0.7,
            effEndAmp * 0.7,
            item.event.physics,
            item.isPhraseContinuation,
            item.noteIndexInTrack,
            item.normalizedVelocity,
            item.hasNextConnectedNote,
            item.cutoffHzOverride
          );

          this.scheduleSoundfontBufferVoice(
            ctx,
            desk2Out,
            desk2Panner,
            desk2Sample,
            item.sfInstrument,
            safeStart + 0.018,
            durSec,
            effAmp * 0.48,
            item.swell,
            effStartAmp * 0.48,
            effEndAmp * 0.48,
            item.event.physics,
            true,
            (item.noteIndexInTrack ?? 0) + 1,
            item.normalizedVelocity,
            item.hasNextConnectedNote,
            item.cutoffHzOverride
          );
          playbackDiag.recordVoiceEvent({
            playheadSec,
            measure: evMeasure,
            beat: evBeat,
            trackId: evTrackId,
            style: item.style,
            patch: item.sfInstrument,
            startSec: item.startSec,
            durSec,
            offsetSec: inNoteOffsetSec,
            freqHz: item.freq,
            amp: effAmp,
            chordVoices: 2,
            path: 'soundfont',
            activeVoices: this.activeVoices.size,
          });
          return;
        }

        ensurePanner();
        this.scheduleSoundfontBufferVoice(
          ctx,
          voiceOut,
          pannerNode,
          cachedSample,
          item.sfInstrument,
          safeStart,
          durSec,
          effAmp,
          item.swell,
          effStartAmp,
          effEndAmp,
          item.event.physics,
          item.isPhraseContinuation,
          item.noteIndexInTrack,
          item.normalizedVelocity,
          item.hasNextConnectedNote,
          item.cutoffHzOverride
        );
        playbackDiag.recordVoiceEvent({
          playheadSec,
          measure: evMeasure,
          beat: evBeat,
          trackId: evTrackId,
          style: item.style,
          patch: item.sfInstrument,
          startSec: item.startSec,
          durSec,
          offsetSec: inNoteOffsetSec,
          freqHz: item.freq,
          amp: effAmp,
          chordVoices: 1,
          path: 'soundfont',
          activeVoices: this.activeVoices.size,
        });
        return;
      }
    }

    ensurePanner();
    if (item.style === 'synth') {
      this.scheduleSynthVoice(
        ctx,
        voiceOut,
        pannerNode,
        item.freq,
        item.patch,
        safeStart,
        durSec,
        item.amp,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics,
        item.cutoffHzOverride
      );
    } else {
      this.scheduleAcousticPianoVoice(
        ctx,
        voiceOut,
        pannerNode,
        item.freq,
        safeStart,
        durSec,
        item.amp,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics
      );
    }
    playbackDiag.recordVoiceEvent({
      playheadSec,
      measure: evMeasure,
      beat: evBeat,
      trackId: evTrackId,
      style: item.style,
      patch: item.patch,
      startSec: item.startSec,
      durSec,
      offsetSec: inNoteOffsetSec,
      freqHz: item.freq,
      amp: item.amp,
      chordVoices: chordVoicesCount,
      path: 'osc_fallback',
      activeVoices: this.activeVoices.size,
    });
  }

  private scheduleSoundfontBufferVoice(
    ctx: BaseAudioContext,
    output: AudioNode,
    pannerNode: StereoPannerNode | null,
    sampleData: { buffer: AudioBuffer; playbackRate: number },
    sfInstrument: string,
    startSec: number,
    durSec: number,
    amp: number,
    swell?: 'crescendo' | 'diminuendo',
    startAmp?: number,
    endAmp?: number,
    physics?: AtomicEvent['physics'],
    isPhraseContinuation?: boolean,
    noteIndexInTrack?: number,
    normalizedVelocity?: number,
    hasNextConnectedNote?: boolean,
    cutoffHzOverride?: number
  ): void {
    const profile = this.getInstrumentArticulationProfile(
      sfInstrument,
      sfInstrument,
      physics,
      isPhraseContinuation,
      noteIndexInTrack,
      normalizedVelocity,
      cutoffHzOverride
    );
    const env = ctx.createGain();
    const src = ctx.createBufferSource();
    src.buffer = sampleData.buffer;
    src.playbackRate.setValueAtTime(sampleData.playbackRate, startSec);

    if (
      isSustainingOrchestralInstrument(sfInstrument, sfInstrument) &&
      sampleData.buffer.duration >= 0.45
    ) {
      const loopInfo = this.soundfontLoader.getSustainedLoopInfo(sampleData.buffer, true);
      const sr = sampleData.buffer.sampleRate || 44100;
      if (loopInfo.loopEnd - loopInfo.loopStart >= 512) {
        src.loop = true;
        src.loopStart = loopInfo.loopStart / sr;
        src.loopEnd = loopInfo.loopEnd / sr;
      }
    }

    if (physics?.mordent && durSec >= 0.08) {
      src.playbackRate.setValueAtTime(sampleData.playbackRate, startSec);
      src.playbackRate.setValueAtTime(sampleData.playbackRate * Math.pow(2, 2 / 12), startSec + 0.025);
      src.playbackRate.setValueAtTime(sampleData.playbackRate, startSec + 0.065);
    } else if (physics?.trill && durSec >= 0.1) {
      const upperRate = sampleData.playbackRate * Math.pow(2, 2 / 12);
      const stepSec = 0.065;
      const steps = Math.min(48, Math.floor(durSec / stepSec));
      for (let s = 0; s < steps; s++) {
        src.playbackRate.setValueAtTime(s % 2 === 0 ? sampleData.playbackRate : upperRate, startSec + s * stepSec);
      }
    }

    let toneFilter: BiquadFilterNode | null = null;
    if (typeof ctx.createBiquadFilter === 'function') {
      toneFilter = ctx.createBiquadFilter();
      toneFilter.type = 'lowpass';
      toneFilter.Q.setValueAtTime(0.5, startSec);
      const baseCut = profile.filterCutoffHz;
      if (swell === 'crescendo') {
        toneFilter.frequency.setValueAtTime(Math.max(900, baseCut * 0.65), startSec);
        this.safeExpRamp(ctx, toneFilter.frequency, Math.min(8500, baseCut * 1.25), startSec + durSec, startSec);
      } else if (swell === 'diminuendo') {
        toneFilter.frequency.setValueAtTime(Math.min(8500, baseCut * 1.15), startSec);
        this.safeExpRamp(ctx, toneFilter.frequency, Math.max(800, baseCut * 0.6), startSec + durSec, startSec);
      } else {
        toneFilter.frequency.setValueAtTime(baseCut, startSec);
      }
      src.connect(toneFilter);
      toneFilter.connect(env);
    } else {
      src.connect(env);
    }

    env.connect(output);

    const t0 = startSec;
    const attack = Math.min(profile.attackSec, Math.max(0.01, durSec * 0.45));
    const tAttack = t0 + attack;
    const tSustain = Math.max(tAttack + 0.015, t0 + durSec);
    const isShortArtic =
      Boolean(physics?.pizz) ||
      physics?.articulation === 'stacc' ||
      physics?.articulation === 'staccato' ||
      physics?.articulation === 'spicc' ||
      physics?.articulation === 'spiccato' ||
      physics?.bowTechnique === 'col_legno' ||
      physics?.bowTechnique === 'spicc';
    const release = hasNextConnectedNote
      ? 0.16
      : isShortArtic
        ? Math.max(0.11, Math.min(0.28, profile.releaseSec))
        : Math.max(0.55, profile.releaseSec);
    const tEnd = tSustain + release;
    const sampleScale = 0.85;

    env.gain.setValueAtTime(0.0001, t0);
    if (physics?.fp) {
      const fpPeak = Math.max(0.004, amp * sampleScale * 1.1);
      const fpDrop = Math.max(0.001, fpPeak * 0.3);
      const tFpPeak = t0 + Math.min(0.02, attack);
      const tFpDrop = Math.max(tFpPeak + 0.005, Math.min(tSustain, t0 + 0.09));
      env.gain.linearRampToValueAtTime(fpPeak, tFpPeak);
      this.safeExpRamp(ctx, env.gain, fpDrop, tFpDrop, tFpPeak);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tFpDrop);
    } else if (swell === 'crescendo' || swell === 'diminuendo' || physics?.niente) {
      const minFloor = physics?.niente ? 0.0001 : 0.002;
      const sPeak = Math.max(minFloor, (startAmp ?? amp) * sampleScale);
      const ePeak = Math.max(minFloor, (endAmp ?? amp) * sampleScale);
      const curve: DynamicCurveType =
        physics?.dynamicCurve ??
        (swell === 'crescendo'
          ? physics?.niente
            ? 'niente_in'
            : 'exp_cresc'
          : physics?.niente
            ? 'niente_out'
            : 'log_dim');
      env.gain.linearRampToValueAtTime(sPeak, tAttack);
      const curveDur = Math.max(0.015, tSustain - tAttack);
      if (typeof env.gain.setValueCurveAtTime === 'function') {
        for (let ci = 0; ci < 33; ci++) {
          this.swellCurveScratch33[ci] = Math.max(
            0.0001,
            evaluateDynamicCurveScalar(ci / 32, sPeak, ePeak, curve)
          );
        }
        try {
          env.gain.setValueCurveAtTime(this.swellCurveScratch33, tAttack, curveDur);
        } catch {
          env.gain.linearRampToValueAtTime(ePeak, tSustain);
        }
      } else {
        env.gain.linearRampToValueAtTime(ePeak, tSustain);
      }
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tSustain);
    } else {
      const peak = Math.max(0.002, amp * sampleScale);
      env.gain.linearRampToValueAtTime(peak, tAttack);
      this.safeExpRamp(ctx, env.gain, Math.max(0.001, peak * profile.sustainRatio), tSustain, tAttack);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tSustain);
    }

    const stopAt = tEnd + 0.025;
    let safeOffset =
      sampleData.buffer.duration > 0.25 ? Math.min(profile.sampleOffsetSec, sampleData.buffer.duration * 0.35) : 0;
    if (
      safeOffset > 0 &&
      sampleData.buffer.numberOfChannels > 0 &&
      typeof sampleData.buffer.getChannelData === 'function'
    ) {
      try {
        const ch0 = sampleData.buffer.getChannelData(0);
        if (ch0 && ch0.length >= 4) {
          const bSr = sampleData.buffer.sampleRate || ctx.sampleRate || 48000;
          const matchedIdx = findPhaseMatchedStartSample(
            ch0,
            Math.round(safeOffset * bSr),
            Math.max(40, 261.63 * sampleData.playbackRate),
            bSr
          );
          safeOffset = Math.min(matchedIdx / bSr, sampleData.buffer.duration * 0.45);
        }
      } catch {
        // Keep nominal safeOffset if buffer channel data is unavailable
      }
    }
    src.start(t0, safeOffset);
    src.stop(stopAt);

    let stopping = false;
    let disconnected = false;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const cleanup: ActiveVoiceCleanup = {
      fadeOutAndStop: (now: number) => {
        if (stopping || disconnected) return;
        stopping = true;
        this.activeVoices.delete(cleanup);
        this.activeVoiceMeta.delete(cleanup);
        if (t0 > now + 0.002) {
          cleanup.stopAndDisconnect();
          return;
        }
        try {
          env.gain.cancelScheduledValues?.(now);
          env.gain.setTargetAtTime?.(0.0001, now, 0.006);
          src.stop(now + 0.025);
          if (typeof setTimeout === 'function') {
            disconnectTimer = setTimeout(() => cleanup.stopAndDisconnect(), 45);
          }
        } catch {
          cleanup.stopAndDisconnect();
        }
      },
      stopAndDisconnect: () => {
        if (disconnected) return;
        disconnected = true;
        stopping = true;
        if (disconnectTimer !== null) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
        this.activeVoices.delete(cleanup);
        this.activeVoiceMeta.delete(cleanup);
        src.onended = null;
        try {
          src.stop();
        } catch {
          // Ignore
        }
        try {
          src.disconnect();
          toneFilter?.disconnect();
          env.disconnect();
          pannerNode?.disconnect();
        } catch {
          // Ignore
        }
      },
    };

    this.activeVoices.add(cleanup);
    this.activeVoiceMeta.set(cleanup, { startTime: t0, endTime: stopAt });
    src.onended = () => cleanup.stopAndDisconnect();
  }

  private applyPitchOrnamentsToOscillator(
    ctx: BaseAudioContext,
    osc: OscillatorNode,
    baseFreq: number,
    startSec: number,
    durSec: number,
    physics?: AtomicEvent['physics']
  ): { stopExtra: () => void } {
    const extraOscs: OscillatorNode[] = [];
    const extraGains: GainNode[] = [];

    if (physics?.mordent && durSec >= 0.08) {
      const upperFreq = baseFreq * Math.pow(2, 2 / 12);
      osc.frequency.setValueAtTime(baseFreq, startSec);
      osc.frequency.setValueAtTime(upperFreq, startSec + 0.025);
      osc.frequency.setValueAtTime(baseFreq, startSec + 0.065);
    } else if (physics?.trill && durSec >= 0.1) {
      const upperFreq = baseFreq * Math.pow(2, 2 / 12);
      const stepSec = 0.065;
      const steps = Math.min(48, Math.floor(durSec / stepSec));
      for (let s = 0; s < steps; s++) {
        osc.frequency.setValueAtTime(s % 2 === 0 ? baseFreq : upperFreq, startSec + s * stepSec);
      }
    }

    if (physics?.mpe?.bend && physics.mpe.bend.length > 0 && durSec >= 0.05) {
      const bendArr = physics.mpe.bend;
      if (bendArr.length === 1) {
        const bentFreq = baseFreq * Math.pow(2, bendArr[0] / 12);
        osc.frequency.setValueAtTime(bentFreq, startSec);
      } else {
        const segDur = durSec / (bendArr.length - 1);
        for (let bIdx = 0; bIdx < bendArr.length; bIdx++) {
          const bentFreq = Math.max(20, Math.min(14000, baseFreq * Math.pow(2, bendArr[bIdx] / 12)));
          const tPoint = startSec + bIdx * segDur;
          if (bIdx === 0) {
            osc.frequency.setValueAtTime(bentFreq, tPoint);
          } else {
            osc.frequency.linearRampToValueAtTime(bentFreq, tPoint);
          }
        }
      }
    }

    if (physics?.vibrato && durSec >= 0.15) {
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(5.5, startSec);
      const onset = Math.min(startSec + 0.1, startSec + durSec * 0.3);
      lfoGain.gain.setValueAtTime(0.001, startSec);
      lfoGain.gain.linearRampToValueAtTime(baseFreq * 0.0085, onset);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(startSec);
      lfo.stop(startSec + durSec + 0.25);
      extraOscs.push(lfo);
      extraGains.push(lfoGain);
    }

    return {
      stopExtra: () => {
        for (const o of extraOscs) {
          try {
            o.stop();
            o.disconnect();
          } catch {
            // Ignore
          }
        }
        for (const g of extraGains) {
          try {
            g.disconnect();
          } catch {
            // Ignore
          }
        }
      },
    };
  }

  private scheduleAcousticPianoVoice(
    ctx: BaseAudioContext,
    output: AudioNode,
    pannerNode: StereoPannerNode | null,
    freq: number,
    startSec: number,
    durSec: number,
    amp: number,
    swell?: 'crescendo' | 'diminuendo',
    startAmp?: number,
    endAmp?: number,
    physics?: AtomicEvent['physics']
  ): void {
    const env = ctx.createGain();
    const oscFund = ctx.createOscillator();
    const oscHarm = ctx.createOscillator();

    oscFund.type = 'triangle';
    oscHarm.type = 'sine';
    oscFund.frequency.setValueAtTime(freq, startSec);
    oscHarm.frequency.setValueAtTime(Math.min(12000, freq * 2), startSec);

    const ornFund = this.applyPitchOrnamentsToOscillator(ctx, oscFund, freq, startSec, durSec, physics);

    const gFund = ctx.createGain();
    const gHarm = ctx.createGain();
    gFund.gain.value = 0.75;
    gHarm.gain.value = 0.25;

    let lpFilter: BiquadFilterNode | null = null;
    if (typeof ctx.createBiquadFilter === 'function') {
      lpFilter = ctx.createBiquadFilter();
      lpFilter.type = 'lowpass';
      lpFilter.Q.setValueAtTime(0.5, startSec);
      lpFilter.frequency.setValueAtTime(3800, startSec);
      oscFund.connect(gFund);
      oscHarm.connect(gHarm);
      gFund.connect(lpFilter);
      gHarm.connect(lpFilter);
      lpFilter.connect(env);
    } else {
      oscFund.connect(gFund);
      oscHarm.connect(gHarm);
      gFund.connect(env);
      gHarm.connect(env);
    }
    env.connect(output);

    const t0 = startSec;
    const tAttack = t0 + (physics?.legato ? 0.028 : 0.015);
    const tDecay = Math.max(tAttack + 0.02, t0 + durSec);
    const release = Math.min(0.22, durSec * 0.45);
    const tEnd = tDecay + Math.max(0.04, release);

    env.gain.setValueAtTime(0.0001, t0);
    if (physics?.fp) {
      const fpPeak = Math.max(0.004, amp * 1.15);
      const fpDrop = Math.max(0.001, fpPeak * 0.25);
      const tFpPeak = t0 + 0.014;
      const tFpDrop = Math.max(tFpPeak + 0.005, Math.min(tDecay, t0 + 0.075));
      env.gain.linearRampToValueAtTime(fpPeak, tFpPeak);
      this.safeExpRamp(ctx, env.gain, fpDrop, tFpDrop, tFpPeak);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tFpDrop);
    } else if (swell === 'crescendo' || swell === 'diminuendo') {
      const sPeak = Math.max(0.002, (startAmp ?? amp) * 0.95);
      const ePeak = Math.max(0.002, (endAmp ?? amp) * 0.95);
      env.gain.linearRampToValueAtTime(sPeak, tAttack);
      env.gain.linearRampToValueAtTime(ePeak, tDecay);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tDecay);
    } else {
      const peak = Math.max(0.002, amp * 0.95);
      env.gain.linearRampToValueAtTime(peak, tAttack);
      this.safeExpRamp(ctx, env.gain, Math.max(0.0005, peak * 0.35), tDecay, tAttack);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tDecay);
    }

    const stopAt = tEnd + 0.015;
    oscFund.start(t0);
    oscHarm.start(t0);
    oscFund.stop(stopAt);
    oscHarm.stop(stopAt);

    let cleaned = false;
    const cleanup: ActiveVoiceCleanup = {
      fadeOutAndStop: (_now: number) => {
        cleanup.stopAndDisconnect();
      },
      stopAndDisconnect: () => {
        if (cleaned) return;
        cleaned = true;
        this.activeVoices.delete(cleanup);
        this.activeVoiceMeta.delete(cleanup);
        ornFund.stopExtra();
        try {
          oscFund.stop();
          oscHarm.stop();
        } catch {
          // Ignore if already stopped
        }
        try {
          oscFund.disconnect();
          oscHarm.disconnect();
          gFund.disconnect();
          gHarm.disconnect();
          lpFilter?.disconnect();
          env.disconnect();
          pannerNode?.disconnect();
        } catch {
          // Ignore
        }
      },
    };

    this.activeVoices.add(cleanup);
    this.activeVoiceMeta.set(cleanup, { startTime: t0, endTime: stopAt });
    oscFund.onended = () => cleanup.stopAndDisconnect();
  }

  private scheduleSynthVoice(
    ctx: BaseAudioContext,
    output: AudioNode,
    pannerNode: StereoPannerNode | null,
    freq: number,
    patch: string,
    startSec: number,
    durSec: number,
    amp: number,
    swell?: 'crescendo' | 'diminuendo',
    startAmp?: number,
    endAmp?: number,
    physics?: AtomicEvent['physics'],
    cutoffHzOverride?: number
  ): void {
    const profile = this.getInstrumentArticulationProfile(
      undefined,
      patch,
      physics,
      undefined,
      undefined,
      undefined,
      cutoffHzOverride
    );
    const isSub = patch.includes('sub') || patch.includes('808') || freq < 130;
    const isPad = patch.includes('pad') || patch.includes('string');

    const env = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(0.707, startSec);
    const baseCutoff =
      cutoffHzOverride !== undefined
        ? profile.filterCutoffHz
        : isSub
          ? 360
          : physics?.pizz
            ? 1600
            : Math.min(3200, profile.filterCutoffHz);
    if (swell === 'crescendo') {
      filter.frequency.setValueAtTime(Math.max(220, baseCutoff * 0.55), startSec);
      this.safeExpRamp(ctx, filter.frequency, Math.min(7500, baseCutoff * 1.45), startSec + durSec, startSec);
    } else if (swell === 'diminuendo') {
      filter.frequency.setValueAtTime(Math.min(7500, baseCutoff * 1.35), startSec);
      this.safeExpRamp(ctx, filter.frequency, Math.max(200, baseCutoff * 0.5), startSec + durSec, startSec);
    } else {
      filter.frequency.setValueAtTime(baseCutoff, startSec);
    }

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = isSub ? 'sine' : 'sawtooth';
    osc2.type = isSub ? 'triangle' : isPad ? 'triangle' : 'square';

    osc1.frequency.setValueAtTime(freq, startSec);
    osc2.frequency.setValueAtTime(freq, startSec);
    osc2.detune.setValueAtTime(isPad ? 6 : 4, startSec);

    const orn1 = this.applyPitchOrnamentsToOscillator(ctx, osc1, freq, startSec, durSec, physics);
    const orn2 = this.applyPitchOrnamentsToOscillator(ctx, osc2, freq, startSec, durSec, physics);

    const mix1 = ctx.createGain();
    const mix2 = ctx.createGain();
    mix1.gain.value = 0.6;
    mix2.gain.value = 0.35;

    osc1.connect(mix1);
    osc2.connect(mix2);
    mix1.connect(filter);
    mix2.connect(filter);
    filter.connect(env);
    env.connect(output);

    const t0 = startSec;
    const attack = Math.min(profile.attackSec, Math.max(0.008, durSec * 0.45));
    const tAttack = t0 + attack;
    const tSustain = Math.max(tAttack + 0.02, t0 + durSec);
    const release = profile.releaseSec;
    const tEnd = tSustain + release;
    const voiceScale = isSub ? 0.95 : isPad ? 0.65 : 0.75;

    env.gain.setValueAtTime(0.0001, t0);
    if (physics?.fp) {
      const fpPeak = Math.max(0.004, amp * voiceScale * 1.25);
      const fpDrop = Math.max(0.001, fpPeak * 0.25);
      const tFpPeak = t0 + Math.min(0.018, attack);
      const tFpDrop = Math.max(tFpPeak + 0.005, Math.min(tSustain, t0 + 0.075));
      env.gain.linearRampToValueAtTime(fpPeak, tFpPeak);
      this.safeExpRamp(ctx, env.gain, fpDrop, tFpDrop, tFpPeak);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tFpDrop);
    } else if (swell === 'crescendo' || swell === 'diminuendo') {
      const sPeak = Math.max(0.002, (startAmp ?? amp) * voiceScale);
      const ePeak = Math.max(0.002, (endAmp ?? amp) * voiceScale);
      env.gain.linearRampToValueAtTime(sPeak, tAttack);
      env.gain.linearRampToValueAtTime(ePeak, tSustain);
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tSustain);
    } else {
      const peak = Math.max(0.002, amp * voiceScale);
      env.gain.linearRampToValueAtTime(peak, tAttack);
      this.safeExpRamp(
        ctx,
        env.gain,
        Math.max(0.0005, peak * profile.sustainRatio),
        tSustain,
        tAttack
      );
      this.safeExpRamp(ctx, env.gain, 0.0001, tEnd, tSustain);
    }

    const stopAt = tEnd + 0.015;
    osc1.start(t0);
    osc2.start(t0);
    osc1.stop(stopAt);
    osc2.stop(stopAt);

    let cleaned = false;
    const cleanup: ActiveVoiceCleanup = {
      fadeOutAndStop: (_now: number) => {
        cleanup.stopAndDisconnect();
      },
      stopAndDisconnect: () => {
        if (cleaned) return;
        cleaned = true;
        this.activeVoices.delete(cleanup);
        this.activeVoiceMeta.delete(cleanup);
        orn1.stopExtra();
        orn2.stopExtra();
        try {
          osc1.stop();
          osc2.stop();
        } catch {
          // Ignore
        }
        try {
          osc1.disconnect();
          osc2.disconnect();
          mix1.disconnect();
          mix2.disconnect();
          filter.disconnect();
          env.disconnect();
          pannerNode?.disconnect();
        } catch {
          // Ignore
        }
      },
    };

    this.activeVoices.add(cleanup);
    this.activeVoiceMeta.set(cleanup, { startTime: t0, endTime: stopAt });
    osc1.onended = () => cleanup.stopAndDisconnect();
  }

  private scheduleDrumHit(
    ctx: BaseAudioContext,
    output: AudioNode,
    pannerNode: StereoPannerNode | null,
    gridKey: string,
    midi: number,
    startSec: number,
    amp: number
  ): ActiveVoiceCleanup | void {
    const key = gridKey.toLowerCase();
    const sr = ctx.sampleRate || 44100;

    // 0. MAHLER WOODEN BOX HAMMER (hammer / ham): Non-metallic deep wooden resonator box thud
    if (key === 'hammer' || key === 'ham') {
      const subOsc = ctx.createOscillator();
      const woodOsc1 = ctx.createOscillator();
      const woodOsc2 = ctx.createOscillator();
      const subGain = ctx.createGain();
      const woodGain = ctx.createGain();

      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(58, startSec);
      this.safeExpRamp(ctx, subOsc.frequency, 31, startSec + 0.55, startSec);

      woodOsc1.type = 'triangle';
      woodOsc1.frequency.setValueAtTime(118, startSec);
      this.safeExpRamp(ctx, woodOsc1.frequency, 84, startSec + 0.18, startSec);

      woodOsc2.type = 'sine';
      woodOsc2.frequency.setValueAtTime(176, startSec);
      this.safeExpRamp(ctx, woodOsc2.frequency, 124, startSec + 0.14, startSec);

      const peak = Math.max(0.02, amp * 1.35);
      subGain.gain.setValueAtTime(0.001, startSec);
      subGain.gain.linearRampToValueAtTime(peak, startSec + 0.005);
      this.safeExpRamp(ctx, subGain.gain, 0.0001, startSec + 0.65, startSec + 0.005);

      woodGain.gain.setValueAtTime(peak * 0.65, startSec);
      this.safeExpRamp(ctx, woodGain.gain, 0.0001, startSec + 0.22, startSec);

      subOsc.connect(subGain);
      woodOsc1.connect(woodGain);
      woodOsc2.connect(woodGain);
      subGain.connect(output);
      woodGain.connect(output);

      subOsc.start(startSec);
      woodOsc1.start(startSec);
      woodOsc2.start(startSec);
      subOsc.stop(startSec + 0.68);
      woodOsc1.stop(startSec + 0.24);
      woodOsc2.stop(startSec + 0.24);

      let cleaned = false;
      const cleanup: ActiveVoiceCleanup = {
        fadeOutAndStop: (_now: number) => {
          cleanup.stopAndDisconnect();
        },
        stopAndDisconnect: () => {
          if (cleaned) return;
          cleaned = true;
          this.activeVoices.delete(cleanup);
          this.activeVoiceMeta.delete(cleanup);
          try {
            subOsc.stop();
            woodOsc1.stop();
            woodOsc2.stop();
          } catch {
            // Ignore
          }
          try {
            subOsc.disconnect();
            woodOsc1.disconnect();
            woodOsc2.disconnect();
            subGain.disconnect();
            woodGain.disconnect();
            pannerNode?.disconnect();
          } catch {
            // Ignore
          }
        },
      };
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + 0.68 });
      subOsc.onended = () => cleanup.stopAndDisconnect();
      return;
    }

    // 1. STUDIO KICK DRUM (k / bd / kick / 36): Sub Membrane + Punch Body + Beater Click
    if (key === 'k' || key === 'bd' || key === 'kick' || midi === 36) {
      const subOsc = ctx.createOscillator();
      const bodyOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      const bodyGain = ctx.createGain();

      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(155, startSec);
      this.safeExpRamp(ctx, subOsc.frequency, 52, startSec + 0.022, startSec);
      this.safeExpRamp(ctx, subOsc.frequency, 34, startSec + 0.28, startSec + 0.022);

      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(220, startSec);
      this.safeExpRamp(ctx, bodyOsc.frequency, 62, startSec + 0.035, startSec);

      const peak = Math.max(0.01, amp * 1.15);
      subGain.gain.setValueAtTime(0.001, startSec);
      subGain.gain.linearRampToValueAtTime(peak, startSec + 0.004);
      this.safeExpRamp(ctx, subGain.gain, peak * 0.55, startSec + 0.08, startSec + 0.004);
      this.safeExpRamp(ctx, subGain.gain, 0.0001, startSec + 0.32, startSec + 0.08);

      bodyGain.gain.setValueAtTime(peak * 0.5, startSec);
      this.safeExpRamp(ctx, bodyGain.gain, 0.0001, startSec + 0.045, startSec);

      subOsc.connect(subGain);
      bodyOsc.connect(bodyGain);
      subGain.connect(output);
      bodyGain.connect(output);

      subOsc.start(startSec);
      bodyOsc.start(startSec);
      subOsc.stop(startSec + 0.34);
      bodyOsc.stop(startSec + 0.055);

      let cleaned = false;
      const cleanup: ActiveVoiceCleanup = {
        fadeOutAndStop: (_now: number) => {
          cleanup.stopAndDisconnect();
        },
        stopAndDisconnect: () => {
          if (cleaned) return;
          cleaned = true;
          this.activeVoices.delete(cleanup);
          this.activeVoiceMeta.delete(cleanup);
          try {
            subOsc.stop();
            bodyOsc.stop();
          } catch {
            // Ignore
          }
          try {
            subOsc.disconnect();
            bodyOsc.disconnect();
            subGain.disconnect();
            bodyGain.disconnect();
            pannerNode?.disconnect();
          } catch {
            // Ignore
          }
        },
      };
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + 0.34 });
      subOsc.onended = () => cleanup.stopAndDisconnect();
      return;
    }

    // 2. STUDIO HAND CLAP (cp / clap / 39): 4-Burst Human Flam Envelope + Warm 1.35kHz Bandpass
    if (key === 'cp' || key === 'clap' || midi === 39) {
      const dur = 0.24;
      const cacheKey = `clap:${sr}`;
      let buf = this.drumBufferCache.get(cacheKey);
      if (!buf) {
        const len = Math.floor(sr * dur);
        buf = ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);

        // 4 staggered micro-clap transients at 0ms, 11ms, 21ms, and 32ms + diffused tail
        for (let i = 0; i < len; i++) {
          const t = i / sr;
          let env = 0;
          if (t < 0.011) env = Math.exp(-(t / 0.0035));
          else if (t < 0.021) env = Math.exp(-((t - 0.011) / 0.0035));
          else if (t < 0.032) env = Math.exp(-((t - 0.021) / 0.004));
          else env = Math.exp(-((t - 0.032) / 0.055)) * 0.75;
          data[i] = (Math.random() * 2 - 1) * env;
        }
        this.drumBufferCache.set(cacheKey, buf);
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1350, startSec);
      bp.Q.setValueAtTime(1.4, startSec);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0.01, amp * 0.9), startSec);
      this.safeExpRamp(ctx, gain.gain, 0.0001, startSec + dur, startSec);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(output);
      src.start(startSec);

      let cleaned = false;
      const cleanup: ActiveVoiceCleanup = {
        fadeOutAndStop: (_now: number) => {
          cleanup.stopAndDisconnect();
        },
        stopAndDisconnect: () => {
          if (cleaned) return;
          cleaned = true;
          this.activeVoices.delete(cleanup);
          this.activeVoiceMeta.delete(cleanup);
          try {
            src.stop();
          } catch {
            // Ignore
          }
          try {
            src.disconnect();
            bp.disconnect();
            gain.disconnect();
            pannerNode?.disconnect();
          } catch {
            // Ignore
          }
        },
      };
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + dur + 0.02 });
      src.onended = () => cleanup.stopAndDisconnect();
      return;
    }

    // 3. ACOUSTIC STUDIO SNARE (s / sd / snare / rim / 37 / 38): Dual Drumhead Modes + Bandpass Snare Wires
    if (key === 's' || key === 'sd' || key === 'snare' || key === 'rim' || midi === 38 || midi === 37) {
      const mode1 = ctx.createOscillator();
      const mode2 = ctx.createOscillator();
      const modeGain = ctx.createGain();

      mode1.type = 'triangle';
      mode2.type = 'sine';
      mode1.frequency.setValueAtTime(210, startSec);
      this.safeExpRamp(ctx, mode1.frequency, 118, startSec + 0.075, startSec);
      mode2.frequency.setValueAtTime(345, startSec);
      this.safeExpRamp(ctx, mode2.frequency, 185, startSec + 0.055, startSec);

      const peak = Math.max(0.01, amp * 0.85);
      modeGain.gain.setValueAtTime(peak * 0.7, startSec);
      this.safeExpRamp(ctx, modeGain.gain, 0.0001, startSec + 0.11, startSec);

      mode1.connect(modeGain);
      mode2.connect(modeGain);
      modeGain.connect(output);
      mode1.start(startSec);
      mode2.start(startSec);
      mode1.stop(startSec + 0.12);
      mode2.stop(startSec + 0.12);

      // Snare wires: bandpass-filtered shell rattle + crisp stick snap
      const dur = 0.21;
      const cacheKey = `snare_wires:${sr}`;
      let buf = this.drumBufferCache.get(cacheKey);
      if (!buf) {
        const len = Math.floor(sr * dur);
        buf = ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
          const t = i / sr;
          const snap = t < 0.006 ? 1.0 : 0.65 * Math.exp(-(t - 0.006) * 16);
          data[i] = (Math.random() * 2 - 1) * snap;
        }
        this.drumBufferCache.set(cacheKey, buf);
      }

      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = buf;

      const wireFilter = ctx.createBiquadFilter();
      wireFilter.type = 'bandpass';
      wireFilter.frequency.setValueAtTime(2450, startSec);
      wireFilter.Q.setValueAtTime(0.9, startSec);

      const wireGain = ctx.createGain();
      wireGain.gain.setValueAtTime(peak * 0.8, startSec);
      this.safeExpRamp(ctx, wireGain.gain, 0.0001, startSec + dur, startSec);

      noiseSrc.connect(wireFilter);
      wireFilter.connect(wireGain);
      wireGain.connect(output);
      noiseSrc.start(startSec);

      let cleaned = false;
      const cleanup: ActiveVoiceCleanup = {
        fadeOutAndStop: (_now: number) => {
          cleanup.stopAndDisconnect();
        },
        stopAndDisconnect: () => {
          if (cleaned) return;
          cleaned = true;
          this.activeVoices.delete(cleanup);
          this.activeVoiceMeta.delete(cleanup);
          try {
            mode1.stop();
            mode2.stop();
            noiseSrc.stop();
          } catch {
            // Ignore
          }
          try {
            mode1.disconnect();
            mode2.disconnect();
            modeGain.disconnect();
            noiseSrc.disconnect();
            wireFilter.disconnect();
            wireGain.disconnect();
            pannerNode?.disconnect();
          } catch {
            // Ignore
          }
        },
      };
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + dur + 0.02 });
      noiseSrc.onended = () => cleanup.stopAndDisconnect();
      return;
    }

    // 4. TUNED ACOUSTIC TOMS (lt / mt / ht / 45 / 47 / 50)
    if (key === 'lt' || key === 'mt' || key === 'ht' || midi === 45 || midi === 47 || midi === 50) {
      const baseTomFreq = key === 'ht' || midi === 50 ? 165 : key === 'mt' || midi === 47 ? 125 : 92;
      const tomOsc = ctx.createOscillator();
      const tomGain = ctx.createGain();
      tomOsc.type = 'sine';
      tomOsc.frequency.setValueAtTime(baseTomFreq * 1.45, startSec);
      this.safeExpRamp(ctx, tomOsc.frequency, baseTomFreq, startSec + 0.06, startSec);
      this.safeExpRamp(ctx, tomOsc.frequency, baseTomFreq * 0.78, startSec + 0.28, startSec + 0.06);

      const peak = Math.max(0.01, amp * 0.9);
      tomGain.gain.setValueAtTime(peak, startSec);
      this.safeExpRamp(ctx, tomGain.gain, 0.0001, startSec + 0.29, startSec);

      tomOsc.connect(tomGain);
      tomGain.connect(output);
      tomOsc.start(startSec);
      tomOsc.stop(startSec + 0.31);

      let cleaned = false;
      const cleanup: ActiveVoiceCleanup = {
        fadeOutAndStop: (_now: number) => {
          cleanup.stopAndDisconnect();
        },
        stopAndDisconnect: () => {
          if (cleaned) return;
          cleaned = true;
          this.activeVoices.delete(cleanup);
          this.activeVoiceMeta.delete(cleanup);
          try {
            tomOsc.stop();
          } catch {
            // Ignore
          }
          try {
            tomOsc.disconnect();
            tomGain.disconnect();
            pannerNode?.disconnect();
          } catch {
            // Ignore
          }
        },
      };
      this.activeVoices.add(cleanup);
      this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + 0.31 });
      tomOsc.onended = () => cleanup.stopAndDisconnect();
      return;
    }

    // 5. METALLIC BRONZE HI-HATS & CYMBALS (h / hh / oh / cr / rd / 42 / 46 / 49 / 51)
    const isCrashOrRide = key === 'cr' || key === 'rd' || midi === 49 || midi === 51;
    const isOpenHat = key === 'oh' || midi === 46 || isCrashOrRide;
    const dur = isCrashOrRide ? 0.65 : isOpenHat ? 0.28 : 0.058;
    const cymCacheKey = `cymbal:${sr}:${isCrashOrRide ? 'cr' : isOpenHat ? 'oh' : 'ch'}`;
    let buf = this.drumBufferCache.get(cymCacheKey);
    if (!buf) {
      const len = Math.floor(sr * dur);
      buf = ctx.createBuffer(1, len, sr);
      const data = buf.getChannelData(0);

      // Synthesize 6 inharmonic metallic cymbal modes + crisp air shimmer (eliminating flat white-noise hiss)
      const w1 = (2 * Math.PI * 3171) / sr;
      const w2 = (2 * Math.PI * 4483) / sr;
      const w3 = (2 * Math.PI * 5869) / sr;
      const w4 = (2 * Math.PI * 7331) / sr;
      const w5 = (2 * Math.PI * 8923) / sr;
      const w6 = (2 * Math.PI * 10459) / sr;

      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t / (isCrashOrRide ? 0.22 : isOpenHat ? 0.095 : 0.015));
        const metallic =
          (Math.sin(i * w1) +
            Math.sin(i * w2) +
            Math.sin(i * w3) +
            Math.sin(i * w4) +
            Math.sin(i * w5) +
            Math.sin(i * w6)) *
          0.11;
        const air = (Math.random() * 2 - 1) * 0.34;
        data[i] = (metallic + air) * env;
      }
      this.drumBufferCache.set(cymCacheKey, buf);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.Q.setValueAtTime(0.707, startSec);
    hp.frequency.setValueAtTime(isCrashOrRide ? 4800 : 7800, startSec);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.005, amp * (isOpenHat ? 0.52 : 0.42)), startSec);
    this.safeExpRamp(ctx, gain.gain, 0.0001, startSec + dur, startSec);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(output);
    src.start(startSec);

    let cleaned = false;
    const cleanup: ActiveVoiceCleanup = {
      fadeOutAndStop: (stopAtSec: number) => {
        if (cleaned) return;
        try {
          const nowTime = (ctx as AudioContext).currentTime || 0;
          if (stopAtSec > nowTime + 0.01) {
            gain.gain.setTargetAtTime?.(0.0001, stopAtSec, 0.006);
            src.stop(stopAtSec + 0.025);
            return;
          }
        } catch {
          // Fall through to immediate cleanup
        }
        cleanup.stopAndDisconnect();
      },
      stopAndDisconnect: () => {
        if (cleaned) return;
        cleaned = true;
        this.activeVoices.delete(cleanup);
        this.activeVoiceMeta.delete(cleanup);
        try {
          src.stop();
        } catch {
          // Ignore
        }
        try {
          src.disconnect();
          hp.disconnect();
          gain.disconnect();
          pannerNode?.disconnect();
        } catch {
          // Ignore
        }
      },
    };
    this.activeVoices.add(cleanup);
    this.activeVoiceMeta.set(cleanup, { startTime: startSec, endTime: startSec + dur });
    src.onended = () => cleanup.stopAndDisconnect();
    return cleanup;
  }

  public getActiveClipsByTrack(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.activeClipIdsByTrack.entries()) {
      out[k] = v;
    }
    return out;
  }

  public getQueuedClipsByTrack(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.queuedClipIdsByTrack.entries()) {
      out[k] = v;
    }
    return out;
  }

  /**
   * Computes the quantization delay in seconds until the next launch boundary
   * (`"none"`, `"1/8"`, `"1/4"`, `"1/2"`, `"1/1"`, `"2/1"`, `"4/1"`).
   */
  public computeQuantizeDelaySec(quantizeSpec?: string, tempoBpm: number = 120): number {
    const clean = (quantizeSpec || 'none').trim().toLowerCase();
    if (!this.isPlaying || !this.ctx || clean === 'none' || clean === 'off' || clean === '0') {
      return 0;
    }

    const secPerBeat = 60 / (tempoBpm || 120);
    let boundaryBeats = 4; // Default 1/1 bar (4 quarter beats)
    if (clean === '1/16') boundaryBeats = 0.25;
    else if (clean === '1/8') boundaryBeats = 0.5;
    else if (clean === '1/4') boundaryBeats = 1;
    else if (clean === '1/2') boundaryBeats = 2;
    else if (clean === '1/1' || clean === '1 bar') boundaryBeats = 4;
    else if (clean === '2/1' || clean === '2 bars') boundaryBeats = 8;
    else if (clean === '4/1' || clean === '4 bars') boundaryBeats = 16;

    const boundarySec = boundaryBeats * secPerBeat;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startContextTime);
    const remainder = elapsed % boundarySec;
    if (remainder < 0.015 || boundarySec - remainder < 0.015) return 0;
    return boundarySec - remainder;
  }

  /**
   * Launches a single Session View clip (or virtual measure clip) on its track,
   * looping the active set of running Session clips.
   */
  public async launchClip(
    score: CompiledScore,
    clipId: string,
    trackId: string,
    clipEvents: AtomicEvent[],
    clipDef?: ClipDefinition
  ): Promise<void> {
    this.activeClipIdsByTrack.set(trackId, clipId);
    this.queuedClipIdsByTrack.delete(trackId);
    this.isLooping = true;

    const subScore: CompiledScore = {
      ...score,
      events: clipEvents.map((ev) => ({
        ...ev,
        startTime: ev.startTime || { numerator: 0, denominator: 1 },
      })),
    };
    await this.playScore(subScore);

    // If the launched clip defines an Ableton Follow Action, resolve the next clip on the track
    if (clipDef?.followAction && score.clips && score.clips.length > 0) {
      const trackClips = score.clips.filter((c) => c.trackId === trackId);
      const resolution = FollowActionEngine.resolveNextClip(clipDef, trackClips);
      if (resolution.targetClip) {
        this.queuedClipIdsByTrack.set(trackId, resolution.targetClip.id);
      }
    }
  }

  /**
   * Launches an entire horizontal Scene row across all tracks in the scene.
   */
  public async launchScene(
    score: CompiledScore,
    _sceneIndex: number,
    sceneEvents: AtomicEvent[],
    trackClipMap: Record<string, string>,
    sceneTempo?: number
  ): Promise<void> {
    this.activeClipIdsByTrack.clear();
    this.queuedClipIdsByTrack.clear();
    for (const [tId, cId] of Object.entries(trackClipMap)) {
      this.activeClipIdsByTrack.set(tId, cId);
    }
    this.isLooping = true;

    const subScore: CompiledScore = {
      ...score,
      meta: {
        ...score.meta,
        tempo: sceneTempo && sceneTempo > 0 ? sceneTempo : score.meta.tempo,
      },
      events: sceneEvents.map((ev) => ({
        ...ev,
        startTime: ev.startTime || { numerator: 0, denominator: 1 },
      })),
    };
    await this.playScore(subScore);
  }

  public stopTrackClip(trackId: string): void {
    this.activeClipIdsByTrack.delete(trackId);
    this.queuedClipIdsByTrack.delete(trackId);
    if (this.activeClipIdsByTrack.size === 0) {
      this.stop(true);
    }
  }

  private playbackSessionId = 0;

  private computeScoreSignature(score: CompiledScore): string {
    let hash = 2166136261 >>> 0;
    const mixInt = (n: number) => {
      hash ^= n & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= (n >>> 8) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= (n >>> 16) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= (n >>> 24) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
    };
    const mixHash = (str: string) => {
      for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
    };
    for (const d of score.defs) {
      mixHash(d.id || '');
      mixHash(d.patch || '');
      mixHash(d.style || '');
      mixInt(Math.round((d.volume ?? 100) * 10));
      mixInt(Math.round((d.pan ?? 0) * 100));
      if (d.groupId) mixHash(d.groupId);
      if (d.fxChain) mixHash(JSON.stringify(d.fxChain));
      if (d.sends) mixHash(JSON.stringify(d.sends));
    }
    for (let i = 0; i < score.events.length; i++) {
      const ev = score.events[i];
      if (ev.trackId) mixHash(ev.trackId);
      if (ev.startTime) {
        mixInt(ev.startTime.numerator);
        mixInt(ev.startTime.denominator);
      }
      if (ev.duration) {
        mixInt(ev.duration.numerator);
        mixInt(ev.duration.denominator);
      }
      mixInt(ev.pitch?.midi ?? -1);
      if (ev.rawToken) mixHash(ev.rawToken);
    }
    return JSON.stringify({
      title: score.meta?.title || '',
      tempo: score.meta?.tempo || 120,
      time: score.meta?.time || '4/4',
      seating: score.meta?.seating || this.seatingPreset,
      tier: score.meta?.soundfontTier || this.orchestralTier,
      defsLen: score.defs.length,
      eventsLen: score.events.length,
      contentHash: hash >>> 0,
      muted: Array.from(this.mutedTracks).sort().join(','),
      soloed: Array.from(this.soloedTracks).sort().join(','),
      vols: Array.from(this.trackVolumes.entries()),
      pans: Array.from(this.trackPans.entries()),
      masterVol: Math.round(this.masterVolumeScalar * 1000),
      sfBanks: this.soundfontLoader.getCachedBankCount(),
    });
  }

  /**
   * 1-Click Score Pre-Downloader & Offline Synth Prebaker (`⬇ Pre-Download`):
   * 1. Pre-downloads and decodes all required SoundFont banks for `score` (2 banks at a time, 25s timeout).
   * 2. Pre-renders 100% of the score's `ContinuousSynthEngine` voices and `.fx(...)` chains into memory
   *    in non-blocking 10-voice batches so subsequent `playScore(score)` runs with zero runtime synthesis!
   */
  public async predownloadAndCacheScore(
    score: CompiledScore,
    onProgress?: (progress: { percent: number; label: string; done: boolean }) => void
  ): Promise<{ banksCached: number; notesDecoded: number; synthVoicesBaked: number }> {
    this.unlockAudioContext();
    let ctx: AudioContext | null = null;
    try {
      ctx = this.ensureContext();
    } catch {
      ctx = null;
    }

    onProgress?.({ percent: 5, label: 'Downloading SoundFont banks...', done: false });

    const sfStats = await this.soundfontLoader.predownloadScoreAssets(ctx, score, (sfProg) => {
      const bankRatio =
        sfProg.totalBanks > 0 ? sfProg.loadedBanks / sfProg.totalBanks : 1;
      const noteRatio =
        sfProg.totalNotes > 0 ? sfProg.decodedNotes / sfProg.totalNotes : 1;
      const pct = Math.min(45, Math.round((bankRatio * 0.5 + noteRatio * 0.5) * 45));
      onProgress?.({
        percent: pct,
        label: `Caching Samples (${sfProg.loadedBanks}/${sfProg.totalBanks} banks)...`,
        done: false,
      });
    });

    const timeline = this.buildScheduledTimeline(score);
    const tempoBpm = Number(score.meta?.tempo) || 120;
    let synthVoicesBaked = 0;

    if (this.timelineHasContinuousSynth && ctx && typeof ctx.createBuffer === 'function') {
      const synthIndices: number[] = [];
      for (let i = 0; i < timeline.length; i++) {
        const it = timeline[i];
        if (this.isContinuousSynthItem(it)) {
          synthIndices.push(i);
        }
      }

      const totalSynth = synthIndices.length;
      const BATCH_SIZE = 10;
      const MAX_PREBAKE_SYNTH_BYTES = 32 * 1024 * 1024; // 32 MiB ceiling [T2]
      let prebakedSynthBytes = 0;
      let hitSynthRamCap = false;
      for (let b = 0; b < totalSynth && !hitSynthRamCap; b += BATCH_SIZE) {
        const slice = synthIndices.slice(b, b + BATCH_SIZE);
        for (const idx of slice) {
          const item = timeline[idx];
          if (!item.prebakedBuffer) {
            const sr = ctx.sampleRate || 44100;
            const isStacc =
              item.event.physics?.articulation === 'stacc' ||
              item.event.physics?.articulation === 'staccato';
            const relSec = isStacc ? 0.14 : 0.28;
            const totalSec = Math.max(0.06, item.durSec + relSec);
            const frames = Math.max(128, Math.floor(totalSec * sr));
            const bufBytes = frames * 2 * 4;
            if (prebakedSynthBytes + bufBytes > MAX_PREBAKE_SYNTH_BYTES) {
              hitSynthRamCap = true;
              break;
            }
            const buf = ctx.createBuffer(2, frames, sr);
            const left = buf.getChannelData(0);
            const right = buf.getChannelData(1);

            ContinuousSynthEngine.renderVoiceIntoTrackStem(
              left,
              right,
              0,
              frames,
              sr,
              tempoBpm,
              idx + 1,
              item
            );
            const activeFxChain = AbletonAudioFxEngine.resolveActiveFxChain(
              item.def,
              item.event
            );
            if (activeFxChain.length > 0) {
              AbletonAudioFxEngine.applyFxChainToSlice(
                left,
                right,
                0,
                frames,
                sr,
                activeFxChain,
                {
                  lyric: item.event.physics?.lyric,
                  carrierFreqHz: item.freq,
                }
              );
            }
            item.prebakedBuffer = buf;
            prebakedSynthBytes += bufBytes;
          }
          synthVoicesBaked++;
        }

        const pct =
          45 +
          Math.round(
            (Math.min(totalSynth, b + BATCH_SIZE) / Math.max(1, totalSynth)) * 55
          );
        onProgress?.({
          percent: Math.min(99, pct),
          label: `Pre-baking Synth Voices (${synthVoicesBaked}/${totalSynth})...`,
          done: false,
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    this.scheduledTimeline = timeline;
    const scoreSig = this.computeScoreSignature(score);
    this.prebakedScoreSignature = scoreSig;

    // Gate monolithic master mix buffer caching to <= 180s and <= 5000 events so 42-minute symphonies
    // never allocate an 849 MiB monolithic AudioBuffer!
    const { totalSeconds: preDownloadSec } = this.calculateScoreDuration(score);
    const canCacheMonolithicMaster = preDownloadSec <= 180 && timeline.length <= 5000;
    if (
      canCacheMonolithicMaster &&
      ctx &&
      typeof ctx.createBuffer === 'function' &&
      !this.soundfontLoader.isTestEnvironment()
    ) {
      onProgress?.({
        percent: 96,
        label: 'Mastering Full Score Buffer...',
        done: false,
      });
      await new Promise((r) => setTimeout(r, 0));
      const rendered = await this.renderScoreToStereoPcm(score);
      const mixBuf = ctx.createBuffer(
        2,
        rendered.left.length,
        rendered.sampleRate
      );
      mixBuf.getChannelData(0).set(rendered.left);
      mixBuf.getChannelData(1).set(rendered.right);
      this.cachedMasterMixBuffer = mixBuf;
      this.cachedMasterMixSignature = scoreSig;
    }

    onProgress?.({ percent: 100, label: 'Cached Offline', done: true });

    return {
      banksCached: sfStats.banksCached,
      notesDecoded: sfStats.notesDecoded,
      synthVoicesBaked,
    };
  }

  public async playScore(score: CompiledScore): Promise<void> {
    this.stop(false);
    const sessionId = ++this.playbackSessionId;

    const ctx = this.ensureContext();
    this.rebuildMasterChain(ctx);
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      await ctx.resume();
    }

    const { totalQuarterBeats, totalSeconds } = this.calculateScoreDuration(score);
    this.totalQuarterBeats = totalQuarterBeats;
    this.scoreDurationSec = totalSeconds;
    this.tempoBpm = Number(score.meta?.tempo) || 120;

    const currentSig = this.computeScoreSignature(score);
    const hasPrebakedTimeline =
      this.prebakedScoreSignature === currentSig &&
      this.scheduledTimeline.length > 0 &&
      this.countInBars === 0;

    if (!hasPrebakedTimeline) {
      this.scheduledTimeline = this.buildScheduledTimeline(score);
      this.prebakedScoreSignature = this.countInBars === 0 ? currentSig : null;
    }

    const [beatsStr] = (score.meta?.time || '4/4').split('/');
    const beatsPerBar = Math.max(1, parseInt(beatsStr, 10) || 4);
    const countInSec = this.countInBars > 0 ? this.countInBars * beatsPerBar * (60 / this.tempoBpm) : 0;
    if (countInSec > 0) {
      for (const item of this.scheduledTimeline) {
        item.startSec += countInSec;
      }
      this.scoreDurationSec += countInSec;
    }
    const metronomeTicks =
      this.isMetronomeEnabled || this.countInBars > 0
        ? MetronomeAndCaptureEngine.buildMetronomeSchedule(
            this.totalQuarterBeats,
            this.tempoBpm,
            score.meta?.time || '4/4',
            this.countInBars
          )
        : [];
    let nextMetronomeIdx = 0;
    this.nextScheduleIndex = 0;
    this.nextBakeScanIndex = 0;
    this.isPlaying = true;

    if (score.meta?.seating) {
      this.setOrchestralSeating(score.meta.seating);
    }
    this.activeScoreSoundfontTier = score.meta?.soundfontTier
      ? normalizeOrchestralTier(score.meta.soundfontTier)
      : null;
    this.schedulerWarnedErrors.clear();
    this.spessaLiveTrackChannels.clear();
    this.spessaActiveNoteCounts.clear();
    this.spessaAdapter?.resetTrackChannelAssignments();
    let spessaLiveActive = false;
    if (this.timelineHasOrchestralTracks) {
      const scoreTier = this.activeScoreSoundfontTier ?? this.orchestralTier;
      const hasRealTier2 = Boolean(this.orchestralCore?.hasRealRecordedSamples());
      const wantsSpessa =
        (!hasRealTier2 && (scoreTier === 'auto' || scoreTier === 'spessasynth')) ||
        score.defs.some((d) => d.soundfontTier === 'spessasynth');

      if (wantsSpessa && scoreTier !== 'procedural') {
        if (!this.spessaAdapter) {
          this.spessaAdapter = new SpessaSynthAdapter({
            sampleRate: ctx.sampleRate || 48000,
            dryOnly: true,
          });
        }
        if (!this.spessaAdapter.getLoadedBankInfo()) {
          this.setAudioTierStatus('loading_sf3');
          await this.spessaAdapter.ensureTier1Sf3Loaded();
          if (!this.isPlaying || this.playbackSessionId !== sessionId) {
            this.setAudioTierStatus(this.computeCurrentAudioTierStatus());
            return;
          }
        }
        if (this.spessaAdapter.getLoadedBankInfo()) {
          const spessaLiveOk = await this.ensureSpessaLiveAttached(ctx);
          if (!this.isPlaying || this.playbackSessionId !== sessionId) return;
          if (spessaLiveOk && this.spessaAdapter.isLiveBankReady()) {
            spessaLiveActive = true;
            this.spessaAdapter.resetTrackChannelAssignments();
            for (let i = 0; i < this.scheduledTimeline.length; i++) {
              const it = this.scheduledTimeline[i];
              if (it.enginePath !== 'orchestra' || it.bypassOrchestraCore) continue;
              const tId = it.event.trackId || 'orch';
              if (this.spessaLiveTrackChannels.has(tId)) continue;
              const prog = SpessaSynthAdapter.resolveGmProgramForInstrument(
                it.sfInstrument || it.patch || 'violin'
              );
              const ch = this.spessaAdapter.allocateChannelForTrack(tId, prog.isPercussion);
              this.spessaLiveTrackChannels.set(tId, ch);
              this.spessaAdapter.setChannelProgram(ch, prog.program, prog.bank, prog.isPercussion);
              const initPan = Math.max(0, Math.min(127, Math.round(((it.pan ?? 0) + 1) * 63.5)));
              const initVol = Math.max(
                1,
                Math.min(127, Math.round(Math.min(1.0, Math.max(0.05, it.amp ?? 0.85)) * 118))
              );
              this.spessaAdapter.controlChange(ch, 10, initPan);
              this.spessaAdapter.controlChange(ch, 7, initVol);
              this.spessaAdapter.controlChange(ch, 11, 127);
            }
          }
        }
      }

      const needsWorkletFallback =
        hasRealTier2 ||
        !spessaLiveActive ||
        scoreTier === 'sfz' ||
        scoreTier === 'procedural' ||
        score.defs.some((d) => d.soundfontTier === 'sfz' || d.soundfontTier === 'procedural');

      if (needsWorkletFallback) {
        await this.initOrchestralWorklet(ctx);
        if (!this.isPlaying || this.playbackSessionId !== sessionId) return;
        if (this.orchestralWorkletReady && this.orchestralWorkletNode) {
          // Pre-synthesize & transfer compact Int16 zones per-instrument, awaiting ZONE_READY BEFORE epoch [B3]
          await this.hydrateOrchestralWorkletTimeline(ctx, this.scheduledTimeline, sessionId);
          if (!this.isPlaying || this.playbackSessionId !== sessionId) return;
        }
      }

      if (hasRealTier2 && scoreTier !== 'spessasynth' && scoreTier !== 'procedural') {
        this.setAudioTierStatus('tier2_sfz');
      } else if (
        spessaLiveActive ||
        (this.spessaAdapter?.isLiveBankReady() && scoreTier !== 'procedural')
      ) {
        this.setAudioTierStatus('tier1_sf3');
      } else {
        this.setAudioTierStatus('fallback_procedural');
      }
    }

    // Skip legacy MP3 prewarmScoreSamples when ALL orchestral tracks route to SpessaSynth or AudioWorklet [Audio-Dropouts P1]
    let hasLegacySoundfontTrack =
      (!this.orchestralWorkletReady && !spessaLiveActive) || !this.timelineHasOrchestralTracks;
    if (!hasLegacySoundfontTrack) {
      for (let i = 0; i < this.scheduledTimeline.length; i++) {
        const it = this.scheduledTimeline[i];
        if (it.sfInstrument && (it.enginePath !== 'orchestra' || it.bypassOrchestraCore)) {
          hasLegacySoundfontTrack = true;
          break;
        }
      }
    }
    if (hasLegacySoundfontTrack) {
      await this.soundfontLoader.prewarmScoreSamples(ctx, score);
    }
    if (!this.isPlaying || this.playbackSessionId !== sessionId) return;

    const baseTempo = this.tempoBpm;
    const tempoMap = score.meta?.tempoMap;
    let lastRafTimeMs = 0;
    let lastTrackedStartCtxTime = -1;
    let lastMonotonicElapsedSec = 0;
    let lastObservedCtxTime = -1;
    let lastAudioClockAdvanceWallMs = 0;
    const rafDeltaRing = new Float32Array(30);
    let rafDeltaCount = 0;
    let rafDeltaCursor = 0;
    const rafDeltaTmp: number[] = [];
    let detectedRefreshRateHz = 60;
    // Capture a clamped baseline hardware latency once per session so mid-stream Bluetooth A2DP
    // outputLatency renegotiations never cause the visual playhead to snap backward and flicker.
    const sessionHwLatencySec = Math.min(
      0.18,
      Math.max(
        0,
        Number((ctx as unknown as { outputLatency?: number }).outputLatency) ||
          Number((ctx as unknown as { baseLatency?: number }).baseLatency) ||
          0
      )
    );

    const tickVisualProgress = (frameTimeMs: DOMHighResTimeStamp) => {
      if (!this.isPlaying || this.playbackSessionId !== sessionId || !this.ctx) return;
      this.rafId = requestAnimationFrame(tickVisualProgress);

      if (lastRafTimeMs > 0) {
        const elapsedRafMs = frameTimeMs - lastRafTimeMs;
        // Guard only against duplicate synthetic sub-millisecond calls (< 1.5ms);
        // allow up to 500Hz native hardware VSync!
        if (elapsedRafMs < 1.5) {
          return;
        }
        if (elapsedRafMs >= 1.8 && elapsedRafMs <= 50) {
          rafDeltaRing[rafDeltaCursor] = elapsedRafMs;
          rafDeltaCursor = (rafDeltaCursor + 1) % 30;
          if (rafDeltaCount < 30) rafDeltaCount++;
          if (rafDeltaCount >= 6 && rafDeltaCursor % 6 === 0) {
            rafDeltaTmp.length = rafDeltaCount;
            for (let ri = 0; ri < rafDeltaCount; ri++) rafDeltaTmp[ri] = rafDeltaRing[ri];
            detectedRefreshRateHz = estimateRefreshRateFromDeltas(rafDeltaTmp).snappedHz;
          }
        }
      }
      lastRafTimeMs = frameTimeMs;

      playbackDiag.recordVisualFrame();

      if (this.startContextTime !== lastTrackedStartCtxTime) {
        lastTrackedStartCtxTime = this.startContextTime;
        lastMonotonicElapsedSec = 0;
        lastObservedCtxTime = -1;
        lastAudioClockAdvanceWallMs = frameTimeMs;
      }

      const now = this.ctx.currentTime;
      if (now !== lastObservedCtxTime) {
        lastObservedCtxTime = now;
        lastAudioClockAdvanceWallMs = frameTimeMs;
      }
      const subQuantumSec =
        lastAudioClockAdvanceWallMs > 0
          ? Math.min(0.012, Math.max(0, (frameTimeMs - lastAudioClockAdvanceWallMs) / 1000))
          : 0;

      const candidateElapsed = Math.max(
        0,
        now + subQuantumSec - this.startContextTime - sessionHwLatencySec
      );
      const rawElapsed = Math.max(lastMonotonicElapsedSec, candidateElapsed);
      lastMonotonicElapsedSec = rawElapsed;

      const audibleScoreSec = Math.max(0, rawElapsed - countInSec);
      const currentWhole = this.secondsToWholeNote(
        audibleScoreSec,
        baseTempo,
        tempoMap,
        score.meta?.rubato
      );
      const currentBeat = Math.min(this.totalQuarterBeats, currentWhole * 4);
      const activeTempo = this.getTempoAtWholeNote(currentWhole, baseTempo, tempoMap);
      const currentMeasure = Math.floor(currentWhole) + 1;
      const beatInMeasure = (currentWhole - Math.floor(currentWhole)) * beatsPerBar + 1;

      this.emitPlayheadTick(currentBeat, rawElapsed, currentMeasure, beatInMeasure, true, activeTempo);

      this.onProgress?.({
        isPlaying: true,
        currentQuarterBeat: currentBeat,
        totalQuarterBeats: this.totalQuarterBeats,
        currentTimeSec: rawElapsed,
        totalDurationSec: this.scoreDurationSec,
        currentTempoBpm: activeTempo,
        currentRefreshRateHz: detectedRefreshRateHz,
      });
    };

    // Reuse signature unless new SoundFont banks were decoded during prewarm
    const postWarmSig = this.computeScoreSignature(score);

    // If the user explicitly pre-mastered this exact score via `predownloadAndCacheScore`,
    // stream the cached master buffer directly. Otherwise use the non-blocking real-time
    // lookahead scheduler + Web Worker voice bake pool so pressing Play starts immediately!
    if (
      !this.soundfontLoader.isTestEnvironment() &&
      this.cachedMasterMixBuffer &&
      this.cachedMasterMixSignature === postWarmSig &&
      typeof ctx.createBufferSource === 'function'
    ) {
      const baseStart = ctx.currentTime + 0.04;
      this.startContextTime = baseStart;

      const src = ctx.createBufferSource();
      src.buffer = this.cachedMasterMixBuffer;
      const outNode = this.masterGain ?? ctx.destination;
      src.connect(outNode);
      src.start(baseStart + countInSec);

      const handle: ActiveVoiceCleanup = {
        stopAndDisconnect: () => {
          try {
            src.stop();
          } catch {}
          try {
            src.disconnect();
          } catch {}
        },
        fadeOutAndStop: (whenSec: number) => {
          try {
            src.stop(whenSec + 0.02);
          } catch {}
        },
      };
      this.activeVoices.add(handle);
      this.activeVoiceMeta.set(handle, {
        startTime: baseStart + countInSec,
        endTime: baseStart + countInSec + this.scoreDurationSec,
      });

      const monitorMasterStream = () => {
        if (!this.isPlaying || !this.ctx) return;
        const now = this.ctx.currentTime;
        const elapsed = Math.max(0, now - this.startContextTime);

        while (
          nextMetronomeIdx < metronomeTicks.length &&
          metronomeTicks[nextMetronomeIdx].timeSec <= elapsed + 0.5
        ) {
          const tick = metronomeTicks[nextMetronomeIdx];
          if (
            (this.isMetronomeEnabled || tick.isCountIn) &&
            tick.timeSec >= elapsed - 0.035
          ) {
            this.scheduleMetronomeClick(
              this.ctx,
              this.startContextTime + tick.timeSec,
              tick.frequencyHz,
              tick.isDownbeat
            );
          }
          nextMetronomeIdx++;
        }

        if (elapsed >= this.scoreDurationSec) {
          if (this.isLooping) {
            this.playScore(score);
            return;
          }
          this.stop(true);
        }
      };

      monitorMasterStream();
      this.schedulerIntervalId = window.setInterval(monitorMasterStream, 50);
      this.rafId = requestAnimationFrame(tickVisualProgress);
      return;
    }

    // Guard VoiceBakePool worker creation behind timelineHasContinuousSynth [MGC-12]
    const pool = this.timelineHasContinuousSynth ? this.getBakePool() : null;
    playbackDiag.startSession(
      this.scheduledTimeline.length,
      this.tempoBpm,
      score.meta?.title || 'Untitled',
      ctx.currentTime + 0.05
    );
    const diagCap = Math.min(2000, this.scheduledTimeline.length);
    const diagEvents = new Array(diagCap);
    for (let di = 0; di < diagCap; di++) {
      const it = this.scheduledTimeline[di];
      diagEvents[di] = {
        startSec: it.startSec,
        durSec: it.durSec,
        track: {
          id: it.event.trackId || 'pno',
          style: it.style,
          patch: it.patch,
        },
        event: {
          measure: (it.event as any).measureNumber || (it.event as any).measure || 1,
          beat:
            (it.event as any).beat ||
            (it.event.startTime
              ? Number((((it.event.startTime.numerator / it.event.startTime.denominator) % 1) * 4 + 1).toFixed(2))
              : 1),
          type: (it.event as any).type || 'note',
        },
      };
    }
    playbackDiag.recordTimelineCompilation(diagEvents, this.tempoBpm, beatsPerBar);

    if (this.timelineHasContinuousSynth) {
      if (pool) {
        const startupBakes = this.requestWorkerBakes(
          ctx,
          this.scheduledTimeline,
          this.tempoBpm,
          0,
          8.0
        );
        if (startupBakes.length > 0) {
          await Promise.race([
            Promise.all(startupBakes),
            new Promise((resolve) => setTimeout(resolve, 350)),
          ]);
        }
      } else {
        this.prebakeContinuousSynthTimeline(
          ctx,
          this.scheduledTimeline,
          this.tempoBpm,
          0,
          2.5,
          12,
          55
        );
      }
    }

    if (!this.isPlaying || this.playbackSessionId !== sessionId) return;

    // Anchor AudioWorklet sample epoch AFTER zone hydration, prewarmScoreSamples & startupBakes [B4]
    const epochNow = ctx.currentTime;
    const baseStart = epochNow + 0.05;
    this.startContextTime = baseStart;
    this.workletEpochContextTime = epochNow;
    if (this.timelineHasOrchestralTracks && this.orchestralWorkletReady && this.orchestralWorkletNode) {
      try {
        this.orchestralWorkletNode.port.postMessage({
          type: ORCHESTRA_MSG_TYPES.RESET,
          clearZones: false,
          useAbsoluteFrame: true,
          epochAudioFrame: Math.floor(epochNow * (ctx.sampleRate || 48000)),
        });
      } catch {
        // Ignore
      }
    }

    if (!this.soundfontLoader.isTestEnvironment()) {
      const baseLat = Number((ctx as unknown as { baseLatency?: number }).baseLatency) || 0;
      const sf3Channels = this.spessaAdapter?.getAllocatedChannelCount() ?? 0;
      const sf3Presets = this.spessaAdapter?.getPresetCount() ?? 0;
      const sf3VoiceCap = this.spessaAdapter?.getVoiceCap() ?? 0;
      console.info(
        `[Tenuto Audio] tier=${this.audioTierStatus} sr=${ctx.sampleRate}Hz baseLatency=${baseLat.toFixed(4)}s maxWorkletMs=${this.workletMaxQuantumMs.toFixed(2)} sf3Channels=${sf3Channels} sf3Presets=${sf3Presets} sf3VoiceCap=${sf3VoiceCap}`
      );
    }

    // 0.45s (>= 400ms) schedule lookahead buffers Chrome/Windows GC pauses and timer jitter cleanly
    const DEFAULT_LOOKAHEAD_SEC = 0.45;
    let schedulerSubTick = 0;
    let nextWrapIndex = 0;

    const dispatchTimelineItem = (
      audioCtx: AudioContext,
      item: ScheduledNoteEvent,
      absStartSec: number,
      latenessSec: number,
      now: number
    ) => {
      try {
        if (!item || !Number.isFinite(item.durSec) || !Number.isFinite(item.midi)) {
          return;
        }
        if (latenessSec <= 0.04) {
          this.triggerRealtimeVoice(audioCtx, item, absStartSec, 0);
        } else {
          // If a main-thread GC or UI frame spike delayed the timer past item.startSec,
          // recover both short drum/ratchet hits and sustained notes immediately instead of dropping them!
          const recoverOffset =
            item.style === 'grid' || item.gridKey || item.durSec <= 0.35 ? 0 : latenessSec;
          if (item.durSec - recoverOffset >= 0.02) {
            this.triggerRealtimeVoice(audioCtx, item, now + 0.006, recoverOffset);
          }
        }
      } catch (err) {
        this.logThrottledSchedulerError(
          `dispatch(${item?.event?.trackId ?? 'unknown'})`,
          err
        );
      }
    };

    const scheduleLookaheadSlice = () => {
      if (!this.isPlaying || this.playbackSessionId !== sessionId || !this.ctx) return;
      const tickWallStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const now = this.ctx.currentTime;
      const elapsed = Math.max(0, now - this.startContextTime);
      // Widen lookahead when the browser tab is hidden so 1s background timer throttling never drops notes
      const lookaheadSec =
        typeof document !== 'undefined' && document.hidden ? 1.5 : DEFAULT_LOOKAHEAD_SEC;

      schedulerSubTick++;
      // Skip 40 Hz O(N) bake scans & worker pool entirely on 0-synth orchestral scores [MGC-12]
      if (this.timelineHasContinuousSynth) {
        const activePool = this.getBakePool();
        if (activePool) {
          activePool.cancelStaleJobs(elapsed);
        }

        const shouldRefillRing =
          schedulerSubTick % 2 === 1 ||
          (activePool !== null && activePool.queuedCount < 8);

        if (shouldRefillRing) {
          this.voiceRingBuffer.evictTimelineWindow(
            this.scheduledTimeline,
            elapsed,
            1.5,
            60.0,
            this.isLooping
          );

          if (activePool) {
            this.requestWorkerBakes(
              this.ctx,
              this.scheduledTimeline,
              this.tempoBpm,
              elapsed,
              elapsed + 8.0
            );
          } else {
            this.prebakeContinuousSynthTimeline(
              this.ctx,
              this.scheduledTimeline,
              this.tempoBpm,
              elapsed,
              elapsed + 2.5,
              2,
              6
            );
          }
        }
      }
      if (this.activeVoices.size > 32 && schedulerSubTick % 2 === 0) {
        this.pruneFinishedVoices(now);
      }

      while (
        nextMetronomeIdx < metronomeTicks.length &&
        metronomeTicks[nextMetronomeIdx].timeSec <= elapsed + lookaheadSec
      ) {
        const tick = metronomeTicks[nextMetronomeIdx];
        nextMetronomeIdx++;
        if (
          (this.isMetronomeEnabled || tick.isCountIn) &&
          tick.timeSec >= elapsed - 0.035
        ) {
          try {
            this.scheduleMetronomeClick(
              this.ctx,
              this.startContextTime + tick.timeSec,
              tick.frequencyHz,
              tick.isDownbeat
            );
          } catch (err) {
            this.logThrottledSchedulerError('metronome', err);
          }
        }
      }

      const musicalLoopSec = Math.max(0.1, this.scoreDurationSec - countInSec);
      this.inSchedulerTickBatch = true;
      this.workletBatchCount = 0;
      try {
        while (
          this.nextScheduleIndex < this.scheduledTimeline.length &&
          this.scheduledTimeline[this.nextScheduleIndex].startSec <= elapsed + lookaheadSec
        ) {
          const item = this.scheduledTimeline[this.nextScheduleIndex];
          this.nextScheduleIndex++;
          const latenessSec = elapsed - item.startSec;
          dispatchTimelineItem(this.ctx, item, this.startContextTime + item.startSec, latenessSec, now);
        }

        // Sample-accurate loop-wrap lookahead: pre-schedule Loop 2+ downbeat events inside the SAME tick [B9]
        if (this.isLooping && elapsed + lookaheadSec >= this.scoreDurationSec) {
          const nextLoopStartCtx = this.startContextTime + musicalLoopSec;
          while (
            nextWrapIndex < this.scheduledTimeline.length &&
            musicalLoopSec + this.scheduledTimeline[nextWrapIndex].startSec <= elapsed + lookaheadSec
          ) {
            const wrapItem = this.scheduledTimeline[nextWrapIndex];
            nextWrapIndex++;
            const wrapLatenessSec = elapsed - (musicalLoopSec + wrapItem.startSec);
            dispatchTimelineItem(
              this.ctx,
              wrapItem,
              nextLoopStartCtx + wrapItem.startSec,
              wrapLatenessSec,
              now
            );
          }
        }
      } finally {
        this.inSchedulerTickBatch = false;
        this.flushOrchestralWorkletBatch();
      }

      const tickDurationMs =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - tickWallStart;
      const currentWhole = this.secondsToWholeNote(
        Math.max(0, elapsed - countInSec),
        baseTempo,
        tempoMap,
        score.meta?.rubato
      );
      const currentMeasure = Math.floor(currentWhole) + 1;
      const currentBeatInBar = (currentWhole - Math.floor(currentWhole)) * beatsPerBar + 1;

      this.sampleHardwareSignalTelemetry(now, elapsed, currentMeasure, currentBeatInBar);

      playbackDiag.recordSchedulerTick({
        playheadSec: elapsed,
        measure: currentMeasure,
        beat: currentBeatInBar,
        audioCtxState: String(this.ctx.state || 'running'),
        audioCtxCurrentTime: now,
        schedulerCpuMs: tickDurationMs,
        activeVoices: this.activeVoices.size,
        totalTimelineEvents: this.scheduledTimeline.length,
        timelineCursor: this.nextScheduleIndex,
        deferredVoicesAwaiting: this.voicesAwaitingBake.size,
        pendingWorkerBakes: this.pendingBakes.size,
        ringBufferStats: this.voiceRingBuffer.stats,
      });

      if (elapsed >= this.scoreDurationSec) {
        if (this.isLooping) {
          // Seamless gapless loop restart: preserve active reverb tails and shift startContextTime
          // forward by the musical loop length, carrying forward nextWrapIndex without returning empty [B9]
          this.startContextTime += musicalLoopSec;
          this.nextScheduleIndex = nextWrapIndex;
          nextWrapIndex = 0;
          this.nextBakeScanIndex = 0;
          this.voicesAwaitingBake.clear();
          nextMetronomeIdx = metronomeTicks.findIndex((t) => !t.isCountIn);
          if (nextMetronomeIdx < 0) nextMetronomeIdx = metronomeTicks.length;

          // Immediately schedule any Loop 2+ events now inside the post-wrap lookahead window
          const postWrapElapsed = Math.max(0, now - this.startContextTime);
          while (
            this.nextScheduleIndex < this.scheduledTimeline.length &&
            this.scheduledTimeline[this.nextScheduleIndex].startSec <= postWrapElapsed + lookaheadSec
          ) {
            const postItem = this.scheduledTimeline[this.nextScheduleIndex];
            this.nextScheduleIndex++;
            const postLateness = postWrapElapsed - postItem.startSec;
            dispatchTimelineItem(
              this.ctx,
              postItem,
              this.startContextTime + postItem.startSec,
              postLateness,
              now
            );
          }
        } else {
          this.stop(true);
        }
      }
    };

    // Run audio lookahead immediately and on a steady 25ms timer independent of UI rendering
    scheduleLookaheadSlice();
    this.schedulerIntervalId = window.setInterval(scheduleLookaheadSlice, 25);

    this.rafId = requestAnimationFrame(tickVisualProgress);
  }

  public stop(notify: boolean = true): void {
    const wasPlaying = this.isPlaying;
    this.isPlaying = false;
    this.playbackSessionId++;
    this.pendingBakes.clear();
    this.pendingBakeKeys.clear();
    this.voicesAwaitingBake.clear();
    this.bakePool?.cancelPending();
    if (wasPlaying) {
      playbackDiag.stopSession(notify ? 'completed_or_user_stop' : 'restarting');
    }
    if (this.schedulerIntervalId !== null) {
      window.clearInterval(this.schedulerIntervalId);
      this.schedulerIntervalId = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    for (const voice of Array.from(this.activeVoices)) {
      voice.stopAndDisconnect();
    }
    this.activeVoices.clear();
    this.activeVoiceMeta.clear();
    this.activeChokeGroups.clear();

    this.clearSpessaLiveTimers();
    this.spessaAdapter?.stopAll(true);

    if (this.orchestralWorkletReady && this.orchestralWorkletNode) {
      try {
        this.orchestralWorkletNode.port.postMessage({
          type: ORCHESTRA_MSG_TYPES.RESET,
          clearZones: false,
        });
      } catch {
        // Ignore
      }
    }

    if (notify) {
      this.emitPlayheadTick(0, 0, 1, 1, false, this.tempoBpm);
      this.onProgress?.({
        isPlaying: false,
        currentQuarterBeat: 0,
        totalQuarterBeats: this.totalQuarterBeats,
        currentTimeSec: 0,
        totalDurationSec: this.scoreDurationSec,
        currentTempoBpm: this.tempoBpm,
      });
    }
  }

  /**
   * Dispatches a single live Tier 1 SF3 note into SpessaSynth with dynamic 48+ track channel
   * allocation, verified millisecond noteOn/noteOff timing parity, active pitch ref-counting,
   * and smooth multi-step CC11/CC1 swell automation for `.niente`, `.cresc`, `.dim`, and `.expr`.
   */
  public dispatchSpessaLiveNote(
    ctx: BaseAudioContext,
    item: ScheduledNoteEvent,
    safeStartSec: number,
    orchDurSec: number,
    options?: {
      adapterOverride?: SpessaSynthAdapter;
      scheduleTimer?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
      allowWhenStopped?: boolean;
    }
  ): { channel: number; midi: number; onDelayMs: number; offDelayMs: number } | null {
    const spessa = options?.adapterOverride ?? this.spessaAdapter;
    if (!spessa) return null;

    const tId = item.event.trackId || 'orch';
    const prog = SpessaSynthAdapter.resolveGmProgramForInstrument(
      item.sfInstrument || item.patch || 'violin'
    );
    let ch = this.spessaLiveTrackChannels.get(tId);
    if (ch === undefined) {
      ch = spessa.allocateChannelForTrack(tId, prog.isPercussion);
      this.spessaLiveTrackChannels.set(tId, ch);
      spessa.setChannelProgram(ch, prog.program, prog.bank, prog.isPercussion);
    }

    const activeSession = this.playbackSessionId;
    const allowWhenStopped = Boolean(options?.allowWhenStopped);
    const scheduleFn = options?.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clampByte = (v: number, lo: number, hi: number, fallback: number): number =>
      Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : fallback;

    const divGain = Number.isFinite(item.articulationPlan?.divisiGainScalar)
      ? Math.max(0.25, Math.min(1.0, item.articulationPlan!.divisiGainScalar))
      : 1.0;
    const rawVel = Number.isFinite(item.normalizedVelocity) ? item.normalizedVelocity! : 0.72;
    const vel = clampByte(rawVel * divGain * 127, 1, 127, 88);
    const cc1Start = clampByte((item.startDynD ?? 0.6) * 127, 0, 127, 76);
    const cc1End = clampByte((item.endDynD ?? item.startDynD ?? 0.6) * 127, 0, 127, cc1Start);

    const isNiente = Boolean(item.event.physics?.niente);
    const rawStartE = Number.isFinite(item.startExprE) ? item.startExprE! : 1.0;
    const rawEndE = Number.isFinite(item.endExprE) ? item.endExprE! : rawStartE;
    let cc11Start = clampByte(rawStartE * 127, 0, 127, 127);
    let cc11End = clampByte(rawEndE * 127, 0, 127, cc11Start);

    // Ensure non-niente notes start audible and .niente swells actually ramp across their duration
    if (!isNiente) {
      if (cc11Start <= 0) cc11Start = 127;
      if (cc11End <= 0) cc11End = cc11Start;
    } else if (item.swell === 'crescendo' || item.curveType === 'niente_in') {
      cc11Start = Math.min(cc11Start, 8);
      cc11End = Math.max(cc11End, 96);
    } else if (item.swell === 'diminuendo' || item.curveType === 'niente_out') {
      cc11Start = Math.max(cc11Start, 72);
      cc11End = 0;
    } else if (cc11Start === 0 && cc11End === 0) {
      // Bare `.niente` without explicit direction defaults to gentle dal niente swell
      cc11End = 84;
    }

    const cc10Pan = clampByte(((item.pan ?? 0) + 1) * 63.5, 0, 127, 64);
    const cc7Vol = clampByte(Math.min(1.0, Math.max(0.08, item.amp ?? 0.85)) * 118, 8, 127, 100);
    const midi = clampByte(item.midi, 0, 127, 60);
    const noteKey = `${ch}:${midi}`;

    const nowSec = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    const safeStart = Number.isFinite(safeStartSec) ? Math.max(nowSec, safeStartSec) : nowSec;
    const safeDurSec = Number.isFinite(orchDurSec) ? Math.max(0.03, orchDurSec) : 0.25;
    const onDelayMs = Math.max(0, Math.round((safeStart - nowSec) * 1000));
    const durMs = Math.max(30, Math.round(safeDurSec * 1000));
    const offDelayMs = onDelayMs + durMs;

    let noteOnFired = false;
    const triggerOn = () => {
      if ((!allowWhenStopped && !this.isPlaying) || this.playbackSessionId !== activeSession) return;
      noteOnFired = true;
      this.spessaActiveNoteCounts.set(noteKey, (this.spessaActiveNoteCounts.get(noteKey) ?? 0) + 1);
      spessa.controlChange(ch!, 7, cc7Vol);
      spessa.controlChange(ch!, 10, cc10Pan);
      spessa.controlChange(ch!, 1, cc1Start);
      spessa.controlChange(ch!, 11, cc11Start);
      spessa.noteOn(ch!, midi, vel, { isNiente });
    };

    if (onDelayMs <= 4 && !options?.scheduleTimer) {
      triggerOn();
    } else {
      const onTimer = scheduleFn(() => {
        this.spessaLiveTimers.delete(onTimer);
        triggerOn();
      }, onDelayMs);
      this.spessaLiveTimers.add(onTimer);
    }

    // Schedule smooth multi-step CC11 / CC1 ramps for .niente, .cresc, .dim, and .expr notes
    const needsSwellRamp = Math.abs(cc11End - cc11Start) >= 4 || Math.abs(cc1End - cc1Start) >= 4;
    if (needsSwellRamp && durMs >= 60) {
      const steps = Math.max(4, Math.min(12, Math.floor(durMs / 85)));
      const curveType: DynamicCurveType =
        item.curveType ??
        (isNiente
          ? cc11End >= cc11Start
            ? 'niente_in'
            : 'niente_out'
          : 'linear');
      for (let step = 1; step <= steps; step++) {
        const u = step / steps;
        const stepDelayMs = onDelayMs + Math.round(durMs * Math.min(0.96, u));
        const stepCc11 = clampByte(
          evaluateDynamicCurveScalar(u, cc11Start / 127, cc11End / 127, curveType) * 127,
          0,
          127,
          cc11End
        );
        const stepCc1 = clampByte(cc1Start + (cc1End - cc1Start) * u, 0, 127, cc1End);
        const ccTimer = scheduleFn(() => {
          this.spessaLiveTimers.delete(ccTimer);
          if ((!allowWhenStopped && !this.isPlaying) || this.playbackSessionId !== activeSession) return;
          if (!noteOnFired) return;
          if (Math.abs(cc11End - cc11Start) >= 4) {
            spessa.controlChange(ch!, 11, stepCc11);
          }
          if (Math.abs(cc1End - cc1Start) >= 4) {
            spessa.controlChange(ch!, 1, stepCc1);
          }
        }, stepDelayMs);
        this.spessaLiveTimers.add(ccTimer);
      }
    }

    const offTimer = scheduleFn(() => {
      this.spessaLiveTimers.delete(offTimer);
      if (this.playbackSessionId !== activeSession) return;
      if (!noteOnFired) return;
      const prevCount = this.spessaActiveNoteCounts.get(noteKey) ?? 0;
      if (prevCount <= 1) {
        this.spessaActiveNoteCounts.delete(noteKey);
        spessa.noteOff(ch!, midi);
      } else {
        this.spessaActiveNoteCounts.set(noteKey, prevCount - 1);
      }
    }, offDelayMs);
    this.spessaLiveTimers.add(offTimer);

    return { channel: ch, midi, onDelayMs, offDelayMs };
  }

  /**
   * Renders a single non-orchestral note into isolated note-sized stereo buffers so
   * `renderScoreInChunks` can splice it seamlessly across quantum-aligned chunk boundaries
   * without ever allocating full-song track stems.
   */
  private renderNonOrchestralNoteBuffer(
    item: ScheduledNoteEvent,
    noteFrames: number,
    sampleRate: number,
    tempoBpm: number,
    continuousVoiceSeed: number,
    hasTrackFxOrRouting: boolean,
    fxStateStore: Map<string, unknown>
  ): { bufL: Float32Array; bufR: Float32Array; vocodedPerNote: boolean } {
    const bufL = new Float32Array(noteFrames);
    const bufR = new Float32Array(noteFrames);
    const isDrum = item.style === 'grid' || Boolean(item.gridKey);
    let vocodedPerNote = false;

    if (!isDrum && this.isContinuousSynthItem(item)) {
      const activeFxChain = AbletonAudioFxEngine.resolveActiveFxChain(item.def, item.event);
      const vocoderFx = activeFxChain.find((f) => f.type.toLowerCase() === 'vocoder');
      ContinuousSynthEngine.renderVoiceIntoTrackStem(
        bufL,
        bufR,
        0,
        noteFrames,
        sampleRate,
        tempoBpm,
        continuousVoiceSeed,
        item
      );
      if (vocoderFx && item.event.physics?.lyric) {
        AbletonAudioFxEngine.applyTalkingVocoderToSlice(
          bufL,
          bufR,
          0,
          noteFrames,
          sampleRate,
          item.event.physics.lyric,
          vocoderFx.params,
          { lyric: item.event.physics.lyric, carrierFreqHz: item.freq }
        );
        vocodedPerNote = true;
      }
      return { bufL, bufR, vocodedPerNote };
    }

    const panAngle = (item.pan + 1) * 0.5 * (Math.PI * 0.5);
    const gainL = Math.cos(panAngle);
    const gainR = Math.sin(panAngle);
    const profile = this.getInstrumentArticulationProfile(
      item.sfInstrument,
      item.patch,
      item.event.physics,
      item.isPhraseContinuation,
      item.noteIndexInTrack,
      item.normalizedVelocity,
      item.cutoffHzOverride
    );
    const isStacc =
      item.event.physics?.articulation === 'stacc' ||
      item.event.physics?.articulation === 'staccato' ||
      Boolean(item.event.physics?.pizz);
    const releaseSec = isDrum
      ? item.sfInstrument === 'timpani'
        ? 1.15
        : 0.18
      : isStacc
        ? 0.32
        : Math.max(0.85, profile.releaseSec);

    // Deterministic per-note LCG so consecutive exportWavBlob() calls are bit-identical
    let rng = ((item.voiceSeed ?? 1) * 2654435761) | 1;
    const nextNoise = (): number => {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      return (rng >>> 0) / 2147483648 - 1.0;
    };

    const noteOnlyFxChain = hasTrackFxOrRouting
      ? item.event.physics?.fx && item.event.physics.fx.length > 0
        ? item.event.physics.fx
        : []
      : AbletonAudioFxEngine.resolveActiveFxChain(item.def, item.event);

    const applyNoteFx = (framesRendered: number) => {
      if (noteOnlyFxChain.length === 0 || framesRendered <= 0) return;
      AbletonAudioFxEngine.applyFxChainToSlice(
        bufL,
        bufR,
        0,
        Math.min(noteFrames, framesRendered),
        sampleRate,
        noteOnlyFxChain,
        {
          lyric: item.event.physics?.lyric,
          carrierFreqHz: item.freq,
          tempoBpm,
        }
      );
    };

    if (isDrum) {
      const key = (item.gridKey || 'k').toLowerCase();
      const isHammerBlow =
        item.sfInstrument === 'taiko_drum' ||
        item.event.trackId === 'ham' ||
        Boolean(item.def?.name?.toLowerCase().includes('hammer'));

      if (isHammerBlow) {
        const hammerFrames = Math.min(noteFrames, Math.floor(0.72 * sampleRate));
        let phSub = 0;
        let phBox1 = 0;
        let phBox2 = 0;
        let lpWood = 0;
        for (let i = 0; i < hammerFrames; i++) {
          const t = i / sampleRate;
          phSub += (2 * Math.PI * (31 + 27 * Math.exp(-t * 9.5))) / sampleRate;
          phBox1 += (2 * Math.PI * (86 + 34 * Math.exp(-t * 18))) / sampleRate;
          phBox2 += (2 * Math.PI * (132 + 48 * Math.exp(-t * 22))) / sampleRate;
          const sub = Math.sin(phSub) * Math.exp(-t * 5.2);
          const box =
            (Math.sin(phBox1) * 0.65 + Math.sin(phBox2) * 0.35) * Math.exp(-t * 14.5) * 0.65;
          const rawNoise = nextNoise() * Math.exp(-t * 65);
          lpWood += 0.095 * (rawNoise - lpWood);
          const sample = Math.tanh((sub + box + lpWood * 0.75) * 1.55) * item.amp * 1.15;
          bufL[i] += sample * gainL;
          bufR[i] += sample * gainR;
        }
        applyNoteFx(hammerFrames);
        return { bufL, bufR, vocodedPerNote };
      }

      if (
        item.sfInstrument === 'timpani' &&
        (key === 'k' || key === 'bd' || key === 'kick' || key === 'lt' || key === 'mt' || key === 'ht')
      ) {
        const timpMidi = key === 'ht' ? 52 : key === 'mt' ? 48 : 45;
        const timpSample = this.soundfontLoader.getCachedSampleForNote('timpani', timpMidi);
        if (timpSample) {
          const buf = timpSample.buffer;
          const ch0 = buf.getChannelData(0);
          const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
          const rateRatio = (buf.sampleRate / sampleRate) * timpSample.playbackRate;
          const maxFrames = Math.min(noteFrames, Math.floor(0.85 * sampleRate));
          let rPos = 0;
          for (let i = 0; i < maxFrames; i++) {
            const idx0 = Math.floor(rPos);
            if (idx0 >= ch0.length - 1) break;
            const frac = rPos - idx0;
            const s0 = ch0[idx0] + (ch0[idx0 + 1] - ch0[idx0]) * frac;
            const s1 = ch1[idx0] + (ch1[idx0 + 1] - ch1[idx0]) * frac;
            const env = Math.exp(-(i / sampleRate) * 3.5);
            bufL[i] += s0 * env * item.amp * 2.2 * gainL;
            bufR[i] += s1 * env * item.amp * 2.2 * gainR;
            rPos += rateRatio;
          }
          applyNoteFx(maxFrames);
          return { bufL, bufR, vocodedPerNote };
        }
      }

      const isKick = key === 'k' || key === 'bd' || key === 'kick' || item.midi === 36;
      const isClap = key === 'cp' || key === 'clap' || item.midi === 39;
      const isSnare = key === 's' || key === 'sd' || key === 'snare' || key === 'rim' || item.midi === 38;
      const isTom =
        key === 'lt' || key === 'mt' || key === 'ht' || item.midi === 45 || item.midi === 47 || item.midi === 50;
      const isOpenHat = key === 'oh' || key === 'cr' || key === 'rd' || item.midi === 46 || item.midi === 49;
      const durSec = isKick
        ? 0.32
        : isClap
          ? 0.24
          : isSnare
            ? 0.21
            : isTom
              ? 0.28
              : isOpenHat
                ? Math.min(0.28, item.durSec)
                : 0.058;
      const drumFrames = Math.min(noteFrames, Math.floor(durSec * sampleRate));

      let phase1 = 0;
      let phase2 = 0;
      let lpState = 0;
      let prevIn = 0;
      let hpState = 0;
      const w1 = (2 * Math.PI * 3171) / sampleRate;
      const w2 = (2 * Math.PI * 4483) / sampleRate;
      const w3 = (2 * Math.PI * 5869) / sampleRate;
      const w4 = (2 * Math.PI * 7331) / sampleRate;
      const w5 = (2 * Math.PI * 8923) / sampleRate;
      const w6 = (2 * Math.PI * 10459) / sampleRate;

      for (let i = 0; i < drumFrames; i++) {
        const t = i / sampleRate;
        let sample = 0;
        if (isKick) {
          phase1 += (2 * Math.PI * (34 + 120 * Math.exp(-t * 42))) / sampleRate;
          phase2 += (2 * Math.PI * (60 + 160 * Math.exp(-t * 55))) / sampleRate;
          const sub = Math.sin(phase1) * Math.exp(-t * 9.5);
          const body = Math.sin(phase2) * Math.exp(-t * 32) * 0.45;
          const click = nextNoise() * Math.exp(-t * 240) * 0.25;
          sample = Math.tanh((sub + body + click) * 1.4) * item.amp * 0.95;
        } else if (isClap) {
          let env = 0;
          if (t < 0.011) env = Math.exp(-(t / 0.0035));
          else if (t < 0.021) env = Math.exp(-((t - 0.011) / 0.0035));
          else if (t < 0.032) env = Math.exp(-((t - 0.021) / 0.004));
          else env = Math.exp(-((t - 0.032) / 0.055)) * 0.75;
          const rawNoise = nextNoise();
          lpState += 0.18 * (rawNoise - lpState);
          hpState = 0.92 * (hpState + lpState - prevIn);
          prevIn = lpState;
          sample = hpState * env * item.amp * 0.85;
        } else if (isSnare) {
          phase1 += (2 * Math.PI * (118 + 92 * Math.exp(-t * 38))) / sampleRate;
          phase2 += (2 * Math.PI * (185 + 160 * Math.exp(-t * 45))) / sampleRate;
          const shell = (Math.sin(phase1) * 0.65 + Math.sin(phase2) * 0.35) * Math.exp(-t * 24);
          const rawNoise = nextNoise();
          lpState += 0.32 * (rawNoise - lpState);
          hpState = 0.88 * (hpState + lpState - prevIn);
          prevIn = lpState;
          const wires = hpState * Math.exp(-t * 15) * 0.75;
          sample = (shell * 0.65 + wires) * item.amp * 0.85;
        } else if (isTom) {
          const baseTom = key === 'ht' ? 165 : key === 'mt' ? 125 : 92;
          phase1 += (2 * Math.PI * (baseTom + baseTom * 0.45 * Math.exp(-t * 28))) / sampleRate;
          sample = Math.sin(phase1) * Math.exp(-t * 11) * item.amp * 0.85;
        } else {
          const env = Math.exp(-t / (isOpenHat ? 0.095 : 0.015));
          const metallic =
            (Math.sin(i * w1) +
              Math.sin(i * w2) +
              Math.sin(i * w3) +
              Math.sin(i * w4) +
              Math.sin(i * w5) +
              Math.sin(i * w6)) *
            0.11;
          const raw = metallic + nextNoise() * 0.32;
          hpState = 0.72 * (hpState + raw - prevIn);
          prevIn = raw;
          sample = hpState * env * item.amp * (isOpenHat ? 0.48 : 0.38);
        }
        bufL[i] += sample * gainL;
        bufR[i] += sample * gainR;
      }
      applyNoteFx(drumFrames);
      return { bufL, bufR, vocodedPerNote };
    }

    if (
      item.patch.includes('wavetable') ||
      item.patch.includes('supersaw') ||
      item.patch.includes('flutter')
    ) {
      const wtParams = WavetableEngine.resolveParams(item.def, item.event.physics, item.cutoffHzOverride);
      WavetableEngine.renderNoteToStereoBuffer(
        bufL,
        bufR,
        0,
        noteFrames,
        sampleRate,
        item.freq,
        item.durSec,
        item.amp,
        item.pan,
        wtParams,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics
      );
      applyNoteFx(noteFrames);
      return { bufL, bufR, vocodedPerNote };
    }

    if (AbletonSynthSuite.isSupportedPatch(item.patch)) {
      const synthParams = AbletonSynthSuite.resolveParams(
        item.patch,
        item.def,
        item.event.physics,
        item.cutoffHzOverride
      );
      AbletonSynthSuite.renderNoteToStereoBuffer(
        bufL,
        bufR,
        0,
        noteFrames,
        sampleRate,
        item.freq,
        item.durSec,
        item.amp,
        item.pan,
        synthParams,
        item.swell,
        item.startAmp,
        item.endAmp,
        item.event.physics
      );
      applyNoteFx(noteFrames);
      return { bufL, bufR, vocodedPerNote };
    }

    if (
      SamplerAndDrumRackEngine.isGranulatorPatch(item.patch) ||
      SamplerAndDrumRackEngine.isSimplerTrack(item.style, item.patch, item.def)
    ) {
      SamplerAndDrumRackEngine.renderGranularOrSimplerNoteToStereo(
        bufL,
        bufR,
        0,
        noteFrames,
        sampleRate,
        item.freq,
        item.durSec,
        item.amp,
        item.pan,
        item.def,
        item.event,
        item.swell,
        item.startAmp,
        item.endAmp
      );
      applyNoteFx(noteFrames);
      return { bufL, bufR, vocodedPerNote };
    }

    // Legacy acoustic/synth harmonic fallback (e.g. non-orchestral tracks or vocoded choir)
    const isSub = item.patch.includes('sub') || item.patch.includes('808') || item.freq < 110;
    const isSustaining = isSustainingOrchestralInstrument(item.sfInstrument, item.patch);
    const attackSec = Math.min(profile.attackSec, Math.max(0.01, item.durSec * 0.45));
    const twoPiOverSr = (2 * Math.PI) / sampleRate;
    const hasSwell = item.swell === 'crescendo' || item.swell === 'diminuendo';
    const baseAmpScalar = hasSwell ? 1.0 : item.amp;
    const phys = item.event.physics;
    const curveType = item.curveType ?? 'linear';
    let ph1 = 0;
    let ph2 = 0;
    let lpState = 0;

    for (let i = 0; i < noteFrames; i++) {
      const t = i / sampleRate;
      let env = 1.0;
      let swellBrightness = 1.0;
      if (phys?.fp) {
        if (t < attackSec) env = t / attackSec;
        else if (t > 0.055) {
          const relP = Math.min(1, Math.max(0, t - item.durSec) / Math.max(0.001, releaseSec));
          env = 0.32 * Math.pow(1 - relP, 1.75);
        }
      } else if (hasSwell) {
        if (t < attackSec) {
          env = (t / attackSec) * item.startAmp;
          swellBrightness = item.startAmp;
        } else if (t <= item.durSec) {
          const u = (t - attackSec) / Math.max(0.001, item.durSec - attackSec);
          env = evaluateDynamicCurveScalar(u, item.startAmp, item.endAmp, curveType);
          swellBrightness = env;
        } else {
          const relP = Math.min(1, (t - item.durSec) / Math.max(0.001, releaseSec));
          env = item.endAmp * Math.pow(1 - relP, 1.75);
          swellBrightness = item.endAmp;
        }
      } else {
        if (t < attackSec) env = t / attackSec;
        else if (t <= item.durSec) {
          const decP = (t - attackSec) / Math.max(0.001, item.durSec - attackSec);
          env = isSustaining ? 1.0 : 0.55 + 0.45 * Math.exp(-decP * 1.8);
        } else {
          const relP = Math.min(1, (t - item.durSec) / Math.max(0.001, releaseSec));
          env = (isSustaining ? 1.0 : 0.55) * Math.pow(1 - relP, 1.75);
        }
      }

      let instFreq = item.freq;
      if (phys?.mpe) {
        const mpeEval = StudioAudioEngine.evaluateMpeAtNormalizedTime(
          phys.mpe,
          Math.min(1, t / Math.max(0.01, item.durSec))
        );
        if (mpeEval.bendSemitones !== 0) {
          instFreq *= Math.pow(2, mpeEval.bendSemitones / 12);
        }
        env *= mpeEval.pressureScalar;
        swellBrightness *= 0.6 + 0.8 * mpeEval.slideNorm;
      }

      ph1 += instFreq * twoPiOverSr;
      ph2 += instFreq * 1.0018 * twoPiOverSr;
      const wave = isSub
        ? Math.sin(ph1) * 0.8 + Math.sin(ph1 * 2) * 0.2
        : 0.58 * Math.sin(ph1) +
          0.24 * Math.sin(ph2 * 2) * Math.exp(-t * 2.2) +
          0.12 * Math.sin(ph1 * 3) * Math.exp(-t * 3.8) +
          0.06 * Math.sin(ph2 * 4) * Math.exp(-t * 5.5);

      const minCut = item.cutoffHzOverride !== undefined ? 80 : 950;
      const maxCut = item.cutoffHzOverride !== undefined ? 14000 : 6800;
      const dynCut = Math.max(minCut, Math.min(maxCut, profile.filterCutoffHz * Math.max(0.2, swellBrightness)));
      const lpAlpha = Math.min(0.85, (2 * Math.PI * dynCut) / sampleRate);
      lpState += lpAlpha * (wave - lpState);

      const sample = lpState * env * baseAmpScalar * 0.88;
      bufL[i] += sample * gainL;
      bufR[i] += sample * gainR;
    }

    applyNoteFx(noteFrames);
    return { bufL, bufR, vocodedPerNote };
  }

  /**
   * Unified quantum-aligned chunked streaming offline renderer shared by `exportWavBlob`,
   * `renderScoreToChunkedWav`, and `renderScoreToStereoPcm`.
   *
   * - Chunk size is strictly aligned to 128-frame AudioWorklet quanta (~4s: 176,384 @ 44.1k / 192,000 @ 48k).
   * - Orchestral tracks render through isolated `OrchestralEngineCore` (Tier 2 SFZ / Tier 3 procedural)
   *   or chunked `SpessaSynthAdapter` + `ConcertHallStageProcessor` (Tier 1) -> **0 MiB track stems**
   *   and **> 0.99 RT-vs-offline parity**.
   * - Non-orchestral stems reuse chunk-sized buffers + persistent `fxStateStore` + 16 KiB circular ER ring.
   */
  public async renderScoreInChunks(
    score: CompiledScore,
    options: ChunkedExportOptions,
    onChunk: (
      left: Float32Array,
      right: Float32Array,
      chunkLen: number,
      chunkStart: number,
      chunkIndex: number,
      totalChunks: number
    ) => void | Promise<void>
  ): Promise<{
    sampleRate: number;
    totalFrames: number;
    totalSeconds: number;
    totalQuarterBeats: number;
    peakWorkingRamBytes: number;
  }> {
    const sampleRate =
      options.sampleRate && options.sampleRate > 0 ? Math.floor(options.sampleRate) : 44100;
    const defaultChunkFrames = Math.max(
      ENGINE_QUANTUM_FRAMES,
      Math.floor((sampleRate * 4) / ENGINE_QUANTUM_FRAMES) * ENGINE_QUANTUM_FRAMES
    );
    const chunkFrames = Math.max(
      ENGINE_QUANTUM_FRAMES,
      Math.floor((options.chunkFrames ?? defaultChunkFrames) / ENGINE_QUANTUM_FRAMES) *
        ENGINE_QUANTUM_FRAMES
    );

    const { totalSeconds, totalQuarterBeats } = this.calculateScoreDuration(score);
    const renderDuration = Math.max(2, totalSeconds + 3.4);
    const totalFrames = Math.ceil(renderDuration * sampleRate);
    const totalChunks = Math.ceil(totalFrames / chunkFrames);

    const timeline = this.buildScheduledTimeline(score);
    const tempoBpm = Number(score.meta?.tempo) || 120;
    const seating = normalizeSeatingPreset(score.meta?.seating ?? this.seatingPreset);

    // Partition timeline into orchestral core events vs non-orchestral stem events
    interface IndexedOrchEvent {
      startFrame: number;
      cmd: CoreNoteOnCommand;
    }
    const orchEvents: IndexedOrchEvent[] = [];
    const nonOrchEvents: Array<{ startFrame: number; item: ScheduledNoteEvent }> = [];
    const spessaEvents: SpessaMidiEvent[] = [];
    const spessaTrackChannel = new Map<string, number>();

    const activeSpessaBank = this.spessaAdapter?.getActiveSoundBank() ?? null;
    const globalTier = score.meta?.soundfontTier
      ? normalizeOrchestralTier(score.meta.soundfontTier)
      : this.orchestralTier;

    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      const startFrame = Math.max(0, Math.floor(item.startSec * sampleRate));
      if (startFrame >= totalFrames) continue;

      // Route style=standard tracks carrying non-hall Ableton FX or custom non-hall return sends
      // through the Step 3B FX/Return stem pipeline (100% parity with RT & v5.7.0 [B7])
      if (item.enginePath === 'orchestra' && !item.bypassOrchestraCore) {
        const effTier =
          item.def?.soundfontTier && item.def.soundfontTier !== 'auto'
            ? normalizeOrchestralTier(item.def.soundfontTier)
            : globalTier;
        const useSpessa =
          Boolean(activeSpessaBank) && (effTier === 'spessasynth' || effTier === 'auto');

        if (useSpessa) {
          const tId = item.event.trackId || 'orch';
          let ch = spessaTrackChannel.get(tId);
          if (ch === undefined) {
            const chIdx = spessaTrackChannel.size;
            ch = chIdx >= 9 ? chIdx + 1 : chIdx; // skip GM drum channel 9 without colliding on ch 10 [Symphony P1-2]
            spessaTrackChannel.set(tId, ch);
            const prog = SpessaSynthAdapter.resolveGmProgramForInstrument(
              item.sfInstrument || item.patch || 'violin'
            );
            spessaEvents.push({
              timeSec: 0,
              channel: ch,
              type: 'programChange',
              program: prog.program,
              bank: prog.bank,
            });
          }
          const divGain = item.articulationPlan?.divisiGainScalar ?? 1.0;
          const vel = Math.max(
            1,
            Math.min(127, Math.round((item.normalizedVelocity ?? 0.7) * divGain * 127))
          );
          spessaEvents.push({
            timeSec: item.startSec,
            channel: ch,
            type: 'controller',
            controller: 1,
            value: Math.round((item.startDynD ?? 0.6) * 127),
          });
          spessaEvents.push({
            timeSec: item.startSec,
            channel: ch,
            type: 'controller',
            controller: 11,
            value: Math.round((item.startExprE ?? 1.0) * 127),
          });
          spessaEvents.push({
            timeSec: item.startSec,
            channel: ch,
            type: 'noteOn',
            midi: item.midi,
            velocity: vel,
          });
          spessaEvents.push({
            timeSec: item.startSec + item.durSec,
            channel: ch,
            type: 'noteOff',
            midi: item.midi,
          });
          continue;
        }

        const phys = item.event.physics;
        const secId = item.sectionId ?? 'viola';
        const fam = item.orchestralFamily ?? 'strings';
        const instId = item.sfInstrument || item.patch || 'string_ensemble_1';
        orchEvents.push({
          startFrame,
          cmd: {
            targetSample: startFrame,
            instrumentId: instId,
            trackSlot: item.trackSlot ?? 0,
            sectionId: secId,
            midiNote: item.midi,
            velocity: Math.round((item.normalizedVelocity ?? 0.7) * 127),
            durationSec: item.durSec,
            family: fam,
            mute: normalizeMuteType(phys?.mute),
            bowTechnique: normalizeBowTechnique(phys?.bowTechnique),
            vibratoMode: phys?.vibratoMode ?? (phys?.vibrato === false ? 'non_vib' : 'auto'),
            flutterTongue: Boolean(phys?.flutterTongue),
            dynamicsD: item.startDynD ?? 0.6,
            endDynamicsD: item.endDynD ?? item.startDynD ?? 0.6,
            expressionE: item.startExprE ?? 1.0,
            endExpressionE: item.endExprE ?? item.startExprE ?? 1.0,
            vibratoCc21: item.dynamicsState?.vibrato ?? 0.45,
            curveType: item.curveType ?? 'linear',
            isSolo: !item.isEnsembleSection,
            articulationPlan: item.articulationPlan,
            pan: item.pan,
            gainScale: item.amp,
            exprFastDrop: Boolean(phys?.fp || phys?.dynamicAccent === 'subp'),
            seed: item.voiceSeed ?? i + 1,
          },
        });
      } else {
        nonOrchEvents.push({ startFrame, item });
      }
    }

    // Isolated offline OrchestralEngineCore (Tier 2 SFZ / Tier 3 procedural) — identical DSP to RT Worklet!
    let offlineOrchCore: OrchestralEngineCore | null = null;
    if (orchEvents.length > 0) {
      offlineOrchCore = new OrchestralEngineCore({
        sampleRate,
        maxVoices: detectDefaultMaxVoices(),
        seatingPreset: seating,
        enableTrueStereoIr: true,
        sampleCache: this.opfsSampleCache ?? undefined,
      });
      // Pre-register ONLY the MIDI notes actually used in this score
      const notesByInst = new Map<string, Set<number>>();
      for (let i = 0; i < orchEvents.length; i++) {
        const c = orchEvents[i].cmd;
        let set = notesByInst.get(c.instrumentId);
        if (!set) {
          set = new Set();
          notesByInst.set(c.instrumentId, set);
        }
        set.add(c.midiNote);
        if (c.articulationPlan) set.add(c.articulationPlan.borrowedMidi);
      }
      for (const [instId, notes] of notesByInst.entries()) {
        offlineOrchCore.ensureBuiltinInstrument(instId, notes);
      }
    }

    // Lockstep 1-chunk-at-a-time Tier 1 SpessaSynth streaming processor (zero full-score buffering [Symphony P1-1])
    let spessaProcessor: SpessaSynthProcessor | null = null;
    let spessaHall: ConcertHallStageProcessor | null = null;
    let spessaL: Float32Array | null = null;
    let spessaR: Float32Array | null = null;
    interface SortedSpessaEvent {
      frame: number;
      order: number;
      event: SpessaMidiEvent;
    }
    let sortedSpessaEvents: SortedSpessaEvent[] = [];
    let spessaEvCursor = 0;

    if (spessaEvents.length > 0 && activeSpessaBank) {
      spessaProcessor = new SpessaSynthProcessor(sampleRate, {
        eventsEnabled: false,
        effectsEnabled: false,
        maxBufferSize: ENGINE_QUANTUM_FRAMES,
        decodedSampleBudget: 48 * 1024 * 1024,
      });
      spessaProcessor.setSystemParameter('voiceCap', 256);
      spessaProcessor.soundBankManager.addSoundBank(activeSpessaBank, 'offline_render', 0, false);
      await spessaProcessor.ready;

      let maxSpessaCh = 15;
      const priorityOf = (ev: SpessaMidiEvent): number => {
        if (ev.type === 'programChange') return 0;
        if (ev.type === 'controller') return 1;
        if (ev.type === 'pitchBend') return 2;
        if (ev.type === 'noteOff') return 3;
        return 4;
      };
      sortedSpessaEvents = spessaEvents.map((event, idx) => {
        const ch = Math.max(0, Math.floor(event.channel));
        if (ch > maxSpessaCh) maxSpessaCh = ch;
        return {
          frame: Math.max(0, Math.round(event.timeSec * sampleRate)),
          order: priorityOf(event) * 1_000_000 + idx,
          event,
        };
      });
      sortedSpessaEvents.sort((a, b) => a.frame - b.frame || a.order - b.order);

      while (spessaProcessor.midiChannels.length <= maxSpessaCh) {
        spessaProcessor.createMIDIChannel();
      }
      for (let ch = 0; ch <= maxSpessaCh; ch++) {
        spessaProcessor.controllerChange(ch, 91 as MIDIController, 0);
        spessaProcessor.controllerChange(ch, 93 as MIDIController, 0);
      }

      spessaL = new Float32Array(chunkFrames);
      spessaR = new Float32Array(chunkFrames);
      spessaHall = new ConcertHallStageProcessor({
        sampleRate,
        partitionSize: ENGINE_QUANTUM_FRAMES,
        irDurationSec: 0.085,
        normalize: false,
      });
    }

    // Reusable working chunk buffers (bounded O(chunkFrames))
    const masterL = new Float32Array(chunkFrames);
    const masterR = new Float32Array(chunkFrames);
    const hasNonOrch = nonOrchEvents.length > 0;
    const nonOrchL = hasNonOrch ? new Float32Array(chunkFrames) : null;
    const nonOrchR = hasNonOrch ? new Float32Array(chunkFrames) : null;
    const qScratchL = new Float32Array(ENGINE_QUANTUM_FRAMES);
    const qScratchR = new Float32Array(ENGINE_QUANTUM_FRAMES);

    let workingBytes =
      masterL.byteLength +
      masterR.byteLength +
      (spessaL && spessaR ? spessaL.byteLength + spessaR.byteLength : 0) +
      (nonOrchL ? nonOrchL.byteLength + nonOrchR!.byteLength : 0) +
      qScratchL.byteLength +
      qScratchR.byteLength;

    const returnDefsById = new Map<string, TrackDefinition>();
    for (const d of score.defs) {
      if (d.style === 'return') returnDefsById.set(d.id, d);
    }

    const trackStems = new Map<
      string,
      {
        left: Float32Array;
        right: Float32Array;
        def?: TrackDefinition;
        vocodedPerNote: boolean;
      }
    >();
    const returnStems = new Map<
      string,
      { left: Float32Array; right: Float32Array; def: TrackDefinition }
    >();
    const fxStateStore = new Map<string, unknown>();
    const legacyDiffuser = hasNonOrch ? new LegacyHallDiffuserState(sampleRate) : null;

    interface OverflowNote {
      trackId: string | null;
      bufL: Float32Array;
      bufR: Float32Array;
      startFrame: number;
      endFrame: number;
    }
    const activeOverflowNotes: OverflowNote[] = [];

    // Stateful 1st-order DC blocker (applied ONLY to nonOrchL/R — never double-blocking OrchestralEngineCore [Convolver #10])
    const R_DC = 0.998;
    let prevDcXL = 0;
    let prevDcYL = 0;
    let prevDcXR = 0;
    let prevDcYR = 0;

    let orchCursor = 0;
    let nonOrchCursor = 0;
    let continuousVoiceSeed = 0;
    let peakWorkingRamBytes = workingBytes;

    try {
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      if (options.signal?.aborted) {
        throw new Error('Offline export aborted.');
      }

      const chunkStart = chunkIndex * chunkFrames;
      const chunkLen = Math.min(chunkFrames, totalFrames - chunkStart);
      const chunkEnd = chunkStart + chunkLen;

      masterL.fill(0, 0, chunkLen);
      masterR.fill(0, 0, chunkLen);

      // Step 3A: Orchestral 128-frame quantum inner loop (bit-identical to RT Worklet!)
      if (offlineOrchCore) {
        let qOffset = 0;
        while (qOffset < chunkLen) {
          const qFrames = Math.min(ENGINE_QUANTUM_FRAMES, chunkLen - qOffset);
          const qAbsStart = chunkStart + qOffset;
          const qAbsEnd = qAbsStart + qFrames;

          while (orchCursor < orchEvents.length && orchEvents[orchCursor].startFrame < qAbsEnd) {
            offlineOrchCore.enqueueNoteOn(orchEvents[orchCursor].cmd);
            orchCursor++;
          }

          offlineOrchCore.renderBlock(qScratchL, qScratchR, qFrames, 0);
          for (let i = 0; i < qFrames; i++) {
            masterL[qOffset + i] += qScratchL[i];
            masterR[qOffset + i] += qScratchR[i];
          }
          qOffset += qFrames;
        }
      }

      // Step 3A-Tier1: Lockstep single-chunk SpessaSynth rendering (strict O(chunkFrames) RAM)
      if (spessaProcessor && spessaL && spessaR && spessaHall) {
        spessaL.fill(0, 0, chunkLen);
        spessaR.fill(0, 0, chunkLen);
        let localCursor = 0;
        let absCursor = chunkStart;
        while (localCursor < chunkLen) {
          while (
            spessaEvCursor < sortedSpessaEvents.length &&
            sortedSpessaEvents[spessaEvCursor].frame <= absCursor
          ) {
            const ev = sortedSpessaEvents[spessaEvCursor].event;
            const ch = Math.max(0, Math.floor(ev.channel));
            if (ev.type === 'programChange') {
              const bnk = Math.max(0, Math.min(127, Math.round(ev.bank ?? 0)));
              const prg = Math.max(0, Math.min(127, Math.round(ev.program ?? 0)));
              spessaProcessor.controllerChange(ch, 0 as MIDIController, bnk);
              spessaProcessor.programChange(ch, prg);
              spessaProcessor.controllerChange(ch, 91 as MIDIController, 0);
              spessaProcessor.controllerChange(ch, 93 as MIDIController, 0);
            } else if (ev.type === 'controller') {
              const cc = Math.max(0, Math.min(127, Math.round(ev.controller ?? 0)));
              const val = cc === 91 || cc === 93 ? 0 : Math.max(0, Math.min(127, Math.round(ev.value ?? 0)));
              spessaProcessor.controllerChange(ch, cc as MIDIController, val);
            } else if (ev.type === 'pitchBend') {
              const val = ((ev.msb & 0x7f) << 7) | (ev.lsb & 0x7f);
              spessaProcessor.pitchWheel(ch, val);
            } else if (ev.type === 'noteOn') {
              const midi = Math.max(0, Math.min(127, Math.round(ev.midi ?? 60)));
              const vel = Math.max(1, Math.min(127, Math.round(ev.velocity ?? 90)));
              spessaProcessor.noteOn(ch, midi, vel);
            } else if (ev.type === 'noteOff') {
              const midi = Math.max(0, Math.min(127, Math.round(ev.midi ?? 60)));
              spessaProcessor.noteOff(ch, midi);
            }
            spessaEvCursor++;
          }
          const nextEvFrame =
            spessaEvCursor < sortedSpessaEvents.length
              ? sortedSpessaEvents[spessaEvCursor].frame
              : chunkEnd;
          const step = Math.min(
            ENGINE_QUANTUM_FRAMES,
            chunkLen - localCursor,
            Math.max(1, nextEvFrame - absCursor)
          );
          spessaProcessor.process(spessaL, spessaR, localCursor, step);
          localCursor += step;
          absCursor += step;
        }
        for (let i = 0; i < chunkLen; i++) {
          if (!Number.isFinite(spessaL[i])) spessaL[i] = 0;
          if (!Number.isFinite(spessaR[i])) spessaR[i] = 0;
        }
        spessaHall.processChunk(spessaL, spessaR, 0, chunkLen);
        for (let i = 0; i < chunkLen; i++) {
          masterL[i] += spessaL[i];
          masterR[i] += spessaR[i];
        }
      }

      // Step 3B: Non-Orchestral Stems, Track FX (stateful fxStateStore), Returns, Legacy Diffuser & DC Blocker
      if (hasNonOrch && nonOrchL && nonOrchR) {
        nonOrchL.fill(0, 0, chunkLen);
        nonOrchR.fill(0, 0, chunkLen);
        for (const stem of trackStems.values()) {
          stem.left.fill(0, 0, chunkLen);
          stem.right.fill(0, 0, chunkLen);
        }
        for (const retStem of returnStems.values()) {
          retStem.left.fill(0, 0, chunkLen);
          retStem.right.fill(0, 0, chunkLen);
        }

        // Drain spillover notes from previous chunks
        let writeOv = 0;
        for (let oi = 0; oi < activeOverflowNotes.length; oi++) {
          const ov = activeOverflowNotes[oi];
          const copyStart = Math.max(chunkStart, ov.startFrame);
          const copyEnd = Math.min(chunkEnd, ov.endFrame);
          if (copyEnd > copyStart) {
            const dstBase = copyStart - chunkStart;
            const srcBase = copyStart - ov.startFrame;
            const n = copyEnd - copyStart;
            const dstStem = ov.trackId ? trackStems.get(ov.trackId) : null;
            const dstL = dstStem ? dstStem.left : nonOrchL;
            const dstR = dstStem ? dstStem.right : nonOrchR;
            for (let k = 0; k < n; k++) {
              dstL[dstBase + k] += ov.bufL[srcBase + k];
              dstR[dstBase + k] += ov.bufR[srcBase + k];
            }
          }
          if (ov.endFrame > chunkEnd) {
            activeOverflowNotes[writeOv++] = ov;
          }
        }
        activeOverflowNotes.length = writeOv;

        // Render new non-orchestral events starting inside [chunkStart, chunkEnd)
        while (
          nonOrchCursor < nonOrchEvents.length &&
          nonOrchEvents[nonOrchCursor].startFrame < chunkEnd
        ) {
          const entry = nonOrchEvents[nonOrchCursor++];
          const item = entry.item;
          const startFrame = entry.startFrame;
          const isDrum = item.style === 'grid' || Boolean(item.gridKey);
          const profile = this.getInstrumentArticulationProfile(
            item.sfInstrument,
            item.patch,
            item.event.physics,
            item.isPhraseContinuation,
            item.noteIndexInTrack,
            item.normalizedVelocity,
            item.cutoffHzOverride
          );
          const isStacc =
            item.event.physics?.articulation === 'stacc' ||
            item.event.physics?.articulation === 'staccato' ||
            Boolean(item.event.physics?.pizz);
          const releaseSec = isDrum
            ? item.sfInstrument === 'timpani'
              ? 1.15
              : 0.18
            : isStacc
              ? 0.32
              : Math.max(0.85, profile.releaseSec);
          const noteFrames = Math.min(
            totalFrames - startFrame,
            Math.max(1, Math.floor((item.durSec + releaseSec) * sampleRate))
          );

          const trackId = item.event.trackId || 'pno';
          const isCont = !isDrum && this.isContinuousSynthItem(item);
          const hasTrackFxOrRouting =
            isCont ||
            Boolean(item.def?.fxChain && item.def.fxChain.length > 0) ||
            Boolean(item.def?.fx && Object.keys(item.def.fx).length > 0) ||
            Boolean(item.def?.sends && Object.keys(item.def.sends).length > 0) ||
            Boolean(item.def?.groupId || (item.def as any)?.group);

          let dstStem = hasTrackFxOrRouting ? trackStems.get(trackId) : undefined;
          if (hasTrackFxOrRouting && !dstStem) {
            dstStem = {
              left: new Float32Array(chunkFrames),
              right: new Float32Array(chunkFrames),
              def: item.def,
              vocodedPerNote: false,
            };
            trackStems.set(trackId, dstStem);
            workingBytes += dstStem.left.byteLength + dstStem.right.byteLength;
            if (workingBytes > peakWorkingRamBytes) peakWorkingRamBytes = workingBytes;
          }

          const { bufL, bufR, vocodedPerNote } = this.renderNonOrchestralNoteBuffer(
            item,
            noteFrames,
            sampleRate,
            tempoBpm,
            isCont ? continuousVoiceSeed++ : 0,
            hasTrackFxOrRouting,
            fxStateStore
          );
          if (dstStem && vocodedPerNote) {
            dstStem.vocodedPerNote = true;
          }

          const dstL = dstStem ? dstStem.left : nonOrchL;
          const dstR = dstStem ? dstStem.right : nonOrchR;
          const endFrame = startFrame + noteFrames;
          const copyEnd = Math.min(chunkEnd, endFrame);
          const dstBase = startFrame - chunkStart;
          const n = Math.max(0, copyEnd - startFrame);
          for (let k = 0; k < n; k++) {
            dstL[dstBase + k] += bufL[k];
            dstR[dstBase + k] += bufR[k];
          }
          if (endFrame > chunkEnd) {
            activeOverflowNotes.push({
              trackId: hasTrackFxOrRouting ? trackId : null,
              bufL,
              bufR,
              startFrame,
              endFrame,
            });
          }
        }

        // Track-level FX (with stateful fxStateStore) + Return Sends
        for (const [trackId, stem] of trackStems.entries()) {
          ContinuousSynthEngine.applyTrackBassMonoCrossover(stem.left, stem.right, sampleRate, 120);
          const rawTrackFx = AbletonAudioFxEngine.resolveActiveFxChain(stem.def, undefined);
          const trackFxChain = stem.vocodedPerNote
            ? rawTrackFx.filter((f) => f.type.toLowerCase() !== 'vocoder')
            : rawTrackFx;
          if (trackFxChain.length > 0) {
            AbletonAudioFxEngine.applyFxChainToSlice(
              stem.left,
              stem.right,
              0,
              chunkLen,
              sampleRate,
              trackFxChain,
              {
                tempoBpm,
                fxStateStore,
                stateKeyPrefix: `track:${trackId}`,
              }
            );
          }

          if (stem.def?.sends) {
            for (const [retId, sendLvl] of Object.entries(stem.def.sends)) {
              const retDef = returnDefsById.get(retId);
              const lvl = Math.max(0, Math.min(1.5, Number(sendLvl) || 0));
              if (retDef && lvl > 0.001 && !this.mutedTracks.has(retId)) {
                let retStem = returnStems.get(retId);
                if (!retStem) {
                  retStem = {
                    left: new Float32Array(chunkFrames),
                    right: new Float32Array(chunkFrames),
                    def: retDef,
                  };
                  returnStems.set(retId, retStem);
                  workingBytes += retStem.left.byteLength + retStem.right.byteLength;
                  if (workingBytes > peakWorkingRamBytes) peakWorkingRamBytes = workingBytes;
                }
                for (let i = 0; i < chunkLen; i++) {
                  retStem.left[i] += stem.left[i] * lvl;
                  retStem.right[i] += stem.right[i] * lvl;
                }
              }
            }
          }

          for (let i = 0; i < chunkLen; i++) {
            nonOrchL[i] += stem.left[i];
            nonOrchR[i] += stem.right[i];
          }
        }

        for (const [retId, retStem] of returnStems.entries()) {
          const retFxChain = AbletonAudioFxEngine.resolveActiveFxChain(retStem.def, undefined);
          if (retFxChain.length > 0) {
            AbletonAudioFxEngine.applyFxChainToSlice(
              retStem.left,
              retStem.right,
              0,
              chunkLen,
              sampleRate,
              retFxChain,
              {
                tempoBpm,
                fxStateStore,
                stateKeyPrefix: `return:${retId}`,
              }
            );
          }
          const retVol = this.trackVolumes.get(retStem.def.id) ?? retStem.def.volume ?? 0.85;
          for (let i = 0; i < chunkLen; i++) {
            nonOrchL[i] += retStem.left[i] * retVol;
            nonOrchR[i] += retStem.right[i] * retVol;
          }
        }

        // Stateful 16 KiB circular ER Concertgebouw diffuser + DC blocker on non-orchestral stems ONLY
        legacyDiffuser!.processChunk(nonOrchL, nonOrchR, chunkLen);
        for (let i = 0; i < chunkLen; i++) {
          const l = Number.isFinite(nonOrchL[i]) ? nonOrchL[i] : 0;
          const yL = l - prevDcXL + R_DC * prevDcYL;
          prevDcXL = l;
          prevDcYL = yL;

          const r = Number.isFinite(nonOrchR[i]) ? nonOrchR[i] : 0;
          const yR = r - prevDcXR + R_DC * prevDcYR;
          prevDcXR = r;
          prevDcYR = yR;

          masterL[i] += yL;
          masterR[i] += yR;
        }
      }

      // Scrub any non-finite samples inline
      for (let i = 0; i < chunkLen; i++) {
        if (!Number.isFinite(masterL[i])) masterL[i] = 0;
        if (!Number.isFinite(masterR[i])) masterR[i] = 0;
      }

      await onChunk(masterL, masterR, chunkLen, chunkStart, chunkIndex, totalChunks);
      if (totalChunks > 4) {
        await yieldCooperative();
      }
    }
    } finally {
      if (spessaProcessor) {
        // Detach shared activeSpessaBank BEFORE destroy() so destroySoundBank() never wipes presets/samples [B6]
        try {
          spessaProcessor.soundBankManager.deleteSoundBank('offline_render', false);
        } catch {
          // Ignore if sound bank was not added
        }
        spessaProcessor.destroy();
      }
    }

    return {
      sampleRate,
      totalFrames,
      totalSeconds,
      totalQuarterBeats,
      peakWorkingRamBytes,
    };
  }

  /**
   * Streaming Int16 WAV exporter with `< 150 MiB` peak RAM ceiling even on 42-minute symphonies.
   * Uses `two_pass` p98 normalization for scores <= 180s (preserving legacy determinism) and
   * single-pass soft-knee `peak_limited` streaming for long symphonies > 180s.
   */
  public async renderScoreToChunkedWav(
    score: CompiledScore,
    options: ChunkedExportOptions = {}
  ): Promise<ChunkedWavResult> {
    const sampleRate =
      options.sampleRate && options.sampleRate > 0 ? Math.floor(options.sampleRate) : 44100;
    const { totalSeconds, totalQuarterBeats } = this.calculateScoreDuration(score);
    const reqMode = options.normalizationMode ?? 'auto';
    const effectiveMode: 'two_pass' | 'peak_limited' | 'none' =
      reqMode === 'auto' ? (totalSeconds <= 180 ? 'two_pass' : 'peak_limited') : reqMode;

    let normGain = 1.0;
    let peakLinear = 0.0;
    let peakWorkingRamBytes = 0;

    // For bounded short/medium scores (<= 24 MiB stereo Float32, ~68s @ 44.1kHz),
    // retain chunk-sized Float32 slices (each <= 0.7 MiB, strictly << 4 MiB ceiling)
    // during Pass 1 so Pass 2 normalizes directly into Int16 without re-rendering DSP twice.
    const estimatedTotalFrames = Math.ceil(Math.max(2, totalSeconds + 3.4) * sampleRate);
    const MAX_TWO_PASS_BUFFER_BYTES = 24 * 1024 * 1024;
    const shouldBufferTwoPass =
      effectiveMode === 'two_pass' && estimatedTotalFrames * 8 <= MAX_TWO_PASS_BUFFER_BYTES;
    const bufferedChunks: Array<{ left: Float32Array; right: Float32Array; chunkLen: number } | null> =
      [];
    let bufferedBytes = 0;
    let pass1MetaSummary: {
      sampleRate: number;
      totalFrames: number;
      totalSeconds: number;
      totalQuarterBeats: number;
      peakWorkingRamBytes: number;
    } | null = null;

    if (effectiveMode === 'two_pass') {
      const winStep = Math.max(1024, Math.floor(0.05 * sampleRate));
      const winPeaks: number[] = [];
      let maxPeak = 0;
      const pass1Meta = await this.renderScoreInChunks(
        score,
        options,
        (chunkL, chunkR, chunkLen, _chunkStart, chunkIdx, totalChunks) => {
          for (let i = 0; i < chunkLen; i += winStep) {
            const end = Math.min(chunkLen, i + winStep);
            let wPeak = 0;
            for (let j = i; j < end; j++) {
              const m = Math.max(Math.abs(chunkL[j]), Math.abs(chunkR[j]));
              if (m > wPeak) wPeak = m;
              if (m > maxPeak) maxPeak = m;
            }
            if (wPeak > 0.001) winPeaks.push(wPeak);
          }
          if (shouldBufferTwoPass) {
            const copyL = new Float32Array(chunkLen);
            const copyR = new Float32Array(chunkLen);
            copyL.set(chunkL.subarray(0, chunkLen));
            copyR.set(chunkR.subarray(0, chunkLen));
            bufferedChunks.push({ left: copyL, right: copyR, chunkLen });
            bufferedBytes += copyL.byteLength + copyR.byteLength;
          }
          options.onProgress?.({
            percent: Math.round(((chunkIdx + 1) / Math.max(1, totalChunks)) * 45),
            chunkIndex: chunkIdx,
            totalChunks,
            phase: 'pass1',
          });
        }
      );
      pass1MetaSummary = pass1Meta;
      peakWorkingRamBytes = Math.max(
        peakWorkingRamBytes,
        pass1Meta.peakWorkingRamBytes + bufferedBytes
      );
      peakLinear = maxPeak;
      let refPeak = maxPeak;
      if (winPeaks.length >= 8) {
        winPeaks.sort((a, b) => a - b);
        const p98 = winPeaks[Math.min(winPeaks.length - 1, Math.floor(winPeaks.length * 0.98))];
        if (p98 > 0.001 && maxPeak > p98 * 2.5) {
          refPeak = p98 * 1.35;
        }
      }
      normGain =
        refPeak > 0.0001
          ? (0.9 / refPeak) * Math.min(1.5, Math.max(0.5, this.masterVolumeScalar))
          : 1.0;
    } else if (effectiveMode === 'peak_limited') {
      normGain = 0.85 * Math.min(1.5, Math.max(0.5, this.masterVolumeScalar));
    }

    const wavParts: BlobPart[] = [];
    let reusedInt16: Int16Array | null = null;
    let limEnv = 0.0;
    const limAtkAlpha = 1.0 - Math.exp(-1.0 / Math.max(1, 0.001 * sampleRate));
    const limRelAlpha = 1.0 - Math.exp(-1.0 / Math.max(1, 0.08 * sampleRate));

    const encodeChunkToInt16 = async (
      chunkL: Float32Array,
      chunkR: Float32Array,
      chunkLen: number,
      chunkIdx: number,
      totalChunks: number
    ): Promise<void> => {
      const neededSamples = chunkLen * 2;
      let outI16: Int16Array;
      if (options.onInt16Chunk) {
        if (!reusedInt16 || reusedInt16.length < neededSamples) {
          reusedInt16 = new Int16Array(neededSamples);
        }
        outI16 =
          reusedInt16.length === neededSamples ? reusedInt16 : reusedInt16.subarray(0, neededSamples);
      } else {
        outI16 = new Int16Array(neededSamples);
      }

      for (let i = 0; i < chunkLen; i++) {
        let sL = chunkL[i];
        let sR = chunkR[i];
        const absM = Math.max(Math.abs(sL), Math.abs(sR));
        if (absM > peakLinear) peakLinear = absM;

        if (effectiveMode === 'two_pass') {
          sL = Math.tanh(sL * normGain);
          sR = Math.tanh(sR * normGain);
        } else if (effectiveMode === 'peak_limited') {
          sL *= normGain;
          sR *= normGain;
          const pk = Math.max(Math.abs(sL), Math.abs(sR));
          limEnv += (pk > limEnv ? limAtkAlpha : limRelAlpha) * (pk - limEnv);
          const limGain = limEnv > 0.94 ? 0.94 / limEnv : 1.0;
          sL = Math.tanh(sL * limGain);
          sR = Math.tanh(sR * limGain);
        } else {
          sL = Math.max(-1, Math.min(1, sL));
          sR = Math.max(-1, Math.min(1, sR));
        }

        outI16[i * 2] = sL < 0 ? Math.round(sL * 0x8000) : Math.round(sL * 0x7fff);
        outI16[i * 2 + 1] = sR < 0 ? Math.round(sR * 0x8000) : Math.round(sR * 0x7fff);
      }

      if (options.onInt16Chunk) {
        await options.onInt16Chunk(outI16, chunkIdx, totalChunks);
      } else {
        // Wrap each chunk immediately into a Blob so browsers can disk-page large WAVs [MGC-07]
        wavParts.push(new Blob([new Uint8Array(outI16.buffer, outI16.byteOffset, outI16.byteLength)]));
      }

      const basePct = effectiveMode === 'two_pass' ? 45 : 0;
      const spanPct = effectiveMode === 'two_pass' ? 55 : 100;
      options.onProgress?.({
        percent: Math.min(100, basePct + Math.round(((chunkIdx + 1) / Math.max(1, totalChunks)) * spanPct)),
        chunkIndex: chunkIdx,
        totalChunks,
        phase: 'render',
      });
    };

    let meta: {
      sampleRate: number;
      totalFrames: number;
      totalSeconds: number;
      totalQuarterBeats: number;
      peakWorkingRamBytes: number;
    };

    if (shouldBufferTwoPass && pass1MetaSummary) {
      const totalChunks = bufferedChunks.length;
      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        if (options.signal?.aborted) {
          throw new Error('Offline export aborted.');
        }
        const entry = bufferedChunks[chunkIdx];
        if (!entry) continue;
        await encodeChunkToInt16(entry.left, entry.right, entry.chunkLen, chunkIdx, totalChunks);
        bufferedChunks[chunkIdx] = null;
      }
      meta = pass1MetaSummary;
    } else {
      meta = await this.renderScoreInChunks(
        score,
        options,
        async (chunkL, chunkR, chunkLen, _chunkStart, chunkIdx, totalChunks) => {
          await encodeChunkToInt16(chunkL, chunkR, chunkLen, chunkIdx, totalChunks);
        }
      );
    }

    peakWorkingRamBytes = Math.max(peakWorkingRamBytes, meta.peakWorkingRamBytes);
    const header = buildWavHeader(meta.totalFrames, meta.sampleRate, 2);
    const blob = options.onInt16Chunk
      ? new Blob([header], { type: 'audio/wav' })
      : new Blob([header, ...wavParts], { type: 'audio/wav' });

    options.onProgress?.({
      percent: 100,
      chunkIndex: Math.max(0, Math.ceil(meta.totalFrames / 128) - 1),
      totalChunks: Math.max(1, Math.ceil(meta.totalFrames / 128)),
      phase: 'done',
    });

    return {
      blob,
      sampleRate: meta.sampleRate,
      totalFrames: meta.totalFrames,
      totalSeconds,
      totalQuarterBeats,
      peakLinear,
      normGainApplied: normGain,
      peakWorkingRamBytes,
    };
  }

  /**
   * Synthesizes the multi-track score into stereo Float32 PCM buffers via the streaming
   * `renderScoreInChunks` core (eliminating 12+ GiB full-length track/return/diffuser copies).
   */
  public async renderScoreToStereoPcm(
    score: CompiledScore,
    options?: Pick<ChunkedExportOptions, 'sampleRate' | 'normalizationMode' | 'chunkFrames' | 'signal'>
  ): Promise<{
    left: Float32Array;
    right: Float32Array;
    sampleRate: number;
    totalSeconds: number;
    totalQuarterBeats: number;
  }> {
    const sampleRate =
      options?.sampleRate && options.sampleRate > 0 ? Math.floor(options.sampleRate) : 44100;
    const { totalSeconds, totalQuarterBeats } = this.calculateScoreDuration(score);
    const renderDuration = Math.max(2, totalSeconds + 3.4);
    const totalFrames = Math.ceil(renderDuration * sampleRate);

    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);

    await this.renderScoreInChunks(
      score,
      {
        sampleRate,
        chunkFrames: options?.chunkFrames,
        signal: options?.signal,
      },
      (chunkL, chunkR, chunkLen, chunkStart) => {
        left.set(chunkL.subarray(0, chunkLen), chunkStart);
        right.set(chunkR.subarray(0, chunkLen), chunkStart);
      }
    );

    if (options?.normalizationMode !== 'none') {
      let maxPeak = 0;
      const winStep = Math.max(1024, Math.floor(0.05 * sampleRate));
      const winPeaks: number[] = [];
      for (let i = 0; i < totalFrames; i += winStep) {
        const end = Math.min(totalFrames, i + winStep);
        let wPeak = 0;
        for (let j = i; j < end; j++) {
          const l = Number.isFinite(left[j]) ? left[j] : 0;
          const r = Number.isFinite(right[j]) ? right[j] : 0;
          left[j] = l;
          right[j] = r;
          const m = Math.max(Math.abs(l), Math.abs(r));
          if (m > wPeak) wPeak = m;
          if (m > maxPeak) maxPeak = m;
        }
        if (wPeak > 0.001) winPeaks.push(wPeak);
      }

      let refPeak = maxPeak;
      if (winPeaks.length >= 8) {
        winPeaks.sort((a, b) => a - b);
        const p98 = winPeaks[Math.min(winPeaks.length - 1, Math.floor(winPeaks.length * 0.98))];
        if (p98 > 0.001 && maxPeak > p98 * 2.5) {
          refPeak = p98 * 1.35;
        }
      }

      const normGain =
        refPeak > 0.0001
          ? (0.9 / refPeak) * Math.min(1.5, Math.max(0.5, this.masterVolumeScalar))
          : 1.0;

      for (let i = 0; i < totalFrames; i++) {
        left[i] = Math.tanh(left[i] * normGain);
        right[i] = Math.tanh(right[i] * normGain);
      }
    }

    return {
      left,
      right,
      sampleRate,
      totalSeconds,
      totalQuarterBeats,
    };
  }

  public async exportWavBlob(score: CompiledScore, options?: ChunkedExportOptions): Promise<Blob> {
    const result = await this.renderScoreToChunkedWav(score, options);
    return result.blob;
  }
}
