// @vitest-environment jsdom
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, act, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { DocumentParser } from '../src/parser/DocumentParser';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';
import { playbackClockBus } from '../src/utils/PlaybackClockBus';
import WebGPUCanvas from '../src/components/WebGPUCanvas';
import TabChordFlowView, { extractCodeChordSlices } from '../src/components/TabChordFlowView';
import ArrangementView from '../src/components/ArrangementView';
import { computeActiveKaraokeTokens } from '../src/components/CodeEditor';

const SYMPHONY_PATH = path.resolve(process.cwd(), 'published/symphony-no-1-in-d-minor.txt');
const SYMPHONY_CODE = fs.readFileSync(SYMPHONY_PATH, 'utf8');
const PARSER = new DocumentParser();
const SYMPHONY_SCORE = PARSER.compile(SYMPHONY_CODE);

describe('High-Framerate Playback & Viewport Virtualization on 816-Measure Symphony v2', () => {
  afterEach(() => {
    cleanup();
    playbackClockBus.publish({
      isPlaying: false,
      currentQuarterBeat: 0,
      totalQuarterBeats: 0,
      currentTimeSec: 0,
      totalDurationSec: 0,
      currentTempoBpm: 120,
    });
  });

  it('extracts chord slices and O(1) karaoke/meter lookups in milliseconds on 816 through-composed measures', () => {
    expect(SYMPHONY_SCORE.events.length).toBeGreaterThan(20000);

    const t0 = performance.now();
    const slices = extractCodeChordSlices(SYMPHONY_SCORE.events, true, null);
    const sliceElapsedMs = performance.now() - t0;
    expect(slices.length).toBeGreaterThan(100);
    // Previously quadratic; now O(N) half-bar bucketed (< 350ms even in CI on 20k+ events)
    expect(sliceElapsedMs).toBeLessThan(350);

    // Warm up WeakMap karaoke index once, then measure 240 lookups across M1..M816
    computeActiveKaraokeTokens(SYMPHONY_SCORE.events, 0, true);
    const kStart = performance.now();
    for (let i = 0; i < 240; i++) {
      const beat = (i * 13) % 3200;
      computeActiveKaraokeTokens(SYMPHONY_SCORE.events, beat, true);
    }
    const avgKaraokeMs = (performance.now() - kStart) / 240;
    expect(avgKaraokeMs).toBeLessThan(0.5);

    // Verify O(1) bucketed track meter lookup at M701..M710
    const engine = new StudioAudioEngine();
    const mStart = performance.now();
    for (let i = 0; i < 120; i++) {
      engine.getTrackMeterLevels(SYMPHONY_SCORE, 2800 + i * 0.25);
    }
    const avgMeterMs = (performance.now() - mStart) / 120;
    expect(avgMeterMs).toBeLessThan(0.5);
  });

  it('virtualizes WebGPUCanvas Piano Roll DOM nodes and sustains sub-frame 60-120Hz PlaybackClockBus ticks', () => {
    const { container } = render(
      <WebGPUCanvas
        events={SYMPHONY_SCORE.events}
        isPlaying={true}
        playheadBeat={0}
        rootKey={SYMPHONY_SCORE.meta.key}
        scaleName={SYMPHONY_SCORE.meta.scale}
      />
    );

    // Instead of mounting all 20,000+ symphony notes simultaneously, horizontal windowing mounts only ~20 bars
    const renderedNoteNodes = container.querySelectorAll('[data-testid^="piano-roll-note-"]');
    expect(renderedNoteNodes.length).toBeGreaterThan(0);
    expect(renderedNoteNodes.length).toBeLessThan(Math.min(1800, SYMPHONY_SCORE.events.length * 0.25));

    // SVG width is capped to the horizontal window rather than 200,000px+
    const mainSvg = screen.getByLabelText('Tenuto Piano Roll');
    const svgWidth = Number(mainSvg.getAttribute('width'));
    expect(svgWidth).toBeLessThan(10000);

    // Simulate 120 consecutive 60-120fps frames sweeping within an active phrase and leaping to M751
    const frameStart = performance.now();
    act(() => {
      for (let f = 0; f < 120; f++) {
        playbackClockBus.publish({
          isPlaying: true,
          currentQuarterBeat: 4 + f * (1 / 30),
          totalQuarterBeats: 3264,
          currentTimeSec: f / 60,
          totalDurationSec: 1860,
          currentTempoBpm: 92,
        });
      }
    });
    const avgFrameMs = (performance.now() - frameStart) / 120;
    expect(avgFrameMs).toBeLessThan(4.0);

    // Jump to Measure 751 (quarterBeat = 3000) and verify window shifts smoothly
    act(() => {
      playbackClockBus.publish({
        isPlaying: true,
        currentQuarterBeat: 3000,
        totalQuarterBeats: 3264,
        currentTimeSec: 1620,
        totalDurationSec: 1860,
        currentTempoBpm: 110,
      });
    });

    const lateRenderedNotes = container.querySelectorAll('[data-testid^="piano-roll-note-"]');
    expect(lateRenderedNotes.length).toBeLessThan(1800);
  });

  it('virtualizes TabChordFlowView 15-instrument staves and drives 60-120Hz imperative playhead updates', () => {
    render(
      <TabChordFlowView
        score={SYMPHONY_SCORE}
        events={SYMPHONY_SCORE.events}
        isPlaying={true}
        playheadBeat={0}
        rootKey={SYMPHONY_SCORE.meta.key}
      />
    );

    const vln1Staff = screen.getByTestId('tab-staff-vln1');
    expect(Number(vln1Staff.getAttribute('width'))).toBeLessThan(8000);

    const frameStart = performance.now();
    act(() => {
      for (let f = 0; f < 120; f++) {
        playbackClockBus.publish({
          isPlaying: true,
          currentQuarterBeat: 8 + f * (1 / 30),
          totalQuarterBeats: 3264,
          currentTimeSec: f / 60,
          totalDurationSec: 1860,
          currentTempoBpm: 92,
        });
      }
    });
    const avgTabFrameMs = (performance.now() - frameStart) / 120;
    expect(avgTabFrameMs).toBeLessThan(5.0);
  });

  it('virtualizes ArrangementView 816-measure ruler & lanes and moves playhead imperatively', () => {
    render(
      <ArrangementView
        score={SYMPHONY_SCORE}
        isPlaying={true}
        playheadBeat={0}
      />
    );

    // Ruler renders ~24 windowed measure seek buttons instead of all 816 measures
    const rulerSeekButtons = screen.getAllByRole('button', { name: /^Seek to Measure \d+$/i });
    expect(rulerSeekButtons.length).toBeLessThanOrEqual(30);

    const playhead = screen.getByTestId('arrangement-playhead');
    act(() => {
      playbackClockBus.publish({
        isPlaying: true,
        currentQuarterBeat: 2000, // Measure 501
        totalQuarterBeats: 3264,
        currentTimeSec: 980,
        totalDurationSec: 1860,
        currentTempoBpm: 108,
      });
    });

    expect(playhead.style.left).toBe(`${220 + (2000 / 4) * 128}px`);
    expect(screen.getByRole('button', { name: 'Seek to Measure 501' })).toBeInTheDocument();
  });
});
