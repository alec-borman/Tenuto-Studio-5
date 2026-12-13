import { AtomicEvent } from '../parser/ASTSerializer';
import { CompiledScore, TrackDefinition } from '../parser/DocumentParser';
import { AbletonAudioFxEngine } from './fx/AbletonAudioFxEngine';
import { GrooveEngine } from './GrooveEngine';
import {
  BUILTIN_SOUNDBANKS,
  BuiltinSoundBankId,
  isHeadlessTestEnv,
  LoadedSoundBankInfo,
  SpessaMidiEvent,
  SpessaSynthAdapter,
} from './orchestra/SpessaSynthAdapter';
import {
  AudioTierStatus,
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  OrchestralTelemetrySnapshot,
  OrchestralTier,
  PlayheadTickListener,
  ResolvedOrchestralTier,
  SeatingPreset,
} from './orchestra/types';
import { AbletonSynthSuite } from './synths/AbletonSynthSuite';
import { ContinuousSynthEngine } from './synths/ContinuousSynthEngine';

export interface PlaybackProgress {
  currentBeat: number;
  currentSeconds: number;
  durationSeconds: number;
  isPlaying: boolean;
}

export interface ChunkedExportOptions {
  sampleRate?: number;
  chunkDurationSec?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface ChunkedWavResult {
  blob: Blob;
  sampleRate: number;
  totalFrames: number;
  durationSec: number;
}

interface TempoSegment {
  startWhole: number;
  startSec: number;
  bpm: number;
}

interface TrackMeterLevel {
  peakDb: number;
  rmsDb: number;
  peakNorm: number;
  rmsNorm: number;
  clipping: boolean;
}

interface ScheduledNote {
  ev: AtomicEvent;
  trackId: string;
  def?: TrackDefinition;
  startWhole: number;
  durWhole: number;
  startSec: number;
  durSec: number;
  midi: number;
  freqHz: number;
  velocity01: number;
  isSynth: boolean;
  isDrum: boolean;
  isNiente: boolean;
}

const WHOLE_TO_BEATS = 4;
const LOOKAHEAD_SEC = 0.25;
const SCHEDULER_INTERVAL_MS = 35;

function dynamicToVelocity(dyn?: string, explicitVel?: number): number {
  if (typeof explicitVel === 'number' && Number.isFinite(explicitVel)) {
    return Math.max(0.05, Math.min(1, explicitVel > 1 ? explicitVel / 127 : explicitVel));
  }
  const map: Record<string, number> = {
    pppp: 0.14, ppp: 0.2, pp: 0.3, p: 0.42, mp: 0.56, mf: 0.7, f: 0.82, ff: 0.92, fff: 0.98, ffff: 1.0,
    sfz: 0.95, fp: 0.88, rfz: 0.9,
  };
  return map[(dyn || '').toLowerCase()] ?? 0.72;
}

function buildHallImpulse(ctx: AudioContext, seconds = 2.0): AudioBuffer {
  const sr = ctx.sampleRate || 48000;
  const len = Math.max(128, Math.floor(sr * seconds));
  const buf = ctx.createBuffer(2, len, sr);
  let seed = 0x13579bdf;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 3.1) * (t < 0.02 ? t / 0.02 : 1);
      lp = lp * 0.65 + rand() * 0.35;
      data[i] = lp * env * 0.38;
    }
  }
  return buf;
}

function encodeStereoWav(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  const frames = Math.min(left.length, right.length);
  const dataBytes = frames * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const str = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE'); str(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, Number.isFinite(left[i]) ? left[i] : 0));
    const r = Math.max(-1, Math.min(1, Number.isFinite(right[i]) ? right[i] : 0));
    view.setInt16(off, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(off + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    off += 4;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export class StudioAudioEngine {
  public readonly spessaSynth: SpessaSynthAdapter;
  public readonly soundfontLoader = { isTestEnvironment: () => isHeadlessTestEnv() };

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private hallConvolver: ConvolverNode | null = null;
  private hallSendGain: GainNode | null = null;

  private masterVolume = 0.85;
  private seating: SeatingPreset = 'american';
  private requestedTier: OrchestralTier = 'auto';
  private audioTierStatus: AudioTierStatus = 'fallback_procedural';

  private isPlaying = false;
  private loopEnabled = false;
  private loopStartMeasure: number | null = null;
  private loopEndMeasure: number | null = null;
  private metronomeEnabled = false;
  private countInBars = 0;
  private sidechainTapMode: 'pre' | 'post' = 'post';

  private trackVolumes = new Map<string, number>();
  private trackPans = new Map<string, number>();
  private trackSends = new Map<string, Record<string, { level: number; mode: 'pre' | 'post' }>>();
  private mutedTracks = new Set<string>();
  private soloedTracks = new Set<string>();
  private armedTracks = new Set<string>();

  private groupVolumes = new Map<string, number>();
  private mutedGroups = new Set<string>();
  private soloedGroups = new Set<string>();

  private activeClips = new Map<string, string>();
  private queuedClips = new Map<string, string>();

  private playheadListeners = new Set<PlayheadTickListener>();
  private tierStatusListeners = new Set<(s: AudioTierStatus) => void>();

  private playSessionId = 0;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;
  private activeTimeouts = new Set<ReturnType<typeof setTimeout>>();

  private activeScore: CompiledScore | null = null;
  private activeNotes: ScheduledNote[] = [];
  private activeTempoSegments: TempoSegment[] = [{ startWhole: 0, startSec: 0, bpm: 120 }];
  private playbackOriginCtxSec = 0;
  private playbackOffsetSec = 0;
  private scoreDurationSec = 0;
  private nextEventIndex = 0;

  constructor(spessaAdapter?: SpessaSynthAdapter) {
    this.spessaSynth = spessaAdapter ?? new SpessaSynthAdapter({ dryOnly: true });
  }

  public processChunk(_l: Float32Array, _r: Float32Array): void {}

  public setMasterVolume(v: number): void {
    this.masterVolume = Math.max(0, Math.min(2, Number.isFinite(v) ? v : 0.85));
    if (this.masterGain && this.audioCtx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.015);
    }
  }
  public getMasterVolume(): number { return this.masterVolume; }

  public subscribePlayhead(listener: PlayheadTickListener): () => void {
    this.playheadListeners.add(listener);
    return () => { this.playheadListeners.delete(listener); };
  }

  public setOrchestralSeating(preset: SeatingPreset): void { this.seating = normalizeSeatingPreset(preset); }
  public getOrchestralSeating(): SeatingPreset { return this.seating; }

  public setOrchestralTier(tier: OrchestralTier): void {
    this.requestedTier = normalizeOrchestralTier(tier);
    this.refreshAudioTierStatus();
  }
  public getOrchestralTier(): OrchestralTier { return this.requestedTier; }

  public getAudioTierStatus(): AudioTierStatus { return this.audioTierStatus; }
  public subscribeAudioTierStatus(listener: (s: AudioTierStatus) => void): () => void {
    this.tierStatusListeners.add(listener);
    return () => { this.tierStatusListeners.delete(listener); };
  }

  private setAudioTierStatus(next: AudioTierStatus): void {
    if (this.audioTierStatus === next) return;
    this.audioTierStatus = next;
    for (const fn of this.tierStatusListeners) { try { fn(next); } catch {} }
  }

  private refreshAudioTierStatus(): void {
    if (this.requestedTier === 'procedural') {
      this.setAudioTierStatus('fallback_procedural');
    } else if (this.spessaSynth.isLiveBankReady() || this.spessaSynth.getLoadedBankInfo()) {
      this.setAudioTierStatus('tier1_sf3');
    } else {
      this.setAudioTierStatus('fallback_procedural');
    }
  }

  public getResolvedOrchestralTier(): ResolvedOrchestralTier {
    if (this.requestedTier === 'procedural') return 'procedural';
    return this.spessaSynth.getLoadedBankInfo() ? 'spessasynth' : 'procedural';
  }

  public async loadUserSoundFontBuffer(buffer: ArrayBuffer, name: string): Promise<LoadedSoundBankInfo> {
    const info = await this.spessaSynth.loadSoundBankFromArrayBuffer(buffer, { name, source: 'file' });
    this.refreshAudioTierStatus();
    return info;
  }

  public async uploadSoundfontBank(file: File): Promise<LoadedSoundBankInfo> {
    const info = await this.spessaSynth.loadSoundBankFromFile(file);
    this.refreshAudioTierStatus();
    return info;
  }

  public async loadBuiltinSoundfontBank(bankId: BuiltinSoundBankId = 'ms_basic'): Promise<LoadedSoundBankInfo> {
    this.setAudioTierStatus('loading_sf3');
    try {
      const info = await this.spessaSynth.loadBuiltinSoundBank(bankId);
      this.refreshAudioTierStatus();
      return info;
    } catch (err) {
      this.refreshAudioTierStatus();
      throw err;
    }
  }

  public clearUserSoundFont(): void {
    this.spessaSynth.dispose();
    this.refreshAudioTierStatus();
  }

  public getOrchestralTelemetry(): OrchestralTelemetrySnapshot {
    const bank = this.spessaSynth.getLoadedBankInfo();
    return {
      activeTier: this.getResolvedOrchestralTier(),
      requestedTier: this.requestedTier,
      activeVoices: this.isPlaying ? Math.min(64, this.activeNotes.length) : 0,
      maxVoices: this.spessaSynth.getVoiceCap(),
      sfzZonesLoaded: 0,
      sfzCacheRamBytes: 0,
      soundfontRamBytes: bank?.byteLength ?? 0,
      loadedBankName: bank?.name ?? BUILTIN_SOUNDBANKS.ms_basic.name,
      seating: this.seating,
      lastQuantumMs: 0,
      workletActive: this.spessaSynth.isLiveBankReady(),
    };
  }

  public unlockAudioContext(): AudioContext | null {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    }
    const Ctor = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const ctx = new Ctor({ latencyHint: 'playback' });
      const master = ctx.createGain();
      master.gain.value = this.masterVolume;
      master.connect(ctx.destination);
      this.audioCtx = ctx;
      this.masterGain = master;
      if (typeof ctx.createConvolver === 'function') {
        try {
          const conv = ctx.createConvolver();
          conv.buffer = buildHallImpulse(ctx);
          const wet = ctx.createGain();
          wet.gain.value = 0.22;
          conv.connect(wet);
          wet.connect(master);
          this.hallConvolver = conv;
          this.hallSendGain = wet;
        } catch {}
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      return ctx;
    } catch {
      return null;
    }
  }

  public setTrackVolume(trackId: string, volume: number): void { this.trackVolumes.set(trackId, Math.max(0, Math.min(2, volume))); }
  public setTrackPan(trackId: string, pan: number): void { this.trackPans.set(trackId, Math.max(-1, Math.min(1, pan))); }
  public getTrackPan(trackId: string): number { return this.trackPans.get(trackId) ?? 0; }
  public toggleTrackArm(trackId: string): boolean {
    if (this.armedTracks.has(trackId)) { this.armedTracks.delete(trackId); return false; }
    this.armedTracks.add(trackId); return true;
  }
  public getArmedTracks(): string[] { return [...this.armedTracks]; }

  public setGroupVolume(groupId: string, volume: number): void { this.groupVolumes.set(groupId, Math.max(0, Math.min(2, volume))); }
  public getGroupVolume(groupId: string): number { return this.groupVolumes.get(groupId) ?? 1; }
  public toggleGroupMute(groupId: string): boolean {
    if (this.mutedGroups.has(groupId)) { this.mutedGroups.delete(groupId); return false; }
    this.mutedGroups.add(groupId); return true;
  }
  public toggleGroupSolo(groupId: string): boolean {
    if (this.soloedGroups.has(groupId)) { this.soloedGroups.delete(groupId); return false; }
    this.soloedGroups.add(groupId); return true;
  }
  public getMutedGroups(): string[] { return [...this.mutedGroups]; }
  public getSoloedGroups(): string[] { return [...this.soloedGroups]; }

  public setSidechainTapMode(mode: 'pre' | 'post'): void { this.sidechainTapMode = mode === 'pre' ? 'pre' : 'post'; }
  public getSidechainTapMode(): 'pre' | 'post' { return this.sidechainTapMode; }
  public computeSidechainDuckScalar(sourceLevel: number, threshold = 0.25, ratio = 4): number {
    if (sourceLevel <= threshold) return 1;
    return Math.max(0.12, 1 - ((sourceLevel - threshold) / (1 - threshold)) * (1 - 1 / Math.max(1, ratio)));
  }

  public setTrackSend(trackId: string, sendId: string, level: number, mode: 'pre' | 'post' = 'post'): void {
    if (trackId === sendId) throw new Error(`Circular send route: ${trackId}`);
    const map = this.trackSends.get(trackId) ?? {};
    map[sendId] = { level: Math.max(0, Math.min(1, level)), mode };
    this.trackSends.set(trackId, map);
  }
  public getTrackSend(trackId: string, sendId: string): { level: number; mode: 'pre' | 'post' } {
    return this.trackSends.get(trackId)?.[sendId] ?? { level: 0, mode: 'post' };
  }

  public toggleTrackMute(trackId: string): boolean {
    if (this.mutedTracks.has(trackId)) { this.mutedTracks.delete(trackId); return false; }
    this.mutedTracks.add(trackId); return true;
  }
  public toggleTrackSolo(trackId: string): boolean {
    if (this.soloedTracks.has(trackId)) { this.soloedTracks.delete(trackId); return false; }
    this.soloedTracks.add(trackId); return true;
  }
  public getMutedTracks(): string[] { return [...this.mutedTracks]; }
  public getSoloedTracks(): string[] { return [...this.soloedTracks]; }

  public setLoop(enabled: boolean): void { this.loopEnabled = enabled; }
  public setMetronomeEnabled(enabled: boolean): void { this.metronomeEnabled = enabled; }
  public getMetronomeEnabled(): boolean { return this.metronomeEnabled; }
  public setCountInBars(bars: number): void { this.countInBars = Math.max(0, Math.min(4, Math.round(bars))); }
  public getCountInBars(): number { return this.countInBars; }

  public setArrangementLoopRange(startMeasure: number | null, endMeasure: number | null): void {
    this.loopStartMeasure = startMeasure;
    this.loopEndMeasure = endMeasure;
  }
  public getArrangementLoopRange(): { startMeasure: number | null; endMeasure: number | null } {
    return { startMeasure: this.loopStartMeasure, endMeasure: this.loopEndMeasure };
  }

  private buildTempoSegments(score: CompiledScore): TempoSegment[] {
    const baseBpm = Math.max(20, Math.min(360, Number(score.meta?.tempo) || 120));
    const changes = [...(score.meta?.tempoMap || [])]
      .filter((t) => Number.isFinite(t.tempo) && t.tempo > 0)
      .sort((a, b) => a.startWhole - b.startWhole);
    const segs: TempoSegment[] = [{ startWhole: 0, startSec: 0, bpm: baseBpm }];
    for (const tc of changes) {
      const prev = segs[segs.length - 1];
      if (tc.startWhole <= prev.startWhole + 1e-6) {
        prev.bpm = tc.tempo;
      } else {
        const dt = ((tc.startWhole - prev.startWhole) * WHOLE_TO_BEATS * 60) / prev.bpm;
        segs.push({ startWhole: tc.startWhole, startSec: prev.startSec + dt, bpm: tc.tempo });
      }
    }
    return segs;
  }

  public wholeNoteToSeconds(whole: number, score?: CompiledScore): number {
    const segs = score ? this.buildTempoSegments(score) : this.activeTempoSegments;
    const w = Math.max(0, whole);
    let seg = segs[0];
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].startWhole <= w) seg = segs[i];
      else break;
    }
    return seg.startSec + ((w - seg.startWhole) * WHOLE_TO_BEATS * 60) / seg.bpm;
  }

  public secondsToWholeNote(seconds: number, score?: CompiledScore): number {
    const segs = score ? this.buildTempoSegments(score) : this.activeTempoSegments;
    const s = Math.max(0, seconds);
    let seg = segs[0];
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].startSec <= s) seg = segs[i];
      else break;
    }
    return seg.startWhole + ((s - seg.startSec) * seg.bpm) / (60 * WHOLE_TO_BEATS);
  }

  public getTempoAtWholeNote(whole: number, score?: CompiledScore): number {
    const segs = score ? this.buildTempoSegments(score) : this.activeTempoSegments;
    let bpm = segs[0]?.bpm ?? 120;
    for (const seg of segs) {
      if (seg.startWhole <= whole + 1e-6) bpm = seg.bpm;
      else break;
    }
    return bpm;
  }

  public calculateScoreDuration(score: CompiledScore): number {
    const segs = this.buildTempoSegments(score);
    let maxWhole = 0;
    for (const ev of score.events || []) {
      const st = ev.startTime ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator) : 0;
      const dur = ev.duration ? ev.duration.numerator / Math.max(1, ev.duration.denominator) : 0;
      if (st + dur > maxWhole) maxWhole = st + dur;
    }
    let seg = segs[0];
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].startWhole <= maxWhole) seg = segs[i];
    }
    return seg.startSec + ((maxWhole - seg.startWhole) * WHOLE_TO_BEATS * 60) / seg.bpm;
  }

  public prebakeContinuousSynthTimeline(): void {}

  public getTrackMeterLevels(score: CompiledScore, beat: number): Record<string, TrackMeterLevel> {
    const whole = Math.max(0, beat) / WHOLE_TO_BEATS;
    const levels: Record<string, TrackMeterLevel> = {};
    for (const def of score.defs || []) {
      levels[def.id] = { peakDb: -60, rmsDb: -60, peakNorm: 0, rmsNorm: 0, clipping: false };
    }
    if (!this.isPlaying) return levels;
    for (const ev of score.events || []) {
      if (ev.pitch?.isRest || ev.pitch?.isSpacer || !ev.startTime) continue;
      const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
      const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
      if (whole >= st && whole <= st + dur) {
        const id = ev.trackId || 'pno';
        const vel = dynamicToVelocity(undefined, ev.physics?.velocity ?? ev.velocity) * (this.trackVolumes.get(id) ?? 1);
        const cur = levels[id] ?? { peakDb: -60, rmsDb: -60, peakNorm: 0, rmsNorm: 0, clipping: false };
        const norm = Math.min(1, Math.max(cur.peakNorm, vel));
        const db = norm > 1e-4 ? 20 * Math.log10(norm) : -60;
        levels[id] = { peakDb: db, rmsDb: db - 3, peakNorm: norm, rmsNorm: norm * 0.72, clipping: norm >= 0.99 };
      }
    }
    return levels;
  }

  private isTrackAudible(trackId: string, def?: TrackDefinition): boolean {
    if (this.mutedTracks.has(trackId)) return false;
    if (this.soloedTracks.size > 0 && !this.soloedTracks.has(trackId)) return false;
    if (def?.groupId) {
      if (this.mutedGroups.has(def.groupId)) return false;
      if (this.soloedGroups.size > 0 && !this.soloedGroups.has(def.groupId)) return false;
    }
    return true;
  }

  private getEffectiveTrackGain(trackId: string, def?: TrackDefinition): number {
    const tv = this.trackVolumes.get(trackId) ?? (typeof def?.volume === 'number' ? def.volume : 1);
    const gv = def?.groupId ? (this.groupVolumes.get(def.groupId) ?? 1) : 1;
    return Math.max(0, Math.min(2, tv * gv));
  }

  private compileScheduledNotes(score: CompiledScore): ScheduledNote[] {
    const defMap = new Map<string, TrackDefinition>();
    for (const d of score.defs || []) defMap.set(d.id, d);
    const segs = this.buildTempoSegments(score);
    this.activeTempoSegments = segs;
    const toSec = (w: number) => {
      let s = segs[0];
      for (let i = 1; i < segs.length; i++) if (segs[i].startWhole <= w) s = segs[i]; else break;
      return s.startSec + ((w - s.startWhole) * WHOLE_TO_BEATS * 60) / s.bpm;
    };

    const grooveMap = new Map((score.grooves || []).map((g) => [g.id, g]));
    const out: ScheduledNote[] = [];

    for (let idx = 0; idx < (score.events || []).length; idx++) {
      const ev = score.events[idx];
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
      const trackId = ev.trackId || 'pno';
      const def = defMap.get(trackId);
      const startWhole = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
      const durWhole = Math.max(1 / 128, ev.duration.numerator / Math.max(1, ev.duration.denominator));
      let startSec = toSec(startWhole);
      const endSec = toSec(startWhole + durWhole);
      const durSec = Math.max(0.03, endSec - startSec);
      const patch = ContinuousSynthEngine.resolveTrackPatch(def);
      const isDrum = AbletonSynthSuite.isDrumPatch(patch, def?.style);
      const isSynth = !isDrum && ContinuousSynthEngine.isContinuousSynthPatch(patch, def?.style, ev.physics);
      const midi = Number.isFinite(ev.pitch.midi) ? ev.pitch.midi : 60;
      const freqHz = Number.isFinite(ev.pitch.frequency) && ev.pitch.frequency > 0
        ? ev.pitch.frequency
        : 440 * Math.pow(2, (midi - 69) / 12);
      const isNiente = Boolean(ev.physics?.niente || ev.physics?.dynamicCurve === 'niente_in');
      let vel01 = dynamicToVelocity(undefined, ev.physics?.velocity ?? ev.velocity);
      const grooveDef = def?.groove ? grooveMap.get(def.groove) : undefined;
      if (grooveDef) {
        const adj = GrooveEngine.applyGrooveToEvent(grooveDef, startWhole, startSec, Math.round(vel01 * 127), this.getTempoAtWholeNote(startWhole, score), idx);
        startSec = adj.startSec;
        vel01 = adj.velocity / 127;
      }

      out.push({
        ev, trackId, def, startWhole, durWhole, startSec, durSec, midi, freqHz,
        velocity01: vel01,
        isSynth, isDrum, isNiente,
      });
    }
    out.sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);
    return out;
  }

  public async predownloadAndCacheScore(_score: CompiledScore): Promise<{ loaded: boolean }> {
    const info = await this.spessaSynth.ensureTier1Sf3Loaded();
    this.refreshAudioTierStatus();
    return { loaded: Boolean(info) };
  }

  private async ensureLiveSpessaReady(): Promise<boolean> {
    if (this.requestedTier === 'procedural') {
      this.setAudioTierStatus('fallback_procedural');
      return false;
    }
    const ctx = this.audioCtx;
    if (!ctx || !this.masterGain) return false;

    if (!this.spessaSynth.getLoadedBankInfo()) {
      this.setAudioTierStatus('loading_sf3');
      const bank = await this.spessaSynth.ensureTier1Sf3Loaded();
      if (!bank) {
        this.setAudioTierStatus('fallback_procedural');
        return false;
      }
    }
    const mode = await this.spessaSynth.attachAudioContext(ctx, this.masterGain);
    if (mode === 'worklet' && this.spessaSynth.isLiveBankReady()) {
      this.setAudioTierStatus('tier1_sf3');
      return true;
    }
    this.setAudioTierStatus('fallback_procedural');
    return false;
  }

  private allocateScoreChannels(score: CompiledScore): void {
    this.spessaSynth.resetTrackChannelAssignments();
    for (const def of score.defs || []) {
      const gm = SpessaSynthAdapter.resolveGmProgramForInstrument(def.patch || def.id);
      const ch = this.spessaSynth.allocateChannelForTrack(def.id, gm.isPercussion);
      this.spessaSynth.setChannelProgram(ch, gm.program, gm.bank, gm.isPercussion);
      const pan = Math.max(-1, Math.min(1, this.trackPans.get(def.id) ?? (typeof def.pan === 'number' ? def.pan : 0)));
      this.spessaSynth.controlChange(ch, 10, Math.round((pan + 1) * 63.5));
      const vol = this.getEffectiveTrackGain(def.id, def);
      this.spessaSynth.controlChange(ch, 7, Math.max(1, Math.min(127, Math.round(vol * 100))));
    }
  }

  public dispatchSpessaLiveNote(
    trackId: string,
    midi: number,
    velocity127: number,
    delayMs: number,
    durationMs: number,
    options?: { isNiente?: boolean; isPercussion?: boolean; program?: number; bank?: number }
  ): void {
    const session = this.playSessionId;
    const ch = this.spessaSynth.allocateChannelForTrack(trackId, Boolean(options?.isPercussion));
    if (options?.program !== undefined) {
      this.spessaSynth.setChannelProgram(ch, options.program, options.bank ?? 0, options.isPercussion);
    }
    const safeDelay = Math.max(0, Math.round(delayMs));
    const safeDur = Math.max(25, Math.round(durationMs));
    const triggerOn = () => {
      if (this.playSessionId !== session) return;
      this.spessaSynth.noteOn(ch, midi, Math.max(1, Math.min(127, Math.round(velocity127))), {
        isNiente: options?.isNiente,
      });
      const offTimer = setTimeout(() => {
        this.activeTimeouts.delete(offTimer);
        if (this.playSessionId === session) this.spessaSynth.noteOff(ch, midi);
      }, safeDur);
      this.activeTimeouts.add(offTimer);
    };
    if (safeDelay <= 4) {
      triggerOn();
    } else {
      const onTimer = setTimeout(() => {
        this.activeTimeouts.delete(onTimer);
        triggerOn();
      }, safeDelay);
      this.activeTimeouts.add(onTimer);
    }
  }

  public async playScore(score: CompiledScore, startOffsetSec = 0): Promise<void> {
    this.stop();
    const session = ++this.playSessionId;
    this.activeScore = score;
    this.activeNotes = this.compileScheduledNotes(score);
    this.scoreDurationSec = Math.max(0.25, this.calculateScoreDuration(score));
    this.playbackOffsetSec = Math.max(0, Math.min(this.scoreDurationSec, startOffsetSec));

    const ctx = this.unlockAudioContext();
    const hasOrchestral = this.activeNotes.some((n) => !n.isSynth && !n.isDrum);
    const spessaReady = ctx && hasOrchestral ? await this.ensureLiveSpessaReady() : false;
    if (this.playSessionId !== session) return;

    if (spessaReady) this.allocateScoreChannels(score);

    this.isPlaying = true;
    this.playbackOriginCtxSec = (ctx?.currentTime ?? 0) - this.playbackOffsetSec;
    this.nextEventIndex = 0;
    while (this.nextEventIndex < this.activeNotes.length && this.activeNotes[this.nextEventIndex].startSec < this.playbackOffsetSec - 0.01) {
      this.nextEventIndex++;
    }

    const scheduleWindow = () => {
      if (!this.isPlaying || this.playSessionId !== session) return;
      const nowCtx = this.audioCtx?.currentTime ?? (this.playbackOriginCtxSec + this.playbackOffsetSec);
      const songSec = nowCtx - this.playbackOriginCtxSec;
      const horizonSec = songSec + LOOKAHEAD_SEC;

      while (this.nextEventIndex < this.activeNotes.length && this.activeNotes[this.nextEventIndex].startSec <= horizonSec) {
        const note = this.activeNotes[this.nextEventIndex++];
        if (!this.isTrackAudible(note.trackId, note.def)) continue;
        const gain = this.getEffectiveTrackGain(note.trackId, note.def);
        if (gain <= 0.001) continue;
        const targetCtxSec = this.playbackOriginCtxSec + note.startSec;

        try {
          if (!note.isSynth && !note.isDrum && spessaReady) {
            const delayMs = Math.max(0, (targetCtxSec - nowCtx) * 1000 + 6);
            const vel127 = Math.max(1, Math.min(127, Math.round(note.velocity01 * gain * 118)));
            this.dispatchSpessaLiveNote(note.trackId, note.midi, vel127, delayMs, note.durSec * 1000, {
              isNiente: note.isNiente,
            });
          } else if (this.audioCtx && this.masterGain) {
            const dest = this.masterGain;
            ContinuousSynthEngine.scheduleRealtimeVoice(this.audioCtx, dest, {
              midi: note.midi,
              freqHz: note.freqHz,
              startSec: targetCtxSec,
              durationSec: note.durSec,
              velocity01: note.velocity01 * gain,
              pan: this.trackPans.get(note.trackId) ?? (typeof note.def?.pan === 'number' ? note.def.pan : 0),
              patch: note.isSynth || note.isDrum ? ContinuousSynthEngine.resolveTrackPatch(note.def) : 'warm_pad',
              style: note.def?.style,
              macros: note.def?.macros,
              physics: note.ev.physics,
              drumPiece: note.isDrum ? ContinuousSynthEngine.resolveDrumPiece(note.ev) : undefined,
            });
          }
        } catch {
          // Never abort the lookahead scheduler loop on a single voice error
        }
      }

      if (songSec >= this.scoreDurationSec + 0.15) {
        if (this.loopEnabled && this.activeScore) {
          void this.playScore(this.activeScore, 0);
        } else {
          this.stop();
        }
      }
    };

    scheduleWindow();
    this.schedulerTimer = setInterval(scheduleWindow, SCHEDULER_INTERVAL_MS);

    const emitPlayhead = () => {
      if (!this.isPlaying || this.playSessionId !== session) return;
      const sec = Math.max(0, (this.audioCtx?.currentTime ?? 0) - this.playbackOriginCtxSec);
      const whole = this.secondsToWholeNote(sec);
      const beat = whole * WHOLE_TO_BEATS;
      const measure = Math.floor(whole) + 1;
      const beatInMeasure = (beat % WHOLE_TO_BEATS) + 1;
      const bpm = this.getTempoAtWholeNote(whole);
      for (const fn of this.playheadListeners) { try { fn(beat, sec, measure, beatInMeasure, true, bpm); } catch {} }
      if (typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(emitPlayhead);
      }
    };
    emitPlayhead();
  }

  public async seekToMeasure(score: CompiledScore, measureNumber: number, _loopEndMeasure?: number | null): Promise<void> {
    const targetWhole = Math.max(0, measureNumber - 1);
    const sec = this.wholeNoteToSeconds(targetWhole, score);
    await this.playScore(score, sec);
  }

  public getActiveClipsByTrack(): Record<string, string> { return Object.fromEntries(this.activeClips); }
  public getQueuedClipsByTrack(): Record<string, string> { return Object.fromEntries(this.queuedClips); }
  public computeQuantizeDelaySec(bpm = 120): number { return (60 / Math.max(20, bpm)) * 4; }

  public async launchClip(score: CompiledScore, clipId: string, trackId: string, events: AtomicEvent[]): Promise<void> {
    this.activeClips.set(trackId, clipId);
    const clipScore: CompiledScore = { ...score, events };
    await this.playScore(clipScore, 0);
  }

  public async launchScene(
    score: CompiledScore,
    _sceneIndex: number,
    events: AtomicEvent[],
    clipMap?: Record<string, string>,
    sceneTempo?: number
  ): Promise<void> {
    if (clipMap) {
      this.activeClips.clear();
      for (const [t, c] of Object.entries(clipMap)) this.activeClips.set(t, c);
    }
    const sceneScore: CompiledScore = {
      ...score,
      meta: sceneTempo ? { ...score.meta, tempo: sceneTempo } : score.meta,
      events,
    };
    await this.playScore(sceneScore, 0);
  }

  public stopTrackClip(trackId: string): void {
    this.activeClips.delete(trackId);
    this.queuedClips.delete(trackId);
    if (this.activeClips.size === 0) this.stop();
  }

  public stop(): void {
    this.playSessionId++;
    this.isPlaying = false;
    if (this.schedulerTimer) { clearInterval(this.schedulerTimer); this.schedulerTimer = null; }
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(this.rafId); this.rafId = null; }
    for (const t of this.activeTimeouts) clearTimeout(t);
    this.activeTimeouts.clear();
    try { this.spessaSynth.stopAll(true); } catch {}
    const bpm = this.activeTempoSegments[0]?.bpm ?? 120;
    for (const fn of this.playheadListeners) { try { fn(0, 0, 1, 1, false, bpm); } catch {} }
  }

  public async renderScoreToStereoPcm(
    score: CompiledScore,
    sampleRate = 44100
  ): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
    const notes = this.compileScheduledNotes(score);
    const durationSec = Math.max(0.5, this.calculateScoreDuration(score) + 1.0);
    const totalFrames = Math.ceil(durationSec * sampleRate);
    const left = new Float32Array(totalFrames);
    const right = new Float32Array(totalFrames);

    const hasSpessaBank = Boolean(this.spessaSynth.getLoadedBankInfo()) && this.requestedTier !== 'procedural';
    const spessaEvents: SpessaMidiEvent[] = [];
    const trackChannels = new Map<string, number>();

    if (hasSpessaBank) {
      let nextCh = 0;
      for (const def of score.defs || []) {
        const gm = SpessaSynthAdapter.resolveGmProgramForInstrument(def.patch || def.id);
        const ch = gm.isPercussion ? 9 : (nextCh === 9 ? ++nextCh : nextCh++);
        trackChannels.set(def.id, ch);
        spessaEvents.push({ timeSec: 0, channel: ch, type: 'programChange', program: gm.program, bank: gm.bank });
      }
    }

    const perTrackSynth = new Map<string, ScheduledNote[]>();
    for (const n of notes) {
      if (!this.isTrackAudible(n.trackId, n.def)) continue;
      if (!n.isSynth && !n.isDrum && hasSpessaBank) {
        const ch = trackChannels.get(n.trackId) ?? 0;
        const vel127 = Math.max(1, Math.min(127, Math.round(n.velocity01 * this.getEffectiveTrackGain(n.trackId, n.def) * 118)));
        spessaEvents.push({ timeSec: n.startSec, channel: ch, type: 'noteOn', midi: n.midi, velocity: vel127 });
        spessaEvents.push({ timeSec: n.startSec + n.durSec, channel: ch, type: 'noteOff', midi: n.midi });
      } else {
        const list = perTrackSynth.get(n.trackId) ?? [];
        list.push(n);
        perTrackSynth.set(n.trackId, list);
      }
    }

    if (hasSpessaBank && spessaEvents.length > 0) {
      await this.spessaSynth.renderEventsInChunks(spessaEvents, durationSec, (chunk) => {
        for (let i = 0; i < chunk.frameCount && chunk.startFrame + i < totalFrames; i++) {
          left[chunk.startFrame + i] += chunk.left[i];
          right[chunk.startFrame + i] += chunk.right[i];
        }
      }, { sampleRate, tailSec: 0.25 });
    }

    const bpm = Number(score.meta?.tempo) || 120;
    for (const [trackId, list] of perTrackSynth.entries()) {
      const def = list[0]?.def;
      const gain = this.getEffectiveTrackGain(trackId, def);
      const pan = this.trackPans.get(trackId) ?? (typeof def?.pan === 'number' ? def.pan : 0);
      const fxChain = AbletonAudioFxEngine.resolveActiveFxChain(def);
      const tL = fxChain.length > 0 ? new Float32Array(totalFrames) : left;
      const tR = fxChain.length > 0 ? new Float32Array(totalFrames) : right;
      for (const n of list) {
        ContinuousSynthEngine.renderVoiceIntoStereoPcm(tL, tR, sampleRate, {
          midi: n.midi, freqHz: n.freqHz, startSec: n.startSec, durationSec: n.durSec,
          velocity01: n.velocity01 * gain, pan,
          patch: n.isSynth || n.isDrum ? ContinuousSynthEngine.resolveTrackPatch(def) : 'warm_pad',
          style: def?.style, macros: def?.macros, physics: n.ev.physics,
          drumPiece: n.isDrum ? ContinuousSynthEngine.resolveDrumPiece(n.ev) : undefined,
        });
      }
      if (fxChain.length > 0) {
        AbletonAudioFxEngine.applyFxChainToSlice(tL, tR, 0, totalFrames, sampleRate, fxChain, { bpm });
        for (let i = 0; i < totalFrames; i++) { left[i] += tL[i]; right[i] += tR[i]; }
      }
    }

    for (let i = 0; i < totalFrames; i++) {
      left[i] = Math.tanh(left[i] * this.masterVolume);
      right[i] = Math.tanh(right[i] * this.masterVolume);
    }
    return { left, right, sampleRate };
  }

  public async renderScoreInChunks(
    score: CompiledScore,
    onChunk: (left: Float32Array, right: Float32Array, startFrame: number) => void | Promise<void>,
    options?: ChunkedExportOptions
  ): Promise<{ sampleRate: number; totalFrames: number }> {
    const sr = options?.sampleRate ?? 44100;
    const pcm = await this.renderScoreToStereoPcm(score, sr);
    const step = Math.max(1024, Math.floor((options?.chunkDurationSec ?? 4) * sr));
    for (let start = 0; start < pcm.left.length; start += step) {
      if (options?.signal?.aborted) throw new Error('Render aborted');
      const end = Math.min(pcm.left.length, start + step);
      await onChunk(pcm.left.subarray(start, end), pcm.right.subarray(start, end), start);
      options?.onProgress?.(end / pcm.left.length);
    }
    return { sampleRate: sr, totalFrames: pcm.left.length };
  }

  public async renderScoreToChunkedWav(score: CompiledScore, options?: ChunkedExportOptions): Promise<ChunkedWavResult> {
    const sr = options?.sampleRate ?? 44100;
    const pcm = await this.renderScoreToStereoPcm(score, sr);
    options?.onProgress?.(1);
    return {
      blob: encodeStereoWav(pcm.left, pcm.right, sr),
      sampleRate: sr,
      totalFrames: pcm.left.length,
      durationSec: pcm.left.length / sr,
    };
  }

  public async exportWavBlob(score: CompiledScore, sampleRate = 44100): Promise<Blob> {
    const pcm = await this.renderScoreToStereoPcm(score, sampleRate);
    return encodeStereoWav(pcm.left, pcm.right, sampleRate);
  }

  public dispose(): void {
    this.stop();
    this.spessaSynth.dispose();
    try { this.hallConvolver?.disconnect(); this.hallSendGain?.disconnect(); this.masterGain?.disconnect(); } catch {}
    if (this.audioCtx && typeof this.audioCtx.close === 'function') {
      void this.audioCtx.close().catch(() => {});
    }
    this.audioCtx = null;
    this.masterGain = null;
    this.hallConvolver = null;
    this.hallSendGain = null;
  }
}
