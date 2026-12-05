/** Guided plan of verification trials: which chord or note to play next, by category. */
import { mostSimilarChord, PHASE1_CHORDS, type ChordName } from '../music/chords';
import { fretToMidi, type StringNumber } from '../music/notes';
import { t } from '../i18n';

export type Category = 'nota' | 'acorde' | 'transicion' | 'trampa';
export type Mode = 'rapida' | 'completa';

export const CATEGORY_LABEL: Record<Category, string> = {
  nota: t('Notas sueltas'),
  acorde: t('Acordes aislados'),
  transicion: t('Cambios de acorde sin apagar'),
  trampa: t('Trampas (toco otro acorde parecido)'),
};

/** Trials per category and the largest error rate accepted (95 % confidence). */
export const MODES: Record<Mode, { counts: Record<Category, number>; maxRate: number; label: string }> = {
  rapida: { counts: { acorde: 24, transicion: 24, trampa: 16, nota: 24 }, maxRate: 0.2, label: t('Rápida (~15 min, error ≤ 20 %)') },
  completa: { counts: { acorde: 48, transicion: 50, trampa: 32, nota: 60 }, maxRate: 0.1, label: t('Completa (~45 min, error ≤ 10 %)') },
};

export interface PlanItem {
  category: Category;
  kind: 'chord' | 'note';
  /** Chord name or note name like "A2". */
  expected: string;
  /** Chord that should still be ringing (transitions). */
  prev: ChordName | null;
  /** Chord to play on purpose instead (traps). */
  played: ChordName | null;
  string: StringNumber | null;
  fret: number | null;
  midi: number | null;
}

const PAIRS: readonly [ChordName, ChordName][] = [
  ['E', 'Em'], ['A', 'Am'], ['D', 'Dm'], ['C', 'Am'], ['G', 'Em'],
  ['C', 'G'], ['G', 'D'], ['D', 'A'], ['A', 'E'], ['Em', 'Am'],
];
const STRINGS: StringNumber[] = [6, 5, 4, 3, 2, 1];
const FRETS = [0, 1, 2, 3, 5];

function shuffle<T>(items: readonly T[], rnd: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Cycles through a shuffled pool so every item appears about equally often. */
function take<T>(pool: readonly T[], n: number, rnd: () => number): T[] {
  const out: T[] = [];
  while (out.length < n) out.push(...shuffle(pool, rnd));
  return out.slice(0, n);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function noteName(midi: number): string {
  return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

export function buildPlan(mode: Mode, rnd: () => number = Math.random): PlanItem[] {
  const n = MODES[mode].counts;
  const blank = { prev: null, played: null, string: null, fret: null, midi: null };
  const plan: PlanItem[] = [];
  for (const c of take(PHASE1_CHORDS, n.acorde, rnd)) {
    plan.push({ ...blank, category: 'acorde', kind: 'chord', expected: c });
  }
  for (const [from, to] of take(PAIRS, n.transicion, rnd)) {
    plan.push({ ...blank, category: 'transicion', kind: 'chord', expected: to, prev: from });
  }
  for (const c of take(PHASE1_CHORDS, n.trampa, rnd)) {
    plan.push({ ...blank, category: 'trampa', kind: 'chord', expected: c, played: mostSimilarChord(c) });
  }
  const targets = STRINGS.flatMap((s) => FRETS.map((f) => ({ s, f })));
  for (const { s, f } of take(targets, n.nota, rnd)) {
    const midi = fretToMidi(s, f);
    plan.push({ ...blank, category: 'nota', kind: 'note', expected: noteName(midi), string: s, fret: f, midi });
  }
  return plan;
}
