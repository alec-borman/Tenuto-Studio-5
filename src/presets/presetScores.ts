export interface PresetScore {
  id: string;
  title: string;
  genre: string;
  code: string;
}

export const PRESET_SCORES: PresetScore[] = [
  {
    id: 'neon_horizon',
    title: 'Neon Horizon (Synthwave)',
    genre: '118 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Neon Horizon", tempo: 118, time: "4/4", sidechain: "drums" }
  def lead "Analog Brass Lead" style=synth patch="analog"
  def pad "Vintage Chorus Pad" style=synth patch="warm_pad"
  def bass "Rolling Sub Bass" style=synth patch="reese"
  def drums "Electronic Kit" style=grid patch="drum_rack"

  measure 1 {
    lead: r:4 a4:8.f c5:8 e5:8 a5:4. |
    pad: [a3 c4 e4 g4]:1.fx(reverb, @{mix: 40}) |
    bass: a1:8.stacc a2:8 a1:8 a2:8 a1:8 a2:8 a1:8 a2:8 |
    drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 7 oh:8 ]>
  }
  measure 2 {
    lead: g5:8 e5:4 d5:8 c5:8 d5:4. |
    pad: [f3 a3 c4 e4]:1 |
    bass: f1:8.stacc f2:8 f1:8 f2:8 f1:8 f2:8 g1:8 g2:8 |
    drums: <[ v1: k:4 r:8 k:8 r:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 8 ]>
  }
  measure 3 {
    lead: e5:4. c5:8 d5:4 e5:4 |
    pad: [c4 e4 g4 b4]:1 |
    bass: c2:8.stacc c3:8 c2:8 c3:8 g1:8 g2:8 g1:8 g2:8 |
    drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 7 oh:8 ]>
  }
  measure 4 {
    lead: d5:2.glide(160ms) e5:2 |
    pad: [e3 g3 b3 d4]:1 |
    bass: e1:2 g1:2 |
    drums: <[ v1: k:4 r:4 k:8 k:8 r:4 | v2: r:4 s:4 r:4 s:8 s:8 | v3: h:8 * 8 ]>
  }
}`,
  },
  {
    id: 'lofi_rain',
    title: 'Lo-Fi Rainy Study',
    genre: '84 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Lo-Fi Rainy Study", tempo: 84, time: "4/4", key: "D", scale: "dorian" }
  def keys "Warm Electric Piano" style=synth patch="electric"
  def bass "Muted Bass" style=standard patch="acoustic_bass"
  def drums "Dusty Kit" style=grid patch="drum_rack"

  measure 1 {
    keys: [d3 f3 a3 c4 e4]:2.arp.mp [g3 b3 d4 f4]:2.arp.mp |
    bass: d2:2.p g2:2.p |
    drums: <[ v1: k:4 r:4 r:8 k:8 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 8 ]>
  }
  measure 2 {
    keys: [c3 e3 g3 b3 d4]:2.arp.mp [a2 c3 e3 g3]:2.arp.mp |
    bass: c2:2.p a1:2.p |
    drums: <[ v1: k:4 r:4 r:8 k:8 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 8 ]>
  }
}`,
  },
  {
    id: 'glass_cathedral',
    title: 'Glass Cathedral (Piano Solo)',
    genre: '96 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Glass Cathedral", tempo: 96, time: "4/4", key: "A", scale: "minor" }
  def pno "Concert Grand" style=standard patch="acoustic_grand_piano"

  measure 1 {
    pno: <[ v1: e5:8 a4:8 c5:8 e5:8 g5:8 c5:8 e5:8 g5:8 | v2: a2:2.ped c3:2.ped ]>
  }
  measure 2 {
    pno: <[ v1: f5:8 a4:8 c5:8 f5:8 e5:8 g4:8 b4:8 e5:8 | v2: f2:2.ped e2:2.ped ]>
  }
  measure 3 {
    pno: <[ v1: d5:8 f4:8 a4:8 d5:8 c5:8 e4:8 a4:8 c5:8 | v2: d2:2.ped a2:2.ped ]>
  }
  measure 4 {
    pno: <[ v1: b4:2.e4:2 | v2: [e2 b2 e3 g#3]:1.ped.mf ]>
  }
}`,
  },
  {
    id: 'symphonic_overture',
    title: 'Symphonic Overture (SF3 Orchestra)',
    genre: '108 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Symphonic Overture in D Minor", tempo: 108, time: "4/4", key: "D", scale: "minor", seating: "european" }
  def fl "Flute" style=standard patch="flute"
  def ob "Oboe" style=standard patch="oboe"
  def hn "French Horn" style=standard patch="french_horn"
  def tpt "Trumpet" style=standard patch="trumpet"
  def vln "Violins" style=standard patch="violin"
  def vc "Cellos" style=standard patch="cello"
  def cb "Contrabass" style=standard patch="contrabass"
  def timp "Timpani" style=standard patch="timpani"

  measure 1 {
    fl: r:2 a5:4.mf d6:4.f |
    ob: d5:2.mf f5:2.mf |
    hn: [d3 a3 d4]:1.f |
    tpt: r:2 d5:2.f |
    vln: d4:4.f f4:4 a4:4 d5:4 |
    vc: d3:2.f a2:2.f |
    cb: d2:1.f |
    timp: d2:4.f r:4 a2:4.f d2:4.f |
  }
  measure 2 {
    fl: c#6:2.f d6:2.ff |
    ob: e5:2.f d5:2.f |
    hn: [e3 a3 c#4]:2.f [d3 a3 d4]:2.ff |
    tpt: e5:2.f d5:2.ff |
    vln: c#5:4.f e5:4 d5:2.ff |
    vc: a2:2.f d3:2.ff |
    cb: a1:2.f d2:2.ff |
    timp: a2:2.f d2:2.ff |
  }
}`,
  },
  {
    id: 'voltage_and_gesture',
    title: 'Voltage & Gesture (Glide Study)',
    genre: '102 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Voltage & Gesture", tempo: 102, time: "4/4", key: "C", scale: "minor" }
  def lead "Drift Mono Lead" style=synth patch="drift"
  def pad "Hauntology Pad" style=synth patch="hauntology_pad"
  def bass "Reese Sub" style=synth patch="reese"

  measure 1 {
    lead: c4:2.glide(240ms) g4:4.mf eb4:4 |
    pad: [c3 eb3 g3 bb3]:1.open_voice.mp |
    bass: c2:2.glide(200ms) g1:2 |
  }
  measure 2 {
    lead: f4:2.glide(240ms) d4:2.mp |
    pad: [f3 ab3 c4 eb4]:1.open_voice.mp |
    bass: f1:2.glide(200ms) g1:2 |
  }
}`,
  },
  {
    id: 'dubstep_hybrid_showcase',
    title: 'Dubstep Hybrid Showcase',
    genre: '145 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Dubstep Hybrid Showcase", tempo: 145, time: "4/4", key: "F", scale: "minor", sidechain: "drums" }
  def growl "Wobble Growl" style=synth patch="wobble_bass"
  def sub "Club Sub" style=synth patch="reese"
  def drums "Heavy Half-Time Kit" style=grid patch="drum_rack"

  measure 1 {
    growl: f2:8.ff gb2:8.glide(90ms) f2:4.f r:8 ab2:8 c3:4.stacc |
    sub: f1:2.legato gb1:4 f1:4 |
    drums: <[ v1: k:4 r:4 r:8 k:8 r:4 | v2: r:2 s:2 | v3: h:8 * 8 ]>
  }
  measure 2 {
    growl: [f2 ab2 c3]:4.ff f2:8 r:8 eb2:4.stacc c2:4.ff |
    sub: f1:2 eb1:2 |
    drums: <[ v1: k:4 r:4 k:8 r:8 r:4 | v2: r:2 s:2 | v3: h:16 * 16 ]>
  }
}`,
  },
  {
    id: 'acoustic_guitar_tab',
    title: 'Midnight Fingerpicking (Guitar Tab)',
    genre: '92 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Midnight Fingerpicking", tempo: 92, time: "4/4", key: "E", scale: "minor" }
  def gtr "Nylon Guitar" style=tab patch="acoustic_guitar_nylon"

  measure 1 {
    gtr: e2:8 b2:8 e3:8 g3:8 b3:8 g3:8 e3:8 b2:8 |
  }
  measure 2 {
    gtr: c3:8 g3:8 c4:8 e4:8 g4:8 e4:8 c4:8 g3:8 |
  }
  measure 3 {
    gtr: d3:8 a3:8 d4:8 f#4:8 a4:8 f#4:8 d4:8 a3:8 |
  }
  measure 4 {
    gtr: [e2 b2 e3 g3 b3 e4]:1.arp.mf |
  }
}`,
  },
  {
    id: 'fm_bell_meditation',
    title: 'FM Bell Meditation (Operator)',
    genre: '88 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "FM Bell Meditation", tempo: 88, time: "4/4", key: "G", scale: "lydian" }
  def bell "4-Op FM Bell" style=synth patch="operator"
  def pad "Warm Pad" style=synth patch="warm_pad"

  measure 1 {
    bell: g4:4.mp b4:4 d5:4 f#5:4 |
    pad: [g3 b3 d4 f#4]:1.mp |
  }
  measure 2 {
    bell: a5:2.mp g5:4 d5:4 |
    pad: [a3 c#4 e4 g4]:1.mp |
  }
}`,
  },
  {
    id: 'modular_acid_line',
    title: 'Modular Acid Line (SC + Plaits)',
    genre: '132 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Modular Acid Line", tempo: 132, time: "4/4", key: "C", scale: "phrygian" }
  def acid "303 Acid Lead" style=synth patch="sc:acid_303"
  def eurorack "Macro Pluck" style=synth patch="plaits:va"
  def drums "909 Kit" style=grid patch="drum_rack"

  measure 1 {
    acid: c2:16 c3:16 db2:16 c2:16 g2:16 c2:16 bb2:16 c2:16 c2:16 c3:16 db2:16 c2:16 eb2:16 c2:16 g2:16 f2:16 |
    eurorack: [c4 eb4 g4]:4.stacc r:4 [db4 f4 ab4]:4.stacc r:4 |
    drums: <[ v1: k:4 k:4 k:4 k:4 | v2: r:4 s:4 r:4 s:4 | v3: h:16 * 16 ]>
  }
}`,
  },
  {
    id: 'minimal_sketch',
    title: 'Minimal Sketch (Starter)',
    genre: '120 BPM',
    code: `tenuto "5.0" {
  meta @{ title: "Minimal Sketch", tempo: 120, time: "4/4", key: "C", scale: "major" }
  def pno "Piano" style=standard patch="acoustic_grand_piano"

  measure 1 {
    pno: c4:4 e4:4 g4:4 c5:4 |
  }
  measure 2 {
    pno: b4:4 g4:4 f4:4 d4:4 |
  }
}`,
  },
];
