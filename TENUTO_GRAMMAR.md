# TENUTO STUDIO 5 — Grammar Reference (v5.7.6)

## 1. Document Structure
```tenuto
tenuto "5.0" {
  meta @{ title: "Score Title", tempo: 120, time: "4/4", key: "C", scale: "major", seating: "american" }
  def vln "Violins" style=standard patch="violin"
  def lead "Analog Lead" style=synth patch="analog"
  def drums "Kit" style=grid patch="drum_rack"

  measure 1 {
    vln: c4:4.mf d4:4 e4:2.legato |
    lead: [c4 e4 g4]:1.open_voice.glide(160ms) |
    drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 * 8 ]>
  }
}
```

## 2. Core Syntax
- **Notes**: `<pitch><octave>:<duration>` (e.g., `c4:4`, `f#5:8.`, `bb3:2`, `r:4` rest, `s:4` spacer).
- **Chords**: `[c4 e4 g4 b4]:2` with optional `.open_voice`, `.arp`, `.ped`, `.neg_harm`.
- **Polyphony**: `<[ v1: ... | v2: ... ]>` layers simultaneous voices inside one track measure.
- **Repeat**: `h:8 * 8` repeats an event token.
- **Modifiers**:
  - Dynamics: `.pppp`–`.ffff`, `.sfz`, `.fp`, `.rfz`, `.niente`, `.cresc`, `.dim`.
  - Articulations: `.stacc`, `.legato`, `.ten`, `.marc`, `.pizz`, `.arco`, `.trem`, `.trill`, `.vib`, `.non_vib`, `.con_sord`, `.flutter_tongue`.
  - Synth & MPE: `.glide(180ms)`, `.mpe(@{bend: [0, 2, 0], slide: [40, 110]})`, `.fx(reverb, @{mix: 35})`, `.vel_range(65, 110)`.
- **Definitions**: `def <id> "<Name>" style=<standard|synth|grid|tab> patch="<patch>"` plus `group`, `clip`, `scene`, `groove`, `locator`, `automation`.

## 3. Patch Routing
- **Orchestral (`SpessaSynthAdapter` Tier 1 SF3/SF2)**: GM orchestral instruments (`violin`, `viola`, `cello`, `contrabass`, `flute`, `oboe`, `clarinet`, `bassoon`, `french_horn`, `trumpet`, `trombone`, `tuba`, `timpani`, `harp`, `acoustic_grand_piano`, `choir_aahs`, etc.).
- **Synths (`ContinuousSynthEngine`)**: `analog`, `drift`, `operator`, `meld`, `reese`, `wobble_bass`, `warm_pad`, `hauntology_pad`, `wavetable`, `electric`, `collision`, `tension`, plus `sc:*`, `plaits:*`, `stk:*`, `sp:*`.
- **Drums (`style=grid`)**: `drum_rack` with `k` (kick), `s` (snare), `h` (hi-hat), `oh` (open hat), `cp` (clap), `t` (tom), `cr` (crash).
