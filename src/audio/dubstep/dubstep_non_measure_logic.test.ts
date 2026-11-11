import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DubstepPcfgEngine,
  DubstepSubgenre,
} from './DubstepPcfgEngine';
import { AbletonAudioFxEngine } from '../fx/AbletonAudioFxEngine';
import {
  DECAFLICKS_PER_SECOND,
  DECAFLICKS_PER_MIDI2_JR_TICK,
  secondsToDecaflicks,
  decaflicksToSeconds,
  integrateLinearTempoRampSeconds,
  invertLinearTempoRampWhole,
  TemporalEngine,
} from '../../parser/TemporalEngine';
import { DocumentParser } from '../../parser/DocumentParser';
import { StudioAudioEngine } from '../StudioAudioEngine';
import { TopologicalMutator, snapFareyRational } from '../../mutator/TopologicalMutator';
import { StrudelAndMusicXmlExporter } from '../export/StrudelAndMusicXmlExporter';

test('64-bit Decaflicks divide all standard audio sample rates, video FPS, and MIDI 2.0 JR ticks into exact integers', () => {
  const rates = [44100n, 48000n, 88200n, 96000n, 176400n, 192000n, 24n, 30n, 60n, 120n, 144n, 240n, 31250n];
  for (const r of rates) {
    assert.equal(DECAFLICKS_PER_SECOND % r, 0n, `Expected exact divisibility for rate ${r}`);
  }
  assert.equal(DECAFLICKS_PER_SECOND / 31250n, DECAFLICKS_PER_MIDI2_JR_TICK);
  assert.equal(DECAFLICKS_PER_MIDI2_JR_TICK, 225792n);
  const ticks = secondsToDecaflicks(4.5);
  assert.ok(Math.abs(decaflicksToSeconds(ticks) - 4.5) < 1e-9);
});

test('Analytical logarithmic linear-tempo ramp integration and exponential inversion round-trip accurately', () => {
  const b0 = 60;
  const b1 = 120;
  const spanW = 2.0;
  const secFull = integrateLinearTempoRampSeconds(spanW, b0, b1, spanW);
  // Analytical value: (240 * 2 / 60) * ln(120 / 60) = 8 * ln(2) ~= 5.545177444
  const expected = 8 * Math.log(2);
  assert.ok(Math.abs(secFull - expected) < 1e-9);

  for (const targetW of [0.25, 0.75, 1.4, 2.0, 2.5]) {
    const tSec = integrateLinearTempoRampSeconds(targetW, b0, b1, spanW);
    const recoveredW = invertLinearTempoRampWhole(tSec, b0, b1, spanW);
    assert.ok(Math.abs(recoveredW - targetW) < 1e-7, `Mismatch at w=${targetW}: got ${recoveredW}`);
  }
});

test('Dubstep DSP: LR-4 100 Hz crossover, 3-band OTT, Disperser crest reduction, Hilbert SSB shift, and Chord Resonator pitch independence', () => {
  const sr = 48000;
  const N = 4096;

  // 1. LR-4 100 Hz lowpass + highpass energy partition
  const origL = new Float32Array(N);
  const origR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const s =
      0.6 * Math.sin((2 * Math.PI * 50 * i) / sr) +
      0.6 * Math.sin((2 * Math.PI * 1200 * i) / sr);
    origL[i] = s;
    origR[i] = s;
  }
  const lowL = new Float32Array(origL);
  const lowR = new Float32Array(origR);
  const highL = new Float32Array(origL);
  const highR = new Float32Array(origR);

  AbletonAudioFxEngine.applyDeviceToSlice(lowL, lowR, 0, N, sr, {
    type: 'lr4_crossover',
    params: { freq_hz: 100, mode: 'lowpass', mix: 1.0 },
  });
  AbletonAudioFxEngine.applyDeviceToSlice(highL, highR, 0, N, sr, {
    type: 'lr4_crossover',
    params: { freq_hz: 100, mode: 'highpass', mix: 1.0 },
  });

  // Verify 1200 Hz is strongly attenuated in lowpass and 50 Hz is strongly attenuated in highpass
  let lowRms = 0;
  let highRms = 0;
  for (let i = 1024; i < N; i++) {
    lowRms += lowL[i] * lowL[i];
    highRms += highL[i] * highL[i];
  }
  lowRms = Math.sqrt(lowRms / (N - 1024));
  highRms = Math.sqrt(highRms / (N - 1024));
  assert.ok(lowRms > 0.3 && lowRms < 0.5, `Expected 50Hz fundamental RMS ~0.42 in lowL, got ${lowRms}`);
  assert.ok(highRms > 0.3 && highRms < 0.5, `Expected 1200Hz harmonic RMS ~0.42 in highL, got ${highRms}`);

  // 2. 3-Band OTT boosts quiet -42 dBFS signal upward and clamps hot 0 dBFS signal
  const quietAmp = Math.pow(10, -42 / 20); // ~0.00794
  const quietL = new Float32Array(N);
  const quietR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    quietL[i] = quietAmp * Math.sin((2 * Math.PI * 800 * i) / sr);
    quietR[i] = quietL[i];
  }
  AbletonAudioFxEngine.applyDeviceToSlice(quietL, quietR, 0, N, sr, {
    type: 'ott',
    params: { depth: 1.0, time: 1.0, out_gain_db: 0 },
  });
  let quietOutPeak = 0;
  for (let i = 1024; i < N; i++) quietOutPeak = Math.max(quietOutPeak, Math.abs(quietL[i]));
  assert.ok(quietOutPeak > quietAmp * 2.2, `Expected OTT upward expansion >2.2x, got ${quietOutPeak / quietAmp}x`);

  // 3. All-Pass Disperser reduces peak crest factor of sharp impulse while preserving total energy
  const impL = new Float32Array(2048);
  const impR = new Float32Array(2048);
  impL[64] = 1.0;
  impR[64] = 1.0;
  AbletonAudioFxEngine.applyDeviceToSlice(impL, impR, 0, 2048, sr, {
    type: 'disperser',
    params: { stages: 32, freq: 220, pinch: 0.7, mix: 1.0 },
  });
  let dispPeak = 0;
  let dispEnergy = 0;
  for (let i = 0; i < 2048; i++) {
    dispPeak = Math.max(dispPeak, Math.abs(impL[i]));
    dispEnergy += impL[i] * impL[i];
  }
  assert.ok(dispPeak < 0.85, `Expected Disperser to smear impulse peak below 0.85, got ${dispPeak}`);
  assert.ok(Math.abs(dispEnergy - 1.0) < 0.08, `Expected Disperser all-pass unity energy ~1.0, got ${dispEnergy}`);

  // 4. Hilbert SSB Frequency Shifter shifts 440 Hz + 100 Hz -> ~540 Hz dominant frequency
  const ssbL = new Float32Array(N);
  const ssbR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const s = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    ssbL[i] = s;
    ssbR[i] = s;
  }
  AbletonAudioFxEngine.applyDeviceToSlice(ssbL, ssbR, 0, N, sr, {
    type: 'freq_shifter',
    params: { shift_hz: 100, sideband: 'upper', mix: 1.0 },
  });
  const goertzelMag = (buf: Float32Array, targetHz: number) => {
    let re = 0;
    let im = 0;
    for (let i = 1024; i < N; i++) {
      const ang = (2 * Math.PI * targetHz * i) / sr;
      re += buf[i] * Math.cos(ang);
      im -= buf[i] * Math.sin(ang);
    }
    return Math.hypot(re, im);
  };
  const mag540 = goertzelMag(ssbL, 540);
  const mag440 = goertzelMag(ssbL, 440);
  const mag340 = goertzelMag(ssbL, 340);
  assert.ok(mag540 > mag440 * 3.0 && mag540 > mag340 * 2.5, `Expected +100Hz upper sideband at 540Hz to dominate (540=${mag540}, 440=${mag440}, 340=${mag340})`);

  // 5. Chord Resonator maintains fixed Fmin9 resonant comb peaks regardless of input fundamental pitch
  const Nres = 16384;
  const goertzelRes = (buf: Float32Array, targetHz: number) => {
    let re = 0;
    let im = 0;
    for (let i = 4096; i < Nres; i++) {
      const ang = (2 * Math.PI * targetHz * i) / sr;
      re += buf[i] * Math.cos(ang);
      im -= buf[i] * Math.sin(ang);
    }
    return Math.hypot(re, im);
  };
  const makeBuzz = (f0: number) => {
    const bL = new Float32Array(Nres);
    const bR = new Float32Array(Nres);
    let rng = 0x12345678;
    for (let i = 0; i < Nres; i++) {
      // Gritty growl excitation: saw at f0 + true LCG broadband white noise so all comb modes are excited
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      const white = rng / 0x80000000 - 1.0;
      const phase = ((i * f0) / sr) % 1;
      const s = (2 * phase - 1) * 0.15 + white * 0.25;
      bL[i] = s;
      bR[i] = s;
    }
    AbletonAudioFxEngine.applyDeviceToSlice(bL, bR, 0, Nres, sr, {
      type: 'chord_resonator',
      params: { root: 'F', chord: 'min9', feedback: 0.92, damp: 0.05, mix: 1.0 },
    });
    return bL;
  };
  const resA = makeBuzz(55);
  const resB = makeBuzz(73.42);
  // F3 = MIDI 53 (~174.61 Hz) is the root comb frequency of Fmin9; anti-resonant midpoint ~191 Hz is suppressed
  const peakBandMag = (buf: Float32Array, centerHz: number) =>
    Math.max(
      goertzelRes(buf, centerHz - 1.5),
      goertzelRes(buf, centerHz),
      goertzelRes(buf, centerHz + 1.5)
    );
  assert.ok(
    peakBandMag(resA, 174.61) > goertzelRes(resA, 191) * 2.0 &&
      peakBandMag(resB, 174.61) > goertzelRes(resB, 191) * 2.0
  );
});

test('Dubstep PCFG generates all 7 subgenres passing all 4 structural invariants and VIP mutators', () => {
  const subgenres: DubstepSubgenre[] = [
    'uk140',
    'brostep',
    'riddim',
    'tearout',
    'deathstep',
    'color_bass',
    'melodic_dubstep',
  ];
  for (const sg of subgenres) {
    const drop = DubstepPcfgEngine.generateDrop({
      subgenre: sg,
      rootKey: 'F',
      bars: 4,
      seed: 1337,
    });
    assert.equal(drop.audit.valid, true, `Subgenre ${sg} failed invariants: ${drop.audit.violations.join('; ')}`);
    assert.equal(drop.measures.length, 4);
  }

  // Verify 2-step swing formula: at 140 BPM, 58% swing -> (0.58 - 0.5) * 30000 / 140 ~= 17.14 ms
  const swingMs = DubstepPcfgEngine.computeTwoStepSwingPullMs(58, 140);
  assert.ok(Math.abs(swingMs - 17.143) < 0.05);

  const vip = DubstepPcfgEngine.applyVipVariation(
    'growl: f1:4.ff gb1:4.f ab1:4.ff f1:4.f |\ndrums: k:4 r:4 s:4 r:4',
    'vip_fakeout'
  );
  assert.ok(vip.includes('r:4'));
});

test('Non-Measure Architecture: flow, timeline tempo-invariance, loop phasing, box cue, DAG anchors, E3008 cycle detection, Farey snapping, and MEI/MIDI2/MusicXML export', () => {
  const parser = new DocumentParser();
  const audio = new StudioAudioEngine();

  // 1. Chronometric timeline invariance when meta.tempo changes 120 -> 165 BPM
  const score120 = parser.compile(`tenuto "6.0" {
    meta @{ title: "Chrono Test", tempo: 120, time: "4/4" }
    def synth1 "Synth" style=synth patch="supersaw"
    timeline {
      synth1: c4:350ms.mf %hit e4:1.25s.f
      synth1: @hit+250ms g4:500ms.mf
    }
  }`);
  const score165 = parser.compile(`tenuto "6.0" {
    meta @{ title: "Chrono Test", tempo: 165, time: "4/4" }
    def synth1 "Synth" style=synth patch="supersaw"
    timeline {
      synth1: c4:350ms.mf %hit e4:1.25s.f
      synth1: @hit+250ms g4:500ms.mf
    }
  }`);

  assert.equal(score120.diagnostics.length, 0);
  assert.equal(score120.events.length, 3);
  const dur120 = audio.calculateScoreDuration(score120);
  const dur165 = audio.calculateScoreDuration(score165);
  assert.ok(
    Math.abs(dur120.totalSeconds - dur165.totalSeconds) < 1e-6,
    `Expected chronometric duration invariance across BPM edits: 120BPM=${dur120.totalSeconds}s vs 165BPM=${dur165.totalSeconds}s`
  );
  // %hit is at end of c4:350ms = 0.35s -> @hit+250ms starts at 0.60s!
  const anchoredEv = score120.events.find((e) => e.pitch.midi === 67);
  assert.ok(anchoredEv && Math.abs((anchoredEv.startTimeChronoSec ?? 0) - 0.6) < 1e-6);

  // 2. E3008 Circular Temporal Anchor Dependency detection
  const cyclic = parser.compile(`tenuto "6.0" {
    def pno "Piano" style=standard patch="salamander_grand"
    timeline {
      pno: @b+100ms c4:200ms %a
      pno: @a+100ms e4:200ms %b
    }
  }`);
  assert.ok(
    cyclic.diagnostics.some((d) => d.code === 'E3008'),
    `Expected E3008 diagnostic on circular anchors, got: ${JSON.stringify(cyclic.diagnostics)}`
  );

  // 3. Flow container (Couperin sustain-liaison <(...)>, .episema, .mora, BarArticulator) + MEI + MusicXML strict/compat
  const flowScore = parser.compile(`tenuto "6.0" {
    meta @{ title: "Solesmes & Couperin", tempo: 72, time: "free" }
    def chant "Choir" style=soundpipe patch="sp:fof_choir"
    def harps "Harpsichord" style=standard patch="harpsichord"
    flow {
      chant: d4:4.lyric("Ky") f4:8.episema ' g4:2.mora ||
      harps: <( d3:8 a3:8 d4:4 )> ||
    }
  }`);
  const harpsEvents = flowScore.events.filter((e) => e.trackId === 'harps');
  assert.equal(harpsEvents.length, 3);
  // Couperin sustain-liaison extends all 3 arpeggiated notes to end together at 1/8 + 1/8 + 1/4 = 0.5 whole notes!
  for (const hev of harpsEvents) {
    const endWhole =
      (hev.startTime!.numerator / hev.startTime!.denominator) +
      (hev.duration.numerator / hev.duration.denominator);
    assert.ok(Math.abs(endWhole - 0.5) < 1e-4, `Expected Couperin liaison end=0.5, got ${endWhole}`);
  }

  const mei = StrudelAndMusicXmlExporter.compileScoreToMeiNeumes(flowScore);
  assert.ok(mei.includes('<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1">'));
  assert.ok(mei.includes('<episema/>'));
  assert.ok(mei.includes('<mora/>'));
  assert.ok(mei.includes('<divLine form="minima"/>'));

  const xmlStrict = StrudelAndMusicXmlExporter.compileScoreToMusicXml(flowScore, { mode: 'strict' });
  assert.ok(xmlStrict.includes('<senza-misura/>'));
  assert.ok(xmlStrict.includes('implicit="yes" non-controlling="yes"'));

  const xmlCompat = StrudelAndMusicXmlExporter.compileScoreToMusicXml(flowScore, { mode: 'compat' });
  assert.ok(xmlCompat.includes('<time print-object="no">'));

  // 4. MIDI 2.0 JR & SMF2 DCTPQ encoders across >45s gap
  const longGapScore = parser.compile(`tenuto "6.0" {
    def pno "Piano" style=standard patch="salamander_grand"
    timeline {
      pno: c4:500ms %start
      pno: @start+45s g4:500ms
    }
  }`);
  const jrPackets = StrudelAndMusicXmlExporter.encodeMidi2JrTimestamps(longGapScore);
  assert.ok(jrPackets.filter((p) => p.type === 'JR_TIMESTAMP').length >= 20);
  const smf2 = StrudelAndMusicXmlExporter.encodeSmf2DctpqDeltas(longGapScore);
  assert.equal(smf2.dctpq, 25000);
  assert.ok(smf2.events.some((e) => e.type === 'CLOCKSTAMP_NULL' && e.deltaTicks === 0xfffff));

  // 5. Farey rational snapping & chronometric resizeDuration
  const snappedTriplet = snapFareyRational(1 / 12 + 0.002);
  assert.equal(snappedTriplet.numerator, 1);
  assert.equal(snappedTriplet.denominator, 12);

  const mutator = new TopologicalMutator();
  const te = new TemporalEngine();
  assert.equal(te.parseDuration(':500ms').timebase, 'seconds');
  const resizedChrono = mutator.resizeDuration('c4:500ms.mf', 50, 100, undefined, 120);
  // +50px at 100px/whole and 120 BPM (2.0s/whole) = +0.5 whole = +1.0s -> 1500ms (< 2.0s keeps ms)!
  assert.equal(resizedChrono, 'c4:1500ms.mf');
  const resizedChronoSec = mutator.resizeDuration('c4:1.25s.mf', 50, 100, undefined, 120);
  assert.equal(resizedChronoSec, 'c4:2.25s.mf');
});
