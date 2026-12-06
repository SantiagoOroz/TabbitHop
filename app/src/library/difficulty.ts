/**
 * Difficulty of a chord sheet, and an easy version of it: chords only (no tab, no lead),
 * simple open chords, and a capo when that avoids barre chords.
 */
import { STANDARD_TUNING, chordShape, type CifraLine, type ParsedCifra, isChordToken } from './cifra';
import { t } from '../i18n';

export type ChordLevel = 1 | 2 | 3;

/** Chords a beginner can play without barre: level 1 (checked before the generic shape rule). */
const LEVEL_ONE = new Set([
  'C', 'D', 'Dm', 'E', 'Em', 'G', 'A', 'Am', 'E7', 'A7', 'D7', 'G7', 'Am7', 'Em7',
  'Dsus2', 'Dsus4', 'Asus2', 'Asus4', 'A7sus4', 'Esus4', 'D2', 'D4', 'A2', 'A4', 'Cadd9',
]);

const NOTE_RE = /^([A-G])(#|b)?$/;
const NATURAL_PC: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function stripStar(name: string): string {
  return name.replace(/\*/g, '');
}

/**
 * Barre chords that the generic shape rule would wrongly call open (their search shapes have
 * an open string). Beginners find these hard, so they stay level 3.
 */
const FORCED_LEVEL_THREE = new Set(['F', 'Bm', 'F#m', 'Bb', 'C#m', 'Gm', 'Cm', 'B']);

/** Common open voicings the shape search does not find (it needs every note of the chord). */
const COMMON_OPEN_SHAPES: Readonly<Record<string, (number | null)[]>> = {
  C7: [null, 3, 2, 3, 1, 0],
  'D6(9)/F#': [2, 0, 0, 2, 0, 0],
};

function shapeLevel(shape: readonly (number | null)[]): ChordLevel {
  const frets = shape.filter((f): f is number => f !== null);
  const hasOpen = frets.includes(0);
  const maxFret = frets.length ? Math.max(...frets) : 0;
  return hasOpen && maxFret <= 4 ? 2 : 3;
}

/**
 * 1 = easy open chord, 2 = other open/partial shape without full barre, 3 = barre or high position.
 * A slash chord (D/F#, Am/G) is at least level 2: the bass note needs its own fingering.
 */
export function chordLevel(name: string): ChordLevel {
  const clean = stripStar(name);
  if (LEVEL_ONE.has(clean)) return 1;
  if (FORCED_LEVEL_THREE.has(clean)) return 3;
  const common = COMMON_OPEN_SHAPES[clean];
  if (common) return shapeLevel(common);
  const slash = clean.indexOf('/');
  if (slash >= 0) return Math.max(2, chordLevel(clean.slice(0, slash))) as ChordLevel;
  const shape = chordShape(clean);
  return shape ? shapeLevel(shape) : 3;
}

/** Splits "Am/G" into the chord "Am" and the bass note "G" (bass may be absent). */
function splitSlash(name: string): { body: string; bass: string | null } {
  const i = name.indexOf('/');
  return i < 0 ? { body: name, bass: null } : { body: name.slice(0, i), bass: name.slice(i + 1) };
}

/** Root and quality of a chord body such as "Bb7" -> { root: "Bb", quality: "7" }. */
function parseRoot(body: string): { root: string; rootPc: number; quality: string } | null {
  const m = /^([A-G])(#|b)?(.*)$/.exec(body);
  if (!m) return null;
  const rootPc = mod12(NATURAL_PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0));
  return { root: m[1] + (m[2] ?? ''), rootPc, quality: m[3] };
}

/** Note name for a pitch class: sharps, except Bb and Eb. */
function noteName(pc: number): string {
  const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
  return names[mod12(pc)];
}

/** Moves a chord (root and slash bass) by `semitones`. Keeps the quality. */
export function transposeChord(name: string, semitones: number): string {
  const clean = stripStar(name);
  const { body, bass } = splitSlash(clean);
  const parsed = parseRoot(body);
  if (!parsed) return name;
  let out = noteName(parsed.rootPc + semitones) + parsed.quality;
  if (bass !== null) {
    const b = NOTE_RE.exec(bass);
    if (b) {
      const pc = mod12(NATURAL_PC[b[1]] + (b[2] === '#' ? 1 : b[2] === 'b' ? -1 : 0));
      out += `/${noteName(pc + semitones)}`;
    } else {
      out += `/${bass}`;
    }
  }
  return out;
}

/** Barre chords that have an open replacement with the same function. */
const BARRE_REPLACEMENTS: Readonly<Record<string, string>> = {
  F: 'F7M', // xx3210
  Bm: 'Bm7', // x20202
  B: 'B7', // x21202
  'F#m': 'F#m7',
};

/**
 * Plain chord for a fancier one: no bass note, no extensions (except 7 and m7 when the result
 * is easy), suspensions and add9 only when they are easy. Barre chords get an open
 * replacement when there is one.
 */
export function simplifyChord(name: string): string {
  const clean = stripStar(name);
  const { body } = splitSlash(clean);
  const parsed = parseRoot(body);
  if (!parsed) return clean;
  const { quality, root } = parsed;

  // Diminished chords are kept as written.
  if (/^(º|°|dim|ø)/.test(quality)) return body;

  // Already easy (E7, Am7, Dsus4, Cadd9...): keep.
  if (chordLevel(body) === 1) return body;

  const minor = /^(min|m)(?!aj)/.test(quality);
  let result = root + (minor ? 'm' : '');

  if (chordLevel(result) === 3) {
    const replacement = BARRE_REPLACEMENTS[result];
    if (replacement !== undefined && chordLevel(replacement) <= 2) result = replacement;
  }
  return result;
}

export interface EasyPlan {
  /** Capo frets added by the easy version. */
  capoShift: number;
  /** Original chord name (no star) -> easy chord name. */
  map: Record<string, string>;
}

const LEVEL_WEIGHT: Readonly<Record<ChordLevel, number>> = { 1: 0, 2: 1, 3: 5 };
const SHIFT_WEIGHT = 0.3;

/**
 * Chooses the capo position (0..maxShift frets) that makes the chords easiest. Each chord is
 * moved down by the capo shift and simplified. Lowest cost wins; ties go to the lower shift.
 * The easy version uses maxShift = 0: the user does not want a capo added behind their back.
 */
export function easiestPlan(chords: readonly string[], maxShift = 0): EasyPlan {
  const distinct = [...new Set(chords.map(stripStar))];
  let best: EasyPlan | null = null;
  let bestCost = Infinity;
  for (let shift = 0; shift <= maxShift; shift++) {
    const map: Record<string, string> = {};
    for (const c of distinct) map[c] = simplifyChord(transposeChord(c, -shift));
    const mapped = new Set(Object.values(map));
    let cost = SHIFT_WEIGHT * shift;
    for (const m of mapped) cost += LEVEL_WEIGHT[chordLevel(m)];
    if (cost < bestCost) {
      bestCost = cost;
      best = { capoShift: shift, map };
    }
  }
  return best ?? { capoShift: 0, map: {} };
}

export interface Difficulty {
  /** Difficulty 1 (three open chords) to 10 (barre chords, solos, odd tuning). */
  rating: number;
  /** Colour bucket and label: ceil(rating / 2). */
  level: 1 | 2 | 3 | 4 | 5;
  label: 'Muy fácil' | 'Fácil' | 'Intermedia' | 'Difícil' | 'Muy difícil';
  score: number;
  /** Spanish, short, most important first. */
  reasons: string[];
  /** Distinct level-3 chords. */
  barreChords: string[];
  distinctChords: number;
  /** Has tab blocks (punteo / riffs). */
  hasLead: boolean;
}

const LABELS: readonly Difficulty['label'][] = ['Muy fácil', 'Fácil', 'Intermedia', 'Difícil', 'Muy difícil'];

function chordCountScore(n: number): number {
  if (n <= 3) return 0;
  if (n === 4) return 1;
  if (n <= 6) return 2;
  if (n <= 9) return 3;
  return 4;
}

/** Score 0 (three open chords) maps to 1; every 1.33 points add one. Capped at 10. */
export function ratingFromScore(score: number): number {
  return Math.min(10, Math.max(1, Math.round(1 + score * 0.75)));
}

/** Inverse of `ratingFromScore`, used to sort manually rated songs with the others. */
export function scoreFromRating(rating: number): number {
  return (rating - 1) / 0.75;
}

export function levelFromRating(rating: number): Difficulty['level'] {
  return Math.min(5, Math.max(1, Math.ceil(rating / 2))) as Difficulty['level'];
}

function tabRows(parsed: ParsedCifra): string[][] {
  return parsed.sections.flatMap((s) =>
    s.lines.flatMap((l: CifraLine) => (l.kind === 'tab' ? [l.rows] : [])),
  );
}

/** Difficulty of a chord sheet (its version as written, not the capo of the easy version). */
export function songDifficulty(parsed: ParsedCifra): Difficulty {
  const chords = [...new Set(parsed.chordNames.map(stripStar))];
  const levels = new Map(chords.map((c) => [c, chordLevel(c)] as const));
  const barreChords = chords.filter((c) => levels.get(c) === 3);
  const level2 = chords.filter((c) => levels.get(c) === 2);
  const rows = tabRows(parsed);
  const hasLead = rows.length > 0;
  const allRows = rows.flat();

  const hasTechnique = allRows.some((r) => /[hpb/\\~]/.test(r));
  const hasHighFret = allRows.some((r) => [...r.matchAll(/\d+/g)].some((m) => Number(m[0]) >= 12));
  const nonStandard = parsed.tuning.some((m, i) => m !== STANDARD_TUNING[i]);

  let score = chordCountScore(chords.length);
  score += Math.min(6, barreChords.length * 2);
  score += Math.min(2, level2.length * 0.5);
  if (hasLead) score += 2;
  if (hasTechnique) score += 1;
  if (hasHighFret) score += 1;
  if (nonStandard) score += 0.5;
  if (parsed.capo > 0) score += 1;

  const reasons: string[] = [];
  if (barreChords.length > 0) reasons.push(t('Acordes con cejilla: {chords}', { chords: barreChords.join(', ') }));
  if (hasLead) reasons.push(t('Tiene punteo (riffs/solos)'));
  if (hasTechnique) reasons.push(t('El punteo usa bends y ligados'));
  if (hasHighFret) reasons.push(t('Notas por encima del traste 12'));
  if (nonStandard) reasons.push(t('Afinación distinta: {tuning}', { tuning: t(parsed.tuningName) }));
  if (parsed.capo > 0) reasons.push(t('Necesita capo en el traste {n}', { n: parsed.capo }));
  if (chords.length === 0) {
    if (!hasLead) reasons.push(t('Sin acordes ni tablatura'));
  } else if (barreChords.length === 0) {
    reasons.push(
      level2.length === 0
        ? t('{n} acordes, todos abiertos y fáciles', { n: chords.length })
        : t('{n} acordes, algunos con más dedos', { n: chords.length }),
    );
  }
  if (chords.length >= 7) reasons.push(t('{n} acordes distintos', { n: chords.length }));
  if (reasons.length === 0) reasons.push(t('Pocos acordes y sin punteo'));

  const rating = ratingFromScore(score);
  const level = levelFromRating(rating);
  return {
    rating,
    level,
    label: t(LABELS[level - 1]) as Difficulty['label'],
    score,
    reasons,
    barreChords,
    distinctChords: chords.length,
    hasLead,
  };
}

export interface EasyVersion {
  parsed: ParsedCifra;
  capo: number;
  changes: { from: string; to: string }[];
  difficulty: Difficulty;
}

/** Writes `out` so the token starts at column `start`, with at least one space before it. */
function placeToken(out: string, start: number, text: string): string {
  let s = out;
  if (s.length < start) s += ' '.repeat(start - s.length);
  else if (s.length > 0 && !s.endsWith(' ')) s += ' ';
  return s + text;
}

/** Replaces chord tokens of a chord line with the plan, keeping the start column when possible. */
function remapLine(raw: string, map: Record<string, string>): { raw: string; changes: { from: string; to: string }[] } {
  const changes: { from: string; to: string }[] = [];
  let out = '';
  for (const m of raw.matchAll(/\S+/g)) {
    const token = m[0];
    const start = m.index ?? 0;
    let text = token;
    if (isChordToken(token)) {
      const key = stripStar(token);
      const to = map[key];
      if (to !== undefined) {
        text = to;
        if (to !== key) changes.push({ from: key, to });
      }
    }
    out = placeToken(out, start, text);
  }
  return { raw: out, changes };
}

/** Easy version: no tab, chords mapped by the plan, capo added. */
/**
 * True when the easy version really differs from the original: it drops tab/lead parts,
 * swaps a chord or moves the capo. Otherwise both are the same sheet and only one is shown.
 */
export function easyDiffers(original: ParsedCifra, easy: EasyVersion): boolean {
  return original.hasTabs || easy.changes.length > 0 || easy.parsed.capo !== original.capo;
}

export function easyVersion(parsed: ParsedCifra): EasyVersion {
  const plan = easiestPlan(parsed.chordNames);
  const allChanges: { from: string; to: string }[] = [];
  const sections = [];
  for (const section of parsed.sections) {
    if (section.isTab) continue;
    const lines: CifraLine[] = [];
    for (const line of section.lines) {
      if (line.kind === 'tab') continue;
      if (line.kind === 'lyrics') {
        lines.push(line);
        continue;
      }
      const mapped = remapLine(line.raw, plan.map);
      allChanges.push(...mapped.changes);
      const chords = [...mapped.raw.matchAll(/\S+/g)]
        .map((m) => m[0])
        .filter((t) => isChordToken(t));
      lines.push({ kind: 'chords', chords, raw: mapped.raw });
    }
    if (lines.length > 0) sections.push({ name: section.name, isTab: false, lines });
  }

  const changes: { from: string; to: string }[] = [];
  for (const c of allChanges) {
    if (!changes.some((x) => x.from === c.from && x.to === c.to)) changes.push(c);
  }

  const capo = parsed.capo + plan.capoShift;
  const chordNames: string[] = [];
  for (const s of sections) {
    for (const l of s.lines) {
      if (l.kind !== 'chords') continue;
      for (const c of l.chords) if (!chordNames.includes(c)) chordNames.push(c);
    }
  }

  const headerLines: string[] = [];
  if (parsed.key) headerLines.push(t('Tom: {key}', { key: parsed.key }));
  if (parsed.tuningName !== 'Estándar') headerLines.push(t('Afinación: {tuning}', { tuning: t(parsed.tuningName) }));
  if (capo > 0) headerLines.push(t('Capotraste: {n}', { n: capo }));

  const blocks: string[] = [];
  for (const s of sections) {
    const body: string[] = [];
    if (s.name) body.push(`[${s.name}]`);
    for (const l of s.lines) body.push(l.kind === 'chords' || l.kind === 'lyrics' ? l.raw : '');
    blocks.push(body.join('\n'));
  }
  const textParts = [headerLines.join('\n'), blocks.join('\n\n')].filter((p) => p !== '');
  const text = textParts.join('\n\n');

  const newParsed: ParsedCifra = {
    ...parsed,
    key: parsed.key,
    capo,
    sections,
    text,
    chordNames,
    hasTabs: false,
    hasChords: chordNames.length > 0,
  };

  return {
    parsed: newParsed,
    capo,
    changes,
    difficulty: songDifficulty(newParsed),
  };
}
