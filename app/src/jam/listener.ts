import { averageChroma, chromaFromSamples } from '../dsp/chroma';
import { cosineSimilarity } from '../music/chords';
import type { ChordSym } from './types';
import { chordName, triadPcs } from './theory';

/*
 * The Listener agent's perception: turns microphone frames and strum onsets into chord
 * readings. Same recipe the live Wait Mode uses (chroma frames 120-420 ms after each strum,
 * averaged), but here nothing is expected: the chroma is ranked against all 24 major and minor
 * triads. When there are no strums (a held or fingerpicked chord) it reads the last half second
 * once a second instead.
 */

export interface ChordReading {
  /** AudioContext seconds of the strum (or of the read, for held chords). */
  time: number;
  chord: ChordSym;
  name: string;
  confidence: number;
  margin: number;
  runnerUp: string;
  /** Average RMS of the frames read. */
  level: number;
  /** 'strum' after an onset, 'held' when read without one. */
  source: 'strum' | 'held';
}

const ALL_TRIADS: ChordSym[] = Array.from({ length: 24 }, (_, i) => ({ root: i % 12, quality: i < 12 ? 'maj' : 'min' }));
const TEMPLATES = ALL_TRIADS.map((c) => {
  const t = new Float64Array(12);
  for (const pc of triadPcs(c)) t[pc] = 1;
  return t;
});

/** Ranks the 24 triads for a chroma vector. */
export function classifyChroma(chroma: ArrayLike<number>): { chord: ChordSym; confidence: number; margin: number; runnerUp: string } {
  const scored = ALL_TRIADS.map((chord, i) => ({ chord, s: cosineSimilarity(chroma, TEMPLATES[i]) })).sort((a, b) => b.s - a.s);
  return { chord: scored[0].chord, confidence: scored[0].s, margin: scored[0].s - scored[1].s, runnerUp: chordName(scored[1].chord) };
}

interface Frame {
  /** AudioContext seconds of the frame centre. */
  centre: number;
  chroma: Float64Array;
  rms: number;
}

const WIN_START = 0.12;
const WIN_END = 0.42;
const HELD_GAP = 1.2;
const HELD_EVERY = 1.0;
const HELD_SPAN = 0.5;

export class ChordListener {
  private frames: Frame[] = [];
  private pending: number[] = [];
  private lastOnset = -Infinity;
  private lastHeld = -Infinity;
  /** Slow-rising noise floor of the frame RMS. */
  private floor = 0.01;

  constructor(private readonly sampleRate: number) {}

  /** Level below which a frame counts as silence. */
  get silenceLevel(): number {
    return Math.max(0.0015, this.floor * 3);
  }

  pushOnset(time: number): void {
    this.pending.push(time);
    this.lastOnset = time;
  }

  /** True when the newest frame has sound in it. */
  hearing = false;

  /** Feeds one analysis frame (newest sample at `time`); returns the readings finished by it. */
  pushFrame(samples: Float32Array, time: number): ChordReading[] {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    this.floor = rms < this.floor ? rms : this.floor * 1.003 + 1e-6;
    this.hearing = rms >= this.silenceLevel;
    const centre = time - samples.length / 2 / this.sampleRate;
    this.frames.push({ centre, chroma: this.hearing ? chromaFromSamples(samples, this.sampleRate) : new Float64Array(12), rms });
    while (this.frames.length && this.frames[0].centre < centre - 2) this.frames.shift();

    const out: ChordReading[] = [];
    while (this.pending.length) {
      const onset = this.pending[0];
      const next = this.pending[1] ?? Infinity;
      const end = Math.min(onset + WIN_END, next);
      if (centre < end && next === Infinity) break;
      this.pending.shift();
      const r = this.read(onset + WIN_START, end, onset, 'strum');
      if (r) out.push(r);
    }

    // Held or fingerpicked chord: no strum for a while but still sound.
    if (this.hearing && centre - this.lastOnset > HELD_GAP && centre - this.lastHeld >= HELD_EVERY) {
      this.lastHeld = centre;
      const r = this.read(centre - HELD_SPAN, centre + 1e-6, centre, 'held');
      if (r) out.push(r);
    }
    return out;
  }

  private read(from: number, to: number, time: number, source: ChordReading['source']): ChordReading | null {
    const sel = this.frames.filter((f) => f.centre >= from && f.centre <= to && f.rms >= this.silenceLevel);
    if (sel.length === 0) return null;
    const chroma = averageChroma(sel.map((f) => f.chroma));
    const level = sel.reduce((s, f) => s + f.rms, 0) / sel.length;
    const c = classifyChroma(chroma);
    return { time, chord: c.chord, name: chordName(c.chord), confidence: c.confidence, margin: c.margin, runnerUp: c.runnerUp, level, source };
  }
}
