# Tenuto 5.0 Songwriting & Grammar Specification (`.ten`)

Tenuto 5.0 is a human-readable, token-efficient musical language designed so you (or an LLM like Gemini or Claude) can write complete multi-track arrangements in plain text, paste them into **Tenuto Studio 5**, and immediately hear them rendered with polyphonic synthesis, acoustic piano, drums, and studio effects.

---

## 1. Document Skeleton

Every full Tenuto 5.0 score follows a three-part layout wrapped in `tenuto "5.0" { ... }`:

```tenuto
tenuto "5.0" {
  %% 1. Global Metadata
  meta @{ title: "Song Title", tempo: 120, time: "4/4", sidechain: "drums" }

  %% 2. Instrument Definitions
  def pno "Grand Piano" style=standard patch="salamander_grand"
  def lead "Synth Lead" style=synth patch="saw_lead"
  def pad "Warm Pad" style=synth patch="warm_pad"
  def bass "Sub Bass" style=synth patch="808_sub"
  def drums "Drum Kit" style=grid patch="tenuto_808_kit"

  %% 3. Sequential Measures
  measure 1 {
    pno: <[ v1: c5:4 d5:8 e5:8 f5:2 | v2: [c3 g3 c4]:1 ]>
    lead: r:2 g5:4. f5:8 |
    pad: [c4 e4 g4 b4]:1.fx(reverb, @{mix: 0.5}) |
    bass: c2:8.stacc c3:8 c2:8 c3:8 c2:8 c3:8 g1:8 g2:8 |
    drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 h:8 h:8 h:8 h:8 h:8 h:8 oh:8 ]>
  }
}
```

> **Quick Sketch Mode:** You can also type raw single-line sketches without any wrapper boilerplate (for example: `pno: c4:8 d e f g:4 a b c5:2`) and Tenuto Studio 5 will compile and play them automatically.

---

## 2. Global Metadata (`meta @{ ... }`)

The `meta` block configures global timing and mix behavior:

| Key | Type | Example | Description |
| --- | --- | --- | --- |
| `title` | String | `"Neon Horizon"` | Displays in the top transport bar and sets the default filename for `.wav` exports. |
| `tempo` | Number | `118` | Tempo in Beats Per Minute (BPM). |
| `time` | String | `"4/4"` | Time signature (`"4/4"`, `"3/4"`, `"6/8"`, `"5/4"`). |
| `key` | String | `"Am"` | Optional key signature metadata. |
| `sidechain` | String | `"drums"` | Automatically ducks non-drum tracks whenever a kick (`k` or `bd`) hits on the specified track. |
| `sidechain_mode` | String | `"ghost_vca"` | Enables dual-curve lookahead Ghost VCA ducking (`2ms` pre-ramp, `75ms` kick & `115ms` snare cosine recovery, `40ms` fast recovery on high-passed leads/chords). |
| `seating` | String | `"european"` | Sets the 28-section 20m × 13m × 11m Concert Hall seating layout: `"american"` (default) or `"european"` (`"german"` alias — antiphonal violins, left-rear contrabasses). |
| `soundfont_tier` | String | `"auto"` | Selects the Three-Tier Hybrid Orchestral engine tier: `"auto"`, `"sfz"` (`"tier2_cdn"`), `"spessasynth"` (`"tier1_sf2"`), or `"procedural"` (`"tier3_synth"`). |

---

## 3. Instrument Definitions (`def`)

Define as many tracks as your arrangement needs using `def <trackId> "<Display Name>" style=<style> patch="<patch>"`:

| `style` | `patch` Options | Timbre & Behavior |
| --- | --- | --- |
| `standard` | `"salamander_grand"` | Multi-harmonic acoustic concert grand piano with hammer transient and natural decay. |
| `synth` | `"saw_lead"`, `"supersaw"`, `"reese_bass"`, `"flutter_pad"`, `"pluck_lead"`, `"acid_lead"`, `"morph_analog_12"`, `"vintage_ladder_8"`, `"hybrid_motor_12"`, `"binaural_hybrid_20"`, `"west_coast_200"`, `"tape_nostalgia_pad"`, `"ribbon_cluster_8"` | Studio analog, West Coast wavefolder, binaural hybrid, and unison continuous synthesizers (`detune=`, `cutoff=`, `resonance=`, `sub=`, `air=`, `width=`, `slop=`). |
| `scsynth` / `synth` | `"sc:default"`, `"sc:prophet"`, `"sc:tb303"`, `"sc:jp8000"`, `"sc:modal_bell"`, `"sc:klank_resonator"`, `"sc:dx7_brass"`, `"sc:formant_choir"`, `"sc:karplus_pluck"`, `"sc:gendy_stochastic"`, `"sc:pulsar_train"`, `"sc:hoover"` | **SuperCollider (`scsynth`) UGen-Graph Synths:** 12 MIT UGen topologies with inline `.rlpf()`, `.dfm1()`, `.moog_ff()`, and `.klank()` modifiers, binary OSC 1.1 `/s_new` encoding, and `.scd` export. |
| `eurorack` / `synth` | `"mi:plaits_va"`, `"mi:plaits_waveshaper"`, `"mi:plaits_fm"`, `"mi:plaits_grain"`, `"mi:plaits_additive"`, `"mi:plaits_swarm"`, `"mi:plaits_chord"`, `"mi:plaits_speech"`, `"mi:plaits_karplus"`, `"mi:plaits_modal"`, `"mi:rings_sympathetic"`, `"mi:clouds_texture"` | **Eurorack Macro-Oscillator & Modal Resonator Suite (`mi:*`):** 12 Plaits / Rings / Clouds models with internal Vactrol `.lpg()` and inline `.timbre()`, `.harmonics()`, `.structure()`, `.damping()`, and `.position()` modifiers. |
| `daisy` / `stk` / `synth` | `"daisy:vosim"`, `"daisy:formant"`, `"daisy:harmonic"`, `"daisy:variable_saw"`, `"daisy:zosc"`, `"daisy:string_voice"`, `"daisy:modal_voice"`, `"daisy:drip"`, `"stk:flute"`, `"stk:clarinet"`, `"stk:blown_bottle"`, `"stk:brass"`, `"stk:bowed"`, `"stk:sitar"`, `"stk:stif_karp"`, `"stk:banded_wg"` | **Electro-Smith DaisySP & Stanford CCRMA STK Waveguide Suite (`daisy:*`, `stk:*`):** 16 physical modeling & formant engines with inline `.jawari()`, `.breath()`, `.jet()`, and `.bow()` controls. |
| `soundpipe` / `synth` | `"sp:fof_choir"`, `"sp:gbuzz"`, `"sp:pdhalf"`, `"sp:widesaw"`, `"sp:bar_model"`, `"sp:drip_water"`, `"sp:bitcrush_lead"`, `"sp:jitter_pad"` | **Paul Batchelor Soundpipe / Csound DSP Suite (`sp:*`):** 8 IRCAM Chant FOF vocal choir, closed-form `gbuzz`, and Casio CZ `pdhalf` phase-distortion synths with inline `.pdhalf()`, `.gbuzz()`, and `.fof()` modifiers. |
| `grid` | `"tenuto_808_kit"` | Percussion trigger grid supporting kick, snare, clap, hi-hats, toms, and cymbals. |

### 3.1 Full 128-Instrument Three-Tier Orchestral & SoundFont Patch Catalog (`patch="..."`)

Tenuto Studio 5 routes orchestral instruments through its **Three-Tier Hybrid Orchestral Engine** (Tier 2 SFZ-Subset Int16 multi-samples, Tier 1 `SpessaSynth` SF2/SF3 + bounded `<= 72 MiB` Int16 `FluidR3_GM` fallback, and Tier 3 Zero-Alloc Acoustics DSP) and supports optional per-track `def` attributes (`section=`, `seating=`, `soundfont_tier=`, `tier=`, `section_size=`, `mute=`, `bank=`, `program=`, `voice_limit=`):

* **Pianos & Keyboards:** `salamander_grand`, `acoustic_grand_piano`, `bright_piano`, `electric_grand`, `electric_piano_1`, `electric_piano_2`, `vintage_epiano`, `fm_epiano`, `harpsichord`, `clavinet`, `celesta`
* **Chromatic Percussion:** `vibraphone`, `marimba`, `xylophone`, `glockenspiel`, `tubular_bells`, `music_box`, `dulcimer`
* **Organs & Accordions:** `church_organ`, `drawbar_organ`, `rock_organ`, `reed_organ`, `accordion`, `bandoneon`, `harmonica`
* **Orchestral Strings & Harp:** `violin`, `viola`, `cello`, `contrabass`, `string_ensemble_1`, `chamber_strings`, `tremolo_strings`, `pizzicato_strings`, `orchestral_harp`, `timpani`
* **Choir & Voices:** `choir_aahs`, `voice_oohs`, `synth_choir`, `warm_pad`, `halo_pad`, `sweep_pad`
* **Orchestral Brass:** `french_horn`, `trumpet`, `muted_trumpet`, `trombone`, `tuba`, `brass_section`
* **Woodwinds:** `flute`, `piccolo`, `oboe`, `english_horn`, `clarinet`, `bassoon`, `soprano_sax`, `alto_sax`, `tenor_sax`, `baritone_sax`, `pan_flute`, `shakuhachi`, `ocarina`
* **Guitars, Basses & World:** `nylon_guitar`, `steel_guitar`, `jazz_guitar`, `clean_guitar`, `overdriven_guitar`, `distortion_guitar`, `acoustic_bass`, `finger_bass`, `fretless_bass`, `slap_bass`, `sitar`, `koto`, `kalimba`, `banjo`

---

## 4. Pitches, Drum Keys, Rests & Sticky Octaves

### 4.1 Melodic Pitches (`style=standard` and `style=synth`)

* **Format:** `<note><accidental><octave>`
* **Note letters:** `c`, `d`, `e`, `f`, `g`, `a`, `b`
* **Accidentals:** `#` (sharp) or `b` (flat) — e.g., `f#4`, `eb3`, `c#5`
* **Octaves:** `0` through `8` (`c4` is Middle C, `a4` is 440 Hz)
* **Sticky Octave Rule:** Once you specify an octave on a voice, subsequent notes inherit that octave until you write a new octave number:
  * `c4:8 d e f g a b c5` compiles as `c4:8 d4:8 e4:8 f4:8 g4:8 a4:8 b4:8 c5:8`.

### 4.2 Drum & Percussion Keys (`style=grid`)

On any `style=grid` track, use these shorthand trigger tokens instead of melodic pitches:

| Token(s) | Drum Sound | MIDI Note |
| --- | --- | --- |
| `k`, `bd`, `kick` | 808 / Acoustic Bass Drum (Kick) | 36 |
| `s`, `sd`, `snare` | Snare Drum | 38 |
| `cp`, `clap` | Hand Clap | 39 |
| `rim` | Rimshot | 37 |
| `h`, `hh`, `ch` | Closed Hi-Hat | 42 |
| `oh` | Open Hi-Hat | 46 |
| `lt`, `mt`, `ht` | Low, Mid, High Tom | 45, 47, 50 |
| `cr`, `rd` | Crash / Ride Cymbal | 49, 51 |

### 4.3 Rests & Spacers

* `r` — Silence for the specified duration (e.g., `r:4` is a quarter-note rest).
* `s` — Invisible automation spacer (on non-grid tracks).

---

## 5. Durations & Sticky Rhythm Math

Durations are appended to a pitch, chord, or rest using a colon (`:`):

| Token | Musical Value | Fraction of a `4/4` Bar | Quarter-Note Beats |
| --- | --- | --- | --- |
| `:1` | Whole note | `1/1` | `4.0` beats |
| `:2.` | Dotted half note | `3/4` | `3.0` beats |
| `:2` | Half note | `1/2` | `2.0` beats |
| `:4.` | Dotted quarter note | `3/8` | `1.5` beats |
| `:4` | Quarter note | `1/4` | `1.0` beat |
| `:8.` | Dotted eighth note | `3/16` | `0.75` beats |
| `:8` | Eighth note | `1/8` | `0.5` beats |
| `:16` | Sixteenth note | `1/16` | `0.25` beats |
| `:32` | Thirty-second note | `1/32` | `0.125` beats |
| `:grace` | Grace note | `0` | `0` beats |

* **Sticky Duration Rule:** If a note omits `:duration`, it automatically reuses the previous duration in that voice:
  * `c4:16 g4 c5 d5 e5:4` = four 16th notes (`1.0` beat total) followed by one quarter note (`1.0` beat).
* **Multipliers:** Append `*N` to multiply a duration (e.g., `c4:4*3` equals three quarter notes).

---

## 6. Chords, Polyphonic Voices, Tuplets & Euclidean Rhythms

* **Chords (`[ ... ]`):** Group pitches inside square brackets and attach the duration/modifiers to the closing bracket:
  * `[c4 e4 g4 b4]:2.mp` (C major 7th half-note chord)
* **Parallel Polyphonic Voices (`<[ v1: ... | v2: ... ]>`):** Run independent melodies, chords, or drum layers simultaneously on a single track:
  * `pno: <[ v1: e5:4 d5:4 c5:2 | v2: [a2 e3 a3]:2 [g2 d3 g3]:2 ]>`
  * `drums: <[ v1: k:4 r:4 k:4 r:4 | v2: r:4 s:4 r:4 s:4 | v3: h:8 h:8 h:8 h:8 h:8 h:8 h:8 oh:8 ]>`
* **Euclidean Rhythms (`(pitch):hits/steps`):** Distribute `hits` evenly across `steps`:
  * `(k):3/8` generates the classic 3-over-8 tresillo pattern (`k:8 r:8 r:8 k:8 r:8 r:8 k:8 r:8`).
* **Tuplets (`(notes):num/den`):** Scale a group of notes by a rational ratio:
  * `(c4:8 d4:8 e4:8):3/2` fits three eighth-note triplets into the space of two eighth notes (1 quarter beat).
* **Macros (`macro name = { ... }` and `$name`):** Define reusable motifs once and invoke them with `$`:
  * `macro arp_motif = { a3:16 e4 a4 c5 e5 c5 a4 e4 }`
  * `pno: $arp_motif $arp_motif |`
* **Inline Phrase Repeats & Strudel Pattern Combinators (`repeat N`, `fast N`, `slow N`, `rev`):**
  * `repeat 2 { c4:8 d4:8 e4:8 g4:8 }` — Repeats the block `N` times.
  * `fast 2 { c4:4 e4:4 g4:4 b4:4 }` — Scales inner durations by `1/N` (`:4` becomes `:8`) and repeats the compressed cycle `N` times so measure beat math stays intact.
  * `slow 2 { c4:2 g4:2 }` — Stretches inner durations by `N` (`:2` becomes `:1`).
  * `rev { c4:8 e4:8 g4:8 b4:8 }` — Reverses the token order of the block (`b4:8 g4:8 e4:8 c4:8`).
* **Tied Notes Across Beats & Barlines (`~`):** Merge consecutive notes or chords of the same pitch into one continuous sustained sound:
  * `vln1: d5:2~ d5:4 e5:4 |` or `pad: [c4 e4 g4]:1~`

---

## 7. Articulations, Dynamics, Micro-Timing & DSP Effects

Chain dot modifiers directly onto any note or chord:

* **Articulations, Pedal & Rolled Chords:**
  * `.stacc` / `.staccato` (short, detached gate)
  * `.ten` / `.tenuto` (full, slightly lengthened sustain)
  * `.marc` / `.accent` (emphasized attack)
  * `.legato` / `.slur` (smoothly overlapping `1.08x` gate with softened attack)
  * `.ped` / `.pedal` (damper sustain pedal extension for piano and harp arpeggios)
  * `.arp` / `.strum` (rolls chord notes from lowest pitch to highest by `28ms` per voice, e.g., `[c3 g3 c4 e4 g4]:1.arp`)
  * `.pizz` (plucked string articulation with snappy transient decay)
  * `.fermata` (holds the note or chord for `1.65x` its written duration)
* **Ornaments, Trills & Tremolo Rolls:**
  * `.tr` / `.trill` (rapid whole-step alternation over the sustained note)
  * `.mordent` (rapid upper-neighbor ornamental flick on the initial attack)
  * `.roll(N)` / `.trem` (subdivides a note or chord into `N` rapid articulated repetitions for timpani rolls and string tremolos, e.g., `c5:4.roll(4)`)
  * `:grace` (atemporal pre-beat ornamental grace note triggered `45ms` ahead of the beat)
* **Vibrato & Expressive Accents:**
  * `.vib` / `.vibrato` (delayed-onset `5.5 Hz` pitch vibrato LFO for solo violin, flute, and vocal leads)
  * `.fp` (*forte-piano*: sharp `ff` attack that immediately drops to a soft `p` sustain)
* **Dynamics & Velocity:**
  * `.ppp`, `.pp` (`40`), `.p` (`60`), `.mp` (`75`), `.mf` (`90`), `.f` (`105`), `.ff` (`120`), `.fff`, `.sfz` (`124`), `.rfz`, `.subp`
  * `.niente` (exact `0.0` / $-\infty\text{ dB}$ dal niente / al niente expression floor, decoupled from timbre)
  * `.expr(start, end)` (decoupled CC11 expression trajectory independent of CC1 dynamic timbre)
  * `.vol(0..127)` for exact MIDI velocity (e.g., `c4:8.vol(110)`)
* **Orchestral Bow Placement, Playing Techniques & 5-Mute Bank (v5.7.2):**
  * *Bow & Technique:* `.arco`, `.spicc` (spiccato), `.sul_pont` (bright bridge-adjacent bowing), `.sul_tasto` (flautando fingerboard bowing), `.col_legno` (wood-of-bow percussive strike), `.harmonics` (crystalline string flageolet), `.flutter` / `.flutter_tongue` (16–24 Hz woodwind/brass flutter-tongue LFO), `.portamento` (interval-scaled continuous pitch glide), `.non_vib` (strict vibrato bypass).
  * *5-Mute Filter Bank (orthogonal to articulation):* `.con_sord` (string mute: `>350 Hz` attenuation + `580–800 Hz` bridge resonance), `.straight_mute` (bright metallic brass mute), `.cup_mute` (`~1200 Hz` warm resonant cup mute), `.harmon_mute` (tight `1.8–2.8 kHz` nasal bandpass mute), `.stopped` (stopped French horn: `2*f0` notch + `6.8 kHz` brassy peak).
* **Continuous Dynamic Swells (Crescendo & Diminuendo):**
  * `.cresc` or `.crescendo` — Smoothly swells volume and harmonic brightness upward across a held note/chord (`[eb4 g4 bb4]:1.cresc`) or across a sequence of consecutive `.cresc` notes (`c4:8.cresc d:8.cresc e:8.cresc f:8.cresc`).
  * `.cresc(startVel, endVel)` — Swells between exact MIDI velocities (e.g., `c4:1.cresc(30, 120)`).
  * `.dim` or `.diminuendo` — Smoothly tapers volume and brightness downward across a held note/chord (`[eb4 g4 bb4]:1.dim`) or across a sequence of `.dim` notes.
  * `.dim(startVel, endVel)` — Fades between exact MIDI velocities (e.g., `c5:1.dim(115, 25)`).
* **Spatial Panning:**
  * `.pan(-1.0..1.0)` where `-1.0` is hard left, `0.0` is center, and `1.0` is hard right (e.g., `arp: c5:8.pan(-0.4)`).
* **Micro-Timing ("The Pocket") & Portamento:**
  * `.pull(12ms)` delays the physical note slightly behind the grid (great for laid-back lo-fi snares).
  * `.push(8ms)` plays the note slightly ahead of the beat.
  * `.glide(80ms)` slides pitch smoothly into the next note on `style=synth` tracks.
* **MIT Synth, Physical Modeling & Strudel Note Modifiers:**
  * `.timbre(pct)`, `.harmonics(pct)`, `.morph(pct)`, `.structure(pct)`, `.damping(pct)`, `.position(pct)` — Eurorack `mi:plaits_*` and `mi:rings_sympathetic` macro/modal controls.
  * `.jawari(pct)` — Curved-bridge sitar buzz dispersion (`stk:sitar`).
  * `.breath(pct)`, `.jet(pct)`, `.bow(pressurePct, posPct)` — Woodwind/brass breath & embouchure jet delay (`stk:flute`, `stk:clarinet`, `stk:brass`) and bowed string friction (`stk:bowed`).
  * `.pdhalf(pct)`, `.gbuzz(pct)`, `.fof("a"|"e"|"i"|"o"|"u")` — Casio CZ phase-distortion skew (`sp:pdhalf`), harmonic buzz (`sp:gbuzz`), and IRCAM Chant FOF vowel formant (`sp:fof_choir`).
  * `.rlpf(cutoffHz, res)`, `.dfm1(cutoffHz, res)`, `.moog_ff(cutoffHz, res)`, `.klank(mode, decayPct)` — SuperCollider (`sc:*`) resonant low-pass, self-oscillating diode/ladder filter, and modal bank decay modifiers.
  * `.ply(N)` — Subdivides a note/chord into `N` rapid Strudel-style re-triggers; `.degrade(pct)` applies stochastic drop probability (`100 - pct%` chance).
  * `.galactic(mixPct)`, `.dattorro(mixPct)`, `.paulstretch(ratioX)`, `.totape(slamPct)`, `.fdn_reverb(mixPct)` — Per-note inline FX shorthands.
  * `.disperser(stages, freqHz, pinch)`, `.freq_shift(hz, mixPct)`, `.chord_res("major"|"minor"|"sus2"|"sus4"|"min7"|"maj7"|"power", mixPct, decayPct)`, `.lr4_highpass(cutoffHz)`, `.lr4_lowpass(cutoffHz)` — Dubstep & Color Bass phase-disperser, SSB frequency-shifter, 6-voice chord resonator, and Linkwitz-Riley 24 dB/oct crossover modifiers.
* **DSP Effects (`.fx(<type>, @{ ... })`):**
  * **Core & Creative FX:** `reverb`, `concert_hall` (28-section 4-tap ISM + ISO 9613-1 air absorption + 4-channel True Stereo OLA + stateful Signalsmith FDN), `hybrid_reverb`, `true_stereo_hall_reverb`, `gated_reverb`, `delay`, `echo`, `chorus`, `eq_eight`, `auto_filter`, `compressor`, `glue_compressor`, `multiband_dynamics`, `ott`, `disperser`, `freq_shifter`, `chord_resonator`, `lr4_crossover`, `drum_buss`, `roar`, `saturator`, `tape_degrade`, `vocoder`, `spectral_resonator`, `auto_shift`, `utility`, `limiter`.
  * **MIT Signalsmith, Airwindows, Dattorro, PaulStretch & ChowDSP FX:** `signalsmith_reverb`, `signalsmith_stretch`, `signalsmith_chorus`, `aw_galactic`, `aw_totape6`, `aw_console7`, `aw_pressure4`, `dattorro_plate`, `paulstretch`, `chow_tape`.
  * **Outboard Mastering FX:** `transformer_color_adc`, `dual_bus_silk_sum`, `fet_fast_limiter`, `vari_mu_tube_comp`, `mastering_clip_limiter`, `spectral_pitch_harmonizer`.

---

## 8. The Golden Rule of Measure Math (`4/4` Alignment)

To ensure `measure 1`, `measure 2`, `measure 3`, etc. in your code line up 1-to-1 with `M1`, `M2`, `M3` on the Scrolling Piano Roll Player:

* In `4/4` time, **every voice inside a `measure N { ... }` block must sum to at most 4 quarter-note beats (`1/1` whole note)**:
  * `1` whole note (`:1`) = **4 beats**
  * `2` half notes (`:2 :2`) = **4 beats**
  * `4` quarter notes (`:4 :4 :4 :4`) = **4 beats**
  * `8` eighth notes (`:8` × 8) = **4 beats**
  * `16` sixteenth notes (`:16` × 16) = **4 beats**
* Never pack 8 beats (such as two `:1` whole-note chords or 32 `:16` notes) into a single `measure` block—split them into `measure 1 { ... }` and `measure 2 { ... }`.

### 8.1 Non-Measure Containers & Chronometric Time (`flow`, `timeline`, `loop`, `box`, `cue`)

When composing chant, Baroque *préludes non mesurés*, ambient tape loops, Buchla Krell patches, or electroacoustic timelines, you can step outside fixed `measure N` bars:

* **Chronometric Durations (`:350ms`, `:4.5s`, `:2m`, `:open`):** Exact wall-clock durations backed by 64-bit `BigInt` Decaflicks (`7,056,000,000 Hz`) that remain invariant when `meta.tempo` changes.
* **`flow { ... }` (Unmetered Chant & Baroque Free Rhythm):** Supports `.episema`, `.mora`, breath/phrase divisions (`'` *divisio minima*, `|` *divisio maior*, `||` *divisio finalis*), and Couperin `<( d3:8 a3:8 d4:8 f4:4 )>` sustain-liaisons (each note sustains until the closing `)>`).
* **`timeline { ... }` & DAG Temporal Anchors (`%id` / `@id+250ms`):** Schedules chronometric streams and resolves relative `%anchor` / `@anchor+offset` causal dependencies (`E3008` rejects circular anchor cycles).
* **`loop 5.3s repeats=4 { ... }`:** Unrolls incommensurable Eno-style phasing tape loops or `:open.eoc_cycle(420ms, 18%)` self-cycling voices.
* **`cue <id> "<Label>" at 8.0s` & `box seed=42 until=@<id> { ... }`:** Deterministic Lutosławski *aleatory counterpoint* repeating unsynchronized cells until a conductor `@cue`.

---

## 9. Copy-Paste Prompt for Gemini / Claude / ChatGPT

Copy the prompt block below into any LLM chat when you want it to write a new song for Tenuto Studio 5:

```text
Write a multi-track musical composition in Tenuto 5.0 / 6.0 DSL (.ten) and return ONLY the code inside a single ```tenuto code block.

Follow these strict Tenuto rules:
1. Wrap the score in:
   tenuto "6.0" {
     meta @{ title: "Title", tempo: 120, time: "4/4", key: "D", scale: "dorian", sidechain: "drums" }
     ...
   }
2. Define instruments using `def <id> "<Name>" style=<standard|synth|scsynth|eurorack|daisy|stk|soundpipe|grid> patch="<patch>"`:
   - Acoustic/Orchestral (`style=standard`): "salamander_grand", "electric_piano_1", "violin", "viola", "cello", "contrabass", "string_ensemble_1", "orchestral_harp", "flute", "oboe", "clarinet", "french_horn", "trumpet", "choir_aahs", "timpani".
   - Studio Synths (`style=synth`): "supersaw", "reese_bass", "flutter_pad", "pluck_lead", "saw_lead", "morph_analog_12", "vintage_ladder_8", "hybrid_motor_12", "binaural_hybrid_20", "west_coast_200", "tape_nostalgia_pad", "ribbon_cluster_8", "operator", "wavetable", "808_sub".
   - SuperCollider UGen Synths (`style=scsynth`): "sc:default", "sc:prophet", "sc:tb303", "sc:jp8000", "sc:modal_bell", "sc:klank_resonator", "sc:dx7_brass", "sc:formant_choir", "sc:karplus_pluck", "sc:gendy_stochastic", "sc:pulsar_train", "sc:hoover".
   - Eurorack Plaits/Rings/Clouds (`style=eurorack`): "mi:plaits_va", "mi:plaits_waveshaper", "mi:plaits_fm", "mi:plaits_grain", "mi:plaits_additive", "mi:plaits_swarm", "mi:plaits_chord", "mi:plaits_speech", "mi:plaits_karplus", "mi:plaits_modal", "mi:rings_sympathetic", "mi:clouds_texture".
   - DaisySP & Stanford STK Waveguides (`style=daisy` or `style=stk`): "daisy:vosim", "daisy:formant", "daisy:harmonic", "daisy:string_voice", "daisy:modal_voice", "stk:flute", "stk:clarinet", "stk:brass", "stk:bowed", "stk:sitar", "stk:stif_karp", "stk:banded_wg".
   - Soundpipe / Csound (`style=soundpipe`): "sp:fof_choir", "sp:gbuzz", "sp:pdhalf", "sp:widesaw", "sp:bar_model", "sp:drip_water".
   - Drum Kit (`style=grid`): "tenuto_808_kit" (tokens: k, s, cp, rim, h, oh, lt, mt, ht, cr, rd).
3. Use `measure 1 { ... }`, `measure 2 { ... }` for metered bars, OR non-measure containers (`flow { ... }`, `timeline { ... }`, `loop 5.3s repeats=3 { ... }`, `box seed=42 until=@cue { ... }`) with chronometric durations (`:350ms`, `:2.5s`, `:open`), `%anchor`/`@anchor+250ms`, and `<( ... )>` sustain-liaisons.
4. CRITICAL MEASURE MATH: In 4/4 time, every track/voice line inside a single `measure N` block MUST sum to exactly 4 quarter-note beats (1 whole note = :1, two :2 notes, four :4 notes, eight :8 notes, or sixteen :16 notes). When attaching a modifier to a dotted duration (`:2.`, `:4.`, `:8.`), write two dots (`a4:2..mp.legato`).
5. Pattern Combinators, Orchestral Engine, Dubstep DSP & Expressive Modifiers: `meta @{ seating: "american"|"european", soundfont_tier: "auto" }`, `.fx(concert_hall, @{ seating: "european", mix: 1.0 })`, `repeat N { ... }`, `fast N { ... }`, `slow N { ... }`, `rev { ... }`, `.ppp..fff`, `.fp`, `.sfz`, `.rfz`, `.subp`, `.niente`, `.expr(35, 95)`, `.stacc`, `.spicc`, `.legato`, `.sul_pont`, `.sul_tasto`, `.col_legno`, `.harmonics`, `.flutter`, `.portamento`, `.vib`, `.non_vib`, `.con_sord`, `.straight_mute`, `.cup_mute`, `.harmon_mute`, `.stopped`, `.cresc`, `.dim`, `.glide(180ms)`, `.detune(75%, 0.2..0.85)`, `.filter(600, 4200)`, `.open_voice`, `.rootless`, `.plane("m9")`, `.lpg("both", 360ms)`, `.timbre(70%)`, `.structure(65%)`, `.damping(80%)`, `.jawari(75%)`, `.breath(65%)`, `.jet(52%)`, `.pdhalf(75%)`, `.gbuzz(70%)`, `.fof("a")`, `.rlpf(2400, 1.8)`, `.dfm1(1800, 2.5)`, `.disperser(24, 220, 75%)`, `.freq_shift(45, 55%)`, `.chord_res("F", "min9", 85%)`, `.lr4_lowpass(100)`, `.lr4_highpass(100)`, `.ply(2)`, `.degrade(25%)`, `.galactic(45%)`, `.dattorro(38%)`, `.paulstretch(4.0)`, `.totape(50%)`, `.fdn_reverb(40%)`.
```
