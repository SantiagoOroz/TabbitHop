import { describe, expect, it } from 'vitest';
import type { EventResult, ExpectedEvent } from '../src/core/contracts';
import { LiveMatcher, type MatcherOptions } from '../src/practice/matcher';
import { midiToFreq } from '../src/music/notes';

const E2 = 40;
const A2 = 45;
const C_MAJOR = [0, 4, 7];
const A_MINOR = [9, 0, 4];

function event(index: number, timeMs: number, pitches: number[]): ExpectedEvent {
  const pcs = [...new Set(pitches.map((p) => p % 12))].sort((a, b) => a - b);
  return {
    index,
    masterBarIndex: 0,
    beatId: index,
    tick: timeMs * 2,
    timeMs,
    durationMs: 500,
    pitches,
    positions: [],
    kind: pcs.length >= 2 ? 'chord' : 'note',
    pitchClasses: pcs,
    techniques: [],
  };
}

function makeMatcher(events: ExpectedEvent[], extra: Partial<MatcherOptions> = {}) {
  const m = new LiveMatcher(events, {
    mode: 'play',
    a4: 440,
    expectedPerfMs: (e) => e.timeMs,
    ...extra,
  });
  const results: EventResult[] = [];
  m.results.on((r) => results.push(r));
  return { m, results };
}

/** Pitch readings of `midi` every `step` ms in [from, to]. */
function readNote(m: LiveMatcher, midi: number, from: number, to: number, step = 10): void {
  for (let t = from; t <= to; t += step) m.pushPitch(t, { freq: midiToFreq(midi), clarity: 0.99, rms: 0.1 });
}

/** Chroma frames for a pitch-class set in [from, to]. */
function chromaFrames(m: LiveMatcher, pcs: number[], from: number, to: number, step = 25): void {
  const c = new Float64Array(12);
  for (const pc of pcs) c[pc] = 1;
  for (let t = from; t <= to; t += step) m.pushChroma(t, c);
}

describe('LiveMatcher play mode (notes)', () => {
  it('hits with a positive offset when the note sounds late', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(1020);
    readNote(m, E2, 1050, 1270);
    m.tick(2000);
    expect(results).toEqual([
      expect.objectContaining({ eventIndex: 0, hit: true, offsetMs: 20 }),
    ]);
  });

  it('reports early hits as negative offsets', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(900);
    readNote(m, E2, 930, 1150);
    m.tick(2000);
    expect(results[0]).toMatchObject({ hit: true, offsetMs: -100 });
  });

  it('reports late hits (150 ms)', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(1150);
    readNote(m, E2, 1180, 1400);
    m.tick(2000);
    expect(results[0]).toMatchObject({ hit: true, offsetMs: 150 });
  });

  it('misses when nothing sounds', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.tick(2000);
    expect(results).toEqual([
      { eventIndex: 0, masterBarIndex: 0, hit: false, offsetMs: null, cleanliness: null },
    ]);
  });

  it('misses a wrong note with no sustained correct pitch', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(1020);
    readNote(m, A2, 1050, 1270);
    m.tick(2000);
    expect(results[0].hit).toBe(false);
  });

  it('accepts an octave-displaced note', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(1010);
    readNote(m, E2 + 12, 1040, 1260);
    m.tick(2000);
    expect(results[0]).toMatchObject({ hit: true, offsetMs: 10 });
  });

  it('closes an event only after its window plus 420 ms', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.tick(1000 + 180 + 419);
    expect(results.length).toBe(0);
    m.tick(1000 + 180 + 420);
    expect(results.length).toBe(1);
  });

  it('assigns two close events to their own onsets', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2]), event(1, 1100, [A2])]);
    m.pushOnset(1010);
    m.pushOnset(1105);
    readNote(m, E2, 1040, 1260);
    readNote(m, A2, 1135, 1355);
    m.tick(3000);
    expect(results.map((r) => [r.eventIndex, r.hit, r.offsetMs])).toEqual([
      [0, true, 10],
      [1, true, 5],
    ]);
  });

  it('gives a closely following onset to the nearest event', () => {
    // One onset at 1090 is nearer to event 1 (1100) than to event 0 (1000).
    const { m, results } = makeMatcher([event(0, 1000, [E2]), event(1, 1100, [E2])]);
    m.pushOnset(1090);
    readNote(m, E2, 1120, 1340);
    m.tick(3000);
    const byIndex = Object.fromEntries(results.map((r) => [r.eventIndex, r]));
    expect(byIndex[1]).toMatchObject({ hit: true, offsetMs: -10 });
    expect(byIndex[0].hit).toBe(false);
  });

  it('reports cleanliness in [0, 1] for a clean note', () => {
    const { m, results } = makeMatcher([event(0, 1000, [E2])]);
    m.pushOnset(1010);
    readNote(m, E2, 1040, 1260);
    // E2 expects pitch classes E (4), G# (8, major third) and B (11, fifth).
    chromaFrames(m, [4, 8, 11], 1160, 1410);
    m.tick(2000);
    expect(results[0].cleanliness).toBeGreaterThan(0.9);
    expect(results[0].cleanliness).toBeLessThanOrEqual(1);
  });
});

describe('LiveMatcher play mode (chords)', () => {
  const cMajor = event(0, 1000, [48, 52, 55]);

  it('hits a chord whose chroma matches', () => {
    const { m, results } = makeMatcher([cMajor]);
    m.pushOnset(1010);
    chromaFrames(m, C_MAJOR, 1160, 1410);
    m.tick(2000);
    expect(results[0]).toMatchObject({ hit: true, offsetMs: 10 });
  });

  it('misses a chord played as a different chord (A minor)', () => {
    const { m, results } = makeMatcher([cMajor]);
    m.pushOnset(1010);
    chromaFrames(m, A_MINOR, 1160, 1410);
    m.tick(2000);
    expect(results[0].hit).toBe(false);
  });
});

describe('LiveMatcher play mode (strum patterns)', () => {
  it('hits every strum of D-DU-UDU at 120 bpm when results close as time passes', () => {
    const times = [0, 2, 3, 5, 6, 7].map((e) => 1000 + e * 250);
    const { m, results } = makeMatcher(times.map((ms, i) => event(i, ms, [48, 52, 55])));
    const c = new Float64Array(12);
    for (const pc of C_MAJOR) c[pc] = 1;
    for (let now = 900; now <= 4000; now += 25) {
      for (const ms of times) if (ms + 20 > now - 25 && ms + 20 <= now) m.pushOnset(ms + 20);
      m.pushChroma(now, c);
      m.tick(now);
    }
    expect(results.map((r) => r.hit)).toEqual([true, true, true, true, true, true]);
  });

  it('accepts a fair match (0.75) when no other triad fits better, and says what it heard otherwise', () => {
    // Root strong, third weak, plus a foreign note: how a phone hears a real chord.
    const c = new Float64Array(12);
    c[0] = 1; c[7] = 0.6; c[4] = 0.15; c[2] = 0.6;
    const good = makeMatcher([event(0, 1000, [48, 52, 55])]);
    good.m.pushOnset(1010);
    for (let x = 1160; x <= 1410; x += 25) good.m.pushChroma(x, c);
    good.m.tick(2000);
    expect(good.results[0].hit).toBe(true);

    const bad = makeMatcher([event(0, 1000, [48, 52, 55])]);
    bad.m.pushOnset(1010);
    chromaFrames(bad.m, A_MINOR, 1160, 1410);
    bad.m.tick(2000);
    expect(bad.results[0]).toMatchObject({ hit: false, heard: 'Am' });
  });
});

describe('LiveMatcher wait mode', () => {
  it('advances only when the right note is played', () => {
    const { m, results } = makeMatcher([event(0, 0, [E2]), event(1, 0, [A2])], { mode: 'wait' });
    expect(m.current()).toBe(0);

    m.startWaitingAt(0);
    readNote(m, E2, 30, 100);
    m.tick(120);
    expect(results.length).toBe(1);
    expect(results[0]).toMatchObject({ eventIndex: 0, hit: true, offsetMs: null, waitMs: 30 });
    expect(m.current()).toBe(1);

    // The wrong note (E2 while A2 is expected) is reported, not emitted as a result.
    const wrongs: { perfMs: number; detected: string }[] = [];
    m.wrong.on((w) => wrongs.push(w));
    m.startWaitingAt(200);
    m.pushOnset(210);
    readNote(m, E2, 210, 260);
    m.tick(500);
    expect(results.length).toBe(1);
    expect(wrongs).toEqual([{ perfMs: 210, detected: 'E2' }]);
    expect(m.lastWrong).toEqual({ perfMs: 210, detected: 'E2' });
    expect(m.current()).toBe(1);

    readNote(m, A2, 520, 640);
    m.tick(700);
    expect(results.length).toBe(2);
    // Visible at 200 ms; the first correct A2 reading is at 520 ms.
    expect(results[1]).toMatchObject({ eventIndex: 1, hit: true, waitMs: 320 });
    expect(m.current()).toBe(2);
  });

  it('accepts a chord only when the matching chroma follows the onset', () => {
    const { m, results } = makeMatcher([event(0, 0, [48, 52, 55])], { mode: 'wait' });
    m.startWaitingAt(0);
    m.pushOnset(100);
    chromaFrames(m, A_MINOR, 250, 500);
    m.tick(600);
    expect(results.length).toBe(0);
    expect(m.lastWrong).not.toBeNull();

    m.pushOnset(700);
    chromaFrames(m, C_MAJOR, 850, 1100);
    m.tick(1200);
    expect(results).toEqual([expect.objectContaining({ eventIndex: 0, hit: true, waitMs: 700 })]);
  });
});
