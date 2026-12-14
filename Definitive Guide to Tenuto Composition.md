# The Definitive Guide to Music Creation in Tenuto Studio 5 (`.ten`)
### Synthesis Physics, Three-Tier Orchestral Acoustics & Stylistic Blueprints (`v5.8.2`)

> See [`TENUTO_GRAMMAR.md`](./TENUTO_GRAMMAR.md) for the compact syntax and patch tables. This guide focuses on musical sound-design principles, multi-engine modifiers, and nine ready-to-run `.ten` blueprints.

---

## 1. Core Principles of Tenuto Composition

1. **Spectral Inverse Proportionality:** When using harmonically dense patches (7-voice unison, wavefolding `.fold(75%)`, sitar `.jawari(78%)`, or 8-oscillator clusters), spread vertical voicings with `.open_voice`, `.rootless`, or `.plane("quartal")` so low mids stay clear.
2. **Timbral Motion Over Note Density:** Animate sustained notes with `.filter(900, 3800)`, `.detune(75%, 0.2..0.85)`, `.glide(180ms)`, `.timbre([35, 88, 45])`, `.vowel("oh", "ooh", 0.2)`, or `.ratchet(3, "up")`.
3. **Measure & Non-Measure Math:** In `4/4` `measure N { ... }` blocks, each track/voice sums to `4.0` quarter beats (`:1`=4, `:2.`=3, `:2`=2, `:4.`=1.5, `:4`=1, `:8`=0.5, `:16`=0.25). Attach modifiers to dotted durations with a double dot (`a4:2..mp.legato`). For unmetered/chronometric music, use `flow`, `timeline`, `loop`, or `box` + `cue`.

---

## 2. Multi-Engine Styles & Key Modifiers

- **`style=standard` (Three-Tier Hybrid Orchestra):** `seating: "american" | "european"`, `soundfont_tier: "auto"`. Supports `.ppp`..`.fff`, `.fp`, `.sfz`, `.rfz`, `.subp`, `.niente`, `.expr(35, 95)`, `.spicc`, `.sul_pont`, `.sul_tasto`, `.col_legno`, `.con_sord`, `.straight_mute`, `.cup_mute`, `.harmon_mute`, `.stopped`, `.flutter`, `.harmonics`, `.portamento`, `.non_vib`.
- **`style=synth`:** Continuous analog/hybrid (`supersaw`, `reese_bass`, `flutter_pad`, `morph_analog_12`, `vintage_ladder_8`, `hybrid_motor_12`, `binaural_hybrid_20`, `tape_nostalgia_pad`, `ribbon_cluster_8`, `west_coast_200`, `wavetable`, `operator`).
- **`style=scsynth` (`sc:*`):** SuperCollider UGen graphs with `.rlpf(cutoff, res)`, `.dfm1(cutoff, res)`, `.moog_ff(cutoff, res)`, `.klank(mode, decayPct)`.
- **`style=eurorack` (`mi:*`):** Plaits, Rings, Clouds with `.timbre()`, `.harmonics()`, `.morph()`, `.structure()`, `.damping()`, `.position()`.
- **`style=daisy` / `style=stk` (`daisy:*`, `stk:*`):** Waveguides with `.jawari()`, `.breath()`, `.jet()`, `.bow(pressure, pos)`.
- **`style=soundpipe` (`sp:*`):** Classical DSP with `.pdhalf()`, `.gbuzz()`, `.fof("a"|"e"|"i"|"o"|"u")`.
- **`style=grid` / `style=simpler`:** `tenuto_808_kit` (`k`, `s`, `cp`, `rim`, `h`, `ch`, `oh`, `lt`, `mt`, `ht`, `cr`, `rd`), `timpani`, and time-sliced samplers.
- **Pattern Combinators & Inline FX:** `fast N { ... }`, `slow N { ... }`, `rev { ... }`, `.ply(N)`, `.degrade(N%)`, `.disperser(stages, hz, pinch%)`, `.freq_shift(hz, mix%)`, `.chord_res(root, chord, fb%)`, `.lr4_lowpass(100)`, `.lr4_highpass(100)`, `.galactic()`, `.dattorro()`, `.paulstretch()`, `.totape()`, `.fdn_reverb()`.

---

## 3. Nine Ready-to-Run Stylistic Blueprints

### Blueprint 1: Berlin School Dual-Temporality & Step Ratcheting
```tenuto
tenuto "6.0" {
  meta @{ title: "Berlin School Dual Temporality", tempo: 124, time: "4/4", key: "D", scale: "dorian" }
  return bbd_echo "Bucket-Brigade Delay"
    .fx(echo, @{ time: 0.362, feedback: 0.52, mix: 1.0 })
    .fx(chorus, @{ rate: 0.35, amount: 0.4, mix: 0.45 })
  def seq   "Step Sequencer" style=synth patch="pluck_lead" cutoff=2800 resonance=2.2 sends=@{ bbd_echo: 0.65 }
  def choir "Macro Choir"    style=synth patch="flutter_pad" detune=48 cutoff=2400 sends=@{ bbd_echo: 0.45 }
    .fx(true_stereo_hall_reverb, @{ decay: 5.2, predelay: 28, mix: 0.55 })

  measure 1 {
    seq:   d2:16 a2:16 d3:16 d3:16.ratchet(2, "flat") f2:16 c3:16 d3:16 a2:16.ratchet(3, "up") g2:16 d3:16 f3:16 e3:16 d2:16 a2:16 c3:16 a2:16 |
    choir: [d3 a3 f4 g4]:1.p.cresc.open_voice.filter(900, 3200).glide(240ms) |
  }
  measure 2 {
    seq:   d3:4.mp.dim r:4 r:2 |
    choir: [c3 g3 e4 a4]:1.f.dim.open_voice.filter(3200, 1100) |
  }
}
```

### Blueprint 2: Detroit Techno / Deep House Parallel Chord Planing
```tenuto
tenuto "6.0" {
  meta @{ title: "Parallel Minor-9th Chord Planing", tempo: 122, time: "4/4", key: "C", scale_lock: false, sidechain: "drums" }
  def plan  "Planing Chord" style=synth patch="morph_analog_12" cutoff=2600 detune=55 width=145
    .fx(dual_bus_silk_sum, @{ silk: "red", texture: 0.55 })
    .fx(echo, @{ time: 0.368, feedback: 0.42, mix: 0.32 })
  def sub   "Pedal Sub"     style=synth patch="reese_bass" cutoff=210 sub=90
  def drums "House Kit"     style=grid  patch="tenuto_808_kit"

  measure 1 {
    plan:  b3:2.mp.plane("m9").rootless.filter(1200, 3400).glide(180ms) d4:2.mf.plane("m9").rootless.filter(1400, 3800).glide(180ms) |
    sub:   c1:2.f.legato.filter(150, 210) c2:2.mf.legato.filter(160, 220) |
    drums: <[ v1: k:4 k:4 k:4 k:4 | v2: r:4 cp:4 r:4 cp:4 | v3: r:8 oh:8 r:8 oh:8 r:8 oh:8 r:8 oh:8 ]>
  }
  measure 2 {
    plan:  e4:2.f.plane("m9").rootless.filter(1600, 4200).glide(180ms) f#4:2.f.plane("m9").rootless.neg_harm.filter(2800, 1400) |
    sub:   c1:1.f.legato.filter(170, 190) |
    drums: <[ v1: k:4 k:4 k:4 k:4 | v2: r:4 cp:4 r:4 cp:4 | v3: r:8 oh:8 r:8 oh:8 r:8 oh:8 h:16.ratchet(2, "up") oh:16 ]>
  }
}
```

### Blueprint 3: Hauntology & Tape Degradation
```tenuto
tenuto "6.0" {
  meta @{ title: "Lost Futures", tempo: 68, time: "4/4", key: "F", scale: "dorian", master_tune: -24 }
  def pad  "Tape Pad"   style=synth patch="tape_nostalgia_pad" vol=86 cutoff=900 sub=20
    .fx(tape_degrade, @{ wow_hz: 0.38, wow_depth_ms: 2.1, flutter_hz: 9.2, high_cut: 4800, drive: 0.34, mix: 1.0 })
  def lead "Vowel Lead" style=synth patch="tape_nostalgia_pad" vol=88 cutoff=1600
    .fx(chorus, @{ rate: 0.8, amount: 0.35, mix: 0.45 })
    .fx(reverb, @{ decay: 2.0, predelay: 20, mix: 0.40 })

  measure 1 {
    pad:  [f2 c3 ab3 eb4]:1.p.open_voice.warp_wave("bend", 30%).detune(18%, 0.15..0.90).filter(780, 1050).wow_flutter(5.2, 0.38, 2.6, 9.2).glide(280ms) |
    lead: r:4 c5:2.mp.legato.vowel("oh", "ooh", 0.2).wow_flutter(4.8, 0.42, 2.2, 8.8).glide(220ms) ab4:4.p.legato.vowel("ooh", "oh", 0.2) |
  }
}
```

### Blueprint 4: Ribbon Clusters, West Coast EOC & 3D MPE
```tenuto
tenuto "6.0" {
  meta @{ title: "Ribbon Dread & 3D MPE Gesture", tempo: 74, time: "4/4", key: "D", scale: "minor" }
  def pno   "Felt Piano"    style=standard patch="salamander_grand" vol=84 .fx(true_stereo_hall_reverb, @{ decay: 3.4, predelay: 20, mix: 0.38 })
  def mpe   "3D MPE Lead"   style=synth    patch="morph_analog_12"  vol=88 cutoff=2800
  def swarm "Ribbon Drone"  style=synth    patch="ribbon_cluster_8" vol=78 cutoff=2200
  def krell "West Coast"    style=synth    patch="west_coast_200"   vol=80

  measure 1 {
    pno:   [d3 a3 f4]:2.p.ped [a2 e3 c#4]:2.p.ped |
    mpe:   [d4 a4 c5 f5]:1.mp.squeeze(92%).bend_voice(1, 50c, 0.20..0.80).tri_fold(45%).glide(220ms) |
    swarm: d1:1.p.cresc.swarm([0.15, 3.2, 0.35]).filter(400, 1900) |
    krell: a4:1.mp.eoc_cycle(5).fold(72%).lpg("both", 380ms) |
  }
}
```

### Blueprint 5: Outrun / Synthwave
```tenuto
tenuto "6.0" {
  meta @{ title: "Outrun Horizon", tempo: 112, time: "4/4", key: "F", scale: "minor", sidechain: "drums" }
  def lead  "Analog Brass" style=synth patch="state_variable_8" vol=92 detune=62 cutoff=4200 width=140 .fx(echo, @{ time: 0.401, feedback: 0.4, mix: 0.35 })
  def pad   "9th Pad"      style=synth patch="supersaw"         vol=84 detune=72 cutoff=3600
  def bass  "8th Bass"     style=synth patch="vintage_ladder_8" vol=90 cutoff=1450 resonance=1.8
  def drums "Gated Kit"    style=grid  patch="tenuto_808_kit"   .fx(gated_reverb, @{ decay: 3.4, gate_ms: 165, threshold: -22, mix: 0.55 })

  measure 1 {
    lead:  r:4 c5:4.f.legato.vib.glide(140ms) g5:4..ff.legato.vib f5:8.f.legato |
    pad:   f3:1.mf.plane("sus4").open_voice.filter(1400, 3800) |
    bass:  f1:8.stacc.discrete_drive(55%) f2:8.stacc f1:8.stacc f2:8.stacc f1:8.stacc f2:8.stacc g1:8.stacc g2:8.stacc |
    drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 h:8 h:8 h:8 h:8 h:8 h:8 oh:8 ]>
  }
}
```

### Blueprint 6: Non-Octave Microtonal Counterpoint (`non_octave_alpha`)
```tenuto
tenuto "6.0" {
  meta @{ title: "Non-Octave Alpha Essay", tempo: 82, time: "4/4", temperament: "non_octave_alpha", scale_lock: false }
  def vox1 "Binaural Alpha" style=synth patch="binaural_hybrid_20" vol=86 cutoff=3200
  def vox2 "Rotating Motor" style=synth patch="hybrid_motor_12"    vol=82 cutoff=2600

  measure 1 {
    vox1: c4:4.mp.legato.binaural(14c) e4:4.mp.legato.binaural(14c) g4:2.mf.legato.binaural(16c).vib |
    vox2: [c3 g3 e4]:1.p.open_voice.spin(0.75).morph([15, 85, 25]).filter(1100, 2900) |
  }
}
```

### Blueprint 7: Modern Dubstep Color-Bass Drop (`sidechain_mode: "ghost_vca"`)
```tenuto
tenuto "6.0" {
  meta @{ title: "Phrygian Color Drop", tempo: 150, time: "4/4", key: "F", scale: "phrygian", scale_lock: false, sidechain: "drums", sidechain_mode: "ghost_vca" }
  def sub   "Dedicated Sub" style=synth patch="808_sub" vol=94 .fx(lr4_crossover, @{ freq_hz: 100, mode: "lowpass" })
  def growl "FM Growl"      style=synth patch="operator" vol=90 .fx(lr4_crossover, @{ freq_hz: 100, mode: "highpass" }) .fx(disperser, @{ stages: 24, freq: 210, pinch: 0.72 }) .fx(ott, @{ depth: 0.72 })
  def color "Color Bass"    style=synth patch="wavetable" vol=86 .fx(lr4_crossover, @{ freq_hz: 100, mode: "highpass" }) .fx(chord_resonator, @{ root: "F", chord: "min9", feedback: 0.88, mix: 0.78 })
  def drums "Half-Time Kit" style=grid  patch="tenuto_808_kit" vol=98

  measure 1 {
    sub:   f1:4.ff f1:8.f r:8 r:8 f1:8.ff gb1:4.f |
    growl: f2:4.ff.vowel("oh", "ah", 2.0) f2:8.f.freq_shift(45, 50%) r:8 r:8 r:8 r:4 |
    color: r:4 r:8 r:8 r:8 f2:8.ff.chord_res("F", "min9", 88%) gb2:4.ff.chord_res("Gb", "maj7", 86%) |
    drums: <[ v1: k:4 r:4 r:4 r:8 k:8 | v2: r:2 s:4 r:4 ]>
  }
}
```

### Blueprint 8: Non-Measure Multi-Paradigm Composition (`flow`, `loop`, `timeline`, `box`, `cue`)
```tenuto
tenuto "6.0" {
  meta @{ title: "Cathedral, Tape & Gesture", tempo: 72, time: "4/4", key: "D", scale: "dorian", scale_lock: false }
  def chant "Choir"       style=soundpipe patch="sp:fof_choir" vol=86
  def harps "Harpsichord" style=standard  patch="harpsichord"  vol=82
  def tape  "Tape Loop"   style=synth     patch="tape_nostalgia_pad" vol=78
  cue resolve_arch "Resolution" at 6.5s

  flow {
    chant: d4:4.mp.fof("a").lyric("Ky") f4:8.mp g4:8.mf.episema ' a4:2.mf.mora ||
    harps: <( d3:8.mp a3:8 d4:8 f4:4 )> ||
  }
  loop 5.2s repeats=2 {
    tape: [d3 a3 e4 f4]:2.6s.p.open_voice [c3 g3 d4 e4]:2.6s.p.open_voice
  }
  timeline {
    chant: d4:1.2s.mp %entry a4:1.5s.mf
    harps: @entry+250ms [d4 a4 d5]:2.0s.mf.arp
  }
  box seed=42 until=@resolve_arch {
    harps: d5:8.p f5:16 e5:16 a4:8
  }
}
```

### Blueprint 9: Three-Tier Hybrid Concert Hall Orchestra (`seating: "european"`)
```tenuto
tenuto "6.0" {
  meta @{ title: "Concert Hall Adagio & Fanfare", tempo: 84, time: "4/4", key: "D", scale: "minor", scale_lock: false, seating: "european", soundfont_tier: "auto" }
  return hall_bus "Concert Hall Stage" .fx(concert_hall, @{ seating: "european", mix: 1.0 }) .fx(signalsmith_reverb, @{ decay: 3.2, damp_hz: 5600, mix: 0.45 })

  def vln1    "16 First Violins"       style=standard patch="violin"      sends=@{ hall_bus: 0.44 }
  def vla     "12 Violas Section"      style=standard patch="viola"       sends=@{ hall_bus: 0.46 }
  def fl      "3 Concert Flutes"       style=standard patch="flute"       sends=@{ hall_bus: 0.50 }
  def hn      "6 French Horns Section" style=standard patch="french_horn" sends=@{ hall_bus: 0.62 }
  def soprano "Soprano Choir Divisi"   style=standard patch="choir_aahs"  sends=@{ hall_bus: 0.64 }

  measure 1 {
    vla:     [a3 d4]:1.pp.con_sord.non_vib.niente.cresc |
    hn:      d4:2.pp.stopped.niente.cresc a3:2.p.stopped.dim |
    soprano: r:2 d5:2.p.lyric("ah").vib |
  }
  measure 2 {
    vln1:    bb5:2.f.portamento.vib d6:4.f.legato c6:4.mf.legato |
    vla:     [e3 a3 c#4]:2.ff.fp [e3 a3 c#4]:2.subp.expr(35, 95) |
    fl:      e6:2.f.flutter a5:2.ff.flutter |
  }
  measure 3 {
    vln1:    d5:8.f.spicc d5:8.f.spicc d5:8.f.spicc d5:8.f.spicc f5:4.ff.sul_pont a5:4.ff.marc |
    hn:      [d3 a3 d4 f4]:1.fff.sfz |
    soprano: d6:1.ff.lyric("ah").vib |
  }
  measure 4 {
    vln1:    d6:1.f.con_sord.dim.niente |
    vla:     [a3 d4]:1.p.sul_tasto.non_vib.dim.niente |
    soprano: d5:1.mp.lyric("ah").dim.niente |
  }
}
```
