import { t } from '../i18n';
import { averageChroma } from '../dsp/chroma';
import type { PitchReading } from '../dsp/pitch';
import { centsOff, DEFAULT_A4, freqToMidi, NOTE_NAMES_ES, OPEN_STRING_MIDI, pitchClass, type StringNumber } from './notes';
import { ALL_CHORDS, CHORD_TEMPLATES, CHORD_VOICINGS, rankChords, type ChordName, type ChordScore } from './chords';
import { median } from '../dsp/stats';

/*
 * Verification against an EXPECTED target (not free transcription).
 * We know what should be played, so we only ask: did the expected thing happen?
 */

const EPS = 1e-9;

export interface VerifyNoteOptions {
  toleranceCents?: number;
  allowOctave?: boolean;
  /** Consecutive readings within tolerance needed to accept. */
  consecutive?: number;
  a4?: number;
}

export interface VerifyNoteResult {
  ok: boolean;
  /** MIDI of the median detected pitch (null when nothing was detected). */
  detectedMidi: number | null;
  /** Signed deviation (cents) of the median detected pitch from the expected note. */
  cents: number | null;
}

/** Wraps a cents value into [-600, 600). */
function wrapOctave(cents: number): number {
  return ((((cents + 600) % 1200) + 1200) % 1200) - 600;
}

/**
 * Accepts if `consecutive` (default 3) adjacent readings all lie within the tolerance of
 * the expected note. `null` readings (silence / unclear) break a run.
 */
export function verifyNote(
  expectedMidi: number,
  readings: ReadonlyArray<Pick<PitchReading, 'freq'> | null>,
  options: VerifyNoteOptions = {},
): VerifyNoteResult {
  const tol = options.toleranceCents ?? 40;
  const allowOctave = options.allowOctave ?? false;
  const need = options.consecutive ?? 3;
  const a4 = options.a4 ?? DEFAULT_A4;

  const deviation = (freq: number): number => {
    const c = centsOff(freq, expectedMidi, a4);
    return allowOctave ? wrapOctave(c) : c;
  };
  const within = (r: Pick<PitchReading, 'freq'> | null): boolean =>
    r !== null && Math.abs(deviation(r.freq)) <= tol + EPS;

  let run = 0;
  let okEnd = -1;
  for (let i = 0; i < readings.length; i++) {
    if (within(readings[i])) {
      run++;
      if (run >= need) {
        okEnd = i;
        break;
      }
    } else {
      run = 0;
    }
  }

  const ok = okEnd >= 0;
  const sample = ok
    ? readings.slice(okEnd - need + 1, okEnd + 1)
    : readings.filter((r): r is Pick<PitchReading, 'freq'> => r !== null);
  const valid = sample.filter((r): r is Pick<PitchReading, 'freq'> => r !== null);
  if (valid.length === 0) return { ok: false, detectedMidi: null, cents: null };

  const medFreq = median(valid.map((r) => r.freq));
  return {
    ok,
    detectedMidi: Math.round(freqToMidi(medFreq, a4)),
    cents: deviation(medFreq),
  };
}

export interface VerifyChordOptions {
  /** Accept if the expected chord is within this cosine distance of the top candidate. */
  margin?: number;
}

export interface VerifyChordResult {
  ok: boolean;
  /** 1-based rank of the expected chord (0 when there was no chroma data). */
  rank: number;
  /** Full ranking, best first. */
  scores: ChordScore[];
  /**
   * Set when the cosine score was close enough but the note that tells the expected chord apart
   * from a near rival (e.g. F in Dm vs F# in D) was too weak: that rival and the string that
   * should sound the missing note (1 = high e).
   */
  weakDistinct: { rival: ChordName; pitchClass: number; string: number | null } | null;
}

/** Strongest normalized chroma among the note(s) of the expected chord the rival lacks must be at least this. */
const DISTINCT_MIN = 0.05;
/** ...and this many times the strongest note of the rival the expected chord lacks. */
const DISTINCT_RATIO = 1.5;

/** String (1 = high e) of the expected voicing that sounds this pitch class (the highest one). */
function stringForPitchClass(chord: ChordName, pc: number): number | null {
  const frets = CHORD_VOICINGS[chord];
  for (let idx = frets.length - 1; idx >= 0; idx--) {
    const fret = frets[idx];
    const string = (6 - idx) as StringNumber;
    if (fret !== null && pitchClass(OPEN_STRING_MIDI[string] + fret) === pc) return string;
  }
  return null;
}

/**
 * Averages the chroma frames (taken 150-400 ms after the onset by the caller) and checks
 * whether the expected chord is top-1 or within `margin` of the top-1 score. Cosine alone
 * cannot tell apart chords that share all but one note (D/Dm, A/Am, Em/G): for every rival
 * ranked above or within `margin` of the expected chord, the note(s) only the expected chord
 * has must also clearly beat the note(s) only the rival has.
 */
export function verifyChord(
  expected: ChordName,
  chromaFrames: readonly ArrayLike<number>[],
  options: VerifyChordOptions = {},
): VerifyChordResult {
  const margin = options.margin ?? 0.05;
  if (chromaFrames.length === 0) return { ok: false, rank: 0, scores: [], weakDistinct: null };

  const chroma = averageChroma(chromaFrames);
  const scores = rankChords(chroma, ALL_CHORDS);
  const idx = scores.findIndex((s) => s.chord === expected);
  const rank = idx + 1;
  const topScore = scores[0].score;
  const expectedScore = scores[idx].score;
  if (!(rank === 1 || topScore - expectedScore <= margin + EPS)) return { ok: false, rank, scores, weakDistinct: null };

  const peak = Math.max(...chroma);
  if (peak <= 0) return { ok: false, rank, scores, weakDistinct: null };
  const mine = CHORD_TEMPLATES[expected];
  for (const rival of scores) {
    if (rival.chord === expected || rival.score < expectedScore - margin - EPS) continue;
    const theirs = CHORD_TEMPLATES[rival.chord];
    let own = 0;
    let ownPc = -1;
    let other = 0;
    for (let pc = 0; pc < 12; pc++) {
      const v = chroma[pc] / peak;
      if (mine[pc] > 0 && theirs[pc] === 0 && v >= own) {
        own = v;
        ownPc = pc;
      }
      if (theirs[pc] > 0 && mine[pc] === 0) other = Math.max(other, v);
    }
    if (ownPc >= 0 && (own < DISTINCT_MIN || own < DISTINCT_RATIO * other)) {
      return { ok: false, rank, scores, weakDistinct: { rival: rival.chord, pitchClass: ownPc, string: stringForPitchClass(expected, ownPc) } };
    }
  }
  return { ok: true, rank, scores, weakDistinct: null };
}

/** Spanish hint for a rejection caused by a weak distinguishing note, e.g. for Dm vs D. */
export function weakDistinctHint(expected: ChordName, w: NonNullable<VerifyChordResult['weakDistinct']>): string {
  const note = NOTE_NAMES_ES[w.pitchClass];
  const where = w.string === null ? '' : t(' (cuerda {n})', { n: w.string });
  return t('No se oye bien el {note}{where}: es la nota que diferencia {expected} de {rival}.', { note: t(note), where, expected, rival: w.rival });
}
