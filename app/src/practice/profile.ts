import type * as alphaTab from '@coderline/alphatab';
import type { Technique } from '../core/contracts';
import { t } from '../i18n';

export interface SongProfile {
  /** Number of sounding notes (tied continuations excluded). */
  notes: number;
  /** Beats with two or more sounding notes struck together. */
  chords: number;
  /** Count of notes using each technique. Every key is present (0 when unused). */
  techniques: Record<Technique, number>;
  /** Densest 2-second window of notes at 100 % tempo, in notes per second. */
  maxNotesPerSecond: number;
  /** Tempo of the score (its first tempo; tempo changes are ignored). */
  tempoBpm: number;
  /** True when a beat looks like a barre chord (see `songProfile`). */
  usesBarre: boolean;
  /** Difficulty 1..10, see `difficultyOf`. */
  difficulty: number;
  /** Spanish summary lines for the UI. */
  summary: string[];
}

/** alphaTab uses 960 MIDI ticks per quarter note. */
const TICKS_PER_QUARTER = 960;
/** Window length for the density measure, in seconds at 100 % tempo. */
const DENSITY_WINDOW_SEC = 2;

const TECHNIQUE_LABELS: Record<Technique, string> = {
  hammer: t('hammer-on'),
  pull: t('pull-off'),
  slide: t('slides'),
  bend: t('bends'),
  vibrato: t('vibrato'),
  palmMute: t('palm mute'),
  deadNote: t('notas muertas'),
  harmonic: t('armónicos'),
  tap: t('tapping'),
  letRing: t('let ring'),
};

const TECHNIQUE_KEYS = Object.keys(TECHNIQUE_LABELS) as Technique[];

/**
 * Difficulty 1..10 from five terms (each capped, so the sum stays within 9 points):
 *   1 (base)
 * + min(3, notesPerSecond / 2.5)            density
 * + min(2.5, techniquesPerNote * 12)        technique use (about 21 % of notes = max)
 * + min(1.5, chordBeatsRatio * 3)           chords (50 % of beats = max)
 * + 1 if the song uses barre chords
 * + min(1, max(0, (tempoBpm - 80) / 120))   tempo above 80 BPM
 * The result is rounded and clamped to 1..10.
 */
export function difficultyOf(p: {
  maxNotesPerSecond: number;
  techniqueTotal: number;
  notes: number;
  chords: number;
  beats: number;
  usesBarre: boolean;
  tempoBpm: number;
}): number {
  const densityPts = Math.min(3, p.maxNotesPerSecond / 2.5);
  const techniquePts = Math.min(2.5, (p.techniqueTotal / Math.max(1, p.notes)) * 12);
  const chordPts = Math.min(1.5, (p.chords / Math.max(1, p.beats)) * 3);
  const barrePts = p.usesBarre ? 1 : 0;
  const tempoPts = Math.min(1, Math.max(0, (p.tempoBpm - 80) / 120));
  const raw = 1 + densityPts + techniquePts + chordPts + barrePts + tempoPts;
  return Math.min(10, Math.max(1, Math.round(raw)));
}

/**
 * Technique and difficulty profile of one track, from the first voice of each bar of the track.
 *
 * - hammer / pull: origin notes of a hammer-on or pull-off. A pull is a slur to a lower fret.
 * - slide: any slide in or out. bend: notes with bend points. vibrato, palmMute, deadNote,
 *   harmonic, letRing: note flags. tap: beat-level tap flag.
 * - usesBarre: a beat with at least 4 notes whose lowest-sounding note is fretted and shares
 *   its fret with at least one other note (see `isBarreShape`).
 * - maxNotesPerSecond: uses the score's first tempo; tempo changes are ignored.
 *
 * @throws RangeError when `trackIndex` is not a track of the score.
 */
export function songProfile(score: alphaTab.model.Score, trackIndex: number): SongProfile {
  const track = score.tracks[trackIndex];
  if (!track) throw new RangeError(`No track ${trackIndex} in the score`);

  const tempoBpm = score.tempo;
  const techniques = Object.fromEntries(TECHNIQUE_KEYS.map((k) => [k, 0])) as Record<Technique, number>;

  let notes = 0;
  let chords = 0;
  let beats = 0;
  let usesBarre = false;
  const onsets: { sec: number; count: number }[] = [];

  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      const voice = bar.voices[0];
      if (!voice) continue;
      for (const beat of voice.beats) {
        if (beat.isRest) continue;
        beats++;
        const sounding = beat.notes.filter((n) => !n.isTieDestination);
        if (sounding.length === 0) continue;
        notes += sounding.length;
        if (sounding.length >= 2) chords++;
        onsets.push({
          sec: (beat.absolutePlaybackStart / TICKS_PER_QUARTER) * (60 / tempoBpm),
          count: sounding.length,
        });

        if (sounding.length >= 4 && isBarreShape(sounding)) usesBarre = true;

        for (const note of sounding) {
          if (note.isHammerPullOrigin) {
            const dest = note.hammerPullDestination;
            if (dest && dest.fret < note.fret) techniques.pull++;
            else techniques.hammer++;
          }
          if (Number(note.slideInType) !== 0 || Number(note.slideOutType) !== 0) techniques.slide++;
          if (note.bendPoints && note.bendPoints.length > 0) techniques.bend++;
          if (Number(note.vibrato) !== 0) techniques.vibrato++;
          if (note.isPalmMute) techniques.palmMute++;
          if (note.isDead) techniques.deadNote++;
          if (Number(note.harmonicType) !== 0) techniques.harmonic++;
          if (note.isLetRing) techniques.letRing++;
          if (beat.tap) techniques.tap++;
        }
      }
    }
  }

  const maxNotesPerSecond = densestWindow(onsets) / DENSITY_WINDOW_SEC;
  const techniqueTotal = TECHNIQUE_KEYS.reduce((sum, k) => sum + techniques[k], 0);
  const difficulty = difficultyOf({
    maxNotesPerSecond,
    techniqueTotal,
    notes,
    chords,
    beats,
    usesBarre,
    tempoBpm,
  });

  return {
    notes,
    chords,
    techniques,
    maxNotesPerSecond,
    tempoBpm,
    usesBarre,
    difficulty,
    summary: summaryLines({ techniques, maxNotesPerSecond, usesBarre, tempoBpm, difficulty }),
  };
}

/** Sum of notes in the densest window of DENSITY_WINDOW_SEC seconds that starts at an onset. */
function densestWindow(onsets: { sec: number; count: number }[]): number {
  const sorted = [...onsets].sort((a, b) => a.sec - b.sec);
  let best = 0;
  let end = 0;
  let windowSum = 0;
  for (let start = 0; start < sorted.length; start++) {
    while (end < sorted.length && sorted[end].sec < sorted[start].sec + DENSITY_WINDOW_SEC) {
      windowSum += sorted[end].count;
      end++;
    }
    best = Math.max(best, windowSum);
    windowSum -= sorted[start].count;
  }
  return best;
}

/**
 * Barre shape: the lowest-sounding note is fretted (fret > 0) and at least two notes of the beat
 * share that fret. The lowest-sounding note is the one on the highest string number (6 = low E).
 *
 * Deviation from the first spec wording ("lowest non-zero fret on 2 strings"): that rule also
 * matched open chords such as A (x02220) and Em (022000), which are not barres.
 */
function isBarreShape(notes: readonly alphaTab.model.Note[]): boolean {
  let bass: alphaTab.model.Note | null = null;
  for (const n of notes) if (!bass || n.string > bass.string) bass = n;
  if (!bass || bass.fret <= 0) return false;
  const fret = bass.fret;
  return notes.filter((n) => n.fret === fret).length >= 2;
}

function summaryLines(p: {
  techniques: Record<Technique, number>;
  maxNotesPerSecond: number;
  usesBarre: boolean;
  tempoBpm: number;
  difficulty: number;
}): string[] {
  const lines: string[] = [];
  const used = TECHNIQUE_KEYS.filter((k) => p.techniques[k] > 0).map(
    (k) => `${TECHNIQUE_LABELS[k]} (${p.techniques[k]})`,
  );
  if (used.length > 0) lines.push(t('Usa: {list}', { list: used.join(', ') }));
  lines.push(t('Hasta {n} notas por segundo', { n: p.maxNotesPerSecond.toFixed(1) }));
  if (p.usesBarre) lines.push(t('Tiene cejillas'));
  lines.push(t('Tempo {bpm} BPM', { bpm: p.tempoBpm }));
  lines.push(t('Dificultad {n}/10', { n: p.difficulty }));
  return lines;
}
