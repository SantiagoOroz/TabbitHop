/**
 * Overlay drawn over the alphaTab surface: per-beat result markers, the "current beat" box of
 * wait mode, and the error heat-map per bar. Positions come from alphaTab's boundsLookup
 * (coordinates relative to the rendered surface, which sits at the top-left of the scroll wrapper).
 */
import type * as alphaTab from '@coderline/alphatab';
import { heatColor, type BarHeat } from '../../practice/heatmap';
import { t } from '../../i18n';
import { el } from '../shared';

export type MarkKind = 'good' | 'warn' | 'bad';

interface MarkSpec {
  beat: alphaTab.model.Beat;
  kind: MarkKind;
  title: string;
}

export class TabOverlay {
  private api: alphaTab.AlphaTabApi | null = null;
  private marks = new Map<number, MarkSpec>();
  private markEls = new Map<number, HTMLElement>();
  private currentBeat: alphaTab.model.Beat | null = null;
  private currentEl: HTMLElement | null = null;
  private heat: Map<number, BarHeat> | null = null;
  private heatEls: HTMLElement[] = [];
  private onPick: ((bar: number) => void) | null = null;
  private barCount = 0;
  private range: { from: number; to: number } | null = null;

  /** @param layer absolutely positioned child of `scroller`; @param scroller the scrolling wrapper. */
  constructor(
    private readonly layer: HTMLElement,
    private readonly scroller: HTMLElement,
  ) {}

  setApi(api: alphaTab.AlphaTabApi | null, barCount = 0): void {
    this.api = api;
    this.barCount = barCount;
    this.marks.clear();
    this.currentBeat = null;
    this.heatEls = [];
    this.markEls.clear();
    this.currentEl = null;
    this.layer.replaceChildren();
  }

  /** Re-places everything (call after every render and on resize). */
  refresh(): void {
    this.layer.replaceChildren();
    this.markEls.clear();
    this.currentEl = null;
    this.heatEls = [];
    this.drawRange();
    this.drawHeat();
    for (const [id, spec] of this.marks) this.drawMark(id, spec);
    this.drawCurrent();
  }

  clearMarks(): void {
    this.marks.clear();
    for (const e of this.markEls.values()) e.remove();
    this.markEls.clear();
  }

  mark(beat: alphaTab.model.Beat, kind: MarkKind, title: string): void {
    const spec = { beat, kind, title };
    this.marks.set(beat.id, spec);
    this.markEls.get(beat.id)?.remove();
    this.drawMark(beat.id, spec);
  }

  showCurrent(beat: alphaTab.model.Beat | null): void {
    this.currentBeat = beat;
    this.currentEl?.remove();
    this.currentEl = null;
    this.drawCurrent();
    if (beat) this.scrollToBeat(beat);
  }

  /** Highlights the bars of the loop (0-based, inclusive); null clears it. */
  setRange(range: { from: number; to: number } | null): void {
    this.range = range;
    this.refresh();
  }

  setHeat(heat: Map<number, BarHeat> | null, onPick: ((bar: number) => void) | null): void {
    this.heat = heat;
    this.onPick = onPick;
    for (const e of this.heatEls) e.remove();
    this.heatEls = [];
    this.drawHeat();
  }

  scrollToBeat(beat: alphaTab.model.Beat): void {
    const b = this.api?.boundsLookup?.findBeat(beat);
    if (!b) return;
    const y = b.barBounds.masterBarBounds.visualBounds.y;
    const h = b.barBounds.masterBarBounds.visualBounds.h;
    const top = this.scroller.scrollTop;
    const view = this.scroller.clientHeight;
    if (y < top + 8 || y + h > top + view - 8) {
      this.scroller.scrollTo({ top: Math.max(0, y - view / 3), behavior: 'smooth' });
    }
  }

  private drawMark(id: number, spec: MarkSpec): void {
    const b = this.api?.boundsLookup?.findBeat(spec.beat);
    if (!b) return;
    const bar = b.barBounds.masterBarBounds.visualBounds;
    const x = b.visualBounds.x + b.visualBounds.w / 2;
    const y = bar.y + bar.h + 2;
    const dot = el('div', { className: `pr-mark pr-mark-${spec.kind}`, attrs: { title: spec.title } });
    dot.style.left = `${x - 5}px`;
    dot.style.top = `${y - 6}px`;
    this.layer.append(dot);
    this.markEls.set(id, dot);
  }

  private drawCurrent(): void {
    if (!this.currentBeat) return;
    const b = this.api?.boundsLookup?.findBeat(this.currentBeat);
    if (!b) return;
    const bar = b.barBounds.masterBarBounds.visualBounds;
    const box = el('div', { className: 'pr-current' });
    box.style.left = `${b.visualBounds.x - 3}px`;
    box.style.top = `${bar.y}px`;
    box.style.width = `${b.visualBounds.w + 6}px`;
    box.style.height = `${bar.h}px`;
    this.layer.append(box);
    this.currentEl = box;
  }

  private drawRange(): void {
    const lookup = this.api?.boundsLookup;
    if (!this.range || !lookup) return;
    for (let i = this.range.from; i <= this.range.to; i++) {
      const mb = lookup.findMasterBarByIndex(i);
      if (!mb) continue;
      const r = mb.visualBounds;
      const box = el('div', { className: 'pr-range' });
      box.style.left = `${r.x}px`;
      box.style.top = `${r.y}px`;
      box.style.width = `${r.w}px`;
      box.style.height = `${r.h}px`;
      this.layer.append(box);
    }
  }

  private drawHeat(): void {
    const lookup = this.api?.boundsLookup;
    if (!this.heat || !lookup) return;
    for (let i = 0; i < this.barCount; i++) {
      const mb = lookup.findMasterBarByIndex(i);
      const h = this.heat.get(i);
      if (!mb || !h) continue;
      const r = mb.visualBounds;
      const box = el('div', {
        className: 'pr-heat',
        attrs: {
          title: t('Compás {n}: {pct} % de fallos ({attempts} intentos). Clic para practicarlo.', {
            n: i + 1,
            pct: Math.round(h.rate * 100),
            attempts: h.attempts,
          }),
        },
      });
      box.style.left = `${r.x}px`;
      box.style.top = `${r.y}px`;
      box.style.width = `${r.w}px`;
      box.style.height = `${r.h}px`;
      box.style.background = heatColor(h.rate);
      box.addEventListener('click', () => this.onPick?.(i));
      this.layer.append(box);
      this.heatEls.push(box);
    }
  }
}
