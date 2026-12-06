/**
 * The play screen ("Cinta clara", disenos/tocar3/a-cinta-clara.html): chord now / next, the
 * strum pattern of the bar, the timing rule, the tab ribbon that scrolls under a fixed play
 * head, and the transport (restart, play, repeat, progress bar, speed).
 *
 * It only draws: practice.ts owns playback and calls `frame(tick)` on every animation frame
 * with the (smoothed) song position in alphaTab ticks.
 */
import { hopElement, type HopMood } from '../brand';
import { el } from '../shared';
import { t } from '../../i18n';
import {
  barAt,
  chordIndexAt,
  chordNameAt,
  lyricIndexAt,
  nextChordAfter,
  SLOT_TICKS,
  type RibbonBar,
  type RibbonModel,
} from '../../practice/ribbonModel';
import { TICKS_PER_QUARTER } from '../../practice/expected';
import { BADGE_TECHNIQUES, techBadge } from './techIcons';
import { phraseIndexAt, phrasesFromMarks, syllableFill, type KPhrase } from '../../practice/karaoke';

export interface StageOptions {
  /** Show chord names. */
  chords: boolean;
  /** Show the finger numbers. */
  fingers: boolean;
  /** Metronome: clicks and the beat grid. */
  met: boolean;
  /** Metronome on eighth notes too. */
  sub: boolean;
  /** One bar of clicks before playing. */
  countIn: boolean;
  /** Metronome volume 0..1. */
  vol: number;
  /** Photo behind the screen: 0 none, 1 dark veil, 2 photo on top, 3 duotone. */
  bg: number;
  /** Which photo of the band (index into the song's photos). */
  bgImg: number;
}

export type ResultKind = 'good' | 'early' | 'late' | 'wrong';

export interface StageHandlers {
  back(): void;
  play(): void;
  restart(): void;
  repeat(): void;
  /** The song's recording on (true) or off (false): the button "Escuchar la canción". */
  audio(on: boolean): void;
  seekBar(bar: number): void;
  /** Seek to an exact position (progress bar). */
  seekTick(tick: number): void;
  speed(value: number): void;
  options(o: StageOptions): void;
}

const OPTS_KEY = 'tabbithop.tocar.opciones';
const DEFAULT_OPTS: StageOptions = { chords: true, fingers: true, met: true, sub: false, countIn: true, vol: 0.6, bg: 1, bgImg: 0 };

export function loadStageOptions(): StageOptions {
  try {
    const raw = localStorage.getItem(OPTS_KEY);
    if (raw) return { ...DEFAULT_OPTS, ...(JSON.parse(raw) as Partial<StageOptions>) };
  } catch {
    // Default options.
  }
  return { ...DEFAULT_OPTS };
}

function saveStageOptions(o: StageOptions): void {
  try {
    localStorage.setItem(OPTS_KEY, JSON.stringify(o));
  } catch {
    // Not saved: still applies for this session.
  }
}

/** Timing rule: ±RULE_MS across, the green zone is ±GOOD_MS. */
const RULE_MS = 120;
const ARROW: Record<'D' | 'U', string> = { D: '↓', U: '↑' };
const SVG_NS = 'http://www.w3.org/2000/svg';

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);

function button(text: string, className: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { text, className, attrs: { type: 'button', title, 'aria-label': title } });
  b.addEventListener('click', onClick);
  return b;
}

/**
 * Slot size of the strum pattern row: one per beat (like the beat dots), or eighths when
 * the bar has strums between the beats.
 */
function patternSlotTicks(m: RibbonModel, bar: RibbonBar): number {
  const end = bar.startTick + bar.lengthTicks;
  for (const e of m.events) {
    if (e.tick < bar.startTick) continue;
    if (e.tick >= end) break;
    if ((e.tick - bar.startTick) % bar.beatTicks !== 0) return Math.min(bar.beatTicks, SLOT_TICKS);
  }
  return bar.beatTicks;
}

// ---------------------------------------------------------------------------------- ribbon

interface Geometry {
  k: number;
  rg: number;
  y0: number;
  labelY: number;
  arrowY: number;
  lyricY: number;
  height: number;
  ppb: number;
  bw: number;
  headX: number;
}

class Ribbon {
  private model: RibbonModel | null = null;
  private geo: Geometry | null = null;
  private world: SVGGElement | null = null;
  private evEls: SVGGElement[] = [];
  private stEls: (SVGTextElement | null)[] = [];
  private chordEls: (SVGTextElement | null)[] = [];
  private lyricEls: (SVGTextElement | null)[] = [];
  private lastLyric = -2;
  private evState: string[] = [];
  /** Result of the technique badge per event index: heard ('ok') or not ('miss'). */
  private techState = new Map<number, 'ok' | 'miss'>();
  private techEls = new Map<number, SVGGElement[]>();
  private lit = new Set<number>();
  private nextChord = -1;
  private current: number | null = null;

  constructor(
    private readonly svg: SVGSVGElement,
    private readonly box: HTMLElement,
  ) {}

  /** Index into `model.events` by event index (the ExpectedEvent index). */
  private byIndex = new Map<number, number>();

  setModel(model: RibbonModel | null): void {
    this.model = model;
    this.build();
  }

  /** Rebuilds the drawing for the current size (keeps results). */
  build(): void {
    const m = this.model;
    const prevState = this.evState;
    this.svg.replaceChildren();
    this.world = null;
    this.evEls = [];
    this.stEls = [];
    this.chordEls = [];
    this.lyricEls = [];
    this.lastLyric = -2;
    this.lit.clear();
    this.nextChord = -1;
    this.byIndex.clear();
    this.techEls.clear();
    if (!m || m.bars.length === 0) {
      this.evState = [];
      return;
    }
    const w = Math.max(200, this.box.clientWidth);
    const h = Math.max(120, this.box.clientHeight);
    const n = m.strings;
    const hasLyrics = m.lyrics.some((l) => l.text !== '');
    const baseH = 100 + (n - 1) * 40 + 70 + (hasLyrics ? 40 : 0);
    const k = Math.max(0.42, Math.min(1.3, h / baseH, w / 880));
    // Dense parts (sixteenths) get more room per beat and narrower blocks.
    const ticks = [...new Set(m.events.map((e) => e.tick))].sort((a, b) => a - b);
    let minGap = SLOT_TICKS;
    const gaps: number[] = [];
    for (let i = 1; i < ticks.length; i++) {
      const g = ticks[i] - ticks[i - 1];
      if (g >= TICKS_PER_QUARTER / 8 && g < minGap) minGap = g;
      if (g >= TICKS_PER_QUARTER / 8) gaps.push(g);
    }
    gaps.sort((a, b) => a - b);
    const typicalGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : TICKS_PER_QUARTER;
    const headX = Math.max(54 * k, w * 0.22);
    // At least two blocks ahead of the next one fit on screen (sparse parts are squeezed),
    // but blocks never get closer than about one block width.
    const fit = (w - headX - 30 * k) / (2.6 * (typicalGap / TICKS_PER_QUARTER));
    const floor = (42 * k) / (minGap / TICKS_PER_QUARTER);
    const ppb = Math.max(floor, Math.min(165 * k * Math.min(1.6, SLOT_TICKS / minGap), fit));
    const g: Geometry = {
      k,
      rg: 40 * k,
      y0: 100 * k,
      labelY: 46 * k,
      arrowY: 78 * k,
      lyricY: (100 + (n - 1) * 40 + 92) * k,
      height: baseH * k,
      ppb,
      bw: Math.max(18, Math.min(60 * k, 0.8 * ppb * (minGap / TICKS_PER_QUARTER))),
      headX,
    };
    this.geo = g;
    this.svg.setAttribute('viewBox', `0 0 ${w} ${g.height}`);
    this.svg.setAttribute('width', String(w));
    this.svg.setAttribute('height', String(g.height));

    const Y = (s: number): number => g.y0 + (s - 1) * g.rg;
    const X = (tick: number): number => (tick / TICKS_PER_QUARTER) * g.ppb;
    const top = Y(1) - g.rg * 0.5;
    const bot = Y(n) + g.rg * 0.5;
    const endX = X(m.totalTicks);
    // The play head goes under the blocks so it never hides the fret numbers.
    let s = `<rect class="zone" x="${g.headX - g.bw / 2 - 12 * k}" y="${Y(1) - g.rg * 0.95}" width="${g.bw + 24 * k}" height="${(n - 1) * g.rg + g.rg * 1.9}" rx="${14 * k}"/><line class="head" x1="${g.headX}" x2="${g.headX}" y1="${Y(1) - g.rg * 1.3}" y2="${Y(n) + g.rg * 0.85}"/><g class="world">`;
    for (let i = 1; i <= n; i++) s += `<line class="sline" x1="${-w}" x2="${endX + w * 2}" y1="${Y(i)}" y2="${Y(i)}"/>`;
    const fs = (px: number): string => `font-size:${px.toFixed(1)}px`;
    for (const bar of m.bars) {
      for (let b = 0; b < bar.beats; b++) {
        const x = X(bar.startTick + b * bar.beatTicks);
        const acc = b === 0 ? ' acc' : '';
        if (b > 0) s += `<line class="bg${acc}" x1="${x}" x2="${x}" y1="${top}" y2="${bot}"/>`;
        s += `<text class="bn${acc}" x="${x + 6 * k}" y="${Y(n) + g.rg * 1.2}" style="${fs(17 * k)}">${b + 1}</text>`;
      }
      const x = X(bar.startTick);
      s += `<line class="barl" x1="${x}" x2="${x}" y1="${top}" y2="${bot}"/>`;
    }
    s += `<line class="barl" x1="${endX}" x2="${endX}" y1="${top}" y2="${bot}"/>`;
    m.chords.forEach((c, i) => {
      if (c.name !== null) s += `<text class="chl" data-c="${i}" x="${X(c.tick) + 10 * k}" y="${g.labelY}" style="${fs(34 * k)}">${esc(c.name)}</text>`;
    });
    // Words under the beat numbers, cut so they never run into the next ones.
    const lySize = Math.max(12, 19 * k);
    m.lyrics.forEach((l, i) => {
      if (!l.text) return;
      const nextTick = m.lyrics[i + 1]?.tick ?? m.totalTicks;
      const room = X(nextTick) - X(l.tick) - 12 * k;
      const maxChars = Math.max(3, Math.floor(room / (lySize * 0.55)));
      const text = l.text.length > maxChars ? `${l.text.slice(0, maxChars - 1).trimEnd()}…` : l.text;
      s += `<text class="ly" data-l="${i}" x="${X(l.tick) - 4 * k}" y="${g.lyricY}" style="${fs(lySize)}">${esc(text)}</text>`;
    });
    const half = g.bw / 2;
    const fretSize = g.rg * 0.62;
    const badgeR = Math.max(8, g.rg * 0.27);
    const badgeDx = half + badgeR + 5 * k;
    m.events.forEach((e, i) => {
      this.byIndex.set(e.index, i);
      const cx = X(e.tick);
      const ss = e.notes.map((nt) => nt.string);
      const t = Math.min(...ss);
      const b = Math.max(...ss);
      const y0 = Y(t) - g.rg * 0.46;
      const hh = (b - t) * g.rg + g.rg * 0.92;
      const my = (Y(t) + Y(b)) / 2;
      // Same chord as the block before: just the strum direction, no need to read the shape again.
      const prev = i > 0 ? m.events[i - 1] : null;
      const repeat =
        !!e.strum &&
        !!prev &&
        prev.notes.length === e.notes.length &&
        e.notes.every((nt, q) => nt.string === prev.notes[q].string && nt.fret === prev.notes[q].fret);
      s += `<g class="ev${repeat ? ' rep' : ''}" data-i="${i}"><rect class="blk" x="${cx - half}" y="${y0}" width="${g.bw}" height="${hh}" rx="${Math.min(16 * k, g.rg * 0.44)}"/>`;
      if (repeat && e.strum) {
        s += `<text class="ra" x="${cx}" y="${my}" style="${fs(Math.min(g.bw * 0.95, hh * 0.7))}">${ARROW[e.strum]}</text>`;
      }
      for (const nt of repeat ? [] : e.notes) {
        s += `<text class="fr" x="${cx}" y="${Y(nt.string)}" style="${fs(fretSize)}">${nt.fret}</text>`;
        if (nt.finger > 0) {
          s += `<g class="fing"><circle class="bd" cx="${cx + badgeDx}" cy="${Y(nt.string)}" r="${badgeR}"/><text class="bdt" x="${cx + badgeDx}" y="${Y(nt.string)}" style="${fs(Math.max(10, g.rg * 0.3))}">${nt.finger}</text></g>`;
        }
      }
      const off = !repeat && e.notes.some((nt) => nt.finger > 0) ? badgeDx + badgeR + 12 * k : half + 16 * k;
      s += `<text class="mk ml" x="${cx - half - 16 * k}" y="${my}" style="${fs(24 * k)}">◂</text><text class="mk mr" x="${cx + off}" y="${my}" style="${fs(24 * k)}">▸</text>`;
      if (e.strum) s += `<text class="st" x="${cx}" y="${g.arrowY}" style="${fs(26 * k)}">${ARROW[e.strum]}</text>`;
      // Technique badges above the block: only a picture, so the player sees what to do.
      const badges = e.techniques.filter((tc) => BADGE_TECHNIQUES.includes(tc)).slice(0, 2);
      const techR = g.rg * 0.5;
      badges.forEach((tc, bi) => {
        s += techBadge(tc, cx + bi * (techR * 2.2), y0 - techR - 4 * k, techR, e.slideDir);
      });
      s += '</g>';
    });
    s += '</g>';
    this.svg.innerHTML = s;

    this.world = this.svg.querySelector('g.world');
    this.evEls = Array.from(this.svg.querySelectorAll<SVGGElement>('g.ev'));
    this.stEls = this.evEls.map((g2) => g2.querySelector<SVGTextElement>('text.st'));
    this.chordEls = m.chords.map((_, i) => this.svg.querySelector<SVGTextElement>(`text.chl[data-c="${i}"]`));
    this.lyricEls = m.lyrics.map((_, i) => this.svg.querySelector<SVGTextElement>(`text.ly[data-l="${i}"]`));
    this.techEls = new Map();
    this.evEls.forEach((g2, i) => {
      const idx = m.events[i].index;
      const els = Array.from(g2.querySelectorAll<SVGGElement>('g.tech'));
      if (els.length === 0) return;
      this.techEls.set(idx, els);
      const st = this.techState.get(idx);
      if (st) for (const e of els) e.classList.add(st);
    });
    this.evState = m.events.map((_, i) => prevState[i] ?? '');
    this.evState.forEach((st, i) => {
      if (st) this.evEls[i].setAttribute('class', `ev ${st}`);
    });
    if (this.current !== null) this.setCurrent(this.current);
  }

  frame(tick: number): void {
    const m = this.model;
    const g = this.geo;
    if (!m || !g || !this.world) return;
    this.world.setAttribute('transform', `translate(${(g.headX - (tick / TICKS_PER_QUARTER) * g.ppb).toFixed(2)},0)`);

    // Strum arrows light up while their block is under the head.
    const near = TICKS_PER_QUARTER * 0.14;
    const now = new Set<number>();
    let lo = 0;
    let hi = m.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (m.events[mid].tick < tick - near) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < m.events.length && m.events[i].tick <= tick + near; i++) if (this.stEls[i]) now.add(i);
    for (const i of this.lit) if (!now.has(i)) this.stEls[i]?.setAttribute('class', 'st');
    for (const i of now) if (!this.lit.has(i)) this.stEls[i]?.setAttribute('class', 'st on');
    this.lit = now;

    // The words being sung now are highlighted.
    const li = lyricIndexAt(m.lyrics, tick);
    if (li !== this.lastLyric) {
      if (this.lastLyric >= 0) this.lyricEls[this.lastLyric]?.setAttribute('class', 'ly');
      if (li >= 0) this.lyricEls[li]?.setAttribute('class', 'ly now');
      this.lastLyric = li;
    }

    // The next chord name is dimmed.
    const ci = chordIndexAt(m.chords, tick);
    let nx = -1;
    for (let i = ci + 1; i < m.chords.length; i++) {
      if (m.chords[i].name !== null) {
        nx = i;
        break;
      }
    }
    if (nx !== this.nextChord) {
      if (this.nextChord >= 0) this.chordEls[this.nextChord]?.setAttribute('class', 'chl');
      if (nx >= 0) this.chordEls[nx]?.setAttribute('class', 'chl next');
      this.nextChord = nx;
    }
  }

  result(eventIndex: number, kind: ResultKind): void {
    const i = this.byIndex.get(eventIndex);
    if (i === undefined) return;
    this.evState[i] = kind;
    const g = this.evEls[i];
    if (!g) return;
    g.setAttribute('class', `ev ${kind}${this.current === eventIndex ? ' cur' : ''}`);
    g.animate([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
    if (kind === 'wrong') {
      g.animate([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 240 });
    }
  }

  /** Colours the technique badges of an event: heard (ok) or not heard (miss). */
  techResult(eventIndex: number, heard: boolean): void {
    const st = heard ? 'ok' : 'miss';
    this.techState.set(eventIndex, st);
    for (const e of this.techEls.get(eventIndex) ?? []) {
      e.classList.remove('ok', 'miss');
      e.classList.add(st);
      e.animate([{ transform: 'scale(1.4)' }, { transform: 'scale(1)' }], { duration: 300, easing: 'ease-out' });
    }
  }

  clearResults(): void {
    this.techState.clear();
    for (const els of this.techEls.values()) for (const e of els) e.classList.remove('ok', 'miss');
    this.evState = this.evState.map(() => '');
    for (const g of this.evEls) g.setAttribute('class', 'ev');
    if (this.current !== null) this.setCurrent(this.current);
  }

  /** Highlights the event the player has to play now (wait mode). */
  setCurrent(eventIndex: number | null): void {
    const prev = this.current === null ? undefined : this.byIndex.get(this.current);
    if (prev !== undefined) this.evEls[prev]?.classList.remove('cur');
    this.current = eventIndex;
    const i = eventIndex === null ? undefined : this.byIndex.get(eventIndex);
    if (i !== undefined) this.evEls[i]?.classList.add('cur');
  }
}

// ---------------------------------------------------------------------------------- stage

export class PlayStage {
  readonly root: HTMLElement;
  /** Header slot for the mode selector. */
  readonly modeSlot: HTMLElement;
  /** Messages (notices, errors, microphone hints, wait progress). */
  readonly statusSlot: HTMLElement;
  /** Shown instead of the ribbon when the song has no tab (audio player). */
  readonly altSlot: HTMLElement;
  /** Background photo controls (shown in the options below the play screen). */
  readonly bgControls: HTMLElement;

  private opts: StageOptions;
  private backdrops: string[] = [];
  private readonly bgLayer: HTMLElement;
  private readonly bgBtn: HTMLButtonElement;
  private readonly imgBtn: HTMLButtonElement;
  private model: RibbonModel | null = null;
  private readonly titleEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly chordEl: HTMLElement;
  private readonly nextEl: HTMLElement;
  private readonly pat: HTMLElement;
  private readonly dots: HTMLElement;
  private readonly tick: HTMLElement;
  private readonly say: HTMLElement;
  private readonly hop: { node: HTMLElement; set(m: HopMood): void };
  private readonly ribbon: Ribbon;
  private readonly ribBox: HTMLElement;
  private readonly prog: HTMLElement;
  private readonly progFill: HTMLElement;
  private readonly progLoop: HTMLElement;
  private readonly progHeat: HTMLElement;
  private readonly lyrBox: HTMLElement;
  private readonly lyrTrack: HTMLElement;
  private readonly listen: HTMLAnchorElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly repeatBtn: HTMLButtonElement;
  private readonly audioBtn: HTMLButtonElement;
  private readonly speedSeg: HTMLElement;
  private readonly speedRange: HTMLInputElement;
  private readonly speedVal: HTMLElement;
  private readonly cnt: HTMLElement;
  private readonly optEls: { tg: HTMLButtonElement[]; vol: HTMLInputElement; sub: HTMLInputElement; countIn: HTMLInputElement };

  private lastBar = -1;
  private lastSlot = -2;
  private lastBeat = -2;
  private lastChord = '\u0000';
  private lastNext = '\u0000';
  private lastFill = -1;
  private lastTick = 0;
  // karaoke line: every phrase side by side on one track that glides under a fixed centre
  private kTiming: KPhrase[] | null = null;
  private kPhrases: KPhrase[] = [];
  private kLines: HTMLElement[] = [];
  private kSyl: HTMLElement[][] = [];
  private kFill: number[][] = [];
  private kPts: { t: number; x: number; ease: boolean }[] = [];
  private kIdx = -2;
  private kMeasured = false;
  private kWidth = 0;
  private dragging = false;
  private slotTicks = TICKS_PER_QUARTER;
  private slotEvents: (number | null)[] = [];
  private loop: { from: number; to: number } | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly h: StageHandlers) {
    this.opts = loadStageOptions();

    // header
    const back = button(t('◂ Volver'), 'tc-back', t('Volver'), () => h.back());
    this.titleEl = el('h1', { className: 'tc-title' });
    this.subEl = el('div', { className: 'tc-sub' });
    this.modeSlot = el('div', { className: 'tc-mode' });
    const tg = (key: 'chords' | 'fingers' | 'met', text: string, title: string): HTMLButtonElement => {
      const b = button(text, 'tc-tg', title, () => {
        this.opts[key] = !this.opts[key];
        this.applyOptions(true);
      });
      b.dataset.k = key;
      return b;
    };
    const vol = el('input', { attrs: { type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': t('Volumen del metrónomo') } });
    vol.value = String(this.opts.vol);
    vol.addEventListener('input', () => {
      this.opts.vol = Number(vol.value);
      this.applyOptions(true);
    });
    const check = (text: string, key: 'sub' | 'countIn'): { label: HTMLLabelElement; input: HTMLInputElement } => {
      const input = el('input', { attrs: { type: 'checkbox' } });
      input.checked = this.opts[key];
      input.addEventListener('change', () => {
        this.opts[key] = input.checked;
        this.applyOptions(true);
      });
      return { label: el('label', {}, [input, ` ${text}`]), input };
    };
    const sub = check(t('Corcheas'), 'sub');
    const countIn = check(t('Cuenta de entrada'), 'countIn');
    const tgs = [
      tg('chords', t('Acordes'), t('Mostrar el nombre de los acordes')),
      tg('fingers', t('Dedos'), t('Mostrar qué dedo pisa cada nota')),
      tg('met', t('♩ Metrónomo'), t('Metrónomo: clic y pulso en la tab')),
    ];
    this.optEls = { tg: tgs, vol, sub: sub.input, countIn: countIn.input };
    this.bgBtn = button('', 'tc-tg on', t('Fondo con foto de la banda: velo oscuro, foto arriba, duotono o ninguno'), () => {
      this.opts.bg = (this.opts.bg + 1) % 4;
      this.applyOptions(true);
    });
    this.imgBtn = button(t('Cambiar foto'), 'tc-tg on', t('Cambiar la foto'), () => {
      this.opts.bgImg = (this.opts.bgImg + 1) % Math.max(1, this.backdrops.length);
      this.applyOptions(true);
    });
    this.bgControls = el('div', { className: 'tc-bgctl' }, [el('span', { className: 'muted', text: t('Fondo de la pantalla:') }), this.bgBtn, this.imgBtn]);
    this.bgLayer = el('div', { className: 'tc-bgl', attrs: { 'aria-hidden': 'true' } });
    const metpanel = el('span', { className: 'tc-metpanel' }, [vol, sub.label, countIn.label]);
    const opts = el('div', { className: 'tc-opts' }, [...tgs, metpanel]);
    this.listen = el('a', {
      className: 'tc-listen',
      text: t('Buscar la canción en YouTube'),
      attrs: { target: '_blank', rel: 'noopener noreferrer', title: t('Se abre YouTube en otra pestaña') },
    });
    this.listen.hidden = true;
    this.audioBtn = button(t('♫ Escuchar la canción'), 'tc-audio', t('Suena la grabación de la canción (apagada: suena solo el acompañamiento)'), () => {
      const on = this.audioBtn.getAttribute('aria-pressed') !== 'true';
      this.setAudio(true, on);
      h.audio(on);
    });
    this.audioBtn.hidden = true;
    const head = el('header', { className: 'tc-head' }, [
      back,
      el('div', { className: 'tc-titles' }, [this.titleEl, this.subEl]),
      this.audioBtn,
      this.modeSlot,
      opts,
    ]);

    // strip: chord now, strum pattern, chord next + beat dots
    this.chordEl = el('div', { className: 'tc-c', text: '–' });
    this.nextEl = el('b', { text: '' });
    this.pat = el('div', { className: 'tc-pat', attrs: { 'aria-label': t('Rasgueo del compás') } });
    this.dots = el('div', { className: 'tc-bdots', attrs: { 'aria-hidden': 'true' } });
    this.lyrTrack = el('div', { className: 'tc-lyr-track' });
    this.lyrBox = el('p', { className: 'tc-lyr', attrs: { 'aria-live': 'off' } }, [this.lyrTrack]);
    const strip = el('div', { className: 'tc-strip' }, [
      el('div', { className: 'tc-now' }, [el('small', { text: t('Ahora') }), this.chordEl]),
      this.pat,
      el('div', { className: 'tc-nx' }, [el('small', { text: t('Luego') }), this.nextEl, this.dots]),
      this.lyrBox,
    ]);

    // timing rule and Hop's line
    this.tick = el('b', { className: 'tick' });
    const rule = el('div', { className: 'tc-rule', attrs: { 'aria-hidden': 'true' } }, [
      el('i', { className: 'zone' }),
      el('i', { className: 'mid' }),
      this.tick,
      el('span', { className: 'l', text: t('◂ pronto') }),
      el('span', { className: 'r', text: t('tarde ▸') }),
    ]);
    (rule.firstChild as HTMLElement).style.width = `${(40 / RULE_MS) * 50}%`;
    this.hop = hopElement('idle', 34, t('Hop, la mascota'));
    this.say = el('p', { className: 'tc-say', attrs: { role: 'status' } });
    this.statusSlot = el('div', { className: 'tc-status' });
    const ruleRow = el('div', { className: 'tc-rulerow' }, [rule, el('div', { className: 'tc-coach' }, [this.hop.node, this.say]), this.statusSlot]);

    // ribbon
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.classList.add('tc-rib');
    this.ribBox = el('div', { className: 'tc-wrap' });
    this.altSlot = el('div', { className: 'tc-alt' });
    this.ribBox.append(svg, el('div', { className: 'tc-fl' }), el('div', { className: 'tc-fr' }), this.altSlot);
    this.ribbon = new Ribbon(svg, this.ribBox);

    // transport
    this.playBtn = button('▶', 'tc-play', t('Reproducir (barra espaciadora)'), () => h.play());
    this.repeatBtn = button(t('⟲ Repetir'), 'tc-ib', t('Repetir en bucle el compás en el que estás'), () => h.repeat());
    this.progLoop = el('i', { className: 'loop' });
    this.progHeat = el('span', { className: 'heat' });
    this.progFill = el('i', { className: 'fill' });
    this.prog = el('div', { className: 'tc-prog', attrs: { role: 'slider', tabindex: '0', 'aria-label': t('Posición en la canción'), 'aria-valuemin': '0', 'aria-valuemax': '100' } }, [
      el('div', { className: 'track' }, [this.progHeat, this.progLoop, this.progFill]),
      el('b', { className: 'knob' }),
    ]);
    this.wireProgress();
    this.speedRange = el('input', { attrs: { type: 'range', min: '25', max: '200', step: '5', value: '100', 'aria-label': t('Velocidad') } });
    this.speedVal = el('button', { className: 'tc-speedval', text: '100%', attrs: { type: 'button', title: t('Volver al 100 %') } });
    this.speedRange.addEventListener('input', () => h.speed(Number(this.speedRange.value) / 100));
    this.speedVal.addEventListener('click', () => h.speed(1));
    this.speedSeg = el('div', { className: 'tc-speed', attrs: { role: 'group', 'aria-label': t('Velocidad') } }, [
      el('span', { className: 'tc-speedlbl', text: t('Velocidad') }),
      this.speedRange,
      this.speedVal,
    ]);
    const foot = el('footer', { className: 'tc-foot' }, [
      button('⏮', 'tc-ib', t('Volver al principio'), () => h.restart()),
      this.playBtn,
      this.repeatBtn,
      this.prog,
      this.speedSeg,
    ]);

    this.cnt = el('div', { className: 'tc-cnt', attrs: { 'aria-live': 'polite' } });
    const more = el('a', { className: 'tc-more', text: t('▾ Resultados, mezclador y más opciones'), attrs: { href: '#' } });
    more.addEventListener('click', (e) => {
      e.preventDefault();
      this.root.nextElementSibling?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    this.root = el('section', { className: 'tc' }, [this.bgLayer, head, strip, ruleRow, this.ribBox, foot, more, this.cnt, this.listen]);
    this.applyOptions(false);
    this.setSpeed(1);

    new ResizeObserver(() => {
      if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.ribbon.build();
        this.ribbon.frame(this.lastTick);
      }, 120);
    }).observe(this.ribBox);
  }

  /** Progress bar: click or drag anywhere to jump there; arrows move one bar. */
  private wireProgress(): void {
    const p = this.prog;
    const tickAt = (clientX: number): number => {
      const r = p.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
      return f * (this.model?.totalTicks ?? 0);
    };
    // Live scrubbing: the position follows the pointer (throttled) and is final on release.
    let lastSeek = 0;
    p.addEventListener('pointerdown', (e) => {
      if (!this.model || e.button !== 0) return;
      e.preventDefault(); // no native drag / text selection (shows the 🚫 cursor)
      this.dragging = true;
      p.setPointerCapture(e.pointerId);
      p.classList.add('drag');
      const t = tickAt(e.clientX);
      this.showFill(t);
      lastSeek = performance.now();
      this.h.seekTick(t);
    });
    p.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const t = tickAt(e.clientX);
      this.showFill(t);
      const now = performance.now();
      if (now - lastSeek >= 70) {
        lastSeek = now;
        this.h.seekTick(t);
      }
    });
    const end = (e: PointerEvent, seek: boolean): void => {
      if (!this.dragging) return;
      this.dragging = false;
      p.classList.remove('drag');
      if (seek) this.h.seekTick(tickAt(e.clientX));
    };
    p.addEventListener('pointerup', (e) => end(e, true));
    p.addEventListener('pointercancel', (e) => end(e, false));
    p.addEventListener('dragstart', (e) => e.preventDefault());
    p.addEventListener('keydown', (e) => {
      const m = this.model;
      if (!m || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home')) return;
      e.preventDefault();
      e.stopPropagation();
      const bi = barAt(m.bars, this.lastTick);
      const to = e.key === 'Home' ? 0 : Math.max(0, Math.min(m.bars.length - 1, bi + (e.key === 'ArrowRight' ? 1 : -1)));
      this.h.seekBar(to);
    });
  }

  private showFill(tick: number): void {
    const total = this.model?.totalTicks ?? 0;
    const f = total > 0 ? Math.max(0, Math.min(1, tick / total)) : 0;
    const pct = Math.round(f * 1000) / 10;
    if (pct === this.lastFill) return;
    this.lastFill = pct;
    this.prog.style.setProperty('--f', `${pct}%`);
    this.prog.setAttribute('aria-valuenow', String(Math.round(pct)));
    const m = this.model;
    if (m && m.bars.length > 0) this.prog.setAttribute('aria-valuetext', t('Compás {n} de {total}', { n: barAt(m.bars, tick) + 1, total: m.bars.length }));
  }

  /** Shows the "Escuchar la canción" switch (only when the song has a recording) and its state. */
  setAudio(available: boolean, on: boolean): void {
    this.audioBtn.hidden = !available;
    this.audioBtn.setAttribute('aria-pressed', String(on));
    this.audioBtn.classList.toggle('on', on);
    this.audioBtn.textContent = on ? t('♫ Escuchar la canción: sí') : t('♫ Escuchar la canción');
  }

  /** Small link at the bottom of the screen to look the song up on YouTube (null hides it). */
  setListen(url: string | null): void {
    this.listen.hidden = url === null;
    if (url) this.listen.href = url;
  }

  get options(): StageOptions {
    return { ...this.opts };
  }

  private applyOptions(notify: boolean): void {
    const o = this.opts;
    this.root.classList.toggle('no-chords', !o.chords);
    this.root.classList.toggle('no-fingers', !o.fingers);
    this.root.classList.toggle('met-on', o.met);
    const hasPhoto = this.backdrops.length > 0;
    const bg = hasPhoto ? o.bg : 0;
    this.root.classList.remove('bg-1', 'bg-2', 'bg-3', 'bg-dark');
    if (bg > 0) this.root.classList.add(`bg-${bg}`);
    if (bg === 1 || bg === 3) this.root.classList.add('bg-dark');
    const url = hasPhoto ? this.backdrops[o.bgImg % this.backdrops.length] : '';
    this.bgLayer.style.backgroundImage = url ? `url("${url}")` : '';
    this.bgBtn.textContent = t('Fondo: {mode}', { mode: [t('no'), t('velo'), t('arriba'), t('color')][bg] });
    this.bgControls.hidden = !hasPhoto;
    this.imgBtn.hidden = !hasPhoto || this.backdrops.length < 2;
    for (const b of this.optEls.tg) {
      const on = Boolean(o[b.dataset.k as 'chords' | 'fingers' | 'met']);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    if (notify) {
      saveStageOptions(o);
      this.h.options({ ...o });
    }
  }

  /** Photos of the band for the background (empty: no background). */
  setBackdrops(urls: string[]): void {
    this.backdrops = urls;
    this.applyOptions(false);
  }

  setSong(title: string, sub: string): void {
    this.titleEl.textContent = title;
    this.subEl.textContent = sub;
    this.subEl.hidden = !sub;
  }

  setBackLabel(text: string): void {
    const b = this.root.querySelector<HTMLButtonElement>('.tc-back');
    if (b) b.textContent = `◂ ${text}`;
  }

  /** Syllable times of the sung words (from the cover); null: spread the words of the sheet. */
  setLyricTiming(phrases: KPhrase[] | null): void {
    this.kTiming = phrases;
    if (this.model) {
      this.buildLyrics();
      this.frame(this.lastTick, false);
    }
  }

  private buildLyrics(): void {
    const m = this.model;
    const phrases = !m ? [] : (this.kTiming ?? phrasesFromMarks(m.lyrics, m.totalTicks, TICKS_PER_QUARTER));
    this.kPhrases = phrases;
    this.kIdx = -2;
    this.kMeasured = false;
    this.kPts = [];
    this.root.classList.toggle('no-lyrics', phrases.length === 0);
    this.lyrTrack.replaceChildren();
    this.kLines = [];
    this.kSyl = [];
    this.kFill = [];
    for (const ph of phrases) {
      const line = el('span', { className: 'kl' });
      const sy: HTMLElement[] = [];
      for (const s of ph.syl) {
        const w = el('span', { className: 'kw', text: s.text });
        w.style.setProperty('--p', '0');
        line.appendChild(w);
        sy.push(w);
      }
      this.lyrTrack.appendChild(line);
      this.kLines.push(line);
      this.kSyl.push(sy);
      this.kFill.push(ph.syl.map(() => 0));
    }
  }

  /** Where each syllable sits on the track, to glide the track to the sung point. */
  private measureLyrics(): void {
    if (this.kPhrases.length === 0 || !this.lyrBox.offsetParent) return;
    this.kWidth = this.lyrBox.clientWidth;
    const pts: { t: number; x: number; ease: boolean }[] = [];
    const lead = TICKS_PER_QUARTER * 1.5;
    this.kPhrases.forEach((ph, i) => {
      const sy = this.kSyl[i];
      ph.syl.forEach((s, k) => {
        const left = sy[k].offsetLeft;
        const right = left + sy[k].offsetWidth;
        const last = pts[pts.length - 1];
        if (k === 0 && last) {
          // glide from the end of the previous phrase to the start of this one just before it
          const from = Math.max(last.t, s.t0 - lead);
          pts.push({ t: from, x: last.x, ease: false });
          pts.push({ t: Math.max(from, s.t0), x: left, ease: true });
        } else {
          pts.push({ t: Math.max(last?.t ?? 0, s.t0), x: left, ease: false });
        }
        pts.push({ t: Math.max(pts[pts.length - 1].t, s.t1), x: right, ease: false });
      });
    });
    this.kPts = pts;
    this.kMeasured = true;
  }

  private lyricX(tick: number): number {
    const p = this.kPts;
    if (tick <= p[0].t) return p[0].x;
    if (tick >= p[p.length - 1].t) return p[p.length - 1].x;
    let lo = 0;
    let hi = p.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (p[mid].t <= tick) lo = mid;
      else hi = mid;
    }
    const a = p[lo];
    const b = p[hi];
    let u = b.t > a.t ? (tick - a.t) / (b.t - a.t) : 1;
    if (b.ease) u = u * u * (3 - 2 * u);
    return a.x + (b.x - a.x) * u;
  }

  private frameLyrics(tick: number): void {
    const ph = this.kPhrases;
    if (ph.length === 0) return;
    if (!this.kMeasured || this.kWidth !== this.lyrBox.clientWidth) this.measureLyrics();
    if (!this.kMeasured) return;
    this.lyrTrack.style.transform = `translate3d(${(this.kWidth / 2 - this.lyricX(tick)).toFixed(1)}px,0,0)`;
    const idx = phraseIndexAt(ph, tick, TICKS_PER_QUARTER * 2);
    const changed = idx !== this.kIdx;
    if (changed) {
      this.kIdx = idx;
      this.kLines.forEach((l, i) => l.setAttribute('class', i === idx ? 'kl now' : Math.abs(i - idx) === 1 ? 'kl near' : 'kl'));
    }
    // fill the syllables of the phrases around the current one (a seek or loop resets them)
    const from = Math.max(0, idx - 1);
    const to = Math.min(ph.length - 1, idx + 1);
    for (let i = from; i <= to; i++) {
      const sy = this.kSyl[i];
      const fills = this.kFill[i];
      ph[i].syl.forEach((s, k) => {
        const f = syllableFill(s, tick);
        if (Math.abs(f - fills[k]) > 0.004 || (f !== fills[k] && (f === 0 || f === 1))) {
          fills[k] = f;
          sy[k].style.setProperty('--p', f.toFixed(3));
        }
      });
    }
  }

  /** The tab to draw (null: no tab, the alt slot is shown instead). */
  setModel(model: RibbonModel | null): void {
    this.model = model;
    this.root.classList.toggle('no-tab', model === null);
    this.lastBar = -1;
    this.lastSlot = -2;
    this.lastBeat = -2;
    this.lastChord = '\u0000';
    this.lastNext = '\u0000';
    this.lastFill = -1;
    this.buildLyrics();
    this.ribbon.setModel(model);
    this.setLoop(this.loop);
    this.frame(model?.bars[0]?.startTick ?? 0, false);
  }

  /**
   * Called every animation frame with the song position. `guideTick` (wait mode) keeps the
   * strum pattern and the beat dots running at the song's tempo while the ribbon waits.
   */
  frame(tick: number, playing: boolean, guideTick: number | null = null): void {
    this.lastTick = tick;
    const m = this.model;
    if (!m || m.bars.length === 0) return;
    this.ribbon.frame(tick);
    if (!this.dragging) this.showFill(tick);
    const bi = barAt(m.bars, tick);
    const bar = m.bars[bi];
    if (bi !== this.lastBar) {
      this.lastBar = bi;
      this.buildPattern(bi);
    }
    this.frameLyrics(tick);
    const chord = this.opts.chords ? (chordNameAt(m.chords, tick) ?? '–') : '–';
    if (chord !== this.lastChord) {
      this.lastChord = chord;
      this.chordEl.textContent = chord;
      this.chordEl.classList.toggle('long', chord.length > 3);
    }
    const next = nextChordAfter(m.chords, tick) ?? '';
    if (next !== this.lastNext) {
      this.lastNext = next;
      this.nextEl.textContent = next;
    }
    const guide = guideTick !== null;
    const inBar = guide ? ((guideTick % bar.lengthTicks) + bar.lengthTicks) % bar.lengthTicks : Math.max(0, tick - bar.startTick);
    const slot = Math.floor(inBar / this.slotTicks);
    if (slot !== this.lastSlot) {
      this.lastSlot = slot;
      Array.from(this.pat.children).forEach((c, i) => c.classList.toggle('now', i === slot));
    }
    const beat = playing || guide ? Math.floor(inBar / bar.beatTicks) : -1;
    if (beat !== this.lastBeat) {
      this.lastBeat = beat;
      Array.from(this.dots.children).forEach((d, i) => d.classList.toggle('on', i === beat));
    }
  }

  private buildPattern(bi: number): void {
    const m = this.model;
    if (!m) return;
    const bar = m.bars[bi];
    this.slotTicks = patternSlotTicks(m, bar);
    const slotTicks = this.slotTicks;
    const slots = Math.max(1, Math.min(16, Math.round(bar.lengthTicks / slotTicks)));
    this.slotEvents = new Array<number | null>(slots).fill(null);
    let strums = 0;
    const end = bar.startTick + bar.lengthTicks;
    const marks: string[] = new Array<string>(slots).fill('·');
    for (const e of m.events) {
      if (e.tick < bar.startTick) continue;
      if (e.tick >= end) break;
      const s = Math.floor((e.tick - bar.startTick) / slotTicks);
      if (s >= slots || this.slotEvents[s] !== null) continue;
      this.slotEvents[s] = e.index;
      if (e.strum) {
        marks[s] = ARROW[e.strum];
        strums++;
      }
    }
    this.pat.classList.toggle('loose', strums === 0);
    this.pat.style.setProperty('--slots', String(slots));
    this.pat.replaceChildren(
      ...marks.map((mk, s) => {
        const off = s * slotTicks;
        const label = off % bar.beatTicks === 0 ? String(off / bar.beatTicks + 1) : bar.beatTicks === TICKS_PER_QUARTER ? t('y') : '';
        return el('div', { className: `sl${mk === '·' && strums > 0 ? ' rest' : ''}` }, [el('b', { text: mk }), el('i', { text: label })]);
      }),
    );
    this.dots.replaceChildren(...Array.from({ length: bar.beats }, (_, i) => el('i', { className: i === 0 ? 'a' : '' })));
    this.lastSlot = -2;
    this.lastBeat = -2;
  }

  /** A live result: colours the block, flashes the pattern slot and moves the timing rule. */
  result(eventIndex: number, kind: ResultKind, offsetMs: number | null): void {
    this.ribbon.result(eventIndex, kind);
    const s = this.slotEvents.indexOf(eventIndex);
    const cell = s >= 0 ? (this.pat.children[s] as HTMLElement | undefined) : undefined;
    if (cell) {
      cell.classList.remove('good', 'early', 'late', 'wrong');
      void cell.offsetWidth;
      cell.classList.add(kind);
      setTimeout(() => cell.classList.remove(kind), 650);
    }
    if (offsetMs !== null && kind !== 'wrong') {
      const ms = Math.max(-RULE_MS, Math.min(RULE_MS, offsetMs));
      this.tick.style.left = `${50 + (ms / RULE_MS) * 50}%`;
      this.tick.className = `tick ${kind}`;
      for (const a of this.tick.getAnimations()) a.cancel();
      this.tick.animate(
        [
          { transform: 'translateX(-50%) scale(1.6)', opacity: 1 },
          { transform: 'translateX(-50%) scale(1)', opacity: 1, offset: 0.2 },
          { transform: 'translateX(-50%) scale(1)', opacity: 0 },
        ],
        { duration: 900, fill: 'forwards' },
      );
    }
  }

  techResult(eventIndex: number, heard: boolean): void {
    this.ribbon.techResult(eventIndex, heard);
  }

  clearResults(): void {
    this.ribbon.clearResults();
  }

  setCurrent(eventIndex: number | null): void {
    this.ribbon.setCurrent(eventIndex);
  }

  setPlayState(state: 'stopped' | 'playing' | 'waiting', enabled = true): void {
    this.playBtn.disabled = !enabled;
    this.playBtn.textContent = state === 'playing' ? '❚❚' : state === 'waiting' ? '■' : '▶';
    const label = state === 'playing' ? t('Pausa (barra espaciadora)') : state === 'waiting' ? t('Terminar') : t('Reproducir (barra espaciadora)');
    this.playBtn.title = label;
    this.playBtn.setAttribute('aria-label', label);
  }

  setSpeed(v: number): void {
    this.speedRange.value = String(Math.round(v * 100));
    this.speedVal.textContent = `${Math.round(v * 100)}%`;
  }

  setLoop(range: { from: number; to: number } | null): void {
    this.loop = range;
    this.repeatBtn.classList.toggle('on', range !== null);
    this.repeatBtn.textContent = range
      ? range.from === range.to
        ? t('⟲ Repitiendo el compás {n} ✕', { n: range.from + 1 })
        : t('⟲ Repitiendo {from}–{to} ✕', { from: range.from + 1, to: range.to + 1 })
      : t('⟲ Repetir');
    this.repeatBtn.title = range ? t('Dejar de repetir y seguir con toda la canción') : t('Repetir en bucle el compás en el que estás');
    const m = this.model;
    const total = m?.totalTicks ?? 0;
    if (!m || !range || total <= 0 || !m.bars[range.from] || !m.bars[range.to]) {
      this.progLoop.hidden = true;
      return;
    }
    const a = m.bars[range.from].startTick;
    const b = m.bars[range.to].startTick + m.bars[range.to].lengthTicks;
    this.progLoop.hidden = false;
    this.progLoop.style.left = `${(a / total) * 100}%`;
    this.progLoop.style.width = `${((b - a) / total) * 100}%`;
  }

  /** Error rate 0..1 per bar (heat map on the progress bar), or null to hide it. */
  setHeat(heat: Map<number, number> | null): void {
    const m = this.model;
    const total = m?.totalTicks ?? 0;
    const marks: HTMLElement[] = [];
    if (m && heat && total > 0) {
      for (const [i, r] of heat) {
        const bar = m.bars[i];
        if (!bar || r <= 0.05) continue;
        const mk = el('i', { attrs: { title: t('Compás {n}: {pct} % de fallos', { n: i + 1, pct: Math.round(r * 100) }) } });
        mk.style.left = `${(bar.startTick / total) * 100}%`;
        mk.style.width = `${(bar.lengthTicks / total) * 100}%`;
        mk.style.opacity = (0.35 + 0.65 * Math.min(1, r)).toFixed(2);
        marks.push(mk);
      }
    }
    this.progHeat.replaceChildren(...marks);
  }

  /** Big count-in number (1, 2, 3...) or null to hide it. */
  showCount(n: number | null): void {
    this.cnt.textContent = n === null ? '' : String(n);
    this.cnt.classList.toggle('show', n !== null);
    Array.from(this.dots.children).forEach((d, i) => d.classList.toggle('on', n !== null && i === n - 1));
    if (n !== null) this.cnt.animate([{ transform: 'translate(-50%, -50%) scale(1.5)' }, { transform: 'translate(-50%, -50%) scale(1)' }], { duration: 280 });
  }

  setFeedback(text: string, kind: '' | 'good' | 'bad' = ''): void {
    this.say.textContent = text;
    this.say.className = `tc-say ${kind}`.trim();
    this.hop.set(kind === 'good' ? 'joy' : kind === 'bad' ? 'hmm' : 'idle');
  }

  setHopMood(m: HopMood): void {
    this.hop.set(m);
  }
}
