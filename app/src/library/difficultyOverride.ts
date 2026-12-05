/**
 * Difficulty the user sets by hand (1..10) for a song. It replaces the automatic estimate
 * everywhere (list, sorting, Práctica). Stored in localStorage, keyed by the built-in id,
 * the source url or the song id.
 */
import { levelFromRating, scoreFromRating, type Difficulty } from './difficulty';
import { t } from '../i18n';

const KEY = 'aprender-guitarra.dificultad-manual';

function load(): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Stable key of a song record (only the fields that matter). */
export function difficultyKey(song: { id?: number; cifra?: { builtinId?: string; sourceUrl: string | null } }): string {
  return song.cifra?.builtinId ?? song.cifra?.sourceUrl ?? `id:${song.id ?? '?'}`;
}

export function getManualRating(key: string): number | null {
  const v = load()[key];
  return typeof v === 'number' && v >= 1 && v <= 10 ? v : null;
}

/** Sets the rating (rounded, clamped to 1..10); null removes it. */
export function setManualRating(key: string, rating: number | null): void {
  const all = load();
  if (rating === null) delete all[key];
  else all[key] = Math.min(10, Math.max(1, Math.round(rating)));
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the estimate is used */
  }
}

/** The difficulty with the user's rating on top, if there is one. */
export function withManualRating(key: string, d: Difficulty): Difficulty {
  const manual = getManualRating(key);
  if (manual === null) return d;
  const level = levelFromRating(manual);
  const labels: Difficulty['label'][] = ['Muy fácil', 'Fácil', 'Intermedia', 'Difícil', 'Muy difícil'];
  return {
    ...d,
    rating: manual,
    level,
    label: t(labels[level - 1]) as Difficulty['label'],
    score: scoreFromRating(manual),
    reasons: [t('Dificultad puesta por ti: {n}/10', { n: manual }), ...d.reasons],
  };
}
