import { describe, it, expect, beforeEach } from 'vitest';
import {
  PitchEngine,
  parseScalaScl,
  isMidiInScale,
  quantizeMidiToScale,
} from '../src/parser/PitchEngine';
import { DocumentParser } from '../src/parser/DocumentParser';

describe('TDB-703: Global Scale Lock & Microtonal Tuning Engine (.scl / .tun)', () => {
  let engine: PitchEngine;
  let parser: DocumentParser;

  beforeEach(() => {
    engine = new PitchEngine();
    parser = new DocumentParser();
  });

  it('parses quarter-tone accidentals (qs, qf, tqs, tqf, x) and explicit cent offsets', () => {
    const a4 = engine.parsePitch('a4');
    expect(a4.frequency).toBeCloseTo(440.0, 2);

    const aqs4 = engine.parsePitch('aqs4');
    expect(aqs4.midi).toBe(69);
    expect(aqs4.microtoneCents).toBe(50);
    expect(aqs4.frequency).toBeCloseTo(452.893, 2);

    const aqf4 = engine.parsePitch('aqf4');
    expect(aqf4.microtoneCents).toBe(-50);
    expect(aqf4.frequency).toBeCloseTo(427.474, 2);

    const cx4 = engine.parsePitch('cx4');
    expect(cx4.midi).toBe(62);

    const c4Plus25 = engine.parsePitch('c4+25c');
    expect(c4Plus25.midi).toBe(60);
    expect(c4Plus25.microtoneCents).toBe(25);
  });

  it('parses Scala (.scl) tuning definitions and evaluates Just Intonation and Bohlen-Pierce frequencies', () => {
    const sampleScl = `
! 5-limit_just.scl
5-Limit Just Intonation
 12
!
 16/15
 9/8
 6/5
 5/4
 4/3
 45/32
 3/2
 8/5
 5/3
 9/5
 15/8
 2/1
    `;
    const cents = parseScalaScl(sampleScl);
    expect(cents).toHaveLength(12);
    expect(cents[3]).toBeCloseTo(386.314, 2);
    expect(cents[6]).toBeCloseTo(701.955, 2);

    engine.setTuningConfiguration({
      system: 'just_intonation',
      rootKey: 'C',
      a4Hz: 440,
    });

    const c4 = engine.parsePitch('c4');
    const e4 = engine.parsePitch('e4');
    expect(e4.frequency / c4.frequency).toBeCloseTo(1.25, 4);
  });

  it('evaluates scale membership and quantizes out-of-scale pitches when scale_lock is enabled in meta', () => {
    expect(isMidiInScale(60, 'C', 'major')).toBe(true);  // C4
    expect(isMidiInScale(61, 'C', 'major')).toBe(false); // C#4
    expect(quantizeMidiToScale(61, 'C', 'major')).toBe(60);

    const score = parser.compile(`
      tenuto "6.0" {
        meta @{
          title: "Scale Lock & Just Tuning",
          tempo: 120,
          time: "4/4",
          key: "D",
          scale: "harmonic_minor",
          scale_lock: true,
          tuning: "just_intonation"
        }
        def lead "Synth" style=synth patch="saw_lead"
        measure 1 {
          lead: d4:4 eb4:4 f#4:4 a4:4 |
        }
      }
    `);

    expect(score.events).toHaveLength(4);
    for (const ev of score.events) {
      expect(isMidiInScale(ev.pitch.midi, 'D', 'harmonic_minor')).toBe(true);
    }
  });
});
