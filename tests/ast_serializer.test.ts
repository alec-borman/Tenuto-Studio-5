import { describe, it, expect, beforeEach } from 'vitest';
import { ASTSerializer } from '../src/parser/ASTSerializer';
import { DocumentParser } from '../src/parser/DocumentParser';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';

describe('TDB-506: Semantic AST Serializer & AtomicEvent IR', () => {
  let serializer: ASTSerializer;

  beforeEach(() => {
    serializer = new ASTSerializer();
  });

  it('serializes a standard token into an AtomicEvent', () => {
    const event = serializer.parseToken('c4:4.');
    
    expect(event.pitch.midi).toBe(60);
    expect(event.pitch.frequency).toBeCloseTo(261.63, 1);
    
    expect(event.duration.numerator).toBe(3);
    expect(event.duration.denominator).toBe(8);
  });

  it('handles implicit octaves with the Sticky State across the serializer', () => {
    const event1 = serializer.parseToken('a4:8');
    expect(event1.pitch.midi).toBe(69);

    const event2 = serializer.parseToken('b:16');
    expect(event2.pitch.midi).toBe(71); // Inherits octave 4
    expect(event2.duration.numerator).toBe(1);
    expect(event2.duration.denominator).toBe(16);
  });

  it('handles atemporal grace notes seamlessly', () => {
    const grace = serializer.parseToken('f#5:grace');
    expect(grace.pitch.midi).toBe(78);
    expect(grace.duration.numerator).toBe(0);
    expect(grace.duration.isGrace).toBe(true);
  });

  it('parses empty-argument .roll() identically to bare .roll and expands timpani rolls in StudioAudioEngine', () => {
    const emptyArgRoll = serializer.parseToken('a2:1.cresc(pp, mf).roll()');
    expect(emptyArgRoll.physics?.isRoll).toBe(true);
    expect(emptyArgRoll.physics?.roll).toBe(8);
    expect(emptyArgRoll.physics?.rollMode).toBe('unmeasured');
    expect(emptyArgRoll.physics?.tremolo).toBe(true);

    const parser = new DocumentParser();
    const score = parser.compile(`tenuto "6.0" {
      meta @{ tempo: 64, time: "4/4" }
      def timp "Timpani" style=standard patch="timpani" vol=96 pan=-18
      measure 1 {
        timp: a2:1.cresc(pp, mf).roll()
      }
    }`);
    const engine = new StudioAudioEngine();
    const timeline = (engine as any).buildScheduledTimeline(score);
    const timpStrokes = timeline.filter((it: any) => it.event.trackId === 'timp');
    // At 64 BPM, 1 whole note = 3.75s -> TimpaniRollEngine should expand into ~40+ alternating strokes
    expect(timpStrokes.length).toBeGreaterThanOrEqual(30);
    expect(timpStrokes[0].timpaniRollStroke?.hand).toBe('R');
    expect(timpStrokes[1].timpaniRollStroke?.hand).toBe('L');
    engine.dispose();
  });
});
