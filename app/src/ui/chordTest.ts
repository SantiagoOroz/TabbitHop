import type { MicCapture } from '../audio/mic';
import { FRAME_SIZE } from '../audio/mic';
import { chromaFromSamples } from '../dsp/chroma';
import { CHORD_VOICINGS, mostSimilarChord, PHASE1_CHORDS, type ChordName } from '../music/chords';
import { isRealStrum } from '../music/strum';
import { verifyChord, weakDistinctHint } from '../music/verify';
import { getSettings } from '../settings';
import { appendResult, getLatencyMs, loadResults, type ChordTrialResult } from '../storage';
import { t } from '../i18n';
import { el, percentText, randomItem, type AppContext } from './shared';

/** Chroma is averaged over frames whose centre lies 150-400 ms after the (corrected) onset. */
const WINDOW_START_S = 0.15;
const WINDOW_END_S = 0.4;
const AUTO_ADVANCE_MS = 2500;
const PROTOCOL_TRIALS_PER_CHORD = 5;
const TRAP_TARGET = 0.9;
/** Onsets are ignored for this long after arming, so the button click and the previous chord do not trigger. */
const ARM_DELAY_S = 0.8;
/** Number of pre-onset frames kept for the attack check. */
const PRE_FRAMES = 4;
/** Pre-onset frames must end at least this long before the corrected onset. */
const PRE_MARGIN_S = 0.05;

/** RMS of a frame's samples. */
function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** ASCII diagram of an open shape. Columns: E A D G B e (low to high). */
export function chordDiagram(name: ChordName): string {
  const frets = CHORD_VOICINGS[name];
  const names = ['E', 'A', 'D', 'G', 'B', 'e'];
  const marks = frets.map((f) => (f === null ? 'x' : f === 0 ? 'o' : ' '));
  const maxFret = Math.max(...frets.map((f) => f ?? 0));
  const lines = [`  ${names.join(' ')}`, `  ${marks.join(' ')}`];
  for (let r = 1; r <= maxFret; r++) {
    const row = frets.map((f) => (f === r ? '●' : '·'));
    lines.push(`${r} ${row.join(' ')}`);
  }
  return lines.join('\n');
}

export function mountChordTest(root: HTMLElement, app: AppContext): void {
  let mic: MicCapture | null = null;
  let target: ChordName = randomItem(PHASE1_CHORDS);
  type Phase = 'waiting' | 'capturing' | 'result';
  let phase: Phase = 'waiting';
  let armedAt = 0;
  let onsetCorrected = 0;
  let frames: Float64Array[] = [];
  let advanceTimer: number | undefined;
  let hintTimer: number | undefined;
  let armTextTimer: number | undefined;
  /** Latest RMS gate from the pitch analysis (noise floor based). */
  let currentGate = 0.001;
  /** RMS and centre time of the most recent frames while waiting. */
  let recentRms: { centre: number; rms: number }[] = [];
  /** RMS of the frames inside the analysis window. */
  let windowRms: number[] = [];
  /** RMS of the frames just before the accepted onset. */
  let preRms: number[] = [];
  /** Checkbox state: applies to the next target that is shown. */
  let trapMode = false;
  /** Mode of the current target. */
  let trapTrial = false;

  const results = loadResults().filter((r): r is ChordTrialResult => r.kind === 'chord');

  const label = el('div', { className: 'target-label', text: t('Acorde objetivo') });
  const chordName = el('div', { className: 'target-note' });
  const trapHint = el('div', { className: 'muted' });
  const diagram = el('pre', { className: 'diagram' });
  const status = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const ranking = el('ol', { className: 'ranking' });
  const stats = el('div', { className: 'stats' });
  const trapStats = el('div', { className: 'stats' });
  const perChord = el('div', { className: 'per-chord muted' });
  const skip = el('button', { text: t('Siguiente'), attrs: { type: 'button' } });
  skip.disabled = true;
  const trap = el('input', { attrs: { type: 'checkbox', id: 'trap-chords' } });
  trap.addEventListener('change', () => {
    trapMode = trap.checked;
    next();
  });
  const notice = el('p', { className: 'muted', text: t('Activa el micrófono para empezar.') });

  root.replaceChildren(
    el('h2', { text: t('Prueba de acordes') }),
    el('p', {
      className: 'muted',
      text: t('Toca el acorde con rasgueo limpio cuando aparezca "Esperando el golpe…". Se ignora el primer segundo (para no oír el clic del botón) y los golpes débiles o el ruido.'),
    }),
    el('div', { className: 'target-card' }, [label, chordName, trapHint, diagram]),
    status,
    ranking,
    el('div', { className: 'row' }, [
      skip,
      el('label', { className: 'check' }, [trap, ' ' + t('Modo trampa: tocaré otra cosa a propósito')]),
    ]),
    stats,
    trapStats,
    perChord,
    notice,
  );

  function renderStats(): void {
    const plain = results.filter((r) => !r.trap);
    const okCount = plain.filter((r) => r.ok).length;
    const total = plain.length;
    stats.textContent = t('Aciertos: {ok} de {total} ({pct}). Objetivo ≥ 80 %.', { ok: okCount, total, pct: percentText(okCount, total) });
    const counts = PHASE1_CHORDS.map((c) => {
      const mine = plain.filter((r) => r.target === c);
      const ok = mine.filter((r) => r.ok).length;
      return `${c} ${ok}/${Math.min(mine.length, PROTOCOL_TRIALS_PER_CHORD)}`;
    });
    perChord.textContent = t('Protocolo (5 por acorde): {counts}', { counts: counts.join(' · ') });

    const traps = results.filter((r) => r.trap);
    const rejected = traps.filter((r) => !r.ok).length;
    trapStats.textContent = t('Rechazo de trampas: {rejected} de {total} ({pct}). Objetivo ≥ {target} %.', {
      rejected,
      total: traps.length,
      pct: percentText(rejected, traps.length),
      target: Math.round(TRAP_TARGET * 100),
    });
  }

  /** (Re)starts the 8 s hint shown while nothing is detected. */
  function armHintTimer(): void {
    clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => {
      if (phase === 'waiting') {
        status.textContent = t('No detecto golpes. Revisa el micrófono, sube el volumen y toca más fuerte.');
      }
    }, 8000);
  }

  function setTarget(c: ChordName): void {
    clearTimeout(advanceTimer);
    target = c;
    trapTrial = trapMode;
    chordName.textContent = c;
    trapHint.textContent = trapTrial
      ? t('Trampa: toca a propósito {chord}. La app debe rechazarlo.', { chord: mostSimilarChord(c) })
      : '';
    diagram.textContent = chordDiagram(c);
    ranking.replaceChildren();
    status.className = 'feedback';
    status.textContent = t('Preparando…');
    skip.disabled = true;
    phase = 'waiting';
    recentRms = [];
    armedAt = (mic ? mic.context.currentTime : 0) + ARM_DELAY_S;
    clearTimeout(armTextTimer);
    armTextTimer = window.setTimeout(() => {
      if (phase === 'waiting') status.textContent = t('Esperando el golpe…');
    }, ARM_DELAY_S * 1000);
    armHintTimer();
  }

  function next(): void {
    setTarget(randomItem(PHASE1_CHORDS.filter((c) => c !== target)));
  }

  function finalize(): void {
    phase = 'result';
    clearTimeout(hintTimer);
    const { chordMargin } = getSettings();
    if (frames.length === 0) {
      status.textContent = t('No se capturó audio suficiente. Repite el golpe.');
      phase = 'waiting';
      armedAt = (mic ? mic.context.currentTime : 0) + ARM_DELAY_S;
      return;
    }
    const strum = isRealStrum(windowRms, preRms, currentGate);
    if (!strum.ok) {
      // Not a strum: record nothing and keep listening for a new onset.
      phase = 'waiting';
      armedAt = mic ? mic.context.currentTime : 0;
      status.className = 'feedback';
      status.textContent =
        strum.reason === 'no-attack'
          ? t('No detecté un golpe nuevo. Apaga las cuerdas y rasguea de nuevo.')
          : t('Eso no pareció un rasgueo (muy débil o ruido). Toca el acorde con fuerza.');
      armHintTimer();
      return;
    }
    const v = verifyChord(target, frames, { margin: chordMargin });
    const top = v.scores[0];
    const expectedScore = v.scores[v.rank - 1].score;
    const record: ChordTrialResult = {
      kind: 'chord',
      timestamp: new Date().toISOString(),
      target,
      top1: top.chord,
      top3: v.scores.slice(0, 3).map((s) => ({ chord: s.chord, score: Math.round(s.score * 1000) / 1000 })),
      expectedScore: Math.round(expectedScore * 1000) / 1000,
      rank: v.rank,
      ok: v.ok,
      trap: trapTrial,
    };
    results.push(record);
    if (!appendResult(record)) notice.textContent = t('No se pudo guardar el resultado (almacenamiento bloqueado).');

    if (trapTrial) {
      // In a trap trial the correct outcome is rejection.
      status.className = `feedback ${v.ok ? 'bad' : 'good'}`;
      status.textContent = v.ok
        ? t('Falso positivo: la app lo aceptó. Esperado {target} (puesto {rank}), tocaste la trampa', { target, rank: v.rank })
        : t('Bien: la app lo rechazó. Esperado {target}, mejor candidato {top}', { target, top: top.chord });
    } else {
      status.className = `feedback ${v.ok ? 'good' : 'bad'}`;
      status.textContent = v.ok
        ? t('Correcto: {target} (puesto {rank}, margen aceptado {margin})', { target, rank: v.rank, margin: chordMargin })
        : t('Fallo: esperado {target}, mejor candidato {top}', { target, top: top.chord }) + (v.weakDistinct ? `. ${weakDistinctHint(target, v.weakDistinct)}` : '');
    }
    ranking.replaceChildren(
      ...v.scores.slice(0, 3).map((s) =>
        el('li', { text: `${s.chord}  ${s.score.toFixed(3)}` }),
      ),
    );
    renderStats();
    skip.disabled = false;
    if (getSettings().autoAdvance) advanceTimer = window.setTimeout(next, AUTO_ADVANCE_MS);
  }

  app.pitch.on((ev) => {
    currentGate = ev.gate;
  });

  app.whenMic((m) => {
    mic = m;
    notice.remove();
    skip.disabled = false;
    m.onsets.on((time) => {
      if (phase !== 'waiting' || time < armedAt) return;
      // Calibrated input latency: the onset happened earlier than it was detected.
      onsetCorrected = time - getLatencyMs() / 1000;
      preRms = recentRms
        .filter((f) => f.centre < onsetCorrected - PRE_MARGIN_S)
        .map((f) => f.rms);
      frames = [];
      windowRms = [];
      phase = 'capturing';
      status.className = 'feedback';
      status.textContent = t('Analizando…');
    });
    m.frames.on((frame) => {
      const centre = frame.time - (FRAME_SIZE - 1) / 2 / m.sampleRate;
      if (phase === 'waiting') {
        recentRms.push({ centre, rms: rmsOf(frame.samples) });
        if (recentRms.length > PRE_FRAMES) recentRms.shift();
        return;
      }
      if (phase !== 'capturing') return;
      if (centre > onsetCorrected + WINDOW_END_S) {
        finalize();
        return;
      }
      if (centre >= onsetCorrected + WINDOW_START_S) {
        frames.push(chromaFromSamples(frame.samples, m.sampleRate, getSettings().a4));
        windowRms.push(rmsOf(frame.samples));
      }
    });
    setTarget(target);
  });

  skip.addEventListener('click', () => next());
  renderStats();
  setTarget(target);
}
