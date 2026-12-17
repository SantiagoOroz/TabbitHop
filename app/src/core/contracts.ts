/*
 * Shared contracts between modules (Fases 2-6). Every module imports its cross-module
 * types from here, so modules can be written in parallel.
 *
 * Clocks:
 * - "song ms": position in the song at 100 % speed (alphaTab time axis; for audio-only songs,
 *   the position in the audio file). Expected events and attempts are stored in song ms.
 * - "perf ms": performance.now(). Every AudioContext time is converted to perf ms with
 *   `ctxToPerfMs` (src/core/clock.ts) before comparing sources that use different contexts.
 */

// ---------------------------------------------------------------- Library (Dexie)

/** Role of an imported file inside a song. */
export type SongFileRole =
  | 'tab' // .gp .gp3 .gp4 .gp5 .gpx .gp7 .gp8 .musicxml .xml .mxl .mid .midi .atex(alphaTex)
  | 'mix' // the original full song (mp3/wav/ogg/flac/m4a)
  | 'stem'; // a separated stem (see StemKind)

export type StemKind = 'guitar' | 'vocals' | 'drums' | 'bass' | 'piano' | 'other';

export interface SongFile {
  role: SongFileRole;
  /** Only for role 'stem'. Guessed from the file name, editable. */
  stem?: StemKind;
  name: string;
  blob: Blob;
}

/** One beat detected in the audio (from beats.json of the Python script or the in-browser estimator). */
export interface AudioBeat {
  /** Seconds in the audio file. */
  time: number;
  /** True on the first beat of a bar. */
  downbeat: boolean;
}

export interface SongRecord {
  id?: number;
  title: string;
  artist: string;
  /** Folder/group label chosen by the user ("Biblioteca por carpetas"). */
  folder: string;
  files: SongFile[];
  addedAt: number;
  lastPlayedAt: number | null;
  /** alphaTab track index used for practice. */
  trackIndex: number;
  /** ms in the audio where bar 1 of the tab starts (simple sync). */
  audioOffsetMs: number;
  /** Optional extra sync points: tab bar index -> ms in the audio. */
  syncPoints: { barIndex: number; ms: number }[];
  /** Detected tempo (audio-only songs, or to cross-check a tab). */
  bpm: number | null;
  beats: AudioBeat[] | null;
  /** Volume 0..1 per stem kind (missing = 1, guitar defaults to 0). */
  stemVolumes: Partial<Record<StemKind, number>>;
  /** YouTube video id used as the audio (played with the official embed, not downloaded). */
  youtubeId?: string | null;
  /** Pitch shift in semitones applied to audio (and transposition shown on the tab). */
  semitones: number;
  /** Set for songs imported from a chord sheet (Cifra Club or the built-in list). */
  cifra?: CifraInfo;
  /** Bookmarked by the user: listed first in Canciones. */
  favorite?: boolean;
}

/** Chord sheet data kept with a song: shown next to the tab in Práctica. */
export interface CifraInfo {
  /** Cifra Club-style text: [Sections], chord lines, lyric lines and ASCII tab blocks. */
  text: string;
  /** Key as written, e.g. "F#m (com forma de Em)". */
  key: string | null;
  /** Capo fret, 0 = no capo. Tab frets are relative to the capo. */
  capo: number;
  /** MIDI pitch of each open string, low E string first (6 values). Standard = [40,45,50,55,59,64]. */
  tuning: number[];
  /** "Estándar", "Drop D", "Medio tono abajo"... or the notes, e.g. "D A D G B E". */
  tuningName: string;
  /** Page the song came from, if any. */
  sourceUrl: string | null;
  /** Id in BUILTIN_CIFRAS for songs that ship with the app. */
  builtinId?: string;
  /** Version whose tab is stored: 'facil' (chords only, easy shapes) or 'original' (with the lead). Missing = 'facil'. */
  version?: 'facil' | 'original';
  /** Strum of the chord bars: 'x4' = four down strums per chord (default), 'x1' = one strum per chord (easier), 'song' = the song's own rhythm (default when known). */
  strum?: 'x4' | 'x1' | 'song';
}

// ---------------------------------------------------------------- Expected events (from the tab)

/** One thing the player must play: a single note or several notes struck together. */
export interface ExpectedEvent {
  /** Index in the event list (stable for a given score + track). */
  index: number;
  masterBarIndex: number;
  /** alphaTab Beat id (beat.id), to move the cursor / highlight. */
  beatId: number;
  /** MIDI tick (alphaTab: 960 per quarter) of the beat start. */
  tick: number;
  /** Song ms at 100 % speed. */
  timeMs: number;
  durationMs: number;
  /** MIDI pitches (note.realValue), low to high. Tied continuation notes are excluded. */
  pitches: number[];
  /** string (1 = high e ... 6 = low E, alphaTab numbering converted) and fret per pitch. */
  positions: { string: number; fret: number }[];
  /** 'note' for 1 pitch (or 2 pitches on the same pitch class), 'chord' for >= 2 distinct pitch classes. */
  kind: 'note' | 'chord';
  /** Distinct pitch classes (0..11). */
  pitchClasses: number[];
  /** Techniques present on any note of the beat. */
  techniques: Technique[];
}

export type Technique =
  | 'hammer'
  | 'pull'
  | 'slide'
  | 'bend'
  | 'vibrato'
  | 'palmMute'
  | 'deadNote'
  | 'harmonic'
  | 'tap'
  | 'letRing';

// ---------------------------------------------------------------- Live matching

/** Outcome of one expected event during practice. */
export interface EventResult {
  eventIndex: number;
  masterBarIndex: number;
  hit: boolean;
  /** Played time minus expected time, in REAL ms (what the player feels; latency-corrected). Negative = early. null if missed or in wait mode. */
  offsetMs: number | null;
  /** 0..1, how much of the sound belongs to the expected pitch classes (1 = clean). null if missed. */
  cleanliness: number | null;
  /** Wait mode: ms from when the event became current until it was hit. */
  waitMs?: number;
  /** Missed chord: a strum was heard in time, but it sounded like this ("G", "E G B"). */
  heard?: string;
}

export interface ScoreBreakdown {
  /** 0..100 */
  total: number;
  notesPct: number;
  /** 0..100 (100 = every hit within ±30 ms). null when timing is not measured (wait mode). */
  timingPct: number | null;
  cleanPct: number;
  hits: number;
  misses: number;
  /** Mean signed offset (negative = early), ms. */
  meanOffsetMs: number | null;
  early: number;
  late: number;
}

export type PracticeMode = 'play' | 'wait' | 'speed' | 'warmup' | 'listen';

export interface AttemptRecord {
  id?: number;
  songId: number | null; // null for warm-ups / generated exercises
  date: number;
  mode: PracticeMode;
  /** Bar range practised (inclusive). */
  fromBar: number;
  toBar: number;
  speed: number; // 0.25..1.5
  score: ScoreBreakdown;
  /** Per master bar: number of events and of misses / badly timed events. */
  bars: { bar: number; events: number; misses: number; offBeat: number }[];
  recordingId: number | null;
}

export interface RecordingRecord {
  id?: number;
  attemptId: number | null;
  date: number;
  blob: Blob;
  mimeType: string;
  /** Song ms where the recording starts (to align with the backing). */
  songStartMs: number;
  speed: number;
}

// ---------------------------------------------------------------- Navigation

export type ViewName =
  | 'hoy'
  | 'biblioteca'
  | 'jam'
  | 'practica'
  | 'calentamiento'
  | 'entrenadores'
  | 'progreso'
  | 'laboratorio'
  | 'ajustes';

export interface NavParams {
  songId?: number;
  fromBar?: number;
  toBar?: number;
  /** alphaTex text to load instead of a song (warm-ups, generated exercises). */
  alphaTex?: string;
  title?: string;
  mode?: PracticeMode;
  /** Entrenadores: index of the trainer tab to open. */
  trainer?: number;
}
