import { describe, expect, it } from 'vitest';
import { detectTechniquesFromAudio, type AudioTechnique } from '../src/dsp/technique';
import { midiToFreq } from '../src/music/notes';

const SR = 44100;

/** A decaying harmonic note whose pitch follows `midiAt(t)`; phase stays continuous. */
function note(dur: number, midiAt: (t: number) => number, tau = 1.2): Float32Array {
  const n = Math.round(dur * SR);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * midiToFreq(midiAt(t))) / SR;
    const attack = Math.min(1, t / 0.004);
    let v = 0;
    for (let h = 1; h <= 5; h++) v += Math.sin(h * phase) / h;
    out[i] = 0.4 * attack * Math.exp(-t / tau) * v;
  }
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const silence = (s: number) => new Float32Array(Math.round(s * SR));
const kinds = (x: Float32Array): AudioTechnique[] => detectTechniquesFromAudio(x, SR).map((e) => e.technique);
const smooth = (x: number) => x * x * (3 - 2 * x);

describe('technique detection from audio (synthetic single notes)', () => {
  it('plain note: nothing', () => {
    expect(kinds(concat(silence(0.3), note(1.2, () => 52), silence(0.3)))).toEqual([]);
  });

  it('vibrato: 5.5 Hz, +-30 cents', () => {
    const x = concat(silence(0.3), note(1.6, (t) => 57 + (0.3 * Math.sin(2 * Math.PI * 5.5 * t)) * Math.min(1, t / 0.3), 2), silence(0.3));
    const ev = detectTechniquesFromAudio(x, SR);
    expect(ev.map((e) => e.technique)).toEqual(['vibrato']);
    expect(ev[0].rateHz).toBeGreaterThan(4.5);
    expect(ev[0].rateHz).toBeLessThan(6.5);
  });

  it('hammer-on: jump up 2 frets with no new attack', () => {
    const x = concat(silence(0.3), note(1.4, (t) => (t < 0.5 ? 52 : 54), 2), silence(0.3));
    expect(kinds(x)).toEqual(['hammer']);
  });

  it('pull-off: jump down 2 frets with no new attack', () => {
    const x = concat(silence(0.3), note(1.4, (t) => (t < 0.5 ? 55 : 52), 2), silence(0.3));
    expect(kinds(x)).toEqual(['pull']);
  });

  it('two separate attacks on different frets are NOT hammer or pull', () => {
    const x = concat(silence(0.3), note(0.7, () => 52), note(0.7, () => 54), silence(0.3));
    expect(kinds(x)).toEqual([]);
  });

  it('bend: glide up one tone in 250 ms', () => {
    const x = concat(silence(0.3), note(1.4, (t) => 57 + 2 * smooth(Math.min(1, Math.max(0, (t - 0.4) / 0.25))), 2), silence(0.3));
    expect(kinds(x)).toEqual(['bend']);
  });

  it('slide: glide up five frets in 250 ms', () => {
    const x = concat(silence(0.3), note(1.4, (t) => 52 + 5 * smooth(Math.min(1, Math.max(0, (t - 0.4) / 0.25))), 2), silence(0.3));
    expect(kinds(x)).toEqual(['slide']);
  });

  it('slide down is a slide, not a bend', () => {
    const x = concat(silence(0.3), note(1.4, (t) => 57 - 3 * smooth(Math.min(1, Math.max(0, (t - 0.4) / 0.25))), 2), silence(0.3));
    expect(kinds(x)).toEqual(['slide']);
  });
});

// Real recordings (mp3-onlyguitar) are personal and stay out of the public repo, and they
// need ffmpeg to decode: skip when either is missing.
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseWav16 } from './wav';

const MP3_DIR = fileURLToPath(new URL('../../mp3-onlyguitar/', import.meta.url));
const UTB = `${MP3_DIR}Under the bridge - Red Hot Chili Peppers - Acoustic Karaoke.mp3`;
const WONDER = `${MP3_DIR}Wonderwall - Oasis (Acoustic karaoke).mp3`;

function decode(path: string, seconds: number) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-t', String(seconds), '-i', path, '-ac', '1', '-ar', '44100', '-f', 'wav', '-acodec', 'pcm_s16le', '-'], {
    maxBuffer: 1 << 29,
  });
  return parseWav16(buf);
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!existsSync(UTB) || !hasFfmpeg())('technique detection on real recordings', () => {
  it('Under the Bridge intro: the same hammer-on (C#3 to D3) comes back every 7 s phrase', () => {
    const { samples, sampleRate } = decode(UTB, 30);
    const ev = detectTechniquesFromAudio(samples, sampleRate);
    const hammers = ev.filter((e) => e.technique === 'hammer' && e.fromMidi === 49 && e.toMidi === 50);
    const near = (t: number) => hammers.some((h) => Math.abs(h.start - t) < 0.4);
    expect(near(7.6)).toBe(true);
    expect(near(14.6)).toBe(true);
    expect(near(21.6)).toBe(true);
  }, 60000);

  it('Wonderwall (pure strumming): no single-note techniques invented', () => {
    if (!existsSync(WONDER)) return;
    const { samples, sampleRate } = decode(WONDER, 90);
    expect(detectTechniquesFromAudio(samples, sampleRate)).toEqual([]);
  }, 60000);
});
