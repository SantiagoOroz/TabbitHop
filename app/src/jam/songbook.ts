import { parseCifra } from '../library/cifra';
import { BUILTIN_CIFRAS, type BuiltinCifra } from '../library/builtin/cifras';
import type { ChordSym, KeyEstimate, SongMatch } from './types';
import { chordName, collapse, estimateKey, mod12, parseChordName, romanNumeral, sameChord, transpose } from './theory';

/*
 * The Matcher's tool: a transposition-invariant search over the songbook that ships with the app.
 * Songs are indexed by section as sequences of sounding triads (chord-sheet shapes + capo +
 * tuning offset), so "C G Am F" played anywhere on the neck finds the same songs.
 */

export interface IndexedSection {
  name: string;
  /** Sounding chords, consecutive repeats collapsed, treated as a cycle. */
  chords: ChordSym[];
}

export interface IndexedSong {
  id: string;
  title: string;
  artist: string;
  capo: number;
  /** Semitones the tuning sounds above standard (-1 for half step down). */
  tuningOffset: number;
  sections: IndexedSection[];
  key: KeyEstimate | null;
}

/** Semitones every string is shifted from standard tuning, 0 when the shift is not uniform (drop D...). */
function uniformOffset(tuning: readonly number[]): number {
  const std = [40, 45, 50, 55, 59, 64];
  const d = tuning[0] - std[0];
  return tuning.every((m, i) => m - std[i] === d) ? d : 0;
}

export function indexSong(b: BuiltinCifra): IndexedSong | null {
  const parsed = parseCifra(b.text, { title: b.title, artist: b.artist });
  const shift = parsed.capo + uniformOffset(parsed.tuning);
  const sections: IndexedSection[] = [];
  const seen = new Set<string>();
  for (const sec of parsed.sections) {
    const chords: ChordSym[] = [];
    for (const line of sec.lines) {
      if (line.kind !== 'chords') continue;
      for (const tok of line.chords) {
        const c = parseChordName(tok);
        if (c) chords.push(transpose(c, shift));
      }
    }
    let seq = collapse(chords, sameChord);
    if (seq.length > 1 && sameChord(seq[0], seq[seq.length - 1])) seq = seq.slice(0, -1);
    if (new Set(seq.map(chordName)).size < 2) continue;
    const sig = seq.map(chordName).join(' ');
    if (seen.has(sig)) continue;
    seen.add(sig);
    sections.push({ name: sec.name || 'Song', chords: seq });
  }
  if (sections.length === 0) return null;
  const all = sections.flatMap((s) => s.chords.map((chord) => ({ chord, weight: 1 })));
  return { id: b.id, title: b.title, artist: b.artist, capo: parsed.capo, tuningOffset: uniformOffset(parsed.tuning), sections, key: estimateKey(all) };
}

let cached: IndexedSong[] | null = null;

export function songbook(): IndexedSong[] {
  cached ??= BUILTIN_CIFRAS.map(indexSong).filter((s): s is IndexedSong => s !== null);
  return cached;
}

const key = (c: ChordSym): string => chordName(c);

/** Transitions a->b of a cyclic sequence (as "A>B" strings), and 3-grams. */
function grams(seq: readonly ChordSym[], n: 2 | 3, cyclic: boolean): Set<string> {
  const out = new Set<string>();
  const len = seq.length;
  const last = cyclic ? len : len - n + 1;
  for (let i = 0; i < last; i++) {
    const g: string[] = [];
    for (let j = 0; j < n; j++) g.push(key(seq[(i + j) % len]));
    out.add(g.join('>'));
  }
  return out;
}

function fraction(of: Set<string>, inside: Set<string>): number {
  if (of.size === 0) return 0;
  let hit = 0;
  for (const g of of) if (inside.has(g)) hit++;
  return hit / of.size;
}

export interface ScoredSection {
  song: IndexedSong;
  section: IndexedSection;
  transpose: number;
  score: number;
  parts: { bigrams: number; trigrams: number; precision: number; recall: number };
}

/**
 * Scores one section against what was played, at one transposition:
 *   35 % chord changes (bigrams) the section also has, 20 % three-chord runs,
 *   25 % played chords that belong to the section, 20 % section chords that were played.
 */
export function scoreSection(played: readonly ChordSym[], section: readonly ChordSym[], t: number): ScoredSection['parts'] & { score: number } {
  const moved = section.map((c) => transpose(c, t));
  const pb = grams(played, 2, false);
  const pt = grams(played, 3, false);
  const sb = grams(moved, 2, true);
  const st = grams(moved, 3, true);
  const pSet = new Set(played.map(key));
  const sSet = new Set(moved.map(key));
  const bigrams = fraction(pb, sb);
  const trigrams = pt.size ? fraction(pt, st) : bigrams;
  const precision = fraction(pSet, sSet);
  const recall = fraction(sSet, pSet);
  return { bigrams, trigrams, precision, recall, score: 0.35 * bigrams + 0.2 * trigrams + 0.25 * precision + 0.2 * recall };
}

/** "Capo 1 with the song's shapes (Am G C)" or "Same key as the record". */
export function howToPlay(song: IndexedSong, section: IndexedSection, t: number, userKey: KeyEstimate | null): string {
  const shapes = section.chords.slice(0, 4).map((c) => chordName(transpose(c, -(song.capo + song.tuningOffset)))).join(' ');
  if (t === 0) return song.capo > 0 ? `Same key as the record: capo ${song.capo} with ${shapes} shapes.` : 'Same key as the record.';
  const capo = mod12(song.capo + song.tuningOffset + t);
  const where = userKey ? `You're playing it in ${userKey.name}` : `You're playing it ${t <= 6 ? `${t} semitones up` : `${12 - t} semitones down`}`;
  if (capo === 0) return `${where}: the chord sheet's shapes without capo (${shapes}).`;
  if (capo <= 7) return `${where}: capo ${capo} with the chord sheet's shapes (${shapes}).`;
  return `${where}, ${t <= 6 ? `${t} semitones above` : `${12 - t} semitones below`} the record.`;
}

/**
 * The search tool: best section and transposition per song, top `limit` songs.
 * Bonuses: +0.08 when the user plays in the record's key (sounding chords identical), +0.04
 * when they play the chord sheet's exact shapes (no capo). A section that is only a two-chord
 * vamp is weak evidence: its score is multiplied by 0.9.
 */
export function searchSongs(played: readonly ChordSym[], userKey: KeyEstimate | null, limit = 3): SongMatch[] {
  if (played.length < 2) return [];
  const best: (ScoredSection & { rank: number })[] = [];
  for (const song of songbook()) {
    let top: (ScoredSection & { rank: number }) | null = null;
    for (const section of song.sections) {
      const vamp = new Set(section.chords.map(chordName)).size < 3 ? 0.9 : 1;
      for (let t = 0; t < 12; t++) {
        const s = scoreSection(played, section.chords, t);
        const bonus = t === 0 ? 0.08 : mod12(song.capo + song.tuningOffset + t) === 0 ? 0.04 : 0;
        const score = s.score * vamp;
        const rank = score + bonus;
        if (!top || rank > top.rank) top = { song, section, transpose: t, score, rank, parts: s };
      }
    }
    if (top) best.push(top);
  }
  best.sort((a, b) => b.rank - a.rank || a.song.title.localeCompare(b.song.title));
  return best.slice(0, limit).map((b) => ({
    id: b.song.id,
    title: b.song.title,
    artist: b.song.artist,
    score: b.score,
    rank: b.rank,
    section: b.section.name,
    chordsInYourKey: b.section.chords.map((c) => chordName(transpose(c, b.transpose))),
    transpose: b.transpose,
    howToPlay: howToPlay(b.song, b.section, b.transpose, userKey),
  }));
}

/** Transition counts between roman numerals over the whole songbook ("I>vi": 31...), by mode. */
let transitions: { major: Map<string, Map<string, number>>; minor: Map<string, Map<string, number>> } | null = null;

function transitionTable(): NonNullable<typeof transitions> {
  if (transitions) return transitions;
  const t = { major: new Map<string, Map<string, number>>(), minor: new Map<string, Map<string, number>>() };
  for (const song of songbook()) {
    if (!song.key) continue;
    const table = t[song.key.mode];
    for (const sec of song.sections) {
      const n = sec.chords.length;
      for (let i = 0; i < n; i++) {
        const a = romanNumeral(sec.chords[i], song.key.tonic);
        const b = romanNumeral(sec.chords[(i + 1) % n], song.key.tonic);
        if (a === b) continue;
        const row = table.get(a) ?? new Map<string, number>();
        row.set(b, (row.get(b) ?? 0) + 1);
        table.set(a, row);
      }
    }
  }
  transitions = t;
  return t;
}

const ROMAN_STEP: Record<string, number> = { I: 0, BII: 1, II: 2, BIII: 3, III: 4, IV: 5, '#IV': 6, V: 7, BVI: 8, VI: 9, BVII: 10, VII: 11 };

function chordFromRoman(roman: string, tonic: number): ChordSym {
  const numeral = roman.replace(/^[b#]/, '');
  const step = ROMAN_STEP[roman.toUpperCase()] ?? 0;
  return { root: mod12(tonic + step), quality: numeral === numeral.toLowerCase() ? 'min' : 'maj' };
}

/** Freestyle tip: chords that most often follow `current` in songs of the same mode. */
export function nextChords(current: ChordSym, k: KeyEstimate, limit = 3): { name: string; roman: string; share: number }[] {
  const row = transitionTable()[k.mode].get(romanNumeral(current, k.tonic));
  if (!row) return [];
  const total = [...row.values()].reduce((s, v) => s + v, 0);
  return [...row.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([roman, n]) => ({ name: chordName(chordFromRoman(roman, k.tonic)), roman, share: n / total }));
}
