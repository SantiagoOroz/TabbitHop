/*
 * Jam Mode: play anything, Hop names the song.
 *
 * A small multi-agent pipeline that runs entirely in the browser (no LLM, no server):
 *   Listener  (perceive)  chroma + onsets -> chord events with confidence
 *   Analyst   (reason)    chord events -> key, roman numerals, the loop you are playing
 *   Matcher   (tool)      transposition-invariant search of the built-in songbook
 *   Coach     (plan/act)  decides what Hop says and does, with guardrails and hysteresis
 * Every step is written to an inspectable, exportable trace.
 */

/** A recognized chord as a root pitch class (0 = C) and a quality. */
export type Quality = 'maj' | 'min';

export interface ChordSym {
  root: number;
  quality: Quality;
}

/** One strum (or held chord) heard by the Listener. */
export interface ChordEvent {
  /** Seconds since the jam started. */
  time: number;
  chord: ChordSym;
  /** Display name, e.g. "C#m". */
  name: string;
  /** Cosine similarity of the heard chroma with the winning template, 0..1. */
  confidence: number;
  /** Winner score minus runner-up score (how unambiguous the chord was). */
  margin: number;
}

export interface KeyEstimate {
  tonic: number;
  mode: 'major' | 'minor';
  /** Display name, e.g. "A minor". */
  name: string;
  /** Correlation with the key profile, -1..1. */
  confidence: number;
}

/** A song candidate returned by the Matcher tool. */
export interface SongMatch {
  /** BuiltinCifra id. */
  id: string;
  title: string;
  artist: string;
  /** 0..1, shown to the user. */
  score: number;
  /** Ranking score: `score` plus the key bonuses (can pass 1). */
  rank: number;
  /** Section of the song that matched best ("Verse", "Chorus"...). */
  section: string;
  /** The song's chords in that section, in the key the user is playing. */
  chordsInYourKey: string[];
  /** Semitones from the song's written chords to what the user plays (0..11). */
  transpose: number;
  /** Plain-language hint: "Capo 1, play it with Am G C shapes" or "Same key as the record". */
  howToPlay: string;
}

export type TracePhase = 'perceive' | 'reason' | 'tool' | 'plan' | 'act' | 'guard';

export interface TraceEntry {
  /** Seconds since the jam started. */
  t: number;
  /** Which agent wrote the entry. */
  agent: 'Listener' | 'Analyst' | 'Matcher' | 'Coach';
  phase: TracePhase;
  /** Short title, e.g. "heard chord", "searched songbook", "suggest song". */
  action: string;
  /** Human-readable detail (English). */
  detail: string;
  /** Machine-readable payload for the exported JSON. */
  data?: Record<string, unknown>;
}

export type CoachState =
  | 'waiting' // nothing heard yet / silence
  | 'listening' // chords heard, not enough to decide
  | 'unclear' // the audio is too noisy or ambiguous
  | 'guessing' // several candidates are close
  | 'matched'; // one song clearly matches

/** What the UI shows. Produced by the Coach after every step. */
export interface JamSnapshot {
  state: CoachState;
  /** What Hop says (English source; the UI passes it through t()). */
  message: string;
  /** Mood for the mascot. */
  mood: 'idle' | 'hmm' | 'joy' | 'cheer';
  /** Last heard chord (null when silent). */
  current: ChordEvent | null;
  /** The chord changes heard so far (consecutive duplicates collapsed), most recent last, at most 16. */
  progression: { name: string; roman: string }[];
  /** The repeating loop detected in what you play, e.g. ["C","G","Am","F"], or null. */
  loop: string[] | null;
  key: KeyEstimate | null;
  /** Up to 3 candidates, best first. */
  matches: SongMatch[];
  /** Freestyle tip: chords that often come next in the songbook, best first (up to 3). */
  nextChords: { name: string; roman: string; share: number }[];
}
