/*
 * Live matcher: decides whether each expected event was played, and when.
 * No DOM. All times are perf ms (performance.now axis). The caller converts song ms to
 * perf ms (play mode: expectedPerfMs) and applies the audio latency correction to onsets.
 */
import type { EventResult, ExpectedEvent } from '../core/contracts';
import { Emitter } from '../audio/emitter';
import { averageChroma } from '../dsp/chroma';
import { cosineSimilarity } from '../music/chords';
import { midiToName } from '../music/notes';
import { verifyNote } from '../music/verify';
import { isRealStrum } from '../music/strum';

export interface MatcherOptions {
  mode: 'play' | 'wait';
  a4: number;
  /** Pitch tolerance in cents (default 50). */
  toleranceCents?: number;
  /** Cosine similarity needed for a chord (default 0.8). */
  chordThreshold?: number;
  /** Real ms allowed on each side of the expected time (default 180). */
  windowMs?: number;
  /** Play mode: perf ms when the event should sound. null = unknown, the event is never evaluated. */
  expectedPerfMs: (event: ExpectedEvent) => number | null;
  /** Inclusive range of ExpectedEvent.index to evaluate. */
  fromIndex?: number;
  toIndex?: number;
}

export interface WrongAttempt {
  perfMs: number;
  detected: string;
}

interface PitchItem {
  t: number;
  /** null = silence or unclear reading. */
  freq: number | null;
}

interface OnsetItem {
  t: number;
  used: boolean;
}

interface ChromaItem {
  t: number;
  c: Float64Array;
  /** Frame RMS relative to the noise gate (undefined when unknown). */
  level?: number;
}

const DEFAULT_TOLERANCE = 50;
const DEFAULT_CHORD_THRESHOLD = 0.8;
/** Below the threshold, a chord still counts from here up when no other triad fits better. */
const CHORD_RELATIVE_MIN = 0.65;
/** How much better another triad must fit to reject the expected chord. */
const CHORD_RIVAL_MARGIN = 0.03;
const DEFAULT_WINDOW_MS = 180;
const TAIL_MS = 420;
const PITCH_LO = 30;
const PITCH_HI = 250;
const CHROMA_LO = 150;
const CHROMA_HI = 400;
const BUFFER_MS = 3000;
const EPS = 1e-9;

/** Harmonic pitch classes counted as "clean" for a single note (octave-free fifth and major third). */
function notePitchClasses(e: ExpectedEvent): number[] {
  if (e.kind === 'chord') return e.pitchClasses;
  const pc = e.pitchClasses[0];
  return [pc, (pc + 4) % 12, (pc + 7) % 12];
}

/** Energy share of the expected pitch classes in the mean chroma of frames in [from, to]. */
function cleanlinessOf(e: ExpectedEvent, frames: ChromaItem[], from: number, to: number): number | null {
  const sel = frames.filter((f) => f.t >= from && f.t <= to).map((f) => f.c);
  if (sel.length === 0) return null;
  const mean = averageChroma(sel);
  let total = 0;
  for (let i = 0; i < 12; i++) total += mean[i];
  if (total <= EPS) return 0;
  let inside = 0;
  for (const pc of notePitchClasses(e)) inside += mean[pc];
  return Math.min(1, Math.max(0, inside / total));
}

/** Template with weight 1 for each pitch class of the event. */
function chordTemplate(pitchClasses: number[]): Float64Array {
  const t = new Float64Array(12);
  for (const pc of pitchClasses) t[pc] = 1;
  return t;
}

const TRIADS: readonly (readonly number[])[] = Array.from({ length: 24 }, (_, i) => {
  const root = i % 12;
  return [root, (root + (i < 12 ? 4 : 3)) % 12, (root + 7) % 12];
});

/**
 * True when the chroma is the expected chord: a close match, or a fair one that no other
 * major/minor triad beats (a phone microphone colours real chords, so a fixed threshold
 * alone rejects well played ones). Triads contained in the expected chord are not rivals.
 */
function isExpectedChord(chroma: Float64Array, pitchClasses: number[], threshold: number): boolean {
  const sim = cosineSimilarity(chroma, chordTemplate(pitchClasses));
  if (sim >= threshold) return true;
  if (sim < Math.min(CHORD_RELATIVE_MIN, threshold)) return false;
  return TRIADS.every(
    (tr) => tr.every((pc) => pitchClasses.includes(pc)) || cosineSimilarity(chroma, chordTemplate([...tr])) <= sim + CHORD_RIVAL_MARGIN,
  );
}

const PC_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Name of what was heard: the nearest major or minor triad ("G", "A#m") when the match is clear, else the strongest pitch classes ("E G B"). */
function topClassNames(c: Float64Array): string {
  let bestName = '';
  let bestScore = 0;
  for (let root = 0; root < 12; root++) {
    for (const [suffix, third] of [['', 4], ['m', 3]] as const) {
      const tpl = new Float64Array(12);
      tpl[root] = 1;
      tpl[(root + third) % 12] = 0.85;
      tpl[(root + 7) % 12] = 1;
      let dot = 0;
      let nc = 0;
      let nt = 0;
      for (let i = 0; i < 12; i++) {
        dot += c[i] * tpl[i];
        nc += c[i] * c[i];
        nt += tpl[i] * tpl[i];
      }
      const score = nc > 0 ? dot / Math.sqrt(nc * nt) : 0;
      if (score > bestScore) {
        bestScore = score;
        bestName = PC_NAMES[root] + suffix;
      }
    }
  }
  if (bestScore >= 0.85) return bestName;
  return [...c.keys()]
    .sort((a, b) => c[b] - c[a])
    .slice(0, 3)
    .filter((k) => c[k] > 0.2)
    .map((k) => PC_NAMES[k])
    .join(' ');
}

export class LiveMatcher {
  readonly results = new Emitter<EventResult>();
  /** Wrong attempts (wait mode). The UI can flash on these. */
  readonly wrong = new Emitter<WrongAttempt>();
  lastWrong: WrongAttempt | null = null;

  private readonly opts: Required<Omit<MatcherOptions, 'fromIndex' | 'toIndex'>>;
  private readonly all: ExpectedEvent[];
  private queue: ExpectedEvent[] = [];
  private readonly expectedCache = new Map<number, number | null>();
  private closed = new Set<number>();

  private readings: PitchItem[] = [];
  private onsets: OnsetItem[] = [];
  private chroma: ChromaItem[] = [];
  private latest = -Infinity;

  // Wait mode state
  private cur = 0;
  private waitStart: number | null = null;

  constructor(events: ExpectedEvent[], options: MatcherOptions) {
    this.opts = {
      mode: options.mode,
      a4: options.a4,
      toleranceCents: options.toleranceCents ?? DEFAULT_TOLERANCE,
      chordThreshold: options.chordThreshold ?? DEFAULT_CHORD_THRESHOLD,
      windowMs: options.windowMs ?? DEFAULT_WINDOW_MS,
      expectedPerfMs: options.expectedPerfMs,
    };
    this.all = events;
    this.setRange(options.fromIndex, options.toIndex);
  }

  /** Clears the state and sets the evaluated range (inclusive ExpectedEvent.index). */
  reset(fromIndex: number, toIndex: number): void {
    this.setRange(fromIndex, toIndex);
  }

  private setRange(fromIndex?: number, toIndex?: number): void {
    const lo = fromIndex ?? -Infinity;
    const hi = toIndex ?? Infinity;
    this.queue = this.all.filter((e) => e.index >= lo && e.index <= hi);
    this.expectedCache.clear();
    this.closed = new Set();
    this.readings = [];
    this.onsets = [];
    this.chroma = [];
    this.latest = -Infinity;
    this.cur = 0;
    this.waitStart = null;
    this.lastWrong = null;
  }

  pushPitch(perfMs: number, reading: { freq: number; clarity: number; rms: number } | null): void {
    this.readings.push({ t: perfMs, freq: reading ? reading.freq : null });
    this.advanceLatest(perfMs);
  }

  pushOnset(perfMs: number): void {
    this.onsets.push({ t: perfMs, used: false });
    this.advanceLatest(perfMs);
  }

  pushChroma(perfMs: number, chroma: Float64Array, level?: number): void {
    this.chroma.push({ t: perfMs, c: chroma, level });
    this.advanceLatest(perfMs);
  }

  /** Play mode: closes due events. Wait mode: resolves pending onsets and wrong attempts. */
  tick(nowPerfMs: number): void {
    this.advanceLatest(nowPerfMs);
    if (this.opts.mode === 'play') this.closeDue(nowPerfMs);
    else this.stepWait();
    this.prune();
  }

  /** Index of the event to play now (wait mode). Returns the first index past the range when done. */
  current(): number {
    const e = this.queue[this.cur];
    if (e) return e.index;
    const last = this.queue[this.queue.length - 1];
    return last ? last.index + 1 : 0;
  }

  /** Wait mode: the current event became visible at perfMs. Earlier data is dropped. */
  startWaitingAt(perfMs: number): void {
    this.waitStart = perfMs;
    this.readings = this.readings.filter((r) => r.t >= perfMs);
    this.onsets = this.onsets.filter((o) => o.t >= perfMs);
    this.chroma = this.chroma.filter((c) => c.t >= perfMs);
    this.stepWait();
  }

  private advanceLatest(t: number): void {
    if (t > this.latest) this.latest = t;
  }

  private expectedOf(e: ExpectedEvent): number | null {
    if (!this.expectedCache.has(e.index)) this.expectedCache.set(e.index, this.opts.expectedPerfMs(e));
    return this.expectedCache.get(e.index) ?? null;
  }

  private prune(): void {
    const cutoff = this.latest - BUFFER_MS;
    if (this.readings.length && this.readings[0].t < cutoff) this.readings = this.readings.filter((r) => r.t >= cutoff);
    if (this.onsets.length && this.onsets[0].t < cutoff) this.onsets = this.onsets.filter((o) => o.t >= cutoff);
    if (this.chroma.length && this.chroma[0].t < cutoff) this.chroma = this.chroma.filter((c) => c.t >= cutoff);
  }

  private readingsIn(from: number, to: number): { t: number; r: { freq: number } | null }[] {
    return this.readings
      .filter((r) => r.t >= from && r.t <= to)
      .map((r) => ({ t: r.t, r: r.freq === null ? null : { freq: r.freq } }));
  }

  // ------------------------------------------------------------------ play mode

  /** True when the onset at `o` is a correct attempt for `e`. */
  private verifyOnset(e: ExpectedEvent, o: number): boolean {
    if (e.kind === 'note') {
      const rs = this.readingsIn(o + PITCH_LO, o + PITCH_HI).map((x) => x.r);
      return verifyNote(e.pitches[0], rs, {
        allowOctave: true,
        consecutive: 2,
        toleranceCents: this.opts.toleranceCents,
        a4: this.opts.a4,
      }).ok;
    }
    const frames = this.chordFrames(e, o);
    return frames.length > 0 && isExpectedChord(averageChroma(frames), e.pitchClasses, this.opts.chordThreshold);
  }

  /** Chroma of the strum at `o`, cut short (play mode) when a different chord is due right after it. */
  private chordFrames(e: ExpectedEvent, o: number): Float64Array[] {
    let hi = CHROMA_HI;
    if (this.opts.mode === 'play') {
      const i = this.queue.indexOf(e);
      const next = i >= 0 ? this.queue[i + 1] : undefined;
      const due = next && next.pitchClasses.join() !== e.pitchClasses.join() ? this.expectedOf(next) : null;
      if (due !== null) hi = Math.min(hi, Math.max(CHROMA_LO + 50, due - o));
    }
    return this.chroma.filter((c) => c.t >= o + CHROMA_LO && c.t <= o + hi).map((c) => c.c);
  }

  /** Missed chord: what the nearest strum in the window sounded like, if there was one. */
  private heardInstead(e: ExpectedEvent, exp: number, used: ReadonlySet<OnsetItem>): string | undefined {
    if (e.kind !== 'chord') return undefined;
    const near = this.onsets
      .filter((o) => !used.has(o) && Math.abs(o.t - exp) <= this.opts.windowMs)
      .sort((a, b) => Math.abs(a.t - exp) - Math.abs(b.t - exp))[0];
    const frames = near ? this.chordFrames(e, near.t) : [];
    return frames.length > 0 ? topClassNames(averageChroma(frames)) || undefined : undefined;
  }

  /**
   * Note events without a matching onset: first reading of a sustained correct pitch in the window.
   * Readings that belong to another event's assigned onset (before `floor` or from `ceiling`) are excluded.
   */
  private sustainedFallback(e: ExpectedEvent, expected: number, floor: number, ceiling: number): number | null {
    if (e.kind !== 'note') return null;
    const w = this.opts.windowMs;
    const lo = Math.max(expected - w, floor);
    const hi = Math.min(expected + w, ceiling - 1);
    if (hi < lo) return null;
    const items = this.readingsIn(lo, hi);
    for (let k = 0; k + 2 < items.length; k++) {
      const ok = verifyNote(e.pitches[0], [items[k].r, items[k + 1].r, items[k + 2].r], {
        allowOctave: true,
        consecutive: 3,
        toleranceCents: this.opts.toleranceCents,
        a4: this.opts.a4,
      }).ok;
      if (ok) return items[k].t;
    }
    return null;
  }

  private closeDue(now: number): void {
    const w = this.opts.windowMs;
    const due: ExpectedEvent[] = [];
    let maxExpected = -Infinity;
    for (const e of this.queue) {
      if (this.closed.has(e.index)) continue;
      const exp = this.expectedOf(e);
      if (exp === null) continue;
      if (exp + w + TAIL_MS <= now) {
        due.push(e);
        if (exp > maxExpected) maxExpected = exp;
      }
    }
    if (due.length === 0) return;

    // Greedy nearest-first assignment over every pending event that can compete for these onsets.
    const scope: { e: ExpectedEvent; exp: number }[] = [];
    for (const e of this.queue) {
      if (this.closed.has(e.index)) continue;
      const exp = this.expectedOf(e);
      if (exp === null || exp > maxExpected + 2 * w) continue;
      scope.push({ e, exp });
    }
    const pairs: { e: ExpectedEvent; o: OnsetItem; d: number }[] = [];
    for (const s of scope) {
      for (const o of this.onsets) {
        const d = o.t - s.exp;
        if (Math.abs(d) <= w) pairs.push({ e: s.e, o, d });
      }
    }
    pairs.sort((a, b) => Math.abs(a.d) - Math.abs(b.d));
    const assigned = new Map<number, number>(); // event index -> onset time
    const usedOnsets = new Set<OnsetItem>();
    for (const p of pairs) {
      if (assigned.has(p.e.index) || usedOnsets.has(p.o)) continue;
      if (this.verifyOnset(p.e, p.o.t)) {
        assigned.set(p.e.index, p.o.t);
        usedOnsets.add(p.o);
      }
    }

    due.sort((a, b) => a.index - b.index);
    for (const e of due) {
      const exp = this.expectedOf(e) as number;
      const onsetT = assigned.get(e.index);
      if (onsetT !== undefined) {
        const offsetMs = onsetT - exp;
        const cleanliness = cleanlinessOf(e, this.chroma, onsetT + CHROMA_LO, onsetT + CHROMA_HI);
        this.results.emit({
          eventIndex: e.index,
          masterBarIndex: e.masterBarIndex,
          hit: true,
          offsetMs,
          cleanliness,
        });
      } else {
        let floor = -Infinity;
        let ceiling = Infinity;
        for (const t of assigned.values()) {
          if (t < exp) floor = Math.max(floor, t + 1);
          else ceiling = Math.min(ceiling, t);
        }
        const t0 = this.sustainedFallback(e, exp, floor, ceiling);
        if (t0 !== null) {
          const cleanliness = cleanlinessOf(e, this.chroma, t0 + CHROMA_LO, t0 + CHROMA_HI);
          this.results.emit({
            eventIndex: e.index,
            masterBarIndex: e.masterBarIndex,
            hit: true,
            offsetMs: t0 - exp,
            cleanliness,
          });
        } else {
          const heard = this.heardInstead(e, exp, usedOnsets);
          this.results.emit({
            eventIndex: e.index,
            masterBarIndex: e.masterBarIndex,
            hit: false,
            offsetMs: null,
            cleanliness: null,
            ...(heard ? { heard } : {}),
          });
        }
      }
      this.closed.add(e.index);
    }
    // Drop the onsets of the events just closed. Those matched to events still pending must stay:
    // they are matched again when those events are due (eighth notes are closer than the window).
    const spent = new Set(due.map((e) => assigned.get(e.index)));
    this.onsets = this.onsets.filter((o) => !(usedOnsets.has(o) && spent.has(o.t)));
  }

  // ------------------------------------------------------------------ wait mode

  private accept(e: ExpectedEvent, waitMs: number, cleanliness: number | null): void {
    this.results.emit({
      eventIndex: e.index,
      masterBarIndex: e.masterBarIndex,
      hit: true,
      offsetMs: null,
      cleanliness,
      waitMs,
    });
    this.cur += 1;
    this.waitStart = null;
  }

  /**
   * True when the sound at an onset is a real attack (a strum or a plucked note), not
   * background noise: loud against the noise gate and clearly louder than just before.
   * Without level data (tests, old callers) every onset counts.
   */
  private isAttack(t: number): boolean {
    const win = this.chroma.filter((c) => c.t >= t + CHROMA_LO && c.t <= t + CHROMA_HI && c.level !== undefined);
    if (win.length === 0) return true;
    const pre = this.chroma.filter((c) => c.t >= t - 250 && c.t < t - 30 && c.level !== undefined);
    return isRealStrum(
      win.map((c) => c.level as number),
      pre.map((c) => c.level as number),
      1,
    ).ok;
  }

  private reportWrong(perfMs: number, detected: string): void {
    if (!this.isAttack(perfMs)) return;
    this.lastWrong = { perfMs, detected };
    this.wrong.emit(this.lastWrong);
  }

  /** Evaluates the current event against data since waitStart. */
  private stepWait(): void {
    if (this.waitStart === null || this.cur >= this.queue.length) return;
    const e = this.queue[this.cur];
    const exp = this.expectedOf(e);
    if (exp === null) return;
    const start = this.waitStart;

    if (e.kind === 'note') {
      // 1) Sustained correct pitch since the event became visible (3 consecutive readings).
      const items = this.readings.filter((r) => r.t >= start);
      for (let k = 0; k + 2 < items.length; k++) {
        const rs = [items[k], items[k + 1], items[k + 2]].map((x) => (x.freq === null ? null : { freq: x.freq }));
        const ok = verifyNote(e.pitches[0], rs, {
          allowOctave: true,
          consecutive: 3,
          toleranceCents: this.opts.toleranceCents,
          a4: this.opts.a4,
        }).ok;
        if (ok) {
          const t0 = items[k].t;
          this.accept(e, t0 - start, cleanlinessOf(e, this.chroma, t0, t0 + CHROMA_HI));
          this.stepWait();
          return;
        }
      }
    }

    // 2) Onsets since waitStart, in order: a correct one accepts, a wrong one is reported.
    for (const o of this.onsets) {
      if (o.used || o.t < start) continue;
      const needed = e.kind === 'note' ? PITCH_HI : CHROMA_HI;
      if (this.latest < o.t + needed) break;
      if (this.verifyOnset(e, o.t)) {
        o.used = true;
        this.accept(e, o.t - start, cleanlinessOf(e, this.chroma, o.t + CHROMA_LO, o.t + CHROMA_HI));
        this.stepWait();
        return;
      }
      if (e.kind === 'note') {
        const rs = this.readingsIn(o.t + PITCH_LO, o.t + PITCH_HI).map((x) => x.r);
        const v = verifyNote(e.pitches[0], rs, { allowOctave: true, a4: this.opts.a4, toleranceCents: this.opts.toleranceCents });
        if (v.detectedMidi !== null) {
          o.used = true;
          this.reportWrong(o.t, midiToName(v.detectedMidi));
        } else if (this.latest >= o.t + 1000) {
          o.used = true;
        }
      } else {
        const frames = this.chroma.filter((c) => c.t >= o.t + CHROMA_LO && c.t <= o.t + CHROMA_HI).map((c) => c.c);
        o.used = true;
        if (frames.length > 0) this.reportWrong(o.t, topClassNames(averageChroma(frames)));
      }
    }
  }
}
