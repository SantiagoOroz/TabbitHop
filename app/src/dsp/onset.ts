import { getSpectrumAnalyzer, type SpectrumAnalyzer } from './fft';
import { median } from './stats';

export interface OnsetOptions {
  sampleRate: number;
  /** FFT window length (power of two). */
  windowSize: number;
  /** Samples between consecutive analysis frames. */
  hopSize: number;
  /** Threshold multiplier applied to the median of recent flux values. */
  k: number;
  /** Absolute threshold added to the adaptive term. */
  delta: number;
  /** Minimum time between two reported onsets, in ms. */
  minIntervalMs: number;
  /** Number of recent flux values used for the median. */
  historyLength: number;
  /** Log-compression factor: L = log(1 + compression * magnitude). */
  compression: number;
  /**
   * Number of previous frames a bin is compared against (SuperFlux-style: the reference is
   * the per-bin maximum over these frames). Stops interference ripples between harmonics,
   * which otherwise look like onsets on sustained or decaying notes.
   */
  lagFrames: number;
  /**
   * Flux must also reach this fraction of the strongest recent flux (which fades with
   * `peakHalfLifeMs`). Without it a ringing chord fires "ghost" onsets between real strums.
   */
  peakRatio: number;
  peakHalfLifeMs: number;
  /**
   * Share of the flux that must lie above ATTACK_HZ. A pick or a finger hitting the strings
   * makes a click with high frequencies; the beating of a ringing chord has almost none
   * (real takes: ~0.9 against 0.01), and it would otherwise count as strums nobody played.
   */
  minHighShare: number;
  /**
   * Above this share of energy in the click tones, the sound is the metronome alone
   * (phone takes: clicks 0.43-0.56, strums up to 0.33). 1 turns the check off.
   */
  maxClickShare: number;
}

const ATTACK_HZ = 1500;
/**
 * Bands [Hz] where the synthesizer's metronome click sounds (two narrow tones, 3.2 and 8 kHz).
 * When the phone's own speaker plays it, about half of the energy above ATTACK_HZ is in them; a strum
 * (alone or together with the click) fills the rest of the spectrum too.
 */
const CLICK_BANDS: readonly (readonly [number, number])[] = [
  [2700, 3700],
  [7400, 8700],
];

export const DEFAULT_ONSET_OPTIONS: Omit<OnsetOptions, 'sampleRate'> = {
  windowSize: 512,
  hopSize: 128,
  k: 1.5,
  delta: 0.5,
  minIntervalMs: 60,
  historyLength: 10,
  compression: 100,
  lagFrames: 4,
  peakRatio: 0.2,
  peakHalfLifeMs: 700,
  minHighShare: 0.15,
  maxClickShare: 0.42,
};

interface PendingFlux {
  flux: number;
  /** Part of the flux above ATTACK_HZ. */
  high: number;
  /** Share of the energy above ATTACK_HZ inside CLICK_BANDS (0..1). */
  clickShare: number;
  time: number;
  threshold: number;
}

/**
 * Spectral-flux onset detector. Feed it consecutive sample chunks with the
 * AudioContext time of their first sample; it returns onset times on the same clock.
 *
 * Flux = sum over bins of the positive change in log-compressed magnitude.
 * An onset is a local maximum of flux that exceeds an adaptive threshold
 * (k * median(recent flux) + delta). Because a local maximum needs one more frame to
 * be confirmed, onsets are reported one hop late, but timestamped at their own frame.
 */
export class OnsetDetector {
  readonly options: OnsetOptions;
  private readonly analyzer: SpectrumAnalyzer;
  private readonly ring: Float32Array;
  private readonly window: Float32Array;
  private readonly logCur: Float32Array;
  /** 1 for the bins inside CLICK_BANDS. */
  private readonly clickBin: Uint8Array;
  /** Ring of the log spectra of the last `lagFrames` frames. */
  private readonly past: Float32Array[];
  private pastIdx = 0;
  private pastCount = 0;
  private writeIdx = 0;
  private filled = 0;
  private sinceHop = 0;
  private readonly history: number[] = [];
  private older: PendingFlux | null = null; // frame two steps back
  private previous: PendingFlux | null = null; // frame one step back (candidate)
  private lastOnset = -Infinity;
  /** Fading maximum of the flux. */
  private peak = 0;
  private readonly peakDecay: number;

  constructor(options: Partial<OnsetOptions> & { sampleRate: number }) {
    this.options = { ...DEFAULT_ONSET_OPTIONS, ...options };
    const n = this.options.windowSize;
    this.analyzer = getSpectrumAnalyzer(n);
    this.ring = new Float32Array(n);
    this.window = new Float32Array(n);
    this.logCur = new Float32Array(n / 2 + 1);
    this.clickBin = Uint8Array.from({ length: n / 2 + 1 }, (_, k) => {
      const hz = (k * this.options.sampleRate) / n;
      return CLICK_BANDS.some(([lo, hi]) => hz >= lo && hz <= hi) ? 1 : 0;
    });
    this.peakDecay = 0.5 ** ((this.options.hopSize / this.options.sampleRate) * (1000 / this.options.peakHalfLifeMs));
    this.past = Array.from({ length: this.options.lagFrames }, () => new Float32Array(n / 2 + 1));
  }

  /**
   * @param chunk consecutive samples
   * @param chunkStart AudioContext time (s) of chunk[0]
   * @returns onset times (s, AudioContext clock) confirmed while processing this chunk
   */
  process(chunk: ArrayLike<number>, chunkStart: number): number[] {
    const out: number[] = [];
    const { sampleRate, windowSize: n, hopSize: hop } = this.options;
    for (let i = 0; i < chunk.length; i++) {
      this.ring[this.writeIdx] = chunk[i];
      this.writeIdx = (this.writeIdx + 1) % n;
      if (this.filled < n) this.filled++;
      this.sinceHop++;
      if (this.filled === n && this.sinceHop >= hop) {
        this.sinceHop = 0;
        // time of the first sample of the newest hop
        const hopStart = chunkStart + (i - (hop - 1)) / sampleRate;
        const onset = this.step(hopStart);
        if (onset !== null) out.push(onset);
      }
    }
    return out;
  }

  /** Called once per hop with the window ending at the newest sample. */
  private step(hopStart: number): number | null {
    const n = this.options.windowSize;
    for (let j = 0; j < n; j++) this.window[j] = this.ring[(this.writeIdx + j) % n];
    const mags = this.analyzer.magnitudes(this.window);
    const { compression } = this.options;
    const hadPast = this.pastCount > 0;

    let flux = 0;
    let high = 0;
    let highPower = 0;
    let clickPower = 0;
    const highBin = (ATTACK_HZ * n) / this.options.sampleRate;
    for (let k = 0; k < mags.length; k++) {
      const l = Math.log1p(compression * mags[k]);
      this.logCur[k] = l;
      if (k > highBin) {
        highPower += mags[k] * mags[k];
        if (this.clickBin[k]) clickPower += mags[k] * mags[k];
      }
      if (hadPast) {
        let ref = -Infinity;
        for (let j = 0; j < this.pastCount; j++) {
          const v = this.past[j][k];
          if (v > ref) ref = v;
        }
        const d = l - ref;
        if (d > 0) {
          flux += d;
          if (k > highBin) high += d;
        }
      }
    }
    this.past[this.pastIdx].set(this.logCur);
    this.pastIdx = (this.pastIdx + 1) % this.past.length;
    if (this.pastCount < this.past.length) this.pastCount++;
    if (!hadPast) return null;

    const current: PendingFlux = { flux, high, clickShare: highPower > 0 ? clickPower / highPower : 0, time: hopStart, threshold: Math.max(this.threshold(), this.peak * this.options.peakRatio) };
    this.peak = Math.max(this.peak * this.peakDecay, flux);
    let onset: number | null = null;
    const prev = this.previous;
    if (
      prev !== null &&
      prev.flux > prev.threshold &&
      prev.high >= prev.flux * this.options.minHighShare &&
      (prev.clickShare + current.clickShare) / 2 < this.options.maxClickShare &&
      prev.flux >= (this.older?.flux ?? -Infinity) &&
      prev.flux >= current.flux &&
      prev.time - this.lastOnset >= this.options.minIntervalMs / 1000
    ) {
      onset = prev.time;
      this.lastOnset = prev.time;
    }

    this.older = prev;
    this.previous = current;
    this.history.push(flux);
    if (this.history.length > this.options.historyLength) this.history.shift();
    return onset;
  }

  private threshold(): number {
    const { k, delta } = this.options;
    const med = this.history.length ? median(this.history) : 0;
    return k * med + delta;
  }
}
