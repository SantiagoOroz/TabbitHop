/**
 * Practice view: loads a song (tab and/or audio) or a generated exercise, plays it (alphaTab
 * synthesizer or the original audio through the StemPlayer), and checks what the player does
 * with the microphone (play along / wait for the note / speed trainer).
 *
 * Time axes: "song ms" = ms at 100 % speed (tab time). "perf ms" = performance.now().
 * Bars are 0-based in code and in NavParams / AttemptRecord, 1-based on screen.
 */
import * as alphaTab from '@coderline/alphatab';
import { hopElement } from '../brand';
import { backdropsFor } from '../../library/builtin/fondos';
import { PlayStage, type ResultKind, type StageOptions } from '../practice/stage';
import { SongClock } from '../practice/songClock';
import { buildRibbonModel, type RibbonModel } from '../../practice/ribbonModel';
import { difficultyPill, el, type AppContext, type ViewHandle } from '../shared';
import { ensureBundledAudio } from '../../library/builtin/audio';
import { timedLyrics } from '../../library/builtin/lyricTiming';
import { BUILTIN_CIFRAS } from '../../library/builtin/cifras';
import { cifraVersionData, importCifra, setCifraVersion, type CifraVersionData } from '../../library/cifraImport';
import type {
  AttemptRecord,
  EventResult,
  ExpectedEvent,
  NavParams,
  PracticeMode,
  SongFile,
  SongRecord,
  StemKind,
} from '../../core/contracts';
import { perfMsToCtx } from '../../core/clock';
import { capoLabel, CIFRA_TEX_MARK, isChordToken, parseCifra, tuningInstructions } from '../../library/cifra';
import { difficultyKey, getManualRating, setManualRating, withManualRating } from '../../library/difficultyOverride';
import { addAttempt, addRecording, db, getSong, listAttempts, newSongRecord, setAttemptRecording, touchSong } from '../../db';
import { Metronome, type Accent, type FollowPosition, type GridBeat } from '../../audio/metronome';
import { StemPlayer, type StemSource, type StemSourceKind } from '../../audio/stemPlayer';
import { TakeRecorder, playBlob } from '../../audio/recorder';
import { estimateBeatsFromBuffer } from '../../dsp/tempo';
import {
  barStartMs,
  beatGrid,
  beatLayout,
  buildTempoMap,
  extractEvents,
  masterBarStartTicks,
  msToTick,
  tickToMs,
  type TempoMap,
} from '../../practice/expected';
import { LiveMatcher } from '../../practice/matcher';
import { barStats, computeScore, gradeLabel } from '../../practice/scoring';
import { cifraTempo, songStrum } from '../../library/builtin/tempos';
import { YouTubeStem, parseYouTubeId } from '../../audio/youtubePlayer';
import { SpeedTrainer } from '../../practice/speedTrainer';
import { barHeat, worstSections, type BarHeat } from '../../practice/heatmap';
import { songProfile } from '../../practice/profile';
import { getSettings } from '../../settings';
import { getLatencyMs, hasCalibratedLatency } from '../../storage';
import { NOTE_NAMES, NOTE_NAMES_ES } from '../../music/notes';
import { MicListener } from '../practice/listener';
import { HEARABLE_TECHNIQUES, techniqueMatches } from '../../dsp/technique';
import { TabOverlay } from '../practice/overlay';
import { getLang, locale, t } from '../../i18n';

// ------------------------------------------------------------------ constants & helpers

type Mode = 'play' | 'wait' | 'speed' | 'listen';

const MODE_LABELS: Record<Mode, string> = {
  play: t('Tocar con la pista'),
  wait: t('Espera la nota'),
  speed: t('Entrenador de velocidad'),
  listen: t('Escuchar y seguir'),
};

const STEM_LABELS: Record<StemSourceKind, string> = {
  guitar: t('Guitarra'),
  vocals: t('Voz'),
  drums: t('Batería'),
  bass: t('Bajo'),
  piano: t('Piano / teclas'),
  other: t('Resto (sin guitarra)'),
  mix: t('Mezcla'),
};

const MIDI_MESSAGE =
  t('alphaTab no abre MIDI: ábrelo en TuxGuitar o MuseScore y expórtalo como Guitar Pro (.gp5) o MusicXML');

/** Pass results are final this long after the last event was due (matcher window + tail). */
const PASS_FLUSH_MS = 720;
const ON_TIME_MS = 40;
const MIN_SAVED_RESULTS = 4;
const SETTLE_MS = 200;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function signedMs(n: number): string {
  return `${n >= 0 ? '+' : '−'}${Math.abs(Math.round(n))} ms`;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A chord-sheet line made only of chords and [Section] labels. */
function isChordLine(line: string): boolean {
  const tokens = line.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => isChordToken(t));
}

/** The chord sheet as DOM nodes: chords on chord lines are wrapped in <b class="pr-chord">. */
function cifraNodes(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  text.split('\n').forEach((line, i) => {
    if (i > 0) frag.append('\n');
    if (!isChordLine(line)) {
      frag.append(line);
      return;
    }
    for (const piece of line.split(/(\s+|\[[^\]]*\])/)) {
      if (piece === '') continue;
      if (/^\s+$/.test(piece) || piece.startsWith('[') || !isChordToken(piece)) frag.append(piece);
      else frag.append(el('b', { className: 'pr-chord', text: piece }));
    }
  });
  return frag;
}

function button(text: string, onClick: () => void, className?: string): HTMLButtonElement {
  const b = el('button', { text, className, attrs: { type: 'button' } });
  b.addEventListener('click', onClick);
  return b;
}

function rangeInput(min: number, max: number, step: number, value: number, label: string): HTMLInputElement {
  const i = el('input', { attrs: { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label } });
  i.value = String(value);
  return i;
}

function numberInput(min: number, max: number, value: number, label: string): HTMLInputElement {
  const i = el('input', { attrs: { type: 'number', min: String(min), max: String(max), step: '1', 'aria-label': label } });
  i.value = String(value);
  i.style.width = '5.5rem';
  return i;
}

function checkbox(text: string, checked: boolean, title?: string): { label: HTMLLabelElement; input: HTMLInputElement } {
  const input = el('input', { attrs: { type: 'checkbox' } });
  input.checked = checked;
  const label = el('label', { className: 'check' }, [input, el('span', { text })]);
  if (title) label.title = title;
  return { label, input };
}

function selectEl(options: [string, string][], value: string, label: string): HTMLSelectElement {
  const s = el('select', { attrs: { 'aria-label': label } }, options.map(([v, t]) => el('option', { text: t, attrs: { value: v } })));
  s.value = value;
  return s;
}

function field(text: string, control: HTMLElement): HTMLLabelElement {
  return el('label', { className: 'field-inline' }, [el('span', { text }), control]);
}

// ------------------------------------------------------------------ types

type TabSource = { kind: 'blob'; blob: Blob; name: string } | { kind: 'tex'; text: string };

interface Content {
  song: SongRecord;
  title: string;
  artist: string;
  tab: TabSource | null;
  tabMessage: string | null;
  audio: SongFile[];
  isExercise: boolean;
  attemptMode: PracticeMode | null;
}

interface Anchor {
  perfMs: number;
  songMs: number;
}

interface RangeInfo {
  fromBar: number;
  toBar: number;
  startTick: number;
  endTick: number;
  looped: boolean;
}

interface TakeInfo {
  blob: Blob;
  mimeType: string;
  /** Audio ms (audio mode) or song ms (synth mode) where the take starts. */
  songStartMs: number;
  speed: number;
  startTick: number;
  endTick: number;
  durationMs: number;
}

interface Pass {
  matcher: LiveMatcher;
  results: EventResult[];
  anchor: Anchor;
  startTick: number;
  fromIdx: number;
  toIdx: number;
  fullStart: boolean;
  completed: boolean;
  speed: number;
  mode: Mode;
  recorder: TakeRecorder | null;
  take: Promise<{ blob: Blob; mimeType: string } | null> | null;
  songStartMs: number;
  range: RangeInfo;
  discard: boolean;
  ui: boolean;
  token: number;
}

interface WaitRun {
  matcher: LiveMatcher;
  results: EventResult[];
  timer: ReturnType<typeof setInterval>;
  fromIdx: number;
  toIdx: number;
  range: RangeInfo;
  finished: boolean;
  recorder: TakeRecorder | null;
}

interface ExtOutput {
  handler: StemPlayer | undefined;
  updatePosition(ms: number): void;
}

// ------------------------------------------------------------------ the view

export function mountPractice(root: HTMLElement, app: AppContext): ViewHandle {
  root.classList.add('pr-root');

  // ---------------------------------------------------------------- state
  let active = false;
  let loadToken = 0;
  let content: Content | null = null;
  let song: SongRecord | null = null;
  let hasTab = false;
  let hasAudio = false;
  let useAudio = true;
  let decoded: StemSource[] | null = null;

  let api: alphaTab.AlphaTabApi | null = null;
  let host: HTMLElement | null = null;
  let score: alphaTab.model.Score | null = null;
  let extOutput: ExtOutput | null = null;
  let stem: StemPlayer | null = null;
  /** The same object as `stem` when the sound comes from a YouTube video. */
  let ytStem: YouTubeStem | null = null;
  let stemUnsubs: (() => void)[] = [];
  let ready = false;
  let readyTimer: ReturnType<typeof setInterval> | null = null;

  let tempoMap: TempoMap | null = null;
  let barTicks: number[] = [];
  let totalTicks = 0;
  let rawEvents: ExpectedEvent[] = [];
  let events: ExpectedEvent[] = [];
  const beatById = new Map<number, alphaTab.model.Beat>();
  let pendingLoop: { from: number; to: number } | null = null;

  let mode: Mode = 'play';
  let speed = 1;
  let anchor: Anchor = { perfMs: 0, songMs: 0 };
  let lastTick = 0;
  let settingRange = false;

  let metro: Metronome | null = null;
  let metroCtx: AudioContext | null = null;
  let playEnabled = false;

  const listener = new MicListener(app);
  let pass: Pass | null = null;
  const finishing = new Set<Pass>();
  let passTimer: ReturnType<typeof setInterval> | null = null;
  let suppressPasses = false;
  let trainer: SpeedTrainer | null = null;
  let waitRun: WaitRun | null = null;
  let countInCancel: (() => void) | null = null;
  let review: { stop: () => void } | null = null;
  let heatOn = false;
  let attemptsCache: AttemptRecord[] = [];
  let soloSaved: Partial<Record<StemSourceKind, number>> | null = null;
  const history: string[] = [];

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let saveQueue: Partial<SongRecord> = {};

  // ---------------------------------------------------------------- DOM
  const emptyBox = el('div', { className: 'panel pr-empty' }, [
    el('h2', { text: t('Práctica') }),
    el('p', { text: t('Todavía no has elegido nada para practicar. Elige una canción en Canciones.'), className: 'muted' }),
  ]);
  emptyBox.append(button(t('Ir a Canciones'), () => app.navigate('biblioteca'), 'primary'));

  const main = el('div', { className: 'pr-main' });
  main.hidden = true;

  // The play screen (disenos/tocar3/a-cinta-clara.html).
  const stage = new PlayStage({
    back: () => app.back(),
    play: () => void onPlayClick(),
    restart: () => restartFromTop(),
    repeat: () => void repeatSong(),
    audio: (on) => chooseAudio(on, true),
    seekBar: (bar) => seekToBar(bar),
    seekTick: (tick) => seekToTick(tick),
    speed: (v) => {
      if (mode === 'speed' && trainer) trainer = null;
      setSpeed(v);
    },
    options: (o) => onStageOptions(o),
  });
  let stageOpts = stage.options;
  const clock = new SongClock();
  let ribbon: RibbonModel | null = null;
  let frameId: number | null = null;
  /** alphaTab plays its own count-in bar (synth): its clicks drive the big numbers. */
  let synthCountIn = false;

  const aboutBody = el('div', { className: 'pr-about-body' });
  const about = el('details', { className: 'pr-about' }, [el('summary', { text: t('Sobre esta canción') }), aboutBody]);
  // Chord sheet songs (Cifra Club): capo, key and tuning, and the sheet itself.
  const cifraBanner = el('div', { className: 'pr-cifra-banner' });
  const cifraSheet = el('details', { className: 'pr-cifra-sheet' });
  cifraBanner.hidden = true;
  cifraSheet.hidden = true;
  const head = el('div', { className: 'pr-head' }, [cifraBanner, about, cifraSheet]);

  const noticeEl = el('p', { className: 'pr-notice', attrs: { role: 'status' } });
  const errorEl = el('p', { className: 'error', attrs: { role: 'alert' } });
  noticeEl.hidden = true;
  errorEl.hidden = true;

  const modeSelect = selectEl(
    (Object.keys(MODE_LABELS) as Mode[]).map((m) => [m, MODE_LABELS[m]]),
    'play',
    t('Modo de práctica'),
  );
  stage.modeSlot.append(modeSelect);

  // transport details (the play screen has the main controls)
  const speedRange = rangeInput(25, 200, 5, 100, t('Velocidad'));
  const speedLabel = el('span', { className: 'pr-val', text: '100 %' });
  const semiRange = rangeInput(-6, 6, 1, 0, t('Semitonos'));
  const semiLabel = el('span', { className: 'pr-val', text: '0' });
  const semiField = field(t('Tono'),el('span', { className: 'pr-inline' }, [semiRange, semiLabel]));
  const trackSelect = selectEl([['0', t('Pista 1')]], '0', t('Pista'));
  const trackField = field(t('Pista de guitarra'), trackSelect);
  const sourceSelect = selectEl(
    [
      ['audio', t('Audio original')],
      ['synth', t('Sintetizador')],
    ],
    'audio',
    t('Fuente de sonido'),
  );
  const sourceField = field(t('Pista'), sourceSelect);
  const muteSynth = checkbox(t('Silenciar mi guitarra en el sintetizador'), false);
  const recordCheck = checkbox(t('Grabar mis intentos'), true);

  // loop
  const loopCheck = checkbox(t('Bucle'), false);
  const fromInput = numberInput(1, 999, 1, t('Compases desde'));
  const toInput = numberInput(1, 999, 1, t('Compases hasta'));

  // speed trainer config
  const trStart = numberInput(40, 90, 60, t('Velocidad inicial'));
  trStart.step = '5';
  const trField = field(t('Empezar al'), el('span', { className: 'pr-inline' }, [trStart, el('span', { text: '%' })]));
  const trInfo = el('p', { className: 'pr-trainer-info muted' });

  const toolbar = el('div', { className: 'pr-toolbar panel' }, [
    el('h3', { text: t('Más opciones') }),
    el('div', { className: 'pr-row' }, [
      field(t('Velocidad exacta'), el('span', { className: 'pr-inline' }, [speedRange, speedLabel])),
      semiField,
    ]),
    el('div', { className: 'pr-row' }, [trackField, sourceField, muteSynth.label]),
    el('div', { className: 'pr-row' }, [trField, recordCheck.label]),
    el('div', { className: 'pr-row' }, [
      loopCheck.label,
      field(t('Compases desde'), fromInput),
      field(t('hasta'), toInput),
      button(t('Quitar bucle'), () => clearLoop()),
    ]),
    trInfo,
  ]);

  // mixer
  const mixerBody = el('div', { className: 'pr-mixer-body' });
  const soloBtn = button(t('Solo guitarra'), () => toggleSolo());
  const mixer = el('div', { className: 'panel pr-mixer' }, [
    el('h3', { text: t('Mezclador') }),
    el('p', {
      className: 'muted small',
      text: t('La guitarra original empieza en silencio para que toques tú. Usa «Solo guitarra» para escuchar primero cómo suena la parte.'),
    }),
    mixerBody,
    soloBtn,
  ]);
  mixer.hidden = true;

  // sync
  const offsetInput = numberInput(0, 600000, 0, t('Desfase en ms'));
  offsetInput.style.width = '7rem';
  const barPointInput = numberInput(1, 999, 2, t('Compás'));
  const syncInfo = el('p', { className: 'muted small' });
  const syncPanel = el('details', { className: 'panel pr-sync' }, [
    el('summary', { text: t('Sincronizar audio y tab') }),
    el('p', {
      className: 'muted small',
      text: t('Ajusta en qué milisegundo del audio empieza el compás 1. Con «Tap», escucha el audio desde el principio y pulsa T justo cuando empiece el compás 1.'),
    }),
    el('div', { className: 'pr-row' }, [
      field(t('Desfase (ms)'), offsetInput),
      button('−50', () => nudgeOffset(-50)),
      button('−10', () => nudgeOffset(-10)),
      button('+10', () => nudgeOffset(10)),
      button('+50', () => nudgeOffset(50)),
    ]),
    el('div', { className: 'pr-row' }, [
      button(t('Escuchar audio desde el principio'), () => previewAudio()),
      button(t('Tap: pulsa T cuando empiece el compás 1'), () => tapOffset()),
    ]),
    el('div', { className: 'pr-row' }, [
      field(t('Compás'), barPointInput),
      button(t('Fijar compás aquí'), () => setSyncPointHere()),
      button(t('Borrar puntos'), () => clearSyncPoints()),
    ]),
    syncInfo,
  ]);
  syncPanel.hidden = true;

  // YouTube video as the audio (embedded player, nothing downloaded)
  const ytBox = el('div', { className: 'pr-yt' });
  ytBox.hidden = true;
  const ytInput = el('input', { attrs: { type: 'url', placeholder: 'https://www.youtube.com/watch?v=…', 'aria-label': t('Link de YouTube') } });
  ytInput.style.minWidth = '16rem';
  const ytInfo = el('p', { className: 'muted small' });
  const ytPanel = el('details', { className: 'panel pr-sync' }, [
    el('summary', { text: t('Video de YouTube (sonido original)') }),
    el('p', {
      className: 'muted small',
      text: t('Pega el link del video: se reproduce con el reproductor oficial de YouTube (no se descarga nada) y la cinta lo sigue. Para clavar la sincronización: dale ▶, y cada vez que cambie el acorde pulsa M (o el botón). Cada toque fija ese compás en el video.'),
    }),
    el('div', { className: 'pr-row' }, [
      ytInput,
      button(t('Usar este video'), () => void saveYouTube(ytInput.value), 'primary'),
      button(t('Quitar'), () => void saveYouTube('')),
    ]),
    el('div', { className: 'pr-row' }, [
      button(t('Marcar cambio de acorde (M)'), () => markChordChange()),
      button('Borrar marcas', () => clearSyncPoints()),
    ]),
    ytInfo,
  ]);
  ytPanel.hidden = true;

  // live feedback: Hop's progress in "Espera la nota" and microphone hints, on the play screen
  const hopFill = el('i');
  const hopRunner = hopElement('idle', 28);
  hopRunner.node.classList.add('hop-runner');
  const hopCount = el('span', { className: 'hop-count' });
  const hopTrack = el('div', { className: 'hop-track' }, [el('div', { className: 'hop-bar' }, [hopFill, hopRunner.node]), hopCount]);
  hopTrack.hidden = true;
  const micNotice = el('p', { className: 'pr-notice' });
  micNotice.hidden = true;
  stage.statusSlot.append(noticeEl, errorEl, micNotice, hopTrack);

  // full tab (alphaTab renders it; it also drives the synthesizer)
  const wrap = el('div', { className: 'pr-tabwrap' });
  const overlayLayer = el('div', { className: 'pr-overlay' });
  wrap.append(overlayLayer);
  const overlay = new TabOverlay(overlayLayer, wrap);
  const sheetPanel = el('div', { className: 'panel pr-sheet' }, [el('h3', { text: t('Partitura completa') }), wrap]);

  // audio-only panel
  const aoSlider = rangeInput(0, 1000, 1, 0, t('Posición'));
  aoSlider.step = '1';
  const aoTime = el('span', { className: 'pr-val', text: '0:00 / 0:00' });
  const aoLoopText = el('span', { className: 'muted small' });
  let loopA: number | null = null;
  let loopB: number | null = null;
  const aoPanel = el('div', { className: 'panel pr-audioonly' }, [
    el('h3', { text: t('Reproductor de audio') }),
    el('div', { className: 'pr-row' }, [aoSlider, aoTime]),
    el('div', { className: 'pr-row' }, [
      button(t('Marcar A'), () => markLoop('A')),
      button(t('Marcar B'), () => markLoop('B')),
      button(t('Quitar bucle'), () => {
        loopA = null;
        loopB = null;
        stem?.setLoop(null);
        aoLoopText.textContent = '';
      }),
      aoLoopText,
    ]),
    el('p', {
      className: 'muted small',
      text: t('Esta canción no tiene tablatura: sin ella no se puede verificar lo que tocas. Añade una tab en Canciones para practicar con corrección.'),
    }),
  ]);
  aoPanel.hidden = true;
  stage.altSlot.append(aoPanel);

  // results & weak spots
  const resultBox = el('div', { className: 'panel pr-result' });
  resultBox.hidden = true;
  const historyList = el('ul', { className: 'pr-history' });
  const heatCheck = checkbox(t('Mapa de errores'), false, t('Marca en rojo, en la barra de compases y en la partitura, los compases donde más fallas'));
  const weakBody = el('div', { className: 'pr-weak-body' });
  const weakPanel = el('div', { className: 'panel pr-weak' }, [
    el('h3', { text: t('Tus puntos débiles') }),
    heatCheck.label,
    weakBody,
  ]);

  const side = el('div', { className: 'pr-side' }, [resultBox, historyList, weakPanel]);
  const moreBox = el('div', { className: 'pr-more' }, [stage.bgControls, side, head, toolbar, mixer, ytPanel, syncPanel, sheetPanel]);

  main.append(stage.root, ytBox, moreBox);
  root.append(emptyBox, main);

  // ---------------------------------------------------------------- messages

  function setNotice(text: string | null): void {
    noticeEl.hidden = !text;
    noticeEl.textContent = text ?? '';
  }

  function setError(text: string | null): void {
    errorEl.hidden = !text;
    errorEl.textContent = text ?? '';
  }

  function setFeedback(text: string, kind: '' | 'good' | 'bad' = ''): void {
    stage.setFeedback(text, kind);
  }

  /** Hop's progress through the notes in "Espera la nota": one hop per note. */
  function setHopProgress(done: number, total: number | null): void {
    hopTrack.hidden = total === null;
    if (total === null) return;
    const frac = total > 0 ? Math.min(1, done / total) : 0;
    hopFill.style.width = `${(frac * 100).toFixed(1)}%`;
    hopRunner.node.style.left = `${(frac * 100).toFixed(1)}%`;
    hopCount.textContent = t('{done} de {total}', { done: Math.min(done + 1, total), total });
  }

  // ---------------------------------------------------------------- persistence

  function persist(patch: Partial<SongRecord>): void {
    if (!song) return;
    Object.assign(song, patch);
    if (song.id === undefined) return;
    Object.assign(saveQueue, patch);
    if (saveTimer !== null) clearTimeout(saveTimer);
    const id = song.id;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const q = saveQueue;
      saveQueue = {};
      void db.songs.update(id, q).catch(() => undefined);
    }, 400);
  }

  function flushPersist(): void {
    if (saveTimer === null || !song || song.id === undefined) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    const q = saveQueue;
    saveQueue = {};
    void db.songs.update(song.id, q).catch(() => undefined);
  }

  // ---------------------------------------------------------------- state helpers

  const audioMode = (): boolean => hasAudio && (!hasTab || useAudio);

  function playingNow(): boolean {
    if (hasTab) return api !== null && api.playerState === 1;
    return stem?.isPlaying ?? false;
  }

  function barOfTick(tick: number): number {
    let lo = 0;
    for (let i = 0; i < barTicks.length; i++) {
      if (barTicks[i] <= tick) lo = i;
      else break;
    }
    return lo;
  }

  function readLoop(): { from: number; to: number } | null {
    const n = score?.masterBars.length ?? 0;
    const a = Number.parseInt(fromInput.value, 10) - 1;
    const b = Number.parseInt(toInput.value, 10) - 1;
    if (!Number.isFinite(a) || !Number.isFinite(b) || n === 0) return null;
    const from = clamp(Math.min(a, b), 0, n - 1);
    const to = clamp(Math.max(a, b), 0, n - 1);
    return { from, to };
  }

  function loopActive(): boolean {
    return hasTab && loopCheck.input.checked && readLoop() !== null;
  }

  function currentRange(): RangeInfo {
    const n = score?.masterBars.length ?? 0;
    const lp = loopActive() ? readLoop() : null;
    if (lp) {
      return {
        fromBar: lp.from,
        toBar: lp.to,
        startTick: barTicks[lp.from] ?? 0,
        endTick: lp.to + 1 < n ? barTicks[lp.to + 1] : totalTicks,
        looped: true,
      };
    }
    return { fromBar: 0, toBar: Math.max(0, n - 1), startTick: 0, endTick: totalTicks, looped: false };
  }

  // ---------------------------------------------------------------- teardown

  function disposeMetronome(): void {
    if (metro) {
      metro.dispose();
      metro = null;
    }
  }

  function disposePlayback(): void {
    abortPass();
    stopWait(false);
    stopReview();
    if (readyTimer !== null) {
      clearInterval(readyTimer);
      readyTimer = null;
    }
    disposeMetronome();
    for (const u of stemUnsubs.splice(0)) u();
    extOutput = null;
    if (api) {
      try {
        api.destroy();
      } catch {
        // Already destroyed.
      }
      api = null;
    }
    host?.remove();
    host = null;
    overlay.setApi(null);
    if (stem) {
      stem.dispose();
      stem = null;
    }
    ytStem = null;
    ytBox.hidden = true;
    ready = false;
  }

  function teardown(): void {
    stopAll(false);
    listener.stop();
    disposePlayback();
    if (metroCtx) {
      void metroCtx.close().catch(() => undefined);
      metroCtx = null;
    }
    score = null;
    tempoMap = null;
    barTicks = [];
    rawEvents = [];
    events = [];
    beatById.clear();
    decoded = null;
    trainer = null;
    loopA = null;
    loopB = null;
    soloSaved = null;
    history.length = 0;
    historyList.replaceChildren();
    resultBox.hidden = true;
    resultBox.replaceChildren();
    attemptsCache = [];
    weakBody.replaceChildren();
    setNotice(null);
    setError(null);
    setFeedback('');
    micNotice.hidden = true;
  }

  // ---------------------------------------------------------------- loading

  async function loadSongById(id: number, params: NavParams): Promise<void> {
    const token = ++loadToken;
    let rec: SongRecord | undefined;
    try {
      rec = await getSong(id);
    } catch (err) {
      showEmpty(t('No se pudo abrir la canción: {error}', { error: errText(err) }));
      return;
    }
    if (token !== loadToken) return;
    if (!rec) {
      showEmpty(t('Esa canción ya no está en la biblioteca.'));
      return;
    }
    // Built-in songs: if the app's sheet changed since it was saved, the saved one is updated
    // (the same song id, attempts and files are kept; the tab is rebuilt).
    try {
      const b = rec.cifra?.builtinId ? BUILTIN_CIFRAS.find((x) => x.id === rec?.cifra?.builtinId) : undefined;
      if (b && rec.cifra && parseCifra(b.text, { title: b.title, artist: b.artist }).text !== rec.cifra.text) {
        await importCifra({ raw: b.text, title: b.title, artist: b.artist, url: b.url, builtinId: b.id });
        rec = (await getSong(id)) ?? rec;
      }
    } catch {
      // Keep the saved sheet.
    }
    // Built-in songs with a bundled recording get it the first time they are opened.
    try {
      if (rec.cifra?.builtinId && (await ensureBundledAudio(id))) rec = (await getSong(id)) ?? rec;
    } catch {
      // Without the recording the song still works with the synthesised sound.
    }
    if (token !== loadToken) return;
    // Chord sheets saved before versions existed get the easy version (their tab is regenerated).
    if (rec.cifra && rec.cifra.version === undefined) {
      try {
        await setCifraVersion(id, 'facil');
        rec = (await getSong(id)) ?? rec;
      } catch {
        // Keep the stored tab; the version select still works.
      }
    }
    // Tabs made before lyrics were added are regenerated once (same version).
    if (rec.cifra) {
      const tex = rec.files.find((f) => f.role === 'tab' && /\.(atex|alphatex)$/i.test(f.name));
      const text = tex ? await tex.blob.text().catch(() => '') : '';
      const wantTempo = cifraTempo(rec.cifra.builtinId);
      const haveTempo = Number(/\\tempo (\d+)/.exec(text)?.[1] ?? 0);
      if (!text.includes(CIFRA_TEX_MARK) || haveTempo !== wantTempo) {
        try {
          await setCifraVersion(id, rec.cifra.version ?? 'facil');
          rec = (await getSong(id)) ?? rec;
        } catch {
          // Keep the stored tab.
        }
      }
    }
    if (token !== loadToken) return;
    void touchSong(id).catch(() => undefined);
    const tabFiles = rec.files.filter((f) => f.role === 'tab');
    const isMidi = (f: SongFile): boolean => /\.(mid|midi)$/i.test(f.name);
    const tabFile = tabFiles.find((f) => !isMidi(f)) ?? null;
    const c: Content = {
      song: rec,
      title: rec.title,
      artist: rec.artist,
      tab: tabFile
        ? /\.(atex|alphatex)$/i.test(tabFile.name)
          ? { kind: 'tex', text: '' }
          : { kind: 'blob', blob: tabFile.blob, name: tabFile.name }
        : null,
      tabMessage: !tabFile && tabFiles.length > 0 ? MIDI_MESSAGE : null,
      audio: rec.files.filter((f) => f.role === 'mix' || f.role === 'stem'),
      isExercise: false,
      attemptMode: null,
    };
    if (tabFile && c.tab?.kind === 'tex') {
      try {
        c.tab = { kind: 'tex', text: await tabFile.blob.text() };
      } catch (err) {
        c.tab = null;
        c.tabMessage = t('No se pudo leer la tablatura: {error}', { error: errText(err) });
      }
    }
    if (token !== loadToken) return;
    await startContent(c, token, params);
  }

  async function loadExercise(params: NavParams): Promise<void> {
    const token = ++loadToken;
    const rec = newSongRecord({ title: params.title ?? 'Ejercicio', artist: 'Ejercicio generado', folder: 'Ejercicios' });
    const c: Content = {
      song: rec,
      title: rec.title,
      artist: rec.artist,
      tab: { kind: 'tex', text: params.alphaTex ?? '' },
      tabMessage: null,
      audio: [],
      isExercise: true,
      attemptMode: params.mode === 'warmup' ? 'warmup' : null,
    };
    await startContent(c, token, params);
  }

  function showEmpty(message?: string): void {
    main.hidden = true;
    emptyBox.hidden = false;
    const p = emptyBox.querySelector('p');
    if (p) p.textContent = message ?? t('Todavía no has elegido nada para practicar. Elige una canción en Canciones.');
  }

  /** Switches the chord sheet between the easy and the original version, then reloads the song. */
  async function changeCifraVersion(id: number | undefined, version: 'facil' | 'original'): Promise<void> {
    if (id === undefined) return;
    try {
      await setCifraVersion(id, version);
    } catch (err) {
      setError(t('No se pudo cambiar la versión: {error}', { error: errText(err) }));
      return;
    }
    await loadSongById(id, { songId: id });
  }

  /** Switches the chord bars between the song's rhythm, four strums and one strum per chord, then reloads the song. */
  async function changeCifraStrum(id: number | undefined, strum: 'x4' | 'x1' | 'song'): Promise<void> {
    if (id === undefined) return;
    try {
      await setCifraVersion(id, (await getSong(id))?.cifra?.version ?? 'facil', strum);
    } catch (err) {
      setError(t('No se pudo cambiar el rasgueo: {error}', { error: errText(err) }));
      return;
    }
    await loadSongById(id, { songId: id });
  }

  /** Shows the version, difficulty, capo, key, tuning and the chord sheet of a Cifra Club song (hidden otherwise). */
  function renderCifra(rec: SongRecord | null): void {
    const info = rec?.cifra;
    cifraBanner.replaceChildren();
    cifraSheet.replaceChildren();
    cifraBanner.hidden = !info;
    cifraSheet.hidden = !info;
    if (!rec || !info) return;
    const data: CifraVersionData = cifraVersionData(info);
    const shown = data.parsed;

    const select = el(
      'select',
      { attrs: { 'aria-label': t('Versión de la cifra') } },
      [
        el('option', { text: t('Fácil: solo acordes simples, sin punteo'), attrs: { value: 'facil' } }),
        el('option', { text: t('Original (con punteo)'), attrs: { value: 'original' } }),
      ],
    );
    select.value = data.version;
    select.addEventListener('change', () => void changeCifraVersion(rec.id, select.value === 'original' ? 'original' : 'facil'));
    const strumSelect = el(
      'select',
      { attrs: { 'aria-label': t('Rasgueo') } },
      [
        ...(songStrum(info.builtinId) ? [el('option', { text: t('Ritmo de la canción'), attrs: { value: 'song' } })] : []),
        el('option', { text: t('4 golpes por acorde'), attrs: { value: 'x4' } }),
        el('option', { text: t('1 golpe por acorde (más fácil para cambiar de acorde)'), attrs: { value: 'x1' } }),
      ],
    );
    strumSelect.value = info.strum ?? (songStrum(info.builtinId) ? 'song' : 'x4');
    strumSelect.addEventListener('change', () => void changeCifraStrum(rec.id, strumSelect.value as 'x4' | 'x1' | 'song'));
    cifraBanner.append(el('p', { className: 'pr-cifra-version' }, [el('label', {}, [el('span', { text: t('Rasgueo: ') }), strumSelect])]));
    // Only when the easy version really differs; otherwise there is just one sheet.
    if (data.hasEasy) {
      cifraBanner.append(el('p', { className: 'pr-cifra-version' }, [el('label', {}, [el('span', { text: t('Versión: ') }), select])]));
    }

    const dKey = difficultyKey(rec);
    const shownDifficulty = withManualRating(dKey, data.difficulty);
    cifraBanner.append(el('p', {}, [difficultyPill(shownDifficulty)]));
    const ratingSelect = el(
      'select',
      { attrs: { 'aria-label': t('Dificultad de 1 a 10') } },
      Array.from({ length: 10 }, (_, i) => el('option', { text: String(i + 1), attrs: { value: String(i + 1) } })),
    );
    ratingSelect.value = String(shownDifficulty.rating);
    ratingSelect.addEventListener('change', () => {
      setManualRating(dKey, Number(ratingSelect.value));
      renderCifra(rec);
    });
    const resetRating = el('button', { text: t('Usar la estimada'), attrs: { type: 'button' } });
    resetRating.hidden = getManualRating(dKey) === null;
    resetRating.addEventListener('click', () => {
      setManualRating(dKey, null);
      renderCifra(rec);
    });
    cifraBanner.append(
      el('p', { className: 'small' }, [
        el('label', {}, [el('span', { text: t('Tu dificultad (1-10): ') }), ratingSelect]),
        document.createTextNode(t(' estimada: {rating}/10 ', { rating: data.difficulty.rating })),
        resetRating,
      ]),
    );
    cifraBanner.append(el('ul', { className: 'pr-cifra-reasons' }, shownDifficulty.reasons.map((r) => el('li', { text: t(r) }))));

    if (shown.capo > 0) {
      cifraBanner.append(el('p', { className: 'pr-capo-big', text: t('⚠ Esta canción necesita capo en el traste {fret}', { fret: shown.capo }) }));
    }
    if (data.version === 'facil' && data.easy.changes.length > 0) {
      cifraBanner.append(
        el('p', {
          className: 'small',
          text: t('Cambios respecto a la original: {changes}', { changes: data.easy.changes.map((c) => `${c.from} → ${c.to}`).join(', ') }),
        }),
      );
    }

    // No capo and standard tuning are the default: only mention them when the song differs.
    const parts: string[] = [];
    if (shown.capo > 0) parts.push(t(capoLabel(shown.capo)));
    if (info.key) parts.push(t('Tono: {key}', { key: info.key }));
    if (info.tuningName !== 'Estándar') parts.push(t('Afinación: {tuning}', { tuning: t(info.tuningName) }));
    if (parts.length > 0) cifraBanner.append(el('p', { className: 'pr-cifra-line', text: parts.join(' · ') }));

    const steps = tuningInstructions(info.tuning);
    if (steps.length > 0) {
      cifraBanner.append(
        el('p', { text: t('Antes de tocar, afina así:') }),
        el('ul', {}, steps.map((s) => el('li', { text: t(s) }))),
        el('p', { className: 'small muted', text: t('Usa el afinador de arriba: toca cada cuerda al aire.') }),
      );
    }
    if (shown.capo > 0) {
      cifraBanner.append(
        el('p', {
          className: 'small muted',
          text: t('Los números de la tab y los acordes son relativos al capo (traste 0 = el capo).'),
        }),
      );
    }
    if (info.sourceUrl) {
      cifraBanner.append(
        el('a', {
          text: t('Ver en Cifra Club ↗'),
          attrs: { href: info.sourceUrl, target: '_blank', rel: 'noopener' },
        }),
      );
    }

    cifraSheet.append(
      el('summary', { text: t('Cifra (acordes y letra)') }),
      el('pre', { className: 'pr-cifra' }, [cifraNodes(shown.text)]),
    );
  }

  /**
   * Chord sheets open in "play along", the mode that listens to the player; the choice is remembered.
   * (New key: the old one could hold "listen" only because that used to be the default.)
   */
  const CHORD_MODE_KEY = 'tabbithop.modoAcordes';
  function lastChordMode(): Mode {
    const v = localStorage.getItem(CHORD_MODE_KEY);
    return v === 'wait' || v === 'play' || v === 'listen' ? v : 'play';
  }

  async function startContent(c: Content, token: number, params: NavParams): Promise<void> {
    teardown();
    content = c;
    song = c.song;
    hasTab = c.tab !== null;
    hasAudio = c.audio.length > 0 || (c.tab !== null && !!c.song.youtubeId);
    useAudio = hasAudio;
    speed = 1;
    speedRange.value = '100';
    speedLabel.textContent = '100 %';
    semiRange.value = String(clamp(song.semitones, -6, 6));
    semiLabel.textContent = semiRange.value;
    offsetInput.value = String(Math.round(song.audioOffsetMs));
    pendingLoop =
      params.fromBar !== undefined && params.toBar !== undefined
        ? { from: Math.min(params.fromBar, params.toBar), to: Math.max(params.fromBar, params.toBar) }
        : null;
    fromInput.value = '1';
    toInput.value = '1';
    loopCheck.input.checked = false;
    const chordDefault = c.song.cifra !== undefined && !c.isExercise && params.mode === undefined;
    mode = !hasTab
      ? 'listen'
      : params.mode === 'wait' || params.mode === 'speed'
        ? params.mode
        : chordDefault
          ? lastChordMode()
          : 'play';
    // Chord sheets: the recording is a switch ("Escuchar la canción"); the choice is remembered, and
    // without one it plays only when listening (with the mic on, the recording would be heard as playing).
    if (hasAudio && hasTab && c.song.cifra !== undefined && !c.isExercise) useAudio = audioWanted(mode);
    modeSelect.value = mode;
    muteOwnGuitar();
    for (const o of Array.from(modeSelect.options)) o.disabled = !hasTab && o.value !== 'listen';
    heatOn = false;
    heatCheck.input.checked = false;

    emptyBox.hidden = true;
    main.hidden = false;
    stage.setSong(c.title ? t(c.title) : t('Sin título'), t(c.artist));
    stage.setBackdrops(backdropsFor(c.artist));
    stage.setListen(
      c.isExercise || !c.title.trim()
        ? null
        : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${c.artist} ${c.title}`.trim())}`,
    );
    stage.setModel(null);
    ribbon = null;
    clock.stop(0);
    renderCifra(c.isExercise ? null : c.song);
    aboutBody.replaceChildren(el('p', { className: 'muted', text: t('Cargando…') }));
    sourceField.hidden = !(hasTab && hasAudio);
    sourceSelect.value = useAudio ? 'audio' : 'synth';
    stage.setAudio(hasTab && hasAudio && c.song.cifra !== undefined && !c.isExercise, useAudio);
    wrap.hidden = !hasTab;
    aoPanel.hidden = hasTab;
    trackField.hidden = !hasTab;
    sheetPanel.hidden = !hasTab;
    heatCheck.label.hidden = !hasTab;
    recordCheck.label.hidden = !hasTab;
    syncPanel.hidden = !(hasTab && hasAudio);
    syncPanel.open = false;
    ytPanel.hidden = !(hasTab && !c.isExercise);
    ytInput.value = c.song.youtubeId ? `https://www.youtube.com/watch?v=${c.song.youtubeId}` : '';
    ytInfo.textContent = '';
    updateModeUi();
    if (c.tabMessage) setNotice(c.tabMessage);
    if (!hasTab && !hasAudio) {
      setError(t('Esta canción no tiene tablatura ni audio que se pueda abrir.'));
      return;
    }
    setNotice(c.tabMessage ?? t('Cargando…'));
    playEnabled = false;
    updatePlayButton();

    try {
      if (hasAudio) await prepareAudio(token);
      if (token !== loadToken) return;
      await buildPlayback(token);
    } catch (err) {
      if (token !== loadToken) return;
      setError(t('No se pudo cargar: {error}', { error: errText(err) }));
      setNotice(null);
    }
    if (token === loadToken && hasTab === false && !c.tabMessage) setNotice(null);
  }

  /** Decodes every audio file once (the buffers are reused when switching audio/synth). */
  async function prepareAudio(token: number): Promise<void> {
    if (decoded || !content) return;
    if (content.audio.length === 0) return; // sound comes from a YouTube video
    setNotice(t('Decodificando el audio…'));
    const ctx = new AudioContext();
    const out: StemSource[] = [];
    try {
      for (const f of content.audio) {
        const kind: StemSourceKind = f.role === 'mix' ? 'mix' : (f.stem ?? 'other');
        try {
          out.push({ kind, buffer: await StemPlayer.decode(ctx, f.blob) });
        } catch {
          setError(t('No se pudo decodificar «{name}». Prueba con otro formato (mp3, wav u ogg).', { name: f.name }));
        }
        if (token !== loadToken) return;
      }
    } finally {
      void ctx.close().catch(() => undefined);
    }
    if (token !== loadToken) return;
    if (out.length === 0) {
      hasAudio = false;
      useAudio = false;
      if (!hasTab) throw new Error(t('El audio no se pudo decodificar.'));
      sourceField.hidden = true;
      return;
    }
    decoded = out;
    setNotice(null);
  }

  /** (Re)creates the stem player, alphaTab and the metronome for the current source. */
  async function buildPlayback(token: number): Promise<void> {
    disposePlayback();
    ready = false;
    playEnabled = false;
    updatePlayButton();
    if (audioMode() && !decoded && song?.youtubeId) {
      let yt: YouTubeStem;
      try {
        yt = await YouTubeStem.create(ytBox, song.youtubeId);
      } catch (err) {
        ytBox.hidden = true;
        useAudio = false;
        sourceSelect.value = 'synth';
        setError(errText(err));
        await buildPlayback(token);
        return;
      }
      if (token !== loadToken) {
        yt.dispose();
        return;
      }
      ytStem = yt;
      stem = yt as unknown as StemPlayer;
      ytBox.hidden = false;
      yt.semitones = 0;
      yt.playbackRate = speed;
      stemUnsubs.push(
        yt.time.on((ms) => extOutput?.updatePosition(ms)),
        yt.ended.on(() => {
          try {
            api?.stop();
          } catch {
            // ignore
          }
        }),
      );
      mixer.hidden = true;
    } else if (audioMode() && decoded) {
      const sp = await StemPlayer.create();
      if (token !== loadToken) {
        sp.dispose();
        return;
      }
      stem = sp;
      await sp.load(decoded);
      if (token !== loadToken) return;
      const sv = song?.stemVolumes ?? {};
      for (const s of decoded) {
        if (s.kind === 'mix') continue;
        sp.setVolume(s.kind, sv[s.kind as StemKind] ?? (s.kind === 'guitar' ? 0 : 1));
      }
      sp.semitones = song?.semitones ?? 0;
      sp.playbackRate = speed;
      stemUnsubs.push(
        sp.time.on((ms) => {
          extOutput?.updatePosition(ms);
          if (!hasTab) onAudioPosition(ms);
        }),
        sp.ended.on(() => {
          if (hasTab) {
            try {
              api?.stop();
            } catch {
              // ignore
            }
          } else {
            onAudioEnded();
          }
        }),
      );
      buildMixer();
    } else {
      mixer.hidden = true;
    }

    if (hasTab) {
      await createApi(token);
    } else {
      ready = true;
      aoSlider.max = String(Math.round(stem?.backingTrackDuration ?? 0));
      aoTime.textContent = `0:00 / ${fmtTime(stem?.backingTrackDuration ?? 0)}`;
      onReady();
      ensureBeats();
    }
    if (token !== loadToken) return;
    rebuildMetronome();
  }

  // ---------------------------------------------------------------- alphaTab

  async function createApi(token: number): Promise<void> {
    if (!content?.tab) return;
    const ext = audioMode();
    host = el('div', { className: 'pr-host' });
    wrap.insertBefore(host, overlayLayer);
    const base = document.baseURI;
    const settings: alphaTab.json.SettingsJson = {
      core: { fontDirectory: new URL('./font/', base).href },
      display: { layoutMode: alphaTab.LayoutMode.Page, staveProfile: alphaTab.StaveProfile.Tab },
      player: {
        enablePlayer: true,
        playerMode: ext ? alphaTab.PlayerMode.EnabledExternalMedia : alphaTab.PlayerMode.EnabledSynthesizer,
        scrollElement: wrap,
        scrollMode: alphaTab.ScrollMode.Off,
        ...(ext ? {} : { soundFont: new URL('./soundfont/sonivox.sf2', base).href }),
      },
    };
    let parsed: alphaTab.model.Score;
    try {
      const parseSettings = new alphaTab.Settings();
      if (content.tab.kind === 'tex') {
        parsed = alphaTab.importer.ScoreLoader.loadAlphaTex(content.tab.text, parseSettings);
      } else {
        const bytes = new Uint8Array(await content.tab.blob.arrayBuffer());
        parsed = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, parseSettings);
      }
    } catch (err) {
      throw new Error(t('No se pudo leer la tablatura ({error}). Comprueba que el archivo sea Guitar Pro, MusicXML o alphaTex.', { error: errText(err) }));
    }
    if (token !== loadToken) return;
    if (parsed.tracks.length === 0 || parsed.masterBars.length === 0) throw new Error(t('La tablatura está vacía.'));

    const a = new alphaTab.AlphaTabApi(host, settings);
    api = a;
    a.scoreLoaded.on((s) => {
      if (api === a) onScoreLoaded(s);
    });
    a.renderFinished.on(() => {
      if (api === a) overlay.refresh();
    });
    a.postRenderFinished.on(() => {
      if (api === a) overlay.refresh();
    });
    a.playerReady.on(() => {
      if (api === a) {
        attachExternal();
        onReady();
      }
    });
    a.playerStateChanged.on((e) => {
      if (api === a) onStateChanged(e.state === 1, e.stopped);
    });
    a.playerPositionChanged.on((e) => {
      if (api === a) onPosition(e.currentTick, e.isSeek);
    });
    a.playerFinished.on(() => {
      if (api === a) endPass('finished');
    });
    a.playbackRangeChanged.on((e) => {
      if (api === a) onRangeChanged(e.playbackRange);
    });
    a.beatMouseDown.on((beat) => {
      if (api === a) onBeatClick(beat);
    });
    // Count-in clicks played by the synthesizer: they drive the big 1-2-3-4.
    a.midiEventsPlayedFilter = [alphaTab.midi.MidiEventType.AlphaTabMetronome];
    a.midiEventsPlayed.on((e) => {
      if (api !== a || !synthCountIn) return;
      for (const ev of e.events) {
        if (ev instanceof alphaTab.midi.AlphaTabMetronomeEvent) stage.showCount(ev.metronomeNumerator + 1);
      }
    });
    a.error.on((e) => {
      if (api === a) setError(t('Error de alphaTab: {error}', { error: errText(e) }));
    });

    const trackIdx = clamp(song?.trackIndex ?? 0, 0, parsed.tracks.length - 1);
    a.renderScore(parsed, [trackIdx]);
    // Fallback: some builds do not report readiness through an event.
    readyTimer = setInterval(() => {
      if (api === a && a.isReadyForPlayback) {
        attachExternal();
        onReady();
      }
    }, 300);
  }

  function attachExternal(): void {
    if (!api || !stem || extOutput) return;
    const p = api.player as unknown as { output?: ExtOutput } | null;
    const out = p?.output;
    if (out && 'handler' in out) {
      out.handler = stem;
      extOutput = out;
    }
  }

  function onScoreLoaded(s: alphaTab.model.Score): void {
    score = s;
    tempoMap = buildTempoMap(s);
    barTicks = masterBarStartTicks(s);
    const last = s.masterBars[s.masterBars.length - 1];
    totalTicks =
      (barTicks[barTicks.length - 1] ?? 0) +
      (last.timeSignatureNumerator * 960 * 4) / last.timeSignatureDenominator;
    const idx = clamp(song?.trackIndex ?? 0, 0, s.tracks.length - 1);

    trackSelect.replaceChildren(
      ...s.tracks.map((tr, i) => el('option', { text: tr.name?.trim() || t('Pista {n}', { n: i + 1 }), attrs: { value: String(i) } })),
    );
    trackSelect.value = String(idx);
    trackField.hidden = s.tracks.length < 2;
    fromInput.max = String(s.masterBars.length);
    toInput.max = String(s.masterBars.length);
    barPointInput.max = String(s.masterBars.length);

    rebuildEvents();
    buildProfile(idx);

    if (audioMode()) {
      applySyncPoints(false);
      attachExternal();
    }
    if (pendingLoop) {
      const n = s.masterBars.length;
      const from = clamp(pendingLoop.from, 0, n - 1);
      const to = clamp(pendingLoop.to, 0, n - 1);
      fromInput.value = String(from + 1);
      toInput.value = String(to + 1);
      loopCheck.input.checked = true;
    }
    overlay.setApi(api, s.masterBars.length);
    updateOverlayRange();
    void refreshHeat();
    if (events.length === 0) {
      setNotice(t('Esta pista no tiene notas que se puedan verificar. Prueba con otra pista.'));
    } else if (!content?.tabMessage) {
      setNotice(null);
    }
  }

  function onReady(): void {
    if (ready && playEnabled) return;
    ready = true;
    playEnabled = true;
    if (api) {
      try {
        api.playbackSpeed = speed;
        applySynthTranspose();
        applyMuteSynth();
        applyLoop();
        applyMetronome();
      } catch {
        // The player may not accept it yet; it is applied again on play.
      }
    }
    if (readyTimer !== null) {
      clearInterval(readyTimer);
      readyTimer = null;
    }
    updatePlayButton();
  }

  function rebuildEvents(): void {
    rawEvents = [];
    events = [];
    beatById.clear();
    if (!score) return;
    const ti = clamp(song?.trackIndex ?? 0, 0, score.tracks.length - 1);
    try {
      rawEvents = extractEvents(score, ti);
    } catch {
      rawEvents = [];
    }
    for (const bar of score.tracks[ti].staves[0].bars) {
      const voice = bar.voices[0];
      if (!voice) continue;
      for (const b of voice.beats) beatById.set(b.id, b);
    }
    applySemitonesToEvents();
    rebuildRibbon();
  }

  /** Pitch-shifted audio makes the player tune accordingly: the expected pitches shift too. */
  function applySemitonesToEvents(): void {
    const semi = song?.semitones ?? 0;
    events = rawEvents.map((e) =>
      semi === 0
        ? e
        : {
            ...e,
            pitches: e.pitches.map((p) => p + semi),
            pitchClasses: [...new Set(e.pitchClasses.map((pc) => (((pc + semi) % 12) + 12) % 12))].sort((a, b) => a - b),
          },
    );
  }

  function buildProfile(trackIndex: number): void {
    if (!score) return;
    try {
      const p = songProfile(score, trackIndex);
      aboutBody.replaceChildren(
        el('ul', {}, p.summary.map((l) => el('li', { text: t(l) }))),
        el('p', { className: 'muted small', text: t('{notes} notas · {chords} acordes · {bars} compases', { notes: p.notes, chords: p.chords, bars: score.masterBars.length }) }),
      );
    } catch {
      aboutBody.replaceChildren(el('p', { className: 'muted', text: t('No hay datos de esta pista.') }));
    }
  }

  function applySynthTranspose(): void {
    if (!api || !score || audioMode()) return;
    try {
      api.changeTrackTranspositionPitch(
        score.tracks.filter((t) => !t.staves[0]?.isPercussion),
        song?.semitones ?? 0,
      );
    } catch {
      // Not available yet.
    }
  }

  /**
   * Chord sheets: while the player is being checked, the synthesizer does not strum the same chords.
   * On a phone speaker the microphone would hear it and count it as the player. Metronome clicks stay.
   */
  function muteOwnGuitar(): void {
    if (song?.cifra && !content?.isExercise) muteSynth.input.checked = mode !== 'listen';
  }

  function applyMuteSynth(): void {
    if (!api || !score || audioMode()) return;
    const ti = clamp(song?.trackIndex ?? 0, 0, score.tracks.length - 1);
    try {
      api.changeTrackMute([score.tracks[ti]], muteSynth.input.checked);
    } catch {
      // Not available yet.
    }
  }

  // ---------------------------------------------------------------- loop

  function updateOverlayRange(): void {
    const lp = loopActive() ? readLoop() : null;
    overlay.setRange(lp);
    stage.setLoop(lp);
  }

  function applyLoop(): void {
    if (!api || !score) return;
    settingRange = true;
    try {
      if (loopActive()) {
        const r = currentRange();
        api.playbackRange = { startTick: r.startTick, endTick: r.endTick };
        api.isLooping = true;
        if (!playingNow()) api.tickPosition = r.startTick;
      } else {
        api.playbackRange = null;
        api.isLooping = false;
      }
    } catch {
      // Applied again when the player is ready.
    }
    setTimeout(() => {
      settingRange = false;
    }, 0);
    updateOverlayRange();
    trainer = null;
    abortPass();
  }

  function clearLoop(): void {
    loopCheck.input.checked = false;
    applyLoop();
  }

  function setLoopBars(from: number, to: number): void {
    fromInput.value = String(from + 1);
    toInput.value = String(to + 1);
    loopCheck.input.checked = true;
    applyLoop();
  }

  function onRangeChanged(range: { startTick: number; endTick: number } | null): void {
    if (settingRange) return;
    if (!range) {
      loopCheck.input.checked = false;
      updateOverlayRange();
      return;
    }
    const from = barOfTick(range.startTick);
    const to = Math.max(from, barOfTick(Math.max(range.startTick, range.endTick - 1)));
    fromInput.value = String(from + 1);
    toInput.value = String(to + 1);
    loopCheck.input.checked = true;
    if (api) api.isLooping = true;
    updateOverlayRange();
    trainer = null;
    abortPass();
  }

  for (const input of [fromInput, toInput]) {
    input.addEventListener('change', () => {
      if (loopCheck.input.checked) applyLoop();
      else updateOverlayRange();
    });
  }
  loopCheck.input.addEventListener('change', () => {
    if (loopCheck.input.checked && !readLoop()) {
      loopCheck.input.checked = false;
      return;
    }
    applyLoop();
  });

  // ---------------------------------------------------------------- transport

  function updatePlayButton(): void {
    const state = waitRun ? 'waiting' : playingNow() || countInCancel !== null ? 'playing' : 'stopped';
    stage.setPlayState(state, playEnabled);
  }

  async function onPlayClick(): Promise<void> {
    if (!content) return;
    if (waitRun) {
      stopWait(true);
      return;
    }
    if (countInCancel) {
      countInCancel();
      return;
    }
    if (playingNow()) {
      pauseNow();
      return;
    }
    await startPlay();
  }

  function pauseNow(): void {
    endCountIn();
    if (hasTab) api?.pause();
    else stem?.pause();
    updatePlayButton();
  }

  function stopAll(userAction: boolean): void {
    countInCancel?.();
    endCountIn();
    stopReview();
    if (waitRun) stopWait(true);
    if (hasTab) {
      endPass('stop');
      try {
        api?.stop();
      } catch {
        // ignore
      }
    } else if (stem) {
      stem.pause();
      stem.seekTo(loopA ?? 0);
    }
    if (userAction) setFeedback('');
    updatePlayButton();
  }

  async function startPlay(): Promise<void> {
    if (!ready) {
      setNotice(t('El reproductor aún se está cargando; espera un momento.'));
      return;
    }
    // Resume the audio contexts inside the user gesture.
    void stem?.context.resume();
    void metroCtx?.resume();
    stopReview();
    suppressPasses = false;
    if (mode === 'wait') {
      await startWait();
      return;
    }
    const verify = hasTab && (mode === 'play' || mode === 'speed');
    if (mode === 'speed') {
      if (!ensureTrainer()) return;
    }
    if (verify) {
      await ensureListening();
      if (!active) return;
    }
    // With the synthesizer alphaTab plays the count-in bar itself (in time with the song).
    const countIn = stageOpts.countIn && hasTab;
    if (countIn && audioMode()) {
      const ok = await runCountIn();
      if (!ok) return;
    }
    doPlay(countIn && !audioMode());
  }

  function doPlay(synthCount = false): void {
    try {
      if (hasTab) {
        if (api) {
          if (!loopActive()) {
            api.playbackRange = null;
            api.isLooping = false;
          }
          applyMetronome();
          api.countInVolume = synthCount ? countInVolume() : 0;
          synthCountIn = synthCount;
          if (synthCount) setFeedback(t('Cuenta de entrada… prepárate.'));
          api.play();
        }
      } else {
        stem?.play();
      }
    } catch (err) {
      setError(t('No se pudo reproducir: {error}', { error: errText(err) }));
    }
    updatePlayButton();
  }

  function onStateChanged(playing: boolean, stopped: boolean): void {
    updatePlayButton();
    // alphaTab reports "stopped" right when its count-in starts: the count-in only ends on
    // pause/stop (pauseNow, stopAll) or when the song starts (onPosition).
    if (!playing) {
      clock.stop(anchor.songMs);
      endPass(stopped ? 'stop' : 'pause');
    }
  }

  function endCountIn(): void {
    if (!synthCountIn) return;
    synthCountIn = false;
    stage.showCount(null);
    if (mode !== 'wait') setFeedback('');
  }

  // ---------------------------------------------------------------- speed / pitch

  function setSpeed(frac: number): void {
    speed = clamp(frac, 0.25, 2);
    speedRange.value = String(Math.round(speed * 100));
    speedLabel.textContent = `${Math.round(speed * 100)} %`;
    stage.setSpeed(speed);
    abortPass();
    if (api) {
      try {
        api.playbackSpeed = speed;
      } catch {
        // ignore
      }
    }
    if (stem && (!hasTab || !api)) stem.playbackRate = speed;
  }

  speedRange.addEventListener('input', () => {
    if (mode === 'speed' && trainer) trainer = null;
    setSpeed(Number(speedRange.value) / 100);
  });

  function setSemitones(n: number): void {
    const v = clamp(Math.round(n), -6, 6);
    semiLabel.textContent = v > 0 ? `+${v}` : String(v);
    persist({ semitones: v });
    if (stem) stem.semitones = v;
    applySynthTranspose();
    applySemitonesToEvents();
    abortPass();
  }

  semiRange.addEventListener('input', () => setSemitones(Number(semiRange.value)));
  semiField.title =
    t('Cambia el tono del audio (o del sintetizador) sin cambiar la velocidad. Al verificar, las notas esperadas se transportan igual: afina tu guitarra o usa cejilla para tocar en ese tono.');

  // ---------------------------------------------------------------- track / source / mode

  trackSelect.addEventListener('change', () => {
    if (!api || !score) return;
    const i = Number(trackSelect.value);
    persist({ trackIndex: i });
    abortPass();
    stopWait(false);
    try {
      api.renderTracks([score.tracks[i]]);
    } catch (err) {
      setError(t('No se pudo cambiar de pista: {error}', { error: errText(err) }));
    }
    rebuildEvents();
    buildProfile(i);
    overlay.clearMarks();
    setTimeout(() => {
      applySynthTranspose();
      applyMuteSynth();
    }, 300);
  });

  const AUDIO_PREF_KEY = 'tabbithop.escucharCancion';

  /** Whether the recording should play: the saved choice, else only in "Escuchar y seguir". */
  function audioWanted(m: Mode): boolean {
    const pref = localStorage.getItem(AUDIO_PREF_KEY);
    return pref === 'on' ? true : pref === 'off' ? false : m === 'listen';
  }

  /** The "Escuchar la canción" switch (explicit = the user pressed it: remember the choice). */
  function chooseAudio(on: boolean, explicit: boolean): void {
    if (explicit) localStorage.setItem(AUDIO_PREF_KEY, on ? 'on' : 'off');
    if (!hasAudio || !content) return;
    sourceSelect.value = on ? 'audio' : 'synth';
    sourceSelect.dispatchEvent(new Event('change'));
  }

  sourceSelect.addEventListener('change', () => {
    const wantAudio = sourceSelect.value === 'audio';
    if (wantAudio === useAudio || !content) return;
    stopAll(false);
    useAudio = wantAudio;
    const token = loadToken;
    const lp = loopActive() ? readLoop() : null;
    pendingLoop = lp;
    setNotice(wantAudio ? t('Cambiando al audio original…') : t('Cargando el sintetizador…'));
    void buildPlayback(token)
      .then(() => {
        if (token === loadToken) setNotice(null);
      })
      .catch((err) => setError(t('No se pudo cambiar de fuente: {error}', { error: errText(err) })));
    syncPanel.hidden = !(hasTab && hasAudio && useAudio);
    muteSynth.label.hidden = useAudio;
    stage.setAudio(hasTab && hasAudio && song?.cifra !== undefined && !content.isExercise, useAudio);
  });

  muteSynth.input.addEventListener('change', () => applyMuteSynth());

  modeSelect.addEventListener('change', () => {
    stopAll(false);
    mode = modeSelect.value as Mode;
    if (song?.cifra && (mode === 'wait' || mode === 'play' || mode === 'listen')) localStorage.setItem(CHORD_MODE_KEY, mode);
    if (hasAudio && hasTab && song?.cifra !== undefined && !content?.isExercise && localStorage.getItem(AUDIO_PREF_KEY) === null) {
      chooseAudio(audioWanted(mode), false);
    }
    muteOwnGuitar();
    applyMuteSynth();
    trainer = null;
    overlay.clearMarks();
    overlay.showCurrent(null);
    stage.clearResults();
    updateModeUi();
    updatePlayButton();
  });

  function updateModeUi(): void {
    const verifying = mode === 'play' || mode === 'speed';
    trField.hidden = mode !== 'speed';
    trInfo.hidden = mode !== 'speed';
    recordCheck.label.hidden = !hasTab || !(verifying || mode === 'wait');
    muteSynth.label.hidden = !hasTab || audioMode();
    stage.root.classList.toggle('mode-wait', mode === 'wait');
    stage.setCurrent(null);
    if (mode === 'speed') {
      trInfo.textContent =
        t('Elige un bucle (compases desde/hasta). Empiezo despacio y subo de 5 en 5 % cada vez que lo tocas limpio.');
    }
    micNotice.hidden = true;
    if (verifying || mode === 'wait') showMicHints();
    setFeedback(
      mode === 'wait'
        ? t('Pulsa «Empezar»: el cursor se queda en cada nota hasta que la toques.')
        : mode === 'listen'
          ? t('Escuchar y seguir: suena el acompañamiento al compás de la cinta (sin micrófono).')
          : '',
    );
  }

  function showMicHints(): void {
    const parts: string[] = [];
    // Clicks do not confuse the check; only a guitar or the recording on the speaker does.
    const loudTrack = audioMode() || !muteSynth.input.checked;
    if ((mode === 'play' || mode === 'speed') && loudTrack) parts.push(t('Usa auriculares: si no, el micrófono recogerá la pista y fallará la corrección.'));
    if (!hasCalibratedLatency()) parts.push(t('Aún no has calibrado la latencia, así que los tiempos pueden salir desplazados.'));
    micNotice.replaceChildren(parts.join(' '));
    if (!hasCalibratedLatency()) {
      micNotice.append(' ', button(t('Ir a «Micrófono y calibración»'), () => app.navigate('laboratorio')));
    }
    micNotice.hidden = parts.length === 0;
  }

  async function ensureListening(): Promise<boolean> {
    if (listener.active) return true;
    const mic = await listener.start();
    if (!mic) {
      micNotice.hidden = false;
      micNotice.replaceChildren(
        t('No hay micrófono disponible: se reproduce sin verificar lo que tocas. Pulsa «Activar micrófono» arriba para activarlo.'),
      );
      return false;
    }
    showMicHints();
    return true;
  }

  // ---------------------------------------------------------------- mixer

  function buildMixer(): void {
    mixerBody.replaceChildren();
    soloSaved = null;
    soloBtn.textContent = t('Solo guitarra');
    const stems = (decoded ?? []).filter((s) => s.kind !== 'mix');
    if (!stem || stems.length === 0) {
      mixer.hidden = true;
      return;
    }
    mixer.hidden = false;
    soloBtn.hidden = !stems.some((s) => s.kind === 'guitar');
    for (const s of stems) {
      const kind = s.kind as StemKind;
      const r = rangeInput(0, 100, 5, Math.round(stem.getVolume(kind) * 100), STEM_LABELS[kind]);
      const val = el('span', { className: 'pr-val', text: `${r.value} %` });
      r.dataset.kind = kind;
      r.addEventListener('input', () => {
        val.textContent = `${r.value} %`;
        stem?.setVolume(kind, Number(r.value) / 100);
        persist({ stemVolumes: { ...(song?.stemVolumes ?? {}), [kind]: Number(r.value) / 100 } });
      });
      mixerBody.append(field(STEM_LABELS[kind], el('span', { className: 'pr-inline' }, [r, val])));
    }
  }

  function setMixerValue(kind: StemSourceKind, v: number): void {
    stem?.setVolume(kind, v);
    const r = mixerBody.querySelector<HTMLInputElement>(`input[data-kind="${kind}"]`);
    if (r) {
      r.value = String(Math.round(v * 100));
      r.dispatchEvent(new Event('input'));
    }
  }

  function toggleSolo(): void {
    if (!stem) return;
    const kinds = (decoded ?? []).filter((s) => s.kind !== 'mix').map((s) => s.kind);
    if (soloSaved) {
      for (const k of kinds) setMixerValue(k, soloSaved[k] ?? (k === 'guitar' ? 0 : 1));
      soloSaved = null;
      soloBtn.textContent = t('Solo guitarra');
    } else {
      soloSaved = {};
      for (const k of kinds) {
        soloSaved[k] = stem.getVolume(k);
        setMixerValue(k, k === 'guitar' ? 1 : 0);
      }
      soloBtn.textContent = t('Quitar solo (volver a la mezcla)');
    }
  }

  // ---------------------------------------------------------------- sync

  function applySyncPoints(updatePlayer: boolean): void {
    if (!score || !song || !tempoMap) return;
    const n = score.masterBars.length;
    const offset = Math.max(0, song.audioOffsetMs);
    const startsMs = barStartMs(score, tempoMap);
    const pts = song.syncPoints
      .filter((p) => p.barIndex > 0 && p.barIndex < n)
      .sort((a, b) => a.barIndex - b.barIndex);
    const flat = [{ barIndex: 0, barPosition: 0, barOccurence: 0, millisecondOffset: offset }];
    for (const p of pts) flat.push({ barIndex: p.barIndex, barPosition: 0, barOccurence: 0, millisecondOffset: p.ms });
    // Closing point: after the last sync point the audio is assumed to run at the tab's tempo.
    const lastP = pts.length > 0 ? pts[pts.length - 1] : { barIndex: 0, ms: offset };
    const endMs = tickToMs(tempoMap, totalTicks);
    flat.push({
      barIndex: n - 1,
      barPosition: 1,
      barOccurence: 0,
      millisecondOffset: lastP.ms + (endMs - (startsMs[lastP.barIndex] ?? 0)),
    });
    try {
      score.applyFlatSyncPoints(flat);
      if (updatePlayer) api?.updateSyncPoints();
    } catch (err) {
      setError(t('No se pudo aplicar la sincronización: {error}', { error: errText(err) }));
    }
    syncInfo.textContent =
      pts.length > 0
        ? t('Puntos fijados: {points}', { points: pts.map((p) => t('compás {bar} = {time}', { bar: p.barIndex + 1, time: fmtTime(p.ms) })).join(' · ') })
        : t('Sin puntos extra: el audio va a la velocidad de la tab desde el compás 1.');
    abortPass();
  }

  const ytActive = (): boolean => stem !== null && ytStem !== null && audioMode();

  /** Marks "the chord of the bar in the box starts now" in the video and moves to the next bar. */
  function markChordChange(): void {
    if (!stem || !ytStem || !score) return;
    const bar = clamp((Number.parseInt(barPointInput.value, 10) || 1) - 1, 0, score.masterBars.length - 1);
    setSyncPointHere();
    const next = Math.min(score.masterBars.length, bar + 2);
    barPointInput.value = String(next);
    ytInfo.textContent = t('Marcado el compás {bar} en {time}. Siguiente: compás {next}.', { bar: bar + 1, time: fmtTime(stem.currentTimeMs), next });
  }

  async function saveYouTube(raw: string): Promise<void> {
    if (!song) return;
    const id = raw.trim() === '' ? null : parseYouTubeId(raw);
    if (raw.trim() !== '' && !id) {
      ytInfo.textContent = t('No reconozco ese link de YouTube.');
      return;
    }
    stopAll(false);
    persist({ youtubeId: id });
    if (song.id !== undefined) await db.songs.update(song.id, { youtubeId: id }).catch(() => undefined);
    hasAudio = id !== null || (content?.audio.length ?? 0) > 0;
    useAudio = hasAudio;
    sourceField.hidden = !(hasTab && hasAudio);
    sourceSelect.value = useAudio ? 'audio' : 'synth';
    syncPanel.hidden = !(hasTab && hasAudio);
    ytInfo.textContent = id ? t('Cargando el video…') : t('Video quitado: vuelve el sintetizador.');
    const token = loadToken;
    try {
      await prepareAudio(token);
      await buildPlayback(token);
      if (id) ytInfo.textContent = t('Listo. Dale ▶ y marca los cambios de acorde con M.');
    } catch (err) {
      ytInfo.textContent = t('No se pudo cargar: {error}', { error: errText(err) });
    }
  }

  function setOffset(ms: number): void {
    const v = Math.max(0, Math.round(ms));
    offsetInput.value = String(v);
    persist({ audioOffsetMs: v });
    applySyncPoints(true);
  }

  function nudgeOffset(d: number): void {
    setOffset((Number(offsetInput.value) || 0) + d);
  }

  offsetInput.addEventListener('change', () => setOffset(Number(offsetInput.value) || 0));

  function previewAudio(): void {
    if (!stem) return;
    if (api && playingNow()) api.pause();
    if (stem.isPlaying) {
      stem.pause();
      return;
    }
    stem.seekTo(0);
    stem.play();
  }

  function tapOffset(): void {
    if (!stem || !audioMode()) return;
    setOffset(stem.currentTimeMs - getLatencyMs());
    setFeedback(t('Desfase fijado en {ms} ms. Escucha y ajústalo con los botones ±.', { ms: Math.round(song?.audioOffsetMs ?? 0) }), 'good');
  }

  function setSyncPointHere(): void {
    if (!stem || !song) return;
    const bar = clamp((Number.parseInt(barPointInput.value, 10) || 1) - 1, 0, (score?.masterBars.length ?? 1) - 1);
    const ms = Math.round(stem.currentTimeMs);
    if (bar === 0) {
      setOffset(ms);
      return;
    }
    const pts = song.syncPoints.filter((p) => p.barIndex !== bar);
    pts.push({ barIndex: bar, ms });
    persist({ syncPoints: pts });
    applySyncPoints(true);
  }

  function clearSyncPoints(): void {
    persist({ syncPoints: [] });
    applySyncPoints(true);
  }

  // ---------------------------------------------------------------- metronome & clock
  //
  // With the synthesizer, alphaTab plays the beat clicks and the count-in itself: they are
  // rendered into the same sample stream as the music, so they can never drift from it.
  // With the original audio (or for the eighth-note clicks) our Metronome follows the song
  // through the smoothed SongClock, shifted by the output latency so it matches what is heard.

  function ensureMetroCtx(): AudioContext {
    if (stem) return stem.context;
    metroCtx ??= new AudioContext();
    return metroCtx;
  }

  /** True when alphaTab's synthesizer is the sound source (it clicks the beats itself). */
  const synthClicks = (): boolean => hasTab && api !== null && !audioMode();

  const countInVolume = (): number => clamp(stageOpts.vol + 0.3, 0.4, 1);

  /** Output latency (ms) of the playback: what is heard lags what is rendered by this much. */
  function outLatencyMs(): number {
    const ctx = stem?.context ?? metroCtx;
    const s = ctx ? ctx.outputLatency || ctx.baseLatency || 0 : 0;
    return clamp(s * 1000, 0, 400);
  }

  /** Song ms being heard right now (the clock runs on rendered audio). */
  function heardSongMs(now: number): number {
    return clock.running ? clock.songMsAt(now - outLatencyMs()) : clock.songMsAt(now);
  }

  function rebuildMetronome(): void {
    disposeMetronome();
    if (!stem && !hasTab) return;
    metro = new Metronome(ensureMetroCtx());
    applyMetronome();
  }

  function applyMetronome(): void {
    const o = stageOpts;
    const synth = synthClicks();
    if (api) {
      try {
        api.metronomeVolume = o.met && synth ? o.vol : 0;
      } catch {
        // Applied again when the player is ready.
      }
    }
    if (!metro) return;
    metro.volume = o.vol;
    if (!o.met || (synth && !o.sub)) {
      metro.unfollow();
      return;
    }
    metro.subdivision = o.sub ? 2 : 1;
    // With the synthesizer the beats come from alphaTab: ours only adds the "and" clicks.
    metro.accents = synth ? Array<Accent>(12).fill('off') : ['strong'];
    startFollow();
  }

  function onStageOptions(o: StageOptions): void {
    stageOpts = o;
    void ensureMetroCtx().resume();
    applyMetronome();
  }

  function currentGrid(): GridBeat[] {
    if (hasTab && score) return beatGrid(score);
    const beats = song?.beats ?? [];
    return beats.map((b) => ({ timeMs: b.time * 1000, downbeat: b.downbeat }));
  }

  function followPosition(): FollowPosition | null {
    const ctx = metro ? (stem?.context ?? metroCtx) : null;
    if (!ctx) return null;
    const now = performance.now();
    return {
      songMs: heardSongMs(now),
      ctxTime: perfMsToCtx(ctx, now),
      rate: speed,
      playing: playingNow() && clock.running,
    };
  }

  function startFollow(): void {
    if (!metro) return;
    const grid = currentGrid();
    if (grid.length === 0) {
      setNotice(song?.beats === null && !hasTab ? t('Calculando pulsos…') : t('No hay pulsos para el metrónomo en esta canción.'));
      return;
    }
    if (score) metro.beatsPerBar = score.masterBars[0].timeSignatureNumerator;
    metro.follow(grid, followPosition);
  }

  // ---------------------------------------------------------------- play screen

  /** Animation loop of the play screen. */
  let shownTick = 0;
  let waitTargetTick: number | null = null;
  /** Wait mode: when the strum guide started (it keeps the song's tempo). */
  let guideStart: number | null = null;
  function guideTick(now: number): number {
    if (!tempoMap) return 0;
    if (guideStart === null) guideStart = now;
    const at = waitTargetTick ?? 0;
    const seg = [...tempoMap.segments].reverse().find((sg) => sg.tick <= at) ?? tempoMap.segments[0];
    const bpm = seg?.bpm ?? 100;
    return ((now - guideStart) * speed * 960 * bpm) / 60000;
  }
  function startFrames(): void {
    if (frameId !== null) return;
    const step = (): void => {
      frameId = requestAnimationFrame(step);
      if (!ribbon || !tempoMap) return;
      if (waitRun && waitTargetTick !== null) {
        shownTick += (waitTargetTick - shownTick) * 0.18;
        if (Math.abs(waitTargetTick - shownTick) < 2) shownTick = waitTargetTick;
        stage.frame(shownTick, false, guideTick(performance.now()));
        return;
      }
      shownTick = msToTick(tempoMap, Math.max(0, heardSongMs(performance.now())));
      stage.frame(shownTick, playingNow() && clock.running);
    };
    frameId = requestAnimationFrame(step);
  }

  function stopFrames(): void {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
  }

  function rebuildRibbon(): void {
    ribbon = null;
    if (score && events.length > 0) {
      try {
        ribbon = buildRibbonModel(score, clamp(song?.trackIndex ?? 0, 0, score.tracks.length - 1), events, beatById);
      } catch {
        ribbon = null;
      }
    }
    stage.setLyricTiming(timedLyrics(song?.cifra?.builtinId));
    stage.setModel(ribbon);
    updateOverlayRange();
  }

  function restartFromTop(): void {
    stopAll(true);
    stage.clearResults();
    overlay.clearMarks();
    clock.stop(tempoMap ? tickToMs(tempoMap, currentRange().startTick) : 0);
  }

  /** "Repetir": the whole song again from bar 1, playing at once (a bar loop set in the options is dropped). */
  async function repeatSong(): Promise<void> {
    if (!hasTab || !score) return;
    if (loopActive()) clearLoop();
    restartFromTop();
    lastTick = 0;
    await startPlay();
  }

  function seekToBar(bar: number): void {
    seekToTick(barTicks[bar] ?? 0);
  }

  /** Jump to `tick` (progress bar). In wait mode: to the first note at or after it. */
  function seekToTick(tick: number): void {
    if (!api || !score) return;
    const run = waitRun;
    if (run && !run.finished) {
      const ev = events.find((e) => e.tick >= tick - 1 && e.tick >= run.range.startTick - 1 && e.index <= run.toIdx);
      if (!ev) return;
      overlay.clearMarks();
      stage.clearResults();
      run.results = [];
      run.fromIdx = ev.index;
      run.matcher.reset(ev.index, run.toIdx);
      showWaitCurrent(run);
      return;
    }
    const bar = barOfTick(tick);
    const lp = loopActive() ? readLoop() : null;
    if (lp && (bar < lp.from || bar > lp.to)) clearLoop();
    if (pass) endPass('seek');
    try {
      api.tickPosition = Math.max(0, Math.round(tick));
    } catch {
      // Not ready yet.
    }
  }

  /** One bar of clicks (free mode) at the tempo of the range start, then resolves true. */
  function runCountIn(): Promise<boolean> {
    return new Promise((resolve) => {
      const ctx = ensureMetroCtx();
      const m = new Metronome(ctx);
      m.volume = countInVolume();
      let bpm = 100;
      let beats = 4;
      let beatMs = 600;
      if (hasTab && score && tempoMap) {
        const r = currentRange();
        const mb = score.masterBars[r.fromBar];
        const lay = beatLayout(mb.timeSignatureNumerator, mb.timeSignatureDenominator);
        const seg = [...tempoMap.segments].reverse().find((s) => s.tick <= r.startTick) ?? tempoMap.segments[0];
        beats = lay.beats;
        beatMs = (lay.beatTicks / 960) * (60000 / seg.bpm);
        bpm = seg.bpm;
      } else if (song?.bpm) {
        bpm = song.bpm;
      }
      m.beatsPerBar = beats;
      m.bpm = 60000 / (beatMs / speed) || bpm;
      m.countIn = 1;
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        countInCancel = null;
        unsub();
        m.dispose();
        stage.showCount(null);
        setFeedback('');
        updatePlayButton();
        resolve(ok);
      };
      const unsub = m.beat.on((b) => {
        if (b.beatIndex >= 0) finish(true);
        else stage.showCount(b.barBeat + 1);
      });
      countInCancel = () => finish(false);
      setFeedback(t('Cuenta previa… prepárate.'));
      updatePlayButton();
      m.start();
    });
  }

  // ---------------------------------------------------------------- audio-only player

  function onAudioPosition(ms: number): void {
    const now = performance.now();
    clock.report(ms, now, speed, stem?.isPlaying ?? false);
    anchor = { perfMs: now, songMs: clock.running ? clock.songMsAt(now) : ms };
    aoSlider.value = String(Math.round(ms));
    aoTime.textContent = `${fmtTime(ms)} / ${fmtTime(stem?.backingTrackDuration ?? 0)}`;
  }

  function onAudioEnded(): void {
    updatePlayButton();
    aoSlider.value = '0';
  }

  aoSlider.addEventListener('input', () => stem?.seekTo(Number(aoSlider.value)));

  function markLoop(which: 'A' | 'B'): void {
    if (!stem) return;
    const ms = stem.currentTimeMs;
    if (which === 'A') loopA = ms;
    else loopB = ms;
    if (loopA !== null && loopB !== null && loopB > loopA) {
      stem.setLoop(loopA, loopB);
      aoLoopText.textContent = t('Bucle {from} – {to}', { from: fmtTime(loopA), to: fmtTime(loopB) });
    } else {
      aoLoopText.textContent = which === 'A' ? t('A en {time}; marca B', { time: fmtTime(ms) }) : t('B en {time}; marca A', { time: fmtTime(ms) });
    }
  }

  /** Estimates beats of audio-only songs (once), without blocking the UI thread at load. */
  function ensureBeats(): void {
    if (hasTab || !song || song.beats !== null || !decoded) return;
    const buf = (decoded.find((s) => s.kind === 'drums') ?? decoded.find((s) => s.kind === 'mix') ?? decoded[0]).buffer;
    const token = loadToken;
    setNotice(t('Calculando pulsos…'));
    setTimeout(() => {
      if (token !== loadToken) return;
      try {
        const est = estimateBeatsFromBuffer(buf);
        if (est.bpm > 0 && est.beats.length > 0) {
          persist({ bpm: Math.round(est.bpm), beats: est.beats });
          setNotice(t('Tempo estimado: {bpm} BPM.', { bpm: Math.round(est.bpm) }));
          applyMetronome();
        } else {
          setNotice(t('No se pudieron detectar los pulsos de esta canción.'));
        }
      } catch {
        setNotice(t('No se pudieron detectar los pulsos de esta canción.'));
      }
    }, 50);
  }

  // ---------------------------------------------------------------- position & passes

  function onPosition(tick: number, isSeek: boolean): void {
    const now = performance.now();
    const prev = lastTick;
    lastTick = tick;
    const playing = playingNow();
    // alphaTab reports a seek when the count-in starts and when the song starts after it;
    // the first regular position means the song itself is playing.
    if (playing && synthCountIn && !isSeek) endCountIn();
    if (tempoMap) {
      const songMs = tickToMs(tempoMap, tick);
      clock.report(songMs, now, speed, playing && !synthCountIn);
      anchor = { perfMs: now, songMs: clock.running ? clock.songMsAt(now) : songMs };
    }
    const bar = barOfTick(tick);
    if (isSeek) barPointInput.value = String(bar + 1);
    if (!playing || suppressPasses || synthCountIn) return;
    const wantsPass = hasTab && (mode === 'play' || mode === 'speed') && listener.active && events.length > 0;
    if (!wantsPass) return;
    const r = currentRange();
    if (pass && tick < prev - 240) {
      const nearEnd = prev >= r.endTick - 1920;
      endPass(r.looped && nearEnd ? 'wrap' : 'seek');
    }
    if (!pass) startPass(tick, r);
    // The smoothed clock keeps refining the timing reference of the running pass.
    else if (pass.speed === speed && clock.running) pass.anchor = { ...anchor };
  }

  /**
   * When the player should play `ev` (perf ms): when it is HEARD, i.e. the rendered time
   * plus the output latency. The screen and the clicks follow the same heard time.
   */
  function expectedFor(p: { anchor: Anchor; speed: number }, ev: ExpectedEvent): number {
    return p.anchor.perfMs + (ev.timeMs - p.anchor.songMs) / p.speed + outLatencyMs();
  }

  function startPass(tick: number, r: RangeInfo): void {
    const atStart = tick <= r.startTick + 960;
    const from = atStart ? r.startTick - 1 : tick - 30;
    const inRange = events.filter((e) => e.tick >= from && e.tick < r.endTick);
    if (inRange.length === 0) return;
    const fromIdx = inRange[0].index;
    const toIdx = inRange[inRange.length - 1].index;
    const s = getSettings();
    const p: Pass = {
      matcher: null as unknown as LiveMatcher,
      results: [],
      anchor: { ...anchor },
      startTick: tick,
      fromIdx,
      toIdx,
      fullStart: atStart,
      completed: false,
      speed,
      mode,
      recorder: null,
      take: null,
      songStartMs: audioMode() && stem ? stem.currentTimeMs : anchor.songMs,
      range: r,
      discard: false,
      ui: true,
      token: loadToken,
    };
    p.matcher = new LiveMatcher(events, {
      mode: 'play',
      a4: s.a4,
      toleranceCents: s.toleranceCents,
      expectedPerfMs: (ev) => expectedFor(p, ev),
      fromIndex: fromIdx,
      toIndex: toIdx,
    });
    p.matcher.results.on((res) => onPassResult(p, res));
    listener.register(p.matcher, performance.now() - 800);
    if (pass) pass.ui = false;
    for (const f of finishing) f.ui = false;
    pass = p;
    ensurePassTimer();
    overlay.clearMarks();
    stage.clearResults();
    setFeedback(t('Toca con la pista…'));

    p.recorder = startRecorder();
  }

  /** Records the microphone while the player practises (option "Grabar mis intentos"); null when off or unavailable. */
  function startRecorder(): TakeRecorder | null {
    const stream = listener.stream;
    if (!recordCheck.input.checked || !stream) return null;
    try {
      const rec = new TakeRecorder();
      rec.start(stream);
      return rec;
    } catch {
      return null;
    }
  }

  function ensurePassTimer(): void {
    if (passTimer !== null) return;
    passTimer = setInterval(() => {
      const now = performance.now();
      if (pass) pass.matcher.tick(now);
      for (const f of finishing) f.matcher.tick(now);
      if (!pass && finishing.size === 0 && passTimer !== null) {
        clearInterval(passTimer);
        passTimer = null;
      }
    }, 50);
  }

  /**
   * When a note that asks for a technique (hammer-on, bend, vibrato...) was played, waits for
   * the technique to happen (it comes after the attack) and then lights the badge on the ribbon:
   * green when it was heard, dim when it was not.
   */
  function checkTechnique(eventIndex: number, centerPerfMs: number): void {
    const wanted = events[eventIndex]?.techniques.filter((tc) => HEARABLE_TECHNIQUES.includes(tc)) ?? [];
    if (wanted.length === 0) return;
    setTimeout(() => {
      const heard = listener.hearTechniques(centerPerfMs - 200, centerPerfMs + 1100);
      stage.techResult(eventIndex, wanted.every((w) => heard.some((h) => techniqueMatches(w, h.technique))));
    }, 1200);
  }

  function onPassResult(p: Pass, r: EventResult): void {
    p.results.push(r);
    if (!p.ui) return;
    const beat = beatId2Beat(r.eventIndex);
    if (r.hit && r.offsetMs !== null) {
      const off = r.offsetMs;
      const kind: ResultKind = Math.abs(off) <= ON_TIME_MS ? 'good' : off < 0 ? 'early' : 'late';
      stage.result(r.eventIndex, kind, off);
      checkTechnique(r.eventIndex, expectedFor(p, events[r.eventIndex]) + off);
      if (beat) overlay.mark(beat, kind === 'good' ? 'good' : 'warn', signedMs(off));
    } else {
      stage.result(r.eventIndex, 'wrong', null);
      if (r.heard) setFeedback(t('Te escuché, pero sonó {note}.', { note: r.heard }), 'bad');
      if (beat) overlay.mark(beat, 'bad', t('Fallada'));
    }
  }

  function beatId2Beat(eventIndex: number): alphaTab.model.Beat | undefined {
    const ev = events[eventIndex];
    return ev ? beatById.get(ev.beatId) : undefined;
  }

  function abortPass(): void {
    if (!pass) return;
    const p = pass;
    pass = null;
    listener.unregister(p.matcher);
    if (p.recorder?.isRecording) void p.recorder.stop().catch(() => undefined);
  }

  type PassEnd = 'wrap' | 'finished' | 'pause' | 'stop' | 'seek';

  function endPass(reason: PassEnd): void {
    const p = pass;
    if (!p) return;
    pass = null;
    const nearEnd = lastTick >= p.range.endTick - 960;
    p.completed = reason === 'wrap' || reason === 'finished' || (reason === 'stop' && nearEnd);
    if (reason === 'seek') p.discard = true;
    if (p.recorder?.isRecording) {
      p.take = p.recorder
        .stop()
        .then((t) => ({ blob: t.blob, mimeType: t.mimeType }))
        .catch(() => null);
    }
    finishing.add(p);
    ensurePassTimer();
    const lastEv = events[p.toIdx];
    const now = performance.now();
    const waitMs = p.completed && lastEv ? clamp(expectedFor(p, lastEv) + PASS_FLUSH_MS - now, 0, 4000) : PASS_FLUSH_MS;
    setTimeout(() => void finalizePass(p), waitMs);
  }

  async function finalizePass(p: Pass): Promise<void> {
    p.matcher.tick(performance.now());
    listener.unregister(p.matcher);
    finishing.delete(p);
    if (p.discard || p.results.length < MIN_SAVED_RESULTS) return;
    if (p.mode === 'speed' && !(p.completed && p.fullStart)) return;
    if (p.token !== loadToken) return;

    const results = [...p.results].sort((a, b) => a.eventIndex - b.eventIndex);
    const sc = computeScore(results, p.mode);
    const bars = barStats(results);
    const barsUsed = bars.map((b) => b.bar);
    const rec: AttemptRecord = {
      songId: song?.id ?? null,
      date: Date.now(),
      mode: content?.attemptMode && p.mode === 'play' ? content.attemptMode : p.mode,
      fromBar: Math.min(...barsUsed),
      toBar: Math.max(...barsUsed),
      speed: p.speed,
      score: sc,
      bars,
      recordingId: null,
    };
    let take: TakeInfo | null = null;
    const takeData = p.take ? await p.take : null;
    const startMs = p.range.startTick;
    const durMs =
      tempoMap !== null ? tickToMs(tempoMap, p.range.endTick) - tickToMs(tempoMap, startMs) : 0;
    try {
      const id = await addAttempt(rec);
      rec.id = id;
      if (takeData && takeData.blob.size > 0) {
        const rid = await addRecording({
          attemptId: id,
          date: rec.date,
          blob: takeData.blob,
          mimeType: takeData.mimeType,
          songStartMs: p.songStartMs,
          speed: p.speed,
        });
        await setAttemptRecording(id, rid);
        rec.recordingId = rid;
        take = {
          blob: takeData.blob,
          mimeType: takeData.mimeType,
          songStartMs: p.songStartMs,
          speed: p.speed,
          startTick: p.startTick,
          endTick: p.range.endTick,
          durationMs: durMs,
        };
      }
    } catch (err) {
      setError(t('No se pudo guardar el intento: {error}', { error: errText(err) }));
    }
    showResult(rec, take);
    void refreshHeat();

    if (p.mode === 'speed' && trainer && p.completed && p.fullStart) {
      const rep = trainer.report(sc);
      trInfo.textContent = t(rep.message);
      history.unshift(`${Math.round(p.speed * 100)} % → ${sc.total} (${rep.message})`);
      renderHistory();
      if (rep.finished) {
        setFeedback(t('🎉 {message} ¡Has llegado a la velocidad objetivo!', { message: rep.message }), 'good');
        trainer = null;
        stopAll(false);
        return;
      }
      if (Math.abs(rep.newSpeed - speed) > 1e-6) setSpeed(rep.newSpeed);
    }
  }

  // ---------------------------------------------------------------- speed trainer

  function ensureTrainer(): boolean {
    if (!loopActive()) {
      setNotice(t('El entrenador de velocidad necesita un bucle: elige «Compases desde / hasta» y marca «Bucle».'));
      return false;
    }
    if (!trainer) {
      const startPct = clamp(Number(trStart.value) || 60, 40, 90);
      trainer = new SpeedTrainer({ startPct, targetPct: 100, stepPct: 5 });
      history.length = 0;
      renderHistory();
      setSpeed(trainer.speed);
      trInfo.textContent = t('Empiezo al {pct} %. Objetivo: 100 %.', { pct: startPct });
    }
    return true;
  }

  trStart.addEventListener('change', () => {
    trainer = null;
  });

  function renderHistory(): void {
    historyList.replaceChildren(...history.slice(0, 8).map((h) => el('li', { text: h })));
  }

  // ---------------------------------------------------------------- results

  function showResult(rec: AttemptRecord, take: TakeInfo | null): void {
    const sc = rec.score;
    const timing =
      sc.timingPct === null
        ? '—'
        : t('{pct} % ({early} adelantadas, {late} atrasadas)', { pct: sc.timingPct, early: sc.early, late: sc.late });
    const stat = (label: string, value: string): HTMLElement =>
      el('div', {}, [el('strong', { text: value }), el('span', { className: 'label', text: label })]);
    resultBox.hidden = false;
    stage.setHopMood(sc.total >= 85 ? 'joy' : sc.total < 60 ? 'hmm' : 'idle');
    resultBox.replaceChildren(
      el('h3', { text: t('Resultado de la pasada') }),
      el('div', { className: 'pr-total' }, [
        el('span', { className: 'pr-total-num', text: String(sc.total) }),
        el('span', { className: 'pr-total-grade', text: t(gradeLabel(sc.total)) }),
      ]),
      el('div', { className: 'stat-grid' }, [
        stat(t('Notas'), `${sc.notesPct} %`),
        stat(t('Ritmo'), timing),
        stat(t('Limpieza'), `${sc.cleanPct} %`),
        stat(t('Fallos'), t('{done} de {total}', { done: sc.misses, total: sc.hits + sc.misses })),
      ]),
    );
    if (sc.meanOffsetMs !== null) {
      resultBox.append(
        el('p', {
          className: 'muted small',
          text: t('Desvío medio: {offset} ({tendency}).', { offset: signedMs(sc.meanOffsetMs), tendency: sc.meanOffsetMs < 0 ? t('tiendes a adelantarte') : t('tiendes a atrasarte') }),
        }),
      );
    }
    history.unshift(
      `${new Date(rec.date).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })} · ${MODE_LABELS[(rec.mode === 'warmup' ? 'play' : rec.mode) as Mode] ?? rec.mode} · ${Math.round(rec.speed * 100)} % · ${sc.total} (${t(gradeLabel(sc.total))})`,
    );
    renderHistory();
    setFeedback(t('{grade}: {total} puntos. Abajo tienes el detalle.', { grade: t(gradeLabel(sc.total)), total: sc.total }), sc.total >= 75 ? 'good' : '');
    if (take) {
      const hasStems = audioMode() && stem !== null;
      resultBox.append(
        el('div', { className: 'pr-row' }, [
          button(t('Escuchar mi toma'), () => void reviewTake('take', take)),
          button(t('Original'), () => void reviewTake('original', take)),
          button(t('Juntas'), () => void reviewTake('together', take)),
          button(t('Parar'), () => stopReview()),
        ]),
        el('p', {
          className: 'muted small',
          text: hasStems
            ? t('«Original» suena con la guitarra original sola; «Juntas» mezcla tu toma con la pista sin guitarra.')
            : t('«Original» reproduce el fragmento con el sintetizador; «Juntas» lo mezcla con tu toma.'),
        }),
      );
    }
  }

  // ---------------------------------------------------------------- take review (Fase 4)

  function stopReview(): void {
    if (!review) return;
    const r = review;
    review = null;
    r.stop();
    suppressPasses = false;
  }

  async function reviewTake(kind: 'take' | 'original' | 'together', take: TakeInfo): Promise<void> {
    stopReview();
    stopAll(false);
    suppressPasses = true;
    const cleanups: (() => void)[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stopper = {
      stop: () => {
        if (timer !== null) clearTimeout(timer);
        for (const c of cleanups.splice(0)) {
          try {
            c();
          } catch {
            // ignore
          }
        }
      },
    };
    review = stopper;
    const lenMs = Math.max(1000, take.durationMs / take.speed);
    const stopLater = (): void => {
      timer = setTimeout(() => {
        if (review === stopper) stopReview();
      }, lenMs + 400);
    };

    try {
      let takeBuf: AudioBuffer | null = null;
      if (kind === 'take') {
        const pb = playBlob(take.blob);
        cleanups.push(() => pb.stop());
        void pb.done.then(() => {
          if (review === stopper) stopReview();
        }).catch(() => {
          setError(t('No se pudo reproducir la grabación.'));
          if (review === stopper) stopReview();
        });
        return;
      }

      if (audioMode() && stem) {
        const s = stem;
        const kinds = (decoded ?? []).filter((d) => d.kind !== 'mix').map((d) => d.kind);
        const saved: Partial<Record<StemSourceKind, number>> = {};
        for (const k of kinds) saved[k] = s.getVolume(k);
        const hasGuitar = kinds.includes('guitar');
        if (kind === 'original' && hasGuitar) {
          for (const k of kinds) s.setVolume(k, k === 'guitar' ? 1 : 0);
        } else if (kind === 'together') {
          if (hasGuitar) s.setVolume('guitar', 0);
        }
        cleanups.push(() => {
          s.pause();
          for (const k of kinds) s.setVolume(k, saved[k] ?? 1);
          s.playbackRate = speed;
          s.setLoop(null);
        });
        if (kind === 'together') takeBuf = await s.context.decodeAudioData(await take.blob.arrayBuffer());
        s.setLoop(null);
        s.playbackRate = take.speed;
        s.seekTo(take.songStartMs);
        await sleep(350);
        if (review !== stopper) return;
        void s.context.resume();
        s.play();
        if (takeBuf) {
          const src = s.context.createBufferSource();
          src.buffer = takeBuf;
          src.connect(s.context.destination);
          src.start(s.context.currentTime + 0.02);
          cleanups.push(() => {
            try {
              src.stop();
            } catch {
              // already stopped
            }
          });
        }
        stopLater();
        return;
      }

      if (api) {
        const a = api;
        const wasMuted = muteSynth.input.checked;
        cleanups.push(() => {
          try {
            a.pause();
            a.playbackSpeed = speed;
            applyLoop();
          } catch {
            // ignore
          }
          muteSynth.input.checked = wasMuted;
          applyMuteSynth();
        });
        if (kind === 'together') {
          muteSynth.input.checked = true;
          applyMuteSynth();
          const pb = playBlob(take.blob);
          cleanups.push(() => pb.stop());
        }
        settingRange = true;
        a.playbackRange = { startTick: take.startTick, endTick: take.endTick };
        a.isLooping = false;
        a.playbackSpeed = take.speed;
        a.tickPosition = take.startTick;
        a.play();
        setTimeout(() => {
          settingRange = false;
        }, 0);
        stopLater();
      }
    } catch (err) {
      setError(t('No se pudo reproducir: {error}', { error: errText(err) }));
      stopReview();
    }
  }

  // ---------------------------------------------------------------- wait mode

  /** Short prompt for Wait Mode: the chord name (or the note), never a list of strings and frets. */
  function describeEvent(ev: ExpectedEvent): string {
    const names = ev.pitchClasses.map((pc) => (getLang() === 'en' ? NOTE_NAMES : NOTE_NAMES_ES)[pc]);
    if (ev.kind === 'chord') {
      const marked = beatById.get(ev.beatId)?.chord?.name;
      return marked && marked.trim() ? marked.trim() : names.join(' ');
    }
    const p = ev.positions[0];
    return p ? t('{note} (cuerda {string}, traste {fret})', { note: names[0], string: p.string, fret: p.fret }) : names[0];
  }

  async function startWait(): Promise<void> {
    if (!api || !score) return;
    if (events.length === 0) {
      setNotice(t('Esta pista no tiene notas que verificar.'));
      return;
    }
    const micOk = await ensureListening();
    if (!micOk || !active) {
      setFeedback(t('Este modo necesita el micrófono.'), 'bad');
      return;
    }
    const r = currentRange();
    const startTick = lastTick > r.startTick && lastTick < r.endTick ? lastTick - 30 : r.startTick - 1;
    const inRange = events.filter((e) => e.tick >= startTick && e.tick < r.endTick);
    if (inRange.length === 0) {
      setNotice(t('No hay notas en ese tramo.'));
      return;
    }
    overlay.clearMarks();
    stage.clearResults();
    const s = getSettings();
    const fromIdx = inRange[0].index;
    const toIdx = inRange[inRange.length - 1].index;
    const matcher = new LiveMatcher(events, {
      mode: 'wait',
      a4: s.a4,
      toleranceCents: s.toleranceCents,
      expectedPerfMs: () => 0,
      fromIndex: fromIdx,
      toIndex: toIdx,
    });
    const run: WaitRun = {
      matcher,
      results: [],
      timer: setInterval(() => matcher.tick(performance.now()), 50),
      fromIdx,
      toIdx,
      range: r,
      finished: false,
      recorder: startRecorder(),
    };
    waitRun = run;
    listener.register(matcher, performance.now());
    matcher.results.on((res) => {
      if (waitRun !== run) return;
      run.results.push(res);
      const beat = beatId2Beat(res.eventIndex);
      if (beat) overlay.mark(beat, 'good', t('Bien'));
      stage.result(res.eventIndex, 'good', null);
      checkTechnique(res.eventIndex, performance.now() - 100);
      setTimeout(() => advanceWait(run), 0);
    });
    matcher.wrong.on((w) => {
      if (waitRun !== run) return;
      setFeedback(t('Sonó: {note}. Inténtalo otra vez.', { note: w.detected }), 'bad');
      wrap.classList.add('pr-flash');
      stage.root.classList.add('flash');
      setTimeout(() => {
        wrap.classList.remove('pr-flash');
        stage.root.classList.remove('flash');
      }, 450);
    });
    updatePlayButton();
    showWaitCurrent(run);
  }

  function showWaitCurrent(run: WaitRun): void {
    const idx = run.matcher.current();
    if (idx > run.toIdx) {
      finishWait(run);
      return;
    }
    const ev = events[idx];
    if (!ev) return;
    const beat = beatById.get(ev.beatId);
    overlay.showCurrent(beat ?? null);
    stage.setCurrent(ev.index);
    if (waitTargetTick === null) shownTick = ev.tick;
    waitTargetTick = ev.tick;
    try {
      if (api && !playingNow()) api.tickPosition = ev.tick;
    } catch {
      // ignore
    }
    setFeedback(t('Toca: {event}', { event: describeEvent(ev) }));
    setHopProgress(idx - run.fromIdx, run.toIdx - run.fromIdx + 1);
    run.matcher.startWaitingAt(performance.now() + SETTLE_MS);
  }

  function advanceWait(run: WaitRun): void {
    if (waitRun !== run || run.finished) return;
    showWaitCurrent(run);
  }

  function onBeatClick(beat: alphaTab.model.Beat): void {
    const run = waitRun;
    if (!run || run.finished) return;
    const ev = events.find((e) => e.beatId === beat.id);
    if (!ev || ev.index < run.fromIdx || ev.index > run.toIdx) return;
    overlay.clearMarks();
    stage.clearResults();
    run.results = [];
    run.fromIdx = ev.index;
    run.matcher.reset(ev.index, run.toIdx);
    showWaitCurrent(run);
  }

  function finishWait(run: WaitRun): void {
    if (run.finished) return;
    run.finished = true;
    void saveWaitAttempt(run);
    cleanupWait(run);
    overlay.showCurrent(null);
  }

  function cleanupWait(run: WaitRun): void {
    clearInterval(run.timer);
    // Saved runs have already stopped it; this is for the ones that are dropped.
    if (run.recorder?.isRecording) void run.recorder.stop().catch(() => undefined);
    stage.setCurrent(null);
    waitTargetTick = null;
    guideStart = null;
    setHopProgress(0, null);
    listener.unregister(run.matcher);
    if (waitRun === run) waitRun = null;
    updatePlayButton();
  }

  function stopWait(save: boolean): void {
    const run = waitRun;
    if (!run) return;
    if (save && !run.finished && run.results.length >= MIN_SAVED_RESULTS) {
      run.finished = true;
      void saveWaitAttempt(run);
    }
    run.finished = true;
    cleanupWait(run);
    overlay.showCurrent(null);
  }

  async function saveWaitAttempt(run: WaitRun): Promise<void> {
    if (run.results.length === 0) return;
    const stopping = run.recorder?.isRecording ? run.recorder.stop().catch(() => null) : Promise.resolve(null);
    const sc = computeScore(run.results, 'wait');
    const bars = barStats(run.results);
    const used = bars.map((b) => b.bar);
    const rec: AttemptRecord = {
      songId: song?.id ?? null,
      date: Date.now(),
      mode: 'wait',
      fromBar: Math.min(...used),
      toBar: Math.max(...used),
      speed: 1,
      score: sc,
      bars,
      recordingId: null,
    };
    try {
      rec.id = await addAttempt(rec);
      const take = await stopping;
      if (take && take.blob.size > 0) {
        rec.recordingId = await addRecording({
          attemptId: rec.id,
          date: rec.date,
          blob: take.blob,
          mimeType: take.mimeType,
          songStartMs: events[run.fromIdx]?.timeMs ?? 0,
          speed: 1,
        });
        await setAttemptRecording(rec.id, rec.recordingId);
      }
    } catch (err) {
      setError(t('No se pudo guardar el intento: {error}', { error: errText(err) }));
    }
    showResult(rec, null);
    void refreshHeat();
  }

  // ---------------------------------------------------------------- heat map & weak spots

  async function refreshHeat(): Promise<void> {
    if (!song || song.id === undefined || !hasTab) {
      weakPanel.hidden = true;
      return;
    }
    const id = song.id;
    const token = loadToken;
    try {
      attemptsCache = await listAttempts(id);
    } catch {
      attemptsCache = [];
    }
    if (token !== loadToken) return;
    const heat: Map<number, BarHeat> = barHeat(attemptsCache);
    overlay.setHeat(heatOn ? heat : null, heatOn ? (bar) => setLoopBars(bar, bar) : null);
    stage.setHeat(heatOn ? new Map([...heat].map(([bar, h]) => [bar, h.rate])) : null);
    weakPanel.hidden = false;
    weakBody.replaceChildren();
    const sections = worstSections(heat);
    if (sections.length === 0) {
      weakBody.append(
        el('p', {
          className: 'muted',
          text: attemptsCache.length === 0 ? t('Todavía no hay intentos guardados. Toca y aquí aparecerán tus compases más difíciles.') : t('¡Sin puntos débiles claros por ahora!'),
        }),
      );
      return;
    }
    for (const sec of sections) {
      const label =
        sec.fromBar === sec.toBar
          ? t('Practicar compás {bar}', { bar: sec.fromBar + 1 })
          : t('Practicar compases {from}–{to}', { from: sec.fromBar + 1, to: sec.toBar + 1 });
      weakBody.append(
        el('div', { className: 'pr-row' }, [
          button(label, () => practiceSection(sec.fromBar, sec.toBar)),
          el('span', { className: 'muted small', text: t('{pct} % de fallos', { pct: Math.round(sec.rate * 100) }) }),
        ]),
      );
    }
  }

  function practiceSection(from: number, to: number): void {
    stopAll(false);
    mode = 'speed';
    modeSelect.value = 'speed';
    trainer = null;
    updateModeUi();
    setLoopBars(from, to);
    updatePlayButton();
    stage.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  heatCheck.input.addEventListener('change', () => {
    heatOn = heatCheck.input.checked;
    void refreshHeat();
  });

  // ---------------------------------------------------------------- keyboard & resize

  function onKey(e: KeyboardEvent): void {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || t?.isContentEditable) return;
    if (e.code === 'Space') {
      e.preventDefault();
      void onPlayClick();
    } else if ((e.key === 'm' || e.key === 'M') && ytActive()) {
      e.preventDefault();
      markChordChange();
    } else if ((e.key === 't' || e.key === 'T') && syncPanel.open && !syncPanel.hidden) {
      e.preventDefault();
      tapOffset();
    }
  }
  document.addEventListener('keydown', onKey);

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener('resize', () => {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => overlay.refresh(), 250);
  });

  // ---------------------------------------------------------------- view handle

  return {
    onShow(params: NavParams): void {
      active = true;
      stage.setBackLabel(app.backLabel());
      startFrames();
      if (params.alphaTex) {
        void loadExercise(params);
        return;
      }
      if (params.songId !== undefined) {
        if (song?.id === params.songId && content && !content.isExercise) {
          // Same song: keep the session, only apply the requested range / mode.
          if (params.fromBar !== undefined && params.toBar !== undefined && score) {
            setLoopBars(
              clamp(Math.min(params.fromBar, params.toBar), 0, score.masterBars.length - 1),
              clamp(Math.max(params.fromBar, params.toBar), 0, score.masterBars.length - 1),
            );
          }
          if (params.mode === 'wait' || params.mode === 'speed' || params.mode === 'play') {
            mode = params.mode;
            modeSelect.value = mode;
            trainer = null;
            updateModeUi();
          }
          void refreshHeat();
          return;
        }
        void loadSongById(params.songId, params);
        return;
      }
      if (!content) showEmpty();
    },
    onHide(): void {
      active = false;
      stopFrames();
      endCountIn();
      countInCancel?.();
      stopReview();
      if (waitRun) stopWait(true);
      if (pass) endPass('pause');
      try {
        if (hasTab) api?.pause();
        else stem?.pause();
      } catch {
        // ignore
      }
      listener.stop();
      flushPersist();
      updatePlayButton();
    },
  };
}
