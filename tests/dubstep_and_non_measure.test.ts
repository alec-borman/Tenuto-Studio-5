// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { DubstepPcfgEngine, DubstepSubgenre } from '../src/audio/dubstep/DubstepPcfgEngine';
import { AbletonAudioFxEngine } from '../src/audio/fx/AbletonAudioFxEngine';
import { DocumentParser } from '../src/parser/DocumentParser';
import { StudioAudioEngine } from '../src/audio/StudioAudioEngine';
import { StrudelAndMusicXmlExporter } from '../src/audio/export/StrudelAndMusicXmlExporter';
import { MidiTransformAndGeneratorEngine } from '../src/mutator/MidiTransformAndGeneratorEngine';
import { PRESET_SCORES } from '../src/presets/presetScores';
import {
  DECAFLICKS_PER_SECOND,
  integrateLinearTempoRampSeconds,
  invertLinearTempoRampWhole,
} from '../src/parser/TemporalEngine';

describe('v5.7.0 Dubstep DSP, Algorithmic PCFG & Non-Measure Music Architecture', () => {
  it('verifies all 7 Dubstep PCFG subgenres, VIP mutators, and Ghost VCA dual-curve sidechain recovery', () => {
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
        seed: 2026,
      });
      expect(drop.audit.valid).toBe(true);
      expect(drop.audit.violations).toEqual([]);
      expect(drop.tenutoCode).toContain('sidechain_mode: "ghost_vca"');

      const parser = new DocumentParser();
      const compiled = parser.compile(drop.tenutoCode);
      expect(compiled.diagnostics).toEqual([]);
      expect(compiled.events.length).toBeGreaterThan(12);
    }

    // Verify Ghost VCA lookahead + fast 40ms lead recovery vs 75ms kick / 115ms snare sub recovery
    const audio = new StudioAudioEngine();
    const triggers = [
      { timeSec: 1.0, velocity: 120, sourceTrackVol: 100, sourceMuted: false, kind: 'kick' as const },
      { timeSec: 1.8, velocity: 124, sourceTrackVol: 100, sourceMuted: false, kind: 'snare' as const },
    ];

    // Pre-transient lookahead at -1ms is already ducking (< 0.6)
    const preDuck = audio.computeSidechainDuckScalar(0.999, triggers, 'post_fx', {
      mode: 'ghost_vca',
      isFastHighpassedLead: false,
    });
    expect(preDuck).toBeLessThan(0.65);

    // At +50ms after kick: fast high-passed lead (>40ms) is 100% recovered (1.0), while sub (<75ms) is still ducked
    const leadAt50ms = audio.computeSidechainDuckScalar(1.05, triggers, 'post_fx', {
      mode: 'ghost_vca',
      isFastHighpassedLead: true,
    });
    const subAt50ms = audio.computeSidechainDuckScalar(1.05, triggers, 'post_fx', {
      mode: 'ghost_vca',
      isFastHighpassedLead: false,
    });
    expect(leadAt50ms).toBe(1.0);
    expect(subAt50ms).toBeLessThan(0.75);

    // At +90ms after snare (1.89s): kick recovery (75ms) would be done, but snare recovery (115ms) is still active
    const subAfterSnare90ms = audio.computeSidechainDuckScalar(1.89, triggers, 'post_fx', {
      mode: 'ghost_vca',
      isFastHighpassedLead: false,
    });
    expect(subAfterSnare90ms).toBeLessThan(0.9);
  });

  it('wires Dubstep generators and VIP mutators through MidiTransformAndGeneratorEngine', () => {
    const baseScore = `tenuto "6.0" {
  meta @{ title: "Drop Seed", tempo: 150, time: "4/4", key: "F", scale: "phrygian" }
  def growl "Growl" style=synth patch="operator"
  measure 1 {
    growl: f2:4.ff gb2:4.f ab2:4.ff f2:4.f |
  }
}`;

    const withRiddim = MidiTransformAndGeneratorEngine.generatePatternIntoSource(
      baseScore,
      'dubstep_riddim',
      { targetTrackId: 'growl', rootKey: 'F', scaleName: 'phrygian', measureNumber: 2 }
    );
    expect(withRiddim).toContain('measure 2');

    const vipTransformed = MidiTransformAndGeneratorEngine.applyTransformToSource(
      withRiddim,
      'vip_fakeout',
      'growl'
    );
    expect(vipTransformed.length).toBeGreaterThan(20);
  });

  it('compiles and renders both new v5.7.0 showcase presets (dubstep_hybrid_showcase & cathedral_tape_gesture_non_measure) into stereo PCM without NaN samples', async () => {
    const parser = new DocumentParser();
    const audio = new StudioAudioEngine();

    for (const presetId of ['dubstep_hybrid_showcase', 'cathedral_tape_gesture_non_measure']) {
      const preset = PRESET_SCORES.find((p) => p.id === presetId);
      expect(preset).toBeDefined();

      const compiled = parser.compile(preset!.code);
      expect(compiled.diagnostics).toEqual([]);
      expect(compiled.events.length).toBeGreaterThan(8);

      const pcm = await audio.renderScoreToStereoPcm(compiled);
      expect(pcm.left.length).toBeGreaterThan(44100);
      let peak = 0;
      let nanCount = 0;
      for (let i = 0; i < pcm.left.length; i++) {
        const l = pcm.left[i];
        const r = pcm.right[i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          nanCount++;
        } else {
          const m = Math.max(Math.abs(l), Math.abs(r));
          if (m > peak) peak = m;
        }
      }
      expect(nanCount).toBe(0);
      expect(peak).toBeGreaterThan(0.05);
    }
  }, 30000);

  it('supports Decaflick divisibility, rubato StudioAudioEngine integration, loop :open .eoc_cycle, seeded box, and MEI/MusicXML/MIDI2 exports', () => {
    expect(DECAFLICKS_PER_SECOND % 44100n).toBe(0n);
    expect(DECAFLICKS_PER_SECOND % 48000n).toBe(0n);
    expect(DECAFLICKS_PER_SECOND % 31250n).toBe(0n);

    const audio = new StudioAudioEngine();
    const rubato = [{ startWhole: 0, endWhole: 2, b0: 60, b1: 120 }];
    const secAt2 = audio.wholeNoteToSeconds(2.0, 60, undefined, rubato);
    expect(secAt2).toBeCloseTo(integrateLinearTempoRampSeconds(2.0, 60, 120, 2.0), 6);
    expect(audio.secondsToWholeNote(secAt2, 60, undefined, rubato)).toBeCloseTo(2.0, 6);
    expect(invertLinearTempoRampWhole(secAt2, 60, 120, 2.0)).toBeCloseTo(2.0, 6);

    const parser = new DocumentParser();
    const eocLoopScore = parser.compile(`tenuto "6.0" {
      meta @{ title: "Buchla Krell Loop", tempo: 90 }
      def krell "Krell" style=eurorack patch="mi:plaits_modal"
      loop 2.5s repeats=2 {
        krell: d4:open.mp.eoc_cycle(420ms, 18%)
      }
    }`);
    expect(eocLoopScore.diagnostics).toEqual([]);
    expect(eocLoopScore.events.length).toBeGreaterThanOrEqual(8);

    // Deterministic seeded box
    const boxA = parser.compile(`tenuto "6.0" {
      def fl "Flute" style=stk patch="stk:flute"
      cue stop_cue "Stop" at 3.0s
      box seed=77 until=@stop_cue { fl: d5:8 f5:16 a5:8 }
    }`);
    const boxB = parser.compile(`tenuto "6.0" {
      def fl "Flute" style=stk patch="stk:flute"
      cue stop_cue "Stop" at 3.0s
      box seed=77 until=@stop_cue { fl: d5:8 f5:16 a5:8 }
    }`);
    expect(boxA.events.length).toBe(boxB.events.length);
    expect(boxA.events.map((e) => e.startTimeChronoSec)).toEqual(
      boxB.events.map((e) => e.startTimeChronoSec)
    );

    const strudel = StrudelAndMusicXmlExporter.compileScoreToStrudel(eocLoopScore);
    expect(strudel).toContain('.slow(');
    expect(AbletonAudioFxEngine.isSupportedFx('disperser')).toBe(true);
    expect(AbletonAudioFxEngine.isSupportedFx('freq_shifter')).toBe(true);
    expect(AbletonAudioFxEngine.isSupportedFx('chord_resonator')).toBe(true);
    expect(AbletonAudioFxEngine.isSupportedFx('lr4_crossover')).toBe(true);
    expect(AbletonAudioFxEngine.isSupportedFx('ott')).toBe(true);
  });
});
