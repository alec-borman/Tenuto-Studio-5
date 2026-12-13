import { parseKeyRootSemitone } from '../../parser/PitchEngine';

export type DubstepSubgenre = 'brostep' | 'riddim' | 'tearout' | 'color_bass' | 'deep_uk';
export type VipMutationType = 'vip_fakeout' | 'triplet_groove' | 'double_time_drums';

export interface DubstepSubgenreSpec {
  id: DubstepSubgenre;
  label: string;
  defaultBpm: number;
  swingPercent: number;
}

export const DUBSTEP_SUBGENRE_SPECS: Record<DubstepSubgenre, DubstepSubgenreSpec> = {
  brostep: { id: 'brostep', label: 'Brostep (140-150 BPM)', defaultBpm: 145, swingPercent: 0 },
  riddim: { id: 'riddim', label: 'Riddim (140 BPM)', defaultBpm: 140, swingPercent: 56 },
  tearout: { id: 'tearout', label: 'Tearout (150 BPM)', defaultBpm: 150, swingPercent: 0 },
  color_bass: { id: 'color_bass', label: 'Color Bass (145 BPM)', defaultBpm: 145, swingPercent: 0 },
  deep_uk: { id: 'deep_uk', label: 'Deep UK 140', defaultBpm: 140, swingPercent: 54 },
};

export function computeTwoStepSwingPullMs(swingPercent: number, bpm: number): number {
  const clamped = Math.max(50, Math.min(75, swingPercent));
  const sixteenthMs = (60000 / Math.max(40, bpm)) / 4;
  return ((clamped - 50) / 50) * sixteenthMs;
}

export function foldMidiToClubSubBand(midi: number): number {
  let m = Math.round(midi);
  while (m < 28) m += 12;
  while (m > 43) m -= 12;
  return m;
}

const NOTES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];

export class DubstepPcfgEngine {
  public static generateRoleMeasureLine(
    subgenre: DubstepSubgenre,
    role: 'drums' | 'sub' | 'growl' | 'lead',
    _phrase: string = 'call_a',
    rootKey: string = 'F',
    _scaleName: string = 'minor'
  ): string {
    const { rootSemitone } = parseKeyRootSemitone(rootKey);
    const root = NOTES[((rootSemitone % 12) + 12) % 12];
    const b2 = NOTES[(rootSemitone + 1) % 12];
    const m3 = NOTES[(rootSemitone + 3) % 12];
    const p5 = NOTES[(rootSemitone + 7) % 12];

    if (role === 'drums') {
      if (subgenre === 'riddim') return `<[ v1: k:4 r:4 k:4 r:4 | v2: r:2 s:2 | v3: h:8 * 8 ]>`;
      if (subgenre === 'tearout') return `<[ v1: k:8 r:8 k:8 r:8 r:4 k:8 r:8 | v2: r:2 s:2 | v3: h:16 * 16 ]>`;
      return `<[ v1: k:4 r:4 r:8 k:8 r:4 | v2: r:2 s:2 | v3: h:8 * 8 ]>`;
    }
    if (role === 'sub') {
      return `${root}1:2.legato ${b2}1:4 ${root}1:4 |`;
    }
    if (subgenre === 'color_bass') {
      return `[${root}2 ${m3}3 ${p5}3]:4.ff [${root}2 ${p5}3 ${root}4]:8 r:8 [${b2}2 ${m3}3 ${p5}3]:2.glide(120ms) |`;
    }
    if (subgenre === 'riddim') {
      return `${root}2:4.stacc.ff ${root}2:4.stacc.ff ${root}2:4.stacc.ff ${b2}2:4.stacc.ff |`;
    }
    return `${root}2:8.ff ${b2}2:8.glide(90ms) ${root}2:4.f r:8 ${m3}2:8 ${p5}2:4.stacc |`;
  }

  public static applyVipMutation(sourceCode: string, mutation: VipMutationType): string {
    if (mutation === 'double_time_drums') {
      return sourceCode.replace(/r:2\s+s:2/g, 'r:4 s:4 r:4 s:4');
    }
    if (mutation === 'triplet_groove') {
      return sourceCode.replace(/:8\b/g, ':12');
    }
    return sourceCode.replace(/(measure\s+1\s*\{)/i, '$1\n    // VIP fakeout pause\n');
  }
}
