/**
 * src/audio/orchestra/SfzManifestTypes.ts
 * Canonical SFZ-subset manifest, region schema, TS5P Int16 PCM binary constants,
 * strict permissive license allowlist (CC0-1.0 / CC-BY-3.0), and validators.
 *
 * ZERO `const enum` declarations (`isolatedModules: true`).
 */

import type { OrchestralFamily, SfzZoneSpec } from './types';

export const SFZ_SCHEMA_VERSION = '1.0.0' as const;
export const TS5P_MAGIC = 0x50355354; // 'TS5P' little-endian
export const TS5P_HEADER_BYTES = 32;
export const TS5P_FORMAT_VERSION = 1;

export const TS5P_FLAG = {
  PRE_SKIP_TRIMMED: 1 << 0,
  DITHERED: 1 << 1,
  IS_PROCEDURAL: 1 << 2,
} as const;

export type SfzTriggerMode = 'attack' | 'release';

export type SfzLoopMode =
  | 'no_loop'
  | 'one_shot'
  | 'loop_continuous'
  | 'loop_sustain';

export type SfzOffMode = 'fast' | 'normal';

export type SfzCrossfadeCurve = 'power' | 'gain';

export type SfzAudioCodec =
  | 'opus'
  | 'flac'
  | 'ogg'
  | 'wav'
  | 'pcm16'
  | 'ts5p'
  | 'procedural';

export type SfzInstrumentFamily = OrchestralFamily;

/** Strict allowlisted SPDX licenses for Tenuto v5.7.2 orchestral packs. */
export type SfzAllowedLicenseId = 'CC0-1.0' | 'CC-BY-3.0';

export const ALLOWED_SFZ_LICENSES: readonly SfzAllowedLicenseId[] = [
  'CC0-1.0',
  'CC-BY-3.0',
] as const;

export type SfzAllowedLibraryId =
  | 'VSCO-2-CE'
  | 'VCSL'
  | 'Salamander-Grand-Piano'
  | 'Tenuto-Procedural';

export const ALLOWED_SFZ_LIBRARIES: readonly SfzAllowedLibraryId[] = [
  'VSCO-2-CE',
  'VCSL',
  'Salamander-Grand-Piano',
  'Tenuto-Procedural',
] as const;

export interface SfzSourceAttribution {
  library: SfzAllowedLibraryId;
  license: SfzAllowedLicenseId;
  author: string;
  sourceUrl: string;
  attributionText: string;
  licenseUrl?: string;
  adaptationNote?: string;
}

/**
 * Full SFZ-subset region definition.
 * All sample indices (`offset`, `loop_start`, `loop_end`) are in POST-TRIM PCM frames.
 * `loop_end` is strictly EXCLUSIVE (`0 <= loop_start < loop_end <= frameCount`, `L = loop_end - loop_start`).
 */
export interface SfzRegion {
  /** Deterministic unique region identifier within an instrument manifest. */
  id: string;
  /** Asset URI relative to pack base, or `procedural://<instrument>/<layer>/<midi>`. */
  sample: string;
  codec: SfzAudioCodec;
  /** SHA-256 hex digest of the encoded asset (or procedural parameter hash). */
  sha256: string;
  /** Source sample rate in Hz (e.g. 44100 or 48000). */
  sampleRate: number;
  /** Channel count (1 = mono, 2 = stereo). */
  channels: 1 | 2;
  /** Post-trim frame count (optional before decode, populated by pack builder). */
  frameCount?: number;
  /**
   * Codec pre-skip padding samples to strip immediately after decode when decoder did not strip them
   * (e.g. 312 for 48 kHz Opus; 0 for raw PCM/TS5P/FLAC).
   */
  pre_skip_samples: number;

  // --- Key & Pitch Mapping ---
  /** Lowest MIDI note triggered by this region (0..127, default 0). */
  lokey: number;
  /** Highest MIDI note triggered by this region (0..127, default 127). */
  hikey: number;
  /** Native MIDI root pitch of the sample (0..127, default 60). */
  pitch_keycenter: number;
  /** Coarse pitch transpose in semitones (default 0). */
  transpose?: number;
  /** Fine tuning offset in cents (default 0). */
  tune: number;

  // --- Velocity Mapping ---
  /** Minimum MIDI velocity (0..127, default 0). */
  lovel: number;
  /** Maximum MIDI velocity (0..127, default 127). */
  hivel: number;
  /** Velocity-to-amplitude tracking in SFZ percent `0..100` (default 100). */
  amp_veltrack?: number;

  // --- CC1 Dynamic Crossfade (Equal-Power cos/sin) ---
  /** CC1 fade-in start (0..127, default 0). */
  xfin_locc1: number;
  /** CC1 fade-in full level (0..127, default 0 -> no fade-in ramp). */
  xfin_hicc1: number;
  /** CC1 fade-out start (0..127, default 127 -> no fade-out ramp). */
  xfout_locc1: number;
  /** CC1 fade-out silence (0..127, default 127). */
  xfout_hicc1: number;
  /** Crossfade law (default `'power'` -> cos/sin equal-power). */
  xf_cccurve?: SfzCrossfadeCurve;
  /** Optional dynamic layer index (0 = pp, 1 = mf, 2 = ff). */
  layerIndex?: number;
  /** Integer phase-alignment shift applied during offline pack build. */
  phaseAlignOffsetSamples?: number;

  // --- Round-Robin Sequencing ---
  /** Total steps in RR cycle (>= 1, default 1). */
  seq_length: number;
  /** 1-based RR position (1..seq_length, default 1). */
  seq_position: number;

  // --- Keyswitching ---
  /** Optional keyswitch range low key (0..127). */
  sw_lokey?: number;
  /** Optional keyswitch range high key (0..127). */
  sw_hikey?: number;
  /** Keyswitch MIDI note required to activate this region (0..127). Undefined = wildcard. */
  sw_last?: number;
  /** Optional semantic articulation label (e.g. `'sustain'`, `'staccato'`, `'pizzicato'`). */
  articulation?: string;

  // --- Exclusive / Choke Groups & Trigger ---
  /** Choke group ID this region belongs to (`> 0`; `<= 0` or undefined means none). */
  group?: number;
  /** Choke group ID that cuts off voices of this region when triggered (`> 0`). */
  off_by?: number;
  /** Choke fade behavior: `'fast'` (8 ms click-free fade, default) or `'normal'` (ampeg_release). */
  off_mode?: SfzOffMode;
  /** `'attack'` (noteOn, default) or `'release'` (noteOff release sample). */
  trigger: SfzTriggerMode;
  /** Release-trigger attenuation in dB/sec of held note duration (default 0). */
  rt_decay?: number;

  // --- Playback & Loop Points (Post-Trim Frame Indices; loop_end is EXCLUSIVE) ---
  loop_mode: SfzLoopMode;
  /** Loop start frame index (>= 0 when looped). */
  loop_start?: number;
  /** Exclusive loop end frame index (`0 <= loop_start < loop_end <= frameCount`). */
  loop_end?: number;
  /** Equal-power loop wraparound crossfade length in samples (default 1024, clamped <= loopLen/4). */
  loop_crossfade_samples?: number;
  /** Sample start offset in post-trim frames (>= 0, default 0). */
  offset: number;

  // --- Amplitude Envelope (SFZ ampeg_*) ---
  /** Attack time in seconds (>= 0, default 0.005). */
  ampeg_attack: number;
  /** Hold time in seconds (>= 0, default 0). */
  ampeg_hold: number;
  /** Decay time in seconds (>= 0, default 0). */
  ampeg_decay: number;
  /** Sustain level in SFZ percent `0..100` (default 100 -> 1.0 linear). */
  ampeg_sustain: number;
  /** Release time in seconds (>= 0 in schema, clamped >= 0.002 at runtime, default 0.15). */
  ampeg_release: number;
  /**
   * Velocity-to-attack modulation in seconds (SFZ convention:
   * `effectiveAttack = max(0, ampeg_attack + (vel / 127) * ampeg_vel2attack)`).
   * Negative values sharpen attack at high velocity. Default 0.
   */
  ampeg_vel2attack: number;

  // --- Gain & Pan ---
  /** Region gain trim in dB (default 0 -> 1.0 linear). */
  volume: number;
  /** Stereo pan in SFZ range `-100..+100` (0 = center). */
  pan: number;
}

export interface SfzArticulationDef {
  swKey?: number;
  label: string;
  defaultLoopMode?: SfzLoopMode;
}

export interface SfzInstrumentManifest {
  schemaVersion: typeof SFZ_SCHEMA_VERSION;
  packVersion: string;
  instrumentId: string;
  displayName: string;
  family: SfzInstrumentFamily;
  isEnsembleSection: boolean;
  isSustaining: boolean;
  defaultSampleRate: number;
  sw_lokey?: number;
  sw_hikey?: number;
  sw_default?: number;
  articulations: Record<string, SfzArticulationDef>;
  attribution: SfzSourceAttribution;
  regions: SfzRegion[];
  /** SHA-256 hex digest over canonical serialized regions + metadata. */
  sha256: string;
}

export interface SfzPackInstrumentEntry {
  instrumentId: string;
  manifestPath: string;
  family: SfzInstrumentFamily;
  regionCount: number;
  totalBytes: number;
  sha256: string;
  attribution: SfzSourceAttribution;
}

export interface SfzPackManifest {
  schemaVersion: typeof SFZ_SCHEMA_VERSION;
  packVersion: string;
  generatedAt: string;
  sampleRate: number;
  format: 'ts5p' | 'opus' | 'wav';
  instruments: Record<string, SfzPackInstrumentEntry>;
  /** Map of relative path -> SHA-256 hex digest for every emitted file. */
  checksums: Record<string, string>;
  licenseAudit: {
    passed: true;
    allowedLicenses: SfzAllowedLicenseId[];
    rejectedCount: 0;
  };
}

/** Decoded & trimmed compact Int16 PCM sample stored in OpfsSampleCache and read by SfzSampleEngine. */
export interface CompactInt16Sample {
  sampleRate: number;
  channels: 1 | 2;
  frameCount: number;
  /** Planar left (or mono) channel Int16 PCM. */
  left: Int16Array;
  /** Planar right channel Int16 PCM, or `null` for mono samples. */
  right: Int16Array | null;
  /** Post-trim loop start frame index, or -1 if unlooped. */
  loopStart: number;
  /** Exclusive post-trim loop end frame index (`loopStart < loopEnd <= frameCount`), or -1 if unlooped. */
  loopEnd: number;
  preSkipTrimmed: boolean;
  dithered: boolean;
  isProcedural: boolean;
  /** Exact heap footprint in bytes: `left.byteLength + (right ? right.byteLength : 0)`. */
  byteLength: number;
}

export function isAllowedLicense(license: string): license is SfzAllowedLicenseId {
  return license === 'CC0-1.0' || license === 'CC-BY-3.0';
}

export function isAllowedLibrary(library: string): library is SfzAllowedLibraryId {
  return (
    library === 'VSCO-2-CE' ||
    library === 'VCSL' ||
    library === 'Salamander-Grand-Piano' ||
    library === 'Tenuto-Procedural'
  );
}

/**
 * Fills all SFZ-subset defaults cleanly and ensures monotonic crossfade bounds.
 */
export function createDefaultSfzRegion(
  partial: Partial<SfzRegion> & Pick<SfzRegion, 'id' | 'sample'>
): SfzRegion {
  const xfinLo = partial.xfin_locc1 ?? 0;
  const xfinHi = partial.xfin_hicc1 ?? (xfinLo > 0 ? xfinLo : 0);
  const xfoutLo = partial.xfout_locc1 ?? 127;
  const xfoutHi = partial.xfout_hicc1 ?? (xfoutLo < 127 ? 127 : 127);

  return {
    id: partial.id,
    sample: partial.sample,
    codec: partial.codec ?? 'ts5p',
    sha256: partial.sha256 ?? '',
    sampleRate: partial.sampleRate ?? 48000,
    channels: partial.channels ?? 1,
    frameCount: partial.frameCount,
    pre_skip_samples: partial.pre_skip_samples ?? 0,
    lokey: partial.lokey ?? 0,
    hikey: partial.hikey ?? 127,
    pitch_keycenter: partial.pitch_keycenter ?? 60,
    transpose: partial.transpose ?? 0,
    tune: partial.tune ?? 0,
    lovel: partial.lovel ?? 0,
    hivel: partial.hivel ?? 127,
    amp_veltrack: partial.amp_veltrack ?? 100,
    xfin_locc1: xfinLo,
    xfin_hicc1: xfinHi,
    xfout_locc1: xfoutLo,
    xfout_hicc1: xfoutHi,
    xf_cccurve: partial.xf_cccurve ?? 'power',
    layerIndex: partial.layerIndex,
    phaseAlignOffsetSamples: partial.phaseAlignOffsetSamples,
    seq_length: partial.seq_length ?? 1,
    seq_position: partial.seq_position ?? 1,
    sw_lokey: partial.sw_lokey,
    sw_hikey: partial.sw_hikey,
    sw_last: partial.sw_last,
    articulation: partial.articulation,
    group: partial.group,
    off_by: partial.off_by,
    off_mode: partial.off_mode ?? 'fast',
    trigger: partial.trigger ?? 'attack',
    rt_decay: partial.rt_decay ?? 0,
    loop_mode: partial.loop_mode ?? 'no_loop',
    loop_start: partial.loop_start,
    loop_end: partial.loop_end,
    loop_crossfade_samples: partial.loop_crossfade_samples,
    offset: partial.offset ?? 0,
    ampeg_attack: partial.ampeg_attack ?? 0.005,
    ampeg_hold: partial.ampeg_hold ?? 0,
    ampeg_decay: partial.ampeg_decay ?? 0,
    ampeg_sustain: partial.ampeg_sustain ?? 100,
    ampeg_release: partial.ampeg_release ?? 0.15,
    ampeg_vel2attack: partial.ampeg_vel2attack ?? 0,
    volume: partial.volume ?? 0,
    pan: partial.pan ?? 0,
  };
}

/**
 * Validates an SfzRegion against strict SFZ-subset invariants (including V-02, V-03, V-08).
 * Returns an array of human-readable error strings (empty array = valid).
 */
export function validateSfzRegion(region: SfzRegion): string[] {
  const errors: string[] = [];

  if (!region.id || typeof region.id !== 'string') {
    errors.push('Region id must be a non-empty string.');
  }
  if (!region.sample || typeof region.sample !== 'string') {
    errors.push(`Region ${region.id}: sample path must be a non-empty string.`);
  }
  if (!Number.isFinite(region.sampleRate) || region.sampleRate <= 0) {
    errors.push(`Region ${region.id}: sampleRate must be > 0.`);
  }
  if (region.channels !== 1 && region.channels !== 2) {
    errors.push(`Region ${region.id}: channels must be 1 or 2.`);
  }
  if (!Number.isFinite(region.pre_skip_samples) || region.pre_skip_samples < 0) {
    errors.push(`Region ${region.id}: pre_skip_samples must be >= 0.`);
  }
  if (region.lokey < 0 || region.lokey > 127 || region.hikey < 0 || region.hikey > 127) {
    errors.push(`Region ${region.id}: lokey/hikey must be within 0..127.`);
  }
  if (region.lokey > region.hikey) {
    errors.push(`Region ${region.id}: lokey (${region.lokey}) > hikey (${region.hikey}).`);
  }
  if (region.pitch_keycenter < 0 || region.pitch_keycenter > 127) {
    errors.push(`Region ${region.id}: pitch_keycenter must be within 0..127.`);
  }
  if (region.lovel < 0 || region.lovel > 127 || region.hivel < 0 || region.hivel > 127) {
    errors.push(`Region ${region.id}: lovel/hivel must be within 0..127.`);
  }
  if (region.lovel > region.hivel) {
    errors.push(`Region ${region.id}: lovel (${region.lovel}) > hivel (${region.hivel}).`);
  }
  if (
    region.xfin_locc1 < 0 ||
    region.xfin_locc1 > 127 ||
    region.xfin_hicc1 < 0 ||
    region.xfin_hicc1 > 127 ||
    region.xfin_locc1 > region.xfin_hicc1
  ) {
    errors.push(
      `Region ${region.id}: invalid CC1 fade-in bounds [${region.xfin_locc1}, ${region.xfin_hicc1}].`
    );
  }
  if (
    region.xfout_locc1 < 0 ||
    region.xfout_locc1 > 127 ||
    region.xfout_hicc1 < 0 ||
    region.xfout_hicc1 > 127 ||
    region.xfout_locc1 > region.xfout_hicc1
  ) {
    errors.push(
      `Region ${region.id}: invalid CC1 fade-out bounds [${region.xfout_locc1}, ${region.xfout_hicc1}].`
    );
  }
  if (!Number.isInteger(region.seq_length) || region.seq_length < 1) {
    errors.push(`Region ${region.id}: seq_length must be an integer >= 1.`);
  }
  if (
    !Number.isInteger(region.seq_position) ||
    region.seq_position < 1 ||
    region.seq_position > region.seq_length
  ) {
    errors.push(
      `Region ${region.id}: seq_position (${region.seq_position}) must be in 1..${region.seq_length}.`
    );
  }
  if (
    region.sw_lokey !== undefined &&
    region.sw_hikey !== undefined &&
    region.sw_lokey > region.sw_hikey
  ) {
    errors.push(`Region ${region.id}: sw_lokey (${region.sw_lokey}) > sw_hikey (${region.sw_hikey}).`);
  }
  if (region.trigger !== 'attack' && region.trigger !== 'release') {
    errors.push(`Region ${region.id}: trigger must be 'attack' or 'release'.`);
  }
  if (region.loop_mode === 'loop_continuous' || region.loop_mode === 'loop_sustain') {
    const ls = region.loop_start ?? -1;
    const le = region.loop_end ?? -1;
    if (ls < 0 || le <= ls) {
      errors.push(
        `Region ${region.id}: looped region requires 0 <= loop_start (${ls}) < loop_end (${le}).`
      );
    }
    if (region.frameCount !== undefined && le > region.frameCount) {
      errors.push(
        `Region ${region.id}: exclusive loop_end (${le}) exceeds frameCount (${region.frameCount}).`
      );
    }
  }
  if (!Number.isFinite(region.offset) || region.offset < 0) {
    errors.push(`Region ${region.id}: offset must be >= 0.`);
  }
  if (!Number.isFinite(region.ampeg_attack) || region.ampeg_attack < 0) {
    errors.push(`Region ${region.id}: ampeg_attack must be >= 0.`);
  }
  if (!Number.isFinite(region.ampeg_hold) || region.ampeg_hold < 0) {
    errors.push(`Region ${region.id}: ampeg_hold must be >= 0.`);
  }
  if (!Number.isFinite(region.ampeg_decay) || region.ampeg_decay < 0) {
    errors.push(`Region ${region.id}: ampeg_decay must be >= 0.`);
  }
  if (!Number.isFinite(region.ampeg_sustain) || region.ampeg_sustain < 0 || region.ampeg_sustain > 100) {
    errors.push(`Region ${region.id}: ampeg_sustain must be in 0..100.`);
  }
  if (!Number.isFinite(region.ampeg_release) || region.ampeg_release < 0) {
    errors.push(`Region ${region.id}: ampeg_release must be >= 0.`);
  }
  if (!Number.isFinite(region.pan) || region.pan < -100 || region.pan > 100) {
    errors.push(`Region ${region.id}: pan must be in -100..+100.`);
  }

  return errors;
}

/**
 * Validates an instrument manifest (including strict license allowlist).
 */
export function validateSfzInstrumentManifest(manifest: SfzInstrumentManifest): string[] {
  const errors: string[] = [];
  if (manifest.schemaVersion !== SFZ_SCHEMA_VERSION) {
    errors.push(`Unsupported SFZ schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  if (!manifest.instrumentId) {
    errors.push('Manifest instrumentId is required.');
  }
  if (!isAllowedLicense(manifest.attribution.license)) {
    errors.push(`Disallowed license: ${String(manifest.attribution.license)}`);
  }
  if (!isAllowedLibrary(manifest.attribution.library)) {
    errors.push(`Disallowed library: ${String(manifest.attribution.library)}`);
  }
  if (!Array.isArray(manifest.regions) || manifest.regions.length === 0) {
    errors.push(`Manifest ${manifest.instrumentId} must contain at least one region.`);
  } else {
    for (const region of manifest.regions) {
      errors.push(...validateSfzRegion(region));
    }
  }
  return errors;
}

/**
 * Converts a canonical `SfzZoneSpec` (from `./types`) to a normalized `SfzRegion`.
 */
export function sfzZoneSpecToRegion(spec: SfzZoneSpec, sampleUri?: string): SfzRegion {
  return createDefaultSfzRegion({
    id: spec.id,
    sample: sampleUri ?? `procedural://${spec.instrument}/${spec.id}`,
    codec: 'ts5p',
    sampleRate: spec.sampleRate,
    channels: spec.channels,
    lokey: spec.lokey,
    hikey: spec.hikey,
    pitch_keycenter: spec.pitchKeycenter,
    lovel: spec.lovel,
    hivel: spec.hivel,
    xfin_locc1: spec.xfinLocc1 ?? 0,
    xfout_locc1: spec.xfoutLocc1 ?? 127,
    seq_length: spec.seqLength ?? 1,
    seq_position: spec.seqPosition ?? 1,
    sw_lokey: spec.swLokey,
    sw_hikey: spec.swHikey,
    sw_last: spec.swLast,
    group: spec.group,
    off_by: spec.offBy,
    trigger: spec.trigger,
    loop_mode: spec.loopMode,
    loop_start: spec.loopStart,
    loop_end: spec.loopEnd,
    offset: spec.offset ?? 0,
    pre_skip_samples: spec.preSkipSamples ?? 0,
    ampeg_attack: spec.ampegAttack,
    ampeg_hold: spec.ampegHold ?? 0,
    ampeg_decay: spec.ampegDecay,
    ampeg_sustain: spec.ampegSustain,
    ampeg_release: spec.ampegRelease,
    tune: spec.tuneCents,
    volume: spec.volumeDb,
    pan: spec.pan,
  });
}
