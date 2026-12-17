import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import { BUILTIN_CIFRAS } from '../src/library/builtin/cifras';
import {
  STANDARD_TUNING,
  capoLabel,
  chordShape,
  cifraToAlphaTex,
  isChordToken,
  lyricsForChords,
  CIFRA_TEX_MARK,
  parseCifra,
  parseTuning,
  tuningInstructions,
  type ParsedCifra,
} from '../src/library/cifra';

function parse(alphaTex: string): alphaTab.model.Score {
  return alphaTab.importer.ScoreLoader.loadAlphaTex(alphaTex);
}

function builtin(title: string) {
  const item = BUILTIN_CIFRAS.find((c) => c.title === title);
  if (!item) throw new Error(`No builtin ${title}`);
  return item;
}

function parseBuiltin(title: string): ParsedCifra {
  const item = builtin(title);
  return parseCifra(item.text, { title: item.title, artist: item.artist });
}

function allBeats(score: alphaTab.model.Score): alphaTab.model.Beat[] {
  return score.tracks[0].staves[0].bars.flatMap((bar) => bar.voices[0].beats);
}

/** Six tab rows for the given letters (top row first), each with one fret so the block is valid. */
function tabBlock(letters: string[], repeat = ''): string {
  return letters.map((l, i) => `${l}|-${i}--${repeat && i === 5 ? repeat : ''}-|`).join('\n');
}

/** Pitch classes sounded by a shape, in a set. */
function shapePcs(shape: (number | null)[]): Set<number> {
  const standardPcs = STANDARD_TUNING.map((m) => m % 12);
  const out = new Set<number>();
  shape.forEach((fret, i) => {
    if (fret !== null) out.add((standardPcs[i] + fret) % 12);
  });
  return out;
}

describe('isChordToken', () => {
  it('accepts Cifra Club chord names', () => {
    const accepted = [
      'C', 'Am', 'F#m', 'Bb', 'C#m7', 'C7M', 'G7M', 'B7(4)', 'E7(13-)', 'D4', 'A2', 'G6', 'G9',
      'D/F#', 'Am/G', 'D#º', 'Gbº', 'Bm7M', 'D11/F#*', 'A7(4)*', 'Em7',
    ];
    for (const token of accepted) expect(isChordToken(token), token).toBe(true);
  });

  it('rejects lyric words and repeat markers', () => {
    const rejected = ['Fuego', 'Estamos', 'Enfermos', 'Amor', 'Bien', 'Dame', 'Gracias', 'Ella', 'Cuando', '(2x)', '|', '%', 'x2'];
    for (const token of rejected) expect(isChordToken(token), token).toBe(false);
  });
});


/** Riff-style sheet (the tab of "Fuego" before the built-in sheet followed the recording). */
const RIFF_SHEET = String.raw`
Tom: D

[Intro] D  A  G  A

[Tab - Intro]
E|-10--9--9---7--7---------------------|
B|-----------------10--10/7------------|
G|-------------------------------------| (3x)
D|-------------------------------------|
A|-------------------------------------|
E|-------------------------------------|

E|-------------------------------------|
B|-7--8--7--8--7--8/10-----------------|
G|-------------------------------------|
D|-------------------------------------|
A|-------------------------------------|
E|-------------------------------------|
`;

describe('parseCifra on the builtin songs', () => {
  it('detects key and chords for every song, with standard tuning unless stated', () => {
    for (const item of BUILTIN_CIFRAS) {
      const parsed = parseCifra(item.text, { title: item.title, artist: item.artist });
      expect(parsed.key, item.title).not.toBeNull();
      expect(parsed.hasChords, item.title).toBe(true);
      expect(parsed.tuning, item.title).toEqual([...STANDARD_TUNING]);
      expect(parsed.tuningName, item.title).toBe('Estándar');
      expect(parsed.title).toBe(item.title);
      expect(parsed.artist).toBe(item.artist);
    }
  });

  it('reads the capo of Para No Verme Más and Riptide (capo 1) and no capo elsewhere', () => {
    expect(parseBuiltin('Para No Verme Más').capo).toBe(1);
    expect(parseBuiltin('Para No Verme Más').key).toBe('Bb (com forma de A)');
    for (const item of BUILTIN_CIFRAS.filter((c) => c.title !== 'Para No Verme Más' && c.title !== 'Riptide' && c.title !== 'Wonderwall')) {
      expect(parseCifra(item.text).capo, item.title).toBe(0);
    }
    expect(parseBuiltin('Riptide').capo).toBe(1);
    expect(parseBuiltin('Wonderwall').capo).toBe(1);
  });

  it('finds the tab blocks of a riff sheet, two in the Tab - Intro section', () => {
    const parsed = parseCifra(RIFF_SHEET);
    expect(parsed.hasTabs).toBe(true);
    const intro = parsed.sections.find((s) => s.name === 'Tab - Intro');
    expect(intro?.isTab).toBe(true);
    expect(intro?.lines.filter((l) => l.kind === 'tab')).toHaveLength(2);
  });

  it('reads the repeat count of a block', () => {
    const intro = parseCifra(RIFF_SHEET).sections.find((s) => s.name === 'Tab - Intro');
    const first = intro?.lines.find((l) => l.kind === 'tab');
    expect(first?.kind === 'tab' ? first.repeat : 0).toBe(3);
  });
});

describe('parseCifra headers', () => {
  it('reads the capo in Portuguese, Spanish and English forms', () => {
    const cases: [string, number][] = [
      ['Capotraste: 2ª casa', 2],
      ['Capotraste na 2ª casa', 2],
      ['Capo: 2', 2],
      ['Capo 2nd fret', 2],
      ['Cejilla: 3º traste', 3],
      ['Cejilla en el 3', 3],
      ['Capo en el traste 3', 3],
    ];
    for (const [header, capo] of cases) {
      expect(parseCifra(`Tom: C\n${header}\n\n[Intro] C  G`).capo, header).toBe(capo);
    }
  });

  it('reads named tunings in several languages', () => {
    expect(parseTuning('Drop D')).toEqual({ tuning: [38, 45, 50, 55, 59, 64], name: 'Drop D' });
    expect(parseTuning('Afinação: Drop D')?.name).toBe('Drop D');
    expect(parseTuning('Medio tono abajo')?.name).toBe('Medio tono abajo');
    expect(parseTuning('Meio tom abaixo')?.tuning).toEqual([39, 44, 49, 54, 58, 63]);
    expect(parseTuning('Tuning: Eb')?.tuning).toEqual([39, 44, 49, 54, 58, 63]);
    expect(parseTuning('Un tono abajo')?.tuning).toEqual([38, 43, 48, 53, 57, 62]);
    expect(parseTuning('Open G')?.tuning).toEqual([38, 43, 50, 55, 59, 62]);
    expect(parseTuning('DADGAD')?.tuning).toEqual([38, 45, 50, 55, 57, 62]);
    expect(parseTuning('Drop C#')?.tuning).toEqual([37, 44, 49, 54, 58, 63]);
    expect(parseTuning('Estándar')?.tuning).toEqual([...STANDARD_TUNING]);
    expect(parseTuning('no such tuning')).toBeNull();
  });

  it('reads explicit notes low to high, nearest to the standard string', () => {
    expect(parseTuning('D A D G B E')).toEqual({ tuning: [38, 45, 50, 55, 59, 64], name: 'Drop D' });
    expect(parseTuning('D G C F A D')?.name).toBe('Un tono abajo');
    expect(parseTuning('Eb Ab Db Gb Bb Eb')?.tuning).toEqual([39, 44, 49, 54, 58, 63]);
  });

  it('infers drop D from the tab string letters when there is no header', () => {
    const text = `Tom: D\n\n[Tab - Riff]\n${tabBlock(['e', 'B', 'G', 'D', 'A', 'D'])}\n`;
    const parsed = parseCifra(text);
    expect(parsed.tuning).toEqual([38, 45, 50, 55, 59, 64]);
    expect(parsed.tuningName).toBe('Drop D');
  });

  it('keeps standard tuning when the tab letters are standard', () => {
    const text = `Tom: D\n\n[Tab - Riff]\n${tabBlock(['e', 'B', 'G', 'D', 'A', 'E'])}\n`;
    expect(parseCifra(text).tuning).toEqual([...STANDARD_TUNING]);
  });

  it('prefers the header tuning over the tab letters', () => {
    const text = `Tom: D\nAfinação: Medio tono abajo\n\n[Tab - Riff]\n${tabBlock(['e', 'B', 'G', 'D', 'A', 'D'])}\n`;
    expect(parseCifra(text).tuningName).toBe('Medio tono abajo');
  });
});

describe('parseCifra with pasted web pages', () => {
  it('ignores menus and footers and keeps lyric lines as lyrics', () => {
    const pasted = [
      'Menu de versões da cifra',
      'Principal',
      'Letra',
      'Tabs PRO',
      'Composição: X',
      builtin('Fuego').text,
      'Fuego Fuego Fuego',
      'Estamos Enfermos',
      'Parte 1 de 5',
    ].join('\n');
    const parsed = parseCifra(pasted);
    expect(parsed.key).toBe('D');
    expect(parsed.hasChords).toBe(true);
    const lyrics = parsed.sections.flatMap((s) => s.lines).filter((l) => l.kind === 'lyrics').map((l) => l.raw);
    expect(lyrics).toContain('Fuego Fuego Fuego');
    expect(lyrics).toContain('Estamos Enfermos');
    expect(parsed.text).not.toContain('Menu de versões');
    expect(parsed.text).not.toContain('Composição');
    expect(parsed.text).not.toContain('Parte 1 de 5');
    const chordRaws = parsed.sections.flatMap((s) => s.lines).filter((l) => l.kind === 'chords').map((l) => l.raw);
    expect(chordRaws.some((r) => r.includes('Fuego'))).toBe(false);
  });

  it('keeps at most one blank line in a row in the display text', () => {
    const parsed = parseCifra('Tom: G\n\n\n\n[Intro] G  D\n\n\n');
    expect(parsed.text).not.toMatch(/\n\n\n/);
    expect(parsed.text.endsWith('\n')).toBe(false);
  });
});

describe('cifraToAlphaTex', () => {
  it('parses every builtin song with at least one bar', () => {
    for (const item of BUILTIN_CIFRAS) {
      const tex = cifraToAlphaTex(parseCifra(item.text, { title: item.title, artist: item.artist }));
      const score = parse(tex);
      expect(score.masterBars.length, item.title).toBeGreaterThanOrEqual(1);
    }
  });

  it('writes a staff with the capo of Para No Verme Más and realValue including it', () => {
    const score = parse(cifraToAlphaTex(parseBuiltin('Para No Verme Más')));
    expect(score.tracks[0].staves[0].capo).toBe(1);
    // alphaTab numbers strings from low E (1) to high e (6). Am has an open high e: E4 (64) + capo 1 = 65.
    const beats = allBeats(score);
    expect(beats.some((b) => b.notes.some((n) => n.string === 6 && n.fret === 0 && n.realValue === 65))).toBe(true);
  });

  it('gives chord bars chord names for known chords', () => {
    const score = parse(cifraToAlphaTex(parseBuiltin('Para No Verme Más')));
    const beats = score.tracks[0].staves[0].bars[0].voices[0].beats;
    expect(beats.length).toBe(4); // four strums per bar
    expect(beats[0].chordId).not.toBeNull();
  });

  it('one strum per chord with strum x1', () => {
    const score = parse(cifraToAlphaTex(parseBuiltin('Para No Verme Más'), { strum: 'x1' }));
    expect(score.tracks[0].staves[0].bars[0].voices[0].beats.length).toBe(1);
  });

  it('uses the tuning of a drop D sheet on the low string (38)', () => {
    const text = `Afinação: Drop D\nTom: D\n\n[Intro] D  A  G  A\n`;
    const score = parse(cifraToAlphaTex(parseCifra(text)));
    expect(Math.min(...score.tracks[0].staves[0].tuning)).toBe(38);
  });

  it('reads Fuego riff notes left to right without splitting two-digit frets', () => {
    const score = parse(cifraToAlphaTex(parseCifra(RIFF_SHEET)));
    const bar = score.tracks[0].staves[0].bars[0].voices[0].beats;
    expect(bar[0].notes).toHaveLength(1);
    // alphaTab numbers strings from low E (1) to high e (6): the first note is on the high e.
    expect(bar[0].notes[0].string).toBe(6);
    expect(bar[0].notes[0].fret).toBe(10);
    expect(bar[0].notes[0].realValue).toBe(74);
    expect(bar[1].notes[0].fret).toBe(9);
  });

  it('marks the hammer-on origin of 5h7', () => {
    const score = parse(cifraToAlphaTex(parseBuiltin('Cuando No Estás')));
    const origin = allBeats(score).flatMap((b) => b.notes).find((n) => n.fret === 5 && n.isHammerPullOrigin);
    expect(origin).toBeDefined();
  });

  it('writes the tempo and escapes quotes in the title', () => {
    const tex = cifraToAlphaTex(parseCifra('Tom: G\n[Intro] G  D\n', { title: 'Say "hi"' }), { tempo: 90 });
    expect(tex).toContain('\\tempo 90');
    expect(() => parse(tex)).not.toThrow();
  });

  it('writes one rest bar when there is nothing to play', () => {
    const score = parse(cifraToAlphaTex(parseCifra('Tom: G\nsolo letra aqui\n')));
    expect(score.masterBars.length).toBe(1);
  });
});

describe('chordShape', () => {
  it('returns the standard open shapes', () => {
    expect(chordShape('C')).toEqual([null, 3, 2, 0, 1, 0]);
    expect(chordShape('Am')).toEqual([null, 0, 2, 2, 1, 0]);
  });

  it('returns barre shapes for F#m (barre at 2) and Bb (barre at 1 or 6)', () => {
    const fsm = chordShape('F#m');
    expect(fsm).toHaveLength(6);
    expect(Math.min(...(fsm ?? []).filter((f): f is number => f !== null && f > 0))).toBe(2);
    const bb = chordShape('Bb');
    expect(bb).toHaveLength(6);
    expect([1, 6]).toContain(Math.min(...(bb ?? []).filter((f): f is number => f !== null && f > 0)));
  });

  it('plays exactly the pitch classes of the chord', () => {
    const cases: [string, number[]][] = [
      ['C', [0, 4, 7]],
      ['Am', [9, 0, 4]],
      ['F#m', [6, 9, 1]],
      ['Bb', [10, 2, 5]],
      ['C#m7', [1, 4, 8, 11]],
      ['G7M', [7, 11, 2, 6]],
      ['B7(4)', [11, 4, 6, 9]],
      ['D/F#', [2, 6, 9]],
      ['D#º', [3, 6, 9]],
      ['E7', [4, 8, 11, 2]],
      ['Dm', [2, 5, 9]],
      ['Gbº', [6, 9, 0]],
      ['Bm7M', [11, 2, 6, 10]],
    ];
    for (const [name, pcs] of cases) {
      const shape = chordShape(name);
      expect(shape, name).not.toBeNull();
      expect(shape, name).toHaveLength(6);
      expect([...shapePcs(shape ?? [])].sort((a, b) => a - b), name).toEqual([...new Set(pcs)].sort((a, b) => a - b));
      expect((shape ?? []).every((f) => f === null || f <= 15), name).toBe(true);
    }
  });

  it('returns null for names it cannot read', () => {
    expect(chordShape('Fuego')).toBeNull();
    expect(chordShape('Hm')).toBeNull();
  });
});

describe('tuningInstructions and capoLabel', () => {
  it('gives no instructions for standard tuning', () => {
    expect(tuningInstructions(STANDARD_TUNING)).toEqual([]);
  });

  it('explains a drop D change on the low string', () => {
    const instructions = tuningInstructions([38, 45, 50, 55, 59, 64]);
    expect(instructions).toEqual(['Cuerda 6 (Mi grave): bájala 2 semitonos (1 tono), de Mi a Re']);
    expect(instructions.some((i) => i.includes('Cuerda 6'))).toBe(true);
  });

  it('explains a half step down on every string', () => {
    const instructions = tuningInstructions([39, 44, 49, 54, 58, 63]);
    expect(instructions).toHaveLength(6);
    expect(instructions[0]).toBe('Cuerda 6 (Mi grave): bájala 1 semitono (medio tono), de Mi a Mib');
  });

  it('labels the capo', () => {
    expect(capoLabel(0)).toBe('Sin capo');
    expect(capoLabel(2)).toBe('Capo en el traste 2');
  });
});

describe('chord shapes follow the tuning', () => {
  it('drop D moves the G chord bass to fret 5 so it still sounds G', () => {
    const tex = cifraToAlphaTex(parseCifra('Afinação: Drop D\n\nG  D', { title: 'T' }));
    const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex);
    const beat = score.tracks[0].staves[0].bars[0].voices[0].beats[0];
    const pcs = new Set(beat.notes.map((n) => n.realValue % 12));
    expect([...pcs].sort((a, b) => a - b)).toEqual([2, 7, 11]);
    expect(Math.min(...beat.notes.map((n) => n.realValue))).toBe(43); // G2
  });
});

describe('lyricsForChords', () => {
  it('cuts the lyric line at the chord columns, at word starts', () => {
    const chords = 'C          G            Am';
    const lyric = 'Hoy te quiero decir que te amo tanto';
    expect(lyricsForChords(chords, 3, lyric)).toEqual(['Hoy te', 'quiero decir que', 'te amo tanto']);
  });

  it('gives the whole line to the first chord when columns do not match', () => {
    expect(lyricsForChords('C G', 3, ' la  la ')).toEqual(['la la', '', '']);
  });

  it('is empty without a lyric line', () => {
    expect(lyricsForChords('C G', 2, null)).toEqual(['', '']);
  });

  it('ends up as beat text in the generated tab', () => {
    const parsed = parseCifra('[Intro]\nC          G\nHoy te quiero decir\n', { title: 'T', artist: 'A' });
    const tex = cifraToAlphaTex(parsed);
    expect(tex.startsWith(CIFRA_TEX_MARK)).toBe(true);
    const texts = allBeats(parse(tex)).map((b) => b.text).filter(Boolean);
    expect(texts).toEqual(['Hoy te', 'quiero decir']);
  });
});

describe('strum pattern', () => {
  it("writes Fuego's own rhythm (D-DU-UDU) as full 4/4 bars", () => {
    const score = parse(cifraToAlphaTex(parseBuiltin('Fuego'), { strum: 'D-DU-UDU' }));
    const beats = score.tracks[0].staves[0].bars[0].voices[0].beats;
    expect(beats.map((b) => b.absolutePlaybackStart / 480)).toEqual([0, 2, 3, 5, 6, 7]);
    expect(beats.reduce((n, b) => n + b.playbackDuration, 0)).toBe(4 * 960);
  });
});
