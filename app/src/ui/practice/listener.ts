/**
 * Listening pipeline of the practice view: feeds the microphone (chroma, pitch, onsets) into one
 * or more LiveMatchers. Every mic time (AudioContext s) is converted to perf ms and the calibrated
 * latency is SUBTRACTED from all of them. A short history is kept so a matcher created a bit
 * after the sound started (e.g. at a loop wrap) can still receive the data from just before.
 */
import type { MicCapture } from '../../audio/mic';
import { ctxToPerfMs, micLatencyMs } from '../../core/clock';
import { chromaFromSamples } from '../../dsp/chroma';
import { detectTechniquesFromAudio, type TechniqueEvent } from '../../dsp/technique';
import type { LiveMatcher } from '../../practice/matcher';
import { getSettings } from '../../settings';
import { getLatencyMs, hasCalibratedLatency } from '../../storage';
import type { AppContext } from '../shared';

type Item =
  | { k: 'p'; t: number; r: { freq: number; clarity: number; rms: number } | null }
  | { k: 'o'; t: number }
  | { k: 'c'; t: number; c: Float64Array; level: number | undefined };

const HISTORY_MS = 1500;
/** Raw audio kept for technique detection (it needs a note's whole life, not 1.5 s). */
const AUDIO_HISTORY_MS = 5000;

export class MicListener {
  private mic: MicCapture | null = null;
  private unsubs: (() => void)[] = [];
  private readonly matchers = new Set<LiveMatcher>();
  private recent: Item[] = [];
  private audio: { t: number; samples: Float32Array }[] = [];
  private sampleRate = 44100;
  private starting: Promise<MicCapture | null> | null = null;

  constructor(private readonly app: AppContext) {}

  get active(): boolean {
    return this.mic !== null && this.unsubs.length > 0;
  }

  get stream(): MediaStream | null {
    return this.mic?.mediaStream ?? null;
  }

  /** Starts the microphone (if needed) and subscribes. Resolves with the mic, or null if unavailable. */
  start(): Promise<MicCapture | null> {
    if (this.active) return Promise.resolve(this.mic);
    this.starting ??= this.doStart().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async doStart(): Promise<MicCapture | null> {
    let mic: MicCapture | null = null;
    try {
      mic = await this.app.startMic();
    } catch {
      mic = null;
    }
    if (!mic) return null;
    this.mic = mic;
    const ctx = mic.context;
    this.sampleRate = mic.sampleRate;
    const toPerf = (t: number): number =>
      ctxToPerfMs(ctx, t) - micLatencyMs(ctx, hasCalibratedLatency() ? getLatencyMs() : null);
    /** Noise gate (RMS) of the pitch tracker: frame levels are relative to it. */
    let gate = 0;

    this.unsubs.push(
      mic.frames.on((frame) => {
        const t = toPerf(frame.time);
        const c = chromaFromSamples(frame.samples, mic.sampleRate, getSettings().a4);
        let sum = 0;
        for (const v of frame.samples) sum += v * v;
        const rms = Math.sqrt(sum / Math.max(1, frame.samples.length));
        this.push({ k: 'c', t, c, level: gate > 0 ? rms / gate : undefined });
      }),
      this.app.pitch.on((ev) => {
        gate = ev.gate;
        this.push({ k: 'p', t: toPerf(ev.time), r: ev.reading });
      }),
      mic.chunks.on((chunk) => {
        const t = toPerf(chunk.time);
        this.audio.push({ t, samples: Float32Array.from(chunk.samples) });
        const cutoff = t - AUDIO_HISTORY_MS;
        while (this.audio.length > 0 && this.audio[0].t < cutoff) this.audio.shift();
      }),
      mic.onsets.on((time) => {
        this.push({ k: 'o', t: toPerf(time) });
      }),
    );
    return mic;
  }

  stop(): void {
    for (const u of this.unsubs.splice(0)) u();
    this.matchers.clear();
    this.recent = [];
    this.audio = [];
    this.mic = null;
  }

  /** Techniques heard in the microphone audio between two perf times (ms). */
  hearTechniques(fromPerfMs: number, toPerfMs: number): TechniqueEvent[] {
    const sr = this.sampleRate;
    const chunks = this.audio.filter((c) => c.t + (c.samples.length / sr) * 1000 >= fromPerfMs && c.t <= toPerfMs);
    if (chunks.length < 4) return [];
    const total = chunks.reduce((n, c) => n + c.samples.length, 0);
    const buf = new Float32Array(total);
    let o = 0;
    for (const c of chunks) {
      buf.set(c.samples, o);
      o += c.samples.length;
    }
    const t0 = chunks[0].t;
    // Event times come back relative to the buffer start: put them on the perf clock.
    return detectTechniquesFromAudio(buf, sr).map((e) => ({ ...e, start: t0 + e.start * 1000, end: t0 + e.end * 1000 }));
  }

  /** Feeds `matcher` from now on, replaying the buffered data with time >= sincePerfMs. */
  register(matcher: LiveMatcher, sincePerfMs: number): void {
    for (const it of this.recent) {
      if (it.t < sincePerfMs) continue;
      this.feed(matcher, it);
    }
    this.matchers.add(matcher);
  }

  unregister(matcher: LiveMatcher): void {
    this.matchers.delete(matcher);
  }

  private push(it: Item): void {
    this.recent.push(it);
    this.trim(it.t);
    for (const m of this.matchers) this.feed(m, it);
  }

  private trim(nowT: number): void {
    const cutoff = nowT - HISTORY_MS;
    if (this.recent.length > 0 && this.recent[0].t < cutoff) {
      let i = 0;
      while (i < this.recent.length && this.recent[i].t < cutoff) i++;
      this.recent = this.recent.slice(i);
    }
  }

  private feed(m: LiveMatcher, it: Item): void {
    if (it.k === 'c') m.pushChroma(it.t, it.c, it.level);
    else if (it.k === 'p') m.pushPitch(it.t, it.r);
    else m.pushOnset(it.t);
  }
}
