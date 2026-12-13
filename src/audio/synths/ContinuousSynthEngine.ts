import { AtomicEvent } from '../../parser/ASTSerializer';
import { TrackDefinition } from '../../parser/DocumentParser';
import { AbletonSynthSuite } from './AbletonSynthSuite';

export interface SynthVoiceParams {
  midi: number;
  freqHz: number;
  startSec: number;
  durationSec: number;
  velocity01: number;
  pan: number;
  patch: string;
  style?: string;
  macros?: Record<string, number | string>;
  physics?: AtomicEvent['physics'];
  drumPiece?: string;
}

const midiToFreq = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

function evalMpeCurve(curve: number[] | undefined, t01: number, fallback: number): number {
  if (!curve || curve.length === 0) return fallback;
  if (curve.length === 1) return curve[0];
  const clamped = Math.max(0, Math.min(1, t01));
  const scaled = clamped * (curve.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const a = curve[idx] ?? fallback;
  const b = curve[Math.min(curve.length - 1, idx + 1)] ?? a;
  return a + (b - a) * frac;
}

function classifyTopology(patch: string): 'reese' | 'fm' | 'pad' | 'pluck' | 'acid' | 'drum' | 'lead' {
  const p = patch.toLowerCase();
  if (AbletonSynthSuite.isDrumPatch(p)) return 'drum';
  if (p.includes('reese') || p.includes('sub') || p.includes('wobble') || p.includes('growl')) return 'reese';
  if (p.includes('operator') || p.includes('fm') || p.includes('electric') || p.includes('bell') || p.includes('plaits:fm')) return 'fm';
  if (p.includes('pad') || p.includes('hauntology') || p.includes('drone') || p.includes('choir') || p.includes('warm') || p.includes('strings')) return 'pad';
  if (p.includes('pluck') || p.includes('stk:') || p.includes('collision') || p.includes('tension') || p.includes('arp') || p.includes('harp')) return 'pluck';
  if (p.includes('acid') || p.includes('303') || p.includes('sc:') || p.includes('sp:') || p.includes('wavetable')) return 'acid';
  return 'lead';
}

export class ContinuousSynthEngine {
  public static linkPolyphonicChordGlides(events: AtomicEvent[]): void {
    const stepsByTrackVoice = new Map<string, Array<{ startWhole: number; durWhole: number; notes: AtomicEvent[] }>>();
    for (const ev of events) {
      if (!ev.pitch || ev.pitch.isRest || ev.pitch.isSpacer || !ev.startTime) continue;
      const key = `${ev.trackId || 'pno'}:${ev.voiceId || 'v1'}`;
      let steps = stepsByTrackVoice.get(key);
      if (!steps) { steps = []; stepsByTrackVoice.set(key, steps); }
      const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
      const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
      const last = steps[steps.length - 1];
      if (last && Math.abs(last.startWhole - st) < 1e-6) last.notes.push(ev);
      else steps.push({ startWhole: st, durWhole: dur, notes: [ev] });
    }
    for (const steps of stepsByTrackVoice.values()) {
      steps.sort((a, b) => a.startWhole - b.startWhole);
      for (let i = 0; i < steps.length - 1; i++) {
        const curr = steps[i];
        const next = steps[i + 1];
        if (!curr.notes.some((n) => (n.physics?.glideMs ?? 0) > 0)) continue;
        const currSorted = [...curr.notes].sort((a, b) => a.pitch.midi - b.pitch.midi);
        const nextSorted = [...next.notes].sort((a, b) => a.pitch.midi - b.pitch.midi);
        for (let v = 0; v < currSorted.length; v++) {
          const src = currSorted[v];
          const dst = nextSorted[Math.min(nextSorted.length - 1, v)];
          if (!dst) continue;
          const semiDelta = dst.pitch.midi - src.pitch.midi;
          if (!src.physics) src.physics = {};
          if (!src.physics.mpe?.bend) {
            src.physics.mpe = { ...(src.physics.mpe || {}), bend: [0, 0, 0, 0, semiDelta] };
          }
          src.physics.legato = true;
        }
      }
    }
  }

  public static isContinuousSynthPatch(patch?: string, style?: string, physics?: AtomicEvent['physics']): boolean {
    if (AbletonSynthSuite.isSynthPatch(patch, style)) return true;
    return Boolean(physics?.glideMs || physics?.mpe?.bend || physics?.mpe?.slide);
  }

  public static resolveDrumPiece(ev: AtomicEvent): string {
    const raw = (ev.rawToken || ev.pitch?.noteName || '').toLowerCase();
    if (raw.startsWith('k') || raw.includes('kick') || raw.startsWith('bd')) return 'kick';
    if (raw.startsWith('s') || raw.includes('snare') || raw.startsWith('sd')) return 'snare';
    if (raw.startsWith('cp') || raw.includes('clap')) return 'clap';
    if (raw.startsWith('oh') || raw.includes('open')) return 'open_hat';
    if (raw.startsWith('h') || raw.includes('hat')) return 'hihat';
    if (raw.includes('crash') || raw.includes('cym') || raw.startsWith('cr')) return 'crash';
    if (raw.includes('tom') || raw.startsWith('t')) return 'tom';
    const midi = ev.pitch?.midi ?? 36;
    if (midi <= 36) return 'kick';
    if (midi === 38 || midi === 40) return 'snare';
    if (midi === 39) return 'clap';
    if (midi === 46) return 'open_hat';
    if (midi === 42 || midi === 44) return 'hihat';
    if (midi === 49 || midi === 51) return 'crash';
    return 'tom';
  }

  public static renderVoiceIntoStereoPcm(
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
    voice: SynthVoiceParams
  ): void {
    const startFrame = Math.max(0, Math.floor(voice.startSec * sampleRate));
    if (startFrame >= left.length) return;
    const topo = voice.drumPiece ? 'drum' : classifyTopology(voice.patch);
    const vel = Math.max(0.05, Math.min(1, voice.velocity01));
    const pan = Math.max(-1, Math.min(1, voice.pan));
    const panAngle = (pan + 1) * 0.25 * Math.PI;
    const gainL = Math.cos(panAngle);
    const gainR = Math.sin(panAngle);

    if (topo === 'drum') {
      this.renderDrumIntoPcm(left, right, startFrame, sampleRate, voice.drumPiece || 'kick', vel, gainL, gainR);
      return;
    }

    const macros = voice.macros || {};
    const attackSec = topo === 'pad' ? 0.16 : topo === 'pluck' ? 0.004 : 0.012;
    const releaseSec = topo === 'pad' ? 0.45 : topo === 'pluck' ? 0.18 : 0.14;
    const durSec = Math.max(0.04, voice.durationSec);
    const totalSec = durSec + releaseSec;
    const totalFrames = Math.min(left.length - startFrame, Math.ceil(totalSec * sampleRate));
    if (totalFrames <= 0) return;

    const invSr = 1 / sampleRate;
    const baseFreq = voice.freqHz > 10 ? voice.freqHz : midiToFreq(voice.midi);
    const isReese = topo === 'reese';
    const isPad = topo === 'pad';
    const subLevel =
      macros.sub_level !== undefined
        ? Math.max(0, Math.min(1, Number(macros.sub_level) / 100))
        : isReese ? 0.72 : isPad ? 0.14 : 0;

    const detuneCents = topo === 'reese' ? 22 : topo === 'pad' ? 12 : topo === 'acid' ? 6 : 8;
    const detuneRatio = Math.pow(2, detuneCents / 1200);
    const baseCutoff = Math.max(
      120,
      Math.min(
        sampleRate * 0.42,
        Number(macros.cutoff ?? macros.filter_cutoff ?? (topo === 'reese' ? 650 : topo === 'pad' ? 1600 : topo === 'acid' ? 2200 : 3200))
      )
    );
    const fmIndex = topo === 'fm' ? 2.6 : 0;
    const fmRatio = Number(macros.fm_ratio ?? 2.0);
    const bendCurve = voice.physics?.mpe?.bend;
    const slideCurve = voice.physics?.mpe?.slide;
    const wobbleHz = Number(macros.wobble_rate ?? (voice.patch.toLowerCase().includes('wobble') ? 4 : 0));

    let p1 = 0, p2 = 0.27, p3 = 0.61, subP = 0, fmP = 0;
    let lpL = 0, lpR = 0;
    const ampScale = vel * (isReese ? 0.34 : isPad ? 0.22 : 0.28);

    for (let i = 0; i < totalFrames; i++) {
      const t = i * invSr;
      const t01 = Math.min(1, t / durSec);
      const env =
        t < attackSec
          ? t / Math.max(0.001, attackSec)
          : t < durSec
            ? topo === 'pluck'
              ? Math.exp(-(t - attackSec) * 5.5)
              : 1 - 0.15 * t01
            : Math.max(0, 1 - (t - durSec) / Math.max(0.01, releaseSec)) * (topo === 'pluck' ? Math.exp(-durSec * 5.5) : 0.85);

      const bendSemi = evalMpeCurve(bendCurve, t01, 0);
      const bendMult = bendSemi !== 0 ? Math.pow(2, bendSemi / 12) : 1;
      const freq = baseFreq * bendMult;

      p1 = (p1 + freq * invSr) % 1;
      p2 = (p2 + freq * detuneRatio * invSr) % 1;
      p3 = (p3 + (freq / detuneRatio) * invSr) % 1;
      // Sub-oscillator strictly tracks noteBendMultiplier to prevent pitch clash on glides
      subP = (subP + freq * 0.5 * invSr) % 1;

      let sigL = 0;
      let sigR = 0;
      if (topo === 'fm') {
        fmP = (fmP + freq * fmRatio * invSr) % 1;
        const mod = Math.sin(fmP * 2 * Math.PI) * fmIndex * (1 - 0.5 * t01);
        const s = Math.sin(p1 * 2 * Math.PI + mod);
        sigL = s;
        sigR = Math.sin(p2 * 2 * Math.PI + mod * 0.85);
      } else if (topo === 'pluck') {
        const tri = 4 * Math.abs(p1 - 0.5) - 1;
        const saw = 2 * p2 - 1;
        const bright = Math.exp(-t * 8);
        sigL = tri * (1 - 0.5 * bright) + saw * 0.5 * bright;
        sigR = (4 * Math.abs(p3 - 0.5) - 1) * (1 - 0.5 * bright) + saw * 0.5 * bright;
      } else {
        const s1 = 2 * p1 - 1;
        const s2 = 2 * p2 - 1;
        const s3 = 2 * p3 - 1;
        sigL = 0.5 * s1 + 0.5 * s2;
        sigR = 0.5 * s1 + 0.5 * s3;
      }

      if (subLevel > 0) {
        const sub = Math.sin(subP * 2 * Math.PI) * subLevel;
        sigL += sub;
        sigR += sub;
      }

      const slideNorm = evalMpeCurve(slideCurve, t01, 64) / 127;
      const wobble = wobbleHz > 0 ? 0.55 + 0.45 * Math.sin(2 * Math.PI * wobbleHz * t) : 1;
      const cut = Math.min(sampleRate * 0.42, baseCutoff * (0.5 + slideNorm * 1.2) * wobble * (0.35 + 0.65 * env));
      const alpha = Math.min(0.95, (2 * Math.PI * cut) / (2 * Math.PI * cut + sampleRate));
      lpL += alpha * (sigL - lpL);
      lpR += alpha * (sigR - lpR);

      const outL = Math.tanh(lpL * 1.15) * env * ampScale;
      const outR = Math.tanh(lpR * 1.15) * env * ampScale;
      const idx = startFrame + i;
      left[idx] += outL * gainL;
      right[idx] += outR * gainR;
    }
  }

  private static renderDrumIntoPcm(
    left: Float32Array,
    right: Float32Array,
    startFrame: number,
    sampleRate: number,
    piece: string,
    vel: number,
    gainL: number,
    gainR: number
  ): void {
    const durSec = piece === 'crash' ? 0.7 : piece === 'open_hat' ? 0.28 : piece === 'kick' ? 0.34 : piece === 'tom' ? 0.28 : 0.18;
    const frames = Math.min(left.length - startFrame, Math.ceil(durSec * sampleRate));
    const invSr = 1 / sampleRate;
    let phase = 0;
    let seed = (startFrame * 1664525 + 1013904223) >>> 0;
    const nextNoise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    let hpPrev = 0;

    for (let i = 0; i < frames; i++) {
      const t = i * invSr;
      let sample = 0;
      if (piece === 'kick') {
        const f = 46 + 135 * Math.exp(-t * 38);
        phase += f * invSr;
        sample = Math.tanh(Math.sin(phase * 2 * Math.PI) * 1.6) * Math.exp(-t * 9.5) + nextNoise() * 0.15 * Math.exp(-t * 90);
      } else if (piece === 'snare' || piece === 'clap') {
        phase += (185 + 45 * Math.exp(-t * 25)) * invSr;
        const body = piece === 'snare' ? Math.sin(phase * 2 * Math.PI) * Math.exp(-t * 22) * 0.55 : 0;
        const n = nextNoise();
        const hp = n - hpPrev * 0.7;
        hpPrev = n;
        const clapBurst = piece === 'clap' && t < 0.03 ? (Math.floor(t * 100) % 2 === 0 ? 1 : 0.35) : 1;
        sample = (body + hp * Math.exp(-t * 16) * 0.75 * clapBurst);
      } else if (piece === 'hihat' || piece === 'open_hat' || piece === 'crash') {
        const n = nextNoise();
        const hp = n - hpPrev * 0.85;
        hpPrev = n;
        const decay = piece === 'hihat' ? 42 : piece === 'open_hat' ? 11 : 4.2;
        sample = hp * Math.exp(-t * decay) * 0.45;
      } else {
        const f = 95 + 85 * Math.exp(-t * 18);
        phase += f * invSr;
        sample = Math.sin(phase * 2 * Math.PI) * Math.exp(-t * 12) * 0.7;
      }
      const out = sample * vel * 0.55;
      const idx = startFrame + i;
      left[idx] += out * gainL;
      right[idx] += out * gainR;
    }
  }

  public static scheduleRealtimeVoice(
    ctx: AudioContext,
    dest: AudioNode,
    voice: SynthVoiceParams
  ): void {
    const now = ctx.currentTime;
    const start = Math.max(now + 0.002, voice.startSec);
    const dur = Math.max(0.03, voice.durationSec);
    const sr = ctx.sampleRate || 44100;
    const releasePad = voice.drumPiece ? 0.55 : classifyTopology(voice.patch) === 'pad' ? 0.5 : 0.22;
    const len = Math.max(64, Math.ceil((dur + releasePad) * sr));
    const buf = ctx.createBuffer(2, len, sr);
    const chL = buf.getChannelData(0);
    const chR = buf.getChannelData(1);
    this.renderVoiceIntoStereoPcm(chL, chR, sr, { ...voice, startSec: 0 });
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start(start);
  }

  public static resolveTrackPatch(def?: TrackDefinition): string {
    return (def?.patch || 'analog').trim();
  }
}
