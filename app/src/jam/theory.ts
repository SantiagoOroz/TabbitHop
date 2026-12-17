import type { ChordSym, KeyEstimate } from './types';

/** Note names: sharps, except Eb and Bb (what guitar chord sheets use most). */
export const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'] as const;

const NATURAL: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

export function chordName(c: ChordSym): string {
  return NOTE[mod12(c.root)] + (c.quality === 'min' ? 'm' : '');
}

export function sameChord(a: ChordSym, b: ChordSym): boolean {
  return mod12(a.root) === mod12(b.root) && a.quality === b.quality;
}

export function transpose(c: ChordSym, semitones: number): ChordSym {
  return { root: mod12(c.root + semitones), quality: c.quality };
}

/**
 * Reduces a chord-sheet name to a major or minor triad: "Am7" -> Am, "Cadd9" -> C,
 * "Dsus4" -> D, "D/F#" -> D, "Bdim" -> Bm, "E5" -> E. Returns null for anything that is not a chord.
 */
export function parseChordName(name: string): ChordSym | null {
  const m = /^([A-G])(#|b)?(.*)$/.exec(name.trim().replace(/\*+$/, ''));
  if (!m) return null;
  const root = mod12(NATURAL[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0));
  const rest = m[3].split('/')[0];
  const minor = (/^m(?!aj)/.test(rest) || /^(dim|°|º)/.test(rest)) && !/^M/.test(rest);
  return { root, quality: minor ? 'min' : 'maj' };
}

/** Pitch classes of the triad. */
export function triadPcs(c: ChordSym): number[] {
  return [mod12(c.root), mod12(c.root + (c.quality === 'min' ? 3 : 4)), mod12(c.root + 7)];
}

const ROMAN = ['I', 'bII', 'II', 'bIII', 'III', 'IV', '#IV', 'V', 'bVI', 'VI', 'bVII', 'VII'];

/** Roman numeral of a chord in a key: upper case for major chords, lower case for minor ("vi", "bVII"). */
export function romanNumeral(c: ChordSym, tonic: number): string {
  const r = ROMAN[mod12(c.root - tonic)];
  return c.quality === 'min' ? r.toLowerCase() : r;
}

/** Krumhansl-Kessler key profiles (major, minor), index 0 = tonic. */
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/**
 * Key from weighted chords: each chord adds its triad to a pitch-class histogram (root counts
 * double), which is correlated with the 24 Krumhansl-Kessler profiles. A small bonus goes to
 * the key whose tonic chord is played (first or most played), which settles C major vs A minor.
 */
export function estimateKey(chords: readonly { chord: ChordSym; weight: number }[]): KeyEstimate | null {
  if (chords.length === 0) return null;
  const hist = new Array<number>(12).fill(0);
  const chordWeight = new Map<string, number>();
  for (const { chord, weight } of chords) {
    const [r, third, fifth] = triadPcs(chord);
    hist[r] += 2 * weight;
    hist[third] += weight;
    hist[fifth] += weight;
    const k = chordName(chord);
    chordWeight.set(k, (chordWeight.get(k) ?? 0) + weight);
  }
  const total = [...chordWeight.values()].reduce((s, v) => s + v, 0);
  const first = chordName(chords[0].chord);
  let best: KeyEstimate | null = null;
  let bestScore = -Infinity;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ['major', 'minor'] as const) {
      const profile = mode === 'major' ? KK_MAJOR : KK_MINOR;
      const rotated = hist.map((_, i) => hist[mod12(i + tonic)]);
      const r = pearson(rotated, profile);
      const tonicChord = chordName({ root: tonic, quality: mode === 'major' ? 'maj' : 'min' });
      const bonus = 0.08 * ((chordWeight.get(tonicChord) ?? 0) / total) + (first === tonicChord ? 0.04 : 0);
      const score = r + bonus;
      if (score > bestScore) {
        bestScore = score;
        best = { tonic, mode, name: `${NOTE[tonic]} ${mode}`, confidence: r };
      }
    }
  }
  return best;
}

/** Collapses consecutive repeats: C C G G Am -> C G Am. */
export function collapse<T>(items: readonly T[], same: (a: T, b: T) => boolean): T[] {
  const out: T[] = [];
  for (const it of items) if (out.length === 0 || !same(out[out.length - 1], it)) out.push(it);
  return out;
}

/**
 * The repeating loop at the end of a chord sequence: the shortest period p (2..8) such that the
 * last 2p chords repeat with period p (one wrong chord allowed when p >= 4). Null when there is none.
 */
export function findLoop(seq: readonly ChordSym[]): ChordSym[] | null {
  for (let p = 2; p <= 8; p++) {
    if (seq.length < 2 * p) break;
    const tail = seq.slice(-2 * p);
    let misses = 0;
    for (let i = p; i < tail.length; i++) if (!sameChord(tail[i], tail[i - p])) misses++;
    const distinct = new Set(tail.slice(p).map(chordName)).size;
    if (distinct >= 2 && misses <= (p >= 4 ? 1 : 0)) return tail.slice(p);
  }
  return null;
}
