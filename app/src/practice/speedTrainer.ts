import type { ScoreBreakdown } from '../core/contracts';
import { t } from '../i18n';

export interface SpeedTrainerOptions {
  /** Speed (percent of song tempo) where the exercise starts. Default 60. */
  startPct?: number;
  /** Speed where the exercise ends. Default 100. */
  targetPct?: number;
  /** Size of each speed step, in percentage points. Default 5. */
  stepPct?: number;
  /** Minimum notes percentage to pass an attempt. Default 95. */
  passNotesPct?: number;
  /** Minimum timing percentage to pass an attempt (ignored when timing is not measured). Default 70. */
  passTimingPct?: number;
  /** Consecutive failed attempts before stepping one step down. Default 3. */
  failsToStepDown?: number;
}

export interface SpeedHistoryEntry {
  /** Speed (fraction, 0..1.5) at which the attempt was played. */
  speed: number;
  passed: boolean;
}

export interface SpeedReport {
  passed: boolean;
  /** Speed (fraction) after applying the report. */
  newSpeed: number;
  /** True when an attempt passes while the speed is already at the target. */
  finished: boolean;
  /** User-visible message in Spanish. */
  message: string;
}

const MAX_SPEED_PCT = 150;

/**
 * State machine for the "speed trainer": the player plays a passage at a fraction of the
 * song tempo, and the speed moves up after a passing attempt and down after repeated failures.
 */
export class SpeedTrainer {
  readonly startPct: number;
  readonly targetPct: number;
  readonly stepPct: number;
  readonly passNotesPct: number;
  readonly passTimingPct: number;
  readonly failsToStepDown: number;

  private pct: number;
  private consecutiveFails = 0;
  private done = false;
  readonly history: SpeedHistoryEntry[] = [];

  constructor(options: SpeedTrainerOptions = {}) {
    this.startPct = clampPct(options.startPct ?? 60);
    this.targetPct = Math.max(this.startPct, clampPct(options.targetPct ?? 100));
    this.stepPct = Math.max(1, options.stepPct ?? 5);
    this.passNotesPct = options.passNotesPct ?? 95;
    this.passTimingPct = options.passTimingPct ?? 70;
    this.failsToStepDown = Math.max(1, Math.floor(options.failsToStepDown ?? 3));
    this.pct = this.startPct;
  }

  /** Current speed as a fraction of the song tempo (1 = 100 %). */
  get speed(): number {
    return this.pct / 100;
  }

  /** True once an attempt has passed at the target speed. */
  get finished(): boolean {
    return this.done;
  }

  /** Applies the result of one attempt and returns what the UI should show. */
  report(score: ScoreBreakdown): SpeedReport {
    const passed =
      score.notesPct >= this.passNotesPct &&
      (score.timingPct === null || score.timingPct >= this.passTimingPct);
    const playedPct = this.pct;
    this.history.push({ speed: playedPct / 100, passed });

    if (passed) {
      this.consecutiveFails = 0;
      if (playedPct >= this.targetPct) {
        this.done = true;
        return {
          passed,
          newSpeed: this.speed,
          finished: true,
          message: t('¡Objetivo cumplido al {pct} %!', { pct: this.targetPct }),
        };
      }
      this.pct = Math.min(this.targetPct, playedPct + this.stepPct);
      return {
        passed,
        newSpeed: this.speed,
        finished: false,
        message: t('¡Limpio! Subo a {pct} %', { pct: this.pct }),
      };
    }

    this.consecutiveFails++;
    if (this.consecutiveFails >= this.failsToStepDown && playedPct > this.startPct) {
      this.consecutiveFails = 0;
      this.pct = Math.max(this.startPct, playedPct - this.stepPct);
      return {
        passed,
        newSpeed: this.speed,
        finished: false,
        message: t('Bajo a {pct} % para consolidar', { pct: this.pct }),
      };
    }
    return {
      passed,
      newSpeed: this.speed,
      finished: false,
      message: t('Casi: repite a {pct} %', { pct: playedPct }),
    };
  }
}

function clampPct(value: number): number {
  return Math.min(MAX_SPEED_PCT, Math.max(1, Math.round(value)));
}
