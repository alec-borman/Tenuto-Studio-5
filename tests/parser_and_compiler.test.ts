import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DocumentParser } from '../src/parser/DocumentParser';
import { ASTSerializer } from '../src/parser/ASTSerializer';
import { IncrementalCompiler } from '../src/parser/IncrementalCompiler';
import { PitchEngine, isMidiInScale } from '../src/parser/PitchEngine';
import { TemporalEngine } from '../src/parser/TemporalEngine';
import { TopologicalMutator } from '../src/mutator/TopologicalMutator';
import { MidiTransformAndGeneratorEngine } from '../src/mutator/MidiTransformAndGeneratorEngine';
import { DubstepPcfgEngine, foldMidiToClubSubBand } from '../src/audio/dubstep/DubstepPcfgEngine';
import { PRESET_SCORES } from '../src/presets/presetScores';

describe('Parser, Compiler, Mutator & Generators', () => {
  it('parses pitches, scales, and rational durations accurately', () => {
    const pe = new PitchEngine();
    const te = new TemporalEngine();
    expect(pe.parsePitch('a4').midi).toBe(69);
    expect(pe.parsePitch('c4').midi).toBe(60);
    expect(isMidiInScale(60, 'C', 'major')).toBe(true);
    expect(isMidiInScale(61, 'C', 'major')).toBe(false);
    expect(te.parseDuration(':4')).toMatchObject({ numerator: 1, denominator: 4 });
    expect(te.parseDuration(':4.')).toMatchObject({ numerator: 3, denominator: 8 });
  });

  it('compiles all built-in presets with zero errors', () => {
    const parser = new DocumentParser();
    expect(PRESET_SCORES.length).toBeGreaterThanOrEqual(10);
    for (const preset of PRESET_SCORES) {
      const score = parser.compile(preset.code);
      expect(score.defs.length, preset.id).toBeGreaterThan(0);
      expect(score.events.length, preset.id).toBeGreaterThan(0);
    }
  });

  it('lifts the 2nd-lowest inner chord tone up +12st for .open_voice without muddying the bass', () => {
    const parser = new DocumentParser();
    const score = parser.compile(`tenuto "5.0" {
      meta @{ title: "Open Voice Test", tempo: 100, time: "4/4" }
      def pad "Pad" style=synth patch="warm_pad"
      measure 1 { pad: [c3 e3 g3 b3]:1.open_voice | }
    }`);
    const midis = score.events.map((e) => e.pitch.midi).sort((a, b) => a - b);
    expect(midis[0]).toBe(48); // C3 stays lowest root
    expect(midis).toContain(64); // E3 lifted +12st -> E4
  });

  it('compiles the published 1,042-measure Symphony No. 1 verbatim', () => {
    const symPath = path.resolve(process.cwd(), 'published/symphony-no-1-in-d-minor.txt');
    expect(fs.existsSync(symPath)).toBe(true);
    const raw = fs.readFileSync(symPath, 'utf8');
    const compiler = new IncrementalCompiler(new ASTSerializer());
    const score = compiler.compileDocument(raw);
    expect(score.defs.length).toBeGreaterThanOrEqual(16);
    expect(score.events.length).toBeGreaterThan(5000);
  });

  it('supports surgical AST mutation, MIDI transforms, and Dubstep PCFG generation', () => {
    const mutator = new TopologicalMutator();
    expect(mutator.transposePitch('c4:4.mf', 2)).toBe('d4:4.mf');
    const base = PRESET_SCORES[0].code;
    const withTempo = mutator.updateMetaProperty(base, 'tempo', 128);
    expect(withTempo).toContain('tempo: 128');
    const withVol = mutator.applyMutation(base, { type: 'UPDATE_VOLUME', trackId: 'lead', value: 0.75 });
    expect(withVol).toContain('volume=0.75');

    const transformed = MidiTransformAndGeneratorEngine.applyTransformToSource(base, 'connect_legato');
    expect(transformed).toContain('.legato');
    const dub = DubstepPcfgEngine.generateRoleMeasureLine('brostep', 'growl', 'call_a', 'F', 'minor');
    expect(dub.length).toBeGreaterThan(8);
    expect(foldMidiToClubSubBand(60)).toBeGreaterThanOrEqual(28);
    expect(foldMidiToClubSubBand(60)).toBeLessThanOrEqual(43);
  });
});
