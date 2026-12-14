/**
 * TimpaniRollEngine — Pure Orchestral Timpani Roll Physics & Modal Kettledrum Synthesis
 *
 * Models realistic orchestral timpani rolls across all synthesis tiers (SpessaSynth SF3,
 * SFZ/Worklet, Soundfont buffers, and procedural fallback):
 *  - Pitch-aware natural roll rate (slower ~11.2 Hz on low D2/F2 heads so membrane sustains,
 *    faster ~15.4 Hz on high piccolo/top kettledrums)
 *  - Deterministic alternating Left/Right mallet physics: micro-timing humanization (beat-locked
 *    downbeat, ±3–4 ms organic interior variance), subtle L/R velocity & stereo pan spread,
 *    radial strike-point micro-detune, and softer interior-stroke attacks onto an oscillating head
 *  - Smooth dynamic swell trajectories (crescendo, diminuendo, fp, niente) and overlapping
 *    kettledrum sustain tails so strokes blend into a continuous orchestral roll
 *  - Modal Bessel-ratio kettledrum PCM synthesis for procedural fallback & looped SFZ tremolo zones
 */

import { evaluateDynamicCurveScalar } from './OrchestralDynamicsDsp';
import type { DynamicCurveType } from './types';

export type TimpaniMalletHand = 'L' | 'R';

export interface TimpaniRollStroke {
  startSec: number;
  durSec: number;
  strokeIntervalSec: number;
  midi: number;
  freq: number;
  hand: TimpaniMalletHand;
  strokeIndex: number;
  totalStrokes: number;
  isInterior: boolean;
  isRelease: boolean;
  amp: number;
  velocity: number;
  normalizedVelocity: number;
  pan: number;
  detuneCents: number;
  cutoffHz: number;
  attackSec: number;
  dynamicsD: number;
  expressionE: number;
}

export interface TimpaniRollParams {
  startSec: number;
  durSec: number;
  midi: number;
  freq?: number;
  basePan?: number;
  amp: number;
  startAmp?: number;
  endAmp?: number;
  startVelocity?: number;
  endVelocity?: number;
  swell?: 'crescendo' | 'diminuendo';
  curveType?: DynamicCurveType;
  isFp?: boolean;
  isNiente?: boolean;
  startDynD?: number;
  endDynD?: number;
  startExprE?: number;
  endExprE?: number;
  requestedRateHz?: number;
  explicitStrokeCount?: number;
  isUnmeasured?: boolean;
  isFollowedImmediately?: boolean;
  seed?: number;
}

export interface TimpaniStrikePcmParams {
  sampleRate: number;
  midi: number;
  freq?: number;
  amp?: number;
  durSec?: number;
  cutoffHz?: number;
  attackSec?: number;
  isInteriorRoll?: boolean;
  detuneCents?: number;
  seed?: number;
}

export interface TimpaniRollZonePcmParams {
  sampleRate: number;
  midi: number;
  dynLevel: number;
  totalFrames: number;
  loopStart: number;
  loopEnd: number;
  seed?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function midiToFreqHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Deterministic 32-bit FNV-1a-style hash for reproducible humanization without Math.random().
 */
export function hashTimpaniSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createDeterministicRng(seed: number): () => number {
  let state = (seed | 0) ^ 0x9e3779b9;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
}

/**
 * Pitch-aware natural orchestral timpani roll speed (strokes/sec).
 * Larger, lower-pitched kettledrums (D2–F2) have slower membrane oscillation and need slightly
 * wider spacing (~11.2–12.2 Hz) so the fundamental can bloom; smaller high drums (D3–G3)
 * respond cleanly to faster strokes (~14.5–15.6 Hz).
 */
export function computeTimpaniRollRateHz(midi: number, requestedRateHz?: number): number {
  if (requestedRateHz !== undefined && Number.isFinite(requestedRateHz) && requestedRateHz > 0) {
    return clamp(requestedRateHz, 4.0, 24.0);
  }
  const safeMidi = Number.isFinite(midi) ? midi : 45;
  const norm = clamp((safeMidi - 36) / (57 - 36), 0, 1);
  return clamp(lerp(11.0, 15.6, norm), 10.5, 16.0);
}

/**
 * Resolves how many alternating mallet strokes to emit across `durSec`.
 * - Explicit Hz (`.roll(14hz)`) honors the exact rate.
 * - Unmeasured rolls (bare `.roll`, `.trem`, `.tremolo`) use the pitch-aware orchestral rate.
 * - Measured `.roll(N)` keeps exact `N` for short measured ruffs/drags (`N <= 4` and `dur <= 0.65s`)
 *   or when `N / durSec >= 8.0 Hz`, while upgrading slow long-note rolls (like `k:1.roll(8)` over
 *   3.5s) to natural orchestral roll density so they never sound like slow robotic single hits.
 */
export function resolveTimpaniStrokeCount(
  durSec: number,
  midi: number,
  opts?: {
    requestedRateHz?: number;
    explicitStrokeCount?: number;
    isUnmeasured?: boolean;
  }
): number {
  const safeDur = Math.max(0.04, durSec);
  const naturalRate = computeTimpaniRollRateHz(midi, opts?.requestedRateHz);

  if (opts?.requestedRateHz !== undefined && Number.isFinite(opts.requestedRateHz) && opts.requestedRateHz > 0) {
    return Math.max(2, Math.min(160, Math.round(safeDur * naturalRate)));
  }

  if (opts?.isUnmeasured || !opts?.explicitStrokeCount || opts.explicitStrokeCount <= 1) {
    return Math.max(2, Math.min(160, Math.round(safeDur * naturalRate)));
  }

  const explicitN = Math.round(opts.explicitStrokeCount);
  const effectiveRate = explicitN / safeDur;
  if ((explicitN <= 4 && safeDur <= 0.65) || effectiveRate >= 8.0) {
    return Math.max(2, Math.min(160, explicitN));
  }

  return Math.max(explicitN, Math.min(160, Math.round(safeDur * naturalRate)));
}

/**
 * Generates humanized, alternating Left/Right mallet strokes for an orchestral timpani roll.
 */
export function generateTimpaniRollStrokes(params: TimpaniRollParams): TimpaniRollStroke[] {
  const startSec = Math.max(0, params.startSec);
  const durSec = Math.max(0.05, params.durSec);
  const midi = clamp(Math.round(Number.isFinite(params.midi) ? params.midi : 45), 24, 72);
  const baseFreq =
    params.freq !== undefined && Number.isFinite(params.freq) && params.freq >= 20
      ? params.freq
      : midiToFreqHz(midi);
  const basePan = clamp(params.basePan ?? 0, -0.92, 0.92);

  const totalStrokes = resolveTimpaniStrokeCount(durSec, midi, {
    requestedRateHz: params.requestedRateHz,
    explicitStrokeCount: params.explicitStrokeCount,
    isUnmeasured: params.isUnmeasured,
  });

  const strokeIntervalSec = durSec / totalStrokes;
  const seed =
    params.seed !== undefined
      ? params.seed
      : hashTimpaniSeed(`timp:${midi}:${Math.round(startSec * 1000)}:${Math.round(durSec * 1000)}`);
  const rand = createDeterministicRng(seed);

  const startAmp = clamp(params.startAmp ?? params.amp, 0.015, 1.4);
  const endAmp = clamp(params.endAmp ?? params.amp, 0.015, 1.4);
  const startVel = clamp(params.startVelocity ?? Math.round(startAmp * 105), 1, 127);
  const endVel = clamp(params.endVelocity ?? Math.round(endAmp * 105), 1, 127);
  const startDynD = clamp(params.startDynD ?? startVel / 127, 0.04, 1.0);
  const endDynD = clamp(params.endDynD ?? endVel / 127, 0.04, 1.0);
  const startExprE = clamp(params.startExprE ?? 1.0, 0.0, 1.0);
  const endExprE = clamp(params.endExprE ?? 1.0, 0.0, 1.0);

  const curveType: DynamicCurveType =
    params.curveType ??
    (params.isFp
      ? 'fp'
      : params.swell === 'crescendo'
        ? params.isNiente
          ? 'niente_in'
          : 'exp_cresc'
        : params.swell === 'diminuendo'
          ? params.isNiente
            ? 'niente_out'
            : 'log_dim'
          : 'linear');

  const isDimToNiente = Boolean(params.isNiente && params.swell === 'diminuendo');
  // Lower kettledrums carry longer resonant ring-out tails than small high drums.
  const pitchTailScale = lerp(1.28, 0.82, clamp((midi - 36) / (57 - 36), 0, 1));
  const baseOverlapDur = clamp(Math.max(0.45, strokeIntervalSec * 5.2) * pitchTailScale, 0.42, 1.75);
  const maxJitterSec = Math.min(0.0042, strokeIntervalSec * 0.22);

  const strokes: TimpaniRollStroke[] = [];
  let prevStartSec = -Infinity;

  for (let i = 0; i < totalStrokes; i++) {
    const progress = totalStrokes > 1 ? i / (totalStrokes - 1) : 0;
    const hand: TimpaniMalletHand = i % 2 === 0 ? 'R' : 'L';
    const isFirst = i === 0;
    const isLast = i === totalStrokes - 1;
    const isInterior = !isFirst;
    const isRelease = isLast && !params.isFollowedImmediately && !isDimToNiente;

    // Beat-lock stroke 0 so ensemble downbeats stay tight; humanize interior strokes.
    const rawTime = startSec + i * strokeIntervalSec;
    const jitter = isFirst ? 0 : (rand() * 2 - 1) * maxJitterSec;
    const minNextStart = isFirst ? startSec : prevStartSec + Math.max(0.012, strokeIntervalSec * 0.45);
    const strokeStartSec = isFirst ? startSec : Math.max(minNextStart, rawTime + jitter);
    prevStartSec = strokeStartSec;

    // Evaluate smooth orchestral dynamic trajectory.
    let shapedT = progress;
    if (curveType === 'exp_cresc' || curveType === 'log_dim' || curveType === 's_curve') {
      shapedT = evaluateDynamicCurveScalar(progress, 0, 1, curveType);
    }

    let targetAmp = lerp(startAmp, endAmp, shapedT);
    let targetVel = lerp(startVel, endVel, shapedT);
    let targetDynD = lerp(startDynD, endDynD, shapedT);
    let targetExprE = lerp(startExprE, endExprE, shapedT);

    // Forte-piano roll: thunderous initial impact, immediate drop to piano, then gradual bloom if crescendo.
    if (params.isFp || curveType === 'fp') {
      if (isFirst) {
        targetAmp = Math.min(1.38, Math.max(startAmp * 1.25, 0.85));
        targetVel = Math.min(127, Math.max(startVel, 112));
        targetDynD = Math.min(1.0, Math.max(startDynD, 0.88));
      } else {
        const pianoFloor = Math.max(0.14, startAmp * 0.36);
        const swellRecovery =
          params.swell === 'crescendo'
            ? evaluateDynamicCurveScalar(progress, 0, 1, 'exp_cresc')
            : 0;
        targetAmp = lerp(pianoFloor, Math.max(pianoFloor, endAmp), swellRecovery);
        targetVel = lerp(Math.max(28, startVel * 0.4), Math.max(32, endVel), swellRecovery);
        targetDynD = lerp(Math.max(0.18, startDynD * 0.38), Math.max(0.22, endDynD), swellRecovery);
      }
    }

    // Niente shaping: emerge seamlessly from silence or dissolve completely into air.
    if (params.isNiente && params.swell === 'crescendo') {
      const nGain = evaluateDynamicCurveScalar(progress, 0, 1, 'niente_in');
      targetAmp = Math.max(0.015, endAmp * nGain);
      targetVel = Math.max(6, Math.round(endVel * Math.max(0.08, nGain)));
      targetExprE = nGain;
    } else if (isDimToNiente) {
      const nGain = evaluateDynamicCurveScalar(progress, 0, 1, 'niente_out');
      targetAmp = Math.max(0.012, startAmp * nGain);
      targetVel = Math.max(4, Math.round(startVel * Math.max(0.06, nGain)));
      targetExprE = nGain;
    }

    // Natural alternating Left/Right mallet asymmetry + organic variance.
    // Quiet (pp) rolls get slightly tighter variance so soft rolls stay velvety.
    const dyn01 = clamp(targetVel / 127, 0.05, 1.0);
    const handBias = hand === 'R' ? 1.022 : 0.958;
    const microVar = 1.0 + (rand() * 2 - 1) * lerp(0.022, 0.042, dyn01);
    const releaseBoost = isRelease && totalStrokes >= 4 ? 1.055 : 1.0;

    // Slight polyphonic energy normalization when many overlapping strokes stack rapidly,
    // preserving crisp initial hit and full-power climax release while keeping interior roll warm.
    const interiorBlend = isInterior && !isRelease ? 0.88 : 1.0;
    const strokeAmp = clamp(targetAmp * handBias * microVar * releaseBoost * interiorBlend, 0.012, 1.38);
    const strokeVel = clamp(Math.round(targetVel * handBias * microVar * releaseBoost), 1, 127);
    const strokeNormVel = clamp(strokeVel / 127, 0.04, 1.0);

    // Subtle physical drumhead width stereo spread between L and R mallets.
    const panJitter = (rand() * 2 - 1) * 0.008;
    const strokePan = clamp(basePan + (hand === 'R' ? 0.032 : -0.032) + panJitter, -0.95, 0.95);

    // Subtle strike-point pitch & filter timbre alternation (brighter vs warmer felt strike).
    const detuneCents = (hand === 'R' ? 2.4 : -2.4) + (rand() * 2 - 1) * 2.2;
    const strokeFreq = baseFreq * Math.pow(2, detuneCents / 1200);
    const baseCutoffHz = lerp(680, 3950, Math.pow(strokeNormVel, 1.15));
    const handBrightScalar = hand === 'R' ? 1.05 : 0.94;
    const strokeCutoffHz = Math.round(clamp(baseCutoffHz * handBrightScalar * (isInterior ? 0.92 : 1.06), 420, 5200));

    // Interior strokes rebound onto an already vibrating head (softer attack transient).
    const attackSec = isFirst ? 0.003 : 0.0085;
    const strokeDurSec = isRelease ? Math.max(0.95, baseOverlapDur * 1.25) : baseOverlapDur;

    strokes.push({
      startSec: strokeStartSec,
      durSec: strokeDurSec,
      strokeIntervalSec,
      midi,
      freq: strokeFreq,
      hand,
      strokeIndex: i,
      totalStrokes,
      isInterior,
      isRelease,
      amp: strokeAmp,
      velocity: strokeVel,
      normalizedVelocity: strokeNormVel,
      pan: strokePan,
      detuneCents,
      cutoffHz: strokeCutoffHz,
      attackSec,
      dynamicsD: clamp(targetDynD, 0.04, 1.0),
      expressionE: clamp(targetExprE, 0.0, 1.0),
    });
  }

  return strokes;
}

// Preferred orchestral timpani modal ratios tuned by copper bowl air loading:
// (1,1) fundamental, (2,1) fifth, (3,1) octave, (4,1) major 10th, (5,1) twelfth.
const TIMPANI_MODAL_RATIOS = [1.0, 1.504, 1.997, 2.442, 2.895] as const;
const TIMPANI_MODAL_AMPS = [0.56, 0.24, 0.125, 0.055, 0.025] as const;
const TIMPANI_MODAL_DECAYS = [1.0, 1.55, 2.35, 3.4, 4.7] as const;

/**
 * Synthesizes a realistic single orchestral kettledrum strike (modal copper-bowl + calfskin/mylar
 * membrane + soft felt mallet transient). Used for procedural fallback and live/offline grid timpani.
 */
export function renderTimpaniStrikePcm(params: TimpaniStrikePcmParams): Float32Array {
  const sr = Math.max(8000, params.sampleRate || 44100);
  const midi = clamp(Number.isFinite(params.midi) ? params.midi : 45, 24, 72);
  const baseFreq =
    params.freq !== undefined && Number.isFinite(params.freq) && params.freq >= 20
      ? params.freq
      : midiToFreqHz(midi);
  const detunedFreq =
    params.detuneCents !== undefined && Number.isFinite(params.detuneCents)
      ? baseFreq * Math.pow(2, params.detuneCents / 1200)
      : baseFreq;

  const pitchNorm = clamp((midi - 36) / (57 - 36), 0, 1);
  const naturalRingSec = lerp(1.35, 0.78, pitchNorm);
  const durSec = clamp(params.durSec ?? naturalRingSec, 0.18, 2.4);
  const totalFrames = Math.max(512, Math.round(durSec * sr));
  const out = new Float32Array(totalFrames);

  const amp = clamp(params.amp ?? 0.9, 0.01, 1.5);
  const cutoffHz = clamp(params.cutoffHz ?? 2100, 380, 6500);
  const bright01 = clamp((cutoffHz - 450) / 3600, 0, 1);
  const isInterior = Boolean(params.isInteriorRoll);
  const attackSec = clamp(params.attackSec ?? (isInterior ? 0.0085 : 0.0032), 0.0015, 0.025);

  const rand = createDeterministicRng(
    params.seed ?? hashTimpaniSeed(`strike:${midi}:${Math.round(cutoffHz)}:${isInterior ? 1 : 0}`)
  );

  // Membrane decay constant: lower kettledrums ring longer, higher drums damp faster.
  const baseDecay = lerp(2.35, 4.15, pitchNorm);
  // Impact pitch bend: freshly struck skin stretches momentarily; interior roll strikes are gentler.
  const pitchDropAmount = isInterior ? 0.022 : 0.068;
  const pitchDropRate = isInterior ? 42.0 : 30.0;

  // One-pole lowpass coefficient for soft felt mallet impact thump & skin resonance.
  const lpAlpha = clamp((2 * Math.PI * cutoffHz) / (sr + 2 * Math.PI * cutoffHz), 0.02, 0.72);
  const feltNoiseAlpha = clamp((2 * Math.PI * Math.min(1800, cutoffHz * 0.75)) / sr, 0.02, 0.45);
  const feltGain = (isInterior ? 0.11 : 0.24) * lerp(0.55, 1.15, bright01);

  const phases = new Float64Array(TIMPANI_MODAL_RATIOS.length);
  // Slight deterministic phase offset on interior strikes avoids phase-cancellation combs.
  for (let m = 0; m < phases.length; m++) {
    phases[m] = isInterior ? (rand() * 2 - 1) * 0.35 : 0;
  }

  let feltLp = 0;
  let outLp = 0;
  const fadeOutSamples = Math.min(Math.round(0.03 * sr), Math.floor(totalFrames * 0.15));

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    const attackEnv = t < attackSec ? t / attackSec : 1.0;
    const pitchMult = 1.0 + pitchDropAmount * Math.exp(-t * pitchDropRate);

    let modalSum = 0;
    for (let m = 0; m < TIMPANI_MODAL_RATIOS.length; m++) {
      const modeFreq = detunedFreq * TIMPANI_MODAL_RATIOS[m] * pitchMult;
      if (modeFreq >= sr * 0.46) continue;
      phases[m] += (2 * Math.PI * modeFreq) / sr;
      // Higher modes scale with dynamic brightness (soft felt emphasizes fundamental & 5th).
      const modeBright = m === 0 ? 1.0 : lerp(0.42, 1.18, bright01);
      const modeEnv = Math.exp(-t * baseDecay * TIMPANI_MODAL_DECAYS[m]);
      modalSum += TIMPANI_MODAL_AMPS[m] * modeBright * modeEnv * Math.sin(phases[m]);
    }

    // Kettle air-cavity sub-bloom (warm resonant thump right under the fundamental).
    const kettleSub = Math.sin(phases[0] * 0.5) * 0.09 * Math.exp(-t * (baseDecay * 1.45));

    // Soft felt mallet impact transient (~18–26 ms).
    let feltSig = 0;
    if (t < 0.035) {
      const rawN = rand() * 2 - 1;
      feltLp += feltNoiseAlpha * (rawN - feltLp);
      const feltEnv = Math.sin(Math.min(Math.PI, (Math.PI * t) / 0.026)) * Math.exp(-t * 95);
      feltSig = feltLp * feltEnv * feltGain;
    }

    const raw = (modalSum + kettleSub + feltSig) * attackEnv;
    outLp += lpAlpha * (raw - outLp);
    let shaped = Math.tanh(outLp * 1.32) * amp;

    if (i >= totalFrames - fadeOutSamples) {
      const rem = (totalFrames - i) / Math.max(1, fadeOutSamples);
      shaped *= rem;
    }
    out[i] = shaped;
  }

  return out;
}

/**
 * Synthesizes a seamless, loopable orchestral timpani roll buffer for SFZ tremolo zones.
 * Staggers alternating L/R soft-felt impulses across the loop window and wraps their tails
 * cleanly modulo `(loopEnd - loopStart)` so the loop seam is phase- and energy-continuous.
 */
export function renderTimpaniRollZonePcm(params: TimpaniRollZonePcmParams): Float32Array {
  const sr = Math.max(8000, params.sampleRate || 48000);
  const midi = clamp(params.midi, 24, 72);
  const dynLevel = clamp(params.dynLevel, 0.1, 1.0);
  const totalFrames = Math.max(2048, params.totalFrames);
  const out = new Float32Array(totalFrames);

  const hasValidLoop =
    params.loopStart >= 0 && params.loopEnd > params.loopStart + 512 && params.loopEnd <= totalFrames;
  const loopLen = hasValidLoop ? params.loopEnd - params.loopStart : totalFrames;
  const rollRateHz = computeTimpaniRollRateHz(midi);
  const loopDurSec = loopLen / sr;
  const strokesInLoop = Math.max(4, Math.round(loopDurSec * rollRateHz) & ~1 || 4); // even count for clean L/R loop
  const intervalFrames = loopLen / strokesInLoop;
  const cutoffHz = lerp(760, 3600, dynLevel);

  // Pre-render one R-hand and one L-hand interior stroke for fast overlap-add synthesis.
  const strokeR = renderTimpaniStrikePcm({
    sampleRate: sr,
    midi,
    amp: 0.52,
    durSec: Math.min(0.85, Math.max(0.42, (intervalFrames / sr) * 5.0)),
    cutoffHz: cutoffHz * 1.05,
    attackSec: 0.008,
    isInteriorRoll: true,
    detuneCents: 2.2,
    seed: (params.seed ?? 1337) ^ 0x1111,
  });
  const strokeL = renderTimpaniStrikePcm({
    sampleRate: sr,
    midi,
    amp: 0.48,
    durSec: Math.min(0.85, Math.max(0.42, (intervalFrames / sr) * 5.0)),
    cutoffHz: cutoffHz * 0.94,
    attackSec: 0.0085,
    isInteriorRoll: true,
    detuneCents: -2.2,
    seed: (params.seed ?? 1337) ^ 0x2222,
  });
  const openingStrike = renderTimpaniStrikePcm({
    sampleRate: sr,
    midi,
    amp: 0.62,
    durSec: 0.65,
    cutoffHz: cutoffHz * 1.08,
    attackSec: 0.0035,
    isInteriorRoll: false,
    detuneCents: 0,
    seed: (params.seed ?? 1337) ^ 0x3333,
  });

  // Initial attack before loopStart.
  const leadLimit = Math.min(totalFrames, openingStrike.length);
  for (let i = 0; i < leadLimit; i++) {
    out[i] += openingStrike[i];
  }

  const rand = createDeterministicRng((params.seed ?? 1337) ^ 0x7777);
  const maxJitterFrames = Math.min(Math.round(0.003 * sr), Math.floor(intervalFrames * 0.18));

  if (hasValidLoop) {
    for (let s = 0; s < strokesInLoop; s++) {
      const jitter = Math.round((rand() * 2 - 1) * maxJitterFrames);
      const relPos = ((Math.round(s * intervalFrames) + jitter) % loopLen + loopLen) % loopLen;
      const src = s % 2 === 0 ? strokeR : strokeL;
      const gain = 0.94 + rand() * 0.12;
      for (let i = 0; i < src.length; i++) {
        const wrapped = params.loopStart + ((relPos + i) % loopLen);
        out[wrapped] += src[i] * gain;
      }
    }
    // Mirror loop tail into post-loop padding frames for smooth cubic interpolation.
    for (let i = params.loopEnd; i < totalFrames; i++) {
      out[i] = out[params.loopStart + ((i - params.loopStart) % loopLen)];
    }
    // Smooth attack-to-loop crossfade so entry into the continuous roll is seamless.
    const xfade = Math.min(Math.round(0.025 * sr), params.loopStart);
    for (let i = 0; i < xfade; i++) {
      const pos = params.loopStart - xfade + i;
      const loopMirror = params.loopStart + (loopLen - xfade + i);
      const t = i / Math.max(1, xfade);
      out[pos] = out[pos] * (1 - t) + out[loopMirror] * t;
    }
  } else {
    for (let s = 1; s < strokesInLoop; s++) {
      const pos = Math.round(s * intervalFrames);
      const src = s % 2 === 0 ? strokeR : strokeL;
      for (let i = 0; i < src.length && pos + i < totalFrames; i++) {
        out[pos + i] += src[i];
      }
    }
  }

  // Soft ceiling limiter so stacked modal strokes never clip Int16 conversion.
  for (let i = 0; i < totalFrames; i++) {
    out[i] = Math.tanh(out[i] * 0.92) * 0.88;
  }
  return out;
}
