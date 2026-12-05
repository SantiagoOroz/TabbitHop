/**
 * Pure diagnostic metrics for the "Diagnóstico" tab. Shared by the UI and the tests so
 * both compute exactly the same numbers.
 */
import { getSpectrumAnalyzer } from './fft';
import { median } from './stats';
import type { PitchReason } from './pitch';
import { t } from '../i18n';

export const SILENCE_S = 3;
export const GUITAR_S = 4;
/** Sustain ends when the filtered RMS has fallen this many dB below the peak. */
export const SUSTAIN_DROP_DB = 20;
/** Window after the peak used for the "pitched %" metric. */
export const PITCHED_WINDOW_S = 1.5;

export const SNR_BAD_DB = 12;
export const SNR_WARN_DB = 25;
export const SUSTAIN_MIN_S = 0.4;
export const PITCHED_MIN_FRAC = 0.5;
/** Hum must be this many dB above the 30-45 Hz baseline to count. */
export const HUM_MIN_DB = 10;

export function dbfs(linear: number): number {
  return 20 * Math.log10(Math.max(linear, 1e-9));
}

export function snrDb(peak: number, floor: number): number {
  return 20 * Math.log10(Math.max(peak, 1e-9) / Math.max(floor, 1e-9));
}

/** Short Spanish label of a reading status (used in the diagnostic table). */
export function reasonLabel(reason: PitchReason): string {
  switch (reason) {
    case 'ok':
      return 'OK';
    case 'quiet':
      return t('muy bajo');
    case 'unclear':
      return t('poco clara');
    case 'range':
      return t('fuera de rango');
  }
}

export interface GuitarMeasure {
  /** Index of the loudest frame. */
  peakIndex: number;
  peakRms: number;
  floor: number;
  snrDb: number;
  /** Seconds from the peak until the filtered RMS is SUSTAIN_DROP_DB below it. */
  sustainS: number;
  /** Fraction (0..1) of frames in the PITCHED_WINDOW_S after the peak with a valid pitch. */
  pitchedPct: number;
}

/**
 * Measures one plucked note from per-frame filtered RMS values and reasons.
 * `hopS` is the time between frames. Returns null for an empty series.
 */
export function measureGuitar(
  rms: readonly number[],
  reasons: readonly PitchReason[],
  hopS: number,
  floor: number,
): GuitarMeasure | null {
  if (rms.length === 0) return null;
  let peakIndex = 0;
  for (let i = 1; i < rms.length; i++) if (rms[i] > rms[peakIndex]) peakIndex = i;
  const peakRms = rms[peakIndex];

  const dropTo = peakRms * 10 ** (-SUSTAIN_DROP_DB / 20);
  let fall = -1;
  for (let j = peakIndex + 1; j < rms.length; j++) {
    if (rms[j] <= dropTo) {
      fall = j;
      break;
    }
  }
  // If the sound never falls inside the series this is only a lower bound.
  const sustainS = fall < 0 ? (rms.length - peakIndex) * hopS : (fall - peakIndex) * hopS;

  const winFrames = Math.max(1, Math.round(PITCHED_WINDOW_S / hopS));
  const end = Math.min(rms.length, peakIndex + winFrames);
  let ok = 0;
  let n = 0;
  for (let j = peakIndex; j < end; j++) {
    n++;
    if (reasons[j] === 'ok') ok++;
  }

  return {
    peakIndex,
    peakRms,
    floor,
    snrDb: snrDb(peakRms, floor),
    sustainS,
    pitchedPct: n === 0 ? 0 : ok / n,
  };
}

export type Verdict = 'bad' | 'warn' | 'good';

export interface VerdictResult {
  level: Verdict;
  /** One-line Spanish summary. */
  title: string;
  /** Extra Spanish notes explaining the numbers. */
  notes: string[];
}

export function verdictOf(m: Pick<GuitarMeasure, 'snrDb' | 'sustainS' | 'pitchedPct'>): VerdictResult {
  if (m.snrDb < SNR_BAD_DB) {
    return { level: 'bad', title: t('La guitarra casi no se oye'), notes: [] };
  }
  if (m.sustainS < SUSTAIN_MIN_S) {
    return {
      level: 'bad',
      title: t('El sonido se corta enseguida: Windows está aplicando supresión de ruido / mejoras de audio'),
      notes: [],
    };
  }
  const notes: string[] = [];
  if (m.snrDb < SNR_WARN_DB) notes.push(t('Señal débil frente al silencio ({db} dB).', { db: m.snrDb.toFixed(1) }));
  if (m.pitchedPct < PITCHED_MIN_FRAC) {
    notes.push(t('Solo {pct} % de las lecturas tras el golpe tienen altura clara.', { pct: Math.round(m.pitchedPct * 100) }));
  }
  if (notes.length > 0) {
    return { level: 'warn', title: t('Se oye, pero con poca claridad'), notes };
  }
  return { level: 'good', title: t('La guitarra se oye bien'), notes: [] };
}

/** Spanish advice shown when the verdict is not green. */
export const DIAGNOSTIC_HINTS: readonly string[] = [
  t('Windows: Configuración → Sistema → Sonido → (tu micrófono) → Propiedades → desactiva "Mejoras de audio" o los efectos. También en Panel de control de sonido → Grabar → Propiedades → Mejoras / Avanzado.'),
  t('Pon el micrófono a 20–30 cm de la boca de la guitarra.'),
  t('Usa el celular como micrófono (AudioRelay). En las pruebas fue el que mejor funcionó.'),
  t('Sube el volumen de entrada del micrófono en Windows.'),
];

export interface HumDetection {
  humHz: 50 | 60 | null;
  /** Peak level of the 48-52 Hz band above the 30-45 Hz baseline (dB). */
  db50: number;
  /** Peak level of the 58-62 Hz band above the 30-45 Hz baseline (dB). */
  db60: number;
}

/**
 * Looks for mains hum in a silence recording: average power spectrum (16384-point Hann
 * windows, 50 % overlap), peak bin in 48-52 Hz and 58-62 Hz compared with the mean power
 * of 30-45 Hz.
 */
export function detectHum(samples: Float32Array, sampleRate: number): HumDetection {
  const N = 16384;
  const hop = N / 2;
  const analyzer = getSpectrumAnalyzer(N);
  const bins = N / 2 + 1;
  const acc = new Float64Array(bins);
  let count = 0;
  for (let start = 0; start + N <= samples.length; start += hop) {
    const mags = analyzer.magnitudes(samples.subarray(start, start + N));
    for (let k = 0; k < bins; k++) acc[k] += mags[k] * mags[k];
    count++;
  }
  if (count === 0) {
    const mags = analyzer.magnitudes(samples);
    for (let k = 0; k < bins; k++) acc[k] = mags[k] * mags[k];
    count = 1;
  }
  const binHz = sampleRate / N;
  const bandPeakDb = (lo: number, hi: number): number => {
    let peak = 0;
    for (let k = 0; k < bins; k++) {
      const f = k * binHz;
      if (f >= lo && f <= hi) peak = Math.max(peak, acc[k] / count);
    }
    return 10 * Math.log10(Math.max(peak, 1e-20));
  };
  let base = 0;
  let nb = 0;
  for (let k = 0; k < bins; k++) {
    const f = k * binHz;
    if (f >= 30 && f <= 45) {
      base += acc[k] / count;
      nb++;
    }
  }
  const baseDb = 10 * Math.log10(Math.max(base / Math.max(nb, 1), 1e-20));
  const db50 = bandPeakDb(48, 52) - baseDb;
  const db60 = bandPeakDb(58, 62) - baseDb;
  let humHz: 50 | 60 | null = null;
  if (Math.max(db50, db60) >= HUM_MIN_DB) humHz = db50 >= db60 ? 50 : 60;
  return { humHz, db50, db60 };
}

/** Median of per-frame RMS values (0 for an empty series). */
export function silenceFloor(rms: readonly number[]): number {
  return rms.length === 0 ? 0 : median(rms);
}
