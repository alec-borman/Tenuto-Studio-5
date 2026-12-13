export interface SynthEngineDisplaySpec {
  engineLabel: string;
  topologySummary: string;
  primaryMacroLabel: string;
}

const PATCH_SPECS: Record<string, SynthEngineDisplaySpec> = {
  operator: { engineLabel: '4-Operator FM Synth', topologySummary: '4-Op FM Cascade & Additive Matrix', primaryMacroLabel: 'FM Index & Ratio' },
  meld: { engineLabel: 'Bi-Timbral Macro Synth', topologySummary: 'Dual Macro-Oscillator Swarm & Tilt', primaryMacroLabel: 'Swarm Spread & Tilt' },
  drift: { engineLabel: 'Drift Analog Synth', topologySummary: 'Shape-Mod Osc + Organic Drift + LP', primaryMacroLabel: 'Drift & Sub Blend' },
  analog: { engineLabel: 'Dual-VCO Subtractive Synth', topologySummary: 'Dual Sync/PWM VCO + Multimode Filter', primaryMacroLabel: 'Detune & Filter Drive' },
  reese: { engineLabel: 'Reese Sub-Bass', topologySummary: '3 Detuned Saws + Phase-Locked Sub + Ladder', primaryMacroLabel: 'Reese Detune & Cutoff' },
  reese_bass: { engineLabel: 'Reese Sub-Bass', topologySummary: '3 Detuned Saws + Phase-Locked Sub + Ladder', primaryMacroLabel: 'Reese Detune & Cutoff' },
  riser: { engineLabel: 'Pitch & Filter Riser', topologySummary: '+12st Pitch Sweep + Opening Filter', primaryMacroLabel: 'Sweep Rate & Resonance' },
  wavetable: { engineLabel: 'Dual Wavetable Synth', topologySummary: 'Dual Morphing Wavetables + Sub + Ladder', primaryMacroLabel: 'Table Position & Fold' },
  collision: { engineLabel: 'Physical Mallet Resonator', topologySummary: 'Mallet Exciter + Modal Resonator', primaryMacroLabel: 'Stiffness & Decay' },
  tension: { engineLabel: 'Physical Bowed String', topologySummary: 'Bow/Pluck Exciter + Karplus-Strong String', primaryMacroLabel: 'Bow Force & Damping' },
  electric: { engineLabel: 'Electromechanical Piano', topologySummary: 'Tine/Reed Physical Model + Bell Harmonics', primaryMacroLabel: 'Tine Hardness & Tremolo' },
  drum_rack: { engineLabel: 'Studio Drum Rack', topologySummary: 'Multi-Pad Analog/Sample Percussion Kit', primaryMacroLabel: 'Punch & Decay' },
  sampler: { engineLabel: 'Studio Sampler', topologySummary: 'Multisample / Granular Playback Engine', primaryMacroLabel: 'Grain & Filter Cutoff' },
  simpler: { engineLabel: 'Studio Simpler', topologySummary: 'One-Shot / Classic Sample Synth', primaryMacroLabel: 'Attack & Filter Cutoff' },
  granulator: { engineLabel: 'Granular Cloud Synth', topologySummary: 'Overlapping Hann-Windowed Grain Cloud', primaryMacroLabel: 'Grain Size & Density' },
};

const SYNTH_TOKENS = [
  'synth', 'lead', 'pad', 'reese', 'wobble', 'growl', 'supersaw', 'saw', 'square', 'acid', '303',
  'operator', 'meld', 'drift', 'analog', 'riser', 'wavetable', 'collision', 'tension', 'electric',
  'fm', 'bass_synth', 'sub_bass', 'sub', 'pluck', 'arp', 'bell_synth', 'hauntology', 'boards',
  'drone', 'krell', 'buchla', 'moog', 'juno', 'prophet', 'sc:', 'plaits:', 'stk:', 'sp:', 'wt:',
];

const DRUM_TOKENS = [
  'drum_rack', 'drum_kit', 'drums', '808', '909', 'kit', 'kick', 'snare', 'hihat', 'perc_kit', 'breakbeat',
];

export class AbletonSynthSuite {
  public static isSynthPatch(patch?: string, style?: string): boolean {
    const p = (patch || '').trim().toLowerCase();
    const s = (style || '').trim().toLowerCase();
    if (!p && !s) return false;
    if (p.startsWith('sc:') || p.startsWith('plaits:') || p.startsWith('stk:') || p.startsWith('sp:') || p.startsWith('wavetable')) return true;
    if (PATCH_SPECS[p] && !this.isDrumPatch(p)) return true;
    return SYNTH_TOKENS.some((t) => p.includes(t) || s.includes(t));
  }

  public static isDrumPatch(patch?: string, type?: string): boolean {
    if (type === 'grid') return true;
    const p = (patch || '').trim().toLowerCase();
    return DRUM_TOKENS.some((t) => p === t || p.includes(t));
  }

  public static getEngineDisplaySpec(patch?: string): SynthEngineDisplaySpec {
    const clean = (patch || '').trim().toLowerCase();
    if (clean.startsWith('sc:')) return { engineLabel: 'Modular SC Synth', topologySummary: `UGen Graph (${clean.slice(3)})`, primaryMacroLabel: 'Timbre & Morph' };
    if (clean.startsWith('plaits:')) return { engineLabel: 'Macro Eurorack Oscillator', topologySummary: `16-Model Macro DSP (${clean.slice(7)})`, primaryMacroLabel: 'Harmonics & Timbre' };
    if (clean.startsWith('stk:')) return { engineLabel: 'Physical Modeling Synth', topologySummary: `Waveguide / Modal Model (${clean.slice(4)})`, primaryMacroLabel: 'Excitation & Damping' };
    if (clean.startsWith('sp:')) return { engineLabel: 'Soundpipe DSP Synth', topologySummary: `Classic Modular DSP (${clean.slice(3)})`, primaryMacroLabel: 'Cutoff & Mod Depth' };
    if (PATCH_SPECS[clean]) return PATCH_SPECS[clean];
    if (this.isDrumPatch(clean)) return PATCH_SPECS.drum_rack;
    if (this.isSynthPatch(clean)) return PATCH_SPECS.analog;
    return { engineLabel: 'SpessaSynth SF3 Orchestra', topologySummary: 'Tier 1 MIT SoundFont Sample Engine', primaryMacroLabel: 'Dynamics & Expression' };
  }
}
