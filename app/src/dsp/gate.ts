import { quantile } from './stats';
import type { Settings } from '../settings';

/** Lowest RMS the automatic gate will ever use. */
export const MIN_AUTO_GATE = 0.001;
/** Automatic gate = noise floor x this factor. */
export const AUTO_GATE_FACTOR = 2.5;
/**
 * Highest automatic gate from the running floor. While the player strums without pauses the
 * "quietest" recent sound is the ringing guitar, not the room: without this cap the gate
 * climbs above the playing level and everything is rejected as "level too low".
 */
export const MAX_RUNNING_GATE = 0.01;
/** Quantile of recent frame RMS taken as the running noise floor. */
export const FLOOR_QUANTILE = 0.1;

export function autoGate(floor: number): number {
  return Math.max(MIN_AUTO_GATE, floor * AUTO_GATE_FACTOR);
}

/**
 * Gate (RMS threshold) for the next frame.
 * Manual mode uses the user's value. Auto mode uses the noise floor measured in the
 * Diagnóstico silence step when it was saved, otherwise the running estimate.
 */
export function resolveGate(
  settings: Pick<Settings, 'gateMode' | 'rmsThreshold'>,
  persistedFloor: number | null,
  runningFloor: number | null,
): number {
  if (settings.gateMode === 'manual') return settings.rmsThreshold;
  if (persistedFloor !== null) return autoGate(persistedFloor);
  return runningFloor === null ? MIN_AUTO_GATE : Math.min(MAX_RUNNING_GATE, autoGate(runningFloor));
}

/** Fixed-length history of frame RMS values for the running noise floor. */
export class RunningFloor {
  private readonly values: Float64Array;
  private next = 0;
  private count = 0;

  constructor(capacity: number) {
    this.values = new Float64Array(Math.max(1, capacity));
  }

  push(rms: number): void {
    this.values[this.next] = rms;
    this.next = (this.next + 1) % this.values.length;
    if (this.count < this.values.length) this.count++;
  }

  /** Quantile of the stored values, or null when empty. */
  quantile(q: number = FLOOR_QUANTILE): number | null {
    if (this.count === 0) return null;
    return quantile(Array.from(this.values.subarray(0, this.count)), q);
  }
}
