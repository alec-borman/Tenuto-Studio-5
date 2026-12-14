import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DocumentParser } from '../src/parser/DocumentParser';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';
import WebGPUCanvas from '../src/components/WebGPUCanvas';
import Transport from '../src/components/Transport';
import '@testing-library/jest-dom';

const MULTI_TEMPO_CATHEDRAL_SCORE = `
tenuto "5.0" {
  meta @{ title: "Chronos & The Sovereign Cathedral", tempo: 116, time: "4/4" }
  def vln1 "1st Violins" style=standard patch="violin"
  def brass "Brass" style=standard patch="french_horn"

  measure 1 {
    vln1: d4:2 a4:2 |
    brass: [d3 a3 d4]:1 |
  }
  measure 2 {
    meta @{ tempo: 124 }
    vln1: a4:4 b4:4 cs5:4 d5:4 |
    brass: [a2 e3 a3]:1 |
  }
  measure 3 {
    meta @{ tempo: 68 }
    vln1: f4:2 a4:2 |
    brass: [bb2 f3 d4]:1 |
  }
  measure 4 {
    meta @{ tempo: 132 }
    vln1: d5:4 e5:4 f5:4 g5:4 |
    brass: [d3 a3 d4]:1 |
  }
  measure 5 {
    meta @{ tempo: 92 }
    vln1: d6:1.fermata |
    brass: [d2 a2 d3 f3 a3 d4]:1.fermata |
  }
}
`;

const CATHEDRAL_16M_TEMPO_MAP = [
  { startWhole: 0, tempo: 116 },
  { startWhole: 4, tempo: 124 },
  { startWhole: 8, tempo: 68 },
  { startWhole: 12, tempo: 132 },
  { startWhole: 15, tempo: 92 },
];

describe('TDB-715-SYNC: Piecewise Tempo-Map Playhead Synchronization & Active Note Illumination', () => {
  it('accurately inverts wholeNoteToSeconds via secondsToWholeNote across 5 tempo changes (116 -> 124 -> 68 -> 132 -> 92 BPM)', () => {
    const engine = new StudioAudioEngine();
    const baseTempo = 116;

    const testWholeNotes = [0, 1.5, 4.0, 6.25, 8.0, 10.5, 12.0, 14.75, 15.5, 16.0];

    for (const whole of testWholeNotes) {
      const sec = engine.wholeNoteToSeconds(whole, baseTempo, CATHEDRAL_16M_TEMPO_MAP);
      const recoveredWhole = engine.secondsToWholeNote(sec, baseTempo, CATHEDRAL_16M_TEMPO_MAP);
      expect(recoveredWhole).toBeCloseTo(whole, 5);
    }
  });

  it('prevents playhead runaway during slow 68 BPM Adagietto (M9-M12) and resolves active tempo per measure', () => {
    const engine = new StudioAudioEngine();
    const baseTempo = 116;

    const m9StartSec = engine.wholeNoteToSeconds(8.0, baseTempo, CATHEDRAL_16M_TEMPO_MAP);
    const m11MidSec = engine.wholeNoteToSeconds(10.0, baseTempo, CATHEDRAL_16M_TEMPO_MAP);
    const m13StartSec = engine.wholeNoteToSeconds(12.0, baseTempo, CATHEDRAL_16M_TEMPO_MAP);

    const wholeAtM11 = engine.secondsToWholeNote(m11MidSec, baseTempo, CATHEDRAL_16M_TEMPO_MAP);
    expect(wholeAtM11).toBeCloseTo(10.0, 4);
    expect(engine.getTempoAtWholeNote(wholeAtM11, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(68);

    expect(engine.getTempoAtWholeNote(0, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(116);
    expect(engine.getTempoAtWholeNote(4.5, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(124);
    expect(engine.getTempoAtWholeNote(8.0, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(68);
    expect(engine.getTempoAtWholeNote(12.5, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(132);
    expect(engine.getTempoAtWholeNote(15.2, baseTempo, CATHEDRAL_16M_TEMPO_MAP)).toBe(92);
    expect(m13StartSec - m9StartSec).toBeCloseTo(4 * ((60 / 68) * 4), 3);
  });

  it('extends totalSeconds for .fermata on the final measure while keeping totalQuarterBeats clamped to logical measure end', () => {
    const parser = new DocumentParser();
    const engine = new StudioAudioEngine();
    const score = parser.compile(MULTI_TEMPO_CATHEDRAL_SCORE);

    const { totalQuarterBeats, totalSeconds } = engine.calculateScoreDuration(score);
    expect(totalQuarterBeats).toBe(20);

    const unheld5WholeSec = engine.wholeNoteToSeconds(5, score.meta.tempo, score.meta.tempoMap);
    expect(totalSeconds).toBeGreaterThan(unheld5WholeSec);
  });

  it('illuminates active notes under the playhead on the Piano Roll without unmounting static content', () => {
    const parser = new DocumentParser();
    const score = parser.compile(MULTI_TEMPO_CATHEDRAL_SCORE);

    render(React.createElement(WebGPUCanvas, { events: score.events, isPlaying: true, playheadBeat: 1.0 }));
    const overlay = screen.getByTestId('active-notes-overlay');
    expect(overlay).toBeInTheDocument();
    expect(overlay.querySelectorAll('rect').length).toBeGreaterThan(0);
  });
});

function createMockAudioContext(initialTime = 10.0): AudioContext {
  const makeGainNode = () => ({
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  return {
    currentTime: initialTime,
    sampleRate: 48000,
    state: 'running',
    destination: {},
    resume: vi.fn(async () => {}),
    createGain: vi.fn(makeGainNode),
    createBiquadFilter: vi.fn(() => ({
      type: 'highpass',
      frequency: { value: 22, setValueAtTime: vi.fn() },
      Q: { value: 0.707, setValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { setValueAtTime: vi.fn() },
      knee: { setValueAtTime: vi.fn() },
      ratio: { setValueAtTime: vi.fn() },
      attack: { setValueAtTime: vi.fn() },
      release: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createAnalyser: vi.fn(() => ({
      fftSize: 256,
      smoothingTimeConstant: 0.8,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: vi.fn(),
    })),
    createConvolver: vi.fn(() => ({
      buffer: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((channels: number, length: number, sr: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate: sr,
      getChannelData: () => new Float32Array(length),
    })),
  } as unknown as AudioContext;
}

function buildSixteenMeasureTempoShiftScore(): string {
  const measures: string[] = [];
  for (let m = 1; m <= 16; m++) {
    const tempoLine = m === 13 ? '    meta @{ tempo: 122 }\n' : '';
    measures.push(
      `  measure ${m} {\n${tempoLine}    pno: c4:4 e4:4 g4:4 c5:4 |\n  }`
    );
  }
  return `tenuto "6.0" {
  meta @{ title: "Offset Scrub Tempo Shift", tempo: 64, time: "4/4" }
  def pno "Piano" style=standard patch="piano"
${measures.join('\n')}
}`;
}

describe('v5.8.2 Offset-Based Playback Scrubbing & Pause/Resume', () => {
  it('seekToSeconds preserves global coordinates across a 64 -> 122 BPM tempo change without starting playback when resumePlayback is false', async () => {
    const parser = new DocumentParser();
    const score = parser.compile(buildSixteenMeasureTempoShiftScore());
    const engine = new StudioAudioEngine();

    const m14Sec = engine.wholeNoteToSeconds(13.0, 64, score.meta.tempoMap);
    const progressEvents: Array<{
      isPlaying: boolean;
      currentQuarterBeat: number;
      currentTimeSec: number;
      currentTempoBpm?: number;
    }> = [];
    engine.onProgress = (p) => progressEvents.push(p);

    await engine.seekToSeconds(score, m14Sec, false);

    expect(engine.getPausedAtSeconds()).toBeCloseTo(m14Sec, 5);
    expect(progressEvents.length).toBe(1);
    expect(progressEvents[0].isPlaying).toBe(false);
    expect(progressEvents[0].currentTimeSec).toBeCloseTo(m14Sec, 5);
    expect(progressEvents[0].currentQuarterBeat).toBeCloseTo(52, 4);
    expect(progressEvents[0].currentTempoBpm).toBe(122);
  });

  it('playScore(score, startOffsetSec) skips earlier timeline events, anchors startContextTime, preserves global events, and supports pause/resume & stop reset', async () => {
    const parser = new DocumentParser();
    const score = parser.compile(buildSixteenMeasureTempoShiftScore());
    const originalEventCount = score.events.length;
    const engine = new StudioAudioEngine();

    const mockCtx = createMockAudioContext(10.0);
    (engine as any).ctx = mockCtx;
    const triggerSpy = vi
      .spyOn(engine as any, 'triggerRealtimeVoice')
      .mockImplementation(() => {});

    const m14Sec = engine.wholeNoteToSeconds(13.0, 64, score.meta.tempoMap);
    await engine.playScore(score, m14Sec);

    expect(score.events.length).toBe(originalEventCount);
    const timeline: Array<{ startSec: number }> = (engine as any).scheduledTimeline;
    const nextIdx: number = (engine as any).nextScheduleIndex;
    const firstExpectedIdx = timeline.findIndex((item) => item.startSec >= m14Sec - 0.002);
    expect(firstExpectedIdx).toBeGreaterThan(0);
    expect(nextIdx).toBeGreaterThanOrEqual(firstExpectedIdx);

    const startContextTime: number = (engine as any).startContextTime;
    expect(startContextTime).toBeCloseTo(10.0 + 0.05 - m14Sec, 4);

    // Advance mock AudioContext clock by 2.25s and pause
    (mockCtx as any).currentTime = 12.3;
    engine.pause();
    const expectedPausedSec = 12.3 - startContextTime;
    expect(engine.getPausedAtSeconds()).toBeCloseTo(expectedPausedSec, 4);

    // Resuming with playScore(score) (no explicit offset) picks up at pausedAtSec
    (mockCtx as any).currentTime = 20.0;
    await engine.playScore(score);
    expect((engine as any).startContextTime).toBeCloseTo(20.0 + 0.05 - expectedPausedSec, 4);
    expect(engine.getPausedAtSeconds()).toBe(0);

    // Stop(true) resets pausedAtSec back to 0
    (mockCtx as any).currentTime = 21.5;
    engine.pause();
    expect(engine.getPausedAtSeconds()).toBeGreaterThan(expectedPausedSec);
    engine.stop(true);
    expect(engine.getPausedAtSeconds()).toBe(0);
    expect(triggerSpy).toHaveBeenCalled();
  });

  it('Transport scrubber drags smoothly via onScrubMove without firing onScrubCommit until pointer release', () => {
    const onTogglePlay = vi.fn();
    const onScrubStart = vi.fn();
    const onScrubMove = vi.fn();
    const onScrubCommit = vi.fn();

    render(
      React.createElement(Transport, {
        isPlaying: false,
        onTogglePlay,
        currentTimeSec: 10,
        totalDurationSec: 120,
        onScrubStart,
        onScrubMove,
        onScrubCommit,
      })
    );

    const scrubber = screen.getByTestId('transport-scrubber') as HTMLInputElement;
    const readout = screen.getByTestId('transport-time-readout');
    expect(readout.textContent).toBe('0:10 / 2:00');

    fireEvent.pointerDown(scrubber);
    fireEvent.change(scrubber, { target: { value: '45' } });
    fireEvent.change(scrubber, { target: { value: '62.5' } });

    expect(onScrubStart).toHaveBeenCalledTimes(1);
    expect(onScrubMove).toHaveBeenNthCalledWith(1, 45);
    expect(onScrubMove).toHaveBeenNthCalledWith(2, 62.5);
    expect(onScrubCommit).not.toHaveBeenCalled();
    expect(readout.textContent).toBe('1:02 / 2:00');

    fireEvent.pointerUp(scrubber);
    expect(onScrubCommit).toHaveBeenCalledTimes(1);
    expect(onScrubCommit).toHaveBeenCalledWith(62.5);
  });
});
