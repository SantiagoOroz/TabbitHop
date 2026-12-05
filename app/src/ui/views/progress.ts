/**
 * Progreso view: what to practise today, a weekly summary, per-song history, recordings,
 * warm-ups, and a JSON export of the history.
 */
import { el, type AppContext, type ViewHandle } from '../shared';
import type { AttemptRecord, NavParams, SongRecord } from '../../core/contracts';
import { getRecording, listAttempts, listSongs } from '../../db';
import { playBlob, type BlobPlayback } from '../../audio/recorder';
import { barHeat, heatColor, worstSections, type BarHeat, type HeatSection } from '../../practice/heatmap';
import { gradeLabel } from '../../practice/scoring';
import {
  dueItems,
  saveReviews,
  syncReviews,
  type ReviewItem,
} from '../../practice/review';
import { locale, t } from '../../i18n';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PASS_SCORE = 85;
const RECORDINGS_SHOWN = 20;
const TODAY_WORST_SHOWN = 3;

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
}

function bars(from: number, to: number): string {
  // Bars are stored 0-based (master bar index); the screen shows them 1-based.
  return from === to
    ? t('compás {n}', { n: from + 1 })
    : t('compases {from}–{to}', { from: from + 1, to: to + 1 });
}

function button(text: string, onClick: () => void, className?: string): HTMLButtonElement {
  const btn = el('button', { text, className, attrs: { type: 'button' } });
  btn.addEventListener('click', onClick);
  return btn;
}

function section(title: string, children: (Node | string)[]): HTMLElement {
  return el('section', { className: 'panel progress-section' }, [
    el('h3', { text: title }),
    ...children,
  ]);
}

/** Attempts per day for the last 7 days, oldest first (today last). */
function weekCounts(attempts: AttemptRecord[], now: number): { label: string; count: number }[] {
  const today = new Date(now);
  const out: { label: string; count: number }[] = [];
  for (let k = 6; k >= 0; k--) {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - k);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() - k + 1);
    const count = attempts.filter((a) => a.date >= start.getTime() && a.date < end.getTime()).length;
    out.push({ label: start.toLocaleDateString(locale(), { weekday: 'short' }), count });
  }
  return out;
}

function weekChart(counts: { label: string; count: number }[]): SVGSVGElement {
  const width = 280;
  const height = 110;
  const chartTop = 18;
  const chartBottom = 90;
  const slot = width / counts.length;
  const max = Math.max(1, ...counts.map((c) => c.count));
  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    role: 'img',
    'aria-label': t('Intentos por día en los últimos 7 días'),
    class: 'progress-chart',
  }) as SVGSVGElement;
  counts.forEach((c, i) => {
    const barHeight = ((chartBottom - chartTop) * c.count) / max;
    const x = i * slot + slot * 0.2;
    const w = slot * 0.6;
    svg.append(
      svgEl('rect', {
        x,
        y: chartBottom - barHeight,
        width: w,
        height: Math.max(barHeight, c.count > 0 ? 1 : 0),
        class: 'progress-bar',
      }),
    );
    const value = svgEl('text', { x: x + w / 2, y: chartBottom - barHeight - 3, 'text-anchor': 'middle', class: 'progress-chart-value' });
    value.textContent = String(c.count);
    svg.append(value);
    const label = svgEl('text', { x: x + w / 2, y: chartBottom + 14, 'text-anchor': 'middle', class: 'progress-chart-label' });
    label.textContent = c.label;
    svg.append(label);
  });
  const caption = svgEl('text', { x: 0, y: height - 2, class: 'progress-chart-label' });
  caption.textContent = t('intentos');
  svg.append(caption);
  return svg;
}

function sparkline(totals: number[]): SVGSVGElement {
  const width = 160;
  const height = 36;
  const pad = 3;
  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width,
    height,
    role: 'img',
    'aria-label': t('Evolución de la puntuación: {scores}', { scores: totals.join(', ') }),
    class: 'progress-spark',
  }) as SVGSVGElement;
  const n = totals.length;
  const points = totals.map((t, i) => {
    const x = n === 1 ? width / 2 : pad + (i * (width - 2 * pad)) / (n - 1);
    const y = pad + (1 - Math.min(100, Math.max(0, t)) / 100) * (height - 2 * pad);
    return { x, y };
  });
  svg.append(
    svgEl('polyline', {
      points: points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
      class: 'progress-spark-line',
    }),
  );
  for (const p of points) {
    svg.append(svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 2, class: 'progress-spark-dot' }));
  }
  return svg;
}

/** Mounts the Progreso view. */
export function mountProgress(root: HTMLElement, app: AppContext): ViewHandle {
  const status = el('p', { className: 'small muted', attrs: { role: 'status' } });
  const body = el('div', { className: 'progress-body' });
  let playing: BlobPlayback | null = null;
  let playingAttemptId: number | undefined;
  let loadToken = 0;

  function stopPlayback(): void {
    const current = playing;
    playing = null;
    playingAttemptId = undefined;
    current?.stop();
  }

  function go(params: NavParams): void {
    app.navigate('practica', params);
  }

  function todaySection(
    songTitle: (id: number) => string,
    due: ReviewItem[],
    worst: { songId: number; title: string; section: HeatSection }[],
  ): HTMLElement {
    const children: (Node | string)[] = [];
    if (due.length === 0) {
      children.push(el('p', { className: 'muted', text: t('No hay repasos pendientes.') }));
    } else {
      children.push(el('h4', { text: t('Repasos pendientes') }));
      for (const item of due) {
        children.push(
          el('div', { className: 'progress-row' }, [
            el('div', { className: 'progress-row-info' }, [
              el('strong', { text: item.title || songTitle(item.songId) }),
              el('span', { className: 'muted small', text: ` · ${bars(item.fromBar, item.toBar)}` }),
              el('div', {
                className: 'muted small',
                text:
                  item.lastScore !== null
                    ? t('Último resultado: {score} ({grade})', { score: item.lastScore, grade: t(gradeLabel(item.lastScore)) })
                    : t('Sin resultado todavía'),
              }),
            ]),
            button(
              t('Practicar'),
              () => go({ songId: item.songId, fromBar: item.fromBar, toBar: item.toBar }),
              'primary',
            ),
          ]),
        );
      }
    }
    if (worst.length > 0) {
      children.push(el('h4', { text: t('Compases a repasar (últimas canciones)') }));
      for (const w of worst) {
        children.push(
          el('div', { className: 'progress-row' }, [
            el('div', { className: 'progress-row-info' }, [
              el('strong', { text: w.title }),
              el('span', {
                className: 'muted small',
                text: ` · ${t('{bars} · {pct} % de errores', { bars: bars(w.section.fromBar, w.section.toBar), pct: Math.round(w.section.rate * 100) })}`,
              }),
            ]),
            button(t('Practicar {bars}', { bars: bars(w.section.fromBar, w.section.toBar) }), () =>
              go({ songId: w.songId, fromBar: w.section.fromBar, toBar: w.section.toBar }),
            ),
          ]),
        );
      }
    }
    return section(t('Para hoy'), children);
  }

  function summarySection(attempts: AttemptRecord[], now: number): HTMLElement {
    const counts = weekCounts(attempts, now);
    const week = counts.reduce((s, c) => s + c.count, 0);
    const songIds = new Set(attempts.map((a) => a.songId).filter((id): id is number => id !== null));
    return section(t('Resumen'), [
      el('p', { text: week === 1 ? t('Esta semana: {n} intento.', { n: week }) : t('Esta semana: {n} intentos.', { n: week }) }),
      weekChart(counts),
      el('p', {
        className: 'small muted',
        text: t('Intentos en total: {total}. Canciones practicadas: {songs}.', { total: attempts.length, songs: songIds.size }),
      }),
    ]);
  }

  function songCard(songId: number, title: string, songAttempts: AttemptRecord[]): HTMLElement {
    const totals = songAttempts.map((a) => a.score.total);
    const best = Math.max(...totals);
    const last = songAttempts[songAttempts.length - 1].score.total;
    const passing = songAttempts.filter((a) => a.score.total >= PASS_SCORE);
    const bestSpeed = passing.length === 0 ? null : Math.max(...passing.map((a) => a.speed));

    const heat: Map<number, BarHeat> = barHeat(songAttempts);
    const barNumbers = songAttempts.flatMap((a) => a.bars.filter((b) => b.events > 0).map((b) => b.bar));
    const strip = el('div', { className: 'progress-heat', attrs: { role: 'img', 'aria-label': t('Mapa de calor por compás') } });
    if (barNumbers.length > 0) {
      const from = Math.min(...barNumbers);
      const to = Math.max(...barNumbers);
      for (let bar = from; bar <= to; bar++) {
        const h = heat.get(bar);
        const cell = el('span', { className: 'progress-heat-cell' });
        if (h) {
          cell.style.background = heatColor(h.rate);
          cell.title = t('Compás {n}: {pct} % de errores', { n: bar + 1, pct: Math.round(h.rate * 100) });
        } else {
          cell.title = t('Compás {n}: sin datos', { n: bar + 1 });
        }
        strip.append(cell);
      }
    }

    const sections = worstSections(heat);
    const worstButtons = sections.length === 0
      ? [el('p', { className: 'muted small', text: t('Ningún compás con muchos errores.') })]
      : sections.map((s) =>
          button(t('Practicar {bars}', { bars: bars(s.fromBar, s.toBar) }), () =>
            go({ songId, fromBar: s.fromBar, toBar: s.toBar }),
          ),
        );

    return el('div', { className: 'panel progress-song' }, [
      el('h4', { text: title }),
      el('div', { className: 'progress-stats small' }, [
        el('span', { text: t('Intentos: {n}', { n: songAttempts.length }) }),
        el('span', { text: t('Mejor: {best} ({grade})', { best, grade: t(gradeLabel(best)) }) }),
        el('span', { text: t('Último: {last} ({grade})', { last, grade: t(gradeLabel(last)) }) }),
        el('span', {
          text: bestSpeed === null
            ? t('Velocidad máxima con {score} o más: —', { score: PASS_SCORE })
            : t('Velocidad máxima con {score} o más: {pct} %', { score: PASS_SCORE, pct: Math.round(bestSpeed * 100) }),
        }),
      ]),
      el('div', { className: 'progress-spark-wrap' }, [
        el('span', { className: 'muted small', text: t('Puntuación a lo largo del tiempo') }),
        sparkline(totals),
      ]),
      el('div', { className: 'muted small', text: t('Mapa de calor por compás') }),
      strip,
      el('div', { className: 'row progress-worst' }, worstButtons),
    ]);
  }

  function recordingsSection(attempts: AttemptRecord[], titles: Map<number, string>): HTMLElement {
    const recorded = attempts
      .filter((a) => a.recordingId !== null)
      .sort((a, b) => b.date - a.date)
      .slice(0, RECORDINGS_SHOWN);
    if (recorded.length === 0) {
      return section(t('Grabaciones'), [el('p', { className: 'muted', text: t('Todavía no hay grabaciones.') })]);
    }
    const rowStatus = el('p', { className: 'small muted', attrs: { role: 'status' } });
    const rows = recorded.map((a) => {
      const recordingId = a.recordingId as number;
      const stopBtn = button(`■ ${t('Parar')}`, () => {
        if (playingAttemptId === a.id) stopPlayback();
        rowStatus.textContent = '';
      });
      const playBtn = button(`▶ ${t('Reproducir')}`, () => {
        void (async () => {
          stopPlayback();
          try {
            const rec = await getRecording(recordingId);
            if (!rec) {
              rowStatus.textContent = t('La grabación ya no está disponible.');
              return;
            }
            const current = playBlob(rec.blob);
            playing = current;
            playingAttemptId = a.id;
            rowStatus.textContent = t('Reproduciendo…');
            await current.done;
            if (playing === current) {
              playing = null;
              playingAttemptId = undefined;
              rowStatus.textContent = '';
            }
          } catch (err) {
            if (playingAttemptId === a.id) {
              playing = null;
              playingAttemptId = undefined;
            }
            rowStatus.textContent = err instanceof Error ? err.message : t('No se pudo reproducir la grabación.');
          }
        })();
      });
      const song = a.songId === null
        ? t('Calentamiento')
        : (titles.get(a.songId) ?? t('Canción {id}', { id: a.songId }));
      return el('div', { className: 'progress-row' }, [
        el('div', { className: 'progress-row-info' }, [
          el('strong', { text: song }),
          el('span', { className: 'muted small', text: ` · ${formatDateTime(a.date)}` }),
          el('div', { className: 'small', text: t('Puntuación: {score} ({grade})', { score: a.score.total, grade: t(gradeLabel(a.score.total)) }) }),
        ]),
        el('div', { className: 'song-actions' }, [playBtn, stopBtn]),
      ]);
    });
    return section(t('Grabaciones'), [
      el('p', { className: 'small muted', text: t('Últimas {n} grabaciones.', { n: recorded.length }) }),
      ...rows,
      rowStatus,
    ]);
  }

  function warmupSection(attempts: AttemptRecord[]): HTMLElement {
    const warm = attempts.filter((a) => a.songId === null);
    if (warm.length === 0) {
      return section(t('Calentamientos'), [el('p', { className: 'muted', text: t('Todavía no hay calentamientos.') })]);
    }
    const avg = Math.round(warm.reduce((s, a) => s + a.score.total, 0) / warm.length);
    return section(t('Calentamientos'), [
      el('p', { text: t('Calentamientos: {n}. Puntuación media: {avg}.', { n: warm.length, avg }) }),
    ]);
  }

  function exportSection(songs: SongRecord[], attempts: AttemptRecord[]): HTMLElement {
    const exportBtn = button(t('Exportar historial (JSON)'), () => {
      const payload = {
        exportedAt: new Date().toISOString(),
        nota: t('No incluye audios (grabaciones).'),
        songs: songs.map((s) => ({
          ...s,
          files: s.files.map((f) => ({ role: f.role, stem: f.stem, name: f.name })),
        })),
        attempts,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = el('a', { attrs: { href: url, download: 'aprender-guitarra-historial.json' } });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = t('Historial exportado. No incluye audios.');
    }, 'primary');
    return section(t('Exportar'), [
      el('p', { className: 'small muted', text: t('Descarga los intentos y los datos de las canciones. No incluye audios.') }),
      exportBtn,
    ]);
  }

  async function refresh(): Promise<void> {
    const token = ++loadToken;
    try {
      const [songs, attempts] = await Promise.all([listSongs(), listAttempts(null)]);
      if (token !== loadToken) return;

      const titles = new Map<number, string>();
      for (const s of songs) if (s.id !== undefined) titles.set(s.id, s.title);
      const songTitle = (id: number): string => titles.get(id) ?? t('Canción {id}', { id });

      const reviews = syncReviews(attempts, titles);
      saveReviews(reviews);
      const due = dueItems(reviews, Date.now());

      const bySong = new Map<number, AttemptRecord[]>();
      for (const a of attempts) {
        if (a.songId === null) continue;
        const list = bySong.get(a.songId);
        if (list) list.push(a);
        else bySong.set(a.songId, [a]);
      }
      // Three most recently practised songs, by their latest attempt.
      const recent = [...bySong.entries()]
        .sort(([, a], [, b]) => b[b.length - 1].date - a[a.length - 1].date)
        .slice(0, 3);
      const worst = recent
        .flatMap(([songId, list]) =>
          worstSections(barHeat(list), { maxSections: TODAY_WORST_SHOWN }).map((section) => ({
            songId,
            title: songTitle(songId),
            section,
          })),
        )
        .sort((a, b) => b.section.rate - a.section.rate)
        .slice(0, TODAY_WORST_SHOWN);

      const now = Date.now();
      const songCards = [...bySong.entries()]
        .sort(([, a], [, b]) => b[b.length - 1].date - a[a.length - 1].date)
        .map(([songId, list]) => songCard(songId, songTitle(songId), list));

      stopPlayback();
      body.replaceChildren(
        todaySection(songTitle, due, worst),
        summarySection(attempts, now),
        section(t('Canciones'), songCards.length > 0
          ? songCards
          : [el('p', { className: 'muted', text: t('Todavía no has practicado ninguna canción.') })]),
        recordingsSection(attempts, titles),
        warmupSection(attempts),
        exportSection(songs, attempts),
      );
      status.textContent = '';
    } catch (err) {
      if (token !== loadToken) return;
      status.textContent = t('No se pudo cargar el progreso: {error}', { error: err instanceof Error ? err.message : String(err) });
      status.className = 'error';
    }
  }

  root.replaceChildren(el('h2', { text: t('Progreso') }), status, body);
  return {
    onShow() {
      void refresh();
    },
    onHide() {
      stopPlayback();
    },
  };
}
