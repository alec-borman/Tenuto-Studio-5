import { describe, it, expect, beforeEach } from 'vitest';
import { PolyphonicEngine } from '../src/parser/PolyphonicEngine';
import { ASTSerializer } from '../src/parser/ASTSerializer';

describe('TDB-535: Generative Ergonomics & Polyphonic Auto-Padding', () => {
  let engine: PolyphonicEngine;
  let serializer: ASTSerializer;

  beforeEach(() => {
    serializer = new ASTSerializer();
    engine = new PolyphonicEngine(serializer);
  });

  it('MUST auto-pad shorter voices with terminal rests to prevent E3002 crashes', () => {
    const voices = [
      ['c4:4', 'd:4', 'e:2'], // Total Duration: 1
      ['c3:2']                // Total Duration: 1/2 (Missing 1/2)
    ];

    const result = engine.parseVoices(voices, { strict: true, autoPadVoices: true });

    expect(result.voices.length).toBe(2);

    expect((result.voices as any).totalDuration).toBe(1);
    expect(result.voices[1].totalDuration).toBe(1);

    const paddedVoice = result.voices[1].events;
    expect(paddedVoice.length).toBe(2); // Originally 1 event, now 2
    
    const injectedRest = paddedVoice[1];
    expect(injectedRest.duration.numerator).toBe(1);
    expect(injectedRest.duration.denominator).toBe(2);
  });
});
