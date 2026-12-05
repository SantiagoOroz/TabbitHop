import type { Accent, BeatEvent, Subdivision } from '../../audio/metronome';
import { readJSON, writeJSON } from '../../storage';
import { el } from '../shared';
import { t } from '../../i18n';
import { clamp, type TrainerHandle } from './common';
import { getMetronomeEngine, stopMetronome, type MetronomeEngine } from './engine';

const KEY = 'ag.metronome';
const BPM_MIN = 20;
const BPM_MAX = 300;

/** Beats per bar for each meter (6/8 and 7/8 count eighth notes). */
const METERS: Record<string, number> = { '2/4': 2, '3/4': 3, '4/4': 4, '5/4': 5, '6/8': 6, '7/8': 7 };
const SUBDIVISIONS: { value: Subdivision; label: string }[] = [
  { value: 1, label: t('Negras') },
  { value: 2, label: t('Corcheas') },
  { value: 3, label: t('Tresillos') },
  { value: 4, label: t('Semicorcheas') },
];
const ACCENT_LABEL: Record<Accent, string> = { strong: t('Fuerte'), normal: t('Normal'), off: t('Silencio') };
const ACCENT_NEXT: Record<Accent, Accent> = { strong: 'normal', normal: 'off', off: 'strong' };
const BPM_DELTAS = [-5, -1, 1, 5];

interface MetronomeSettings {
  bpm: number;
  meter: string;
  subdivision: Subdivision;
  accents: Accent[];
  volume: number;
}

function defaultAccents(beats: number): Accent[] {
  return Array.from({ length: beats }, (_, i) => (i === 0 ? 'strong' : 'normal'));
}

const DEFAULTS: MetronomeSettings = {
  bpm: 100,
  meter: '4/4',
  subdivision: 1,
  accents: defaultAccents(4),
  volume: 0.8,
};

function isAccent(v: unknown): v is Accent {
  return v === 'strong' || v === 'normal' || v === 'off';
}

function loadSettings(): MetronomeSettings {
  const raw = readJSON<Partial<MetronomeSettings>>(KEY, {});
  const meter = typeof raw.meter === 'string' && raw.meter in METERS ? raw.meter : DEFAULTS.meter;
  const beats = METERS[meter];
  const bpm =
    typeof raw.bpm === 'number' && Number.isFinite(raw.bpm)
      ? clamp(Math.round(raw.bpm), BPM_MIN, BPM_MAX)
      : DEFAULTS.bpm;
  const subdivision: Subdivision =
    raw.subdivision === 2 || raw.subdivision === 3 || raw.subdivision === 4 ? raw.subdivision : 1;
  const storedAccents =
    Array.isArray(raw.accents) && raw.accents.length === beats && raw.accents.every(isAccent);
  const volume =
    typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? clamp(raw.volume, 0, 1) : DEFAULTS.volume;
  return {
    bpm,
    meter,
    subdivision,
    accents: storedAccents ? [...(raw.accents as Accent[])] : defaultAccents(beats),
    volume,
  };
}

export function mountMetronome(root: HTMLElement): TrainerHandle {
  let s = loadSettings();
  let engine: MetronomeEngine | null = null;
  let unsubBeat: (() => void) | null = null;

  const bpmRange = el('input', {
    attrs: { type: 'range', min: String(BPM_MIN), max: String(BPM_MAX), step: '1', 'aria-label': t('BPM') },
  });
  const bpmNum = el('input', {
    attrs: { type: 'number', min: String(BPM_MIN), max: String(BPM_MAX), step: '1', 'aria-label': t('BPM numérico') },
  });
  const bpmButtons = BPM_DELTAS.map((d) =>
    el('button', { text: `${d > 0 ? '+' : ''}${d}`, attrs: { type: 'button' } }),
  );
  const tapBtn = el('button', { text: t('Tap tempo'), attrs: { type: 'button' } });
  const meterSel = el('select', { attrs: { 'aria-label': t('Compás') } });
  for (const m of Object.keys(METERS)) meterSel.append(el('option', { text: m, attrs: { value: m } }));
  const subSel = el('select', { attrs: { 'aria-label': t('Subdivisión') } });
  for (const o of SUBDIVISIONS) {
    subSel.append(el('option', { text: o.label, attrs: { value: String(o.value) } }));
  }
  const accentRow = el('div', { className: 'row' });
  const dotRow = el('div', { className: 'beat-dots', attrs: { 'aria-hidden': 'true' } });
  const volRange = el('input', {
    attrs: { type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': t('Volumen') },
  });
  const startBtn = el('button', { className: 'primary big-button', text: t('Empezar'), attrs: { type: 'button' } });
  const status = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });

  root.replaceChildren(
    el('h2', { text: t('Metrónomo') }),
    el('div', { className: 'row' }, [el('label', { text: `${t('BPM')} ` }), bpmRange, bpmNum, ...bpmButtons, tapBtn]),
    el('div', { className: 'row' }, [
      el('label', { text: `${t('Compás')} ` }),
      meterSel,
      el('label', { text: `${t('Subdivisión')} ` }),
      subSel,
    ]),
    el('div', { className: 'row' }, [el('span', { text: t('Acentos (clic para cambiar):') }), accentRow]),
    dotRow,
    el('div', { className: 'row' }, [el('label', { text: `${t('Volumen')} ` }), volRange]),
    el('div', { className: 'row' }, [startBtn]),
    status,
  );

  function beats(): number {
    return METERS[s.meter];
  }

  /** Pushes the current settings to the shared metronome (only once it exists). */
  function apply(): void {
    if (!engine) return;
    const m = engine.metro;
    m.bpm = s.bpm;
    m.beatsPerBar = beats();
    m.subdivision = s.subdivision;
    m.accents = s.accents;
    m.volume = s.volume;
    m.countIn = 0;
  }

  function renderDots(): void {
    dotRow.replaceChildren(
      ...Array.from({ length: beats() }, () => el('span', { className: 'beat-dot' })),
    );
  }

  function renderAccents(): void {
    accentRow.replaceChildren(
      ...s.accents.map((a, i) => {
        const b = el('button', {
          className: `accent accent-${a}`,
          text: `${i + 1}: ${ACCENT_LABEL[a]}`,
          attrs: { type: 'button' },
        });
        b.addEventListener('click', () => {
          s.accents[i] = ACCENT_NEXT[s.accents[i]];
          commit();
        });
        return b;
      }),
    );
  }

  function render(): void {
    bpmRange.value = String(s.bpm);
    bpmNum.value = String(s.bpm);
    meterSel.value = s.meter;
    subSel.value = String(s.subdivision);
    volRange.value = String(s.volume);
    renderAccents();
    renderDots();
    startBtn.textContent = engine?.metro.running ? t('Parar') : t('Empezar');
  }

  /** Saves, applies to the metronome and redraws. */
  function commit(): void {
    writeJSON(KEY, s);
    apply();
    render();
  }

  function setBpm(v: number): void {
    if (!Number.isFinite(v)) return;
    s.bpm = clamp(Math.round(v), BPM_MIN, BPM_MAX);
    commit();
  }

  function ensureEngine(): MetronomeEngine {
    if (engine === null) engine = getMetronomeEngine();
    return engine;
  }

  function onBeat(evt: BeatEvent): void {
    const dot = dotRow.children[evt.barBeat] as HTMLElement | undefined;
    if (!dot) return;
    dot.classList.add('on');
    window.setTimeout(() => dot.classList.remove('on'), 90);
  }

  function start(): void {
    const eng = ensureEngine();
    apply();
    eng.metro.start();
    unsubBeat?.();
    unsubBeat = eng.metro.beat.on(onBeat);
    status.textContent = '';
    render();
  }

  function stop(): void {
    engine?.metro.stop();
    unsubBeat?.();
    unsubBeat = null;
    render();
  }

  bpmRange.addEventListener('input', () => {
    s.bpm = Number(bpmRange.value);
    bpmNum.value = bpmRange.value;
    writeJSON(KEY, s);
    apply();
  });
  bpmNum.addEventListener('change', () => setBpm(Number(bpmNum.value)));
  bpmButtons.forEach((b, i) => {
    b.addEventListener('click', () => setBpm(s.bpm + BPM_DELTAS[i]));
  });
  tapBtn.addEventListener('click', () => {
    const bpm = ensureEngine().metro.tap();
    if (bpm === null) {
      status.textContent = t('Sigue tocando para medir el tempo.');
      return;
    }
    setBpm(bpm);
    status.textContent = t('Tempo medido: {bpm} BPM', { bpm });
  });
  meterSel.addEventListener('change', () => {
    s.meter = meterSel.value;
    s.accents = defaultAccents(beats());
    commit();
    if (engine?.metro.running) apply();
  });
  subSel.addEventListener('change', () => {
    s.subdivision = Number(subSel.value) as Subdivision;
    commit();
  });
  volRange.addEventListener('input', () => {
    s.volume = Number(volRange.value);
    writeJSON(KEY, s);
    apply();
  });
  startBtn.addEventListener('click', () => {
    if (engine?.metro.running) stop();
    else start();
  });

  render();

  return {
    stop(): void {
      if (engine?.metro.running) stop();
      else stopMetronome();
    },
  };
}
