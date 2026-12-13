// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Transport from '../src/components/Transport';
import Mixer, { midiVolumeToDbString } from '../src/components/Mixer';
import {
  detectChordSymbol,
  computeGuitarVoicing,
  allocateNotesToTabStrings,
} from '../src/components/TabChordFlowView';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: any) => (
    <textarea data-testid="monaco-mock" value={value} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));

import SplitWorkspace from '../src/components/SplitWorkspace';

describe('Studio Workspace, Transport, Mixer & Tab/Chord Flow UI', () => {
  it('renders Transport with Audio Tier badge and omits removed buttons (Pre-Download, Capture, Tap, Click)', () => {
    const onTogglePlay = vi.fn();
    render(
      <Transport
        isPlaying={false}
        onTogglePlay={onTogglePlay}
        onExportWav={vi.fn()}
        audioTierStatus="tier1_sf3"
      />
    );
    expect(screen.getByTestId('audio-tier-badge').textContent).toBe('Tier 1: SF3');
    expect(screen.getByRole('button', { name: /Export WAV/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Pre-Download/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Capture/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tap/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Click/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Play/i }));
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it('switches studio main views and bottom docks inside SplitWorkspace', () => {
    render(<SplitWorkspace />);
    expect(screen.getAllByText(/Piano Roll/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Switch to Tab \/ Chord Flow View/i }));
    expect(screen.getByText(/TAB & VOICE-LEADING CHORD FLOW/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Switch to Arrangement View/i }));
    expect(screen.getByText(/Arrangement \(/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Switch to Session View/i }));
    expect(screen.getByText(/Session Clip Matrix/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Toggle Devices Dock/i }));
    expect(screen.getByLabelText(/Audio Engine Tier/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Toggle Inspector Dock/i }));
    expect(screen.getByText(/Score Title/i)).toBeTruthy();
  });

  it('renders Mixer strips and formats dB values accurately', () => {
    const onMute = vi.fn();
    render(
      <Mixer
        astState={{ tracks: [{ id: 'vln', name: 'Violins', volume: 1, pan: 0, fx: [] }], meta: { sidechain: null } }}
        onUpdateAST={vi.fn()}
        onToggleMute={onMute}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mute vln' }));
    expect(onMute).toHaveBeenCalledWith('vln');
    expect(midiVolumeToDbString(1)).toBe('+0.0 dB');
    expect(midiVolumeToDbString(0)).toBe('-∞ dB');
  });

  it('detects chords and computes 6-string guitar voicings', () => {
    expect(detectChordSymbol([60, 64, 67]).symbol).toBe('C');
    expect(detectChordSymbol([57, 60, 64]).symbol).toBe('Am');
    const voicing = computeGuitarVoicing([40, 47, 52, 55, 59, 64]);
    expect(voicing.strings.length).toBe(6);
    expect(allocateNotesToTabStrings([60, 64, 67]).length).toBe(3);
  });
});
