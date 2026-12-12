# Third-Party Notices & Permissive License Attributions

**Tenuto Studio 5 (`v5.7.2`)** — Clean-Room Permissive Attribution Matrix

Tenuto Studio 5 ships exclusively with permissive open-source software and audio/sample libraries. Every runtime dependency, optional SoundFont bank, SFZ pack allowlist source, and acoustic reference is audited against a strict permissive-only license policy.

---

## Permissive Attribution Matrix

| Section | Component / Asset | Version / Edition | License (SPDX) | Copyright / Author | Distribution & Attribution Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Tier 1 SoundFont Engine (npm Runtime Dependencies)** | `spessasynth_core` | `^4.4.15` | `Apache-2.0` | Spessa / spessasus contributors | Pure TypeScript SF2/SF3 parser & deterministic PCM renderer (`SpessaSynthAdapter`). Full Apache-2.0 notice included below (`https://www.apache.org/licenses/LICENSE-2.0`). |
| | `spessasynth_lib` | `^4.4.13` | `Apache-2.0` | Spessa / spessasus contributors | Optional real-time `AudioWorklet` synthesizer (`WorkletSynthesizer`), loaded lazily via Blob URL without COOP/COEP headers. Full Apache-2.0 notice included below. |
| **2. Tier 1 Optional On-Demand SoundFont Banks & Legacy GM Fallback** | `MS Basic.sf3` | `v4.4.4` (MuseScore 4 Default) | `MIT` | MuseScore BVBA & `MS Basic_License.md` contributors (S. Christian Collins, Frank Wen, Michael Cowgill, et al.) | Optional on-demand client download cached locally in OPFS/CacheStorage/IndexedDB (not bundled in Electron installers). License: `https://opensource.org/licenses/MIT`. |
| | `GeneralUser GS` | `v2.0.3` | `GeneralUser GS License v2.0` (Permissive) | S. Christian Collins | Optional on-demand permissive commercial/private SoundFont bank (not bundled in Electron installers); copyright and attribution preserved per S. Christian Collins' GeneralUser GS License v2.0. |
| | `FluidR3_GM` (via `gleitz/midi-js-soundfonts`) | GM Bank | `MIT` (wrapper) / Permissive `FluidR3_GM` (`MIT` / `CC-BY-3.0`) | Frank Wen & Benjamin Gleitzman (`midi-js-soundfonts`) | Optional legacy per-note GM fallback CDN (`SoundfontLibrary.ts`) cached in bounded Int16 RAM (`<= 72 MiB`). License: `https://opensource.org/licenses/MIT`. |
| **3. Tier 2 Permissive Orchestral Sample Libraries (Offline Pack Builder Allowlist)** | `VSCO 2 Community Edition (CE)` | `1.1+` | `CC0-1.0` (Public Domain) | Versilian Studios (Sam Gossner) | Strictly allowlisted in `scripts/build_orchestra_pack.mjs` (`VSCO-2-CE`). Zero attribution restriction; credited for transparency. |
| | `Versilian Community Sample Library (VCSL)` | `1.0+` | `CC0-1.0` (Public Domain) | Versilian Studios & community contributors | Strictly allowlisted in `scripts/build_orchestra_pack.mjs` (`VCSL`). Zero attribution restriction; credited for transparency. |
| | `Salamander Grand Piano` | `V3` | `CC-BY-3.0` | Alexander Holm | **Mandatory Attribution:** *"Salamander Grand Piano by Alexander Holm, licensed under Creative Commons Attribution 3.0 Unported (`CC-BY-3.0`, `https://creativecommons.org/licenses/by/3.0/`). Converted/quantized to Int16 PCM / TS5P when packed."* Automatically emitted into `ATTRIBUTION.txt` by `scripts/build_orchestra_pack.mjs`. |
| **4. Concert Hall Acoustic & Impulse Response References** | Tenuto Native Shoebox ISM + ISO 9613-1 True Stereo ER + Signalsmith 4×4 Hadamard FDN | `v5.7.2` | `MIT` | Tenuto Studio 5 | Synthesized procedurally in pure TypeScript (`ConcertHallStage.ts` & `AbletonAudioFxEngine.ts`); zero third-party IR binaries required. |
| | OpenAIR (Open Acoustic Impulse Response Library — User-Imported Reference Only) | — | `CC-BY-4.0` (selected permissive subsets only) | University of York AudioLab & individual recordists | **Not bundled.** User-imported external concert-hall IR reference only (`https://creativecommons.org/licenses/by/4.0/`). Only `CC-BY-4.0` or `CC0-1.0` entries are compatible (any ShareAlike or NonCommercial entries are incompatible). |
| **5. Permissive DSP Heritage & Web Platform Ecosystem** | Signalsmith DSP, Airwindows, `chowdsp_utils`, Soundpipe, Electro-Smith DaisySP, Mutable Instruments, Stanford CCRMA STK, React 19, PixiJS 8, Monaco Editor (`@monaco-editor/react`), Vite 6, Tailwind CSS 4, Express, Vitest 4, `dotenv`, `lucide-react` | Per `package.json` | `MIT` / `BSD-3-Clause` / `BSD-2-Clause` / `ISC` / `Apache-2.0` | Respective upstream authors (`chowdsp_utils`: `BSD-3-Clause`; `dotenv`: `BSD-2-Clause`; `lucide-react`: `ISC`) | Native clean-room TypeScript DSP algorithms and strictly permissive npm runtime/development packages (`package.json`). |

---

## Clean-Room Protocol & Specification Interoperability

Tenuto Studio 5 implements **OSC 1.1 binary packet encoding (`/s_new`, `#bundle`)**, **`.scd` (`SynthDef` + `Pbind`) text export**, **Strudel / TidalCycles mini-notation export**, **MusicXML 4.0**, **MEI v5.1**, **MIDI 2.0 JR / SMF2**, and **Faust `.dsp` export** via 100% clean-room TypeScript implementations of public wire formats and UGen parameter schemas only. Zero upstream copyleft source code or binaries are bundled or derived.

---

## Apache-2.0 License Notice (`spessasynth_core` & `spessasynth_lib`)

Tenuto Studio 5 includes `spessasynth_core` (`^4.4.15`) and `spessasynth_lib` (`^4.4.13`) by Spessa / spessasus contributors, licensed under the **Apache License, Version 2.0**:

- Upstream repositories: `https://github.com/spessasus/spessasynth_core` and `https://github.com/spessasus/spessasynth_lib`
- Canonical License Text: **https://www.apache.org/licenses/LICENSE-2.0**

```text
Copyright (c) Spessa / spessasus contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

---

## License Compliance & Clean-Room Exclusion Policy

- **Permitted Licenses:** Tenuto Studio 5 `v5.7.2` ships **exclusively** with permissive licenses (`MIT`, `Apache-2.0`, `BSD-3-Clause`, `BSD-2-Clause`, `ISC`, `CC0-1.0`, `CC-BY-3.0`, `CC-BY-4.0`, and `GeneralUser GS License v2.0`).
- **Strictly Prohibited & Automatically Rejected:** Copyleft licenses (`GPL`, `LGPL`, `AGPL`), ShareAlike (`CC-BY-SA`, including `MusyngKite`), NonCommercial (`CC-BY-NC`), NoDerivatives (`CC-BY-ND`), and restricted third-party sample or impulse-response collections (including Philharmonia Orchestra samples and EchoThief impulse responses) are **never** bundled, fetched at runtime, or accepted by the sample pack pipeline.
- **Automated Enforcement:** `scripts/build_orchestra_pack.mjs` runs `validateLicenseMetadata` prior to audio processing and aborts with exit code `2` on any non-allowlisted license or library. `tests/documentation_integrity.test.ts` and `tests/orchestra_engine_and_perf.test.ts` continuously enforce this firewall in CI.
