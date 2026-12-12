export type SatbVoicePart = 'soprano' | 'alto' | 'tenor' | 'bass';

export interface VowelFormantTarget {
  vowelCode: string;
  f1: number;
  f2: number;
  f3: number;
  bandwidth1: number;
  bandwidth2: number;
  bandwidth3: number;
  // Additive v5.7.2 SATB Singer's Formant Cluster (2.4-3.4 kHz)
  f4?: number;
  f5?: number;
  singersFormantHz?: number;
  singersFormantBw?: number;
  singersFormantGainDb?: number;
  sfGainDb?: number;
}

export interface SatbSingersFormantSpec {
  tractScale: number;
  singersFormantHz: number;
  f4: number;
  f5: number;
  singersFormantBw: number;
  minGainDb: number;
  maxGainDb: number;
}

export interface DecomposedLyricPhonemes {
  rawLyric: string;
  onsetConsonant: 'plosive' | 'fricative' | 'nasal' | 'liquid' | 'none';
  onsetNoiseHz: number;
  onsetDurationSec: number;
  primaryVowel: VowelFormantTarget;
  secondaryVowel?: VowelFormantTarget; // For diphthongs like "right" (AH -> IY) or "doin'" (UW -> IH)
  codaConsonant: 'plosive' | 'fricative' | 'nasal' | 'liquid' | 'none';
  codaNoiseHz: number;
  codaDurationSec: number;
}

/**
 * Canonical Klatt vocal tract formant frequencies (F1, F2, F3 in Hz) for sung vowels.
 */
export const VOWEL_FORMANT_TABLE: Record<string, VowelFormantTarget> = {
  IY: { vowelCode: 'IY', f1: 310, f2: 2400, f3: 3000, bandwidth1: 60, bandwidth2: 100, bandwidth3: 140 }, // "feel", "be"
  IH: { vowelCode: 'IH', f1: 420, f2: 1980, f3: 2600, bandwidth1: 65, bandwidth2: 100, bandwidth3: 140 }, // "it", "in"
  EH: { vowelCode: 'EH', f1: 560, f2: 1820, f3: 2520, bandwidth1: 75, bandwidth2: 110, bandwidth3: 150 }, // "ev-ry", "let"
  AE: { vowelCode: 'AE', f1: 690, f2: 1720, f3: 2450, bandwidth1: 80, bandwidth2: 115, bandwidth3: 150 }, // "dan-cing", "and"
  AA: { vowelCode: 'AA', f1: 750, f2: 1220, f3: 2500, bandwidth1: 85, bandwidth2: 110, bandwidth3: 150 }, // "ah", "all"
  AO: { vowelCode: 'AO', f1: 590, f2: 920,  f3: 2450, bandwidth1: 80, bandwidth2: 100, bandwidth3: 140 }, // "on", "for"
  UH: { vowelCode: 'UH', f1: 460, f2: 1120, f3: 2350, bandwidth1: 70, bandwidth2: 100, bandwidth3: 140 }, // "good", "put"
  UW: { vowelCode: 'UW', f1: 330, f2: 900,  f3: 2300, bandwidth1: 65, bandwidth2: 95,  bandwidth3: 140 }, // "do", "you"
  AH: { vowelCode: 'AH', f1: 620, f2: 1320, f3: 2450, bandwidth1: 75, bandwidth2: 105, bandwidth3: 140 }, // "up", "the"
  ER: { vowelCode: 'ER', f1: 490, f2: 1380, f3: 1720, bandwidth1: 70, bandwidth2: 100, bandwidth3: 130 }, // "world", "her"
};

/**
 * Sundberg epilaryngeal Singer's Formant Cluster table across 2.4-3.4 kHz for SATB choral voices.
 */
export const SATB_SINGERS_FORMANT_TABLE: Readonly<Record<SatbVoicePart, SatbSingersFormantSpec>> = {
  bass: {
    tractScale: 0.94,
    singersFormantHz: 2500,
    f4: 2380,
    f5: 2680,
    singersFormantBw: 220,
    minGainDb: 3.0,
    maxGainDb: 10.5,
  },
  tenor: {
    tractScale: 1.0,
    singersFormantHz: 2800,
    f4: 2680,
    f5: 2980,
    singersFormantBw: 240,
    minGainDb: 2.8,
    maxGainDb: 10.0,
  },
  alto: {
    tractScale: 1.08,
    singersFormantHz: 3050,
    f4: 2920,
    f5: 3240,
    singersFormantBw: 260,
    minGainDb: 2.2,
    maxGainDb: 7.5,
  },
  soprano: {
    tractScale: 1.16,
    singersFormantHz: 3300,
    f4: 3150,
    f5: 3480,
    singersFormantBw: 280,
    minGainDb: 1.5,
    maxGainDb: 5.5,
  },
};

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeSatbPart(raw: string): SatbVoicePart {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'soprano' || clean.startsWith('sop')) return 'soprano';
  if (clean === 'alto' || clean.startsWith('alt')) return 'alto';
  if (clean === 'bass' || clean === 'bass_choir' || clean.startsWith('bas')) return 'bass';
  return 'tenor';
}

/**
 * Resolves vocal-tract-scaled Klatt vowel formants + dynamics-coupled SATB Singer's Formant Cluster.
 * Veto M-08: Single authoritative owner of soprano > G5 (784 Hz) Singer's Formant taper.
 */
export function resolveSatbFormants(
  voicePart: SatbVoicePart | string,
  vowel: string,
  dynamics: number = 0.75,
  f0Hz?: number
): VowelFormantTarget {
  const normalizedPart = normalizeSatbPart(voicePart);
  const part = SATB_SINGERS_FORMANT_TABLE[normalizedPart] ?? SATB_SINGERS_FORMANT_TABLE.tenor;
  const key = (vowel || 'AA').trim().toUpperCase();
  const base = VOWEL_FORMANT_TABLE[key] ?? PhonemeEngine.decomposeLyric(vowel || 'ah').primaryVowel;

  let f1 = Math.round(base.f1 * part.tractScale);
  const f2 = Math.round(base.f2 * part.tractScale);
  const f3 = Math.round(base.f3 * part.tractScale);

  // Soprano jaw-opening F1 tracking + high-register Singer's Formant taper above G5 (784 Hz)
  let sopranoTaper = 1.0;
  if (normalizedPart === 'soprano' && f0Hz !== undefined && Number.isFinite(f0Hz)) {
    if (f0Hz > f1) {
      f1 = Math.min(1150, Math.round(f0Hz * 1.04));
    }
    if (f0Hz > 784) {
      sopranoTaper = clampVal(1.0 - (f0Hz - 784) / 600, 0.35, 1.0);
    }
  }

  const d = clampVal(Number.isFinite(dynamics) ? dynamics : 0.75, 0.0, 1.0);
  const sfHz = clampVal(part.singersFormantHz + Math.round((d - 0.5) * 40), 2400, 3400);
  const sfGainDb =
    (part.minGainDb + (part.maxGainDb - part.minGainDb) * Math.pow(d, 0.85)) * sopranoTaper;

  return {
    vowelCode: base.vowelCode,
    f1,
    f2,
    f3,
    bandwidth1: base.bandwidth1,
    bandwidth2: base.bandwidth2,
    bandwidth3: base.bandwidth3,
    f4: part.f4,
    f5: part.f5,
    singersFormantHz: sfHz,
    singersFormantBw: part.singersFormantBw,
    singersFormantGainDb: sfGainDb,
    sfGainDb,
  };
}

export class PhonemeEngine {
  public static decomposeLyric(lyric: string): DecomposedLyricPhonemes {
    const clean = (lyric || '').trim().toLowerCase().replace(/[^a-z']/g, '');
    if (!clean) {
      return {
        rawLyric: lyric,
        onsetConsonant: 'none',
        onsetNoiseHz: 0,
        onsetDurationSec: 0,
        primaryVowel: VOWEL_FORMANT_TABLE.AA,
        codaConsonant: 'none',
        codaNoiseHz: 0,
        codaDurationSec: 0,
      };
    }

    // 1. Extract leading consonant cluster
    const match = clean.match(/^([^aeiouy]*?)([aeiouy]+)(.*)$/);
    const onsetStr = match ? match[1] : '';
    const vowelGraphemes = match ? match[2] : 'a';
    const codaStr = match ? match[3].replace(/'/g, '') : '';

    const classifyConsonant = (cluster: string): {
      type: 'plosive' | 'fricative' | 'nasal' | 'liquid' | 'none';
      noiseHz: number;
      durSec: number;
    } => {
      if (!cluster) return { type: 'none', noiseHz: 0, durSec: 0 };
      if (/^(sh|ch|s|z|f|v|th|h)/.test(cluster)) {
        const isSibilant = /^(s|z|sh|ch)/.test(cluster);
        return { type: 'fricative', noiseHz: isSibilant ? 5200 : 2800, durSec: 0.042 };
      }
      if (/^(p|b|t|d|k|g)/.test(cluster)) {
        return { type: 'plosive', noiseHz: 1900, durSec: 0.024 };
      }
      if (/^(m|n|ng)/.test(cluster)) {
        return { type: 'nasal', noiseHz: 450, durSec: 0.03 };
      }
      return { type: 'liquid', noiseHz: 1100, durSec: 0.028 };
    };

    const onset = classifyConsonant(onsetStr);
    // Treat bare trailing orthographic 'h' on open vowels ("ah", "oh", "ooh", "eh", "uh") as silent length marker
    const effectiveCodaStr =
      codaStr === 'h' && /^(a+|e|o+|u)$/.test(vowelGraphemes) ? '' : codaStr;
    const coda = classifyConsonant(effectiveCodaStr);

    // 2. Map English vowel/diphthong spelling + common words to primary & secondary Klatt formants
    let primaryVowel = VOWEL_FORMANT_TABLE.AA;
    let secondaryVowel: VowelFormantTarget | undefined;

    if (clean === 'doin' || clean === "doin'") {
      primaryVowel = VOWEL_FORMANT_TABLE.UW;
      secondaryVowel = VOWEL_FORMANT_TABLE.IH;
    } else if (
      clean.includes('igh') ||
      clean === 'right' ||
      clean === 'night' ||
      clean === 'light' ||
      clean === 'my' ||
      clean === 'i' ||
      (vowelGraphemes === 'i' && codaStr.endsWith('e'))
    ) {
      // Diphthong /aɪ/ ("right", "night", "light"): AA -> IY
      primaryVowel = VOWEL_FORMANT_TABLE.AA;
      secondaryVowel = VOWEL_FORMANT_TABLE.IY;
    } else if (
      clean === 'now' ||
      clean === 'out' ||
      clean.includes('ow') ||
      clean.includes('ou')
    ) {
      // Diphthong /aʊ/ ("out", "now"): AA -> UW
      primaryVowel = VOWEL_FORMANT_TABLE.AA;
      secondaryVowel = VOWEL_FORMANT_TABLE.UW;
    } else if (
      clean === 'go' ||
      clean === 'no' ||
      clean === 'so' ||
      vowelGraphemes === 'oa' ||
      (vowelGraphemes === 'o' && codaStr.endsWith('e'))
    ) {
      // Diphthong /oʊ/ ("go"): AO -> UW
      primaryVowel = VOWEL_FORMANT_TABLE.AO;
      secondaryVowel = VOWEL_FORMANT_TABLE.UW;
    } else if (
      clean === 'break' ||
      clean === 'make' ||
      clean === 'day' ||
      vowelGraphemes === 'ay' ||
      vowelGraphemes === 'ai' ||
      (vowelGraphemes === 'a' && codaStr.endsWith('e'))
    ) {
      // Diphthong /eɪ/ ("break"): EH -> IY
      primaryVowel = VOWEL_FORMANT_TABLE.EH;
      secondaryVowel = VOWEL_FORMANT_TABLE.IY;
    } else if (
      clean === 'ah' ||
      clean === 'aah' ||
      clean === 'a' ||
      (vowelGraphemes === 'a' && effectiveCodaStr === '')
    ) {
      primaryVowel = VOWEL_FORMANT_TABLE.AA;
    } else if (clean === 'oh') {
      primaryVowel = VOWEL_FORMANT_TABLE.AO;
    } else if (clean === 'oo' || clean === 'ooh') {
      primaryVowel = VOWEL_FORMANT_TABLE.UW;
    } else if (clean === 'ee') {
      primaryVowel = VOWEL_FORMANT_TABLE.IY;
    } else if (clean === 'eh') {
      primaryVowel = VOWEL_FORMANT_TABLE.EH;
    } else if (clean === 'uh') {
      primaryVowel = VOWEL_FORMANT_TABLE.AH;
    } else if (
      clean === 'do' ||
      clean === 'you' ||
      clean === 'to' ||
      vowelGraphemes === 'oo' ||
      vowelGraphemes === 'ou' ||
      vowelGraphemes === 'u'
    ) {
      primaryVowel = VOWEL_FORMANT_TABLE.UW;
    } else if (
      clean === 'be' ||
      clean === 'we' ||
      clean === 'me' ||
      vowelGraphemes === 'ee' ||
      vowelGraphemes === 'ea'
    ) {
      primaryVowel = VOWEL_FORMANT_TABLE.IY;
    } else if (vowelGraphemes === 'i' || vowelGraphemes === 'y') {
      primaryVowel = VOWEL_FORMANT_TABLE.IH;
    } else if (vowelGraphemes === 'e') {
      primaryVowel = codaStr.startsWith('r') ? VOWEL_FORMANT_TABLE.ER : VOWEL_FORMANT_TABLE.EH;
    } else if (vowelGraphemes === 'o') {
      primaryVowel = VOWEL_FORMANT_TABLE.AO;
    } else if (vowelGraphemes === 'a') {
      primaryVowel = clean === 'all' ? VOWEL_FORMANT_TABLE.AO : VOWEL_FORMANT_TABLE.AE;
    }

    return {
      rawLyric: lyric,
      onsetConsonant: onset.type,
      onsetNoiseHz: onset.noiseHz,
      onsetDurationSec: onset.durSec,
      primaryVowel,
      secondaryVowel,
      codaConsonant: coda.type,
      codaNoiseHz: coda.noiseHz,
      codaDurationSec: coda.durSec,
    };
  }

  public static resolveSatbFormants(
    voicePart: SatbVoicePart | string,
    vowel: string,
    dynamics: number = 0.75,
    f0Hz?: number
  ): VowelFormantTarget {
    return resolveSatbFormants(voicePart, vowel, dynamics, f0Hz);
  }
}
