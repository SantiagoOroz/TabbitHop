import type { MicCapture } from '../../audio/mic';
import { getSettings } from '../../settings';
import { readJSON, writeJSON } from '../../storage';
import { fretToMidi, pitchClass, type StringNumber } from '../../music/notes';
import { verifyNote } from '../../music/verify';
import type { PitchReading } from '../../dsp/pitch';
import { el, randomItem, type AppContext } from '../shared';
import { t } from '../../i18n';
import { formatSeconds, requireMic, type TrainerHandle } from './common';

const KEY = 'ag.noteGame';
const SESSION_S = 60;
const TICK_MS = 200;
/** Readings in the first moments after a new target appears are ignored (ringing previous note). */
const SETTLE_S = 0.4;
const MAX_FRET = 12;
const HISTORY_MAX = 100;
const STRINGS: StringNumber[] = [6, 5];

/** Natural notes with their pitch class (C = 0) and Spanish name (translated when shown). */
const NATURALS: { es: string; pc: number }[] = [
  { es: 'Do', pc: 0 },
  { es: 'Re', pc: 2 },
  { es: 'Mi', pc: 4 },
  { es: 'Fa', pc: 5 },
  { es: 'Sol', pc: 7 },
  { es: 'La', pc: 9 },
  { es: 'Si', pc: 11 },
];

interface Candidate {
  fret: number;
  midi: number;
}

interface Target {
  es: string;
  string: StringNumber;
  /** Every fret 0-12 of the string that gives this note (one, or two for E on string 6). */
  candidates: Candidate[];
}

interface NoteStore {
  best: number;
  history: { date: string; score: number }[];
}

function candidatesFor(string: StringNumber, pc: number): Candidate[] {
  const out: Candidate[] = [];
  for (let fret = 0; fret <= MAX_FRET; fret++) {
    const midi = fretToMidi(string, fret);
    if (pitchClass(midi) === pc) out.push({ fret, midi });
  }
  return out;
}

function newTarget(): Target {
  const note = randomItem(NATURALS);
  const string = randomItem(STRINGS);
  return { es: note.es, string, candidates: candidatesFor(string, note.pc) };
}

function loadStore(): NoteStore {
  const raw = readJSON<Partial<NoteStore>>(KEY, {});
  return {
    best: typeof raw.best === 'number' && Number.isFinite(raw.best) ? raw.best : 0,
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

export function mountNoteGame(root: HTMLElement, app: AppContext): TrainerHandle {
  let active = false;
  let activeMic: MicCapture | null = null;
  let busy = false;
  let score = 0;
  let target: Target = newTarget();
  let readings: (PitchReading | null)[] = [];
  let trialStart = 0;
  let startedAt = 0;
  let ticker: number | undefined;

  const label = el('div', { className: 'target-label', text: t('Toca') });
  const noteText = el('div', { className: 'target-note', attrs: { 'aria-live': 'polite' } });
  const stringText = el('div', { className: 'muted' });
  const timeText = el('div', { className: 'stats', text: t('Tiempo: {time}', { time: formatSeconds(SESSION_S) }) });
  const scoreText = el('div', { className: 'stats' });
  const feedback = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const startBtn = el('button', { className: 'primary big-button', text: t('Empezar'), attrs: { type: 'button' } });
  const skipBtn = el('button', { text: t('Saltar'), attrs: { type: 'button' } });
  const notice = el('p', { className: 'muted', text: t('Necesita el micrófono: se activará al empezar.') });

  root.replaceChildren(
    el('h2', { text: t('Notas en las cuerdas 6 y 5') }),
    el('p', {
      className: 'muted',
      text: t('Toca la nota indicada en cualquier traste (0-12) de la cuerda indicada. Tienes 60 segundos.'),
    }),
    el('div', { className: 'target-card' }, [label, noteText, stringText]),
    el('div', { className: 'row' }, [startBtn, skipBtn]),
    timeText,
    scoreText,
    feedback,
    notice,
  );

  function renderScore(): void {
    const store = loadStore();
    scoreText.textContent = t('Correctas: {score} · Mejor: {best}', { score, best: Math.max(store.best, score) });
  }

  function showTarget(): void {
    noteText.textContent = t(target.es);
    stringText.textContent = t('Cuerda {n}.ª, cualquier traste 0-{max}', { n: target.string, max: MAX_FRET });
  }

  function nextTrial(): void {
    if (!activeMic) return;
    target = newTarget();
    readings = [];
    trialStart = activeMic.context.currentTime;
    showTarget();
  }

  /** The candidate fret that the readings so far match, or null. */
  function matchedCandidate(): Candidate | null {
    const tol = getSettings().toleranceCents;
    for (const c of target.candidates) {
      if (verifyNote(c.midi, readings, { toleranceCents: tol }).ok) return c;
    }
    return null;
  }

  function onHit(c: Candidate): void {
    score++;
    feedback.className = 'feedback good';
    feedback.textContent = t('{note} en la {n}.ª: traste {fret}', { note: t(target.es), n: target.string, fret: c.fret });
    renderScore();
    nextTrial();
  }

  function skip(): void {
    if (!active) return;
    feedback.className = 'feedback bad';
    feedback.textContent = t('{note} en la {n}.ª: traste {fret}', {
      note: t(target.es),
      n: target.string,
      fret: target.candidates[0].fret,
    });
    nextTrial();
  }

  function clearTicker(): void {
    if (ticker !== undefined) window.clearInterval(ticker);
    ticker = undefined;
  }

  function finish(completed: boolean): void {
    if (!active) return;
    active = false;
    clearTicker();
    activeMic = null;
    startBtn.textContent = t('Empezar');
    if (!completed) {
      feedback.className = 'feedback';
      feedback.textContent = t('Partida detenida.');
      timeText.textContent = t('Tiempo: {time}', { time: formatSeconds(SESSION_S) });
      return;
    }
    const store = loadStore();
    const best = Math.max(store.best, score);
    store.best = best;
    store.history = [...store.history, { date: new Date().toISOString(), score }].slice(-HISTORY_MAX);
    writeJSON(KEY, store);
    timeText.textContent = t('Tiempo: {time}', { time: formatSeconds(0) });
    feedback.className = 'feedback';
    feedback.textContent = t('Fin: {score} correctas. Mejor: {best}.', { score, best });
    noteText.textContent = '—';
    stringText.textContent = '';
    renderScore();
  }

  async function start(): Promise<void> {
    if (active || busy) return;
    busy = true;
    const m = await requireMic(app);
    busy = false;
    if (!m) {
      feedback.className = 'feedback bad';
      feedback.textContent = t('No se pudo activar el micrófono.');
      return;
    }
    notice.remove();
    activeMic = m;
    active = true;
    score = 0;
    startedAt = performance.now();
    startBtn.textContent = t('Parar');
    feedback.className = 'feedback';
    feedback.textContent = '';
    nextTrial();
    renderScore();
    ticker = window.setInterval(() => {
      const remaining = SESSION_S - (performance.now() - startedAt) / 1000;
      if (remaining <= 0) finish(true);
      else timeText.textContent = t('Tiempo: {time}', { time: formatSeconds(remaining) });
    }, TICK_MS);
  }

  app.pitch.on((ev) => {
    if (!active || !activeMic) return;
    const elapsed = ev.time - trialStart;
    if (elapsed < SETTLE_S) return;
    readings.push(ev.reading);
    const hit = matchedCandidate();
    if (hit) onHit(hit);
  });

  startBtn.addEventListener('click', () => {
    if (active) finish(false);
    else void start();
  });
  skipBtn.addEventListener('click', () => skip());

  renderScore();
  showTarget();

  return {
    stop(): void {
      finish(false);
    },
  };
}
