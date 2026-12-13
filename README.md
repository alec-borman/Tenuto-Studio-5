# TENUTO STUDIO 5 (`v5.7.6`)

Declarative code-to-music DAW and real-time score player powered by React, TypeScript, Vite, PixiJS, Monaco Editor, and **SpessaSynth** (Tier 1 MIT `.sf3`/`.sf2` orchestral synthesis + unified synth/FX engine).

## Key Features
- **Declarative `.ten` Compiler**: Full lexer, parser, polyphonic voice/chord compiler, tempo maps, microtuning, and live bidirectional AST mutator (`TENUTO_GRAMMAR.md`).
- **Tier 1 SF3 Orchestral Audio**: Auto-fetches and caches MIT `.sf3` SoundFonts in OPFS/CacheStorage/IndexedDB via `SpessaSynthAdapter` with 48+ MIDI channel allocation, live `AudioWorklet` playback, native `ConvolverNode` hall reverb, and offline WAV export.
- **Unified Synth & FX Engine**: Subtractive, FM, Reese, pad, physical-modeling, modular prefix (`sc:*`, `plaits:*`, `stk:*`, `sp:*`), and drum-rack synthesis paired with 29 audio FX devices.
- **Multi-View Studio**: Piano Roll (`WebGPUCanvas`), Guitar Tab & Chord Flow (`TabChordFlowView`), Arrangement Timeline, Session Clip Launcher, Mixer, Inspector, Device Chain, and Monaco Code Editor.
- **Versioned Song Publishing**: Track and diff published scores in `published/`.

## Commands
- `npm run dev` — Start Vite dev server on port 3000.
- `npm run build` — Build production bundle (including `spessasynth_processor.min.js`).
- `npm run lint` — Run TypeScript typecheck (`tsc --noEmit`).
- `npx vitest run` — Run offline test suite.
- `npm run electron:build:mac` / `npm run electron:build:win` — Package desktop builds (`electron-builder.json`).
- Repository packing rules are configured in `repomix.config.json`.
