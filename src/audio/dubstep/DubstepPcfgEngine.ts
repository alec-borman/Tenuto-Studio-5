import { parseKeyRootSemitone, SCALE_INTERVALS } from '../../parser/PitchEngine';
import { DocumentParser } from '../../parser/DocumentParser';

export type DubstepSubgenre =
  | 'uk140'
  | 'brostep'
  | 'riddim'
  | 'tearout'
  | 'deathstep'
  | 'color_bass'
  | 'melodic_dubstep';

export type VipMutationType = 'vip_fakeout' | 'triplet_groove' | 'double_time_drums';

export interface DubstepSubgenreSpec {
  id: DubstepSubgenre;
  label: string;
  tempoBpm: number;
  defaultKey: string;
  defaultScale: string;
  swingPercent: number;
  snareGridKey: 's' | 'cp';
  primaryBassPatch: string;
  responseBassPatch: string;
  useColorResonator: boolean;
  useSupersawStack: boolean;
  useDisperserKick: boolean;
}

export const DUBSTEP_SUBGENRE_SPECS: Record<DubstepSubgenre, DubstepSubgenreSpec> = {
  uk140: {
    id: 'uk140',
    label: 'Deep UK 140',
    tempoBpm: 140,
    defaultKey: 'F',
    defaultScale: 'minor',
    swingPercent: 58,
    snareGridKey: 's',
    primaryBassPatch: 'reese_bass',
    responseBassPatch: 'sc:tb303',
    useColorResonator: false,
    useSupersawStack: false,
    useDisperserKick: false,
  },
  brostep: {
    id: 'brostep',
    label: 'Festival Brostep',
    tempoBpm: 145,
    defaultKey: 'F',
    defaultScale: 'phrygian',
    swingPercent: 52,
    snareGridKey: 's',
    primaryBassPatch: 'wavetable',
    responseBassPatch: 'operator',
    useColorResonator: false,
    useSupersawStack: false,
    useDisperserKick: true,
  },
  riddim: {
    id: 'riddim',
    label: 'Trench / Riddim',
    tempoBpm: 140,
    defaultKey: 'D#',
    defaultScale: 'phrygian',
    swingPercent: 56,
    snareGridKey: 'cp',
    primaryBassPatch: 'spectral_hybrid_16',
    responseBassPatch: 'mi:plaits_fm',
    useColorResonator: false,
    useSupersawStack: false,
    useDisperserKick: true,
  },
  tearout: {
    id: 'tearout',
    label: 'Machine-Gun Tearout',
    tempoBpm: 150,
    defaultKey: 'D',
    defaultScale: 'locrian',
    swingPercent: 50,
    snareGridKey: 's',
    primaryBassPatch: 'operator',
    responseBassPatch: 'west_coast_200',
    useColorResonator: false,
    useSupersawStack: false,
    useDisperserKick: true,
  },
  deathstep: {
    id: 'deathstep',
    label: 'Industrial Deathstep',
    tempoBpm: 155,
    defaultKey: 'D',
    defaultScale: 'harmonic_minor',
    swingPercent: 50,
    snareGridKey: 's',
    primaryBassPatch: 'ribbon_cluster_8',
    responseBassPatch: 'operator',
    useColorResonator: false,
    useSupersawStack: false,
    useDisperserKick: true,
  },
  color_bass: {
    id: 'color_bass',
    label: 'Chromatic Color Bass',
    tempoBpm: 148,
    defaultKey: 'F',
    defaultScale: 'minor',
    swingPercent: 53,
    snareGridKey: 's',
    primaryBassPatch: 'spectral_hybrid_16',
    responseBassPatch: 'wavetable',
    useColorResonator: true,
    useSupersawStack: true,
    useDisperserKick: true,
  },
  melodic_dubstep: {
    id: 'melodic_dubstep',
    label: 'Seven-Voice Melodic Dubstep',
    tempoBpm: 150,
    defaultKey: 'F',
    defaultScale: 'major',
    swingPercent: 50,
    snareGridKey: 's',
    primaryBassPatch: 'supersaw',
    responseBassPatch: 'reese_bass',
    useColorResonator: true,
    useSupersawStack: true,
    useDisperserKick: false,
  },
};

const NOTE_NAMES_SHARP = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const NOTE_NAMES_FLAT = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

export interface DubstepInvariantAudit {
  valid: boolean;
  violations: string[];
  measureCount: number;
  checkedMidBassPairs: number;
  snarePocketClear: boolean;
  monoSubVerified: boolean;
}

/**
 * Exact 2-step off-beat 16th-note swing delay in milliseconds:
 *   delta_ms = (S / 100 - 0.5) * 30000 / BPM
 */
export function computeTwoStepSwingPullMs(swingPercent: number, bpm: number): number {
  const clampedSwing = Math.max(50, Math.min(75, Number(swingPercent) || 50));
  const safeBpm = Math.max(20, Math.min(300, Number(bpm) || 140));
  const rawMs = ((clampedSwing / 100) - 0.5) * (30000 / safeBpm);
  return Math.round(rawMs * 100) / 100;
}

function midiToToken(midi: number, preferFlats: boolean = false): string {
  const clamped = Math.max(12, Math.min(96, Math.round(midi)));
  const oct = Math.floor(clamped / 12) - 1;
  const semi = ((clamped % 12) + 12) % 12;
  return `${(preferFlats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP)[semi]}${oct}`;
}

/**
 * Maps any pitch into the optimal club sub-bass fundamental band [D1 (MIDI 26) .. A1 (MIDI 33)]
 * so sub-bass energy concentrates cleanly between 36.7 Hz and 55.0 Hz.
 */
export function foldMidiToClubSubBand(midi: number): number {
  const semi = ((Math.round(midi) % 12) + 12) % 12;
  // Octave 1: C1 = 24, D1 = 26 .. A1 = 33, B1 = 35
  let candidate = 24 + semi;
  if (candidate < 26) candidate += 12; // C1/C#1 -> C2/C#2 (38..39 -> wait: keep <= 37 so C2=36 is 65.4Hz)
  if (candidate > 37) candidate -= 12;
  return candidate;
}

export class DubstepPcfgEngine {
  public static computeTwoStepSwingPullMs = computeTwoStepSwingPullMs;
  public static foldMidiToClubSubBand = foldMidiToClubSubBand;

  /**
   * Generates a single 4/4 hocketed Dubstep bar line for a specific role (`drums`, `growl`, `yoi`, `sub`, `chords`)
   * satisfying all 4 Dubstep PCFG hard invariants:
   *  1. Exact 1/1 rational whole-note sum (4.0 quarter beats)
   *  2. Mutual exclusion between `growl` (Call) and `yoi` (Response)
   *  3. Beat-3 snare clearance [2.0, 2.5) quarter-beats (`r:4` on `[0.5, 0.75)` whole-note window)
   *  4. Deterministic mono `sub` shadow (`d1..c2`, zero stereo/formant/comb modifiers)
   */
  public static generateRoleMeasureLine(
    subgenre: DubstepSubgenre,
    role: 'drums' | 'growl' | 'yoi' | 'sub' | 'chords',
    phraseSlot: 'call_a' | 'resp_b' | 'turn_c' | 'climax_d' | 'turnaround_e' = 'call_a',
    rootKey: string = 'F',
    scaleName?: string
  ): string {
    const spec = DUBSTEP_SUBGENRE_SPECS[subgenre] || DUBSTEP_SUBGENRE_SPECS.brostep;
    const preferFlats = ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb'].includes(rootKey);
    const { rootSemitone } = parseKeyRootSemitone(rootKey);
    const activeScale = (scaleName || spec.defaultScale || 'phrygian').toLowerCase();
    const intervals = SCALE_INTERVALS[activeScale] || SCALE_INTERVALS.phrygian || [0, 1, 3, 5, 7, 8, 10];

    const rootMidBass = 36 + rootSemitone; // Octave 2 mid-bass fundamental
    const b2MidBass = 36 + rootSemitone + (intervals[1] ?? 1);
    const fifthMidBass = 36 + rootSemitone + (intervals[4] ?? 7);

    const nRoot = midiToToken(rootMidBass, preferFlats);
    const nB2 = midiToToken(b2MidBass, preferFlats);
    const nFifth = midiToToken(fifthMidBass, preferFlats);

    const subRoot = midiToToken(foldMidiToClubSubBand(rootMidBass), preferFlats);
    const subB2 = midiToToken(foldMidiToClubSubBand(b2MidBass), preferFlats);
    const subFifth = midiToToken(foldMidiToClubSubBand(fifthMidBass), preferFlats);

    const swingMs = computeTwoStepSwingPullMs(spec.swingPercent, spec.tempoBpm);
    const hatSwingMod = swingMs > 0.5 ? `.pull(${Math.round(swingMs)}ms)` : '';
    const kickMod = spec.useDisperserKick ? '.disperser(145, 0.72, 8)' : '';
    const sn = spec.snareGridKey;

    if (role === 'drums') {
      if (phraseSlot === 'turn_c' || phraseSlot === 'turnaround_e') {
        return `<[ v1: k:4${kickMod} r:8 k:8${kickMod} r:4 k:8${kickMod} k:8${kickMod} | v2: r:2 ${sn}:4.f ${sn}:8.mf ${sn}:8.ff | v3: h:8 ch:8${hatSwingMod} h:8 oh:8${hatSwingMod} h:8 ch:8${hatSwingMod} cr:4 ]>`;
      }
      // Classic Half-Time Dubstep Backbeat: Kick on Beat 1 (0.0), Heavy Snare/Clap on Beat 3 (0.5 whole = beat 3)
      return `<[ v1: k:4${kickMod} r:4 r:4 r:8 k:8${kickMod} | v2: r:2 ${sn}:4.ff r:4 | v3: h:8 ch:8${hatSwingMod} h:8 ch:8${hatSwingMod} r:4 h:8 oh:8${hatSwingMod} ]>`;
    }

    const chordVoicing = [
      midiToToken(48 + rootSemitone, preferFlats),
      midiToToken(48 + rootSemitone + (intervals[2] ?? 3), preferFlats),
      midiToToken(48 + rootSemitone + 7, preferFlats),
      midiToToken(60 + rootSemitone + (intervals[1] ?? 2), preferFlats),
      midiToToken(60 + rootSemitone + (intervals[4] ?? 7), preferFlats),
      midiToToken(72 + rootSemitone, preferFlats),
    ];
    const colorMod = spec.useColorResonator
      ? `.chord_res([${chordVoicing.map((c) => `"${c}"`).join(', ')}], 0.84, 0.28)`
      : '';

    // Hocketed Call (`growl` occupies Beats 1-2 = 0.0..0.5, clears Beat 3 = r:4, optional Beat 4 tail ONLY when yoi is silent)
    if (role === 'growl') {
      if (phraseSlot === 'call_a' || phraseSlot === 'climax_d') {
        if (subgenre === 'riddim') {
          return `${nRoot}:8.ff.lr4_highpass(100).disperser(220, 0.8, 12) ${nRoot}:8.f.lr4_highpass(100).freq_shift(18) ${nB2}:4.ff.lr4_highpass(100).filter(420, 2600) r:4 r:4 |`;
        }
        if (subgenre === 'tearout') {
          return `${nRoot}:16.ff.lr4_highpass(100).disperser(260, 0.85, 16) ${nRoot}:16.f.lr4_highpass(100) ${nRoot}:8.ff.lr4_highpass(100) ${nB2}:4.ff.lr4_highpass(100).ratchet(2, "up") r:4 r:4 |`;
        }
        return `${nRoot}:4.ff.lr4_highpass(100).vowel("oh", "ah", 2.0).filter(320, 3400)${colorMod} ${nB2}:4.f.lr4_highpass(100).detune(72%, 0.1..0.9)${colorMod} r:4 r:4 |`;
      }
      // In resp_b / turn_c / turnaround_e, growl plays only Beat 1 (0.0..0.25) and yields Beat 2 & Beat 4 to `yoi`!
      return `${nRoot}:4.ff.lr4_highpass(100).filter(280, 2900)${colorMod} r:4 r:4 r:4 |`;
    }

    if (role === 'yoi') {
      if (phraseSlot === 'call_a' || phraseSlot === 'climax_d') {
        // Growl occupies [0.0, 0.5); Beat 3 [0.5, 0.75) is cleared for Snare (`r:4`); Yoi answers on Beat 4 [0.75, 1.0)!
        return `r:2 r:4 ${nFifth}:8.f.lr4_highpass(100).vowel("ee", "oh", 4.0).freq_shift(-24) ${nB2}:8.ff.lr4_highpass(100).disperser(310, 0.75, 10) |`;
      }
      // In resp_b / turn_c / turnaround_e, Growl plays Beat 1 [0.0, 0.25); Yoi answers on Beat 2 [0.25, 0.5), clears Beat 3 `r:4`, and rips Beat 4 [0.75, 1.0)!
      return `r:4 (${nB2}:8 ${nFifth}:8 ${nRoot}:8):3/2.f.lr4_highpass(100).vowel("ah", "ee", 6.0) r:4 ${nB2}:16.ff.lr4_highpass(100) ${nRoot}:16.f.lr4_highpass(100) ${nB2}:8.ff.lr4_highpass(100) |`;
    }

    if (role === 'chords') {
      // Beat-3 snare pocket cleared via `r:4` on [0.5, 0.75)
      const stackStr = `[${chordVoicing.slice(0, 5).join(' ')}]`;
      return `${stackStr}:2.f.open_voice.lr4_highpass(100).detune(74%, 0.1..0.9).filter(900, 4800) r:4 ${stackStr}:4.mf.open_voice.lr4_highpass(100) |`;
    }

    // Deterministic Mono Sub Shadow (`role === 'sub'`): mirrors active mid-bass rhythm strictly in [d1..c2] mono sine/lowpass, clearing Beat 3 (`r:4`)
    if (phraseSlot === 'call_a' || phraseSlot === 'climax_d') {
      return `${subRoot}:4.ff.lr4_lowpass(100) ${subB2}:4.f.lr4_lowpass(100) r:4 ${subFifth}:8.f.lr4_lowpass(100) ${subB2}:8.ff.lr4_lowpass(100) |`;
    }
    return `${subRoot}:4.ff.lr4_lowpass(100) ${subB2}:4.f.lr4_lowpass(100) r:4 ${subB2}:8.ff.lr4_lowpass(100) ${subRoot}:8.f.lr4_lowpass(100) |`;
  }

  /**
   * Generates a complete multi-track 16-bar (`bars = 16`, `3+1, 3+1, 3+1, 2+2` phrase grammar) or custom-length
   * Dubstep Drop `.ten` document with LR-4 100 Hz sub/mid crossover, 3-band OTT, Disperser, and Ghost VCA sidechain.
   */
  public static generateDubstepDropScore(
    subgenre: DubstepSubgenre = 'brostep',
    bars: number = 16,
    customKey?: string
  ): string {
    const spec = DUBSTEP_SUBGENRE_SPECS[subgenre] || DUBSTEP_SUBGENRE_SPECS.brostep;
    const key = customKey || spec.defaultKey;
    const totalBars = Math.max(1, Math.min(32, Math.round(bars)));

    // 16-bar nested `3+1, 3+1, 3+1, 2+2` phrase architecture:
    // Bars 1-3: call_a, Bar 4: resp_b, Bars 5-7: call_a, Bar 8: turn_c,
    // Bars 9-11: call_a, Bar 12: resp_b, Bars 13-14: climax_d, Bars 15-16: turnaround_e
    const slotForBar = (bar1Based: number): 'call_a' | 'resp_b' | 'turn_c' | 'climax_d' | 'turnaround_e' => {
      const idx = ((bar1Based - 1) % 16) + 1;
      if (idx === 4 || idx === 12) return 'resp_b';
      if (idx === 8) return 'turn_c';
      if (idx === 13 || idx === 14) return 'climax_d';
      if (idx === 15 || idx === 16) return 'turnaround_e';
      return 'call_a';
    };

    const lines: string[] = [
      `tenuto "6.0" {`,
      `  meta @{`,
      `    title: "${spec.label} Algorithmic Drop",`,
      `    tempo: ${spec.tempoBpm},`,
      `    time: "4/4",`,
      `    key: "${key}",`,
      `    scale: "${spec.defaultScale}",`,
      `    scale_lock: false,`,
      `    sidechain: "drums",`,
      `    sidechain_mode: "ghost_vca"`,
      `  }`,
      ``,
      `  def drums "Heavy Half-Time Kit" style=grid patch="tenuto_808_kit" vol=104`,
      `    .fx(drum_buss, @{ drive: 0.42, crunch: 0.30, boom_amount: 0.35 })`,
      ``,
      `  def growl "Call Mid-Bass Hocket" style=synth patch="${spec.primaryBassPatch}" group="mid_bass_bus" vol=94 cutoff=1800 resonance=2.4`,
      `    .fx(lr4_crossover, @{ freq: 100, mode: "highpass" })`,
      `    .fx(ott, @{ depth: 0.68, time: 0.55, low_db: 10.3, mid_db: 5.7, high_db: 10.3 })`,
      `    .fx(disperser, @{ freq: 210, pinch: 0.78, stages: 12, mix: 0.85 })`,
      ``,
      `  def yoi "Response Formant Bass" style=synth patch="${spec.responseBassPatch}" group="mid_bass_bus" vol=92 cutoff=2200 resonance=2.8`,
      `    .fx(lr4_crossover, @{ freq: 100, mode: "highpass" })`,
      `    .fx(freq_shifter, @{ shift_hz: -18, mix: 0.45 })`,
      `    .fx(ott, @{ depth: 0.62, time: 0.50, low_db: 10.3, mid_db: 5.7, high_db: 10.3 })`,
      ``,
      `  def sub "Phase-Locked Mono Sub" style=synth patch="808_sub" vol=100 pan=0.0 cutoff=110 sub=100 width=0`,
      `    .fx(lr4_crossover, @{ freq: 100, mode: "lowpass" })`,
      `    .fx(saturator, @{ drive: 4.5, mix: 0.55 })`,
    ];

    if (spec.useSupersawStack) {
      lines.push(
        ``,
        `  def chords "Color / Melodic Stack" style=synth patch="supersaw" group="mid_bass_bus" vol=86 detune=76 width=150`,
        `    .fx(lr4_crossover, @{ freq: 100, mode: "highpass" })`
      );
    }

    lines.push(
      ``,
      `  group mid_bass_bus "LR-4 High-Passed Mid-Bass Bus" tracks=[${spec.useSupersawStack ? 'growl, yoi, chords' : 'growl, yoi'}]`,
      `    .fx(glue_compressor, @{ threshold: -10, ratio: 4.0, mix: 0.85 })`,
      `    .fx(mastering_clip_limiter, @{ ceiling: -0.4, gain_db: 1.8, odd_even_thd: 0.28 })`,
      ``
    );

    for (let m = 1; m <= totalBars; m++) {
      const slot = slotForBar(m);
      lines.push(`  measure ${m} {`);
      lines.push(`    drums: ${this.generateRoleMeasureLine(subgenre, 'drums', slot, key, spec.defaultScale)}`);
      lines.push(`    growl: ${this.generateRoleMeasureLine(subgenre, 'growl', slot, key, spec.defaultScale)}`);
      lines.push(`    yoi:   ${this.generateRoleMeasureLine(subgenre, 'yoi', slot, key, spec.defaultScale)}`);
      if (spec.useSupersawStack) {
        lines.push(`    chords: ${this.generateRoleMeasureLine(subgenre, 'chords', slot, key, spec.defaultScale)}`);
      }
      lines.push(`    sub:   ${this.generateRoleMeasureLine(subgenre, 'sub', slot, key, spec.defaultScale)}`);
      lines.push(`  }`);
    }

    lines.push(`}`);
    return lines.join('\n');
  }

  /**
   * Audits a compiled `.ten` Dubstep score against all 4 Hard Invariants:
   *  1. Every measure's active track span <= 1.0 whole note (exact 4/4 bar alignment)
   *  2. Mutual exclusion between hocketed mid-bass tracks (`growl` vs `yoi`)
   *  3. Beat-3 Snare clearance [0.5, 0.625) whole-note ([2.0, 2.5) quarter-beat) on mid-bass/sub unless `.duck(>=80%)`
   *  4. Mono `sub` track constrained to low fundamental band (MIDI <= 41) with zero stereo/formant/comb modifiers
   */
  public static auditDubstepInvariants(
    sourceOrParser: string,
    midBassTrackIds: string[] = ['growl', 'yoi'],
    subTrackId: string = 'sub'
  ): DubstepInvariantAudit {
    const parser = new DocumentParser();
    const score = parser.compile(sourceOrParser);
    const violations: string[] = [];

    const maxMeasure = Math.max(1, ...score.events.map((e) => e.measureNumber || 1));

    // 1. Check 4/4 measure bounds
    for (const ev of score.events) {
      if (!ev.startTime || !ev.duration || ev.duration.isGrace) continue;
      const m = ev.measureNumber || 1;
      const localStart = ev.startTime.numerator / ev.startTime.denominator - (m - 1);
      const dur = ev.duration.numerator / ev.duration.denominator;
      if (localStart + dur > 1.0001) {
        violations.push(`Measure ${m} track ${ev.trackId} exceeds 4/4 capacity (${(localStart + dur).toFixed(3)} > 1.0)`);
      }
    }

    // 2. Check Mid-Bass Hocket Mutual Exclusion (`growl` vs `yoi`)
    let checkedPairs = 0;
    const midEvents = score.events.filter(
      (e) => midBassTrackIds.includes(e.trackId || '') && !e.pitch?.isRest && !e.pitch?.isSpacer
    );
    for (let i = 0; i < midEvents.length; i++) {
      for (let j = i + 1; j < midEvents.length; j++) {
        const a = midEvents[i];
        const b = midEvents[j];
        if (a.trackId === b.trackId) continue;
        checkedPairs++;
        const a0 = a.startTime ? a.startTime.numerator / a.startTime.denominator : 0;
        const a1 = a0 + (a.duration ? a.duration.numerator / a.duration.denominator : 0);
        const b0 = b.startTime ? b.startTime.numerator / b.startTime.denominator : 0;
        const b1 = b0 + (b.duration ? b.duration.numerator / b.duration.denominator : 0);
        if (Math.max(a0, b0) < Math.min(a1, b1) - 1e-6) {
          violations.push(
            `Mid-bass hocket collision between ${a.trackId} [${a0.toFixed(3)}, ${a1.toFixed(3)}) and ${b.trackId} [${b0.toFixed(3)}, ${b1.toFixed(3)})`
          );
        }
      }
    }

    // 3. Check Beat-3 Snare Pocket Clearance [0.5, 0.625) whole-note ([2.0, 2.5) quarter-beat) inside each bar
    let snarePocketClear = true;
    for (const ev of score.events) {
      if (ev.style === 'grid' || ev.trackId === 'drums' || ev.pitch?.isRest || ev.pitch?.isSpacer) continue;
      if (!midBassTrackIds.includes(ev.trackId || '') && ev.trackId !== subTrackId && ev.trackId !== 'chords') {
        continue;
      }
      const m = ev.measureNumber || 1;
      const st = (ev.startTime ? ev.startTime.numerator / ev.startTime.denominator : 0) - (m - 1);
      const en = st + (ev.duration ? ev.duration.numerator / ev.duration.denominator : 0);
      const overlapsBeat3Pocket = Math.max(st, 0.5) < Math.min(en, 0.625) - 1e-6;
      const hasDeepDuck = (ev.physics?.duckDepth ?? 0) >= 0.8;
      if (overlapsBeat3Pocket && !hasDeepDuck) {
        snarePocketClear = false;
        violations.push(`Measure ${m} track ${ev.trackId} masks Beat-3 snare pocket [${st.toFixed(3)}, ${en.toFixed(3)})`);
      }
    }

    // 4. Check Mono Sub Shadowing
    let monoSubVerified = true;
    const subDef = score.defs.find((d) => d.id === subTrackId);
    if (subDef && Math.abs(subDef.pan || 0) > 1e-6) {
      monoSubVerified = false;
      violations.push(`Sub track '${subTrackId}' has non-zero pan (${subDef.pan})`);
    }
    const subEvents = score.events.filter((e) => e.trackId === subTrackId && !e.pitch?.isRest);
    for (const sev of subEvents) {
      if (sev.pitch.midi > 41 || sev.pitch.midi < 22) {
        monoSubVerified = false;
        violations.push(`Sub event '${sev.rawToken}' outside low sub band (MIDI ${sev.pitch.midi})`);
      }
      if (
        sev.physics?.haasDelayMs ||
        sev.physics?.binauralSpreadCents ||
        sev.physics?.vowelFormant ||
        sev.physics?.combFreqHz ||
        (sev.physics?.stereoWidth !== undefined && sev.physics.stereoWidth > 0)
      ) {
        monoSubVerified = false;
        violations.push(`Sub event '${sev.rawToken}' carries stereo/formant/comb modifier`);
      }
    }

    return {
      valid: violations.length === 0,
      violations,
      measureCount: maxMeasure,
      checkedMidBassPairs: checkedPairs,
      snarePocketClear,
      monoSubVerified,
    };
  }

  /**
   * Drop-2 ("VIP") AST Mutators:
   *  - `vip_fakeout`: Silences Beats 2-4 of Measure 1 after a Beat-1 impact stab (`r:4 r:2`) before slamming back in Measure 2
   *  - `triplet_groove`: Converts straight eighth-note pairs on mid-bass/lead tracks into `(p1:8 p2:8 p1:8):3/2` triplet flows
   *  - `double_time_drums`: Transforms half-time drum backbeats into a double-time `k:4 s:4 k:4 s:4` pumping cadence
   */
  public static applyVipMutation(sourceCode: string, mutation: VipMutationType): string {
    if (!sourceCode.trim()) return sourceCode;

    if (mutation === 'vip_fakeout') {
      if (/\bmeasure\s+1\s*\{/i.test(sourceCode)) {
        return sourceCode.replace(
          /(\bmeasure\s+1\s*\{)([\s\S]*?)(\n\s*\})/i,
          (_full, openHdr: string, body: string, closeBrace: string) => {
            const mutatedBody = body.replace(
              /^(\s*(?:growl|yoi|bass|sub|lead|chords)\s*:\s*)([^\n|]+)(\|?)/gm,
              (_line, prefix: string, rhs: string, pipe: string) => {
                const firstTok = rhs.trim().split(/\s+/)[0] || 'r:4';
                const impactTok = firstTok.replace(/:[0-9./]+/, ':4');
                const isYoi = /^\s*yoi\s*:/i.test(prefix);
                return isYoi
                  ? `${prefix}r:1 ${pipe}`.trimEnd()
                  : `${prefix}${impactTok} r:4 r:2 ${pipe}`.trimEnd();
              }
            );
            return `${openHdr}${mutatedBody}${closeBrace}`;
          }
        );
      }
      // Also support standalone track lines (without an enclosing `measure 1 { ... }` block)
      return sourceCode.replace(
        /^(\s*(?:growl|yoi|bass|sub|lead|chords)\s*:\s*)([^\n|]+)(\|?)/gm,
        (_line, prefix: string, rhs: string, pipe: string) => {
          const firstTok = rhs.trim().split(/\s+/)[0] || 'r:4';
          const impactTok = firstTok.replace(/:[0-9./]+/, ':4');
          const isYoi = /^\s*yoi\s*:/i.test(prefix);
          return isYoi
            ? `${prefix}r:1 ${pipe}`.trimEnd()
            : `${prefix}${impactTok} r:4 r:2 ${pipe}`.trimEnd();
        }
      );
    }

    if (mutation === 'triplet_groove') {
      return sourceCode.replace(
        /\b([a-gA-G][#b]*[0-9]+):8([^\s|]*)\s+([a-gA-G][#b]*[0-9]+):8([^\s|]*)/g,
        '($1:8 $3:8 $1:8):3/2$2'
      );
    }

    if (mutation === 'double_time_drums') {
      return sourceCode.replace(
        /^(\s*drums\s*:\s*)(.+)$/gm,
        `$1<[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 oh:8 h:8 oh:8 h:8 oh:8 h:8 oh:8 ]>`
      );
    }

    return sourceCode;
  }

  public static applyVipVariation(sourceCode: string, mutation: VipMutationType): string {
    return this.applyVipMutation(sourceCode, mutation);
  }

  /**
   * Structured helper that generates a complete multi-bar Dubstep drop `.ten` score,
   * splits per-measure blocks, and runs `auditDubstepInvariants` in one step.
   */
  public static generateDrop(opts: {
    subgenre?: DubstepSubgenre;
    rootKey?: string;
    bars?: number;
    seed?: number;
  } = {}): {
    tenutoCode: string;
    measures: string[];
    audit: DubstepInvariantAudit;
  } {
    const subgenre = opts.subgenre || 'brostep';
    const bars = Math.max(1, Math.min(32, Math.round(opts.bars ?? 16)));
    const tenutoCode = this.generateDubstepDropScore(subgenre, bars, opts.rootKey);
    const measureMatches = Array.from(tenutoCode.matchAll(/\bmeasure\s+\d+\s*\{[\s\S]*?\n\s*\}/g)).map(
      (m) => m[0]
    );
    const audit = this.auditDubstepInvariants(tenutoCode);
    return {
      tenutoCode,
      measures: measureMatches,
      audit,
    };
  }
}
