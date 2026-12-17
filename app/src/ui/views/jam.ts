/**
 * "Jam libre": play anything, Hop names the song. Starts the microphone, feeds the jam engine
 * (src/jam/session.ts) with analysis frames and strums, and shows what it hears: the chord,
 * the key, the progression, the loop, the songs it matches, and the agents' trace.
 */
import type { SongRecord } from '../../core/contracts';
import { listSongs } from '../../db';
import { OnsetDetector } from '../../dsp/onset';
import { JamSession } from '../../jam/session';
import type { CoachState, JamSnapshot, SongMatch, TraceEntry } from '../../jam/types';
import { BUILTIN_CIFRAS } from '../../library/builtin/cifras';
import { importCifra } from '../../library/cifraImport';
import { t } from '../../i18n';
import { hopElement, type HopMood } from '../brand';
import { el, type AppContext, type ViewHandle } from '../shared';

/** Trace rows kept in the DOM (the session keeps the full trace for the export). */
const MAX_ROWS = 400;
/** Distance from the bottom (px) still counted as "at the bottom" for auto-scroll. */
const BOTTOM_SLACK = 12;

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function stateLabel(state: CoachState): string {
  switch (state) {
    case 'waiting':
      return t('Esperando');
    case 'listening':
      return t('Escuchando');
    case 'unclear':
      return t('No se oye claro');
    case 'guessing':
      return t('Adivinando');
    case 'matched':
      return t('Encontrada');
  }
}

/** A chord chip: name big, optional roman numeral small under it. */
function chordChip(name: string, roman?: string, extra = ''): HTMLElement {
  const children: HTMLElement[] = [el('strong', { className: 'jam-chip-name', text: name })];
  if (roman) children.push(el('span', { className: 'jam-chip-roman', text: roman }));
  return el('span', { className: `jam-chip ${extra}`.trim() }, children);
}

/** The "Now" example cards shown before the first start. */
function exampleCards(): HTMLElement {
  const examples: [string, string][] = [
    [t('Tocás C · G · Am · F'), t('Hop te dice qué canción tiene ese loop: “¿Let It Be? ¿Let Her Go?”.')],
    [t('Tocás Em · C · G · D'), t('Hop te muestra el tono (key) y los acordes que suelen venir después.')],
    [t('Te quedás trabado'), t('Hop te sugiere el próximo acorde para seguir improvisando.')],
  ];
  return el(
    'div',
    { className: 'jam-examples' },
    examples.map(([title, text]) =>
      el('article', { className: 'box jam-example' }, [
        el('strong', { text: title }),
        el('p', { className: 'small muted', text }),
      ]),
    ),
  );
}

export function mountJam(root: HTMLElement, app: AppContext): ViewHandle {
  root.classList.add('jam');

  let session: JamSession | null = null;
  let unsubs: (() => void)[] = [];
  let busy = false;
  let pending: JamSnapshot | null = null;
  let frameId = 0;
  let lastMood: HopMood | null = null;
  let lastMatchesKey = '';
  let stickBottom = true;

  const idle: JamSnapshot = {
    state: 'waiting',
    message: 'Dale a “Empezar a tocar” y tocá lo que quieras. Te digo qué canción suena.',
    mood: 'idle',
    current: null,
    progression: [],
    loop: null,
    key: null,
    matches: [],
    nextChords: [],
  };

  // ------------------------------------------------------------ header and controls

  const startBtn = el('button', { className: 'primary jam-start', text: t('Empezar a tocar'), attrs: { type: 'button' } });
  const stopBtn = el('button', { text: t('Parar'), attrs: { type: 'button' } });
  stopBtn.hidden = true;
  const errorEl = el('p', { className: 'error jam-error' });
  errorEl.hidden = true;

  startBtn.addEventListener('click', () => void start());
  stopBtn.addEventListener('click', () => stop());

  const header = el('header', { className: 'jam-head' }, [
    el('h2', { text: t('Jam libre') }),
    el('p', {
      className: 'muted',
      text: t('Tocá lo que quieras. Hop escucha tus acordes y te dice qué canciones conocidas estás tocando.'),
    }),
  ]);
  const controls = el('div', { className: 'jam-controls' }, [startBtn, stopBtn]);

  // ------------------------------------------------------------ Hop

  const hop = hopElement('idle', 96, t('Hop, la mascota'));
  hop.node.classList.add('jam-hop-mascot');
  const sayText = el('p');
  const bubble = el('div', { className: 'say jam-say' }, [sayText]);
  const hopRow = el('div', { className: 'jam-hop' }, [hop.node, bubble]);

  // ------------------------------------------------------------ now playing

  const chordEl = el('div', { className: 'jam-chord', text: '—' });
  const confFill = el('div', { className: 'meter-fill' });
  const confValue = el('span', { className: 'meter-value' });
  const keyEl = el('span', { className: 'chip jam-key', text: '—' });
  const stateEl = el('span', { className: 'chip jam-state' });
  const nowCard = el('section', { className: 'box jam-now', attrs: { 'aria-live': 'polite' } }, [
    el('p', { className: 'k', text: t('Ahora suena') }),
    chordEl,
    el('div', { className: 'jam-conf-row' }, [
      el('div', { className: 'meter' }, [confFill]),
      confValue,
    ]),
    el('div', { className: 'jam-badges' }, [
      el('span', { className: 'small muted', text: t('Tonalidad') }),
      keyEl,
      stateEl,
    ]),
  ]);

  // ------------------------------------------------------------ progression and loop

  const progRow = el('div', { className: 'jam-prog-row' });
  const progEmpty = el('p', { className: 'small muted', text: t('Todavía no hay cambios de acorde.') });
  const loopRow = el('div', { className: 'jam-loop' });
  loopRow.hidden = true;
  const progCard = el('section', { className: 'box jam-prog' }, [
    el('p', { className: 'k', text: t('Progresión') }),
    progRow,
    progEmpty,
    loopRow,
  ]);

  // ------------------------------------------------------------ freestyle tip

  const tipChips = el('div', { className: 'jam-prog-row' });
  const tipCard = el('section', { className: 'box jam-tip' }, [
    el('p', { className: 'small muted', text: t('Para seguir improvisando, probá:') }),
    tipChips,
  ]);
  tipCard.hidden = true;

  // ------------------------------------------------------------ matches

  const matchesEl = el('div', { className: 'jam-matches' });
  const matchesCol = el('div', { className: 'jam-col-right' }, [matchesEl, tipCard]);
  const leftCol = el('div', { className: 'jam-col-left' }, [nowCard, progCard]);
  const main = el('div', { className: 'jam-main' }, [leftCol, matchesCol]);
  const examples = exampleCards();

  // ------------------------------------------------------------ trace

  const logEl = el('div', { className: 'jam-log', attrs: { role: 'log', 'aria-live': 'off' } });
  logEl.addEventListener('scroll', () => {
    stickBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < BOTTOM_SLACK;
  });
  const exportBtn = el('button', { text: t('Exportar traza (JSON)'), attrs: { type: 'button' } });
  const clearBtn = el('button', { text: t('Limpiar'), attrs: { type: 'button' } });
  exportBtn.disabled = true;
  exportBtn.addEventListener('click', () => exportTrace());
  clearBtn.addEventListener('click', () => clearLog());
  const traceBox = el('details', { className: 'box jam-trace' }, [
    el('summary', { text: t('Cómo decidió Hop') }),
    el('div', { className: 'jam-trace-tools' }, [exportBtn, clearBtn]),
    logEl,
  ]);
  if (typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 900px)').matches) {
    traceBox.open = true;
  }

  root.replaceChildren(header, controls, errorEl, hopRow, examples, main, traceBox);

  // ------------------------------------------------------------ rendering

  function showError(message: string): void {
    errorEl.textContent = message;
    errorEl.hidden = message === '';
  }

  function updateButtons(): void {
    const running = session !== null && unsubs.length > 0;
    startBtn.hidden = running;
    stopBtn.hidden = !running;
    exportBtn.disabled = session === null;
    examples.hidden = session !== null;
  }

  function scheduleRender(s: JamSnapshot): void {
    pending = s;
    if (frameId !== 0) return;
    frameId = requestAnimationFrame(() => {
      frameId = 0;
      const latest = pending;
      pending = null;
      if (latest) render(latest);
    });
  }

  function render(s: JamSnapshot): void {
    const mood: HopMood = s.mood === 'cheer' ? 'joy' : s.mood;
    if (mood !== lastMood) {
      hop.set(mood);
      lastMood = mood;
    }
    sayText.textContent = t(s.message);

    chordEl.textContent = s.current?.name ?? '—';
    const conf = s.current?.confidence ?? 0;
    confFill.style.width = `${Math.round(Math.max(0, Math.min(1, conf)) * 100)}%`;
    confValue.textContent = s.current ? `${Math.round(conf * 100)} %` : '';
    keyEl.textContent = s.key?.name ?? '—';
    stateEl.textContent = stateLabel(s.state);
    stateEl.dataset.state = s.state;

    renderProgression(s);
    renderMatches(s);
    renderTip(s);
  }

  function renderProgression(s: JamSnapshot): void {
    const chips = s.progression.slice(-16).map((p, i, all) =>
      chordChip(p.name, p.roman, i === all.length - 1 ? 'last' : ''),
    );
    progRow.replaceChildren(...chips);
    progEmpty.hidden = chips.length > 0;

    if (s.loop && s.loop.length > 0) {
      const parts: Node[] = [el('span', { className: 'small muted', text: t('Tu loop:') })];
      s.loop.forEach((name, i) => {
        if (i > 0) parts.push(el('span', { className: 'jam-arrow', text: '→' }));
        parts.push(chordChip(name));
      });
      loopRow.replaceChildren(...parts);
      loopRow.hidden = false;
    } else {
      loopRow.replaceChildren();
      loopRow.hidden = true;
    }
  }

  function renderTip(s: JamSnapshot): void {
    tipChips.replaceChildren(
      ...s.nextChords.map((c) => chordChip(`${c.name} (${c.roman}) ${Math.round(c.share * 100)} %`)),
    );
    tipCard.hidden = s.nextChords.length === 0;
  }

  function renderMatches(s: JamSnapshot): void {
    const key = `${s.state}|${s.matches.map((m) => `${m.id}:${m.score.toFixed(2)}:${m.transpose}`).join(',')}`;
    if (key === lastMatchesKey) return;
    lastMatchesKey = key;

    if (s.matches.length === 0) {
      matchesEl.replaceChildren(
        el('p', { className: 'small muted', text: t('Todavía no hay canciones que coincidan. Seguí tocando.') }),
      );
      return;
    }
    matchesEl.replaceChildren(...s.matches.map((m, i) => matchCard(m, i === 0 && s.state === 'matched')));
  }

  function matchCard(m: SongMatch, matched: boolean): HTMLElement {
    const children: Node[] = [];
    if (matched) children.push(el('p', { className: 'jam-badge', text: t('¡Es esta!') }));
    children.push(el('h3', { text: `${m.title} — ${m.artist}` }));

    const fill = el('div', { className: 'meter-fill' });
    fill.style.width = `${Math.round(Math.max(0, Math.min(1, m.score)) * 100)}%`;
    children.push(
      el('div', { className: 'jam-conf-row' }, [
        el('span', { className: 'small muted', text: t('Parecido') }),
        el('div', { className: 'meter', attrs: { role: 'img', 'aria-label': `${Math.round(m.score * 100)} %` } }, [fill]),
        el('span', { className: 'meter-value', text: `${Math.round(m.score * 100)} %` }),
      ]),
    );
    children.push(el('p', { className: 'small muted', text: t('Sección: {section}', { section: m.section }) }));
    children.push(el('div', { className: 'jam-prog-row' }, m.chordsInYourKey.map((c) => chordChip(c))));
    children.push(el('p', { className: 'jam-how', text: m.howToPlay }));

    const btn = el('button', { className: 'primary', text: t('Aprenderla'), attrs: { type: 'button' } });
    btn.addEventListener('click', () => void openMatch(m, btn));
    children.push(btn);

    return el('article', { className: `box jam-match${matched ? ' matched' : ''}` }, children);
  }

  // ------------------------------------------------------------ trace log

  function traceRow(e: TraceEntry): HTMLElement {
    return el('div', { className: 'jam-row' }, [
      el('span', { className: 'jam-time', text: fmtTime(e.t) }),
      el('span', { className: `jam-agent agent-${e.agent.toLowerCase()}`, text: e.agent }),
      el('span', { className: 'jam-phase', text: e.phase }),
      el('strong', { className: 'jam-action', text: e.action }),
      el('span', { className: 'jam-detail', text: e.detail }),
    ]);
  }

  function appendTrace(e: TraceEntry): void {
    const follow = stickBottom;
    logEl.append(traceRow(e));
    while (logEl.childElementCount > MAX_ROWS) logEl.firstElementChild?.remove();
    if (follow) logEl.scrollTop = logEl.scrollHeight;
  }

  function clearLog(): void {
    logEl.replaceChildren();
    stickBottom = true;
  }

  function exportTrace(): void {
    if (!session) return;
    const blob = new Blob([session.exportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = el('a', { attrs: { href: url, download: 'tabbithop-jam-trace.json' } });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ------------------------------------------------------------ start, stop, open

  function stop(): void {
    for (const u of unsubs) u();
    unsubs = [];
    if (frameId !== 0) {
      cancelAnimationFrame(frameId);
      frameId = 0;
      pending = null;
    }
    updateButtons();
  }

  async function start(): Promise<void> {
    if (busy) return;
    busy = true;
    startBtn.disabled = true;
    showError('');
    try {
      const demo = new URLSearchParams(location.search).get('jamfile');
      if (demo) {
        stop();
        const s = new JamSession({ sampleRate: 48000 });
        session = s;
        clearLog();
        unsubs = [s.onSnapshot((snap) => scheduleRender(snap)), s.onTrace((e) => appendTrace(e)), await playDemo(`jam-demo/${demo}`, s)];
        updateButtons();
        scheduleRender(s.snapshot());
        return;
      }
      const mic = await app.startMic();
      if (!mic) {
        showError(t('No se pudo activar el micrófono.'));
        return;
      }
      stop();
      const s = new JamSession({ sampleRate: mic.sampleRate });
      session = s;
      clearLog();
      unsubs = [
        mic.frames.on((f) => s.pushFrame(f.samples, f.time)),
        mic.onsets.on((at) => s.pushOnset(at)),
        s.onSnapshot((snap) => scheduleRender(snap)),
        s.onTrace((e) => appendTrace(e)),
      ];
      updateButtons();
      scheduleRender(s.snapshot());
    } finally {
      busy = false;
      startBtn.disabled = false;
    }
  }

  async function openMatch(m: SongMatch, btn: HTMLButtonElement): Promise<void> {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    showError('');
    try {
      const songs: SongRecord[] = await listSongs();
      let id: number | undefined = songs.find((s) => s.cifra?.builtinId === m.id)?.id;
      if (id === undefined) {
        const b = BUILTIN_CIFRAS.find((x) => x.id === m.id);
        if (!b) throw new Error(t('No encuentro esa canción en el cancionero.'));
        id = await importCifra({ raw: b.text, title: b.title, artist: b.artist, url: b.url, builtinId: b.id });
      }
      app.navigate('practica', { songId: id, mode: 'wait' });
    } catch (err) {
      showError(err instanceof Error ? err.message : t('No se pudo abrir la canción.'));
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  // Initial state: nothing heard yet.
  render(idle);
  updateButtons();

  return {
    onHide(): void {
      stop();
    },
  };
}

/**
 * Demo / test hook (?jamfile=name.wav, file in public/jam-demo/): plays a recording out loud and
 * feeds it to the session in real time, exactly as the microphone would.
 */
async function playDemo(url: string, session: JamSession): Promise<() => void> {
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
  // 30 s of silence after the recording, so the session keeps getting frames like a live microphone.
  const mono = new Float32Array(buf.length + buf.sampleRate * 30);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  const sr = buf.sampleRate;
  const onsets = new OnsetDetector({ sampleRate: sr });
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.1;
  src.start(t0);
  // Wall-clock start of the audio, for tools that record the screen and add the sound later.
  (window as unknown as { jamDemoStart?: number }).jamDemoStart = Date.now() + (t0 - ctx.currentTime) * 1000;
  const HOP = 1024;
  const FRAME = 4096;
  let pos = 0;
  const timer = window.setInterval(() => {
    const target = Math.min(mono.length, Math.floor((ctx.currentTime - t0) * sr));
    while (pos + HOP <= target) {
      for (const at of onsets.process(mono.subarray(pos, pos + HOP), pos / sr)) session.pushOnset(at);
      pos += HOP;
      if (pos >= FRAME) session.pushFrame(mono.subarray(pos - FRAME, pos), (pos - 1) / sr);
    }
  }, 20);
  return () => {
    window.clearInterval(timer);
    src.stop();
    void ctx.close();
  };
}
