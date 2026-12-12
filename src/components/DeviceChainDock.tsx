import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { CompiledScore, TrackDefinition } from '../parser/DocumentParser';
import { AbletonSynthSuite } from '../audio/synths/AbletonSynthSuite';
import {
  normalizeOrchestralTier,
  normalizeSeatingPreset,
  type OrchestralTelemetrySnapshot,
  type OrchestralTier,
  type ResolvedOrchestralTier,
  type SeatingPreset,
} from '../audio/orchestra/types';

export type DeviceSoundFontTierChoice = OrchestralTier;
export type DeviceSeatingToggleValue = SeatingPreset;

export interface LoadedSoundFontSummary {
  id: string;
  name: string;
  format: 'sf2' | 'sf3';
  byteLength: number;
  presetCount: number;
  source: 'builtin' | 'file' | 'url' | 'buffer';
}

export type DeviceTelemetryInput = OrchestralTelemetrySnapshot & {
  sampleRamMiB?: number;
  sampleRamCapMiB?: number;
};

export function toDeviceTierChoice(tier?: string): DeviceSoundFontTierChoice {
  return normalizeOrchestralTier(tier);
}

export function toCanonicalOrchestralTier(choice: string): OrchestralTier {
  return normalizeOrchestralTier(choice);
}

function resolveDisplayTier(
  tierInput: string | undefined,
  hasLoadedBank: boolean
): ResolvedOrchestralTier {
  const norm = normalizeOrchestralTier(tierInput);
  if (norm === 'spessasynth') return 'spessasynth';
  if (norm === 'procedural') return 'procedural';
  if (norm === 'sfz') return 'sfz';
  return hasLoadedBank ? 'spessasynth' : 'sfz';
}

function getTierBadgeMeta(tier: ResolvedOrchestralTier): { label: string; className: string } {
  switch (tier) {
    case 'spessasynth':
      return {
        label: 'T1 • SpessaSynth',
        className: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
      };
    case 'procedural':
      return {
        label: 'T3 • Acoustics DSP',
        className: 'bg-purple-500/20 text-purple-300 border-purple-500/40',
      };
    case 'sfz':
    default:
      return {
        label: 'T2 • SFZ Samples',
        className: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
      };
  }
}

export interface DeviceChainDockProps {
  score: CompiledScore | null;
  selectedTrackId?: string | null;
  onSelectTrack?: (trackId: string) => void;
  onUpdateAST: (payload: any) => void;
  // v5.7.2 optional orchestral engine controls
  isActive?: boolean;
  soundFontTier?: DeviceSoundFontTierChoice | string;
  onSoundFontTierChange?: (tier: DeviceSoundFontTierChoice) => void;
  seatingPreset?: SeatingPreset | string;
  onSeatingPresetChange?: (preset: DeviceSeatingToggleValue) => void;
  loadedSoundBank?: LoadedSoundFontSummary | null;
  soundFontUploadError?: string | null;
  isUploadingSoundFont?: boolean;
  onUploadSoundFont?: (file: File) => void | Promise<void>;
  onClearSoundFont?: () => void;
  getOrchestralTelemetry?: () => DeviceTelemetryInput;
  telemetry?: DeviceTelemetryInput;
}

const FALLBACK_TRACKS: TrackDefinition[] = [
  {
    id: 'pno',
    name: 'Grand Piano',
    style: 'standard',
    patch: 'salamander_grand',
    volume: 100,
    pan: 0,
    fx: [],
    fxChain: [],
  },
];

const DEFAULT_RAM_CAP_MIB = 72;

const PATCH_CATALOG = [
  {
    group: 'Studio Flagship Synths',
    options: [
      'supersaw',
      'reese_bass',
      'flutter_pad',
      'riser',
      'pluck_lead',
      'acid_lead',
      'wavetable',
      'operator',
      'meld',
      'drift',
      'analog',
      'collision',
      'tension',
      'electric',
      'granulator',
      'ribbon_cluster_8',
      'tape_nostalgia_pad',
      'cybernetic_eoc',
      'west_coast_200',
      'morph_analog_12',
      'vintage_ladder_8',
      'hybrid_motor_12',
      'binaural_hybrid_20',
      'saw_lead',
      'warm_pad',
      'string_pad',
      '808_sub',
    ],
  },
  {
    group: 'Keyboards & Mallets',
    options: [
      'salamander_grand',
      'acoustic_grand_piano',
      'electric_piano_1',
      'electric_piano_2',
      'harpsichord',
      'church_organ',
      'vibraphone',
      'marimba',
      'celesta',
    ],
  },
  {
    group: 'Orchestral Strings & Harp',
    options: [
      'violin',
      'viola',
      'cello',
      'contrabass',
      'string_ensemble_1',
      'chamber_strings',
      'pizzicato_strings',
      'orchestral_harp',
      'timpani',
    ],
  },
  {
    group: 'Winds, Brass & Choir',
    options: [
      'flute',
      'piccolo',
      'oboe',
      'english_horn',
      'clarinet',
      'bassoon',
      'french_horn',
      'trumpet',
      'trombone',
      'tuba',
      'brass_section',
      'choir_aahs',
      'voice_oohs',
    ],
  },
  {
    group: 'SuperCollider UGen Synths (scsynth)',
    options: [
      'sc:default',
      'sc:prophet',
      'sc:tb303',
      'sc:jp8000',
      'sc:modal_bell',
      'sc:klank_resonator',
      'sc:dx7_brass',
      'sc:formant_choir',
      'sc:karplus_pluck',
      'sc:gendy_stochastic',
      'sc:pulsar_train',
      'sc:hoover',
    ],
  },
  {
    group: 'Eurorack Macro & Modal Synths (mi:*)',
    options: [
      'mi:plaits_va',
      'mi:plaits_waveshaper',
      'mi:plaits_fm',
      'mi:plaits_grain',
      'mi:plaits_additive',
      'mi:plaits_swarm',
      'mi:plaits_chord',
      'mi:plaits_speech',
      'mi:plaits_karplus',
      'mi:plaits_modal',
      'mi:rings_sympathetic',
      'mi:clouds_texture',
    ],
  },
  { group: 'Drums & Percussion', options: ['tenuto_808_kit', 'taiko_drum'] },
];

const PRODUCER_RIG_PRESETS = [
  { id: 'supersaw', label: 'Supersaw Drop' },
  { id: 'reese_bass', label: 'Reese Sub' },
  { id: 'wavetable', label: 'Ultraviolet Glide' },
  { id: 'flutter_pad', label: 'Flutter Pad' },
];

const DEFAULT_MACRO_KEYS = [
  { key: 'cutoff', label: 'Filter Cutoff', defaultVal: 72 },
  { key: 'resonance', label: 'Resonance', defaultVal: 30 },
  { key: 'osc1_pos', label: 'Wave Pos 1', defaultVal: 50 },
  { key: 'unison', label: 'Unison Spread', defaultVal: 35 },
  { key: 'sub_level', label: 'Sub Gain', defaultVal: 40 },
  { key: 'attack', label: 'Env Attack', defaultVal: 20 },
  { key: 'decay', label: 'Env Decay', defaultVal: 55 },
  { key: 'env_to_pos', label: 'Env -> Morph', defaultVal: 45 },
];

const MACRO_PRESETS: Record<string, Record<string, number>> = {
  warm_analog: { cutoff: 58, resonance: 24, osc1_pos: 40, unison: 30 },
  bright_lead: { cutoff: 108, resonance: 45, osc1_pos: 82, unison: 65 },
  deep_sub: { cutoff: 34, resonance: 18, sub_level: 95, unison: 10 },
  heaven_supersaw: { cutoff: 112, resonance: 28, osc1_pos: 66, unison: 90, sub_level: 50 },
  reese_sub: { cutoff: 42, resonance: 35, sub_level: 92, unison: 75 },
  ultraviolet_glide: { cutoff: 78, resonance: 22, osc1_pos: 52, unison: 45 },
  flutter_chords: { cutoff: 84, resonance: 30, osc1_pos: 60, unison: 75 },
};

const FX_DEVICE_DEFAULTS: Record<string, Record<string, number | string>> = {
  eq_eight: { low_cut: 100, bell1_freq: 1200, bell1_db: 2.0, high_shelf_db: 1.5 },
  auto_filter: { cutoff: 2400, res: 0.4, drive: 3.0, mix: 1.0 },
  compressor: { threshold: -14, ratio: 4, attack: 10, release: 120 },
  glue_compressor: { threshold: -10, ratio: 4, makeup: 3, mix: 0.8 },
  multiband_dynamics: { amount: 0.5, low_gain: 2.0, high_gain: 2.5 },
  drum_buss: { drive: 0.35, crunch: 0.25, boom_amount: 0.45 },
  roar: { drive: 0.4, feedback: 0.2, mix: 0.85 },
  saturator: { drive: 6.0, mix: 0.8 },
  hybrid_reverb: { decay: 3.2, predelay: 18, mix: 0.45 },
  gated_reverb: { decay: 3.2, gate_ms: 160, threshold: -24, mix: 0.55 },
  tape_degrade: { wow_hz: 0.42, flutter_hz: 9.5, high_cut: 5200, drive: 0.32, mix: 1.0 },
  echo: { time: 0.375, feedback: 0.4, mix: 0.32 },
  reverb: { mix: 0.45, decay: 2.4 },
  delay: { mix: 0.3, time: 0.375 },
  chorus: { rate: 0.6, amount: 0.5, mix: 0.45 },
  auto_shift: { formant_shift: 0, vibrato: 0.15, mix: 1.0 },
  vocoder: { bands: 20, depth: 1.0, mix: 0.9 },
  spectral_resonator: { decay: 1.4, mix: 0.35 },
  utility: { width: 100, gain_db: 0 },
  limiter: { ceiling: -0.3, gain_db: 2.0 },
  signalsmith_reverb: { decay: 3.4, damp_hz: 5600, mod_depth: 0.35, mix: 0.45 },
  signalsmith_stretch: { semitones: 7, tonality_hz: 3200, mix: 0.35 },
  signalsmith_chorus: { rate: 0.55, depth_ms: 6.5, mix: 0.45 },
  ott: { depth: 0.65, time: 1.0, in_gain_db: 0, out_gain_db: 1.5 },
  disperser: { stages: 24, freq: 240, pinch: 0.65, mix: 1.0 },
  freq_shifter: { shift_hz: 45, sideband: 'upper', mix: 0.55 },
  chord_resonator: { root: 'F', chord: 'min9', feedback: 0.86, mix: 0.65 },
  lr4_crossover: { freq_hz: 100, mode: 'highpass', mix: 1.0 },
  dattorro_plate: { decay: 0.82, damping: 0.3, mix: 0.42 },
  paulstretch: { stretch: 4.0, window_ms: 120, mix: 0.5 },
  aw_galactic: { replace: 0.6, brightness: 0.55, detune: 0.4, mix: 0.45 },
  aw_totape6: { slam: 0.45, head_bump: 0.4, soften: 0.35, mix: 1.0 },
  aw_console7: { drive: 0.55, mix: 1.0 },
  aw_pressure4: { pressure: 0.5, speed: 0.4, mewiness: 0.55, mix: 0.9 },
  chow_tape: { drive: 0.5, sat: 0.55, bias: 0.5, gap_hz: 6200, mix: 1.0 },
};

function renderDeviceDspCurvePath(fxType: string, params: Record<string, any>): string {
  const type = fxType.toLowerCase();
  if (type.includes('eq')) {
    const bellDb = Number(params.bell1_db ?? 2);
    const shelfDb = Number(params.high_shelf_db ?? 1.5);
    const midY = Math.max(6, Math.min(34, 20 - bellDb * 2));
    const endY = Math.max(6, Math.min(34, 20 - shelfDb * 2));
    return `M 4 34 Q 18 20, 40 20 Q 75 ${midY}, 110 20 L 156 ${endY}`;
  }
  if (type.includes('lr4_crossover')) {
    const isLow = String(params.mode || 'highpass').toLowerCase() === 'lowpass';
    return isLow
      ? `M 4 10 L 52 10 Q 68 12, 84 35 L 156 35`
      : `M 4 35 L 48 35 Q 64 12, 82 10 L 156 10`;
  }
  if (type.includes('disperser') || type.includes('freq_shifter')) {
    return `M 4 20 Q 24 6, 44 20 T 84 20 T 124 20 T 156 20`;
  }
  if (type.includes('chord_resonator')) {
    return `M 4 34 L 22 8 L 32 32 L 54 6 L 64 32 L 88 10 L 98 32 L 126 12 L 156 34`;
  }
  if (type.includes('filter')) {
    const cut = Number(params.cutoff ?? 2400);
    const cutX = Math.max(25, Math.min(135, Math.round((Math.log10(Math.max(80, cut)) - 1.9) * 48)));
    return `M 4 14 L ${cutX - 12} 14 Q ${cutX} 6, ${cutX + 18} 35 L 156 35`;
  }
  if (type.includes('comp') || type.includes('limiter') || type.includes('dynamics') || type === 'ott' || type.includes('pressure')) {
    return `M 4 32 L 52 16 L 104 14 L 156 8`;
  }
  if (type.includes('roar') || type.includes('saturat') || type.includes('drum_buss') || type.includes('tape') || type.includes('console')) {
    return `M 4 35 C 45 35, 55 6, 156 6`;
  }
  // Reverb / Echo / Delay exponential decay envelope
  return `M 4 34 L 14 6 Q 55 24, 156 35`;
}

const ALL_CATALOG_PATCHES = new Set<string>(PATCH_CATALOG.flatMap((grp) => grp.options));

interface OrchestralTelemetryStripProps {
  isActive: boolean;
  getOrchestralTelemetry?: () => DeviceTelemetryInput;
  staticTelemetry?: DeviceTelemetryInput;
  fallbackTier: ResolvedOrchestralTier;
  fallbackSeating: SeatingPreset;
  refreshKey?: string;
  onActiveTierSample?: (tier: ResolvedOrchestralTier) => void;
}

const OrchestralTelemetryStrip = React.memo(function OrchestralTelemetryStrip({
  isActive,
  getOrchestralTelemetry,
  staticTelemetry,
  fallbackTier,
  fallbackSeating,
  refreshKey,
  onActiveTierSample,
}: OrchestralTelemetryStripProps) {
  const [polled, setPolled] = useState<DeviceTelemetryInput | null>(() => {
    if (staticTelemetry) return staticTelemetry;
    if (isActive && getOrchestralTelemetry) {
      try {
        return getOrchestralTelemetry();
      } catch {
        return null;
      }
    }
    return null;
  });

  useEffect(() => {
    if (staticTelemetry) {
      setPolled(staticTelemetry);
      return;
    }
    if (!isActive || !getOrchestralTelemetry) return;

    const sample = () => {
      try {
        const next = getOrchestralTelemetry();
        setPolled(next);
        if (next?.activeTier) {
          onActiveTierSample?.(next.activeTier);
        }
      } catch {
        // Ignore telemetry read failure
      }
    };

    sample();
    const timer = setInterval(sample, 500);
    return () => clearInterval(timer);
  }, [isActive, getOrchestralTelemetry, staticTelemetry, refreshKey, onActiveTierSample]);

  const snap = staticTelemetry || polled;
  const activeVoices = snap?.activeVoices ?? 0;
  const maxVoices = Math.max(1, snap?.maxVoices ?? 96);
  const sampleRamMiB =
    typeof snap?.sampleRamMiB === 'number'
      ? snap.sampleRamMiB
      : ((snap?.sfzCacheRamBytes ?? 0) + (snap?.soundfontRamBytes ?? 0)) / (1024 * 1024);
  const sampleRamCapMiB = Math.max(1, snap?.sampleRamCapMiB ?? DEFAULT_RAM_CAP_MIB);
  const voicePct = Math.min(100, (activeVoices / maxVoices) * 100);
  const ramPct = Math.min(100, (sampleRamMiB / sampleRamCapMiB) * 100);
  const ramBarColor =
    ramPct >= 90 ? 'bg-rose-500' : ramPct >= 75 ? 'bg-amber-400' : 'bg-cyan-400';

  return (
    <div
      data-testid="orchestral-telemetry-strip"
      className="bg-slate-900/90 border border-slate-800 rounded p-1.5 flex flex-col gap-1"
      title={`Tier: ${snap?.activeTier ?? fallbackTier} • Seating: ${snap?.seating ?? fallbackSeating}`}
    >
      <div>
        <div
          data-testid="orchestral-voices-telemetry"
          className="flex items-center justify-between text-[9px] text-slate-300"
        >
          <span>Voices: {activeVoices} / {maxVoices}</span>
          <span className="text-emerald-400">{Math.round(voicePct)}%</span>
        </div>
        <div className="w-full h-1 bg-slate-950 rounded overflow-hidden mt-0.5">
          <div
            className="h-full bg-emerald-400 transition-all duration-150"
            style={{ width: `${voicePct}%` }}
          />
        </div>
      </div>

      <div>
        <div
          data-testid="orchestral-ram-telemetry"
          className="flex items-center justify-between text-[9px] text-slate-300"
        >
          <span>
            RAM: {sampleRamMiB.toFixed(1)} / {sampleRamCapMiB.toFixed(0)} MiB
          </span>
          <span className="text-cyan-300">{Math.round(ramPct)}%</span>
        </div>
        <div className="w-full h-1 bg-slate-950 rounded overflow-hidden mt-0.5">
          <div
            className={`h-full ${ramBarColor} transition-all duration-150`}
            style={{ width: `${ramPct}%` }}
          />
        </div>
      </div>
    </div>
  );
});

const DeviceChainDock = React.memo(function DeviceChainDock({
  score,
  selectedTrackId,
  onSelectTrack,
  onUpdateAST,
  isActive = true,
  soundFontTier,
  onSoundFontTierChange,
  seatingPreset,
  onSeatingPresetChange,
  loadedSoundBank = null,
  soundFontUploadError = null,
  isUploadingSoundFont = false,
  onUploadSoundFont,
  onClearSoundFont,
  getOrchestralTelemetry,
  telemetry,
}: DeviceChainDockProps) {
  const tracks: TrackDefinition[] = useMemo(
    () => (score?.defs?.length ? score.defs : FALLBACK_TRACKS),
    [score?.defs]
  );

  const [activeTrackId, setActiveTrackId] = useState<string>(
    selectedTrackId || tracks[0]?.id || 'pno'
  );
  const [liveTelemetryTierState, setLiveTelemetryTierState] = useState<{
    key: string;
    tier: ResolvedOrchestralTier;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectedTrackId && tracks.some((t) => t.id === selectedTrackId)) {
      setActiveTrackId(selectedTrackId);
    } else if (!tracks.some((t) => t.id === activeTrackId)) {
      setActiveTrackId(tracks[0]?.id || 'pno');
    }
  }, [selectedTrackId, tracks, activeTrackId]);

  const activeTrack = tracks.find((t) => t.id === activeTrackId) || tracks[0];
  const engineSpec = AbletonSynthSuite.getEngineDisplaySpec(activeTrack.patch);
  const activePatch = activeTrack.patch || 'salamander_grand';
  const hasCustomPatch = !ALL_CATALOG_PATCHES.has(activePatch);

  const normalizedTierChoice = toDeviceTierChoice(soundFontTier ?? score?.meta?.soundfontTier);
  const normalizedSeating = normalizeSeatingPreset(seatingPreset ?? score?.meta?.seating);
  const tierSyncKey = `${normalizedTierChoice}|${loadedSoundBank?.id ?? ''}|${loadedSoundBank?.name ?? ''}`;
  const matchedLiveTier =
    liveTelemetryTierState && liveTelemetryTierState.key === tierSyncKey
      ? liveTelemetryTierState.tier
      : null;
  const resolvedBadgeTier: ResolvedOrchestralTier =
    telemetry?.activeTier ??
    matchedLiveTier ??
    resolveDisplayTier(normalizedTierChoice, Boolean(loadedSoundBank));
  const tierBadge = getTierBadgeMeta(resolvedBadgeTier);

  const handleActiveTierSample = useCallback(
    (tier: ResolvedOrchestralTier) => {
      setLiveTelemetryTierState((prev) =>
        prev && prev.key === tierSyncKey && prev.tier === tier
          ? prev
          : { key: tierSyncKey, tier }
      );
    },
    [tierSyncKey]
  );

  const handleTierChange = (nextChoice: DeviceSoundFontTierChoice) => {
    if (onSoundFontTierChange) {
      onSoundFontTierChange(nextChoice);
    } else {
      onUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'soundfont_tier',
        metaValue: toCanonicalOrchestralTier(nextChoice),
      });
    }
  };

  const handleSeatingSelect = (preset: DeviceSeatingToggleValue) => {
    if (onSeatingPresetChange) {
      onSeatingPresetChange(preset);
    } else {
      onUpdateAST({
        mutationType: 'META_UPDATE',
        metaKey: 'seating',
        metaValue: preset,
      });
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadSoundFont?.(file);
    }
    e.target.value = '';
  };

  const fxChainItems =
    activeTrack?.fxChain && activeTrack.fxChain.length > 0
      ? activeTrack.fxChain
      : (activeTrack?.fx || []).map((fxName) => ({
          type: fxName,
          params: FX_DEVICE_DEFAULTS[fxName] || { mix: 0.5 },
        }));

  // Compute ADSR SVG polyline from active track macros
  const attackX = 8 + Math.round(((activeTrack.macros?.attack ?? 20) / 127) * 38);
  const decayX = attackX + 12 + Math.round(((activeTrack.macros?.decay ?? 55) / 127) * 38);
  const sustainY = 10 + Math.round((1 - (activeTrack.macros?.sub_level ?? 70) / 127) * 20);
  const adsrPoints = `6,34 ${attackX},6 ${decayX},${sustainY} 125,${sustainY} 154,34`;

  return (
    <div
      data-testid="device-chain-dock"
      className="flex flex-row w-full h-full bg-slate-900 text-slate-200 font-mono text-xs overflow-hidden select-none"
    >
      {/* Left Rail: Track Selector for Device Chain Inspection */}
      <div className="w-48 bg-slate-950 border-r border-slate-800 p-2 flex flex-col gap-1 overflow-y-auto shrink-0">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5 px-1">
          Device Chain Track ({tracks.length})
        </div>
        {tracks.map((t) => {
          const isSelected = t.id === activeTrack.id;
          return (
            <button
              key={t.id}
              type="button"
              aria-label={`Select device chain for ${t.id}`}
              onClick={() => {
                setActiveTrackId(t.id);
                onSelectTrack?.(t.id);
              }}
              className={`w-full text-left px-2 py-1 rounded flex items-center justify-between gap-1 transition-colors cursor-pointer border ${
                isSelected
                  ? 'bg-indigo-600/25 border-indigo-500 text-white font-bold'
                  : 'bg-slate-900/70 border-slate-800/80 text-slate-400 hover:text-slate-200 hover:bg-slate-900'
              }`}
            >
              <span className="truncate text-[11px]">{t.name || t.id}</span>
              <span className="text-[9px] px-1 py-0.2 rounded bg-slate-950 text-slate-400 shrink-0">
                {t.id}
              </span>
            </button>
          );
        })}
      </div>

      {/* Horizontal Ableton Device Rack Stream */}
      <div className="flex-1 flex flex-row items-stretch gap-2.5 p-2.5 overflow-x-auto overflow-y-hidden">
        {/* Card 1: Instrument / Patch Engine Device + Live ADSR Envelope Display */}
        <div
          data-testid={`instrument-device-card-${activeTrack.id}`}
          className="w-64 bg-slate-950 border border-slate-800 rounded-md p-2.5 flex flex-col justify-between shrink-0 shadow-md"
        >
          <div>
            <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-800">
              <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/40">
                Instrument ({activeTrack.style})
              </span>
              <span className="text-[11px] font-bold text-amber-400">{activeTrack.id}</span>
            </div>

            <label
              htmlFor={`device-patch-select-${activeTrack.id}`}
              className="block text-[9px] text-slate-400 mb-0.5"
            >
              Active Synth / SoundFont Patch
            </label>
            <select
              id={`device-patch-select-${activeTrack.id}`}
              aria-label={`Patch for ${activeTrack.id}`}
              value={activePatch}
              onChange={(e) =>
                onUpdateAST({
                  trackId: activeTrack.id,
                  mutationType: 'PATCH_UPDATE',
                  patchName: e.target.value,
                })
              }
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-emerald-300 outline-none focus:border-blue-500 cursor-pointer mb-1.5"
            >
              {hasCustomPatch && <option value={activePatch}>{activePatch}</option>}
              {PATCH_CATALOG.map((grp) => (
                <optgroup key={grp.group} label={grp.group}>
                  {grp.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            {/* 1-Click Producer Rigs Bar */}
            <div className="grid grid-cols-2 gap-1 mb-1.5">
              {PRODUCER_RIG_PRESETS.map((rig) => (
                <button
                  key={rig.id}
                  type="button"
                  aria-label={`Producer rig ${rig.label} for ${activeTrack.id}`}
                  onClick={() =>
                    onUpdateAST({
                      trackId: activeTrack.id,
                      mutationType: 'PATCH_UPDATE',
                      patchName: rig.id,
                    })
                  }
                  className={`px-1.5 py-0.5 rounded border text-[8px] font-bold truncate cursor-pointer transition-colors ${
                    activeTrack.patch === rig.id
                      ? 'bg-emerald-600/30 border-emerald-500 text-emerald-200'
                      : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {rig.label}
                </button>
              ))}
            </div>

            <div
              data-testid={`synth-topology-spec-${activeTrack.id}`}
              className="bg-slate-900/90 border border-slate-800 rounded px-2 py-1 mb-1.5"
            >
              <div className="text-[9px] font-bold text-cyan-300 truncate">
                {engineSpec.engineLabel}
              </div>
              <div className="text-[8px] text-slate-400 truncate">
                {engineSpec.topologySummary}
              </div>
            </div>

            {/* Visual ADSR Envelope Display */}
            <div className="bg-slate-900/90 border border-slate-800 rounded p-1.5 mb-1.5">
              <div className="flex items-center justify-between text-[8px] text-slate-400 mb-0.5">
                <span>ADSR / Harmonic Contour</span>
                <span className="text-blue-400">{activeTrack.patch}</span>
              </div>
              <svg width={160} height={38} className="w-full h-9 block bg-slate-950 rounded">
                <polyline
                  fill="rgba(59,130,246,0.18)"
                  stroke="#3B82F6"
                  strokeWidth={2}
                  points={adsrPoints}
                />
              </svg>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-slate-800 text-[9px] text-slate-400">
            <div className="bg-slate-900 rounded px-1.5 py-1">
              <div className="text-slate-500">Group Bus</div>
              <div className="text-slate-200 font-semibold truncate">
                {activeTrack.groupId || 'Master'}
              </div>
            </div>
            <div className="bg-slate-900 rounded px-1.5 py-1">
              <div className="text-slate-500">Groove Pool</div>
              <div className="text-slate-200 font-semibold truncate">
                {activeTrack.groove || 'Straight'}
              </div>
            </div>
          </div>
        </div>

        {/* Card 1B: Three-Tier Orchestral Sound Engine, SF2/SF3 Loader, Seating & Live Telemetry */}
        <div
          data-testid="orchestral-engine-card"
          className="w-72 bg-slate-950 border border-slate-800 rounded-md p-2.5 flex flex-col justify-between shrink-0 shadow-md"
        >
          <div>
            <div className="flex items-center justify-between gap-1 pb-1.5 mb-1.5 border-b border-slate-800">
              <span className="text-[10px] font-bold uppercase text-slate-300 tracking-wider">
                Orchestral Engine
              </span>
              <span
                data-testid="orchestral-tier-badge"
                className={`text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${tierBadge.className}`}
              >
                {tierBadge.label}
              </span>
            </div>

            <label
              htmlFor="device-soundfont-tier-select"
              className="block text-[9px] text-slate-400 mb-0.5"
            >
              SoundFont Engine Tier
            </label>
            <select
              id="device-soundfont-tier-select"
              data-testid="device-soundfont-tier-select"
              aria-label="SoundFont Engine Tier"
              value={normalizedTierChoice}
              onChange={(e) => handleTierChange(e.target.value as DeviceSoundFontTierChoice)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-sky-300 outline-none focus:border-blue-500 cursor-pointer mb-1.5"
            >
              <option value="auto">Auto (3-Tier Hybrid)</option>
              <option value="spessasynth">Tier 1: SpessaSynth (.sf2/.sf3)</option>
              <option value="sfz">Tier 2: SFZ Orchestral Samples</option>
              <option value="procedural">Tier 3: Acoustics DSP Fallback</option>
            </select>

            <div className="mb-1.5">
              <span className="block text-[9px] text-slate-400 mb-0.5">
                Orchestral Seating Preset
              </span>
              <div
                role="group"
                aria-label="Orchestral Seating Preset"
                data-testid="seating-preset-toggle"
                className="grid grid-cols-2 gap-1"
              >
                <button
                  type="button"
                  data-testid="seating-preset-american"
                  aria-label="American Seating Preset"
                  aria-pressed={normalizedSeating === 'american'}
                  onClick={() => handleSeatingSelect('american')}
                  className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer transition-colors ${
                    normalizedSeating === 'american'
                      ? 'bg-emerald-600/30 border-emerald-500 text-emerald-200'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  American
                </button>
                <button
                  type="button"
                  data-testid="seating-preset-european"
                  aria-label="European Seating Preset"
                  aria-pressed={normalizedSeating === 'european'}
                  onClick={() => handleSeatingSelect('european')}
                  className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer transition-colors ${
                    normalizedSeating === 'european'
                      ? 'bg-violet-600/30 border-violet-500 text-violet-200'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  European
                </button>
              </div>
            </div>

            <div className="mb-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".sf2,.sf3"
                data-testid="sf2-file-upload-input"
                aria-label="Upload SoundFont SF2 or SF3 File"
                className="sr-only"
                onChange={handleFileChange}
              />
              <button
                type="button"
                data-testid="sf2-upload-btn"
                aria-label="Load Local SF2 or SF3 SoundFont"
                disabled={isUploadingSoundFont}
                onClick={() => fileInputRef.current?.click()}
                className="w-full px-2 py-1 rounded bg-slate-900 hover:bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px] font-bold cursor-pointer transition-colors disabled:opacity-50"
              >
                {isUploadingSoundFont ? '⏳ Loading SF2/SF3...' : '⬆ Load .sf2 / .sf3'}
              </button>

              {loadedSoundBank && (
                <div
                  data-testid="sf2-loaded-bank-badge"
                  className="mt-1 flex items-center justify-between gap-1 bg-amber-500/10 border border-amber-500/30 rounded px-1.5 py-0.5 text-[9px] text-amber-200"
                >
                  <span className="truncate">
                    {loadedSoundBank.name} ({loadedSoundBank.format.toUpperCase()} •{' '}
                    {(loadedSoundBank.byteLength / (1024 * 1024)).toFixed(1)} MiB •{' '}
                    {loadedSoundBank.presetCount} presets)
                  </span>
                  {onClearSoundFont && (
                    <button
                      type="button"
                      data-testid="sf2-clear-btn"
                      aria-label="Unload Custom SoundFont"
                      onClick={onClearSoundFont}
                      className="text-amber-300 hover:text-rose-400 font-bold px-1 cursor-pointer shrink-0"
                    >
                      ✕
                    </button>
                  )}
                </div>
              )}

              {soundFontUploadError && (
                <div
                  data-testid="sf2-upload-error"
                  className="mt-1 text-[9px] text-rose-400 bg-rose-950/50 border border-rose-500/40 rounded px-1.5 py-0.5 truncate"
                  title={soundFontUploadError}
                >
                  {soundFontUploadError}
                </div>
              )}
            </div>
          </div>

          <OrchestralTelemetryStrip
            isActive={isActive}
            getOrchestralTelemetry={getOrchestralTelemetry}
            staticTelemetry={telemetry}
            fallbackTier={resolvedBadgeTier}
            fallbackSeating={normalizedSeating}
            refreshKey={tierSyncKey}
            onActiveTierSample={handleActiveTierSample}
          />
        </div>

        {/* Card 2: 8-Macro Rack Controls + Macro Variations (`macros=@{...}`) */}
        {!activeTrack.isReturn && (
          <div
            data-testid={`macro-rack-card-${activeTrack.id}`}
            className="w-76 bg-slate-950 border border-slate-800 rounded-md p-2.5 flex flex-col justify-between shrink-0 shadow-md"
          >
            <div className="flex items-center justify-between pb-1 mb-1.5 border-b border-slate-800">
              <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/40">
                8-Macro Controls
              </span>
              <div className="flex items-center gap-1">
                {Object.entries(MACRO_PRESETS).map(([presetId, presetMap]) => (
                  <button
                    key={presetId}
                    type="button"
                    aria-label={`Apply macro preset ${presetId}`}
                    onClick={() => {
                      const firstKey = Object.keys(presetMap)[0];
                      onUpdateAST({
                        trackId: activeTrack.id,
                        mutationType: 'MACRO_UPDATE',
                        macroKey: firstKey,
                        macroValue: presetMap[firstKey],
                      });
                    }}
                    className="px-1.5 py-0.2 rounded bg-slate-900 hover:bg-purple-600/30 border border-slate-800 text-[8px] text-purple-300 cursor-pointer"
                  >
                    {presetId.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {DEFAULT_MACRO_KEYS.map((m) => {
                const currentVal = activeTrack.macros?.[m.key] ?? m.defaultVal;
                return (
                  <div
                    key={m.key}
                    className="bg-slate-900 border border-slate-800 rounded p-1 flex flex-col items-center"
                  >
                    <span
                      className="text-[8px] text-slate-400 truncate w-full text-center"
                      title={m.label}
                    >
                      {m.key}
                    </span>
                    <input
                      type="range"
                      aria-label={`Drag macro ${m.key} for ${activeTrack.id}`}
                      min={0}
                      max={127}
                      value={currentVal}
                      onChange={(e) => {
                        const nextVal = Math.max(
                          0,
                          Math.min(127, parseInt(e.target.value, 10) || 0)
                        );
                        onUpdateAST({
                          trackId: activeTrack.id,
                          mutationType: 'MACRO_UPDATE',
                          macroKey: m.key,
                          macroValue: nextVal,
                        });
                      }}
                      className="w-full h-2 accent-purple-500 cursor-pointer my-1"
                    />
                    <input
                      type="number"
                      aria-label={`Macro ${m.key} for ${activeTrack.id}`}
                      min={0}
                      max={127}
                      value={currentVal}
                      onChange={(e) => {
                        const nextVal = Math.max(
                          0,
                          Math.min(127, parseInt(e.target.value, 10) || 0)
                        );
                        onUpdateAST({
                          trackId: activeTrack.id,
                          mutationType: 'MACRO_UPDATE',
                          macroKey: m.key,
                          macroValue: nextVal,
                        });
                      }}
                      className="w-full bg-slate-950 border border-slate-700 rounded px-1 py-0.2 text-[9px] text-center text-purple-300 font-bold"
                    />
                  </div>
                );
              })}
            </div>

            <div className="pt-1 border-t border-slate-800 text-[9px] text-slate-500 flex items-center justify-between">
              <span>Target: {activeTrack.id}</span>
              <span>macros=@&#123;...&#125;</span>
            </div>
          </div>
        )}

        {/* Cards 3+: Mounted Audio FX Device Cards with Interactive DSP Curve SVG */}
        {fxChainItems.map((fxItem, idx) => {
          const defaultParams = FX_DEVICE_DEFAULTS[fxItem.type] || { mix: 0.5 };
          const mergedParams: Record<string, any> = {
            ...defaultParams,
            ...(fxItem.params || {}),
          };
          const curvePath = renderDeviceDspCurvePath(fxItem.type, mergedParams);

          return (
            <div
              key={`${fxItem.type}-${idx}`}
              data-testid={`fx-device-card-${fxItem.type}`}
              className="w-56 bg-slate-950 border border-cyan-500/40 rounded-md p-2.5 flex flex-col justify-between shrink-0 shadow-md"
            >
              <div>
                <div className="flex items-center justify-between pb-1 mb-1 border-b border-slate-800">
                  <span className="text-[10px] font-bold text-cyan-300 uppercase truncate">
                    FX {idx + 1}: {fxItem.type}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove FX ${fxItem.type} from ${activeTrack.id}`}
                    onClick={() =>
                      onUpdateAST({
                        trackId: activeTrack.id,
                        mutationType: 'REMOVE_FX',
                        fxType: fxItem.type,
                      })
                    }
                    className="text-slate-500 hover:text-rose-400 text-xs font-bold px-1 cursor-pointer"
                    title="Remove Device from Chain"
                  >
                    ✕
                  </button>
                </div>

                {/* Live DSP Transfer / Frequency Curve Preview */}
                <svg
                  width={160}
                  height={38}
                  className="w-full h-8 bg-slate-900 border border-slate-800 rounded mb-1.5 block"
                >
                  <path
                    d={curvePath}
                    fill="none"
                    stroke="#06B6D4"
                    strokeWidth={2}
                  />
                </svg>

                <div className="grid grid-cols-2 gap-1">
                  {Object.entries(mergedParams)
                    .slice(0, 4)
                    .map(([paramKey, paramVal]) => (
                      <div
                        key={paramKey}
                        className="bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 flex flex-col"
                      >
                        <span className="text-[8px] text-slate-400 truncate">
                          {paramKey}
                        </span>
                        <input
                          type={typeof paramVal === 'number' ? 'number' : 'text'}
                          aria-label={`${activeTrack.id} ${fxItem.type} ${paramKey}`}
                          step={0.1}
                          value={paramVal}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const parsed =
                              typeof paramVal === 'number' ? parseFloat(raw) || 0 : raw;
                            const nextParams = { ...mergedParams, [paramKey]: parsed };
                            onUpdateAST({
                              trackId: activeTrack.id,
                              mutationType: 'UPDATE_FX_PARAM',
                              fxType: fxItem.type,
                              fxParams: nextParams,
                            });
                          }}
                          className="w-full bg-slate-950 border border-slate-700 rounded px-1 py-0.2 text-[9px] text-center text-cyan-200"
                        />
                      </div>
                    ))}
                </div>
              </div>

              <div className="pt-1 border-t border-slate-800 text-[8px] text-slate-500 truncate">
                .fx({fxItem.type}, @&#123;...&#125;)
              </div>
            </div>
          );
        })}

        {/* Add Audio FX Device Card */}
        <div className="w-48 bg-slate-950/60 border border-dashed border-slate-700 rounded-md p-2.5 flex flex-col items-center justify-center gap-2 shrink-0">
          <span className="text-[10px] font-semibold text-slate-400 uppercase text-center">
            + Append Audio Effect
          </span>
          <select
            aria-label={`Add effect device to ${activeTrack.id}`}
            defaultValue=""
            onChange={(e) => {
              const fxType = e.target.value;
              if (fxType) {
                const defaultParams = FX_DEVICE_DEFAULTS[fxType] || { mix: 0.5 };
                onUpdateAST({
                  trackId: activeTrack.id,
                  mutationType: 'ADD_FX',
                  fxType,
                  fxParams: defaultParams,
                });
                e.target.value = '';
              }
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-cyan-300 outline-none cursor-pointer"
          >
            <option value="" disabled>
              Select Studio FX...
            </option>
            {Object.keys(FX_DEVICE_DEFAULTS).map((fxKey) => (
              <option key={fxKey} value={fxKey}>
                {fxKey}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
});

export default DeviceChainDock;
