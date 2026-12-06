/**
 * Not a real test: dumps the pitch contour and the techniques found in a stretch of a recording
 * as JS for the demo video (hackaton/video/src/mg.html). Runs only with
 *   MOVES_IN=<wav 44.1k mono> MOVES_OUT=<file.js> MOVES_FROM=13.9 MOVES_TO=15.5 [MOVES_VAR=MOVES] npx vitest run tests/dumpMoves.test.ts
 */
import { it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseWav16 } from './wav';
import { detectTechniques, findAttacks, trackPitchContour } from '../src/dsp/technique';

const IN = process.env.MOVES_IN;
const OUT = process.env.MOVES_OUT;

it.skipIf(!IN || !OUT)('dump moves data', () => {
  const from = Number(process.env.MOVES_FROM ?? 0);
  const to = Number(process.env.MOVES_TO ?? 10);
  const { samples, sampleRate } = parseWav16(readFileSync(IN!));
  const seg = samples.subarray(Math.max(0, Math.round((from - 1) * sampleRate)), Math.round((to + 1) * sampleRate));
  const off = Math.max(0, from - 1);
  const shift = (t: number): number => +(t + off).toFixed(3);
  const frames = trackPitchContour(seg, sampleRate).map((f) => ({ t: shift(f.t), midi: f.midi }));
  const attacks = findAttacks(seg, sampleRate).map(shift);
  const events = detectTechniques(frames.map((f) => ({ t: f.t - off, midi: f.midi })), attacks.map((a) => a - off)).map((e) => ({ ...e, start: shift(e.start), end: shift(e.end) }));
  const pick = <T extends { t: number }>(a: T[]): T[] => a.filter((x) => x.t >= from && x.t <= to);
  const data = {
    from,
    to,
    frames: pick(frames).map((f) => [f.t, f.midi === null ? null : +f.midi.toFixed(2)]),
    attacks: attacks.filter((a) => a >= from && a <= to),
    events: events.filter((e) => e.start >= from && e.start <= to),
  };
  writeFileSync(OUT!, `window.${process.env.MOVES_VAR ?? 'MOVES'}=${JSON.stringify(data)};\n`);
});
