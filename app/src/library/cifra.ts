/**
 * Cifra Club chord sheets: reads the text (header, sections, chord lines, lyrics and ASCII
 * tab blocks), works out the tuning and capo, finds chord shapes and writes an alphaTex
 * score for practice.
 *
 * Chord shapes are standard-relative: standard tuning, no capo, low E string first. alphaTab
 * applies the capo and the staff tuning when it plays the score, so they are not added here.
 */
import { t } from '../i18n';

export const STANDARD_TUNING: readonly number[] = [40, 45, 50, 55, 59, 64];

export type CifraLine =
  | { kind: 'chords'; chords: string[]; raw: string }
  | { kind: 'lyrics'; raw: string }
  | { kind: 'tab'; rows: string[]; repeat: number }; // rows: 6 strings, index 0 = high e, content after the first '|'

export interface CifraSection {
  name: string;
  isTab: boolean;
  lines: CifraLine[];
}

export interface ParsedCifra {
  title: string;
  artist: string;
  key: string | null;
  capo: number;
  /** MIDI pitch of each open string, low E string first. */
  tuning: number[];
  tuningName: string;
  /** Lines before any [label] go in a section with name ''. */
  sections: CifraSection[];
  /** Cleaned display text: header lines and sections, junk removed, at most one blank line in a row. */
  text: string;
  /** Distinct chords in order of appearance. */
  chordNames: string[];
  hasTabs: boolean;
  hasChords: boolean;
}

// ---------------------------------------------------------------- Notes and tunings

const NATURAL_PC: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SPANISH_NAMES = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'Sib', 'Si'].map((n) => t(n));
/** Spanish names of the strings, low E first. */
const STRING_LABELS = ['Mi grave', 'La', 'Re', 'Sol', 'Si', 'Mi agudo'].map((n) => t(n));
const NOTE_NAME_RE = /^([A-Ga-g])(#|b)?$/;
/** Open-string pitch classes, low E first. */
const OPEN_PCS: readonly number[] = STANDARD_TUNING.map((midi) => mod12(midi));

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function accidentalOffset(acc: string | undefined): number {
  return acc === '#' ? 1 : acc === 'b' ? -1 : 0;
}

/** Pitch class of a note name such as "D", "Bb" or "f#". Null when it is not a note name. */
function notePitchClass(name: string): number | null {
  const m = NOTE_NAME_RE.exec(name);
  if (!m) return null;
  return mod12(NATURAL_PC[m[1].toUpperCase()] + accidentalOffset(m[2]));
}

/** MIDI pitch with the given pitch class that is nearest to the standard open string (within 6 semitones). */
function nearestMidi(pc: number, standardMidi: number): number {
  let diff = mod12(pc - standardMidi);
  if (diff > 6) diff -= 12;
  return standardMidi + diff;
}

interface NamedTuning {
  label: string;
  pitches: readonly number[];
  /** Normalised names (lowercase, no accents) that select this tuning. */
  aliases: readonly string[];
}

const NAMED_TUNINGS: readonly NamedTuning[] = [
  {
    label: 'Estándar',
    pitches: STANDARD_TUNING,
    aliases: ['standard', 'estandar', 'padrao', 'normal', 'e standard', 'afinacao padrao', 'afinacion estandar', 'afinacion normal', 'e'],
  },
  {
    label: 'Medio tono abajo',
    pitches: [39, 44, 49, 54, 58, 63],
    aliases: ['meio tom abaixo', 'meio tom', 'medio tono abajo', 'medio tono', 'half step down', 'half step', 'eb', 'eb standard', 'mib', 'mib standard'],
  },
  {
    label: 'Un tono abajo',
    pitches: [38, 43, 48, 53, 57, 62],
    aliases: ['um tom abaixo', 'um tom', 'un tono abajo', 'un tono', 'whole step down', 'whole step', 'd standard'],
  },
  { label: 'Drop D', pitches: [38, 45, 50, 55, 59, 64], aliases: ['drop d'] },
  { label: 'Drop C#', pitches: [37, 44, 49, 54, 58, 63], aliases: ['drop c#', 'drop db'] },
  { label: 'Drop C', pitches: [36, 43, 48, 53, 57, 62], aliases: ['drop c'] },
  { label: 'Open G', pitches: [38, 43, 50, 55, 59, 62], aliases: ['open g'] },
  { label: 'Open D', pitches: [38, 45, 50, 54, 57, 62], aliases: ['open d'] },
  { label: 'Open E', pitches: [40, 47, 52, 56, 59, 64], aliases: ['open e'] },
  { label: 'DADGAD', pitches: [38, 45, 50, 55, 57, 62], aliases: ['dadgad'] },
];

function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findNamedTuning(text: string): NamedTuning | null {
  const norm = normalizeName(text).replace(/^(afinacao|afinacion|tuning)\s+/, '');
  return NAMED_TUNINGS.find((t) => t.aliases.includes(norm)) ?? null;
}

/** Spanish label for a known tuning, or the fallback text when the pitches are not a known tuning. */
function tuningLabel(tuning: readonly number[], fallback: string): string {
  const known = NAMED_TUNINGS.find((t) => t.pitches.every((p, i) => p === tuning[i]));
  return known ? known.label : fallback;
}

/**
 * Parses a tuning written as a name ("Drop D", "Meio tom abaixo", "Eb") or as six notes
 * low to high ("D A D G B E"). A leading "Afinação:" / "Tuning:" label is accepted.
 * Returns MIDI pitches, low E string first.
 */
export function parseTuning(text: string): { tuning: number[]; name: string } | null {
  let body = text.includes(':') ? text.slice(text.indexOf(':') + 1) : text;
  body = body.replace(/\([^)]*\)/g, ' ').trim();
  if (!body) return null;

  const tokens = body.split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 6 && tokens.every((t) => NOTE_NAME_RE.test(t))) {
    const tuning = tokens.map((t, i) => nearestMidi(notePitchClass(t) ?? 0, STANDARD_TUNING[i]));
    return { tuning, name: tuningLabel(tuning, tokens.join(' ')) };
  }

  const named = findNamedTuning(body);
  if (named) return { tuning: [...named.pitches], name: named.label };
  return null;
}

/** Tuning from the letters of a tab block (top row first). Null when it is standard or not valid. */
function tuningFromLetters(letters: readonly string[] | null): { tuning: number[]; name: string } | null {
  if (!letters || letters.length !== 6) return null;
  const lower = letters.map((l) => l.toLowerCase());
  if (!lower.every((l) => NOTE_NAME_RE.test(l))) return null;
  if (lower.join('') === 'ebgdae') return null;
  const lowToHigh = [...letters].reverse();
  const tuning = lowToHigh.map((l, i) => nearestMidi(notePitchClass(l) ?? 0, STANDARD_TUNING[i]));
  return { tuning, name: tuningLabel(tuning, lowToHigh.map((l) => l.toUpperCase()).join(' ')) };
}

// ---------------------------------------------------------------- Chord tokens and parsing

const CHORD_TOKEN_RE = /^[A-G](?:#|b)?(?:maj|min|dim|aug|sus|add|m|M|º|°|\+|-|\d|\(|\)|#|b)*(?:\/[A-G](?:#|b)?)?\*?$/;
/** Repeat markers that may appear next to chords: (2x), x2, |, %, -, :|. */
const REPEAT_TOKEN_RE = /^(?:\(\d+x\)|\(x\d+\)|x\d+|\d+x|:?\|+:?|%|-+|:)$/;

/** True for a chord written in Cifra Club notation (see the grammar in the module tests). */
export function isChordToken(token: string): boolean {
  return CHORD_TOKEN_RE.test(token);
}

/** Standard open-position shapes, low E first. Used before the generic search; checked against the chord's notes. */
const OPEN_SHAPES: Readonly<Record<string, readonly (number | null)[]>> = {
  C: [null, 3, 2, 0, 1, 0],
  Cmaj7: [null, 3, 2, 0, 0, 0],
  C7: [null, 3, 2, 3, 1, 0],
  Cadd9: [null, 3, 2, 0, 3, 0],
  D: [null, null, 0, 2, 3, 2],
  Dm: [null, null, 0, 2, 3, 1],
  D7: [null, null, 0, 2, 1, 2],
  Dm7: [null, null, 0, 2, 1, 1],
  Dsus4: [null, null, 0, 2, 3, 3],
  Dsus2: [null, null, 0, 2, 3, 0],
  Dmaj7: [null, null, 0, 2, 2, 2],
  E: [0, 2, 2, 1, 0, 0],
  Em: [0, 2, 2, 0, 0, 0],
  E7: [0, 2, 0, 1, 0, 0],
  Em7: [0, 2, 0, 0, 0, 0],
  Emaj7: [0, 2, 1, 1, 0, 0],
  Esus4: [0, 2, 2, 2, 0, 0],
  F: [1, 3, 3, 2, 1, 1],
  G: [3, 2, 0, 0, 0, 3],
  G7: [3, 2, 0, 0, 0, 1],
  Gmaj7: [3, 2, 0, 0, 0, 2],
  Gsus4: [3, 3, 0, 0, 1, 3],
  G6: [3, 2, 0, 0, 0, 0],
  A: [null, 0, 2, 2, 2, 0],
  Am: [null, 0, 2, 2, 1, 0],
  A7: [null, 0, 2, 0, 2, 0],
  A7sus4: [null, 0, 2, 0, 3, 0],
  Am7: [null, 0, 2, 0, 1, 0],
  Asus4: [null, 0, 2, 2, 3, 0],
  Asus2: [null, 0, 2, 2, 0, 0],
  Amaj7: [null, 0, 2, 1, 2, 0],
  A6: [null, 0, 2, 2, 2, 2],
  B: [null, 2, 4, 4, 4, 2],
  Bm: [null, 2, 4, 4, 3, 2],
  B7: [null, 2, 1, 2, 0, 2],
  Bm7: [null, 2, 0, 2, 0, 2],
};

interface ChordSpec {
  /** Spelled root, e.g. "Bb". */
  root: string;
  rootPc: number;
  /** Quality key used to look up OPEN_SHAPES, e.g. "", "m", "7", "maj7". */
  key: string;
  /** Distinct pitch classes of the chord. */
  pcs: number[];
  bassPc: number | null;
}

/** Parses Cifra Club chord notation into pitch classes. Null when it cannot be read. */
function parseChordName(name: string): ChordSpec | null {
  const clean = name.replace(/\*/g, '').replace(/\s+/g, '');
  const m = /^([A-G])(#|b)?(.*)$/.exec(clean);
  if (!m) return null;
  const rootPc = mod12(NATURAL_PC[m[1]] + accidentalOffset(m[2]));
  let quality = m[3];

  let bassPc: number | null = null;
  const slash = quality.indexOf('/');
  if (slash >= 0) {
    const bass = /^([A-G])(#|b)?$/.exec(quality.slice(slash + 1));
    if (!bass) return null;
    bassPc = mod12(NATURAL_PC[bass[1]] + accidentalOffset(bass[2]));
    quality = quality.slice(0, slash);
  }

  let minor = false;
  let dim = false;
  let aug = false;
  let half = false;
  if (/^(m7b5|m7\(b5\)|ø)/.test(quality)) {
    half = true;
    quality = quality.replace(/^(m7b5|m7\(b5\)|ø)/, '');
  } else if (/^(dim|º|°)/.test(quality)) {
    dim = true;
    quality = quality.replace(/^(dim|º|°)/, '');
  } else if (/^(aug|\+)/.test(quality)) {
    aug = true;
    quality = quality.replace(/^(aug|\+)/, '');
  } else if (/^(min|m)(?!aj)/.test(quality)) {
    minor = true;
    quality = quality.replace(/^(min|m)/, '');
  }

  const major7 = /maj|M/.test(quality); // "7M", "maj7", "M7"
  const seventh = /7|11|13/.test(quality);
  const ninth = /9/.test(quality);
  const sixth = /6/.test(quality);
  const sus4 = /sus(?!2)|sus4|\(4\)|^4$|\d4$/.test(quality);
  const sus2 = !sus4 && /sus2|\(2\)|^2$/.test(quality);

  let intervals: number[];
  let key: string;
  if (half) {
    intervals = [0, 3, 6, 10];
    key = 'm7b5';
  } else if (dim) {
    intervals = seventh ? [0, 3, 6, 9] : [0, 3, 6];
    key = seventh ? 'dim7' : 'dim';
  } else if (aug) {
    intervals = seventh ? [0, 4, 8, 10] : [0, 4, 8];
    key = seventh ? 'aug7' : 'aug';
  } else {
    const third = sus4 ? 5 : sus2 ? 2 : minor ? 3 : 4;
    intervals = [0, third, 7];
    if (sus4 || sus2) key = `${seventh ? '7' : ''}${sus4 ? 'sus4' : 'sus2'}`;
    else if (seventh && ninth) key = minor ? 'm9' : '9';
    else if (seventh) key = major7 ? (minor ? 'mmaj7' : 'maj7') : minor ? 'm7' : '7';
    else if (ninth) key = minor ? 'madd9' : 'add9';
    else if (sixth) key = minor ? 'm6' : '6';
    else key = minor ? 'm' : '';
    // A seventh is a minor 7th unless the chord says "M" or "maj" (7M = maj7). A bare 9 is add9.
    if (seventh) intervals.push(major7 ? 11 : 10);
    if (ninth) intervals.push(2);
    if (sixth && !seventh) intervals.push(9);
  }

  const pcs = [...new Set(intervals.map((i) => mod12(rootPc + i)))];
  return { root: m[1] + (m[2] ?? ''), rootPc, key, pcs, bassPc };
}

function sameSet(a: readonly number[], b: readonly number[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/** Pitch classes of the strings a shape plays, low to high. */
function shapePitchClasses(shape: readonly (number | null)[]): number[] {
  const out: number[] = [];
  shape.forEach((fret, i) => {
    if (fret !== null) out.push(mod12(OPEN_PCS[i] + fret));
  });
  return out;
}

/**
 * Finds a fingering that plays exactly the chord's pitch classes (every pitch class at least
 * once), with the lowest played note on the bass (or root). Prefers low positions, fewer
 * muted strings and open strings, and a hand span of at most 4 frets.
 */
function searchFingering(pcs: readonly number[], rootPc: number, bassPc: number | null): (number | null)[] | null {
  const wanted = bassPc ?? rootPc;
  const chordSet = new Set(pcs);
  const choices: (number | null)[][] = OPEN_PCS.map((open) => {
    const options: (number | null)[] = [null];
    for (let fret = 0; fret <= 12; fret++) if (chordSet.has(mod12(open + fret))) options.push(fret);
    return options;
  });

  const current: (number | null)[] = [null, null, null, null, null, null];
  let best: (number | null)[] | null = null;
  let bestScore = Infinity;

  const evaluate = (): void => {
    const played: number[] = [];
    for (let s = 0; s < 6; s++) if (current[s] !== null) played.push(s);
    if (played.length < 3) return;
    const lowest = played[0];
    const lowestFret = current[lowest] ?? 0;
    if (mod12(OPEN_PCS[lowest] + lowestFret) !== wanted) return;
    const covered = new Set(played.map((s) => mod12(OPEN_PCS[s] + (current[s] ?? 0))));
    if (pcs.some((pc) => !covered.has(pc))) return;

    const frets = played.map((s) => current[s] ?? 0);
    const fretted = frets.filter((f) => f > 0);
    const minFret = fretted.length ? Math.min(...fretted) : 0;
    const maxFret = fretted.length ? Math.max(...fretted) : 0;
    if (maxFret - minFret > 4) return;

    const openCount = frets.filter((f) => f === 0).length;
    const muted = 6 - played.length;
    const rootBonus = mod12(OPEN_PCS[lowest] + lowestFret) === rootPc ? 0 : 1;
    const score = minFret + (maxFret - minFret) + muted * 1.5 - openCount * 0.5 + rootBonus;
    if (score < bestScore) {
      bestScore = score;
      best = [...current];
    }
  };

  const fill = (s: number): void => {
    if (s === 6) {
      evaluate();
      return;
    }
    for (const option of choices[s]) {
      current[s] = option;
      fill(s + 1);
    }
  };
  fill(0);
  return best;
}

function chordFingering(spec: ChordSpec): (number | null)[] | null {
  const wantedBass = spec.bassPc ?? spec.rootPc;
  const open = OPEN_SHAPES[spec.root + spec.key];
  if (open) {
    const played = shapePitchClasses(open);
    if (sameSet(played, spec.pcs) && played[0] === wantedBass) return [...open];
  }
  return searchFingering(spec.pcs, spec.rootPc, spec.bassPc);
}

const shapeCache = new Map<string, (number | null)[] | null>();

/**
 * Frets of a chord in standard tuning without capo, low E string first (null = string not
 * played). Covers open shapes and movable barre shapes. Null when the name cannot be read.
 */
export function chordShape(name: string): (number | null)[] | null {
  let shape = shapeCache.get(name);
  if (shape === undefined) {
    const spec = isChordToken(name) ? parseChordName(name) : null;
    shape = spec ? chordFingering(spec) : null;
    shapeCache.set(name, shape);
  }
  return shape ? [...shape] : null;
}

// ---------------------------------------------------------------- Parsing the text

/** Lines of a pasted web page that are not part of the song (menus, footers, ads). */
const JUNK_PATTERNS: readonly RegExp[] = [
  /^menu\b/i,
  /^principal$/i,
  /^letra$/i,
  /^tabs?\s*pro\b/i,
  /^composi[cç][aã]o\s*:/i,
  /^cifra club\b/i,
  /^ir para\b/i,
  /^parte\s+\d+\s+de\s+\d+$/i,
  /^https?:\/\//i,
  /^(tocar|imprimir|compartilhar|ouvir|favoritar|avaliar|voltar|entrar|cadastrar)$/i,
  /^cifras? (relacionadas?|semelhantes?|similares?)\b/i,
  /^(publicidade|an[uú]ncio)\b/i,
  /^versões\b|^versiones\b|^versoes\b/i,
];

const HEADER_KEY_RE = /^(?:tom|tono|key|tonalidade)\s*:\s*(\S.*)$/i;
const HEADER_CAPO_RE = /^(?:capotraste|capo|cejilla)\b(.*)$/i;
const HEADER_TUNING_RE = /^(?:afina[^\s:]*|tuning)\s*:\s*(\S.*)$/i;
const SECTION_RE = /^\[([^\]]+)\]\s*(.*)$/;
const TAB_ROW_RE = /^\s*([A-Ga-g])\|(.*)$/;
const REPEAT_SUFFIX_RE = /\s*(?:\((\d+)x\)|\(x(\d+)\)|\s(\d+)x)\s*$/;

function isJunkLine(line: string): boolean {
  const text = line.trim();
  return text !== '' && JUNK_PATTERNS.some((re) => re.test(text));
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function isAlpha(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z]/.test(ch);
}

/** Chord names in a line, or null when the line is not only chords and repeat markers. */
function classifyChordLine(text: string): string[] | null {
  const chords: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    if (isChordToken(token)) chords.push(token);
    else if (!REPEAT_TOKEN_RE.test(token)) return null;
  }
  return chords.length > 0 ? chords : null;
}

function addContentLine(section: CifraSection, text: string): void {
  if (text === '') return;
  const chords = classifyChordLine(text);
  section.lines.push(chords ? { kind: 'chords', chords, raw: text } : { kind: 'lyrics', raw: text });
}

/** Splits a repeat marker such as "(3x)" off the end of a tab row. */
function splitRepeat(content: string): { content: string; repeat: number } {
  const m = REPEAT_SUFFIX_RE.exec(content);
  if (!m) return { content, repeat: 1 };
  const repeat = Number(m[1] ?? m[2] ?? m[3]);
  return { content: content.slice(0, m.index), repeat };
}

/**
 * Reads a Cifra Club header and body. Tolerates pasted web pages (junk lines are dropped and
 * lyric lines are kept as 'lyrics'). Never throws.
 */
export function parseCifra(raw: string, hint?: { title?: string; artist?: string }): ParsedCifra {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .filter((line) => !isJunkLine(line));

  let key: string | null = null;
  let capo = 0;
  let headerTuning: { tuning: number[]; name: string } | null = null;
  const state: { firstTabLetters: string[] | null } = { firstTabLetters: null };

  const root: CifraSection = { name: '', isTab: false, lines: [] };
  const sections: CifraSection[] = [];
  let current = root;
  let block: { letter: string; content: string }[] = [];
  let blockRepeat = 1;

  const flushBlock = (): void => {
    if (block.length === 6) {
      current.lines.push({ kind: 'tab', rows: block.map((r) => r.content), repeat: blockRepeat });
      if (state.firstTabLetters === null) state.firstTabLetters = block.map((r) => r.letter);
    }
    block = [];
    blockRepeat = 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.trim();

    const row = TAB_ROW_RE.exec(line);
    if (row) {
      const split = splitRepeat(row[2]);
      block.push({ letter: row[1], content: split.content });
      if (split.repeat > 1) blockRepeat = split.repeat;
      if (block.length === 6) flushBlock();
      continue;
    }
    if (block.length > 0) {
      // One stray blank line may sit inside a block (before its 6th string line).
      const tolerated = text === '' && block.length < 6 && TAB_ROW_RE.test(lines[i + 1] ?? '');
      if (tolerated) continue;
      block = [];
      blockRepeat = 1;
    }
    if (text === '') continue;

    if (text.length <= 100) {
      const keyMatch = HEADER_KEY_RE.exec(text);
      if (keyMatch) {
        if (key === null) key = keyMatch[1].trim();
        continue;
      }
      const capoMatch = HEADER_CAPO_RE.exec(text);
      if (capoMatch) {
        const num = /\d{1,2}/.exec(capoMatch[1]);
        if (num && capo === 0 && Number(num[0]) <= 12) capo = Number(num[0]);
        continue;
      }
      const tuningMatch = HEADER_TUNING_RE.exec(text);
      if (tuningMatch) {
        if (headerTuning === null) headerTuning = parseTuning(tuningMatch[1]);
        continue;
      }
    }

    const section = SECTION_RE.exec(text);
    if (section) {
      const name = section[1].trim();
      current = { name, isTab: /^tab\b/i.test(name), lines: [] };
      sections.push(current);
      addContentLine(current, section[2].trim());
      continue;
    }
    addContentLine(current, text);
  }

  const allSections = root.lines.length > 0 ? [root, ...sections] : sections;
  for (const s of allSections) s.isTab = s.isTab || s.lines.some((l) => l.kind === 'tab');

  const inferred = headerTuning === null ? tuningFromLetters(state.firstTabLetters) : null;
  const tuningInfo = headerTuning ?? inferred ?? { tuning: [...STANDARD_TUNING], name: 'Estándar' };

  const chordNames: string[] = [];
  for (const s of allSections) {
    for (const l of s.lines) {
      if (l.kind !== 'chords') continue;
      for (const c of l.chords) if (!chordNames.includes(c)) chordNames.push(c);
    }
  }

  const textLines: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (textLines.length > 0 && textLines[textLines.length - 1] !== '') textLines.push('');
    } else {
      textLines.push(line);
    }
  }
  while (textLines.length > 0 && textLines[textLines.length - 1] === '') textLines.pop();

  const hasTabs = allSections.some((s) => s.lines.some((l) => l.kind === 'tab'));
  const hasChords = allSections.some((s) => s.lines.some((l) => l.kind === 'chords'));

  return {
    title: hint?.title ?? '',
    artist: hint?.artist ?? '',
    key,
    capo,
    tuning: tuningInfo.tuning,
    tuningName: tuningInfo.name,
    sections: allSections,
    text: textLines.join('\n'),
    chordNames,
    hasTabs,
    hasChords,
  };
}

// ---------------------------------------------------------------- Tab blocks

interface TabNote {
  col: number;
  /** alphaTex string number: 1 = high e ... 6 = low E. */
  string: number;
  /** Null for a dead (muted) note. */
  fret: number | null;
  effects: string[];
}

/** Techniques written right after a fret number: h/p, /, \, b (bend), ~ (vibrato). */
function effectsAfter(content: string, index: number): string[] {
  const ch = content[index];
  if (ch === 'h' || ch === 'p') return ['h'];
  if (ch === '/' || ch === '\\') return ['sl'];
  if (ch === 'b' && isDigit(content[index + 1])) return ['b (0 4)'];
  if (ch === '~') return ['v'];
  return [];
}

/** Notes of one tab row. Multi-digit frets are one note; bend and release targets are skipped. */
function readTabRow(content: string, string: number): TabNote[] {
  const out: TabNote[] = [];
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (isDigit(ch)) {
      let j = i;
      while (j < content.length && isDigit(content[j])) j++;
      // "9b11" and "b9r7": a number right after b or r that follows a fret is a bend/release target.
      const continuation = i >= 2 && (content[i - 1] === 'b' || content[i - 1] === 'r') && isDigit(content[i - 2]);
      if (!continuation) {
        out.push({ col: i, string, fret: Number(content.slice(i, j)), effects: effectsAfter(content, j) });
      }
      i = j;
      continue;
    }
    if ((ch === 'x' || ch === 'X') && !isAlpha(content[i - 1]) && !isAlpha(content[i + 1]) && !isDigit(content[i + 1])) {
      out.push({ col: i, string, fret: null, effects: [] });
    }
    i++;
  }
  return out;
}

function noteToken(note: TabNote): string {
  if (note.fret === null) return `x.${note.string}`;
  const effects = note.effects.length > 0 ? `{${note.effects.join(' ')}}` : '';
  return `${note.fret}.${note.string}${effects}`;
}

function beatToken(notes: readonly TabNote[]): string {
  if (notes.length === 1) return noteToken(notes[0]);
  return `(${notes.map(noteToken).join(' ')})`;
}

/**
 * Bars of eighth notes for one tab block. Each column where a note starts is one eighth note;
 * notes in the same column are struck together. The block is repeated `repeat` times (max 4).
 */
function tabBars(rows: readonly string[], repeat: number): string[] {
  const columns = new Map<number, TabNote[]>();
  rows.forEach((content, row) => {
    for (const note of readTabRow(content, row + 1)) {
      const list = columns.get(note.col) ?? [];
      list.push(note);
      columns.set(note.col, list);
    }
  });
  const beats = [...columns.keys()]
    .sort((a, b) => a - b)
    .map((col) => beatToken(columns.get(col) ?? []));

  const bars: string[] = [];
  for (let start = 0; start < beats.length; start += 8) {
    const slice = beats.slice(start, start + 8);
    while (slice.length < 8) slice.push('r');
    bars.push(`:8 ${slice.join(' ')} |`);
  }

  const copies = Math.min(4, Math.max(1, Math.floor(repeat) || 1));
  const out: string[] = [];
  for (let c = 0; c < copies; c++) out.push(...bars);
  return out;
}

// ---------------------------------------------------------------- alphaTex

function midiToAlphaTex(midi: number): string {
  return `${SHARP_NAMES[mod12(midi)]}${Math.floor(midi / 12) - 1}`;
}

function quoted(text: string): string {
  return `"${text.replace(/"/g, "'")}"`;
}

/** Section name without the "Tab - " prefix. */
function sectionDisplayName(name: string): string {
  return name.replace(/^tab\s*-\s*/i, '').trim();
}

/** For "Tab - X" returns "x" (lowercase), otherwise null. */
function tabTargetName(name: string): string | null {
  const m = /^tab\s*-\s*(.+)$/i.exec(name.trim());
  return m ? m[1].trim().toLowerCase() : null;
}

/**
 * Shapes are written for standard tuning: on a retuned string, move the fret so the note
 * sounds the same (drop D: G chord's 6th string goes from fret 3 to 5). A string that
 * would need a negative fret is left out.
 */
function chordBar(name: string, tuning: readonly number[], lyric = '', strum: CifraStrum = 'x4'): string {
  const label = name.replace(/\*/g, '');
  const shape = chordShape(name);
  const txt = lyric ? ` txt ${quoted(lyric)}` : '';
  if (!shape) return `:1 r{txt ${quoted(lyric ? `${label} · ${lyric}` : label)}} |`;
  const notes = shape
    .map((fret, i) => (fret === null ? null : fret + STANDARD_TUNING[i] - (tuning[i] ?? STANDARD_TUNING[i])))
    .map((fret, i) => (fret === null || fret < 0 ? null : `${fret}.${6 - i}`))
    .filter((n): n is string => n !== null);
  const chord = `(${notes.join(' ')})`;
  // Four down strums per bar: the name and the words go on the first one.
  if (strum === 'x4') return `:4 ${chord}{ch ${quoted(label)}${txt}} ${chord} ${chord} ${chord} |`;
  if (strum !== 'x1') {
    // Rhythm written as eighths: each strum lasts until the next one.
    const hits = [...strum].flatMap((c, i) => (c === '-' ? [] : [i]));
    return `${hits
      .map((at, k) => {
        const lasts = (hits[k + 1] ?? strum.length) - at;
        const value = lasts === 1 ? ':8' : lasts === 2 ? ':4' : ':2';
        return `${value} ${chord}${k === 0 ? `{ch ${quoted(label)}${txt}}` : ''}`;
      })
      .join(' ')} |`;
  }
  return `:1 ${chord}{ch ${quoted(label)}${txt}} |`;
}

/**
 * 'x4': four down strums per chord bar (default); 'x1': one strum per bar (easier). Anything
 * else is the rhythm of the bar in eighths, starting on beat 1: 'D-DU-UDU' (down, up, - = let
 * ring; gaps between strums of 1, 2 or 4 eighths).
 */
export type CifraStrum = 'x4' | 'x1' | (string & {});

/** Marks a tab generated with lyrics; older tabs are regenerated when opened. */
export const CIFRA_TEX_MARK = '// tabbithop: letra 3';

/**
 * The words sung over each chord of a chord line: the lyric line right below it is cut at
 * the columns where the chords are written (text before the first chord goes with it, and a
 * word cut in two goes to the chord where it starts). Empty strings without a lyric line.
 */
export function lyricsForChords(chordLine: string, chordCount: number, lyricLine: string | null): string[] {
  const out = new Array<string>(chordCount).fill('');
  if (!lyricLine || !lyricLine.trim() || chordCount === 0) return out;
  const cols = [...chordLine.matchAll(/\S+/g)].filter((m) => isChordToken(m[0])).map((m) => m.index ?? 0);
  if (cols.length !== chordCount) {
    out[0] = lyricLine.replace(/\s+/g, ' ').trim();
    return out;
  }
  // Move each cut back to the start of the word it falls in.
  const cuts = cols.map((c, i) => {
    if (i === 0) return 0;
    let k = Math.min(c, lyricLine.length);
    while (k > 0 && k < lyricLine.length && /\S/.test(lyricLine[k - 1]) && /\S/.test(lyricLine[k])) k--;
    return k;
  });
  for (let i = 0; i < chordCount; i++) {
    const to = i + 1 < chordCount ? Math.max(cuts[i], cuts[i + 1]) : lyricLine.length;
    out[i] = lyricLine.slice(cuts[i], to).replace(/\s+/g, ' ').trim();
  }
  return out;
}

/**
 * alphaTex score for practice: one track with the tuning and capo of the sheet. Chord lines
 * become strummed bars (four strums, or one); tab blocks become eighth-note bars. A section with chord
 * lines followed by "Tab - <same name>" (or one that contains tab blocks) only keeps the tab.
 */
export function cifraToAlphaTex(parsed: ParsedCifra, opts: { tempo?: number; strum?: CifraStrum } = {}): string {
  const tempo = Math.min(300, Math.max(20, Math.round(opts.tempo ?? 70)));
  const body: string[] = [];
  const sections = parsed.sections;

  sections.forEach((section, index) => {
    const label = sectionDisplayName(section.name);
    const next = sections[index + 1];
    const ownName = section.name.trim().toLowerCase();
    const hasTabLines = section.lines.some((l) => l.kind === 'tab');
    const replacedByTab =
      ownName !== '' && next !== undefined && next.isTab && tabTargetName(next.name) === ownName;

    let sectionStart = true;
    const emit = (bar: string): void => {
      if (sectionStart && label) body.push(`\\section ${quoted(label)}`);
      sectionStart = false;
      body.push(bar);
    };

    section.lines.forEach((line, li) => {
      if (line.kind === 'chords') {
        if (hasTabLines || replacedByTab) return;
        const next = section.lines[li + 1];
        const words = lyricsForChords(line.raw, line.chords.length, next?.kind === 'lyrics' ? next.raw : null);
        line.chords.forEach((chord, ci) => emit(chordBar(chord, parsed.tuning, words[ci], opts.strum)));
      } else if (line.kind === 'tab') {
        for (const bar of tabBars(line.rows, line.repeat)) emit(bar);
      }
    });
  });

  if (body.length === 0) body.push(':1 r |');

  const header = [
    CIFRA_TEX_MARK,
    `\\title ${quoted(parsed.title.trim() || 'Cifra')}`,
    ...(parsed.artist.trim() ? [`\\artist ${quoted(parsed.artist.trim())}`] : []),
    `\\tempo ${tempo}`,
    '\\track "Guitarra"',
    '\\staff {tabs}',
    `\\tuning (${[...parsed.tuning].reverse().map(midiToAlphaTex).join(' ')})`,
    ...(parsed.capo > 0 ? [`\\capo ${parsed.capo}`] : []),
    '.',
  ];
  return [...header, ...body].join('\n');
}

// ---------------------------------------------------------------- Help texts

function semitoneText(n: number): string {
  const a = Math.abs(n);
  const whole = Math.floor(a / 2);
  const half = a % 2 === 1;
  const wholeText = whole === 1 ? t('1 tono') : t('{n} tonos', { n: whole });
  const tones = whole === 0 ? t('medio tono') : `${wholeText}${half ? t(' y medio') : ''}`;
  return a === 1 ? t('1 semitono ({tones})', { tones }) : t('{n} semitonos ({tones})', { n: a, tones });
}

/**
 * Spanish instructions to retune from standard, one per string that changes, low E first.
 * Empty array for standard tuning.
 */
export function tuningInstructions(tuning: readonly number[]): string[] {
  const out: string[] = [];
  tuning.forEach((midi, i) => {
    const diff = midi - STANDARD_TUNING[i];
    if (diff === 0) return;
    const amount = semitoneText(diff);
    const action = diff < 0 ? t('bájala {amount}', { amount }) : t('súbela {amount}', { amount });
    const from = SPANISH_NAMES[mod12(STANDARD_TUNING[i])];
    const to = SPANISH_NAMES[mod12(midi)];
    out.push(
      t('Cuerda {n} ({label}): {action}, de {from} a {to}', { n: 6 - i, label: STRING_LABELS[i], action, from, to }),
    );
  });
  return out;
}

/** "Sin capo" or "Capo en el traste N". */
export function capoLabel(capo: number): string {
  return capo > 0 ? t('Capo en el traste {n}', { n: capo }) : t('Sin capo');
}
