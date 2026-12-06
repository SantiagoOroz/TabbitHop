import { PitchDetector } from 'pitchy';

export interface PitchReading {
  /** Fundamental frequency in Hz. */
  freq: number;
  /** Clarity (0..1) reported by McLeod's method. */
  clarity: number;
  /** RMS of the analysis window. */
  rms: number;
}

/**
 * Why a window has no reading: 'ok' (valid), 'quiet' (below the RMS gate),
 * 'unclear' (no pitch or clarity below threshold), 'range' (outside min/max frequency).
 */
export type PitchReason = 'ok' | 'quiet' | 'unclear' | 'range';

export interface PitchAnalysis {
  /** Valid reading, or null when `reason !== 'ok'`. */
  reading: PitchReading | null;
  /** Detector output before any gating (freq 0 when pitchy found nothing). */
  raw: { freq: number; clarity: number; rms: number };
  reason: PitchReason;
}

/** A pitch analysis tied to the AudioContext time of the newest sample analysed. */
export interface PitchEvent {
  time: number;
  /** Same as analysis.reading (kept for the note and chord tests). */
  reading: PitchReading | null;
  analysis: PitchAnalysis;
  /** RMS gate in effect for this frame. */
  gate: number;
}

export const PITCH_INPUT_LENGTH = 4096;

export interface PitchTrackerOptions {
  rmsThreshold: number;
  clarityThreshold: number;
  minFreq: number;
  maxFreq: number;
  /** Analysis window in samples. 4096 for live use; shorter for fast pitch contours. */
  windowSize: number;
}

const DEFAULTS: PitchTrackerOptions = {
  rmsThreshold: 0.01,
  clarityThreshold: 0.9,
  minFreq: 60,
  maxFreq: 1500,
  windowSize: PITCH_INPUT_LENGTH,
};

/** Wraps pitchy's PitchDetector for fixed 4096-sample windows. */
export class PitchTracker {
  // pitchy keeps its own clarity threshold (MPM peak picking). We gate clarity here instead.
  private readonly detector: PitchDetector<Float32Array>;
  private readonly input: Float32Array;
  private readonly windowSize: number;
  readonly sampleRate: number;
  rmsThreshold: number;
  clarityThreshold: number;
  minFreq: number;
  maxFreq: number;

  constructor(sampleRate: number, options: Partial<PitchTrackerOptions> = {}) {
    const o = { ...DEFAULTS, ...options };
    this.windowSize = o.windowSize;
    this.detector = PitchDetector.forFloat32Array(o.windowSize);
    this.input = new Float32Array(o.windowSize);
    this.sampleRate = sampleRate;
    this.rmsThreshold = o.rmsThreshold;
    this.clarityThreshold = o.clarityThreshold;
    this.minFreq = o.minFreq;
    this.maxFreq = o.maxFreq;
  }

  /**
   * Analyses the last `windowSize` samples of `samples` and says why there is no
   * reading when there is none.
   */
  analyze(samples: ArrayLike<number>): PitchAnalysis {
    const n = this.windowSize;
    const len = Math.min(samples.length, n);
    const offsetIn = samples.length - len; // take the newest samples
    const offsetOut = n - len; // zero-pad at the start if short
    this.input.fill(0);
    let sumSq = 0;
    for (let i = 0; i < len; i++) {
      const x = samples[offsetIn + i];
      this.input[offsetOut + i] = x;
      sumSq += x * x;
    }
    const rms = Math.sqrt(sumSq / n);

    const [freqRaw, clarityRaw] = this.detector.findPitch(this.input, this.sampleRate);
    const freq = Number.isFinite(freqRaw) && freqRaw > 0 ? freqRaw : 0;
    const clarity = Number.isFinite(clarityRaw) ? clarityRaw : 0;
    const raw = { freq, clarity, rms };

    if (rms < this.rmsThreshold) return { reading: null, raw, reason: 'quiet' };
    if (freq === 0 || clarity < this.clarityThreshold) return { reading: null, raw, reason: 'unclear' };
    if (freq < this.minFreq || freq > this.maxFreq) return { reading: null, raw, reason: 'range' };
    return { reading: { freq, clarity, rms }, raw, reason: 'ok' };
  }

  /** Thin wrapper: the reading, or null when the window is not usable. */
  detect(samples: ArrayLike<number>): PitchReading | null {
    return this.analyze(samples).reading;
  }
}
