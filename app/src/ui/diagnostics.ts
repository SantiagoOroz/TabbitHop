import { HOP_SIZE, MicCapture, type ChunkEvent } from '../audio/mic';
import {
  DIAGNOSTIC_HINTS,
  GUITAR_S,
  PITCHED_WINDOW_S,
  SILENCE_S,
  dbfs,
  detectHum,
  measureGuitar,
  reasonLabel,
  silenceFloor,
  verdictOf,
} from '../dsp/diagnostics';
import type { PitchEvent, PitchReading, PitchReason } from '../dsp/pitch';
import { quantile } from '../dsp/stats';
import { midiToName, nearestNote, OPEN_STRING_MIDI, type StringNumber } from '../music/notes';
import { verifyNote } from '../music/verify';
import { getSettings, onSettingsChange, updateSettings } from '../settings';
import { loadDiagnostic, saveDiagnostic, type DiagnosticResult } from '../storage';
import { t } from '../i18n';
import { chooseDevice, el, type AppContext } from './shared';

/** Readings kept for the open-string check (about half a second of frames). */
const RECENT_READINGS = 24;
const TRACE_S = 5;
const TRACE_MIN_HZ = 60;
const TRACE_MAX_HZ = 700;
const METER_MIN_DB = -80;

const STRINGS: StringNumber[] = [6, 5, 4, 3, 2, 1];
const STRING_NICK: Record<StringNumber, string> = {
  6: t('Mi grave'),
  5: t('La'),
  4: t('Re'),
  3: t('Sol'),
  2: t('Si'),
  1: t('Mi agudo'),
};
const VERDICT_ICON = { bad: '❌', warn: '⚠', good: '✅' } as const;

interface Meter {
  cur: number;
  hold: number;
  fill: HTMLElement;
  holdEl: HTMLElement;
  value: HTMLElement;
}

interface SilenceRun {
  end: number;
  rms: number[];
  raw: Float32Array[];
}

interface GuitarRun {
  start: number;
  rms: number[];
  reasons: PitchReason[];
  times: number[];
}

interface TracePoint {
  t: number;
  reason: PitchReason;
  freq: number;
}

function blankDiagnostic(): DiagnosticResult {
  return {
    timestamp: '',
    deviceLabel: '',
    floor: null,
    humHz: getSettings().humHz,
    humDetected: null,
    peakRms: null,
    snrDb: null,
    sustainS: null,
    pitchedPct: null,
    verdict: null,
    stringsDetected: [],
  };
}

function rmsOf(x: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return x.length === 0 ? 0 : Math.sqrt(s / x.length);
}

function cssColor(root: HTMLElement, name: string, fallback: string): string {
  const v = getComputedStyle(root).getPropertyValue(name).trim();
  return v || fallback;
}

function makeMeter(label: string): { row: HTMLElement; meter: Meter } {
  const fill = el('div', { className: 'meter-fill' });
  const holdEl = el('div', { className: 'meter-hold' });
  const bar = el('div', { className: 'meter' }, [fill, holdEl]);
  const value = el('span', { className: 'meter-value', text: '—' });
  const row = el('div', { className: 'meter-row' }, [el('span', { className: 'meter-label', text: label }), bar, value]);
  return { row, meter: { cur: METER_MIN_DB, hold: METER_MIN_DB, fill, holdEl, value } };
}

/**
 * "Diagnóstico" tab: checks that the microphone hears the guitar (step 1) and that the
 * app recognises each open string (step 2). Results are saved for the JSON export.
 */
export function mountDiagnostics(root: HTMLElement, app: AppContext): void {
  let mic: MicCapture | null = null;
  let diag: DiagnosticResult = loadDiagnostic() ?? blankDiagnostic();
  let silence: SilenceRun | null = null;
  let guitar: GuitarRun | null = null;
  let lastTime = 0;
  let lastEvent: PitchEvent | null = null;
  const recent: (PitchReading | null)[] = [];
  const trace: TracePoint[] = [];
  const meters = { raw: null as Meter | null, filt: null as Meter | null };

  // ---- DOM ----
  const deviceSel = el('select', { attrs: { id: 'diag-device', 'aria-label': t('Micrófono') } });
  const refreshBtn = el('button', { text: t('Actualizar lista'), attrs: { type: 'button' } });
  const deviceMsg = el('p', { className: 'muted small', attrs: { 'aria-live': 'polite' } });

  const rawMeter = makeMeter(t('Nivel total'));
  const filtMeter = makeMeter(t('Nivel útil (filtrado)'));
  meters.raw = rawMeter.meter;
  meters.filt = filtMeter.meter;

  const silenceBtn = el('button', { text: t('Medir silencio (3 s)'), attrs: { type: 'button' } });
  const guitarBtn = el('button', {
    className: 'primary',
    text: t('Medir guitarra (toca la 6.ª cuerda al aire, fuerte, una vez)'),
    attrs: { type: 'button' },
  });
  silenceBtn.disabled = true;
  guitarBtn.disabled = true;
  const step1Msg = el('p', { className: 'muted', attrs: { 'aria-live': 'polite' } });
  const silenceOut = el('p', { className: 'small' });
  const verdictBox = el('div', { className: 'verdict', attrs: { 'aria-live': 'polite' } });
  const verdictNotes = el('ul', { className: 'small' });
  const verdictHints = el('ul', { className: 'small' });
  const measures = el('p', { className: 'muted small' });

  const boxes = new Map<StringNumber, HTMLElement>();
  const boxEls = STRINGS.map((s) => {
    const state = el('span', { className: 'string-state', text: t('pendiente') });
    const box = el('div', { className: 'string-box', attrs: { 'data-string': String(s) } }, [
      el('div', { className: 'string-name', text: t('Cuerda {s} ({nick}) — {note}', { s, nick: STRING_NICK[s], note: midiToName(OPEN_STRING_MIDI[s]) }) }),
      state,
    ]);
    boxes.set(s, box);
    return box;
  });
  const rawLine = el('p', { className: 'raw-line small', attrs: { 'aria-live': 'off' } });
  const traceCanvas = el('canvas', { className: 'trace', attrs: { 'aria-label': t('Traza de altura de los últimos 5 segundos') } });
  const doneMsg = el('p', { className: 'feedback good' });
  const resetBtn = el('button', { text: t('Reiniciar cuerdas'), attrs: { type: 'button' } });

  root.replaceChildren(
    el('h2', { text: t('Diagnóstico') }),
    el('p', {
      className: 'muted',
      text: t('Antes de practicar, comprueba que la app oye tu guitarra. Primero el paso 1; después el paso 2.'),
    }),
    el('section', { className: 'diag-step' }, [
      el('h3', { text: t('Paso 1 — ¿Llega sonido?') }),
      el('div', { className: 'row' }, [
        el('label', { className: 'field-inline' }, [el('span', { className: 'label', text: t('Micrófono') }), deviceSel]),
        refreshBtn,
      ]),
      deviceMsg,
      rawMeter.row,
      filtMeter.row,
      el('div', { className: 'row' }, [silenceBtn, guitarBtn]),
      step1Msg,
      silenceOut,
      verdictBox,
      verdictNotes,
      verdictHints,
      measures,
    ]),
    el('section', { className: 'diag-step' }, [
      el('h3', { text: t('Paso 2 — ¿Reconoce las notas?') }),
      el('p', { className: 'muted small', text: t('Toca cada cuerda al aire, una a una. Se pone verde cuando la app la reconoce.') }),
      el('div', { className: 'string-grid' }, boxEls),
      rawLine,
      traceCanvas,
      el('div', { className: 'row' }, [resetBtn]),
      doneMsg,
    ]),
  );

  // ---- Devices ----
  async function refreshDevices(): Promise<void> {
    try {
      const list = await MicCapture.listInputs();
      const options = [el('option', { text: t('Predeterminado del sistema'), attrs: { value: '' } })];
      for (const d of list) options.push(el('option', { text: d.label, attrs: { value: d.deviceId } }));
      deviceSel.replaceChildren(...options);
      deviceSel.value = getSettings().deviceId;
      deviceMsg.textContent = list.length ? '' : t('No se encontraron micrófonos.');
    } catch {
      deviceMsg.textContent = t('No se pudo leer la lista de micrófonos.');
    }
  }
  refreshBtn.addEventListener('click', () => void refreshDevices());
  deviceSel.addEventListener('change', async () => {
    const err = await chooseDevice(app, deviceSel.value);
    deviceMsg.textContent = err ?? (mic ? t('Micrófono cambiado.') : t('Se usará al activar el micrófono.'));
    void refreshDevices();
  });
  onSettingsChange((s) => {
    if (deviceSel.value !== s.deviceId && [...deviceSel.options].some((o) => o.value === s.deviceId)) {
      deviceSel.value = s.deviceId;
    }
  });

  // ---- Mic wiring ----
  app.whenMic((m) => {
    mic = m;
    silenceBtn.disabled = false;
    guitarBtn.disabled = false;
    step1Msg.textContent = t('Listo. Primero mide el silencio, después toca la guitarra.');
    void refreshDevices();
    m.rawChunks.on((c: ChunkEvent) => feedMeter(rawMeter.meter, dbfs(rmsOf(c.samples))));
    m.chunks.on((c: ChunkEvent) => feedMeter(filtMeter.meter, dbfs(rmsOf(c.samples))));
    m.rawChunks.on((c: ChunkEvent) => {
      if (silence) silence.raw.push(c.samples);
    });
  });

  // ---- Measurements ----
  function feedMeter(meter: Meter | null, db: number): void {
    if (!meter) return;
    meter.cur = db;
    if (db > meter.hold) meter.hold = db;
  }

  silenceBtn.addEventListener('click', () => {
    if (!mic || silence || guitar) return;
    const start = mic.context.currentTime;
    silence = { end: start + SILENCE_S, rms: [], raw: [] };
    silenceBtn.disabled = true;
    guitarBtn.disabled = true;
    step1Msg.textContent = t('Midiendo silencio… no toques la guitarra.');
  });

  guitarBtn.addEventListener('click', () => {
    if (!mic || silence || guitar) return;
    guitar = { start: mic.context.currentTime, rms: [], reasons: [], times: [] };
    silenceBtn.disabled = true;
    guitarBtn.disabled = true;
    step1Msg.textContent = t('Ahora toca la 6.ª cuerda al aire, fuerte, una vez…');
  });

  function finishSilence(run: SilenceRun): void {
    silence = null;
    const floor = silenceFloor(run.rms);
    const total = new Float32Array(run.raw.reduce((n, a) => n + a.length, 0));
    let off = 0;
    for (const a of run.raw) {
      total.set(a, off);
      off += a.length;
    }
    const sr = mic?.sampleRate ?? 48000;
    const hum = detectHum(total, sr);
    diag.floor = floor > 0 ? floor : null;
    diag.humDetected = hum.humHz;
    if (hum.humHz !== null) {
      updateSettings({ humHz: hum.humHz });
      silenceOut.textContent = t('Zumbido eléctrico de {hz} Hz detectado: se filtra automáticamente.', { hz: hum.humHz });
    } else {
      silenceOut.textContent = t('Ruido de fondo: {db} dBFS. No se detectó zumbido de red.', { db: dbfs(floor).toFixed(1) });
    }
    diag.humHz = getSettings().humHz;
    if (floor <= 0) silenceOut.textContent = t('No llegan datos del micrófono. Revisa el micrófono seleccionado.');
    persist();
    step1Msg.textContent = t('Silencio medido. Ahora toca la guitarra.');
    if (mic) guitarBtn.disabled = false;
    silenceBtn.disabled = false;
  }

  function finishGuitar(run: GuitarRun): void {
    guitar = null;
    silenceBtn.disabled = false;
    guitarBtn.disabled = false;
    const hop = mic ? HOP_SIZE / mic.sampleRate : HOP_SIZE / 48000;
    const floor = diag.floor ?? quantile(run.rms, 0.1);
    const m = measureGuitar(run.rms, run.reasons, hop, floor);
    if (!m) {
      step1Msg.textContent = t('No llegaron datos del micrófono. Prueba de nuevo.');
      return;
    }
    const v = verdictOf(m);
    diag.timestamp = new Date().toISOString();
    diag.deviceLabel = mic?.deviceLabel || 'Micrófono';
    diag.peakRms = m.peakRms;
    diag.snrDb = m.snrDb;
    diag.sustainS = m.sustainS;
    diag.pitchedPct = m.pitchedPct;
    diag.verdict = v.level;
    persist();

    verdictBox.className = `verdict verdict-${v.level}`;
    verdictBox.textContent = `${VERDICT_ICON[v.level]} ${v.title}`;
    verdictNotes.replaceChildren(...v.notes.map((n) => el('li', { text: n })));
    verdictHints.replaceChildren(
      ...(v.level === 'good' ? [] : [el('li', { className: 'hints-title', text: t('Qué probar:') }), ...DIAGNOSTIC_HINTS.map((h) => el('li', { text: h }))]),
    );
    measures.textContent = t('Pico {peak} dBFS · SNR {snr} dB · sustain {sustain} s · con altura {pitched} % (1,5 s tras el golpe){noFloor}.', {
      peak: dbfs(m.peakRms).toFixed(1),
      snr: m.snrDb.toFixed(1),
      sustain: m.sustainS.toFixed(2),
      pitched: Math.round(m.pitchedPct * 100),
      noFloor: diag.floor === null ? ' · ' + t('sin silencio medido: suelo estimado') : '',
    });
    step1Msg.textContent = t('Medición de guitarra lista.');
  }

  // ---- Strings ----
  function markString(s: StringNumber): void {
    const box = boxes.get(s);
    if (!box || diag.stringsDetected.includes(s)) return;
    diag.stringsDetected = [...diag.stringsDetected, s];
    persist();
    renderStrings();
  }

  function renderStrings(): void {
    for (const s of STRINGS) {
      const box = boxes.get(s);
      if (!box) continue;
      const ok = diag.stringsDetected.includes(s);
      box.classList.toggle('ok', ok);
      const state = box.querySelector('.string-state');
      if (state) state.textContent = ok ? t('reconocida') : t('pendiente');
    }
    const all = STRINGS.every((s) => diag.stringsDetected.includes(s));
    doneMsg.textContent = all ? t('Listo: ya puedes pasar a Prueba de notas.') : '';
  }

  resetBtn.addEventListener('click', () => {
    diag.stringsDetected = [];
    persist();
    renderStrings();
  });

  function persist(): void {
    saveDiagnostic(diag);
  }

  // ---- Live pitch stream ----
  function renderRawLine(ev: PitchEvent): void {
    const a = ev.analysis;
    const a4 = getSettings().a4;
    const status = reasonLabel(a.reason);
    const gateText = ev.gate.toFixed(4);
    if (a.raw.freq > 0) {
      const near = nearestNote(a.raw.freq, a4);
      const c = `${near.cents >= 0 ? '+' : ''}${near.cents.toFixed(0)}`;
      rawLine.textContent = t('{freq} Hz · {note} ({cents} cent) · claridad {clarity} · RMS {rms} · umbral {gate} · {status}', {
        freq: a.raw.freq.toFixed(1),
        note: near.name,
        cents: c,
        clarity: a.raw.clarity.toFixed(2),
        rms: a.raw.rms.toFixed(4),
        gate: gateText,
        status,
      });
    } else {
      rawLine.textContent = t('sin altura · RMS {rms} · umbral {gate} · {status}', { rms: a.raw.rms.toFixed(4), gate: gateText, status });
    }
  }

  app.pitch.on((ev) => {
    lastTime = ev.time;
    lastEvent = ev;
    const a = ev.analysis;

    trace.push({ t: ev.time, reason: a.reason, freq: a.raw.freq });
    while (trace.length && ev.time - trace[0].t > TRACE_S) trace.shift();

    recent.push(a.reading);
    if (recent.length > RECENT_READINGS) recent.shift();

    renderRawLine(ev);

    if (mic) {
      const s = getSettings();
      for (const str of STRINGS) {
        if (diag.stringsDetected.includes(str)) continue;
        const midi = OPEN_STRING_MIDI[str];
        if (verifyNote(midi, recent, { toleranceCents: s.toleranceCents }).ok) markString(str);
      }
    }

    if (silence) {
      silenceOut.textContent = t('Midiendo silencio… {s} s', { s: Math.max(0, Math.ceil(silence.end - ev.time)) });
      silence.rms.push(a.raw.rms);
      if (ev.time >= silence.end) finishSilence(silence);
    }

    if (guitar) {
      const g = guitar;
      g.rms.push(a.raw.rms);
      g.reasons.push(a.reason);
      g.times.push(ev.time);
      let peakIdx = 0;
      for (let i = 1; i < g.rms.length; i++) if (g.rms[i] > g.rms[peakIdx]) peakIdx = i;
      const peakTime = g.times[peakIdx];
      const enough = ev.time >= g.start + GUITAR_S && ev.time >= peakTime + PITCHED_WINDOW_S;
      const timeout = ev.time >= g.start + GUITAR_S + PITCHED_WINDOW_S;
      if (enough || timeout) finishGuitar(g);
      else step1Msg.textContent = t('Midiendo guitarra… {s} s', { s: Math.max(0, Math.ceil(g.start + GUITAR_S - ev.time)) });
    }
  });

  // ---- Rendering loop (meters, trace) ----
  function drawTrace(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = traceCanvas.clientWidth;
    const h = traceCanvas.clientHeight;
    if (w === 0 || h === 0) return;
    if (traceCanvas.width !== Math.round(w * dpr) || traceCanvas.height !== Math.round(h * dpr)) {
      traceCanvas.width = Math.round(w * dpr);
      traceCanvas.height = Math.round(h * dpr);
    }
    const g = traceCanvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const yOf = (f: number): number => {
      const c = Math.min(TRACE_MAX_HZ, Math.max(TRACE_MIN_HZ, f));
      return h - ((Math.log(c) - Math.log(TRACE_MIN_HZ)) / (Math.log(TRACE_MAX_HZ) - Math.log(TRACE_MIN_HZ))) * h;
    };
    const muted = cssColor(root, '--muted', '#9aa3b2');
    const good = cssColor(root, '--good', '#3fb950');
    const warn = cssColor(root, '--warn', '#d29922');
    const bad = cssColor(root, '--bad', '#f85149');

    // Guide lines at the six open strings.
    g.font = '11px system-ui, sans-serif';
    g.lineWidth = 1;
    g.setLineDash([4, 4]);
    g.strokeStyle = muted;
    g.fillStyle = muted;
    for (const s of STRINGS) {
      const f = 440 * 2 ** ((OPEN_STRING_MIDI[s] - 69) / 12);
      const y = yOf(f);
      g.globalAlpha = 0.45;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
      g.globalAlpha = 0.9;
      g.fillText(midiToName(OPEN_STRING_MIDI[s]), 4, y - 3);
    }
    g.setLineDash([]);
    g.globalAlpha = 1;

    const now = lastEvent ? lastTime : 0;
    for (const p of trace) {
      const x = w * (1 - (now - p.t) / TRACE_S);
      if (x < 0) continue;
      if (p.reason === 'quiet') {
        g.fillStyle = muted;
        g.fillRect(x, h - 3, 2, 2);
        continue;
      }
      if (p.freq <= 0) continue;
      g.fillStyle = p.reason === 'ok' ? good : p.reason === 'unclear' ? warn : bad;
      g.beginPath();
      g.arc(x, yOf(p.freq), p.reason === 'ok' ? 2.6 : 2, 0, Math.PI * 2);
      g.fill();
    }
  }

  function tick(): void {
    for (const m of [meters.raw, meters.filt]) {
      if (!m) continue;
      m.hold = Math.max(m.cur, m.hold - 0.8);
      const pct = Math.max(0, Math.min(1, (m.cur - METER_MIN_DB) / -METER_MIN_DB));
      const holdPct = Math.max(0, Math.min(1, (m.hold - METER_MIN_DB) / -METER_MIN_DB));
      m.fill.style.width = `${(pct * 100).toFixed(1)}%`;
      m.holdEl.style.left = `${(holdPct * 100).toFixed(1)}%`;
      m.value.textContent = mic ? `${m.cur.toFixed(0)} dBFS` : '—';
    }
    drawTrace();
    requestAnimationFrame(tick);
  }

  renderStrings();
  renderStepVerdictFromSaved();
  requestAnimationFrame(tick);

  /** Shows the last saved measurement, if any, when the tab opens. */
  function renderStepVerdictFromSaved(): void {
    if (!diag.verdict || diag.snrDb === null || diag.sustainS === null || diag.pitchedPct === null) return;
    const v = verdictOf({ snrDb: diag.snrDb, sustainS: diag.sustainS, pitchedPct: diag.pitchedPct });
    verdictBox.className = `verdict verdict-${v.level}`;
    verdictBox.textContent = `${VERDICT_ICON[v.level]} ${v.title}`;
    measures.textContent = t('Última medición ({ts}): SNR {snr} dB · sustain {sustain} s · con altura {pitched} %.', {
      ts: diag.timestamp.slice(0, 16).replace('T', ' '),
      snr: diag.snrDb.toFixed(1),
      sustain: diag.sustainS.toFixed(2),
      pitched: Math.round(diag.pitchedPct * 100),
    });
  }
}
