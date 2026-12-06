import { describe, expect, it } from 'vitest';
import { techniqueMatches } from '../src/dsp/technique';

describe('techniqueMatches', () => {
  it('hammer and pull are interchangeable, slide and bend too', () => {
    expect(techniqueMatches('hammer', 'pull')).toBe(true);
    expect(techniqueMatches('pull', 'hammer')).toBe(true);
    expect(techniqueMatches('slide', 'bend')).toBe(true);
    expect(techniqueMatches('bend', 'slide')).toBe(true);
  });
  it('different families never match', () => {
    expect(techniqueMatches('vibrato', 'bend')).toBe(false);
    expect(techniqueMatches('hammer', 'slide')).toBe(false);
    expect(techniqueMatches('vibrato', 'vibrato')).toBe(true);
  });
});
