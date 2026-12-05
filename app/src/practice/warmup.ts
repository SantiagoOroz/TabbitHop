import { CHORD_VOICINGS, PHASE1_CHORDS, type ChordName } from '../music/chords';
import { OPEN_STRING_MIDI, type StringNumber } from '../music/notes';
import { t } from '../i18n';

/**
 * Warm-up generator. Produces alphaTex (alphaTab's text score format) that is rendered and
 * played like a song, so the microphone can check it the same way.
 *
 * alphaTex notes are written `fret.string`, with string 1 = high e and string 6 = low E.
 * Each bar is 4/4 and is written as `:<duration> <beats...>`, so a bar holds either 4 quarter
 * notes, 8 eighth notes or one whole note / chord.
 */

export type WarmupKind = 'escala' | 'arpegios' | 'cambios' | 'cromatico' | 'mixto';

export interface WarmupOptions {
  kind: WarmupKind;
  /** Tempo in beats per minute. Clamped to 20..300. */
  bpm: number;
  /** Number of 4/4 bars. Clamped to 1..64. */
  bars: number;
  /** PRNG seed. The same seed and options always give the same text. Random when omitted. */
  seed?: number;
  /** Difficulty: 1 = quarter notes / whole-note chords, 2 = eighths / quarter strums, 3 = eighths for chords too. */
  level?: 1 | 2 | 3;
}

export interface WarmupResult {
  title: string;
  description: string;
  alphaTex: string;
}

interface Position {
  string: StringNumber;
  fret: number;
}

interface BarSpec {
  /** Duration of every beat in this bar: 1 = whole, 4 = quarter, 8 = eighth. */
  duration: 1 | 4 | 8;
  /** alphaTex beat tokens: "fret.string" or "(fret.string fret.string ...)" for strums. */
  items: string[];
}

interface Generator {
  rng: () => number;
  level: 1 | 2 | 3;
}

/** Strings from high e (1) down to low E (6): the order of CHORD_VOICINGS indices reversed. */
const VOICING_STRINGS: readonly StringNumber[] = [6, 5, 4, 3, 2, 1];

/** Intervals in semitones from the root. */
const SCALES = {
  pentatonicaMenor: { label: t('pentatónica menor'), intervals: [0, 3, 5, 7, 10] },
  mayor: { label: t('mayor'), intervals: [0, 2, 4, 5, 7, 9, 11] },
} as const;

/** Roots placed in one position. D does not fit on the 6th string with frets 0-8, so it uses the 5th. */
const SCALE_ROOTS: readonly { name: string; string: StringNumber; fret: number }[] = [
  { name: 'E', string: 6, fret: 0 },
  { name: 'A', string: 6, fret: 5 },
  { name: 'G', string: 6, fret: 3 },
  { name: 'C', string: 6, fret: 8 },
  { name: 'D', string: 5, fret: 5 },
];

const KIND_TITLES: Record<WarmupKind, string> = {
  escala: t('Calentamiento: escala'),
  arpegios: t('Calentamiento: arpegios'),
  cambios: t('Calentamiento: cambios de acorde'),
  cromatico: t('Calentamiento: cromático 1-2-3-4'),
  mixto: t('Calentamiento: mixto'),
};

/** Mulberry32: small, fast, deterministic PRNG. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

function midiOf(pos: Position): number {
  return OPEN_STRING_MIDI[pos.string] + pos.fret;
}

function token(pos: Position): string {
  return `${pos.fret}.${pos.string}`;
}

/** Ascending run over one octave, then back down: a cycle that is repeated across bars. */
function ascendDescendCycle(sorted: Position[]): Position[] {
  if (sorted.length <= 2) return sorted;
  return [...sorted, ...sorted.slice(1, -1).reverse()];
}

function scaleBars(g: Generator, bars: number): BarSpec[] {
  const root = pick(g.rng, SCALE_ROOTS);
  const scale = g.rng() < 0.5 ? SCALES.pentatonicaMenor : SCALES.mayor;
  const rootMidi = OPEN_STRING_MIDI[root.string] + root.fret;
  const pitchClasses = new Set(scale.intervals.map((i) => (rootMidi + i) % 12));

  // All scale notes in one 5-fret box starting at the root fret, one note per pitch.
  const seen = new Set<number>();
  const box: Position[] = [];
  for (const string of [6, 5, 4, 3, 2, 1] as const) {
    for (let fret = root.fret; fret <= root.fret + 4; fret++) {
      const pos: Position = { string, fret };
      const midi = midiOf(pos);
      if (!pitchClasses.has(midi % 12) || seen.has(midi)) continue;
      seen.add(midi);
      box.push(pos);
    }
  }
  box.sort((a, b) => midiOf(a) - midiOf(b));

  const octave = box.filter((p) => midiOf(p) >= rootMidi && midiOf(p) <= rootMidi + 12);
  const cycle = ascendDescendCycle(octave);
  const slots = g.level >= 2 ? 8 : 4;
  const duration = g.level >= 2 ? 8 : 4;

  const out: BarSpec[] = [];
  let index = 0;
  for (let b = 0; b < bars; b++) {
    const items: string[] = [];
    for (let s = 0; s < slots; s++) {
      items.push(token(cycle[index % cycle.length]));
      index++;
    }
    out.push({ duration, items });
  }
  return out;
}

function arpeggioBars(g: Generator, bars: number): BarSpec[] {
  const out: BarSpec[] = [];
  const slots = g.level >= 2 ? 8 : 4;
  const duration = g.level >= 2 ? 8 : 4;
  for (let b = 0; b < bars; b++) {
    const chord = pick(g.rng, PHASE1_CHORDS);
    const frets = CHORD_VOICINGS[chord];
    const positions: Position[] = [];
    frets.forEach((fret, i) => {
      if (fret === null) return;
      positions.push({ string: VOICING_STRINGS[i], fret });
    });
    const cycle = ascendDescendCycle(positions);
    const items: string[] = [];
    for (let s = 0; s < slots; s++) items.push(token(cycle[s % cycle.length]));
    out.push({ duration, items });
  }
  return out;
}

/** One strummed chord as a single alphaTex beat. */
function strum(chord: ChordName): string {
  const frets = CHORD_VOICINGS[chord];
  const parts: string[] = [];
  frets.forEach((fret, i) => {
    if (fret === null) return;
    parts.push(token({ string: VOICING_STRINGS[i], fret }));
  });
  return `(${parts.join(' ')})`;
}

/** Two different random open chords. */
function randomPair(rng: () => number): [ChordName, ChordName] {
  const first = pick(rng, PHASE1_CHORDS);
  let second = pick(rng, PHASE1_CHORDS);
  while (second === first) second = pick(rng, PHASE1_CHORDS);
  return [first, second];
}

function chordBars(g: Generator, bars: number): BarSpec[] {
  // Each pair of bars alternates between two random distinct chords (A, B, A, B, then a new pair).
  // Level sets the strum rhythm: 1 = one whole-note strum per bar, 2 = quarter strums, 3 = eighth strums.
  const out: BarSpec[] = [];
  let pair = randomPair(g.rng);
  for (let b = 0; b < bars; b++) {
    if (b > 0 && b % 2 === 0) pair = randomPair(g.rng);
    const chord = b % 2 === 0 ? pair[0] : pair[1];
    if (g.level === 1) {
      out.push({ duration: 1, items: [strum(chord)] });
    } else {
      const slots = g.level === 2 ? 4 : 8;
      out.push({
        duration: g.level === 2 ? 4 : 8,
        items: Array.from({ length: slots }, () => strum(chord)),
      });
    }
  }
  return out;
}

function chromaticBars(g: Generator, bars: number): BarSpec[] {
  const out: BarSpec[] = [];
  const offset = Math.floor(g.rng() * 9);
  for (let b = 0; b < bars; b++) {
    const string = (6 - (b % 6)) as StringNumber; // moves across the strings
    const start = 1 + ((b + offset) % 9); // moves up one fret per bar, stays within 1..12
    const ladder = [start, start + 1, start + 2, start + 3].map((fret) => token({ string, fret }));
    if (g.level === 1) out.push({ duration: 4, items: ladder });
    else out.push({ duration: 8, items: [...ladder, ...[...ladder].reverse()] });
  }
  return out;
}

function mixedBars(g: Generator, bars: number): BarSpec[] {
  const kinds: Exclude<WarmupKind, 'mixto'>[] = ['escala', 'arpegios', 'cambios', 'cromatico'];
  const out: BarSpec[] = [];
  while (out.length < bars) {
    const segment = Math.min(bars - out.length, 1 + Math.floor(g.rng() * 2));
    out.push(...barsFor(pick(g.rng, kinds), g, segment));
  }
  return out;
}

function barsFor(kind: Exclude<WarmupKind, 'mixto'>, g: Generator, bars: number): BarSpec[] {
  switch (kind) {
    case 'escala':
      return scaleBars(g, bars);
    case 'arpegios':
      return arpeggioBars(g, bars);
    case 'cambios':
      return chordBars(g, bars);
    case 'cromatico':
      return chromaticBars(g, bars);
  }
}

function describe(kind: WarmupKind, bpm: number, bars: number, level: number): string {
  const levelText =
    level === 1
      ? t('nivel 1 (negras y redondas)')
      : level === 2
        ? t('nivel 2 (corcheas)')
        : t('nivel 3 (corcheas y rasgueos rápidos)');
  const what: Record<WarmupKind, string> = {
    escala: t('Escala por una posición, subiendo y bajando.'),
    arpegios: t('Arpegios de acordes abiertos, cambio de acorde en cada compás.'),
    cambios: t('Cambios entre dos acordes abiertos, rasgueados.'),
    cromatico: t('Ejercicio 1-2-3-4 por cuerdas, una vez por compás más arriba.'),
    mixto: t('Tramos cortos de escalas, arpegios, cambios y cromático.'),
  };
  return t('{what} {bars} compases a {bpm} BPM, {level}.', { what: what[kind], bars, bpm, level: levelText });
}

/**
 * Generates a warm-up as alphaTex. Only parses the output of this function: the
 * alphaTex text is the contract with alphaTab, so keep the header and bar format stable.
 */
export function generateWarmup(opts: WarmupOptions): WarmupResult {
  const bpm = Math.min(300, Math.max(20, Math.round(opts.bpm)));
  const bars = Math.min(64, Math.max(1, Math.round(opts.bars)));
  const level = opts.level === 2 || opts.level === 3 ? opts.level : 1;
  const seed = opts.seed ?? Math.floor(Math.random() * 0xffffffff);
  const g: Generator = { rng: mulberry32(seed), level };

  let specs: BarSpec[];
  switch (opts.kind) {
    case 'mixto':
      specs = mixedBars(g, bars);
      break;
    case 'escala':
    case 'arpegios':
    case 'cambios':
    case 'cromatico':
      specs = barsFor(opts.kind, g, bars);
      break;
    default:
      throw new Error(`Unknown warm-up kind: ${String(opts.kind)}`);
  }

  const title = KIND_TITLES[opts.kind];
  const header = [
    `\\title "${title.replace(/"/g, '')}"`,
    `\\tempo ${bpm}`,
    '\\tuning (E4 B3 G3 D3 A2 E2)',
    '\\ts (4 4)',
    '.',
  ];
  const body = specs.map((s) => `:${s.duration} ${s.items.join(' ')} |`);
  return {
    title,
    description: describe(opts.kind, bpm, bars, level),
    alphaTex: [...header, ...body].join('\n'),
  };
}
