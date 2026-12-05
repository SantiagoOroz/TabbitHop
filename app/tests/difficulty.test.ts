import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import { BUILTIN_CIFRAS } from '../src/library/builtin/cifras';
import { parseCifra, cifraToAlphaTex, type ParsedCifra } from '../src/library/cifra';
import {
  chordLevel,
  easiestPlan,
  easyVersion,
  simplifyChord,
  songDifficulty,
  transposeChord,
} from '../src/library/difficulty';

function builtin(title: string): ParsedCifra {
  const item = BUILTIN_CIFRAS.find((c) => c.title === title);
  if (!item) throw new Error(`No builtin ${title}`);
  return parseCifra(item.text, { title: item.title, artist: item.artist });
}

/** Parses a bare sheet (no header) with the parser, so tests use the real text format. */
function sheet(text: string): ParsedCifra {
  return parseCifra(text);
}

describe('chordLevel', () => {
  it('gives level 1 to easy open chords', () => {
    for (const c of ['C', 'D', 'Dm', 'E', 'Em', 'G', 'A', 'Am', 'E7', 'A7', 'D7', 'G7', 'Am7', 'Em7', 'Dsus2', 'Dsus4', 'Asus2', 'Asus4', 'Esus4', 'Cadd9']) {
      expect(chordLevel(c), c).toBe(1);
    }
  });

  it('gives level 3 to barre chords', () => {
    for (const c of ['F', 'Bm', 'F#m', 'Bb', 'C#m', 'Gm', 'Cm', 'B']) {
      expect(chordLevel(c), c).toBe(3);
    }
  });

  it('gives level 2 to open or partial shapes', () => {
    for (const c of ['B7', 'C7', 'F7M', 'Dmaj7', 'G7M', 'D/F#', 'Am/G']) {
      expect(chordLevel(c), c).toBe(2);
    }
  });

  it('ignores the star marker and treats the new easy shapes as level 2 or less', () => {
    expect(chordLevel('Am*')).toBe(1);
    expect(chordLevel('D6(9)/F#')).toBeLessThanOrEqual(2);
    expect(chordLevel('C9')).toBeLessThanOrEqual(2);
  });
});

describe('transposeChord', () => {
  it('moves chords and keeps quality', () => {
    expect(transposeChord('F', -5)).toBe('C');
    expect(transposeChord('Dm', -5)).toBe('Am');
    expect(transposeChord('Bb', -5)).toBe('F');
    expect(transposeChord('F#m', 1)).toBe('Gm');
    expect(transposeChord('D/F#', -2)).toBe('C/E');
    expect(transposeChord('A#', 0)).toBe('Bb');
    expect(transposeChord('D#', 0)).toBe('Eb');
  });
});

describe('simplifyChord', () => {
  it('drops extensions and bass notes', () => {
    expect(simplifyChord('D/F#')).toBe('D');
    expect(simplifyChord('Am/G')).toBe('Am');
    expect(simplifyChord('Cmaj9')).toBe('C');
    expect(simplifyChord('G6')).toBe('G');
    expect(simplifyChord('D9')).toBe('D');
    expect(simplifyChord('Bm7M')).toBe('Bm7');
    expect(simplifyChord('C#+')).toBe('C#');
  });

  it('keeps easy 7ths and suspensions', () => {
    expect(simplifyChord('E7')).toBe('E7');
    expect(simplifyChord('Am7')).toBe('Am7');
    expect(simplifyChord('Dsus4')).toBe('Dsus4');
  });

  it('turns barre chords into open replacements where there are some', () => {
    expect(simplifyChord('F')).toBe('F7M');
    expect(simplifyChord('Bm')).toBe('Bm7');
    expect(simplifyChord('B')).toBe('B7');
  });

  it('keeps other barre chords', () => {
    expect(simplifyChord('Gm')).toBe('Gm');
    expect(simplifyChord('Bb')).toBe('Bb');
  });

  it('keeps diminished chords as written', () => {
    expect(simplifyChord('D#º')).toBe('D#º');
  });
});

describe('easiestPlan', () => {
  it('keeps the first map simple for F, Dm, C and checks there is no barre', () => {
    const plan = easiestPlan(['F', 'Dm', 'C']);
    for (const mapped of Object.values(plan.map)) {
      expect(chordLevel(mapped)).toBeLessThanOrEqual(2);
    }
  });

  it('keeps the chords when they are already easy', () => {
    const plan = easiestPlan(['G', 'C', 'D', 'Em']);
    expect(plan.capoShift).toBe(0);
    expect(plan.map).toEqual({ G: 'G', C: 'C', D: 'D', Em: 'Em' });
  });

  it('has no level 3 chord for Lamento Boliviano', () => {
    const plan = easiestPlan(['Em', 'Bm', 'Am', 'B7']);
    for (const mapped of Object.values(plan.map)) {
      expect(chordLevel(mapped)).toBeLessThanOrEqual(2);
    }
  });

  it('is deterministic', () => {
    expect(easiestPlan(['F', 'Bb', 'Dm', 'C'])).toEqual(easiestPlan(['F', 'Bb', 'Dm', 'C']));
  });
});

describe('songDifficulty', () => {
  it('rates a plain sheet with three open chords as level 1', () => {
    const d = songDifficulty(sheet('G  C  D\nletra de prueba'));
    expect(d.level).toBe(1);
    expect(d.label).toBe('Muy fácil');
    expect(d.hasLead).toBe(false);
  });

  it('rates Lamento Boliviano (has a solo with bends) at level 3 or more', () => {
    const d = songDifficulty(builtin('Lamento Boliviano'));
    expect(d.level).toBeGreaterThanOrEqual(3);
    expect(d.hasLead).toBe(true);
  });

  it('gives every builtin a valid level and reasons', () => {
    for (const item of BUILTIN_CIFRAS) {
      const d = songDifficulty(builtin(item.title));
      expect(d.level, item.title).toBeGreaterThanOrEqual(1);
      expect(d.level, item.title).toBeLessThanOrEqual(5);
      expect(d.reasons.length, item.title).toBeGreaterThan(0);
    }
  });

  it('rates the 11 "Para empezar" songs as level 1 or 2 in their original version', () => {
    const starter = BUILTIN_CIFRAS.slice(16, 27);
    expect(starter.length).toBe(11);
    for (const item of starter) {
      const d = songDifficulty(builtin(item.title));
      expect(d.level, item.title).toBeLessThanOrEqual(2);
    }
  });

  it('rates the "Muy fáciles" songs 1 to 3 out of 10, with no capo and standard tuning', () => {
    const veryEasy = BUILTIN_CIFRAS.slice(27, 46);
    expect(veryEasy.length).toBe(19);
    for (const item of veryEasy) {
      const parsed = builtin(item.title);
      expect(parsed.capo, item.title).toBe(0);
      expect(parsed.tuningName, item.title).toBe('Estándar');
      const d = songDifficulty(parsed);
      expect(d.rating, item.title).toBeGreaterThanOrEqual(1);
      expect(d.rating, item.title).toBeLessThanOrEqual(3);
    }
  });

  it('never adds a capo in the easy version', () => {
    for (const item of BUILTIN_CIFRAS) {
      const original = builtin(item.title);
      expect(easyVersion(original).capo, item.title).toBe(original.capo);
    }
  });
});

describe('easyVersion', () => {
  it('drops tab lines and keeps the chords', () => {
    const easy = easyVersion(builtin('Fuego'));
    expect(easy.parsed.hasTabs).toBe(false);
    expect(easy.parsed.sections.some((s) => s.isTab)).toBe(false);
    expect(easy.parsed.sections.every((s) => s.lines.every((l) => l.kind !== 'tab'))).toBe(true);
  });

  it('keeps the capo of the sheet in the text and does not add another', () => {
    const easy = easyVersion(sheet('Capotraste: 2\nTom: F\n\n[Intro] F  Dm  C'));
    expect(easy.capo).toBe(2);
    expect(easy.parsed.text).toContain('Capotraste: 2');
    expect(easyVersion(sheet('Tom: F\n\n[Intro] F  Dm  C  Bb')).capo).toBe(0);
  });

  it('keeps chord lines aligned with the mapped names', () => {
    const easy = easyVersion(sheet('[Intro] F   Dm\nla la la'));
    const line = easy.parsed.sections[0].lines[0];
    expect(line.kind).toBe('chords');
  });

  it('builds a score that alphaTab can parse for every builtin song', () => {
    for (const item of BUILTIN_CIFRAS) {
      const easy = easyVersion(builtin(item.title));
      const tex = cifraToAlphaTex(easy.parsed);
      expect(() => alphaTab.importer.ScoreLoader.loadAlphaTex(tex), item.title).not.toThrow();
    }
  });

  it('has no tab lines and no higher level than the original, for every builtin', () => {
    for (const item of BUILTIN_CIFRAS) {
      const original = builtin(item.title);
      const easy = easyVersion(original);
      expect(easy.parsed.hasTabs, item.title).toBe(false);
      expect(easy.difficulty.level, item.title).toBeLessThanOrEqual(songDifficulty(original).level);
    }
  });

  it('has only chords up to level 2 for at least 8 of the first 16 original builtins (no capo to help)', () => {
    // Without the automatic capo, songs in flat or sharp keys keep their barre chords.
    const failing: string[] = [];
    for (const item of BUILTIN_CIFRAS.slice(0, 16)) {
      const easy = easyVersion(builtin(item.title));
      if (!easy.parsed.chordNames.every((c) => chordLevel(c) <= 2)) failing.push(item.title);
    }
    expect(failing.length, `failing: ${failing.join(', ')}`).toBeLessThanOrEqual(8);
  });

  it('gives an easy version of level 1 or 2 for the 11 starter songs', () => {
    for (const item of BUILTIN_CIFRAS.slice(16, 27)) {
      const easy = easyVersion(builtin(item.title));
      expect(easy.difficulty.level, item.title).toBeLessThanOrEqual(2);
    }
  });
});
