/*
 * Data for the "cinta" (ribbon) of the play screen: bars, chord changes and one block per
 * expected event with string, fret, finger and strum direction.
 *
 * Strings use guitar numbering (1 = high e ... 6 = low E). Ticks are alphaTab ticks
 * (960 per quarter note). Event indices are the ExpectedEvent indices, so live results map 1:1.
 */
import * as alphaTab from '@coderline/alphatab';
import type { ExpectedEvent, Technique } from '../core/contracts';
import { beatLayout, masterBarStartTicks, TICKS_PER_QUARTER } from './expected';

export type Strum = 'D' | 'U';

export interface RibbonNote {
  string: number;
  fret: number;
  /** 1 = index ... 4 = little finger; 0 = open string or unknown. */
  finger: number;
}

export interface RibbonEvent {
  index: number;
  tick: number;
  bar: number;
  notes: RibbonNote[];
  /** Strum direction of a chord (two or more notes); null for single notes. */
  strum: Strum | null;
  /** Techniques the player has to do on this event (all of them, hearable or not). */
  techniques: Technique[];
  /** For slides: +1 up the neck (to a higher fret), -1 down. */
  slideDir: 1 | -1;
}

export interface RibbonBar {
  startTick: number;
  lengthTicks: number;
  /** Metronome beats in the bar and their length in ticks (see beatLayout). */
  beats: number;
  beatTicks: number;
  section: string | null;
}

export interface ChordMark {
  tick: number;
  /** Null: no chord from here on (a new section without a chord name). */
  name: string | null;
}

/** Words sung from `tick` on (beat text of the tab). */
export interface LyricMark {
  tick: number;
  text: string;
}

export interface RibbonModel {
  strings: number;
  bars: RibbonBar[];
  events: RibbonEvent[];
  chords: ChordMark[];
  lyrics: LyricMark[];
  totalTicks: number;
}

/** Eighth note in ticks: the slot size of the strum pattern row. */
export const SLOT_TICKS = TICKS_PER_QUARTER / 2;

/**
 * Fretting-hand fingers for a chord shape (same order as `positions`): fretted notes are
 * numbered from the lowest fret up, bass string first. Shapes with more than four fretted
 * notes, or four with two or more on the lowest fret including the highest string, barre
 * the lowest fret with the index finger. Open strings and notes that would need a fifth
 * finger get 0.
 */
export function chordFingers(positions: readonly { string: number; fret: number }[]): number[] {
  const out = positions.map(() => 0);
  const fretted = positions.map((p, i) => ({ ...p, i })).filter((p) => p.fret > 0);
  if (fretted.length === 0) return out;
  const minFret = Math.min(...fretted.map((p) => p.fret));
  const sorted = [...fretted].sort((a, b) => a.fret - b.fret || b.string - a.string);
  const atMin = fretted.filter((p) => p.fret === minFret);
  const topString = Math.min(...fretted.map((p) => p.string));
  const barre =
    atMin.length >= 2 &&
    atMin.length < fretted.length &&
    (fretted.length > 4 || (fretted.length === 4 && atMin.some((p) => p.string === topString)));
  let next = 1;
  if (barre) {
    for (const p of atMin) out[p.i] = 1;
    next = 2;
  }
  for (const p of sorted) {
    if (barre && p.fret === minFret) continue;
    if (next <= 4) out[p.i] = next++;
  }
  return out;
}

function strumOf(beat: alphaTab.model.Beat | undefined, tickInBar: number): Strum {
  const B = alphaTab.model.BrushType;
  const P = alphaTab.model.PickStroke;
  if (beat) {
    if (beat.brushType === B.BrushUp || beat.brushType === B.ArpeggioUp || beat.pickStroke === P.Up) return 'U';
    if (beat.brushType === B.BrushDown || beat.brushType === B.ArpeggioDown || beat.pickStroke === P.Down) return 'D';
  }
  // Not written in the tab: down on the beat, up on the "and".
  return Math.round(tickInBar / SLOT_TICKS) % 2 === 0 ? 'D' : 'U';
}

/** Guitar string number of an alphaTab note (alphaTab: 1 = lowest string). */
function guitarString(stringCount: number, alphaString: number): number {
  return stringCount + 1 - alphaString;
}

export function buildRibbonModel(
  score: alphaTab.model.Score,
  trackIndex: number,
  events: readonly ExpectedEvent[],
  beatById: ReadonlyMap<number, alphaTab.model.Beat>,
): RibbonModel {
  const staff = score.tracks[trackIndex].staves[0];
  const strings = Math.max(1, staff.tuning.length || 6);
  const starts = masterBarStartTicks(score);

  const bars: RibbonBar[] = score.masterBars.map((mb, i) => {
    const lengthTicks = (mb.timeSignatureNumerator * TICKS_PER_QUARTER * 4) / mb.timeSignatureDenominator;
    const lay = beatLayout(mb.timeSignatureNumerator, mb.timeSignatureDenominator);
    return {
      startTick: starts[i],
      lengthTicks,
      beats: lay.beats,
      beatTicks: lay.beatTicks,
      section: mb.section?.text?.trim() || null,
    };
  });
  const last = bars[bars.length - 1];
  const totalTicks = last ? last.startTick + last.lengthTicks : 0;

  // Chord names written in the tab; a section start without one clears the chord.
  const chords: ChordMark[] = [];
  bars.forEach((bar, i) => {
    const voice = staff.bars[i]?.voices[0];
    let named = false;
    for (const beat of voice?.beats ?? []) {
      const name = beat.chord?.name?.trim();
      if (!name) continue;
      const tick = beat.absolutePlaybackStart;
      if (!named && tick > bar.startTick && score.masterBars[i].isSectionStart) chords.push({ tick: bar.startTick, name: null });
      named = true;
      if (chords.length === 0 || chords[chords.length - 1].name !== name) chords.push({ tick, name });
    }
    if (!named && i > 0 && score.masterBars[i].isSectionStart && chords.length > 0 && chords[chords.length - 1].name !== null) {
      chords.push({ tick: bar.startTick, name: null });
    }
  });

  // Lyrics: beat texts. A chord without a known shape is a rest with "Chord · words".
  const lyrics: LyricMark[] = [];
  bars.forEach((_, i) => {
    for (const beat of staff.bars[i]?.voices[0]?.beats ?? []) {
      let text = beat.text?.trim() ?? '';
      const chordLabel = beat.isRest && text !== '';
      if (chordLabel) text = text.includes(' · ') ? text.slice(text.indexOf(' · ') + 3).trim() : '';
      const tick = beat.absolutePlaybackStart;
      if (text) lyrics.push({ tick, text });
      // A new chord without words ends the words before it.
      else if ((chordLabel || beat.chord?.name) && lyrics.length > 0 && lyrics[lyrics.length - 1].text !== '') lyrics.push({ tick, text: '' });
    }
  });

  // Fingers of the last chord shape, reused for single notes of that shape (arpeggios).
  let shape = new Map<string, number>();
  let shapeChord: string | null = null;
  const out: RibbonEvent[] = events.map((ev) => {
    const beat = beatById.get(ev.beatId);
    const bar = bars[ev.masterBarIndex];
    const chordNow = chordNameAt(chords, ev.tick);
    if (chordNow !== shapeChord) {
      shape = new Map();
      shapeChord = chordNow;
    }
    // Fingers written in the tab win over the estimate.
    const written = new Map<string, number>();
    for (const n of beat?.notes ?? []) {
      const f = n.leftHandFinger;
      if (f >= 1 && f <= 4) written.set(`${guitarString(strings, n.string)}:${n.fret}`, f);
    }
    const chord = ev.positions.length >= 2;
    const estimated = chord ? chordFingers(ev.positions) : null;
    const notes: RibbonNote[] = ev.positions.map((p, k) => {
      const key = `${p.string}:${p.fret}`;
      const finger = p.fret <= 0 ? 0 : (written.get(key) ?? estimated?.[k] ?? shape.get(key) ?? 0);
      return { string: p.string, fret: p.fret, finger };
    });
    if (chord) {
      shape = new Map(notes.filter((n) => n.finger > 0).map((n) => [`${n.string}:${n.fret}`, n.finger]));
    }
    return {
      index: ev.index,
      tick: ev.tick,
      bar: ev.masterBarIndex,
      notes,
      strum: chord ? strumOf(beat, ev.tick - (bar?.startTick ?? 0)) : null,
      techniques: ev.techniques,
      slideDir: 1,
    };
  });
  // A slide goes toward the next fret played on the same string.
  out.forEach((e, i) => {
    if (!e.techniques.includes('slide')) return;
    const from = e.notes[e.notes.length - 1];
    for (let k = i + 1; k < Math.min(out.length, i + 4); k++) {
      const to = out[k].notes.find((n) => n.string === from.string);
      if (to) {
        if (to.fret !== from.fret) e.slideDir = to.fret > from.fret ? 1 : -1;
        break;
      }
    }
  });

  return { strings, bars, events: out, chords, lyrics, totalTicks };
}

/** Index of the last chord mark at or before `tick` (-1 if none). */
export function chordIndexAt(chords: readonly ChordMark[], tick: number): number {
  let lo = 0;
  let hi = chords.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (chords[mid].tick <= tick + 1) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export function chordNameAt(chords: readonly ChordMark[], tick: number): string | null {
  const i = chordIndexAt(chords, tick);
  return i >= 0 ? chords[i].name : null;
}

/** The next different, non-empty chord after `tick` (null if none). */
export function nextChordAfter(chords: readonly ChordMark[], tick: number): string | null {
  const i = chordIndexAt(chords, tick);
  const now = i >= 0 ? chords[i].name : null;
  for (let k = i + 1; k < chords.length; k++) {
    const n = chords[k].name;
    if (n !== null && n !== now) return n;
  }
  return null;
}

/** Bar index at `tick` (binary search over bar starts). */
export function barAt(bars: readonly RibbonBar[], tick: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].startTick <= tick) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Index of the last lyric at or before `tick` (-1 if none). */
export function lyricIndexAt(lyrics: readonly LyricMark[], tick: number): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].tick <= tick + 1) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
