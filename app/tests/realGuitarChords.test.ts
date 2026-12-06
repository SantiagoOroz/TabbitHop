import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { averageChroma, chromaFromSamples } from '../src/dsp/chroma';
import { ALL_CHORDS, cosineSimilarity, type ChordName } from '../src/music/chords';
import { verifyChord } from '../src/music/verify';
import { fixturePath, readWav16 } from './wav';

/**
 * Chord accuracy on REAL acoustic-guitar recordings (studio "guitar only" tracks, not a virtual mic).
 * Ground truth is an independent chord scan (scipy + 24 triad templates, no app code): see
 * hackaton/video/src/analysis/ground_truth.py, which also writes the fixtures next to this test.
 * The recordings are not in the repo (copyright), so the test skips when they are missing.
 *
 * Two paths of the app are scored on the same chord strums, exactly like the live app reads them
 * (chroma frames 150-400 ms after the onset, averaged):
 *  - Wait / Play mode: the expected chord is accepted when cosine(chroma, expected pitch classes) >= 0.8 (LiveMatcher default),
 *    and a wrong chord should be rejected.
 *  - Chord test: verifyChord ranks the 8 open-chord templates; we count top-1 and "accepted" for open chords.
 */
const DIR = 'real-chords';
const HAS = existsSync(fixturePath(`${DIR}/chords.json`));
const FRAME = 4096;
const HOP = 1024;
const THRESHOLD = 0.8;
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Pitch classes of a major / minor triad name such as "C#" or "A#m". */
function triad(name: string): number[] {
  const minor = name.endsWith('m');
  const root = NOTE.indexOf(minor ? name.slice(0, -1) : name);
  return [root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12];
}

function template(pcs: number[]): Float64Array {
  const t = new Float64Array(12);
  for (const pc of pcs) t[pc] = 1;
  return t;
}

interface Seg { onset: number; end: number; chord: string; pcs?: number[] }
interface Truth { [name: string]: { sampleRate: number; segments: Seg[] } }

describe.skipIf(!HAS)('chords on real guitar recordings', () => {
  it('scores the live matcher threshold and the chord test on real strums', () => {
    const truth = JSON.parse(readFileSync(fixturePath(`${DIR}/chords.json`), 'utf8')) as Truth;
    const out: Record<string, unknown> = {};
    const all = { hit: 0, n: 0, rejected: 0, wrongN: 0, openTop1: 0, openOk: 0, openN: 0 };

    for (const [name, info] of Object.entries(truth)) {
      const { samples, sampleRate } = readWav16(fixturePath(`${DIR}/${name}.wav`));
      const piece = [...new Set(info.segments.map((s) => s.chord))];
      // Chords that are not plain triads (7ths, sus) carry their own pitch classes in the ground truth.
      const pcsOf = (chord: string): number[] => info.segments.find((s) => s.chord === chord)?.pcs ?? triad(chord);
      const per = { segments: 0, hit: 0, rejected: 0, wrongTests: 0, openN: 0, openTop1: 0, openOk: 0, byChord: {} as Record<string, [number, number]> };
      for (const seg of info.segments) {
        const frames: Float64Array[] = [];
        for (let start = 0; start + FRAME <= samples.length; start += HOP) {
          const centre = (start + FRAME / 2) / sampleRate;
          if (centre >= seg.onset + 0.15 && centre <= seg.onset + 0.4) frames.push(chromaFromSamples(samples.subarray(start, start + FRAME), sampleRate));
        }
        if (frames.length === 0) continue;
        const chroma = averageChroma(frames);
        per.segments++;
        const hit = cosineSimilarity(chroma, template(pcsOf(seg.chord))) >= THRESHOLD;
        if (hit) per.hit++;
        per.byChord[seg.chord] = per.byChord[seg.chord] ?? [0, 0];
        per.byChord[seg.chord][1]++;
        if (hit) per.byChord[seg.chord][0]++;
        for (const other of piece) {
          if (other === seg.chord) continue;
          per.wrongTests++;
          if (cosineSimilarity(chroma, template(pcsOf(other))) < THRESHOLD) per.rejected++;
        }
        if ((ALL_CHORDS as readonly string[]).includes(seg.chord)) {
          const v = verifyChord(seg.chord as ChordName, frames);
          per.openN++;
          if (v.rank === 1) per.openTop1++;
          if (v.ok) per.openOk++;
        }
      }
      out[name] = per;
      all.hit += per.hit; all.n += per.segments; all.rejected += per.rejected; all.wrongN += per.wrongTests;
      all.openTop1 += per.openTop1; all.openOk += per.openOk; all.openN += per.openN;
    }
    out.total = all;
    writeFileSync(fixturePath(`${DIR}/results.json`), JSON.stringify(out, null, 1));
    console.info(JSON.stringify(out, null, 1));
    expect(all.n).toBeGreaterThan(20);
  });
});
