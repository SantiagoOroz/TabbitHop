import { OnsetDetector } from './onset';
import { PitchTracker } from './pitch';
import { median } from './stats';
import { freqToMidi } from '../music/notes';
import type { Technique } from '../core/contracts';

/**
 * Detects guitar techniques from the AUDIO (not from a tab): vibrato, bend, slide,
 * hammer-on and pull-off, by looking at how the pitch of ONE note moves between its attack
 * and the next one.
 *
 *   hammer / pull : pitch jumps to another fret with NO new attack in between
 *   slide         : pitch glides continuously over several semitones (or downward)
 *   bend          : pitch glides up by at most about a tone and stays there
 *   vibrato       : pitch oscillates around the note at 3.5 to 8 Hz
 *
 * Limits (be honest in the UI too): it needs a clear single-note line. On strummed chords
 * the pitch tracker has no single pitch to follow, so nothing is reported there. Bend and
 * slide overlap for small glides and are separated by size and direction only.
 */
export type AudioTechnique = 'vibrato' | 'bend' | 'slide' | 'hammer' | 'pull';

export interface PitchFrame {
  /** Seconds from the start of the audio (centre of the analysis window). */
  t: number;
  /** Fractional MIDI note, or null when the frame has no reliable pitch. */
  midi: number | null;
}

export interface TechniqueEvent {
  technique: AudioTechnique;
  start: number;
  end: number;
  /** Nearest MIDI note the technique starts from. */
  fromMidi: number;
  /** Where it lands (hammer / pull / slide / bend). */
  toMidi?: number;
  /** Peak-to-peak depth in cents (vibrato) or size of the move in cents (others). */
  cents: number;
  /** Oscillation rate in Hz (vibrato only). */
  rateHz?: number;
}

export interface TechniqueOptions {
  /** Plateau stability: a pitch counts as steady within this many cents. */
  steadyCents: number;
  /** Shortest steady stretch, in seconds. */
  minPlateauS: number;
  /** Smallest pitch move worth reporting, in cents. */
  minMoveCents: number;
  /** A move faster than this is a jump (hammer / pull), slower a glide. */
  jumpMaxS: number;
  /** Glides longer than this are not a slide or bend (it is a new note). */
  glideMaxS: number;
  /** Largest upward glide still called a bend, in cents. */
  bendMaxCents: number;
  /** Largest move accepted at all: bigger ones are octave errors of the tracker. */
  maxMoveCents: number;
  /** Lowest MIDI note trusted (E2 = 40; below it the tracker hits its floor). */
  minMidi: number;
  /** Vibrato: smallest half-depth in cents, rate range in Hz, shortest note in s. */
  vibratoMinCents: number;
  vibratoMinHz: number;
  vibratoMaxHz: number;
  vibratoMinS: number;
  /** Frames without pitch shorter than this are bridged. */
  maxGapS: number;
}

export const DEFAULT_TECHNIQUE_OPTIONS: TechniqueOptions = {
  steadyCents: 30,
  minPlateauS: 0.06,
  minMoveCents: 80,
  jumpMaxS: 0.07,
  glideMaxS: 0.7,
  bendMaxCents: 260,
  maxMoveCents: 900,
  minMidi: 41,
  vibratoMinCents: 12,
  vibratoMinHz: 3.5,
  vibratoMaxHz: 8,
  vibratoMinS: 0.45,
  maxGapS: 0.07,
};

/** Pitch contour of a whole mono recording, one frame every `hop` samples. */
export function trackPitchContour(
  samples: Float32Array,
  sampleRate: number,
  opts: { windowSize?: number; hop?: number; rmsThreshold?: number; clarityThreshold?: number } = {},
): PitchFrame[] {
  const { windowSize = 2048, hop = 512, rmsThreshold = 0.005, clarityThreshold = 0.88 } = opts;
  const tracker = new PitchTracker(sampleRate, { windowSize, rmsThreshold, clarityThreshold, minFreq: 70, maxFreq: 1200 });
  const frames: PitchFrame[] = [];
  for (let end = windowSize; end <= samples.length; end += hop) {
    const r = tracker.detect(samples.subarray(end - windowSize, end));
    frames.push({ t: (end - windowSize / 2) / sampleRate, midi: r ? freqToMidi(r.freq) : null });
  }
  return frames;
}

/**
 * Attack times of a whole mono recording (seconds): the picked notes.
 *
 * Spectral flux alone also fires when the pitch changes under a ringing string (new
 * frequencies appear), so a hammer-on would look like a new note. A real pick attack also
 * brings a jump in loudness; a legato change does not. Only onsets followed by a rise of at
 * least `minRise` (ratio of RMS) are kept.
 */
export function findAttacks(samples: Float32Array, sampleRate: number, minRise = 1.7): number[] {
  const det = new OnsetDetector({ sampleRate });
  const onsets: number[] = [];
  const chunk = 4096;
  for (let i = 0; i < samples.length; i += chunk) {
    onsets.push(...det.process(samples.subarray(i, Math.min(samples.length, i + chunk)), i / sampleRate));
  }
  const rms = (from: number, to: number): number => {
    const a = Math.max(0, Math.round(from * sampleRate));
    const b = Math.min(samples.length, Math.round(to * sampleRate));
    let sum = 0;
    for (let i = a; i < b; i++) sum += samples[i] * samples[i];
    return b > a ? Math.sqrt(sum / (b - a)) : 0;
  };
  const fluxAttacks = onsets.filter((t) => {
    const before = rms(t - 0.06, t - 0.01);
    let after = 0;
    for (let w = 0; w <= 0.04; w += 0.01) after = Math.max(after, rms(t + w, t + w + 0.015));
    return after > 0.004 && after >= before * minRise;
  });

  // Second source: a plain jump in loudness (a pick after a dip) that the flux detector can
  // miss when the new note shares partials with the old one.
  const step = 0.005;
  const env: number[] = [];
  for (let t = 0; t + 0.01 < samples.length / sampleRate; t += step) env.push(rms(t, t + 0.01));
  const loud: number[] = [];
  for (let i = 10; i < env.length; i++) {
    let lo = Infinity;
    for (let k = i - 10; k <= i - 2; k++) lo = Math.min(lo, env[k]);
    if (env[i] > 0.01 && env[i] >= lo * 2.2 && (loud.length === 0 || i * step - loud[loud.length - 1] > 0.08)) {
      loud.push(i * step);
    }
  }
  const all = [...fluxAttacks];
  for (const t of loud) if (!all.some((x) => Math.abs(x - t) < 0.06)) all.push(t);
  return all.sort((a, b) => a - b);
}

/** Median of 3 frames: removes one-frame octave or harmonic glitches. */
function despike(vals: (number | null)[]): (number | null)[] {
  return vals.map((v, i) => {
    if (v === null) return null;
    const win = [vals[i - 1], v, vals[i + 1]].filter((x): x is number => x != null);
    return win.length === 3 ? median(win) : v;
  });
}

interface Plateau {
  i0: number;
  i1: number;
  mid: number;
}

/**
 * Finds techniques in a pitch contour. `onsets` are attack times (s): a technique never
 * crosses one, because a new attack means a new note (so legato steps only exist between
 * attacks).
 */
export function detectTechniques(
  frames: PitchFrame[],
  onsets: number[],
  options: Partial<TechniqueOptions> = {},
): TechniqueEvent[] {
  const o = { ...DEFAULT_TECHNIQUE_OPTIONS, ...options };
  if (frames.length < 8) return [];
  const hop = (frames[frames.length - 1].t - frames[0].t) / (frames.length - 1);
  const maxGap = Math.max(1, Math.round(o.maxGapS / hop));
  const events: TechniqueEvent[] = [];

  // 1. Cut the contour into notes: every frame gets the number of attacks before it (a
  // frame window reaches about 20 ms ahead of its centre), and a note is a run of voiced
  // frames with the same number and no gap longer than maxGap.
  const sortedOnsets = [...onsets].sort((a, b) => a - b);
  const noteId: number[] = [];
  let oi = 0;
  for (const f of frames) {
    while (oi < sortedOnsets.length && sortedOnsets[oi] <= f.t + 0.02) oi++;
    noteId.push(oi);
  }
  let start = -1;
  let last = -1;
  const flush = () => {
    if (start >= 0) analyseNote(frames, start, last, hop, o, events);
    start = -1;
  };
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].midi === null) continue;
    if (start >= 0 && (noteId[i] !== noteId[last] || i - last > maxGap + 1)) flush();
    if (start < 0) start = i;
    last = i;
  }
  flush();
  return events;
}

function analyseNote(
  frames: PitchFrame[],
  i0: number,
  i1: number,
  hop: number,
  o: TechniqueOptions,
  events: TechniqueEvent[],
): void {
  const raw = despike(frames.slice(i0, i1 + 1).map((f) => f.midi));
  const n = raw.length;
  if (n * hop < o.minPlateauS * 2) return;
  const cents = raw.map((m) => (m === null ? null : m * 100));

  // 2. Steady stretches (plateaus): greedy runs that stay within +-steadyCents of their median.
  const minLen = Math.max(3, Math.round(o.minPlateauS / hop));
  const plateaus: Plateau[] = [];
  let s = 0;
  while (s < n) {
    if (cents[s] === null) {
      s++;
      continue;
    }
    const vals: number[] = [];
    let e = s;
    let k = s;
    while (k < n) {
      const c = cents[k];
      if (c !== null) {
        const med = median([...vals, c]);
        if (Math.abs(c - med) > o.steadyCents) break;
        vals.push(c);
        e = k;
      } else if (k - e > 2) break;
      k++;
    }
    if (vals.length >= minLen) {
      plateaus.push({ i0: s, i1: e, mid: median(vals) });
      s = e + 1;
    } else {
      s++;
    }
  }

  // 3. Moves between neighbouring plateaus.
  let usedForMove = false;
  for (let p = 0; p + 1 < plateaus.length; p++) {
    const a = plateaus[p];
    // A slow glide breaks into short fake plateaus: follow them while they are short and
    // keep going the same way, until a plateau that really lasts.
    let q = p + 1;
    const dir = Math.sign(plateaus[q].mid - a.mid);
    const shortLen = Math.round(0.12 / hop);
    while (
      q + 1 < plateaus.length &&
      plateaus[q].i1 - plateaus[q].i0 + 1 < shortLen &&
      Math.sign(plateaus[q + 1].mid - plateaus[q].mid) === dir &&
      (plateaus[q + 1].i0 - a.i1) * hop <= o.glideMaxS
    ) {
      q++;
    }
    const b = plateaus[q];
    p = q - 1;
    const delta = b.mid - a.mid;
    if (Math.abs(delta) < o.minMoveCents || Math.abs(delta) > o.maxMoveCents) continue;
    if (Math.min(a.mid, b.mid) < o.minMidi * 100) continue;
    const gapS = (b.i0 - a.i1) * hop;
    if (gapS > o.glideMaxS) continue;
    const t0 = frames[i0 + a.i1].t;
    const t1 = frames[i0 + b.i0].t;
    const fromMidi = Math.round(a.mid / 100);
    const toMidi = a.mid + delta;
    const semis = Math.abs(delta) / 100;
    const onGrid = Math.abs(semis - Math.round(semis)) < 0.35;
    let technique: AudioTechnique;
    if (gapS <= o.jumpMaxS) {
      // A jump with no new attack: needs a whole number of frets, otherwise it is noise.
      if (!onGrid || semis > 7) continue;
      technique = delta > 0 ? 'hammer' : 'pull';
    } else if (delta > 0 && delta <= o.bendMaxCents) {
      technique = 'bend';
    } else {
      technique = 'slide';
    }
    usedForMove = true;
    events.push({
      technique,
      start: t0,
      end: t1,
      fromMidi,
      toMidi: Math.round(toMidi / 100),
      cents: Math.round(Math.abs(delta)),
    });
  }

  // 4. Vibrato on the steady stretches only if the note did not just move.
  if (!usedForMove) {
    const v = vibrato(cents, hop, o);
    if (v) {
      events.push({
        technique: 'vibrato',
        start: frames[i0].t,
        end: frames[i1].t,
        fromMidi: Math.round(median(cents.filter((c): c is number => c !== null)) / 100),
        cents: Math.round(v.depth),
        rateHz: Math.round(v.rate * 10) / 10,
      });
    }
  }
}

/** Looks for a regular oscillation in a note's pitch curve. */
function vibrato(
  cents: (number | null)[],
  hop: number,
  o: TechniqueOptions,
): { rate: number; depth: number } | null {
  const n = cents.length;
  if (n * hop < o.vibratoMinS) return null;
  // Fill gaps by repeating the last value, then remove the slow trend with a moving average
  // about 1.5 vibrato periods wide.
  const filled: number[] = [];
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const c = cents[i];
    if (c !== null) prev = c;
    else if (i === 0) prev = cents.find((x) => x !== null) ?? 0;
    filled.push(prev);
  }
  const w = Math.max(3, Math.round(0.25 / hop));
  const detr = filled.map((c, i) => {
    let sum = 0;
    let cnt = 0;
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) {
      sum += filled[k];
      cnt++;
    }
    return c - sum / cnt;
  });
  // Peaks and valleys with enough prominence.
  const ext: { i: number; v: number }[] = [];
  const minProm = o.vibratoMinCents * 0.8;
  for (let i = 1; i < n - 1; i++) {
    const v = detr[i];
    if ((v > detr[i - 1] && v >= detr[i + 1]) || (v < detr[i - 1] && v <= detr[i + 1])) {
      const last = ext[ext.length - 1];
      if (last && Math.sign(v - detr[i - 1]) === Math.sign(last.v - detr[last.i - 1] || 0) && last.i > 0) {
        // same kind of extremum twice in a row: keep the stronger one
        if (Math.abs(v) > Math.abs(last.v)) ext[ext.length - 1] = { i, v };
      } else ext.push({ i, v });
    }
  }
  // Keep alternating extrema whose swing exceeds the prominence.
  const swings: { dur: number; depth: number }[] = [];
  for (let k = 1; k < ext.length; k++) {
    const depth = Math.abs(ext[k].v - ext[k - 1].v);
    if (depth >= minProm) swings.push({ dur: (ext[k].i - ext[k - 1].i) * hop, depth });
  }
  if (swings.length < 5) return null; // about 2.5 cycles
  const halfPeriods = swings.map((x) => x.dur);
  const medHalf = median(halfPeriods);
  const rate = 1 / (2 * medHalf);
  if (rate < o.vibratoMinHz || rate > o.vibratoMaxHz) return null;
  // Regularity: most half periods close to the median.
  const regular = halfPeriods.filter((d) => Math.abs(d - medHalf) / medHalf < 0.4).length;
  if (regular / halfPeriods.length < 0.7) return null;
  const depth = median(swings.map((x) => x.depth));
  if (depth < o.vibratoMinCents) return null;
  if (depth > 300) return null;
  return { rate, depth };
}

/** Whole pipeline: audio in, techniques out. */
export function detectTechniquesFromAudio(
  samples: Float32Array,
  sampleRate: number,
  options: Partial<TechniqueOptions> = {},
): TechniqueEvent[] {
  const frames = trackPitchContour(samples, sampleRate);
  const onsets = findAttacks(samples, sampleRate);
  return detectTechniques(frames, onsets, options);
}

/** Tab techniques this module can hear (the rest, like palm mute, are not about pitch). */
export const HEARABLE_TECHNIQUES: readonly Technique[] = ['hammer', 'pull', 'slide', 'bend', 'vibrato'];

/**
 * Does a technique heard in the audio satisfy the one the tab asks for? Hammer and pull
 * count for each other (both are a legato step, and the direction is easy to misjudge on a
 * short jump); slide and bend likewise (they differ only by size).
 */
export function techniqueMatches(expected: Technique, heard: AudioTechnique): boolean {
  if (expected === 'hammer' || expected === 'pull') return heard === 'hammer' || heard === 'pull';
  if (expected === 'slide' || expected === 'bend') return heard === 'slide' || heard === 'bend';
  return expected === heard;
}
