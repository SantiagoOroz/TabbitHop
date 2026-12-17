import { OnsetDetector } from '../dsp/onset';
import { ChordListener, type ChordReading } from './listener';
import { nextChords, searchSongs } from './songbook';
import { chordName, estimateKey, findLoop, romanNumeral, sameChord } from './theory';
import type { ChordEvent, ChordSym, CoachState, JamSnapshot, KeyEstimate, SongMatch, TraceEntry } from './types';

/*
 * One jam: the four agents and their shared memory.
 *
 *   Listener  perceive  readings from ChordListener; drops unclear strums (guardrail)
 *   Analyst   reason    confirms chord changes (debounced), key, roman numerals, loop
 *   Matcher   tool      searchSongs() over the songbook, only when the progression changed
 *   Coach     plan/act  picks a state and what Hop says; hysteresis so it does not flip-flop;
 *                       guards for silence, noise and "one chord forever"
 *
 * Everything is deterministic and runs on the device, so the trace is the full explanation.
 */

/** Listener guardrail: readings below these are "unclear" and never reach the Analyst. */
export const MIN_CONFIDENCE = 0.72;
export const MIN_MARGIN = 0.012;
/** A reading this clear confirms a chord change on its own; otherwise two in a row are needed. */
const SURE_CONFIDENCE = 0.88;
const SURE_MARGIN = 0.05;
/** Coach thresholds. */
const MATCH_SCORE = 0.7;
const MATCH_LEAD = 0.08;
const GUESS_SCORE = 0.5;
const MIN_CHANGES_TO_GUESS = 3;
const SILENCE_S = 5;
const SAME_CHORD_S = 9;

const HISTORY = 16;

export class JamSession {
  readonly trace: TraceEntry[] = [];
  private readonly listener: ChordListener;
  private t0: number | null = null;
  private now = 0;

  // Memory shared by the agents.
  private readings: ChordEvent[] = [];
  private outcomes: boolean[] = [];
  private changes: { chord: ChordSym; time: number }[] = [];
  private candidate: ChordSym | null = null;
  private key: KeyEstimate | null = null;
  private loop: ChordSym[] | null = null;
  private matches: SongMatch[] = [];
  private shownTop: string | null = null;
  private challenger: { id: string; count: number } | null = null;
  private lastSound = -Infinity;
  private lastChangeTime = 0;
  private state: CoachState = 'waiting';
  private message = "Play anything — I'm listening.";
  private mood: JamSnapshot['mood'] = 'idle';
  private current: ChordEvent | null = null;
  private lastTick = 0;

  private readonly snapCbs = new Set<(s: JamSnapshot) => void>();
  private readonly traceCbs = new Set<(e: TraceEntry) => void>();

  constructor(opts: { sampleRate: number }) {
    this.listener = new ChordListener(opts.sampleRate);
  }

  onSnapshot(cb: (s: JamSnapshot) => void): () => void {
    this.snapCbs.add(cb);
    return () => this.snapCbs.delete(cb);
  }

  onTrace(cb: (e: TraceEntry) => void): () => void {
    this.traceCbs.add(cb);
    return () => this.traceCbs.delete(cb);
  }

  pushOnset(time: number): void {
    this.listener.pushOnset(time);
  }

  pushFrame(samples: Float32Array, time: number): void {
    if (this.t0 === null) {
      this.t0 = time;
      this.log('Coach', 'plan', 'start', 'Jam started. Goal: name the song being played, or help the player improvise.');
    }
    this.now = time - this.t0;
    const readings = this.listener.pushFrame(samples, time);
    if (this.listener.hearing) this.lastSound = this.now;
    for (const r of readings) this.perceive(r);
    if (readings.length === 0 && this.now - this.lastTick >= 0.5) {
      this.lastTick = this.now;
      this.decide(false);
    }
  }

  snapshot(): JamSnapshot {
    const tonic = this.key?.tonic ?? 0;
    const prog = this.changes.slice(-HISTORY).map((c) => ({ name: chordName(c.chord), roman: this.key ? romanNumeral(c.chord, tonic) : '' }));
    const lastChange = this.changes[this.changes.length - 1];
    return {
      state: this.state,
      message: this.message,
      mood: this.mood,
      current: this.current,
      progression: prog,
      loop: this.loop ? this.loop.map(chordName) : null,
      key: this.key,
      matches: this.matches,
      nextChords: lastChange && this.key ? nextChords(lastChange.chord, this.key).filter((n) => n.name !== chordName(lastChange.chord)) : [],
    };
  }

  exportJson(): string {
    return JSON.stringify({ app: 'TabbitHop Jam', exportedAt: new Date().toISOString(), snapshot: this.snapshot(), trace: this.trace }, null, 2);
  }

  /** Runs a whole recording through the same pipeline (tests, demos). */
  static analyze(samples: Float32Array, sampleRate: number): JamSession {
    const session = new JamSession({ sampleRate });
    const onsets = new OnsetDetector({ sampleRate });
    const HOP = 1024;
    const FRAME = 4096;
    for (let start = 0; start + HOP <= samples.length; start += HOP) {
      const chunkTime = start / sampleRate;
      for (const t of onsets.process(samples.subarray(start, start + HOP), chunkTime)) session.pushOnset(t);
      const end = start + HOP;
      if (end >= FRAME) session.pushFrame(samples.subarray(end - FRAME, end), (end - 1) / sampleRate);
    }
    return session;
  }

  // ------------------------------------------------------------------ agents

  /** Listener: keep or drop a reading. */
  private perceive(r: ChordReading): void {
    const t = r.time - (this.t0 ?? 0);
    const ev: ChordEvent = { time: t, chord: r.chord, name: r.name, confidence: r.confidence, margin: r.margin };
    const clear = r.confidence >= MIN_CONFIDENCE && r.margin >= MIN_MARGIN;
    this.outcomes.push(clear);
    if (this.outcomes.length > 8) this.outcomes.shift();
    const pct = Math.round(r.confidence * 100);
    if (!clear) {
      this.log('Listener', 'guard', 'unclear strum', `Best guess ${r.name} (${pct} %, ${r.runnerUp} close behind). Ignored: below the ${Math.round(MIN_CONFIDENCE * 100)} % bar.`, {
        guess: r.name, confidence: round(r.confidence), margin: round(r.margin), source: r.source,
      });
      this.decide(false);
      return;
    }
    this.current = ev;
    this.readings.push(ev);
    if (this.readings.length > 60) this.readings.shift();
    this.log('Listener', 'perceive', r.source === 'strum' ? 'heard strum' : 'heard held chord', `${r.name} (${pct} % match, next best ${r.runnerUp}).`, {
      chord: r.name, confidence: round(r.confidence), margin: round(r.margin), source: r.source,
    });
    this.analyze(ev);
  }

  /** Analyst: chord changes, key, loop. */
  private analyze(ev: ChordEvent): void {
    const last = this.changes[this.changes.length - 1];
    let changed = false;
    if (!last || !sameChord(last.chord, ev.chord)) {
      const sure = ev.confidence >= SURE_CONFIDENCE && ev.margin >= SURE_MARGIN;
      const repeated = this.candidate !== null && sameChord(this.candidate, ev.chord);
      if (sure || repeated || !last) {
        this.changes.push({ chord: ev.chord, time: ev.time });
        if (this.changes.length > 64) this.changes.shift();
        this.candidate = null;
        this.lastChangeTime = ev.time;
        changed = true;
        const from = last ? `${chordName(last.chord)} → ` : '';
        this.log('Analyst', 'reason', 'chord change', `${from}${ev.name}${sure ? ' (clear strum)' : repeated ? ' (heard twice)' : ' (first chord)'}.`, {
          progression: this.changes.slice(-HISTORY).map((c) => chordName(c.chord)),
        });
      } else {
        this.candidate = ev.chord;
        this.log('Analyst', 'reason', 'possible change', `${ev.name} heard once after ${chordName(last.chord)}: waiting for a second strum before trusting it.`);
      }
    } else {
      this.candidate = null;
    }

    if (changed) {
      const recent = this.changes.slice(-24);
      const weights = recent.map((c, i) => ({ chord: c.chord, weight: (recent[i + 1]?.time ?? this.now) - c.time + 0.5 }));
      const key = estimateKey(weights);
      if (key && key.name !== this.key?.name) {
        this.log('Analyst', 'reason', 'key', `Key looks like ${key.name} (fit ${round(key.confidence)}).`, { key: key.name, fit: round(key.confidence) });
      }
      this.key = key;
      let loop = findLoop(this.changes.slice(-HISTORY).map((c) => c.chord));
      // Start the loop on the tonic chord when it has one, so "I–V–vi–IV" does not rotate as you play.
      const k = key;
      const start = loop && k ? loop.findIndex((c) => romanNumeral(c, k.tonic).toUpperCase() === 'I') : -1;
      if (loop && start > 0) loop = [...loop.slice(start), ...loop.slice(0, start)];
      const sig = loop?.map(chordName).join(' ') ?? null;
      if (sig && sig !== this.loop?.map(chordName).join(' ')) {
        const romans = this.key ? ` (${loop!.map((c) => romanNumeral(c, this.key!.tonic)).join('–')})` : '';
        this.log('Analyst', 'reason', 'loop', `You're repeating ${sig}${romans}.`, { loop: sig });
      }
      this.loop = loop;
      this.search();
    }
    this.decide(changed);
  }

  /** Matcher: query the songbook with the recent changes (the loop counts double). */
  private search(): void {
    if (this.changes.length < 2) return;
    const query = this.changes.slice(-12).map((c) => c.chord);
    this.matches = searchSongs(query, this.key, 3);
    this.log('Matcher', 'tool', 'searchSongbook', `Query ${query.map(chordName).join(' ')} → ${this.matches.map((m) => `${m.title} ${Math.round(m.score * 100)} %`).join(', ') || 'nothing'}.`, {
      query: query.map(chordName),
      results: this.matches.map((m) => ({ id: m.id, score: round(m.score), section: m.section, transpose: m.transpose })),
    });
  }

  /** Coach: choose the state and what Hop says. */
  private decide(progressed: boolean): void {
    const prev = { state: this.state, message: this.message, top: this.shownTop };
    const top = this.matches[0];
    const unclearShare = this.outcomes.length >= 6 ? this.outcomes.filter((o) => !o).length / this.outcomes.length : 0;
    const silentFor = this.now - this.lastSound;
    const nChanges = this.changes.length;

    let guard: string | null = null;
    if (nChanges > 0 && silentFor > SILENCE_S) {
      guard = 'silence';
      this.set('waiting', "I'm still here. Play anything — even two chords.", 'idle');
    } else if (nChanges === 0 && silentFor > SILENCE_S) {
      this.set('waiting', "Play anything — I'm listening.", 'idle');
    } else if (unclearShare >= 0.6) {
      guard = 'noise';
      this.set('unclear', "I can't make out the chords. Strum all the strings, a little closer to the mic.", 'hmm');
    } else if (nChanges > 0 && this.now - this.lastChangeTime > SAME_CHORD_S && nChanges < MIN_CHANGES_TO_GUESS + 1) {
      guard = 'stuck';
      this.set('listening', `That's a lot of ${chordName(this.changes[nChanges - 1].chord)}. Change chords and I'll guess the song.`, 'hmm');
    } else if (nChanges < MIN_CHANGES_TO_GUESS + 1 || !top) {
      this.set(
        'listening',
        nChanges === 0 ? "Play anything — I'm listening." : `Nice! Keep going: ${nChanges} of ${MIN_CHANGES_TO_GUESS + 1} chord changes and I'll guess the song.`,
        'idle',
      );
    } else {
      // Hysteresis: a new leader must win two searches in a row (or lead clearly) to replace the shown one.
      let leader = top;
      const shown = this.matches.find((m) => m.id === this.shownTop);
      if (shown && shown.id !== top.id && progressed) {
        this.challenger = this.challenger?.id === top.id ? { id: top.id, count: this.challenger.count + 1 } : { id: top.id, count: 1 };
        if (this.challenger.count < 2 && top.rank - shown.rank < 0.1) leader = shown;
      } else if (shown && shown.id !== top.id) {
        leader = shown;
      }
      const rival = this.matches.find((m) => m.id !== leader.id);
      const lead = leader.rank - (rival?.rank ?? 0);
      if (leader.score >= MATCH_SCORE && lead >= MATCH_LEAD) {
        this.shownTop = leader.id;
        this.set('matched', `That's "${leader.title}" by ${leader.artist}! ${leader.howToPlay}`, 'cheer');
      } else if (leader.score >= GUESS_SCORE) {
        this.shownTop = leader.id;
        const names = this.matches.filter((m) => leader.rank - m.rank < MATCH_LEAD).map((m) => `"${m.title}"`);
        const romans = this.loop && this.key ? this.loop.map((c) => romanNumeral(c, this.key!.tonic)).join('–') : null;
        const family = names.length >= 2 && romans ? ` They share the ${romans} loop.` : '';
        this.set('guessing', `Sounds like ${names.slice(0, 3).join(' or ')}…${family} Keep playing so I can tell.`, 'joy');
      } else {
        this.shownTop = null;
        const tip = this.snapshot().nextChords[0];
        const loopText = this.loop ? this.loop.map(chordName).join(' ') : null;
        this.set(
          'listening',
          loopText
            ? `Cool loop: ${loopText}. It's not in my songbook, so it's yours!${tip ? ` Try ${tip.name} next.` : ''}`
            : `Nice! Nothing in my songbook matches yet.${tip ? ` Try ${tip.name} next.` : ''}`,
          'joy',
        );
      }
    }

    if (guard && (prev.state !== this.state || prev.message !== this.message)) {
      this.log('Coach', 'guard', guard, guardReason(guard, { unclearShare, silentFor }));
    }
    if (prev.state !== this.state || prev.top !== this.shownTop) {
      const m = this.matches.find((x) => x.id === this.shownTop);
      this.log('Coach', 'plan', 'decide', `${prev.state} → ${this.state}${m ? `: lead "${m.title}" ${Math.round(m.score * 100)} %` : ''}.`, {
        state: this.state, top: m ? { id: m.id, score: round(m.score) } : null, changes: nChanges,
      });
    }
    if (prev.message !== this.message) this.log('Coach', 'act', 'say', this.message);
    this.emit();
  }

  private set(state: CoachState, message: string, mood: JamSnapshot['mood']): void {
    this.state = state;
    this.message = message;
    this.mood = mood;
  }

  private log(agent: TraceEntry['agent'], phase: TraceEntry['phase'], action: string, detail: string, data?: Record<string, unknown>): void {
    const e: TraceEntry = { t: Math.round(this.now * 100) / 100, agent, phase, action, detail, ...(data ? { data } : {}) };
    this.trace.push(e);
    if (this.trace.length > 5000) this.trace.splice(0, 1000);
    for (const cb of this.traceCbs) cb(e);
  }

  private emit(): void {
    if (this.snapCbs.size === 0) return;
    const s = this.snapshot();
    for (const cb of this.snapCbs) cb(s);
  }
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function guardReason(guard: string, v: { unclearShare: number; silentFor: number }): string {
  if (guard === 'silence') return `No sound for ${v.silentFor.toFixed(1)} s: pausing guesses, keeping memory.`;
  if (guard === 'noise') return `${Math.round(v.unclearShare * 100)} % of recent strums were unclear: not guessing on bad data.`;
  return 'Only one chord for a long time: asking for a change instead of guessing.';
}
