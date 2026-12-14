# TENUTO STUDIO 5 (`v5.8.2`)

Declarative code-to-music DAW, Three-Tier Hybrid Orchestral & Multi-Engine Synthesizer Workstation, and 60+ FPS scrolling score player built around the **Tenuto 5.0 / 6.0** DSL (`.ten`).

- **Live Web App:** [tenuto-studio-5-production.up.railway.app](https://tenuto-studio-5-production.up.railway.app/)
- **Grammar & Prompt Guide:** [`TENUTO_GRAMMAR.md`](./TENUTO_GRAMMAR.md)
- **Composition Manual & Blueprints:** [`Definitive Guide to Tenuto Composition.md`](./Definitive%20Guide%20to%20Tenuto%20Composition.md)
- **Third-Party Licenses:** [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)

## Overview

In Tenuto Studio 5, `.ten` source code is the single source of truth:

- **Bi-Directional Editing:** Editing code updates all four views (`Piano Roll`, `Tab / Chord Flow`, `Session View`, `Arrangement View`) and three docks (`Mixer`, `Devices`, `Inspector`), and visual edits surgically patch the exact character range in the Monaco editor without losing comments or formatting.
- **Multi-Engine Audio:**
  - **Three-Tier Hybrid Orchestra (`style=standard`):** Tier 1 SF2/SF3 playback via Apache-2.0 `SpessaSynth` (`MS Basic.sf3` / `GeneralUser GS v2.0.3` / user SoundFont uploads), Tier 2 SFZ-Subset Int16 multi-samples with OPFS/Cache/IDB caching, and Tier 3 zero-alloc acoustic DSP (5-mute bank, SATB Singer's Formant, harp sympathetic resonance, Concert Hall 4-tap ISM + ISO 9613-1 air absorption + True Stereo reverb).
  - **Synthesizers & Waveguides:** Continuous analog/hybrid synths (`style=synth`), SuperCollider UGen graphs (`sc:*`), Eurorack Plaits/Rings/Clouds (`mi:*`), DaisySP & Stanford STK physical waveguides (`daisy:*`, `stk:*`), Soundpipe/Csound (`sp:*`), Vocal Simpler (`style=simpler`), and 128-pad Drum Rack (`style=grid`).
  - **42+ Audio Effects:** Track, group, return, and per-note `.fx(...)` including OTT, phase disperser, frequency shifter, chord resonator, LR-4 crossover, Ghost VCA sidechain, 20-band talking vocoder, Signalsmith FDN/stretch/chorus, Airwindows, Dattorro plate, PaulStretch, ChowTape, and mastering outboard processors.
- **Dual-Domain Time:** Metrical `measure N`, unmetered `flow` (Solesmes neumes, Couperin liaisons, rubato), chronometric `timeline` (`:350ms`, `:4.5s`, `%anchor`/`@anchor`), phasing `loop`, and seeded aleatory `box` + `cue`.
- **Universal Export:** `.wav` (chunked streaming export), `.scd`, `.strudel`, `.musicxml`, and `.dsp`.

## Installation & Desktop Packaging

### macOS Desktop App (`.pkg`)

```bash
git clone https://github.com/alec-borman/Tenuto-Studio-5.git
cd Tenuto-Studio-5
npm install
npm run electron:build:mac
open release/"Tenuto Studio 5-5.8.2-arm64.pkg"
```

### Windows Desktop App (`.exe`)

```bash
git clone https://github.com/alec-borman/Tenuto-Studio-5.git
cd Tenuto-Studio-5
npm install
npm run electron:build:win
```

### Local Development & Verification

```bash
npm install
npm run dev           # Start dev server on http://localhost:3000
npm run clean:bloat   # Purge unreferenced paste dumps / bloat artifacts
npm run lint          # TypeScript check (tsc --noEmit)
npx vitest run        # Run Vitest suite
npm run build         # Build production bundle (see repomix.config.json for repo packing)
```

## Architecture

- `src/parser/` — Lexer, `DocumentParser`, `ASTSerializer`, `IncrementalCompiler`, `PitchEngine`, `TemporalEngine`
- `src/audio/` — `StudioAudioEngine`, `SoundfontLibrary`, `TenutoProcessor`, `AudioRingBuffer`, `VoiceBakePool`, `AutomationEngine`, `GrooveEngine`, `FollowActionEngine`, `SpatialAudioMatrix`, `PhonemeEngine`
- `src/audio/orchestra/` — `SpessaSynthAdapter`, `OrchestralEngineCore`, `SfzSampleEngine`, `ConcertHallStage`, `OrchestralDynamicsDsp`, `PerformanceArticulationEngine`, `OpfsSampleCache`
- `src/audio/synths/`, `src/audio/fx/`, `src/audio/scsynth/`, `src/audio/eurorack/`, `src/audio/daisy/`, `src/audio/soundpipe/`, `src/audio/dubstep/`, `src/audio/export/` — Native DSP engines and exporters
- `src/components/` — `SplitWorkspace`, `Transport`, `CodeEditor`, `WebGPUCanvas`, `TabChordFlowView`, `SessionView`, `ArrangementView`, `Mixer`, `DeviceChainDock`, `Inspector`, `AutomationLaneEditor`, `PublishedSongsModal`
- `src/mutator/` — `TopologicalMutator`, `MidiTransformAndGeneratorEngine`
- `published/` — Versioned user compositions and revision diffs

## Release Highlights (`v5.8.2`)

- **Offset-Based Playback Scrubbing & Pause/Resume:** Replaced destructive sub-score slicing with zero-rebuild offset seeking (`playScore(score, startOffsetSec)`, `seekToSeconds`, `pause`) on the cached timeline, restoring SpessaSynth channel expression/pan/volume state at arbitrary offsets and adding a 60 FPS pointer-draggable Transport scrub bar with `M:SS / M:SS` clock readout.
- **Empty-Argument `.roll()` Modifier Support:** Fixed `ASTSerializer.parseModifiersToPhysics` so `.roll()` with empty parentheses resolves identically to bare `.roll` (`isRoll: true`, `rollMode: 'unmeasured'`, `tremolo: true`), enabling full `TimpaniRollEngine` expansion in both live playback and offline WAV export.
- **SpessaSynth Same-Pitch Re-Articulation & `.trem` Release Parity:** Fixed live WebAudio playback voice stacking and stuck sustained chords on overlapping same-pitch `.trem`/legato slices by releasing active voices immediately before same-pitch `noteOn` re-triggers in `dispatchSpessaLiveNote` and clamping overlapping same-pitch `noteOff` boundaries in `renderScoreInChunks`.
- 48-track SoundFont channel allocation (`addNewChannel()` beyond 16, skipping GM drum channel 9 for melodic tracks), isolated `.niente` CC11 fades, safe GM CC1 vibrato modulation, and concert hall return bus routing through Tier 1 SF3/SF2 SoundFonts.
- Real-time 60+ FPS virtualized Piano Roll & Tab/Chord Flow rendering, chunked streaming WAV export, and bounded Int16 SoundFont memory management.

## License

MIT — see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for bundled permissive library and sample attributions.
