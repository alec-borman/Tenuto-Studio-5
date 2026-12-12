// @ts-nocheck
import {
  ENGINE_QUANTUM_FRAMES,
  ORCHESTRA_CMD_STRIDE,
  ORCHESTRA_MSG_TYPES,
  OrchestralEngineCore,
  type CoreEngineStats,
} from './orchestra/OrchestralEngineCore';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, processorCtor: unknown): void;

export class TenutoProcessor extends AudioWorkletProcessor {
  public port: any;
  // --- LOCKED LEGACY TDB-533 / TDB-603 STATE (100% PRESERVED VERBATIM) ---
  private sharedBuffer: SharedArrayBuffer | null = null;
  private floatView: Float32Array | null = null;
  private headerView: Uint32Array | null = null;
  private eventsView: Float64Array | null = null;
  private phase: number = 0.0;
  private readIndex: number = 0;
  private currentSample: number = 0;

  // --- v5.7.2 ORCHESTRAL ENGINE STATE (DISTINCT PROTOCOL, ZERO ALLOC IN process()) ---
  private mode: 'legacy' | 'orchestra' = 'legacy';
  private orchestraCore: OrchestralEngineCore | null = null;
  private readonly monoFallbackR: Float32Array = new Float32Array(ENGINE_QUANTUM_FRAMES);
  private readonly statsScratch: CoreEngineStats = {
    activeLogicalVoices: 0,
    activeStealFadeVoices: 0,
    maxLogicalVoices: 96,
    totalStolenVoices: 0,
    currentSample: 0,
    queuedEvents: 0,
    loadedSfzZones: 0,
    loadedSfzBytes: 0,
    lastQuantumMs: 0,
    zoneMissCount: 0,
  };
  private epochAudioFrame: number = 0;
  private maxQuantumMs: number = 0;
  private blocksSinceStats: number = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent) => {
      const data = event && event.data;
      if (!data) return;

      // 1. LOCKED LEGACY PROTOCOL: INIT_BUFFER (TDB-533 & TDB-603 — 100% UNCHANGED)
      if (data.type === 'INIT_BUFFER') {
        this.mode = 'legacy';
        this.sharedBuffer = data.buffer;
        this.floatView = new Float32Array(this.sharedBuffer);
        this.headerView = new Uint32Array(this.sharedBuffer, 0, 1);
        if (this.sharedBuffer.byteLength >= 8) {
          const availableBytes = this.sharedBuffer.byteLength - 8;
          const float64Count = Math.floor(availableBytes / 8);
          this.eventsView = new Float64Array(this.sharedBuffer, 8, float64Count);
        } else {
          this.eventsView = null;
        }

        this.readIndex = 0;
        this.currentSample = 0;
        this.phase = 0.0;
        return;
      }

      // 2. DISTINCT v5.7.2 ORCHESTRA PROTOCOL
      if (data.type === ORCHESTRA_MSG_TYPES.INIT) {
        const gSampleRate =
          typeof (globalThis as any).sampleRate === 'number'
            ? (globalThis as any).sampleRate
            : 48000;
        const sr = data.sampleRate || gSampleRate;
        this.orchestraCore = new OrchestralEngineCore({
          sampleRate: sr,
          maxVoices: data.maxVoices,
          seatingPreset: data.seatingPreset,
          enableTrueStereoIr: data.enableTrueStereoIr ?? false,
          irDurationSec: data.irDurationSec,
          hallParams: data.hallParams,
          realtimeThread: true,
        });
        this.mode = 'orchestra';
        this.maxQuantumMs = 0;
        this.blocksSinceStats = 0;
        this.epochAudioFrame =
          typeof (globalThis as any).currentFrame === 'number'
            ? (globalThis as any).currentFrame
            : typeof data.epochAudioFrame === 'number'
              ? data.epochAudioFrame
              : 0;
        this.port.postMessage?.({
          type: ORCHESTRA_MSG_TYPES.READY,
          sampleRate: this.orchestraCore.sampleRate,
          maxVoices: this.orchestraCore.maxLogicalVoices,
        });
        return;
      }

      if (data.type === ORCHESTRA_MSG_TYPES.ZONE && this.orchestraCore) {
        if (data.manifest) {
          this.orchestraCore.registerManifest(data.manifest);
        }
        if (Array.isArray(data.zones) && data.instrumentId) {
          // Pre-synthesized compact Int16 PCM zones transferred from main thread (0ms RT synth [B3])
          const zones = data.zones;
          for (let i = 0; i < zones.length; i++) {
            const z = zones[i];
            if (!z || !z.leftBuffer) continue;
            const left = new Int16Array(z.leftBuffer);
            const right = z.rightBuffer ? new Int16Array(z.rightBuffer) : null;
            this.orchestraCore.registerZone(data.instrumentId, z.regionId, {
              sampleRate: z.sampleRate || this.orchestraCore.sampleRate,
              channels: right ? 2 : 1,
              frameCount: z.frameCount || left.length,
              left,
              right,
              loopStart: z.loopStart ?? -1,
              loopEnd: z.loopEnd ?? -1,
              preSkipTrimmed: z.preSkipTrimmed ?? true,
              dithered: z.dithered ?? true,
              isProcedural: z.isProcedural ?? true,
              byteLength: left.byteLength + (right ? right.byteLength : 0),
            });
          }
          this.port.postMessage?.({
            type: ORCHESTRA_MSG_TYPES.ZONE_READY,
            requestId: data.requestId,
            instrumentId: data.instrumentId,
          });
          return;
        }
        if (Array.isArray(data.instruments)) {
          for (let i = 0; i < data.instruments.length; i++) {
            const entry = data.instruments[i];
            if (entry && entry.instrumentId) {
              this.orchestraCore.ensureBuiltinInstrument(entry.instrumentId, entry.midiNotes);
            }
          }
          this.port.postMessage?.({
            type: ORCHESTRA_MSG_TYPES.ZONE_READY,
            requestId: data.requestId,
            instrumentId: data.instrumentId,
          });
          return;
        }
        if (data.leftBuffer) {
          const left = new Int16Array(data.leftBuffer);
          const right = data.rightBuffer ? new Int16Array(data.rightBuffer) : null;
          this.orchestraCore.registerZone(data.instrumentId, data.regionId, {
            sampleRate: data.sampleRate || this.orchestraCore.sampleRate,
            channels: right ? 2 : 1,
            frameCount: data.frameCount || left.length,
            left,
            right,
            loopStart: data.loopStart ?? -1,
            loopEnd: data.loopEnd ?? -1,
            preSkipTrimmed: data.preSkipTrimmed ?? true,
            dithered: data.dithered ?? true,
            isProcedural: data.isProcedural ?? false,
            byteLength: left.byteLength + (right ? right.byteLength : 0),
          });
        } else if (data.instrumentId) {
          this.orchestraCore.ensureBuiltinInstrument(data.instrumentId, data.midiNotes);
        }
        this.port.postMessage?.({
          type: ORCHESTRA_MSG_TYPES.ZONE_READY,
          requestId: data.requestId,
          instrumentId: data.instrumentId,
        });
        return;
      }

      if (data.type === ORCHESTRA_MSG_TYPES.CMD && this.orchestraCore) {
        // Primary zero-GC flat Float64Array command batch [MGC-02]
        if (data.flatCommands instanceof Float64Array || data.flatBuffer instanceof ArrayBuffer) {
          const flat =
            data.flatCommands instanceof Float64Array
              ? data.flatCommands
              : new Float64Array(data.flatBuffer);
          const count =
            typeof data.count === 'number'
              ? data.count
              : Math.floor(flat.length / ORCHESTRA_CMD_STRIDE);
          const epochOff =
            typeof data.epochOffsetSamples === 'number'
              ? data.epochOffsetSamples
              : data.useAbsoluteFrame
                ? this.epochAudioFrame
                : 0;
          const vibCurve =
            data.vibCurve instanceof Float32Array ? data.vibCurve : null;
          this.orchestraCore.enqueueFlatCommandBatch(flat, count, epochOff, vibCurve);
        } else if (Array.isArray(data.commands)) {
          // Structured command fallback (used by tests & low-rate control updates)
          const cmds = data.commands;
          for (let i = 0; i < cmds.length; i++) {
            const c = cmds[i];
            if (!c) continue;
            if (c.op === 'noteOn') this.orchestraCore.enqueueNoteOn(c);
            else if (c.op === 'noteOff') {
              this.orchestraCore.enqueueNoteOff(c.targetSample, c.trackSlot, c.midiNote);
            } else if (c.op === 'cc') {
              this.orchestraCore.enqueueControlChange(
                c.targetSample,
                c.trackSlot,
                c.ccNumber,
                c.value01
              );
            } else if (c.op === 'allNotesOff') {
              this.orchestraCore.enqueueAllNotesOff(c.targetSample);
            } else if (c.op === 'seating') {
              this.orchestraCore.setSeatingPreset(c.preset);
            } else if (c.op === 'hallParams') {
              this.orchestraCore.setHallParams(c.params);
            }
          }
        }

        if (data.requestStats && this.port.postMessage) {
          this.port.postMessage({
            type: ORCHESTRA_MSG_TYPES.STATS,
            stats: this.orchestraCore.getStats(this.statsScratch),
            maxQuantumMs: this.maxQuantumMs,
          });
        }
        return;
      }

      if (data.type === ORCHESTRA_MSG_TYPES.RESET) {
        this.orchestraCore?.reset(Boolean(data.clearZones));
        this.maxQuantumMs = 0;
        this.blocksSinceStats = 0;
        this.epochAudioFrame =
          typeof (globalThis as any).currentFrame === 'number'
            ? (globalThis as any).currentFrame
            : typeof data.epochAudioFrame === 'number'
              ? data.epochAudioFrame
              : 0;
        if (data.returnToLegacy) {
          this.mode = 'legacy';
        }
        return;
      }
    };
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean {
    const output = outputs[0];
    if (!output || !output[0]) return true;

    // v5.7.4 Orchestral Mode: 100% zero-allocation 128-frame slicer [MGC-01, V7]
    if (this.mode === 'orchestra' && this.orchestraCore) {
      const outL = output[0];
      const numFrames = outL.length;
      const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : 0;
      if (output.length >= 2 && output[1]) {
        this.orchestraCore.renderBlock(outL, output[1], numFrames, 0);
      } else {
        this.orchestraCore.renderBlock(outL, null, numFrames, 0);
      }
      if (t0 > 0) {
        const dt = performance.now() - t0;
        if (dt > this.maxQuantumMs) this.maxQuantumMs = dt;
      }
      this.blocksSinceStats++;
      if (this.blocksSinceStats >= 375 && this.port.postMessage) {
        this.blocksSinceStats = 0;
        this.port.postMessage({
          type: ORCHESTRA_MSG_TYPES.STATS,
          stats: this.orchestraCore.getStats(this.statsScratch),
          maxQuantumMs: this.maxQuantumMs,
        });
      }
      return true;
    }

    // --- LOCKED LEGACY PATH (TDB-533 & TDB-603 — 100% VERBATIM UNCHANGED) ---
    if (!this.headerView || !this.floatView) return true;

    const rate = typeof sampleRate !== 'undefined' ? sampleRate : 48000;
    const rawHeader =
      this.sharedBuffer instanceof SharedArrayBuffer
        ? Atomics.load(this.headerView, 0)
        : this.headerView[0];

    // Legacy / direct frequency buffer mode (e.g. TDB-533 where Float32Array[0] = 440.0)
    if (rawHeader > 255 || !this.eventsView) {
      const frequency = this.floatView[0] > 0 ? this.floatView[0] : 440.0;
      const phaseIncrement = (2 * Math.PI * frequency) / rate;

      for (let channel = 0; channel < output.length; channel++) {
        const channelArray = output[channel];
        let localPhase = this.phase;

        for (let i = 0; i < channelArray.length; i++) {
          channelArray[i] = Math.sin(localPhase);
          localPhase += phaseIncrement;
          if (localPhase >= 2 * Math.PI) {
            localPhase -= 2 * Math.PI;
          }
        }

        if (channel === 0) {
          this.phase = localPhase;
        }
      }
      return true;
    }

    const maxCapacity = Math.floor(this.eventsView.length / 4);
    const numEvents = Math.min(rawHeader, maxCapacity);

    for (let i = 0; i < output[0].length; i++) {
      let sampleVal = 0.0;
      let activeFreq = 0.0;

      if (this.readIndex > numEvents) {
        this.readIndex = numEvents;
      }

      for (let e = this.readIndex; e < numEvents; e++) {
        const baseIdx = e * 4;
        if (baseIdx + 3 >= this.eventsView.length) break;

        const startSample = this.eventsView[baseIdx];
        const durationSamples = this.eventsView[baseIdx + 1];
        const frequency = this.eventsView[baseIdx + 2];
        const velocity = this.eventsView[baseIdx + 3];

        const endSample = startSample + durationSamples;

        if (this.currentSample >= startSample && this.currentSample < endSample) {
          activeFreq = frequency;
          sampleVal += Math.sin(this.phase) * velocity;
        }

        if (e === this.readIndex && this.currentSample >= endSample) {
          this.readIndex++;
        }
      }

      if (activeFreq > 0) {
        this.phase += (2 * Math.PI * activeFreq) / rate;
        if (this.phase >= 2 * Math.PI) {
          this.phase -= 2 * Math.PI;
        }
      }

      for (let channel = 0; channel < output.length; channel++) {
        output[channel][i] = sampleVal;
      }

      this.currentSample++;
    }

    return true;
  }
}

registerProcessor('TenutoProcessor', TenutoProcessor);
