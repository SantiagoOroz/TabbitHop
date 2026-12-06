/**
 * "Hoy": the day's route, hop by hop. Four steps built from real data:
 * warm-up, chord changes (60 s), the next due review, and the song you play most lately.
 * A step is done when today's history shows it (attempts in the database, the chord-change
 * trainer's saved history). Hop stands on the first step not done yet.
 */
import type { AttemptRecord, NavParams, SongRecord, ViewName } from '../../core/contracts';
import { listAttempts, listSongs } from '../../db';
import { dueItems, saveReviews, syncReviews, type ReviewItem } from '../../practice/review';
import { readJSON } from '../../storage';
import { hopElement, type HopMood } from '../brand';
import { el, type AppContext, type ViewHandle } from '../shared';
import { locale, t } from '../../i18n';

interface Step {
  title: string;
  detail: string;
  done: boolean;
  /** Shown in Hop's bubble when this is the current step. */
  say: string;
  go: () => void;
}

/** Node centres in the route's 680 x 330 drawing. */
const NODES: readonly [number, number][] = [
  [80, 320],
  [240, 265],
  [420, 320],
  [600, 260],
];
const VIEW_W = 680;
const VIEW_H = 470; // room below the lowest node for its two-line label
const SVG_NS = 'http://www.w3.org/2000/svg';
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function bars(from: number, to: number): string {
  return from === to
    ? t('compás {n}', { n: from + 1 })
    : t('compases {from}–{to}', { from: from + 1, to: to + 1 });
}

/** Dates (epoch ms) of chord-change sessions, from the trainer's own storage. */
function chordChangeDates(): number[] {
  const raw = readJSON<{ history?: unknown }>('ag.chordChanges', {});
  if (!Array.isArray(raw.history)) return [];
  const out: number[] = [];
  for (const h of raw.history) {
    const d = typeof h === 'object' && h !== null ? Date.parse(String((h as { date?: unknown }).date)) : NaN;
    if (Number.isFinite(d)) out.push(d);
  }
  return out;
}

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

const pct = (v: number, of: number): string => `${((100 * v) / of).toFixed(2)}%`;

export function mountToday(root: HTMLElement, app: AppContext): ViewHandle {
  root.classList.add('today');
  let token = 0;

  const go = (view: ViewName, params: NavParams = {}) => () => app.navigate(view, params);

  function buildSteps(songs: SongRecord[], attempts: AttemptRecord[], due: ReviewItem[]): Step[] {
    const today = startOfDay(Date.now());
    const todays = attempts.filter((a) => a.date >= today);
    const chordToday = chordChangeDates().some((d) => d >= today);

    const recent = [...songs].sort((a, b) => (b.lastPlayedAt ?? b.addedAt) - (a.lastPlayedAt ?? a.addedAt))[0];
    const review = due[0];

    const steps: Step[] = [
      {
        title: t('Calentamiento'),
        detail: t('escalas o arpegios'),
        done: todays.some((a) => a.songId === null),
        say: t('Primero calentamos los dedos: elige una rutina corta y tócala con verificación.'),
        go: go('calentamiento'),
      },
      {
        title: t('Cambios en 60 s'),
        detail: t('dos acordes, un minuto'),
        done: chordToday,
        say: t('Ahora un minuto de cambios entre dos acordes. Cuento cada cambio que oigo completo.'),
        go: go('entrenadores', { trainer: 1 }),
      },
      review
        ? {
            title: t('Repaso'),
            detail: `${review.title} · ${bars(review.fromBar, review.toBar)}`,
            done: false,
            say: t('Toca repasar {title} ({bars}). Si sale bien, el próximo repaso se aleja.', {
              title: review.title,
              bars: bars(review.fromBar, review.toBar),
            }),
            go: go('practica', { songId: review.songId, fromBar: review.fromBar, toBar: review.toBar }),
          }
        : {
            title: t('Repaso'),
            detail: t('nada pendiente hoy'),
            done: true,
            say: t('No hay repasos pendientes.'),
            go: go('progreso'),
          },
      recent?.id !== undefined
        ? {
            title: t('Tu canción'),
            detail: recent.title,
            done: todays.some((a) => a.songId === recent.id),
            say: t('Y ahora, tu canción: {title}. Si cuesta, empieza en "{mode}" y baja la velocidad.', {
              title: recent.title,
              mode: t('Espera la nota'),
            }),
            go: go('practica', { songId: recent.id }),
          }
        : {
            title: t('Tu canción'),
            detail: t('agrega una en Canciones'),
            done: false,
            say: t('Todavía no hay canciones. Arrastra una tab o un audio a Canciones, o agrega una de Cifra Club.'),
            go: go('biblioteca'),
          },
    ];
    return steps;
  }

  function routeBox(steps: Step[]): HTMLElement {
    const current = steps.findIndex((s) => !s.done);
    const box = el('div', { className: 'route' });

    const drawing = svg('svg', { viewBox: `0 0 ${VIEW_W} ${VIEW_H}`, 'aria-hidden': 'true', class: 'route-art' });
    drawing.append(
      svg('ellipse', { cx: 120, cy: 425, rx: 210, ry: 50, fill: '#FFD9BC' }),
      svg('ellipse', { cx: 520, cy: 430, rx: 270, ry: 56, fill: '#FFD9BC' }),
    );
    for (let i = 0; i < NODES.length - 1; i++) {
      const [x1, y1] = NODES[i];
      const [x2, y2] = NODES[i + 1];
      const reached = current === -1 || i < current;
      drawing.append(
        svg('path', {
          d: `M${x1} ${y1} Q${(x1 + x2) / 2} ${Math.min(y1, y2) - 130} ${x2} ${y2}`,
          fill: 'none',
          stroke: reached ? '#1E2A4A' : '#C9B9A3',
          'stroke-width': 3,
          'stroke-dasharray': '2 9',
          'stroke-linecap': 'round',
        }),
      );
    }
    box.append(drawing);

    steps.forEach((s, i) => {
      const [x, y] = NODES[i];
      const state = s.done ? 'done' : i === current ? 'now' : 'next';
      const suffix = s.done ? ` (${t('hecho')})` : i === current ? ` (${t('ahora')})` : '';
      const btn = el('button', {
        className: `route-node ${state}`,
        attrs: {
          type: 'button',
          'aria-label': `${s.title}: ${s.detail}${suffix}`,
        },
      });
      btn.innerHTML =
        state === 'done'
          ? '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M5 12l5 5 9-10" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : state === 'now'
            ? '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="#1E2A4A"/></svg>'
            : `<span>${i + 1}</span>`;
      btn.addEventListener('click', s.go);
      btn.style.left = pct(x, VIEW_W);
      btn.style.top = pct(y, VIEW_H);
      const label = el('div', { className: `route-label ${state}` }, [
        el('strong', { text: s.title }),
        el('span', { text: s.detail }),
      ]);
      label.style.left = pct(x, VIEW_W);
      label.style.top = pct(y, VIEW_H);
      box.append(btn, label);
    });

    const allDone = current === -1;
    const at = allDone ? NODES.length - 1 : current;
    const mood: HopMood = allDone ? 'joy' : 'idle';
    const hop = hopElement(mood, 84, t('Hop, la mascota'));
    hop.node.classList.add('route-hop');
    hop.node.style.left = pct(NODES[at][0], VIEW_W);
    hop.node.style.top = pct(NODES[at][1], VIEW_H);
    box.append(hop.node);

    const step = steps[at];
    const say = el('div', { className: `say route-say ${at >= 2 ? 'at-left' : 'at-right'}` }, [
      el('strong', { text: allDone ? t('¡Ruta completa!') : t('Ahora: {title}', { title: step.title }) }),
      el('p', {
        text: allDone ? t('Hoy hiciste todos los saltos. Mañana seguimos, saltito a saltito.') : step.say,
      }),
    ]);
    if (!allDone) {
      const start = el('button', { className: 'primary', text: t('Empezar'), attrs: { type: 'button' } });
      start.addEventListener('click', step.go);
      say.append(start);
    }
    box.append(say);
    return box;
  }

  function weekBox(attempts: AttemptRecord[]): HTMLElement {
    const active = new Set<number>();
    for (const a of attempts) active.add(startOfDay(a.date));
    for (const d of chordChangeDates()) active.add(startOfDay(d));

    const today = startOfDay(Date.now());
    let streak = 0;
    for (let d = active.has(today) ? today : today - DAY_MS; active.has(d); d -= DAY_MS) streak++;

    const dow = (new Date(today).getDay() + 6) % 7; // Monday = 0
    const monday = today - dow * DAY_MS;
    // Single-letter weekday initials, Monday first.
    const names = [t('L'), t('M'), t('X'), t('J'), t('V'), t('S'), t('D')];
    const days = names.map((n, i) => {
      const d = monday + i * DAY_MS;
      const cls = active.has(d) ? 'on' : d === today ? 'today' : '';
      return el('div', {}, [el('i', { className: cls }), n]);
    });
    return el('div', { className: 'box' }, [
      el('p', { className: 'k', text: t('Esta semana') }),
      el('div', { className: 'week' }, days),
      el('p', {
        className: 'small muted',
        text: streak > 0
          ? (streak === 1
              ? t('{n} día seguido practicando.', { n: streak })
              : t('{n} días seguidos practicando.', { n: streak }))
          : t('Empieza hoy tu racha.'),
      }),
    ]);
  }

  function reviewBox(due: ReviewItem[]): HTMLElement {
    const list = el('div', { className: 'rev' });
    if (due.length === 0) {
      list.append(el('p', { className: 'small muted', text: t('Nada que repasar hoy.') }));
    }
    for (const item of due.slice(0, 4)) {
      const b = el('button', { className: 'rev-item', attrs: { type: 'button' } }, [
        el('strong', { text: item.title || t('Canción') }),
        el('span', { text: t('{bars} · cada {days} d', { bars: bars(item.fromBar, item.toBar), days: item.interval }) }),
      ]);
      b.addEventListener('click', go('practica', { songId: item.songId, fromBar: item.fromBar, toBar: item.toBar }));
      list.append(b);
    }
    return el('div', { className: 'box' }, [el('p', { className: 'k', text: t('Para repasar') }), list]);
  }

  function songsBox(songs: SongRecord[], attempts: AttemptRecord[]): HTMLElement {
    const best = new Map<number, number>();
    for (const a of attempts) {
      if (a.songId === null) continue;
      best.set(a.songId, Math.max(best.get(a.songId) ?? 0, a.score.total));
    }
    const recent = [...songs]
      .sort((a, b) => (b.lastPlayedAt ?? b.addedAt) - (a.lastPlayedAt ?? a.addedAt))
      .slice(0, 3);
    const grid = el('div', { className: 'songs' });
    if (recent.length === 0) {
      const add = el('button', { className: 'primary', text: t('Ir a Canciones'), attrs: { type: 'button' } });
      add.addEventListener('click', go('biblioteca'));
      grid.append(el('div', { className: 'song-card empty' }, [el('p', { text: t('Aún no hay canciones.') }), add]));
    }
    const tones = ['navy', 'mint', 'sun'];
    recent.forEach((s, i) => {
      const score = best.get(s.id ?? -1) ?? null;
      const bar = el('div', { className: 'bar' }, [el('i')]);
      (bar.firstChild as HTMLElement).style.width = `${score ?? 0}%`;
      const card = el('button', { className: 'song-card', attrs: { type: 'button' } }, [
        el('span', { className: `cover ${tones[i]}`, text: s.artist || s.folder || t('Canción') }),
        el('strong', { text: s.title }),
        bar,
        el('span', {
          className: 'small muted',
          text: score === null ? t('sin intentos todavía') : t('mejor resultado: {score}', { score }),
        }),
      ]);
      card.addEventListener('click', go('practica', { songId: s.id }));
      grid.append(card);
    });
    return el('div', {}, [el('p', { className: 'k', text: t('Tus canciones') }), grid]);
  }

  async function render(): Promise<void> {
    const my = ++token;
    const [songs, attempts] = await Promise.all([listSongs(), listAttempts(null)]);
    if (my !== token) return;
    const titles = new Map(songs.filter((s) => s.id !== undefined).map((s) => [s.id as number, s.title]));
    const reviews = syncReviews(attempts, titles);
    saveReviews(reviews);
    const due = dueItems(reviews, Date.now());
    const steps = buildSteps(songs, attempts, due);
    const doneCount = steps.filter((s) => s.done).length;

    const date = new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
    const head = el('div', { className: 'today-head' }, [
      el('div', {}, [el('p', { className: 'muted', text: date }), el('h2', { text: t('Tu ruta de hoy') })]),
      el('span', { className: 'chip', text: t('{done} de {total} saltos', { done: doneCount, total: steps.length }) }),
    ]);

    const mainCol = el('div', { className: 'today-main' }, [head, routeBox(steps), songsBox(songs, attempts)]);
    const sideCol = el('aside', { className: 'today-side' }, [weekBox(attempts), reviewBox(due)]);
    root.replaceChildren(el('div', { className: 'today-grid' }, [mainCol, sideCol]));
  }

  return {
    onShow(): void {
      void render().catch((err: unknown) => {
        root.replaceChildren(
          el('p', { className: 'error', text: t('No se pudo cargar la ruta: {error}', { error: err instanceof Error ? err.message : String(err) }) }),
        );
      });
    },
  };
}
