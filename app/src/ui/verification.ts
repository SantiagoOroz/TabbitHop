/**
 * "Verificación" tab: a guided protocol that records the audio of every attempt, runs the app's
 * live detector AND an independent check on the clip, and says who was wrong (app, player, none).
 */
import { ClipBuffer } from '../audio/clipBuffer';
import { FRAME_SIZE, type MicCapture } from '../audio/mic';
import { encodeWav16 } from '../audio/wavEncode';
import { db, requestPersistentStorage } from '../db';
import { chromaFromSamples } from '../dsp/chroma';
import { clopperPearsonUpper, trialsStillNeeded } from '../dsp/stats';
import { makeZip } from '../export/zipStore';
import { CHORD_VOICINGS, type ChordName } from '../music/chords';
import { midiToName } from '../music/notes';
import { isRealStrum } from '../music/strum';
import { verifyChord, verifyNote, weakDistinctHint } from '../music/verify';
import type { DiagTrial } from '../practice/diagTypes';
import { analyzeChord, analyzeNote, classifyTrial, type SelfLabel, type Verdict } from '../practice/oracle';
import { buildPlan, CATEGORY_LABEL, MODES, type Category, type Mode, type PlanItem } from '../practice/protocol';
import { getSettings } from '../settings';
import { getLatencyMs } from '../storage';
import { t } from '../i18n';
import { chordDiagram } from './chordTest';
import { el, type AppContext } from './shared';

/** Ignore onsets this long after arming by the button (its click); arming by timer or voice waits less. */
const ARM_DELAY_S = 0.8;
const ARM_DELAY_QUIET_S = 0.15;
/** Frames of RMS history kept (~1 s at a 1024-sample hop). */
const RMS_HISTORY = 48;
const PRE_S = 1.5;
const POST_S = 2.0;
const WINDOW_START_S = 0.15;
const WINDOW_END_S = 0.4;
const NOTE_WINDOW_S = 1.0;
const TIMEOUT_S = 15;
const PRIMER_GAP_S = 0.5;

const SOLFEO: Record<string, string> = { E: t('Mi'), A: t('La'), D: t('Re'), C: t('Do'), G: t('Sol') };
/** "E" -> "E" with how it is said ("Mi") and "m" -> "menor" explained only once on screen. */
function chordEs(c: string): string {
  const root = c.replace('m', '');
  const minor = c.endsWith('m') ? t(' menor') : '';
  return t('{c}  (se lee «{note}{minor}»)', { c, note: SOLFEO[root] ?? root, minor });
}
/** Plain-words fingering: which strings to press where, which ring open, which to leave out. */
function fingering(c: ChordName): string {
  const frets = CHORD_VOICINGS[c];
  const strings = [6, 5, 4, 3, 2, 1];
  const press: string[] = [];
  const open: number[] = [];
  const skip: number[] = [];
  frets.forEach((f, i) => {
    if (f === null) skip.push(strings[i]);
    else if (f === 0) open.push(strings[i]);
    else press.push(t('cuerda {s} traste {f}', { s: strings[i], f }));
  });
  const parts = [t('Dedos: {list}', { list: press.join(', ') })];
  if (open.length) parts.push(t('al aire: {list}', { list: open.join(', ') }));
  parts.push(skip.length ? t('NO toques la {list}', { list: skip.join(t(' ni la ')) }) : t('las 6 cuerdas suenan'));
  return parts.join(' · ');
}
const STRING_ES = ['', t('1, la más fina'), '2', '3', '4', '5', t('6, la más gruesa')];

const VERDICT_TEXT: Record<Verdict, string> = {
  correct: t('Todo bien: la app y el audio coinciden'),
  app_fn: t('ERROR DE LA APP: el audio estaba bien y la app lo rechazó'),
  app_fp: t('ERROR DE LA APP: el audio estaba mal y la app lo aceptó'),
  app_carry: t('ERROR DE LA APP: lo tocaste bien, pero detectó el acorde anterior'),
  user: t('Error tuyo: el audio no contiene lo pedido (la app rechazó bien)'),
  ambiguous: t('Ambiguo: el análisis del audio no es seguro. Dinos si tocaste bien o mal'),
};

const sessionId = (): string => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

function rmsOf(s: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
  return Math.sqrt(sum / s.length);
}

/** First 256-sample block whose level reaches half of the loudest one (onset estimate when the app saw none). */
function onsetByEnergy(clip: Float32Array): number {
  const B = 256;
  const levels: number[] = [];
  for (let i = 0; i + B <= clip.length; i += B) levels.push(rmsOf(clip.subarray(i, i + B)));
  const max = Math.max(0, ...levels);
  const k = levels.findIndex((l) => l >= max * 0.5);
  return Math.max(0, k) * B;
}

function download(name: string, data: Uint8Array | string, type: string): void {
  const blob = new Blob([data as BlobPart], { type });
  const a = el('a', { attrs: { href: URL.createObjectURL(blob), download: name } });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function mountVerification(root: HTMLElement, app: AppContext): void {
  let mode: Mode = 'rapida';
  let plan: PlanItem[] = [];
  let planIdx = 0;
  let session = sessionId();
  let mic: MicCapture | null = null;
  let clips: ClipBuffer | null = null;

  type Phase = 'idle' | 'ready' | 'waiting' | 'capturing';
  let phase: Phase = 'idle';
  let item: PlanItem | null = null;
  let armedAt = 0;
  let primerT: number | null = null;
  let onsetT = 0;
  /** Recent frames (every phase): level, and chroma while a chord item is up, so a capture can restart retroactively. */
  let recentRms: { centre: number; rms: number; chroma: Float64Array | null }[] = [];
  /** Onsets that arrived while capturing (a noise just before the real strum starts the capture too early). */
  let laterOnsets: number[] = [];
  /** The attack check of the current capture already ran (at WINDOW_END_S). */
  let attackChecked = false;
  /** The current capture is the first chord of a transition (the "before"), not the one judged. */
  let capturingPrimer = false;
  let preRms: number[] = [];
  let windowRms: number[] = [];
  let chromaFrames: Float64Array[] = [];
  let readings: { t: number; freq: number; clarity: number }[] = [];
  let gate = 0.001;
  type AppVerdict = { ok: boolean; top1: string | null; scores: { chord: string; score: number }[]; detectedMidi: number | null; cents: number | null };
  let appVerdict: AppVerdict | null = null;
  let lastId: number | null = null;
  /** Why the live detector rejected the last chord, when it was the note that tells two chords apart. */
  let appHint: string | null = null;
  let timeoutTimer: number | undefined;
  let countdownTimer: number | undefined;

  /** A captured attempt whose audio is still being recorded (the clip runs POST_S past the onset). */
  interface Pending {
    item: PlanItem;
    onsetT: number;
    primerT: number | null;
    noOnset: boolean;
    preRms: number[];
    windowRms: number[];
    readings: { t: number; freq: number; clarity: number }[];
    appVerdict: AppVerdict | null;
    appHint: string | null;
    gate: number;
  }
  /** Attempts already judged live; the next one is shown while their audio finishes recording. */
  let pending: Pending[] = [];

  const modeSelect = el(
    'select',
    { attrs: { 'aria-label': t('Modo del protocolo') } },
    (Object.keys(MODES) as Mode[]).map((m) => el('option', { text: MODES[m].label, attrs: { value: m } })),
  );
  modeSelect.addEventListener('change', () => {
    mode = modeSelect.value as Mode;
    void renderTable();
  });
  const voiceCheck = el('input', { attrs: { type: 'checkbox', id: 'vf-voice' } });
  const countdownSelect = el(
    'select',
    { attrs: { 'aria-label': t('Segundos para poner los dedos') } },
    [2, 3, 5, 10].map((n) => el('option', { text: t('{n} s', { n }), attrs: { value: String(n) } })),
  );
  countdownSelect.value = '3';
  const voiceNote = el('p', { className: 'muted small' });
  const startBtn = el('button', { className: 'primary', text: t('Empezar protocolo'), attrs: { type: 'button' } });
  const noReactBtn = el('button', { text: t('Toqué y la app no reaccionó'), attrs: { type: 'button' } });
  const readyBtn = el('button', { className: 'primary big-button', text: t('¡Listo, escuchar!'), attrs: { type: 'button' } });
  const skipBtn = el('button', { text: t('Saltar este'), attrs: { type: 'button' } });
  const exportBtn = el('button', { text: t('Exportar ZIP (JSON + audios)'), attrs: { type: 'button' } });
  const clearBtn = el('button', { className: 'danger', text: t('Borrar datos de verificación'), attrs: { type: 'button' } });
  const goodBtn = el('button', { text: t('Toqué bien'), attrs: { type: 'button' } });
  const badBtn = el('button', { text: t('Toqué mal'), attrs: { type: 'button' } });
  const progress = el('p', { className: 'muted' });
  const instruction = el('div', { className: 'target-note' });
  const detail = el('div', { className: 'muted' });
  const status = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const prevTitle = el('h3', { text: t('Intento anterior') });
  const prevStatus = el('div', { className: 'feedback', attrs: { 'aria-live': 'polite' } });
  const diagrams = el('div', { className: 'row' });
  const analysis = el('pre', { className: 'diagram' });
  const labelRow = el('div', { className: 'row' }, [goodBtn, badBtn, el('span', { className: 'muted small', text: ' ' + t('(solo cuenta si el análisis del audio dudó)') })]);
  const table = el('div');
  const notice = el('p', { className: 'muted', text: t('Activa el micrófono para empezar.') });
  [noReactBtn, skipBtn, readyBtn].forEach((b) => (b.disabled = true));
  labelRow.hidden = true;
  const prevBox = el('div', { className: 'target-card' }, [prevTitle, prevStatus, analysis, labelRow]);
  prevBox.hidden = true;

  root.replaceChildren(
    el('h2', { text: t('Verificación de la detección') }),
    el('p', {
      className: 'muted',
      text: t('Guarda el audio de cada intento y lo analiza con otro método (una FFT larga por cuerda). Así se ve, en cada fallo, si se equivocó la app o tú. Congela la versión y los ajustes mientras lo haces.'),
    }),
    el('div', { className: 'row' }, [el('label', {}, [t('Modo:') + ' ', modeSelect]), startBtn]),
    el('div', { className: 'row' }, [
      el('label', {}, [t('Tiempo para poner los dedos:') + ' ', countdownSelect]),
      el('label', { className: 'check' }, [voiceCheck, ' ' + t('Control por voz (di «listo», «saltar», «bien», «mal»)')]),
    ]),
    voiceNote,
    progress,
    el('div', { className: 'target-card' }, [instruction, detail, diagrams]),
    el('div', { className: 'row' }, [readyBtn]),
    status,
    el('div', { className: 'row' }, [noReactBtn, skipBtn]),
    prevBox,
    el('p', { className: 'muted small', text: t('Sin apuro: la app te da unos segundos para poner los dedos y luego escucha sola. En cuanto oye el golpe pasa al siguiente; el resultado del anterior aparece debajo cuando termina de grabarlo. Los diagramas: columnas de la cuerda más gruesa (E) a la más fina (e); ● = dónde poner el dedo y en qué traste; o = al aire; x = no la toques.') }),
    el('h3', { text: t('Estado por categoría') }),
    table,
    el('div', { className: 'row' }, [exportBtn, clearBtn]),
    notice,
  );

  // ------------------------------------------------------------------ results table
  async function renderTable(): Promise<void> {
    const all = await db.diagTrials.toArray();
    const maxRate = MODES[mode].maxRate;
    const head = el('tr', {}, [
      t('Categoría'), t('Válidos'), t('Errores app'), t('Errores tuyos'), t('Ambiguos'), t('Error app (máx. 95 %)'), t('Estado'),
    ].map((h) => el('th', { text: h })));
    const rows = (Object.keys(CATEGORY_LABEL) as Category[]).map((cat) => {
      const mine = all.filter((t) => t.category === cat);
      const amb = mine.filter((t) => t.verdict === 'ambiguous').length;
      const valid = mine.length - amb;
      const fn = mine.filter((t) => t.verdict === 'app_fn').length;
      const fp = mine.filter((t) => t.verdict === 'app_fp').length;
      const carry = mine.filter((t) => t.verdict === 'app_carry').length;
      const user = mine.filter((t) => t.verdict === 'user').length;
      const errors = fn + fp + carry;
      const upper = clopperPearsonUpper(errors, valid);
      let state: string;
      if (valid === 0) state = t('sin datos');
      else if (upper <= maxRate) state = t('✔ suficiente');
      else if (errors >= 3 && errors / valid > maxRate) state = t('✖ arreglar la app');
      else {
        const need = trialsStillNeeded(errors, valid, maxRate);
        state = need === null ? t('✖ no alcanza: arreglar la app') : t('faltan ~{n} intentos', { n: need });
      }
      if (mine.length > 0 && amb / mine.length > 0.15) state += ' · ' + t('demasiados ambiguos (>15 %)');
      return el('tr', {}, [
        CATEGORY_LABEL[cat],
        String(valid),
        errors ? t('{n} (falso neg. {fn}, falso pos. {fp}, arrastre {carry})', { n: errors, fn, fp, carry }) : String(errors),
        String(user),
        String(amb),
        valid ? `${Math.round(upper * 100)} %` : '—',
        state,
      ].map((tx) => el('td', { text: tx })));
    });
    table.replaceChildren(
      el('table', { className: 'results-table' }, [el('thead', {}, [head]), el('tbody', {}, rows)]),
      el('p', { className: 'muted small', text: t('Criterio: el error real de la app, con 95 % de confianza, queda por debajo de {pct} %. Los ambiguos no cuentan.', { pct: Math.round(maxRate * 100) }) }),
    );
  }

  // ------------------------------------------------------------------ trial flow
  function addDiagram(chord: ChordName, title: string): void {
    diagrams.append(el('div', {}, [el('div', { className: 'muted small', text: title }), el('pre', { className: 'diagram', text: chordDiagram(chord) }), el('div', { className: 'small', text: fingering(chord) })]));
  }

  function describeItem(it: PlanItem): void {
    const label = CATEGORY_LABEL[it.category];
    diagrams.replaceChildren();
    if (it.kind === 'note') {
      const where = it.fret === 0 ? t('al aire') : t('traste {fret}', { fret: String(it.fret) });
      instruction.textContent = t('Cuerda {string}, {where}', { string: String(it.string), where });
      detail.textContent = it.fret === 0
        ? t('{label}. Toca solo la cuerda {string} ({str}) AL AIRE, sin apretar ningún traste. Una vez, y déjala sonar. (Suena la nota {note}.)', { label, string: String(it.string), str: STRING_ES[it.string ?? 1], note: String(it.expected) })
        : t('{label}. Aprieta la cuerda {string} ({str}) en el traste {fret} y púntea una vez; déjala sonar. (Suena la nota {note}.)', { label, string: String(it.string), str: STRING_ES[it.string ?? 1], fret: String(it.fret), note: String(it.expected) });
    } else if (it.category === 'transicion') {
      instruction.textContent = t('{a} → {b}', { a: chordEs(it.prev ?? ''), b: chordEs(it.expected) });
      detail.textContent = t('{label}. Primero rasguea {prev} y déjalo sonar. Luego cambia a {chord} y rasguea SIN apagar las cuerdas (lo ideal: en menos de 3 segundos; no pasa nada si tardas más).', { label, prev: String(it.prev), chord: it.expected });
      addDiagram(it.prev as ChordName, t('Primero: {chord}', { chord: String(it.prev) }));
      addDiagram(it.expected as ChordName, t('Después: {chord}', { chord: it.expected }));
    } else if (it.category === 'trampa') {
      instruction.textContent = t('Toca {chord}', { chord: chordEs(it.played ?? '') });
      detail.textContent = t('{label}. La app cree que vas a tocar {expected}; toca {played} a propósito y comprobamos que lo rechace. Apaga las cuerdas antes de rasguear.', { label, expected: it.expected, played: String(it.played) });
      addDiagram(it.played as ChordName, t('Toca: {chord}', { chord: String(it.played) }));
    } else {
      instruction.textContent = chordEs(it.expected);
      detail.textContent = t('{label}. Apaga las cuerdas con la mano y rasguea las cuerdas con una sola pasada, sin prisa.', { label });
      addDiagram(it.expected as ChordName, t('Postura de {chord}', { chord: it.expected }));
    }
  }

  function startItem(): void {
    clearTimeout(timeoutTimer);
    if (planIdx >= plan.length) {
      phase = 'idle';
      instruction.textContent = t('Protocolo completo');
      detail.textContent = '';
      status.textContent = t('Revisa la tabla y exporta el ZIP si quieres analizarlo con otra herramienta.');
      progress.textContent = t('{done} de {total}', { done: plan.length, total: plan.length });
      [noReactBtn, skipBtn, readyBtn].forEach((b) => (b.disabled = true));
      return;
    }
    item = plan[planIdx];
    progress.textContent = t('Intento {n} de {total}', { n: planIdx + 1, total: plan.length });
    describeItem(item);
    status.className = 'feedback';
    skipBtn.disabled = false;
    noReactBtn.disabled = true;
    readyBtn.disabled = false;
    phase = 'ready';
    let left = Number(countdownSelect.value);
    const tick = (): void => {
      if (phase !== 'ready') return;
      const hint = voiceCheck.checked ? t('di «listo» para empezar ya') : t('o pulsa «¡Listo, escuchar!»');
      status.textContent = t('Pon los dedos con calma. Empiezo a escuchar en {s} s ({hint}).', { s: left, hint });
      if (left <= 0) {
        arm(true);
        return;
      }
      left--;
      countdownTimer = window.setTimeout(tick, 1000);
    };
    clearTimeout(countdownTimer);
    tick();
  }

  /** Starts listening for the current item (only after the player says they are ready). */
  function arm(byTimer = false): void {
    if (!item || phase !== 'ready') return;
    clearTimeout(countdownTimer);
    readyBtn.disabled = true;
    noReactBtn.disabled = false;
    status.textContent = t('Preparando…');
    phase = 'waiting';
    primerT = null;
    preRms = [];
    windowRms = [];
    chromaFrames = [];
    readings = [];
    appVerdict = null;
    appHint = null;
    const now = mic?.context.currentTime ?? 0;
    // Do not listen before the previous attempt's clip (onset + POST_S) is recorded, so they do not mix.
    const prevEnd = Math.max(0, ...pending.map((p) => p.onsetT + POST_S));
    armedAt = Math.max(now + (byTimer ? ARM_DELAY_QUIET_S : ARM_DELAY_S), prevEnd);
    window.setTimeout(() => {
      if (phase === 'waiting') status.textContent = item?.prev && primerT === null ? t('Esperando {prev}…', { prev: item.prev }) : t('Esperando el golpe…');
    }, (armedAt - now) * 1000);
    timeoutTimer = window.setTimeout(() => {
      if (phase === 'waiting') status.textContent = t('Todavía no detecto ningún golpe. Si ya tocaste y no pasó nada, pulsa «Toqué y la app no reaccionó»; si no, sigo esperando.');
    }, TIMEOUT_S * 1000);
  }

  /** Verdict of the live detector, computed WINDOW_END_S after the onset (same rules as the chord and note tests). */
  function computeAppVerdict(): void {
    if (!item) return;
    const { chordMargin, toleranceCents } = getSettings();
    if (item.kind === 'chord') {
      const v = verifyChord(item.expected as ChordName, chromaFrames, { margin: chordMargin });
      appHint = v.weakDistinct ? weakDistinctHint(item.expected as ChordName, v.weakDistinct) : null;
      appVerdict = {
        ok: v.ok,
        top1: v.scores[0]?.chord ?? null,
        scores: v.scores.slice(0, 5).map((s) => ({ chord: s.chord, score: Math.round(s.score * 1000) / 1000 })),
        detectedMidi: null,
        cents: null,
      };
    } else {
      const v = verifyNote(item.midi ?? 0, readings, { toleranceCents });
      appVerdict = {
        ok: v.ok,
        top1: v.detectedMidi === null ? null : midiToName(v.detectedMidi),
        scores: [],
        detectedMidi: v.detectedMidi,
        cents: v.cents === null ? null : Math.round(v.cents * 10) / 10,
      };
    }
  }

  /** Freezes the current attempt (its live verdict included) and moves on to the next item at once. */
  function handOff(noOnset: boolean): void {
    if (!item || !mic) return;
    if (noOnset) onsetT = mic.context.currentTime;
    pending.push({
      item, onsetT, primerT, noOnset, preRms, windowRms, readings, appVerdict, appHint, gate,
    });
    if (noOnset) void finish(pending.pop()!);
    if (pending.length > 0) {
      prevBox.hidden = false;
      prevTitle.textContent = t('Intento anterior: {item}', { item: describeShort(pending[pending.length - 1].item) });
      prevStatus.className = 'feedback';
      prevStatus.textContent = t('Terminando de grabar y analizando…');
      analysis.textContent = '';
      labelRow.hidden = true;
    }
    goNext();
  }

  function describeShort(it: PlanItem): string {
    if (it.kind === 'note') return t('cuerda {string}, {where}', { string: String(it.string), where: it.fret === 0 ? t('al aire') : t('traste {fret}', { fret: String(it.fret) }) });
    if (it.category === 'transicion') return `${it.prev} → ${it.expected}`;
    if (it.category === 'trampa') return t('{played} (trampa de {expected})', { played: String(it.played), expected: it.expected });
    return it.expected;
  }

  async function finish(p: Pending): Promise<void> {
    if (!mic || !clips) return;
    const { item: it, noOnset, onsetT } = p;
    const sr = mic.sampleRate;
    const end = noOnset ? onsetT : mic.context.currentTime;
    const t0 = noOnset ? end - 6 : onsetT - PRE_S;
    const t1 = noOnset ? end : onsetT + POST_S;
    const { samples, start } = clips.extract(Math.max(0, t0), t1);
    const onsetIdx = noOnset ? onsetByEnergy(samples) : Math.round((onsetT - start) * sr);
    const a4 = getSettings().a4;

    let oracle: DiagTrial['oracle'];
    let good: boolean | null;
    let attack = Infinity;
    if (it.kind === 'chord') {
      const o = analyzeChord(samples, sr, onsetIdx, it.expected as ChordName, it.prev, a4);
      good = o.good;
      attack = o.attackRatio;
      oracle = {
        good, ratios: o.ratios.map((r) => (r === null ? null : Math.round(r * 10) / 10)),
        missingStrings: o.missing, uncertainStrings: o.uncertain,
        extraRatio: Math.round(o.extraRatio * 100) / 100, attackRatio: Number.isFinite(o.attackRatio) ? Math.round(o.attackRatio * 100) / 100 : null,
        prevResidual: o.prevResidual === null ? null : Math.round(o.prevResidual * 100) / 100,
        peakFreq: null, cents: null, dominantMidi: null,
      };
    } else {
      const o = analyzeNote(samples, sr, onsetIdx, it.midi ?? 0, a4);
      good = o.good;
      oracle = {
        good, ratios: [], missingStrings: [], uncertainStrings: [], extraRatio: null, attackRatio: null, prevResidual: null,
        peakFreq: o.peakFreq === null ? null : Math.round(o.peakFreq * 10) / 10,
        cents: o.cents === null ? null : Math.round(o.cents * 10) / 10, dominantMidi: o.dominantMidi,
      };
    }

    const app = p.appVerdict ?? { ok: false, top1: null, scores: [], detectedMidi: null, cents: null };
    const verdict = classifyTrial({
      appOk: app.ok, appTop1: app.top1, expected: it.expected, prev: it.prev,
      category: it.category, good, attackRatio: attack, selfLabel: null,
    });
    const s = getSettings();
    const record: DiagTrial = {
      sessionId: session,
      timestamp: new Date().toISOString(),
      category: it.category, kind: it.kind, expected: it.expected, prev: it.prev, played: it.played,
      string: it.string, fret: it.fret, sampleRate: sr, latencyMs: getLatencyMs(),
      settings: { chordMargin: s.chordMargin, toleranceCents: s.toleranceCents, clarityThreshold: s.clarityThreshold, gate: p.gate },
      onsetIdx, noOnset,
      primerGapS: p.primerT === null || noOnset ? null : Math.round((onsetT - p.primerT) * 100) / 100,
      app: {
        ...app,
        readings: p.readings.slice(0, 60).map((r) => ({ t: Math.round((r.t - onsetT) * 1000) / 1000, freq: Math.round(r.freq * 10) / 10, clarity: Math.round(r.clarity * 100) / 100 })),
        preRms: p.preRms.map((x) => Math.round(x * 1e5) / 1e5),
        windowRms: p.windowRms.map((x) => Math.round(x * 1e5) / 1e5),
      },
      oracle, selfLabel: null, verdict,
      audio: new Blob([encodeWav16(samples, sr) as BlobPart], { type: 'audio/wav' }),
    };
    lastId = await db.diagTrials.add(record);
    prevTitle.textContent = t('Intento anterior: {item}', { item: describeShort(it) });
    showResult(record, noOnset, p.appHint);
    await renderTable();
  }

  function showResult(r: DiagTrial, noOnset: boolean, hint: string | null): void {
    const bad = r.verdict === 'app_fn' || r.verdict === 'app_fp' || r.verdict === 'app_carry';
    prevBox.hidden = false;
    prevStatus.className = `feedback ${r.verdict === 'correct' ? 'good' : bad ? 'bad' : ''}`;
    prevStatus.textContent = VERDICT_TEXT[r.verdict];
    const verdictWord = noOnset ? t('no detectó ningún golpe') : r.app.ok ? t('aceptó') : t('rechazó');
    const best = r.app.top1 ? ' ' + t('(mejor candidato {top})', { top: r.app.top1 }) : '';
    const lines = [t('App: {result}', { result: verdictWord }) + best];
    if (r.kind === 'chord') {
      const names = ['E', 'A', 'D', 'G', 'B', 'e'];
      const strings = r.oracle.ratios.map((x, i) => (x === null ? `${names[i]}:-` : `${names[i]}:${r.oracle.missingStrings.includes(6 - i) ? '✗' : r.oracle.uncertainStrings.includes(6 - i) ? '?' : '✓'}`));
      lines.push(t('Audio, cuerdas: {strings}', { strings: strings.join(' ') }));
      const similar = r.oracle.prevResidual !== null ? '  ·  ' + t('parecido al anterior: {v}', { v: r.oracle.prevResidual }) : '';
      lines.push(t('Notas ajenas: {extra} %  ·  ataque nuevo: {attack}×{similar}', { extra: Math.round((r.oracle.extraRatio ?? 0) * 100), attack: r.oracle.attackRatio ?? '—', similar }));
      if (hint && !noOnset) lines.push(hint);
      if (r.app.scores.length) lines.push(t('Ranking app: {list}', { list: r.app.scores.slice(0, 3).map((s) => `${s.chord} ${s.score}`).join(' · ') }));
    } else {
      lines.push(t('Audio: pico a {freq} Hz ({cents} cents), nota dominante {note}', {
        freq: r.oracle.peakFreq ?? '—',
        cents: r.oracle.cents ?? '—',
        note: r.oracle.dominantMidi === null ? '—' : midiToName(r.oracle.dominantMidi),
      }));
      const appNote = r.app.detectedMidi === null ? t('sin nota') : midiToName(r.app.detectedMidi);
      lines.push(t('App: {note}', { note: appNote }) + (r.app.cents === null ? '' : ` (${r.app.cents} cents)`));
    }
    analysis.textContent = lines.join('\n');
    labelRow.hidden = r.verdict !== 'ambiguous';
  }

  function goNext(): void {
    clearTimeout(countdownTimer);
    clearTimeout(timeoutTimer);
    planIdx++;
    startItem();
  }

  async function setLabel(label: SelfLabel): Promise<void> {
    if (lastId === null) return;
    const r = await db.diagTrials.get(lastId);
    if (!r) return;
    const attack = r.oracle.attackRatio ?? Infinity;
    r.selfLabel = label;
    r.verdict = classifyTrial({
      appOk: r.app.ok, appTop1: r.app.top1, expected: r.expected, prev: r.prev,
      category: r.category, good: r.oracle.good, attackRatio: attack, selfLabel: label,
    });
    await db.diagTrials.put(r);
    showResult(r, r.noOnset, null);
    await renderTable();
  }

  // ------------------------------------------------------------------ audio hooks
  app.pitch.on((ev) => {
    gate = ev.gate;
    if (phase === 'capturing' && item?.kind === 'note' && ev.reading && ev.time >= onsetT) {
      readings.push({ t: ev.time, freq: ev.reading.freq, clarity: ev.reading.clarity });
    }
  });

  /** Starts (or restarts) the capture of the current item at onset time t (detector clock). */
  function startCapture(t: number): void {
    onsetT = t - getLatencyMs() / 1000;
    // The 4 frames just before the onset (the history is kept in every phase, so this is rarely empty).
    preRms = recentRms.filter((f) => f.centre < onsetT - 0.05).slice(-4).map((f) => f.rms);
    windowRms = [];
    chromaFrames = [];
    attackChecked = false;
  }

  app.whenMic((m) => {
    mic = m;
    clips = new ClipBuffer(m.sampleRate, 14);
    notice.remove();
    m.rawChunks.on((c) => {
      clips?.push(c);
      const ready = pending.filter((p) => c.time >= p.onsetT + POST_S);
      if (ready.length) {
        pending = pending.filter((p) => !ready.includes(p));
        for (const p of ready) void finish(p);
      }
    });
    m.onsets.on((time) => {
      if (phase === 'capturing' && !attackChecked) {
        laterOnsets.push(time);
        return;
      }
      if (phase !== 'waiting' || !item || time < armedAt) return;
      if (primerT !== null && time < primerT + PRIMER_GAP_S) return;
      startCapture(time);
      readings = [];
      laterOnsets = [];
      capturingPrimer = item.category === 'transicion' && primerT === null;
      phase = 'capturing';
      status.textContent = t('Escuchando…');
    });
    m.frames.on((frame) => {
      const centre = frame.time - (FRAME_SIZE - 1) / 2 / m.sampleRate;
      const rms = rmsOf(frame.samples);
      const chroma = item?.kind === 'chord' && phase !== 'ready' ? chromaFromSamples(frame.samples, m.sampleRate, getSettings().a4) : null;
      recentRms.push({ centre, rms, chroma });
      if (recentRms.length > RMS_HISTORY) recentRms.shift();
      if (phase !== 'capturing' || !item) return;
      if (centre >= onsetT + WINDOW_START_S && centre <= onsetT + WINDOW_END_S) {
        if (chroma) chromaFrames.push(chroma);
        windowRms.push(rms);
      }
      if (!attackChecked && centre > onsetT + WINDOW_END_S) {
        attackChecked = true;
        // A quiet window is not a strum, and neither is a level that does not rise over what rang
        // just before: the onset detector re-fires ~0.5 s into the decay of a strum or note, and noise
        // (touching the strings while placing the fingers) fires it too. A real new strum over a
        // still-ringing chord rises well above 1.5x (measured 5x to 170x).
        let strum = isRealStrum(windowRms, preRms, gate);
        // Started on a noise just before the real strum: restart on the later onset, from the history.
        for (const t2 of laterOnsets.splice(0)) {
          if (strum.ok) break;
          if (primerT !== null && t2 < primerT + PRIMER_GAP_S) continue;
          startCapture(t2);
          for (const f of recentRms) {
            if (f.centre >= onsetT + WINDOW_START_S && f.centre <= onsetT + WINDOW_END_S) {
              if (f.chroma) chromaFrames.push(f.chroma);
              windowRms.push(f.rms);
            }
          }
          readings = readings.filter((r) => r.t >= onsetT);
          if (centre <= onsetT + WINDOW_END_S) return; // window not complete yet: check again later
          attackChecked = true;
          strum = isRealStrum(windowRms, preRms, gate);
        }
        if (!strum.ok) {
          phase = 'waiting';
          armedAt = m.context.currentTime;
          const what = item.kind === 'note' ? t('la nota') : capturingPrimer ? item.prev : item.expected;
          if (strum.reason === 'no-attack') {
            status.textContent = item.category === 'transicion' && primerT !== null
              ? t('Sigo esperando: cambia a {chord} y rasguea (sin prisa).', { chord: item.expected })
              : t('No oí un golpe nuevo (quizá tocaste antes de que empezara a escuchar). Toca {what} otra vez.', { what: String(what) });
          } else if (item.category === 'transicion' && primerT !== null) {
            status.textContent = t('Sigo esperando: cambia a {chord} y rasguea.', { chord: item.expected });
          } else {
            status.textContent = item.kind === 'note' ? t('Eso fue muy débil o ruido. Toca la nota con más fuerza.') : t('Eso fue muy débil o ruido. Rasguea con más fuerza.');
          }
          return;
        }
        if (capturingPrimer && item.prev) {
          // The first chord of a transition must really be that chord: otherwise a noise or a wrong
          // chord would be taken as the "before", and the real first strum as the change.
          const v = verifyChord(item.prev as ChordName, chromaFrames, { margin: getSettings().chordMargin });
          phase = 'waiting';
          armedAt = m.context.currentTime;
          if (v.rank >= 1 && v.rank <= 2) {
            primerT = onsetT;
            status.textContent = t('Oí {prev}. Ahora cambia a {chord} y rasguea.', { prev: item.prev, chord: item.expected });
          } else {
            status.textContent = t('Eso sonó más a {chord}. Toca primero {prev}.', { chord: v.scores[0]?.chord ?? '—', prev: item.prev });
          }
          return;
        }
      }
      const doneAt = item.kind === 'chord' ? WINDOW_END_S : NOTE_WINDOW_S;
      if (centre > onsetT + doneAt) {
        computeAppVerdict();
        handOff(false);
      }
    });
    if (phase === 'idle' && plan.length > 0) startItem();
  });

  // ------------------------------------------------------------------ voice (Chrome's free speech recognition)
  interface Recognizer {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> & { length: number } }) => void) | null;
    onend: (() => void) | null;
    onerror: ((e: { error: string }) => void) | null;
    start(): void;
    stop(): void;
  }
  const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  const Speech = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  let recognizer: Recognizer | null = null;
  let lastCommandAt = 0;

  function onCommand(text: string): void {
    const t = text.toLowerCase();
    if (Date.now() - lastCommandAt < 1500) return;
    let done = true;
    if (/\b(listo|lista|ya|empezar|dale)\b/.test(t) && phase === 'ready') arm();
    else if (/\b(siguiente|saltar|salta|pasar|pasa)\b/.test(t) && (phase === 'ready' || phase === 'waiting')) goNext();
    else if (/\b(bien|bueno)\b/.test(t) && !labelRow.hidden) void setLabel('bien');
    else if (/\b(mal|malo)\b/.test(t) && !labelRow.hidden) void setLabel('mal');
    else done = false;
    if (done) lastCommandAt = Date.now();
  }

  function setVoice(on: boolean): void {
    if (!on) {
      const r = recognizer;
      recognizer = null;
      r?.stop();
      voiceNote.textContent = '';
      return;
    }
    if (!Speech) {
      voiceCheck.checked = false;
      voiceNote.textContent = t('Este navegador no tiene reconocimiento de voz (usa Chrome o Edge).');
      return;
    }
    const r = new Speech();
    r.lang = 'es-AR';
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const heard = e.results[i][0].transcript;
        voiceNote.textContent = t('Voz activa. Oí: «{heard}»', { heard: heard.trim() });
        onCommand(heard);
      }
    };
    r.onerror = (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') voiceNote.textContent = t('Error de voz: {error}. Se sigue con el temporizador.', { error: e.error });
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        voiceNote.textContent = t('El navegador no dejó usar la voz. Se seguirá con el temporizador.');
        voiceCheck.checked = false;
        recognizer = null;
      }
    };
    r.onend = () => {
      if (recognizer === r) {
        try {
          r.start();
        } catch {
          /* already started */
        }
      }
    };
    recognizer = r;
    try {
      r.start();
      voiceNote.textContent = t('Escuchando comandos de voz (Chrome envía ese audio a Google para transcribirlo).');
    } catch {
      voiceNote.textContent = t('No se pudo iniciar la voz.');
    }
  }
  voiceCheck.checked = Boolean(Speech);
  voiceCheck.addEventListener('change', () => setVoice(voiceCheck.checked));
  if (!Speech) voiceNote.textContent = t('Voz no disponible en este navegador: el protocolo avanza solo con el temporizador.');

  // ------------------------------------------------------------------ buttons
  startBtn.addEventListener('click', () => {
    void requestPersistentStorage();
    if (voiceCheck.checked && !recognizer) setVoice(true);
    plan = buildPlan(mode);
    planIdx = 0;
    session = sessionId();
    if (!mic) {
      status.textContent = t('Activa el micrófono primero.');
      return;
    }
    startItem();
  });
  readyBtn.addEventListener('click', () => arm());
  skipBtn.addEventListener('click', goNext);
  noReactBtn.addEventListener('click', () => handOff(true));
  goodBtn.addEventListener('click', () => void setLabel('bien'));
  badBtn.addEventListener('click', () => void setLabel('mal'));

  clearBtn.addEventListener('click', async () => {
    if (!confirm(t('¿Borrar todos los intentos de verificación y sus audios de este navegador?'))) return;
    await db.diagTrials.clear();
    await renderTable();
  });

  exportBtn.addEventListener('click', async () => {
    const all = await db.diagTrials.toArray();
    if (all.length === 0) {
      status.textContent = t('No hay intentos que exportar.');
      return;
    }
    const entries: { name: string; data: Uint8Array }[] = [];
    const trials = [];
    for (const t of all) {
      const file = `wav/${String(t.id).padStart(4, '0')}_${t.category}_${t.played ?? t.expected}${t.prev ? `_desde-${t.prev}` : ''}.wav`;
      entries.push({ name: file, data: new Uint8Array(await t.audio.arrayBuffer()) });
      const { audio: _audio, ...rest } = t;
      void _audio;
      trials.push({ ...rest, audioFile: file });
    }
    const enc = new TextEncoder();
    entries.unshift(
      { name: 'session.json', data: enc.encode(JSON.stringify({ exportedAt: new Date().toISOString(), userAgent: navigator.userAgent, trials }, null, 1)) },
      { name: 'LEEME.txt', data: enc.encode(README) },
    );
    download(`verificacion-${session}.zip`, makeZip(entries), 'application/zip');
  });

  void renderTable();
}

const README = `Verificación de la detección (AprenderGuitarra)

session.json: un intento por elemento de "trials". Cada uno tiene su audio en "audioFile" (WAV mono 16 bits).
- category: acorde | transicion | trampa | nota. expected = lo que pedía la app; played = acorde tocado a propósito (trampas); prev = acorde anterior (transiciones).
- onsetIdx: muestra del WAV donde empieza el golpe (el clip va de -1,5 s a +2 s). noOnset = la app no detectó golpe (el usuario lo avisó).
- app: lo que dijo el detector EN VIVO (ok, top1, scores, lecturas de pitch, RMS).
- oracle: análisis independiente del audio con una FFT larga. ratios = pico/ruido por cuerda (más de ~12 suena, menos de ~4 no suena), missingStrings = cuerdas que no suenan, extraRatio = proporción de notas ajenas, attackRatio = ataque nuevo respecto a antes del golpe, good = lo pedido está en el audio (null = no se sabe).
- verdict: correct | app_fn (falso negativo de la app) | app_fp (falso positivo) | app_carry (detectó el acorde anterior) | user (error del que toca) | ambiguous.
- selfLabel: lo que dijo el usuario cuando el análisis dudó.
`;
