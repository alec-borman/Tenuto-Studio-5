# Definitive Guide to Tenuto Composition (v5.7.6)

Tenuto Studio 5 compiles declarative `.ten` music code into real-time Web Audio playback, scrolling Piano Roll / Guitar Tab / Arrangement / Session views, and stereo WAV exports.

## Blueprint 1: Score Header & Meter
Start every document with `tenuto "5.0" { ... }` and a `meta @{ ... }` block specifying `title`, `tempo`, `time`, `key`, `scale`, and optional `seating` (`"american"` or `"european"`).

## Blueprint 2: Instrument Definitions
Declare each track with `def <id> "<Label>" style=<standard|synth|grid|tab> patch="<patch>"`. Orchestral tracks route automatically to the Tier 1 MIT `.sf3` SoundFont engine (`SpessaSynthAdapter`).

## Blueprint 3: Polyphonic Voices & Counterpoint
Use `<[ v1: ... | v2: ... ]>` to stack independent voices in a single measure—ideal for piano hands, divisi strings, and multi-lane drum kits.

## Blueprint 4: Dynamics, Hairpins & Expressive Articulations
Attach `.pp`–`.ff`, `.sfz`, `.niente`, `.legato`, `.stacc`, `.pizz`, `.trem`, `.con_sord`, and `.vib` directly to notes or chords.

## Blueprint 5: Chords, Voicing & Harmonic Motion
Group simultaneous pitches with `[c4 e4 g4 b4]:2`. Apply `.open_voice` to lift the inner 2nd-lowest voice up an octave (+12 semitones) without muddying the bass register, or `.arp` for strums.

## Blueprint 6: Continuous Synths, Glides & MPE
Route electronic tracks via `style=synth` (`analog`, `drift`, `operator`, `reese`, `warm_pad`, `sc:*`, `plaits:*`, `stk:*`, `sp:*`). Chain `.glide(180ms)` or `.mpe(@{bend: [...], slide: [...]})` for smooth portamento where unison and sub oscillators track pitch together.

## Blueprint 7: Drums, Grooves & Sidechain
Use `style=grid patch="drum_rack"` with tokens `k`, `s`, `h`, `oh`, `cp`, `t`, `cr` and repeat shorthand (`h:8 * 8`). Set `sidechain: "drums"` in `meta` and declare `groove` templates for swing.

## Blueprint 8: Audio FX Chains & Mixing
Attach track or note FX via `.fx(reverb, @{mix: 35})`, `eq_eight`, `compressor`, `delay`, `chorus`, `saturator`, `auto_filter`, `limiter`, and control levels, pan, mute, solo, groups, and sends in the Mixer dock.

## Blueprint 9: Multi-Movement Symphonies & Publishing
Organize long works with numbered `measure N { ... }` blocks, `locator` markers, and `tempoMap` changes. Publish versioned `.txt` snapshots in `published/` and compare revisions with `song-version-manager.mjs`.
