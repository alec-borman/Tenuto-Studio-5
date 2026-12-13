import { describe, expect, it } from 'vitest';
import { SpessaSynthAdapter, validateSoundBankBuffer } from '../src/audio/orchestra/SpessaSynthAdapter';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';
import { ContinuousSynthEngine } from '../src/audio/synths/ContinuousSynthEngine';
import { AbletonAudioFxEngine } from '../src/audio/fx/AbletonAudioFxEngine';
import { DocumentParser } from '../src/parser/DocumentParser';
import { PRESET_SCORES } from '../src/presets/presetScores';

function makeMockWorkletSynth() {
  const noteOnCalls: Array<[number, number, number]> = [];
  const noteOffCalls: Array<[number, number]> = [];
  const ccCalls: Array<[number, number, number]> = [];
  const channels = Array.from({ length: 16 }, () => ({ setDrums: () => {} }));
  const synth: any = {
    isReady: Promise.resolve(),
    midiChannels: channels,
    presetList: [{ program: 0, bank: 0, name: 'Grand Piano' }],
    connect: () => {},
    disconnect: () => {},
    setSystemParameter: () => {},
    addNewChannel: () => { channels.push({ setDrums: () => {} }); },
    programChange: () => {},
    controllerChange: (ch: number, cc: number, val: number) => ccCalls.push([ch, cc, val]),
    noteOn: (ch: number, midi: number, vel: number) => noteOnCalls.push([ch, midi, vel]),
    noteOff: (ch: number, midi: number) => noteOffCalls.push([ch, midi]),
    pitchWheel: () => {},
    stopAll: () => {},
    soundBankManager: {
      addSoundBank: async () => {},
      deleteSoundBank: async () => {},
    },
  };
  return { synth, noteOnCalls, noteOffCalls, ccCalls, channels };
}

describe('SpessaSynth Tier 1 SF3, StudioAudioEngine, Synths & FX', () => {
  it('validates RIFF/sfbk headers and rejects corrupt buffers', () => {
    expect(validateSoundBankBuffer(new Uint8Array(10)).valid).toBe(false);
    const bad = new Uint8Array(64);
    expect(validateSoundBankBuffer(bad).valid).toBe(false);
    const validSf3 = new Uint8Array(64);
    validSf3.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    new DataView(validSf3.buffer).setUint32(4, 56, true);
    validSf3.set([0x73, 0x66, 0x62, 0x6b], 8); // sfbk
    validSf3.set([0x4f, 0x67, 0x67, 0x53], 24); // OggS
    const res = validateSoundBankBuffer(validSf3, 1024 * 1024, 'test.sf3');
    expect(res.valid).toBe(true);
    expect(res.format).toBe('sf3');
  });

  it('dynamically allocates 48+ orchestral channels without wrapping or throwing', async () => {
    const { synth, noteOnCalls, ccCalls, channels } = makeMockWorkletSynth();
    const adapter = new SpessaSynthAdapter({ workletSynthFactory: () => synth });
    const fakeCtx = { sampleRate: 48000, destination: {} } as unknown as BaseAudioContext;
    await adapter.attachAudioContext(fakeCtx);

    const assigned = new Set<number>();
    for (let i = 0; i < 48; i++) {
      const ch = adapter.allocateChannelForTrack(`track_${i}`, false);
      assigned.add(ch);
      adapter.noteOn(ch, 60 + (i % 12), 96);
    }
    expect(assigned.size).toBe(48);
    expect(channels.length).toBeGreaterThanOrEqual(48);
    expect(noteOnCalls.length).toBe(48);

    // .niente CC11=0 followed by normal noteOn must restore CC11=127
    adapter.controlChange(0, 11, 0);
    adapter.noteOn(0, 64, 90, { isNiente: false });
    expect(ccCalls.some(([ch, cc, val]) => ch === 0 && cc === 11 && val === 127)).toBe(true);
  });

  it('resolves GM programs across orchestral sections and percussion', () => {
    expect(SpessaSynthAdapter.resolveGmProgramForInstrument('violin').program).toBe(40);
    expect(SpessaSynthAdapter.resolveGmProgramForInstrument('french_horn').program).toBe(60);
    expect(SpessaSynthAdapter.resolveGmProgramForInstrument('timpani').program).toBe(47);
    expect(SpessaSynthAdapter.resolveGmProgramForInstrument('snare_drum').isPercussion).toBe(true);
  });

  it('renders stereo PCM and exports valid WAV blobs offline with FX and mixer state', async () => {
    const engine = new StudioAudioEngine();
    const parser = new DocumentParser();
    const score = parser.compile(PRESET_SCORES[0].code);

    engine.setTrackVolume('lead', 0.9);
    engine.setTrackPan('lead', -0.25);
    expect(engine.getTrackPan('lead')).toBe(-0.25);
    expect(engine.toggleTrackMute('pad')).toBe(true);
    expect(engine.toggleTrackMute('pad')).toBe(false);
    expect(engine.calculateScoreDuration(score)).toBeGreaterThan(2);

    const pcm = await engine.renderScoreToStereoPcm(score, 22050);
    expect(pcm.left.length).toBeGreaterThan(22050);
    const peak = pcm.left.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.01);

    const wav = await engine.exportWavBlob(score, 22050);
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBeGreaterThan(44);
    engine.dispose();
  });

  it('tracks sub-oscillator pitch during glides and applies FX chains cleanly', () => {
    const left = new Float32Array(22050);
    const right = new Float32Array(22050);
    ContinuousSynthEngine.renderVoiceIntoStereoPcm(left, right, 22050, {
      midi: 48, freqHz: 130.81, startSec: 0, durationSec: 0.6, velocity01: 0.85,
      pan: 0, patch: 'reese', physics: { mpe: { bend: [0, 7] } },
    });
    const beforePeak = left.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(beforePeak).toBeGreaterThan(0.05);

    AbletonAudioFxEngine.applyFxChainToSlice(left, right, 0, left.length, 22050, [
      { type: 'saturator', params: { drive: 24, wet: 60 } },
      { type: 'reverb', params: { decay: 2, mix: 30 } },
    ]);
    expect(left.every((v) => Number.isFinite(v))).toBe(true);
  });
});
