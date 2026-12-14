import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTimpaniRollRateHz,
  generateTimpaniRollStrokes,
  renderTimpaniRollZonePcm,
  renderTimpaniStrikePcm,
  resolveTimpaniStrokeCount,
} from './TimpaniRollEngine';
import { DocumentParser } from '../../parser/DocumentParser';
import { StudioAudioEngine } from '../StudioAudioEngine';

test('computeTimpaniRollRateHz scales smoothly with kettledrum pitch and honors explicit Hz', () => {
  const lowD2 = computeTimpaniRollRateHz(38);
  const midA2 = computeTimpaniRollRateHz(45);
  const highG3 = computeTimpaniRollRateHz(55);

  assert.ok(lowD2 >= 10.5 && lowD2 < midA2, `Expected low D2 (${lowD2}) < mid A2 (${midA2})`);
  assert.ok(midA2 < highG3 && highG3 <= 16.0, `Expected mid A2 (${midA2}) < high G3 (${highG3})`);
  assert.equal(computeTimpaniRollRateHz(45, 14), 14);
  assert.equal(computeTimpaniRollRateHz(45, 99), 24);
  assert.equal(computeTimpaniRollRateHz(45, 1), 4);
});

test('resolveTimpaniStrokeCount preserves short measured ruffs and upgrades slow orchestral rolls', () => {
  // Short measured 4-stroke ruff (0.45s) stays exact
  assert.equal(resolveTimpaniStrokeCount(0.45, 45, { explicitStrokeCount: 4 }), 4);

  // Slow 3.5s whole-note written as roll(8) scales up to realistic orchestral roll density
  const upgraded = resolveTimpaniStrokeCount(3.5, 45, { explicitStrokeCount: 8 });
  assert.ok(upgraded >= 40, `Expected orchestral density >= 40 strokes over 3.5s, got ${upgraded}`);

  // Explicit Hz roll(14hz) over 2.0s => 28 strokes
  assert.equal(resolveTimpaniStrokeCount(2.0, 45, { requestedRateHz: 14 }), 28);

  // Unmeasured bare .roll over 2.0s on D2 (~11.4 Hz) => ~23 strokes
  const unmeasured = resolveTimpaniStrokeCount(2.0, 38, { isUnmeasured: true });
  assert.ok(unmeasured >= 20 && unmeasured <= 26, `Unexpected unmeasured count: ${unmeasured}`);
});

test('generateTimpaniRollStrokes produces deterministic alternating L/R humanized crescendo strokes', () => {
  const params = {
    startSec: 1.0,
    durSec: 2.0,
    midi: 38, // D2
    basePan: -0.1,
    amp: 0.5,
    startAmp: 0.2,
    endAmp: 1.0,
    startVelocity: 35,
    endVelocity: 120,
    swell: 'crescendo' as const,
    isUnmeasured: true,
    seed: 4242,
  };

  const strokesA = generateTimpaniRollStrokes(params);
  const strokesB = generateTimpaniRollStrokes(params);

  assert.deepEqual(strokesA, strokesB, 'Roll generation must be deterministic');
  assert.ok(strokesA.length >= 20, `Expected dense orchestral roll, got ${strokesA.length}`);

  // Downbeat stroke locked tightly to startSec
  assert.equal(strokesA[0].startSec, 1.0);
  assert.equal(strokesA[0].isInterior, false);
  assert.equal(strokesA[0].hand, 'R');
  assert.equal(strokesA[1].hand, 'L');
  assert.equal(strokesA[1].isInterior, true);

  // Strictly monotonic timestamps, alternating L/R pan spread, overlapping sustain tails
  for (let i = 1; i < strokesA.length; i++) {
    assert.ok(
      strokesA[i].startSec > strokesA[i - 1].startSec + 0.01,
      `Strokes must remain strictly ordered at index ${i}`
    );
    assert.equal(strokesA[i].hand, i % 2 === 0 ? 'R' : 'L');
    assert.ok(
      strokesA[i].durSec > strokesA[i].strokeIntervalSec * 3.0,
      'Timpani roll strokes must overlap to sustain membrane resonance'
    );
  }

  // Right hand pans slightly right of basePan; left hand pans slightly left of basePan
  const rPans = strokesA.filter((s) => s.hand === 'R').map((s) => s.pan);
  const lPans = strokesA.filter((s) => s.hand === 'L').map((s) => s.pan);
  const avgR = rPans.reduce((a, b) => a + b, 0) / rPans.length;
  const avgL = lPans.reduce((a, b) => a + b, 0) / lPans.length;
  assert.ok(avgR > avgL + 0.03, `Expected R pan (${avgR}) > L pan (${avgL})`);

  // Smooth crescendo from start to end
  const firstQuarterAvg =
    strokesA.slice(0, 4).reduce((acc, s) => acc + s.amp, 0) / 4;
  const lastQuarterAvg =
    strokesA.slice(-4).reduce((acc, s) => acc + s.amp, 0) / 4;
  assert.ok(
    lastQuarterAvg > firstQuarterAvg * 2.5,
    `Expected strong crescendo (${firstQuarterAvg.toFixed(3)} -> ${lastQuarterAvg.toFixed(3)})`
  );
  assert.equal(strokesA[strokesA.length - 1].isRelease, true);
});

test('generateTimpaniRollStrokes supports fp (forte-piano) accent + swell recovery', () => {
  const strokes = generateTimpaniRollStrokes({
    startSec: 0,
    durSec: 1.5,
    midi: 45,
    amp: 0.7,
    startAmp: 0.7,
    endAmp: 0.95,
    startVelocity: 90,
    endVelocity: 118,
    swell: 'crescendo',
    isFp: true,
    isUnmeasured: true,
    seed: 777,
  });

  assert.ok(strokes.length >= 16);
  // Stroke 0 hits hard (forte), stroke 1 drops sharply (piano), final strokes climb back up
  assert.ok(strokes[0].amp > strokes[1].amp * 2.0, 'fp stroke 0 must hit hard then drop to piano');
  assert.ok(
    strokes[strokes.length - 1].amp > strokes[1].amp * 2.0,
    'fp crescendo roll must climb back out of the piano dip'
  );
});

test('renderTimpaniStrikePcm and renderTimpaniRollZonePcm emit finite, energetic kettledrum audio', () => {
  const strike = renderTimpaniStrikePcm({
    sampleRate: 44100,
    midi: 38,
    amp: 0.9,
    durSec: 0.8,
    cutoffHz: 2400,
  });

  let peak = 0;
  let energy = 0;
  for (let i = 0; i < strike.length; i++) {
    assert.ok(Number.isFinite(strike[i]), 'Strike PCM must be finite');
    const a = Math.abs(strike[i]);
    if (a > peak) peak = a;
    energy += strike[i] * strike[i];
  }
  const rms = Math.sqrt(energy / strike.length);
  assert.ok(peak > 0.15 && peak <= 1.0, `Unexpected strike peak: ${peak}`);
  assert.ok(rms > 0.02, `Unexpected strike RMS: ${rms}`);

  const sr = 44100;
  const loopStart = 2048;
  const loopEnd = loopStart + Math.round(0.75 * sr);
  const rollZone = renderTimpaniRollZonePcm({
    sampleRate: sr,
    midi: 45,
    dynLevel: 0.75,
    totalFrames: loopEnd + 512,
    loopStart,
    loopEnd,
    seed: 9001,
  });

  let rollPeak = 0;
  for (let i = 0; i < rollZone.length; i++) {
    assert.ok(Number.isFinite(rollZone[i]), 'Roll zone PCM must be finite');
    const a = Math.abs(rollZone[i]);
    if (a > rollPeak) rollPeak = a;
  }
  assert.ok(rollPeak > 0.15 && rollPeak <= 0.95, `Unexpected roll zone peak: ${rollPeak}`);
});

test('DocumentParser parses bare .roll, .roll(14hz), and .roll(8).cresc(45, 115) with interpolated velocities', () => {
  const parser = new DocumentParser();
  const code = `tenuto "3.0" {
  meta @{ tempo: 72, time: "4/4" }
  def timpGrid "Timpani Grid" style=grid patch="timpani"
  def timpPitch "Timpani Pitched" style=standard patch="timpani"
  measure 1 {
    timpGrid: k:1.mp.roll(8).cresc(45, 115)
    timpPitch: d2:1.pp.roll.cresc
  }
  measure 2 {
    timpPitch: a2:1.mf.roll(14hz)
  }
}`;
  const score = parser.compile(code);

  const gridEvs = score.events.filter((e) => e.trackId === 'timpGrid');
  assert.equal(gridEvs.length, 8);
  assert.equal(gridEvs[0].velocity, 45);
  assert.equal(gridEvs[7].velocity, 115);
  assert.equal(gridEvs[1].physics?.legato, true);
  assert.equal(gridEvs[0].physics?.isRoll, true);

  const pitchM1 = score.events.filter((e) => e.trackId === 'timpPitch' && e.pitch.midi === 38);
  assert.ok(pitchM1.length >= 4, 'Bare .roll should emit roll events');
  assert.equal(pitchM1[0].physics?.rollMode, 'unmeasured');
  assert.ok(
    (pitchM1[pitchM1.length - 1].velocity ?? 0) > (pitchM1[0].velocity ?? 0),
    'Bare .roll.cresc should interpolate ascending velocities'
  );

  const pitchM2 = score.events.filter((e) => e.trackId === 'timpPitch' && e.pitch.midi === 45);
  assert.ok(pitchM2.length >= 4);
  assert.equal(pitchM2[0].physics?.rollMode, 'hz');
  assert.equal(pitchM2[0].physics?.rollRateHz, 14);

  // Verify StudioAudioEngine expands both grid and pitched timpani rolls into alternating L/R strokes
  const engine = new StudioAudioEngine();
  const timeline = (engine as any).buildScheduledTimeline(score);
  const gridStrokes = timeline.filter((it: any) => it.event.trackId === 'timpGrid');
  const pitchM1Strokes = timeline.filter(
    (it: any) => it.event.trackId === 'timpPitch' && it.midi === 38
  );
  const pitchM2Strokes = timeline.filter(
    (it: any) => it.event.trackId === 'timpPitch' && it.midi === 45
  );

  // At 72 BPM, 1 whole note = 3.333s => ~43 strokes on grid timpani, ~38 on D2, ~47 on 14Hz A2
  assert.ok(gridStrokes.length >= 36, `Expected expanded grid roll strokes, got ${gridStrokes.length}`);
  assert.ok(pitchM1Strokes.length >= 30, `Expected expanded bare .roll strokes, got ${pitchM1Strokes.length}`);
  assert.ok(pitchM2Strokes.length >= 42 && pitchM2Strokes.length <= 52, `Expected ~47 strokes for 14Hz roll, got ${pitchM2Strokes.length}`);

  // Confirm alternating L/R hand tagging and crescendo ramp across scheduled grid timpani strokes
  assert.equal(gridStrokes[0].timpaniRollStroke?.hand, 'R');
  assert.equal(gridStrokes[1].timpaniRollStroke?.hand, 'L');
  assert.ok(
    gridStrokes[gridStrokes.length - 1].amp > gridStrokes[0].amp * 1.8,
    'Expanded grid timpani crescendo roll must ramp amplitude smoothly'
  );
});
