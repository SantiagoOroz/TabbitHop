import { describe, expect, it } from 'vitest';
import { MAX_RUNNING_GATE, resolveGate, RunningFloor } from '../src/dsp/gate';

describe('automatic gate', () => {
  it('does not climb while the player strums without pauses', () => {
    const floor = new RunningFloor(234);
    // Real take (phone, 2026-12-16): the sound never goes below 0.07 between strums.
    for (let i = 0; i < 234; i++) floor.push(0.07 + 0.3 * Math.exp(-(i % 12) / 3));
    expect(resolveGate({ gateMode: 'auto', rmsThreshold: 0.01 }, null, floor.quantile())).toBe(MAX_RUNNING_GATE);
  });
});
