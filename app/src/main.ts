import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/inter';
import '@fontsource/jetbrains-mono/600.css';
import './style.css';
import { Emitter } from './audio/emitter';
import { HOP_SIZE, MicCapture, MicError } from './audio/mic';
import { PitchTracker, type PitchEvent } from './dsp/pitch';
import { RunningFloor, resolveGate } from './dsp/gate';
import { chromaFromSamples } from './dsp/chroma';

/** Frames below gate x this factor do not update the live chord guess. */
const LIVE_CHORD_GATE_FACTOR = 2;
import { getSettings, onSettingsChange } from './settings';
import { getLatencyMs, hasCalibratedLatency, loadDiagnostic } from './storage';
import { TunerBar } from './ui/tunerBar';
import { mountDiagnostics } from './ui/diagnostics';
import { mountNoteTest } from './ui/noteTest';
import { mountChordTest } from './ui/chordTest';
import { mountVerification } from './ui/verification';
import { mountCalibration } from './ui/calibration';
import { mountResults } from './ui/results';
import { mountSettingsPanel } from './ui/settingsPanel';
import type { AppContext, ViewHandle } from './ui/shared';
import type { NavParams, ViewName } from './core/contracts';
import { mountLibrary } from './ui/views/library';
import { mountPractice } from './ui/views/practice';
import { mountWarmup } from './ui/views/warmup';
import { mountTrainers } from './ui/views/trainers';
import { mountProgress } from './ui/views/progress';
import { importCifra, readHashPayload } from './library/cifraImport';
import { mountToday } from './ui/views/today';
import { hopElement, logoSvg, type HopMood } from './ui/brand';
import { t, translateDom } from './i18n';

translateDom(document.body);

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Falta el elemento #${id} en index.html`);
  return node as T;
}

const pitch = new Emitter<PitchEvent>();
let mic: MicCapture | null = null;
let tracker: PitchTracker | null = null;
/** Running noise floor over the last 5 s of frames (used when no diagnostic is saved). */
let floorTracker: RunningFloor | null = null;
const micWaiters: ((m: MicCapture) => void)[] = [];

const views = new Map<ViewName, ViewHandle>();
const VIEW_LABELS: Record<ViewName, string> = {
  hoy: t('Hoy'),
  biblioteca: t('Canciones'),
  practica: t('Práctica'),
  calentamiento: t('Calentamiento'),
  entrenadores: t('Entrenadores'),
  progreso: t('Progreso'),
  laboratorio: t('Micrófono'),
  ajustes: t('Ajustes'),
};
let currentView: ViewName | null = null;
let backTarget: ViewName = 'biblioteca';

const app: AppContext = {
  pitch,
  startMic,
  navigate,
  back() {
    navigate(backTarget);
  },
  backLabel() {
    return VIEW_LABELS[backTarget];
  },
  whenMic(cb) {
    if (mic) cb(mic);
    else micWaiters.push(cb);
  },
  currentMic() {
    return mic;
  },
};

// Tuner bar: always visible, fed by the same pitch analyses as the tests.
const tuner = new TunerBar(byId('tuner-bar'));
pitch.on((ev) => tuner.update(ev));
onSettingsChange((s) => {
  mic?.setHumHz(s.humHz);
});

// Panels
mountDiagnostics(byId('tab-diagnostico'), app);
mountNoteTest(byId('tab-notas'), app);
mountChordTest(byId('tab-acordes'), app);
mountVerification(byId('tab-verificacion'), app);
mountCalibration(byId('tab-calibracion'), app);
const results = mountResults(byId('tab-resultados'));
mountSettingsPanel(byId('view-ajustes'), app);

views.set('hoy', mountToday(byId('view-hoy'), app));
views.set('biblioteca', mountLibrary(byId('view-biblioteca'), app));
views.set('practica', mountPractice(byId('view-practica'), app));
views.set('calentamiento', mountWarmup(byId('view-calentamiento'), app));
views.set('entrenadores', mountTrainers(byId('view-entrenadores'), app));
views.set('progreso', mountProgress(byId('view-progreso'), app));

// Brand: logo, navigation icons and Hop in the side bar.
byId('brand-logo').innerHTML = logoSvg(40);
const NAV_ICONS: Record<string, string> = {
  hoy: '<path d="M4 11l8-7 8 7v9H4z"/>',
  biblioteca: '<path d="M5 4v16M10 4v16M15 4l5 16"/>',
  practica: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  calentamiento: '<path d="M12 3c2 4 6 5 6 10a6 6 0 0 1-12 0c0-3 2-4 2-6 2 1 3 2 4 4 0-3 0-5 0-8z"/>',
  entrenadores: '<circle cx="12" cy="13" r="8"/><path d="M12 13l4-3M12 3v2"/>',
  progreso: '<path d="M4 19h16M7 15l4-4 3 3 5-6"/>',
  laboratorio: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  ajustes: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
};
for (const ico of Array.from(document.querySelectorAll<HTMLElement>('.nav-ico'))) {
  const paths = NAV_ICONS[ico.dataset.ico ?? ''] ?? '';
  ico.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const dockHop = hopElement('idle', 64, t('Hop, la mascota'));
byId('hop-dock-mascot').append(dockHop.node);
const dockSay = byId('hop-say');
const DOCK: Record<ViewName, [string, HopMood]> = {
  hoy: [t('¡Hola! Sigue la ruta: un saltito cada vez.'), 'joy'],
  biblioteca: [t('Elige una canción y pulsa Practicar. También puedo traer canciones de Cifra Club.'), 'idle'],
  practica: [t('Elige un modo y te escucho. Con la pista, usa auriculares.'), 'idle'],
  calentamiento: [t('Unos minutos de calentamiento y los dedos responden mejor.'), 'idle'],
  entrenadores: [t('Metrónomo, cambios de acordes, notas o ritmo: elige uno.'), 'idle'],
  progreso: [t('Aquí ves cuánto avanzaste y qué toca repasar.'), 'joy'],
  laboratorio: [t('Primero el diagnóstico y la calibración: así te oigo bien.'), 'hmm'],
  ajustes: [t('Si te oigo mal, prueba otro micrófono o ajusta la sensibilidad.'), 'hmm'],
};

const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'));
const viewSections = Array.from(document.querySelectorAll<HTMLElement>('main > section.view'));
/** Práctica has no menu entry: it opens from Canciones (or Calentamiento/Progreso) and lights that entry. */
let navOwner: ViewName = 'hoy';
function navigate(view: ViewName, params: NavParams = {}): void {
  if (currentView && currentView !== view) views.get(currentView)?.onHide?.();
  if (view === 'practica') {
    if (currentView && currentView !== 'practica') backTarget = currentView === 'hoy' ? 'biblioteca' : currentView;
    navOwner = backTarget;
  } else {
    navOwner = view;
  }
  currentView = view;
  // Práctica is a full-screen play screen: no side bar or tuner while playing.
  document.body.classList.toggle('focus-practice', view === 'practica');
  for (const b of viewButtons) {
    if (b.dataset.view === navOwner) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  for (const sec of viewSections) sec.hidden = sec.id !== `view-${view}`;
  const [say, mood] = DOCK[view];
  dockSay.textContent = say;
  dockHop.set(mood);
  window.scrollTo(0, 0);
  views.get(view)?.onShow?.(params);
}
for (const b of viewButtons) b.addEventListener('click', () => navigate(b.dataset.view as ViewName));

// Tabs
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#view-laboratorio [role="tab"][data-tab]'));
function showTab(name: string): void {
  for (const t of tabs) {
    const active = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(active));
    byId(`tab-${t.dataset.tab}`).hidden = !active;
  }
  if (name === 'resultados') results.refresh();
}
for (const t of tabs) t.addEventListener('click', () => showTab(t.dataset.tab ?? 'diagnostico'));

// Microphone
const micBtn = byId<HTMLButtonElement>('btn-mic');
const micStatus = byId('mic-status');
const micError = byId('mic-error');

function renderLatencyStatus(): string {
  return hasCalibratedLatency()
    ? t('Latencia calibrada: {ms} ms.', { ms: getLatencyMs().toFixed(0) })
    : t('Sin calibrar (pestaña Calibración).');
}

let micStarting: Promise<MicCapture | null> | null = null;
function startMic(): Promise<MicCapture | null> {
  if (mic) return Promise.resolve(mic);
  micStarting ??= doStartMic().finally(() => {
    micStarting = null;
  });
  return micStarting;
}
micBtn.addEventListener('click', () => void startMic());

async function doStartMic(): Promise<MicCapture | null> {
  micBtn.disabled = true;
  micError.hidden = true;
  try {
    const s = getSettings();
    const m = await MicCapture.start({ deviceId: s.deviceId || undefined, humHz: s.humHz });
    mic = m;
    tracker = new PitchTracker(m.sampleRate, { clarityThreshold: s.clarityThreshold });
    floorTracker = new RunningFloor(Math.ceil((5 * m.sampleRate) / HOP_SIZE));
    m.frames.on((frame) => {
      if (!tracker || !floorTracker) return;
      const cur = getSettings();
      // Gate for this frame: from the floor known before this frame (no look-ahead).
      tracker.rmsThreshold = resolveGate(cur, loadDiagnostic()?.floor ?? null, floorTracker.quantile());
      tracker.clarityThreshold = cur.clarityThreshold;
      const analysis = tracker.analyze(frame.samples);
      floorTracker.push(analysis.raw.rms);
      pitch.emit({ time: frame.time, reading: analysis.reading, analysis, gate: tracker.rmsThreshold });
      // Live chord guess in the top bar, only on clearly audible frames.
      const loud = analysis.raw.rms >= tracker.rmsThreshold * LIVE_CHORD_GATE_FACTOR;
      tuner.updateChord(loud ? chromaFromSamples(frame.samples, m.sampleRate, cur.a4) : null);
    });
    micBtn.textContent = t('Micrófono activo');
    micStatus.textContent = t('Micrófono activo a {hz} Hz. {latency}', { hz: m.sampleRate, latency: renderLatencyStatus() });
    tuner.setStatus(t('Micrófono activo · {hz} Hz', { hz: m.sampleRate }));
    for (const w of micWaiters.splice(0)) w(m);
    return m;
  } catch (err) {
    micBtn.disabled = false;
    micError.hidden = false;
    micError.textContent = err instanceof MicError ? err.message : t('Error inesperado: {error}', { error: String(err) });
    tuner.setStatus(t('Micrófono no disponible'));
    return null;
  }
}

/** Imports a chord sheet sent by the Cifra Club bookmarklet (#cifra=...) and opens it in Práctica. */
async function openCifraFromHash(): Promise<void> {
  const payload = readHashPayload(location.hash);
  // Drop the hash so a reload does not import the same song again.
  history.replaceState(null, '', location.pathname + location.search);
  if (!payload) {
    navigate('biblioteca');
    window.alert(t('No se entendió el texto enviado desde Cifra Club. Prueba otra vez con el marcador «→ Guitarra».'));
    return;
  }
  try {
    const id = await importCifra(payload);
    navigate('practica', { songId: id, mode: 'wait' });
  } catch (err) {
    navigate('biblioteca');
    window.alert(t('No se pudo importar la canción: {error}', { error: err instanceof Error ? err.message : String(err) }));
  }
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#cifra=')) void openCifraFromHash();
});

showTab('diagnostico');
if (location.hash.startsWith('#cifra=')) void openCifraFromHash();
else navigate('hoy');
