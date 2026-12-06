/**
 * Picture-only badges for the guitar techniques on the ribbon (no words, so they read at a
 * glance and in any language). Every badge is a round pill with one drawing inside:
 *
 *   hammer-on  arrow DOWN onto a string        (the finger lands on the fret)
 *   pull-off   arrow UP away from a string     (the finger lifts off)
 *   slide      arrow along a diagonal          (up or down the neck)
 *   bend       curved arrow that turns upward  (push the string)
 *   vibrato    a wave                          (shake the note)
 *
 * Glyphs live in a -1..1 box and are scaled by `u`; strokes keep their pixel width.
 */
import type { Technique } from '../../core/contracts';

/** Techniques that get a badge (the ones TabbitHop can also hear). */
export const BADGE_TECHNIQUES: readonly Technique[] = ['hammer', 'pull', 'slide', 'bend', 'vibrato'];

/** Filled arrow head with its tip at (x, y), pointing along `angleDeg` (0 = right, -90 = up). */
function head(x: number, y: number, angleDeg: number): string {
  const a = (angleDeg * Math.PI) / 180;
  const p = (da: number, len: number): string => `${(x - Math.cos(a + da) * len).toFixed(3)},${(y - Math.sin(a + da) * len).toFixed(3)}`;
  return `<polygon class="gf" points="${x.toFixed(3)},${y.toFixed(3)} ${p(0.6, 0.8)} ${p(-0.6, 0.8)}"/>`;
}

function glyph(tech: Technique, slideDir: 1 | -1): string {
  const line = (d: string): string => `<path class="gl" vector-effect="non-scaling-stroke" d="${d}"/>`;
  switch (tech) {
    case 'hammer':
      return `${line('M0,-0.95 L0,0.0')}${head(0, 0.5, 90)}${line('M-0.8,0.9 L0.8,0.9')}`;
    case 'pull':
      return `${line('M0,0.4 L0,0.0')}${head(0, -0.95, -90)}${line('M-0.8,0.85 L0.8,0.85')}`;
    case 'slide':
      return slideDir === 1
        ? `${line('M-0.8,0.7 L0.4,-0.4')}${head(0.85, -0.8, -42)}`
        : `${line('M-0.8,-0.7 L0.4,0.4')}${head(0.85, 0.8, 42)}`;
    case 'bend':
      return `${line('M-0.75,0.85 C0.3,0.85 0.6,0.3 0.6,-0.35')}${head(0.6, -0.9, -90)}`;
    case 'vibrato':
      return line('M-0.95,0 Q-0.71,-0.85 -0.475,0 T0,0 T0.475,0 T0.95,0');
    default:
      return '';
  }
}

/** SVG of one badge centred on (cx, cy) with pill radius `r`. `data-t` marks the technique. */
export function techBadge(tech: Technique, cx: number, cy: number, r: number, slideDir: 1 | -1 = 1): string {
  const u = r * 0.7;
  return `<g class="tech ${tech}" data-t="${tech}"><circle class="pill" cx="${cx}" cy="${cy}" r="${r}"/><g transform="translate(${cx} ${cy}) scale(${u.toFixed(2)})">${glyph(tech, slideDir)}</g></g>`;
}
