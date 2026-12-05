import { ctxToPerfMs, micLatencyMs } from '../../core/clock';
import { getLatencyMs, hasCalibratedLatency } from '../../storage';
import { patternOnsetsMs, RHYTHM_PATTERNS, scoreRhythm, type RhythmPattern, type RhythmScore } from '../../practice/rhythm';
import { el, type AppContext } from '../shared';
import { t } from '../../i18n';
import { clamp, requireMic, type TrainerHandle } from './common';
import { getMetronomeEngine, stopMetronome, type MetronomeEngine } from './engine';

const BPM_MIN = 40;
const BPM_MAX = 140;
const DEFAULT_BPM = 80;
const BAR_CHOICES = [2, 4, 8];
const GRID_STEPS = 16;
/** Onsets this long after the expected end are still collected (late strums). */
const TAIL_MS = 300;
/** Onsets up to this long before beat 1 are collected (early strums). */
const EARLY_MS = 150;
const WINDOW_MS = 150;
const NOTICE = t('Usa auriculares: si el micrófono oye el metrónomo, cuenta los clics como golpes.');

/** Label under sixteenth step `i` of the bar: "1 e y a 2 e y a ...". */
function stepLabel(i: number): string {
  switch (i % 4) {
    case 0:
      return String(i / 4 + 1);
    case 1:
      return t('e');
    case 2:
      return t('y');
    default:
      return t('a');
  }
}

/** Position name for an onset in beats: "1", "1 y", "2 e", "3 (+0.33)". */
function beatLabel(p: number): string {
  const beat = Math.floor(p) + 1;
  const f = p - Math.floor(p);
  const eps = 1e-6;
  if (f < eps) return String(beat);
  if (Math.abs(f - 0.5) < eps) return t('{beat} y', { beat });
  if (Math.abs(f - 0.25) < eps) return t('{beat} e', { beat });
  if (Math.abs(f - 0.75) < eps) return t('{beat} a', { beat });
  return t('{beat} (+{offset})', { beat, offset: f.toFixed(2) });
}

function signedMs(ms: number): string {
  const r = Math.round(ms);
  return `${r > 0 ? '+' : ''}${r} ms`;
}

export function mountRhythm(root: HTMLElement, app: AppContext): TrainerHandle {
  let pattern: RhythmPattern = RHYTHM_PATTERNS[0];
  let bpm = DEFAULT_BPM;
  let bars = 2;
  let running = false;
  let busy = false;
  let engine: MetronomeEngine | null = null;
  /** Performance-clock ms of beat 1 (first beat after the count-in). Null until the count-in ends. */
  let t0Perf: number | null = null;
  /** Latency-corrected onset times on the performance clock, collected during the session. */
  let onsetsPerf: number[] = [];
  let totalMs = 0;
  let endTimer: number | undefined;
  let unsubs: (() => void)[] = [];

  const patSel = el('select', { attrs: { 'aria-label': t('Patrón') } });
  for (const p of RHYTHM_PATTERNS) patSel.append(el('option', { text: p.name, attrs: { value: p.id } }));
  const bpmRange = el('input', {
    attrs: { type: 'range', min: String(BPM_MIN), max: String(BPM_MAX), step: '1', 'aria-label': t('BPM') },
  });
  const bpmNum = el('input', {
    attrs: { type: 'number', min: String(BPM_MIN), max: String(BPM_MAX), step: '1', 'aria-label': t('BPM numérico') },
  });
  const barsSel = el('select', { attrs: { 'aria-label': t('Compases') } });
  for (const b of BAR_CHOICES) barsSel.append(el('option', { text: t('{n} compases', { n: b }), attrs: { value: String(b) } }));
  const grid = el('div', { className: 'rhythm-grid', attrs: { 'aria-label': t('Patrón') } });
  const labels = el('div', { className: 'rhythm-labels', attrs: { 'aria-hidden': 'true' } });
  const startBtn = el('button', { className: 'primary big-button', text: t('Empezar'), attrs: { type: 'button' } });
  const status = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const result = el('div', { className: 'rhythm-result' });

  root.replaceChildren(
    el('h2', { text: t('Ritmo') }),
    el('p', {
      className: 'muted',
      text: t('Rasguea (o pulsa cuerdas silenciadas) siguiendo el patrón. Primero suena un compás de cuenta atrás.'),
    }),
    el('div', { className: 'row' }, [
      el('label', { text: `${t('Patrón')} ` }),
      patSel,
      el('label', { text: `${t('Compases')} ` }),
      barsSel,
    ]),
    el('div', { className: 'row' }, [el('label', { text: `${t('BPM')} ` }), bpmRange, bpmNum]),
    grid,
    labels,
    el('div', { className: 'row' }, [startBtn]),
    el('p', { className: 'muted', text: NOTICE }),
    status,
    result,
  );

  function setStatus(text: string, cls = 'feedback'): void {
    status.className = cls;
    status.textContent = text;
  }

  function drawGrid(): void {
    const on = new Set(pattern.onsets.map((p) => Math.round(p * 4) % GRID_STEPS));
    const cells = Array.from({ length: GRID_STEPS }, (_, i) =>
      el('div', { className: on.has(i) ? 'rhythm-cell on' : 'rhythm-cell' }),
    );
    grid.replaceChildren(...cells);
    labels.replaceChildren(
      ...Array.from({ length: GRID_STEPS }, (_, i) => el('div', { className: 'rhythm-label', text: stepLabel(i) })),
    );
  }

  function syncControls(): void {
    bpmRange.value = String(bpm);
    bpmNum.value = String(bpm);
    patSel.value = pattern.id;
    barsSel.value = String(bars);
    const lock = running || busy;
    patSel.disabled = lock;
    barsSel.disabled = lock;
    bpmRange.disabled = lock;
    bpmNum.disabled = lock;
    drawGrid();
  }

  function finish(completed: boolean): void {
    if (!running) return;
    running = false;
    window.clearTimeout(endTimer);
    engine?.metro.stop();
    for (const u of unsubs) u();
    unsubs = [];
    startBtn.textContent = t('Empezar');
    syncControls();

    if (!completed || t0Perf === null) {
      setStatus(t('Sesión detenida.'));
      return;
    }
    const t0 = t0Perf;
    const expected = patternOnsetsMs(pattern, bpm, bars);
    const played = onsetsPerf
      .map((p) => p - t0)
      .filter((r) => r >= -EARLY_MS && r <= totalMs + TAIL_MS);
    renderResult(expected, played, scoreRhythm(expected, played, WINDOW_MS));
  }

  function renderResult(expected: number[], played: number[], score: RhythmScore): void {
    const n = pattern.onsets.length;
    const total = expected.length;
    setStatus(t('Sesión terminada.'));
    const lines: HTMLElement[] = [];
    lines.push(
      el('div', {
        className: 'stats',
        text: t('Aciertos: {hits} de {total} · Fallos: {misses} · Golpes extra: {extras}', {
          hits: score.hits,
          total,
          misses: score.misses,
          extras: score.extras,
        }),
      }),
    );
    if (score.hits === 0) {
      lines.push(el('div', { className: 'muted', text: t('No se detectaron golpes que comparar.') }));
    } else {
      const m = Math.round(score.meanOffsetMs);
      const verdict = m > 0 ? t('atrasado') : m < 0 ? t('adelantado') : t('a tiempo');
      lines.push(el('div', {
        className: 'stats',
        text: t('Desfase medio: {offset} ({verdict})', { offset: signedMs(score.meanOffsetMs), verdict }),
      }));
    }

    const timeline = el('ol', { className: 'rhythm-timeline' });
    expected.forEach((_, i) => {
      const off = score.offsets[i];
      const bar = Math.floor(i / n) + 1;
      const where = t('Compás {n}, {beat}', { n: bar, beat: beatLabel(pattern.onsets[i % n]) });
      const text = off === null ? t('{where}: sin golpe', { where }) : `${where}: ${signedMs(off)}`;
      timeline.append(el('li', { className: off === null ? 'miss' : 'hit', text }));
    });
    lines.push(timeline);

    const matched = score.offsets.map((o, i) => (o === null ? null : expected[i] + o));
    const extras = played.filter((p) => !matched.some((m) => m !== null && Math.abs(m - p) < 1e-6));
    if (extras.length > 0) {
      lines.push(
        el('div', {
          className: 'muted',
          text: t('Golpes extra en: {list}', { list: extras.map((p) => `${Math.round(p)} ms`).join(', ') }),
        }),
      );
    }
    result.replaceChildren(...lines);
  }

  async function start(): Promise<void> {
    if (running || busy) return;
    busy = true;
    const mic = await requireMic(app);
    busy = false;
    if (!mic) {
      setStatus(t('No se pudo activar el micrófono.'), 'feedback bad');
      return;
    }
    engine = getMetronomeEngine();
    const { ctx, metro } = engine;
    metro.bpm = bpm;
    metro.beatsPerBar = 4;
    metro.subdivision = 1;
    metro.accents = ['strong', 'normal', 'normal', 'normal'];
    metro.volume = 0.8;
    metro.countIn = 1;

    totalMs = (bars * 4 * 60000) / bpm;
    t0Perf = null;
    onsetsPerf = [];
    result.replaceChildren();
    running = true;
    const latency = micLatencyMs(mic.context, hasCalibratedLatency() ? getLatencyMs() : null);
    unsubs = [
      mic.onsets.on((t) => {
        if (running) onsetsPerf.push(ctxToPerfMs(mic.context, t) - latency);
      }),
      metro.beat.on((evt) => {
        if (!running || t0Perf !== null || evt.beatIndex !== 0) return;
        t0Perf = ctxToPerfMs(ctx, evt.ctxTime);
        const delay = t0Perf + totalMs + TAIL_MS - performance.now();
        endTimer = window.setTimeout(() => finish(true), Math.max(0, delay));
        setStatus(t('¡Toca!'));
      }),
    ];
    startBtn.textContent = t('Parar');
    syncControls();
    setStatus(t('Cuenta atrás…'));
    metro.start();
  }

  function setBpm(v: number): void {
    if (!Number.isFinite(v)) return;
    bpm = clamp(Math.round(v), BPM_MIN, BPM_MAX);
    syncControls();
  }

  patSel.addEventListener('change', () => {
    pattern = RHYTHM_PATTERNS.find((p) => p.id === patSel.value) ?? RHYTHM_PATTERNS[0];
    syncControls();
  });
  barsSel.addEventListener('change', () => {
    bars = Number(barsSel.value);
    syncControls();
  });
  bpmRange.addEventListener('input', () => {
    bpm = clamp(Number(bpmRange.value), BPM_MIN, BPM_MAX);
    bpmNum.value = String(bpm);
  });
  bpmRange.addEventListener('change', () => setBpm(Number(bpmRange.value)));
  bpmNum.addEventListener('change', () => setBpm(Number(bpmNum.value)));
  startBtn.addEventListener('click', () => {
    if (running) finish(false);
    else void start();
  });

  syncControls();

  return {
    stop(): void {
      if (running) finish(false);
      else stopMetronome();
    },
  };
}
