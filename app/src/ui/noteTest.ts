import type { MicCapture } from '../audio/mic';
import type { PitchReading } from '../dsp/pitch';
import { fretToMidi, midiToName, openStringName, type StringNumber } from '../music/notes';
import { verifyNote } from '../music/verify';
import { getSettings, onSettingsChange, updateSettings } from '../settings';
import { appendResult, getLatencyMs, loadResults, type NoteTrialResult } from '../storage';
import { t } from '../i18n';
import { el, percentText, randomInt, signed, type AppContext } from './shared';

const TIMEOUT_S = 10;
/** Readings in the first moments after the target appears are ignored (ringing previous note). */
const SETTLE_S = 0.25;
const AUTO_ADVANCE_MS = 1200;
const PROTOCOL_TRIALS = 30;
const TRAP_TARGET = 0.9;

interface Target {
  string: StringNumber;
  fret: number;
  midi: number;
  name: string;
}

function newTarget(): Target {
  const string = randomInt(1, 6) as StringNumber;
  const fret = randomInt(0, 5);
  const midi = fretToMidi(string, fret);
  return { string, fret, midi, name: midiToName(midi) };
}

export function mountNoteTest(root: HTMLElement, app: AppContext): void {
  let mic: MicCapture | null = null;
  let target = newTarget();
  let listening = false;
  let trialStart = 0;
  let readings: (PitchReading | null)[] = [];
  let advanceTimer: number | undefined;
  /** Checkbox state: applies to the next trial that starts. */
  let trapMode = false;
  /** Mode of the trial in progress. */
  let trapTrial = false;

  const results = loadResults().filter((r): r is NoteTrialResult => r.kind === 'note');

  const targetLabel = el('div', { className: 'target-label' });
  const targetNote = el('div', { className: 'target-note' });
  const trapHint = el('div', { className: 'muted' });
  const feedback = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const stats = el('div', { className: 'stats' });
  const trapStats = el('div', { className: 'stats' });
  const nextBtn = el('button', { text: t('Siguiente'), attrs: { type: 'button' } });
  nextBtn.disabled = true;
  const auto = el('input', { attrs: { type: 'checkbox', id: 'auto-notes' } });
  auto.checked = getSettings().autoAdvance;
  auto.addEventListener('change', () => updateSettings({ autoAdvance: auto.checked }));
  onSettingsChange((s) => {
    auto.checked = s.autoAdvance;
  });
  const trap = el('input', { attrs: { type: 'checkbox', id: 'trap-notes' } });
  trap.addEventListener('change', () => {
    trapMode = trap.checked;
    if (mic) startTrial();
    else {
      trapTrial = trapMode;
      showTarget();
    }
  });
  const notice = el('p', { className: 'muted', text: t('Activa el micrófono para empezar.') });

  root.replaceChildren(
    el('h2', { text: t('Prueba de notas') }),
    el('p', {
      className: 'muted',
      text: t('Toca la cuerda y el traste indicados. Acierto = 3 lecturas seguidas dentro de la tolerancia de Ajustes. Límite {s} s.', { s: TIMEOUT_S }),
    }),
    el('div', { className: 'target-card' }, [targetLabel, targetNote, trapHint]),
    feedback,
    el('div', { className: 'row' }, [
      nextBtn,
      el('label', { className: 'check' }, [auto, ' ' + t('Avanzar automáticamente')]),
      el('label', { className: 'check' }, [trap, ' ' + t('Modo trampa: tocaré otra cosa a propósito')]),
    ]),
    stats,
    trapStats,
    notice,
  );

  function describe(tg: Target): string {
    return t('Cuerda {string} ({name}), traste {fret}', { string: tg.string, name: openStringName(tg.string), fret: tg.fret });
  }

  /** The wrong note to play in trap mode: one semitone above, same string. */
  function trapNote(t: Target): { string: StringNumber; fret: number; name: string } {
    return { string: t.string, fret: t.fret + 1, name: midiToName(t.midi + 1) };
  }

  function renderStats(): void {
    const plain = results.filter((r) => !r.trap);
    const okCount = plain.filter((r) => r.ok).length;
    const total = plain.length;
    stats.textContent = t('Aciertos: {ok} de {total} ({pct}). Protocolo: {done} / {protocol} pruebas, objetivo ≥ 90 %.', {
      ok: okCount,
      total,
      pct: percentText(okCount, total),
      done: Math.min(total, PROTOCOL_TRIALS),
      protocol: PROTOCOL_TRIALS,
    });

    const traps = results.filter((r) => r.trap);
    const rejected = traps.filter((r) => !r.ok).length;
    trapStats.textContent = t('Rechazo de trampas: {rejected} de {total} ({pct}). Objetivo ≥ {target} %.', {
      rejected,
      total: traps.length,
      pct: percentText(rejected, traps.length),
      target: Math.round(TRAP_TARGET * 100),
    });
  }

  function showTarget(): void {
    targetLabel.textContent = describe(target);
    targetNote.textContent = target.name;
    if (trapTrial) {
      const w = trapNote(target);
      trapHint.textContent = t('Trampa: toca a propósito cuerda {string}, traste {fret} ({name}). La app debe rechazarla.', { string: w.string, fret: w.fret, name: w.name });
    } else {
      trapHint.textContent = '';
    }
    feedback.className = 'feedback';
    feedback.textContent = t('Toca la nota…');
    nextBtn.disabled = !mic;
  }

  function startTrial(): void {
    if (!mic) return;
    clearTimeout(advanceTimer);
    target = newTarget();
    trapTrial = trapMode;
    readings = [];
    trialStart = mic.context.currentTime;
    listening = true;
    showTarget();
  }

  function finish(ok: boolean, time: number): void {
    listening = false;
    const v = verifyNote(target.midi, readings, { toleranceCents: getSettings().toleranceCents });
    const latency = getLatencyMs() / 1000;
    const timedOut = !ok;
    const reactionMs = ok ? Math.max(0, (time - trialStart - latency) * 1000) : null;
    const detectedName = v.detectedMidi === null ? null : midiToName(v.detectedMidi);

    const record: NoteTrialResult = {
      kind: 'note',
      timestamp: new Date().toISOString(),
      string: target.string,
      fret: target.fret,
      targetMidi: target.midi,
      targetName: target.name,
      detectedMidi: v.detectedMidi,
      detectedName,
      cents: v.cents === null ? null : Math.round(v.cents * 10) / 10,
      ok,
      timedOut,
      reactionMs: reactionMs === null ? null : Math.round(reactionMs),
      trap: trapTrial,
    };
    results.push(record);
    if (!appendResult(record)) notice.textContent = t('No se pudo guardar el resultado (almacenamiento bloqueado).');

    if (trapTrial) {
      // In a trap trial the correct outcome is rejection.
      feedback.className = `feedback ${ok ? 'bad' : 'good'}`;
      if (ok) {
        feedback.textContent = t('Falso positivo: la app lo aceptó. Esperada {name}, tocaste la trampa ({cents} cent)', { name: target.name, cents: signed(v.cents ?? 0) });
      } else {
        feedback.textContent = detectedName === null
          ? t('Bien: la app lo rechazó (sin detección en {s} s). Esperada {name}', { s: TIMEOUT_S, name: target.name })
          : t('Bien: la app lo rechazó. Esperada {name}, detectada {detected}', { name: target.name, detected: detectedName });
      }
    } else {
      feedback.className = `feedback ${ok ? 'good' : 'bad'}`;
      if (ok) {
        feedback.textContent = t('Correcto: {name} ({cents} cent), {ms} ms', { name: target.name, cents: signed(v.cents ?? 0), ms: Math.round(reactionMs ?? 0) });
      } else if (detectedName === null) {
        feedback.textContent = t('Sin detección en {s} s. Esperada: {name}', { s: TIMEOUT_S, name: target.name });
      } else {
        feedback.textContent = t('Incorrecto. Esperada {name}, detectada {detected} ({cents} cent)', { name: target.name, detected: detectedName, cents: signed(v.cents ?? 0) });
      }
    }
    renderStats();

    if (getSettings().autoAdvance) {
      advanceTimer = window.setTimeout(startTrial, AUTO_ADVANCE_MS);
    }
  }

  app.whenMic((m) => {
    mic = m;
    notice.remove();
    nextBtn.disabled = false;
    startTrial();
  });

  app.pitch.on(({ time, reading }) => {
    if (!listening || !mic) return;
    const elapsed = time - trialStart;
    if (elapsed < SETTLE_S) return;
    readings.push(reading);
    const v = verifyNote(target.midi, readings, { toleranceCents: getSettings().toleranceCents });
    if (v.ok) finish(true, time);
    else if (elapsed >= TIMEOUT_S) finish(false, time);
  });

  nextBtn.addEventListener('click', () => startTrial());
  renderStats();
  showTarget();
}
