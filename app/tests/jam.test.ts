import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { estimateKey, findLoop, parseChordName, romanNumeral } from '../src/jam/theory';
import { nextChords, searchSongs, songbook } from '../src/jam/songbook';
import { JamSession } from '../src/jam/session';
import { classifyChroma } from '../src/jam/listener';
import type { ChordSym } from '../src/jam/types';
import { fixturePath, readWav16 } from './wav';

const ch = (names: string): ChordSym[] => names.split(' ').map((n) => parseChordName(n)!);

describe('jam theory', () => {
  it('reduces chord-sheet names to triads', () => {
    expect(parseChordName('Am7')).toEqual({ root: 9, quality: 'min' });
    expect(parseChordName('Cmaj7')).toEqual({ root: 0, quality: 'maj' });
    expect(parseChordName('D/F#')).toEqual({ root: 2, quality: 'maj' });
    expect(parseChordName('Bb')).toEqual({ root: 10, quality: 'maj' });
    expect(parseChordName('F#m7(5-)')).toEqual({ root: 6, quality: 'min' });
    expect(parseChordName('x')).toBeNull();
  });

  it('finds the key and roman numerals of C G Am F', () => {
    const key = estimateKey(ch('C G Am F').map((chord) => ({ chord, weight: 1 })))!;
    expect(key.name).toBe('C major');
    expect(ch('C G Am F').map((c) => romanNumeral(c, key.tonic))).toEqual(['I', 'V', 'vi', 'IV']);
  });

  it('finds a repeating loop', () => {
    expect(findLoop(ch('C G Am F C G Am F'))?.length).toBe(4);
    expect(findLoop(ch('Dm Em Dm Em'))?.length).toBe(2);
    expect(findLoop(ch('C G Am'))).toBeNull();
  });

  it('classifies a clean triad chroma', () => {
    const c = new Float64Array(12);
    c[9] = 1; c[0] = 0.8; c[4] = 0.9;
    expect(classifyChroma(c).chord).toEqual({ root: 9, quality: 'min' });
  });
});

describe('jam songbook', () => {
  it('indexes the built-in songs', () => {
    expect(songbook().length).toBeGreaterThan(60);
  });

  it('finds Fuego from D A G A, in any key', () => {
    expect(searchSongs(ch('D A G A D A G A'), null)[0].title).toBe('Fuego');
    const up = searchSongs(ch('E B A B E B A B'), null);
    expect(up.map((m) => m.title)).toContain('Fuego');
    expect(up.find((m) => m.title === 'Fuego')!.transpose).toBe(2);
  });

  it('puts the I-V-vi-IV songs on top for C G Am F', () => {
    const top = searchSongs(ch('C G Am F C G Am F'), null, 6).map((m) => m.title);
    console.log('CGAmF', searchSongs(ch('C G Am F C G Am F'), null, 8).map((m) => `${m.title} ${m.score.toFixed(2)} ${m.chordsInYourKey.join(' ')}`));
    expect(top.some((t) => ['Let It Be', 'Let Her Go'].includes(t))).toBe(true);
  });

  it('suggests a next chord', () => {
    const key = estimateKey(ch('C G Am F').map((chord) => ({ chord, weight: 1 })))!;
    const next = nextChords(parseChordName('C')!, key);
    expect(next.length).toBeGreaterThan(0);
  });
});

/** Real recordings: studio guitar-only tracks and phone recordings of the author (not in the repo). */
const REAL: [string, string][] = [
  ['real-chords/riptide.wav', 'Riptide'],
  ['real-chords/505.wav', '505'],
  ['real-chords/wonderwall.wav', 'Wonderwall'],
  ['real-chords/stairway.wav', 'Stairway to Heaven'],
  ['rec-fuego-celular-libre.wav', 'Fuego'],
  ['rec-fuego-celular-70.wav', 'Fuego'],
];

describe.each(REAL)('jam on a real recording %s', (file, title) => {
  it.skipIf(!existsSync(fixturePath(file)))(`names ${title}`, () => {
    const { samples, sampleRate } = readWav16(fixturePath(file));
    const s = JamSession.analyze(samples, sampleRate);
    const snap = s.snapshot();
    const heard = s.trace.filter((e) => e.agent === 'Listener');
    const states = s.trace.filter((e) => e.action === 'say').map((e) => `${e.t}s ${e.detail}`);
    const firstHit = s.trace.find((e) => e.action === 'say' && e.detail.includes(`"${title}"`));
    console.log(
      `\n== ${file}: ${heard.length} readings (${heard.filter((e) => e.phase === 'guard').length} unclear), key ${snap.key?.name}, loop ${snap.loop?.join(' ')}\n` +
        `   progression ${snap.progression.map((p) => p.name).join(' ')}\n` +
        `   final: ${snap.state} ${snap.matches.map((m) => `${m.title} ${Math.round(m.score * 100)}`).join(' | ')}\n` +
        `   first mention of ${title}: ${firstHit ? `${firstHit.t}s` : 'never'}\n   ` +
        states.slice(0, 12).join('\n   '),
    );
    expect(firstHit).toBeDefined();
  }, 120_000);
});
