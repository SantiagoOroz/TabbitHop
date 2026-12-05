import { t } from '../i18n';

/**
 * Rhythm patterns and scoring (pure, no DOM, no audio).
 * Positions are in beats of a 4/4 bar: 0 = beat 1, 1 = beat 2, 0.5 = the "y" after beat 1.
 */

export interface RhythmPattern {
  id: string;
  name: string;
  /** Onset positions in beats within one 4/4 bar, ascending, each in [0, 4). */
  onsets: readonly number[];
}

export const RHYTHM_PATTERNS: readonly RhythmPattern[] = [
  { id: 'negras', name: t('Negras'), onsets: [0, 1, 2, 3] },
  { id: 'corcheas', name: t('Corcheas'), onsets: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5] },
  { id: 'negra-corcheas', name: t('Negra y corcheas (1 · 2 y · 3 · 4)'), onsets: [0, 1, 1.5, 2, 3] },
  { id: 'sincopa', name: t('Síncopa básica (1 y (2) y 3 y (4) y)'), onsets: [0, 0.5, 1.5, 2, 2.5, 3.5] },
  { id: 'galope', name: t('Galope'), onsets: [0, 1, 1.5, 2, 3, 3.5] },
  { id: 'silencio-3', name: t('Silencio en el 3'), onsets: [0, 0.5, 1, 1.5, 3, 3.5] },
  { id: 'semicorcheas-4', name: t('Semicorcheas en el 4'), onsets: [0, 1, 2, 3, 3.25, 3.5, 3.75] },
  {
    id: 'tresillos',
    name: t('Tresillos de corchea'),
    onsets: Array.from({ length: 12 }, (_, k) => k / 3),
  },
];

/**
 * Onset times in ms from the first beat, for `bars` repetitions of the pattern.
 * `pattern` is a RhythmPattern or a plain list of onset positions in beats.
 */
export function patternOnsetsMs(
  pattern: RhythmPattern | readonly number[],
  bpm: number,
  bars: number,
): number[] {
  const onsets = 'onsets' in pattern ? pattern.onsets : pattern;
  const beatMs = 60000 / bpm;
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    for (const p of onsets) out.push((b * 4 + p) * beatMs);
  }
  return out;
}

export interface RhythmScore {
  hits: number;
  misses: number;
  extras: number;
  /** Mean of played minus expected (ms, positive = late). 0 when there are no hits. */
  meanOffsetMs: number;
  /** One entry per expected onset (same order): played minus expected, or null when missed. */
  offsets: (number | null)[];
}

/**
 * Matches played onsets to expected ones. Expected onsets are processed in order; each takes
 * the nearest unused played onset within `windowMs`. Unmatched expected = misses, unmatched
 * played = extras. Both lists are in ms on the same time axis.
 */
export function scoreRhythm(
  expectedMs: readonly number[],
  playedMs: readonly number[],
  windowMs = 150,
): RhythmScore {
  const played = [...playedMs].sort((a, b) => a - b);
  const used = played.map(() => false);
  const offsets: (number | null)[] = [];
  let hits = 0;

  for (const e of expectedMs) {
    let best = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < played.length; i++) {
      if (used[i]) continue;
      const d = Math.abs(played[i] - e);
      if (d <= windowMs && d < bestDiff) {
        best = i;
        bestDiff = d;
      }
    }
    if (best >= 0) {
      used[best] = true;
      hits++;
      offsets.push(played[best] - e);
    } else {
      offsets.push(null);
    }
  }

  const matched = offsets.filter((o): o is number => o !== null);
  const meanOffsetMs = matched.length > 0 ? matched.reduce((a, b) => a + b, 0) / matched.length : 0;
  return {
    hits,
    misses: expectedMs.length - hits,
    extras: played.length - hits,
    meanOffsetMs,
    offsets,
  };
}
