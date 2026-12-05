import type { ChordTrialResult, NoteTrialResult, TrialResult } from '../storage';
import { clearResults, getLatencyMs, hasCalibratedLatency, loadDiagnostic, loadResults } from '../storage';
import { getSettings } from '../settings';
import { PHASE1_CHORDS } from '../music/chords';
import { t } from '../i18n';
import { el, percentText } from './shared';

const NOTE_TARGET = 0.9;
const CHORD_TARGET = 0.8;
/** Trap trials: the detector must reject the wrong note/chord. */
const TRAP_TARGET = 0.9;

export interface ResultsPanel {
  refresh(): void;
}

function rate(ok: number, total: number): number | null {
  return total === 0 ? null : ok / total;
}

function objectiveText(r: number | null, target: number, label: string): string {
  if (r === null) return t('{label}: sin datos (objetivo ≥ {target} %).', { label, target: Math.round(target * 100) });
  const pct = Math.round(r * 100);
  if (r >= target) return t('{label}: {pct} %. Objetivo cumplido (≥ {target} %).', { label, pct, target: Math.round(target * 100) });
  return t('{label}: {pct} %. Faltan {points} puntos para {target} %.', { label, pct, points: Math.round((target - r) * 100), target: Math.round(target * 100) });
}

/** Summary panel: success rates vs Phase-1 targets, confusion counts, export and clear. */
export function mountResults(root: HTMLElement): ResultsPanel {
  const body = el('div');
  root.replaceChildren(el('h2', { text: t('Resultados') }), body);

  function render(): void {
    const all: TrialResult[] = loadResults();
    // Hit rates use ordinary trials only; trap trials are summarised separately.
    const notes = all.filter((r): r is NoteTrialResult => r.kind === 'note' && !r.trap);
    const chords = all.filter((r): r is ChordTrialResult => r.kind === 'chord' && !r.trap);
    const noteTraps = all.filter((r): r is NoteTrialResult => r.kind === 'note' && r.trap);
    const chordTraps = all.filter((r): r is ChordTrialResult => r.kind === 'chord' && r.trap);
    const noteOk = notes.filter((r) => r.ok).length;
    const chordOk = chords.filter((r) => r.ok).length;
    const noteRejected = noteTraps.filter((r) => !r.ok).length;
    const chordRejected = chordTraps.filter((r) => !r.ok).length;

    // Per-chord table and confusion counts (target -> top-1 when wrong)
    const rows = PHASE1_CHORDS.map((c) => {
      const mine = chords.filter((r) => r.target === c);
      const ok = mine.filter((r) => r.ok).length;
      const confusions = new Map<string, number>();
      for (const r of mine) {
        if (!r.ok && r.top1) confusions.set(r.top1, (confusions.get(r.top1) ?? 0) + 1);
      }
      const conf = [...confusions.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} ×${v}`)
        .join(', ');
      return el('tr', {}, [
        el('td', { text: c }),
        el('td', { text: String(mine.length) }),
        el('td', { text: percentText(ok, mine.length) }),
        el('td', { text: conf || '—' }),
      ]);
    });

    const s = getSettings();
    body.replaceChildren(
      el('div', { className: 'stat-grid' }, [
        el('div', {}, [
          el('span', { className: 'label', text: t('Notas') }),
          el('strong', { text: `${noteOk} / ${notes.length} (${percentText(noteOk, notes.length)})` }),
        ]),
        el('div', {}, [
          el('span', { className: 'label', text: t('Acordes') }),
          el('strong', { text: `${chordOk} / ${chords.length} (${percentText(chordOk, chords.length)})` }),
        ]),
      ]),
      el('ul', { className: 'objectives' }, [
        el('li', { text: objectiveText(rate(noteOk, notes.length), NOTE_TARGET, t('Notas')) }),
        el('li', { text: objectiveText(rate(chordOk, chords.length), CHORD_TARGET, t('Acordes')) }),
        el('li', { text: objectiveText(rate(noteRejected, noteTraps.length), TRAP_TARGET, t('Rechazo de trampas (notas)')) }),
        el('li', { text: objectiveText(rate(chordRejected, chordTraps.length), TRAP_TARGET, t('Rechazo de trampas (acordes)')) }),
      ]),
      el('p', {
        className: 'muted small',
        text: t('Latencia calibrada: {latency}. A4 = {a4} Hz, tolerancia ±{cents} cent, umbral {gate}, claridad mínima {clarity}, zumbido {hum}, margen de acorde {margin}.', {
          latency: hasCalibratedLatency() ? `${getLatencyMs().toFixed(0)} ms` : t('sin calibrar'),
          a4: s.a4,
          cents: s.toleranceCents,
          gate: s.gateMode === 'auto' ? t('automático') : t('manual {v}', { v: s.rmsThreshold }),
          clarity: s.clarityThreshold,
          hum: s.humHz === 'off' ? t('desactivado') : `${s.humHz} Hz`,
          margin: s.chordMargin,
        }),
      }),
      el('h3', { text: t('Acordes (protocolo: 5 pruebas por acorde)') }),
      el('table', { className: 'table' }, [
        el('thead', {}, [
          el('tr', {}, [
            el('th', { text: t('Acorde') }),
            el('th', { text: t('Pruebas') }),
            el('th', { text: t('Aciertos') }),
            el('th', { text: t('Confusiones') }),
          ]),
        ]),
        el('tbody', {}, rows),
      ]),
      el('div', { className: 'row' }, [
        el('button', { text: t('Exportar JSON'), attrs: { type: 'button' } }),
        el('button', { className: 'danger', text: t('Borrar'), attrs: { type: 'button' } }),
      ]),
    );

    const [exportBtn, clearBtn] = body.querySelectorAll('button');
    exportBtn.addEventListener('click', () => exportJson(all));
    clearBtn.addEventListener('click', () => {
      if (!window.confirm(t('¿Borrar todos los resultados guardados? Esta acción no se puede deshacer.'))) return;
      clearResults();
      render();
    });
  }

  function exportJson(all: TrialResult[]): void {
    const payload = {
      exportedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      settings: getSettings(),
      latencyMs: hasCalibratedLatency() ? getLatencyMs() : null,
      diagnostic: loadDiagnostic(),
      trials: all,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { attrs: { href: url, download: `aprender-guitarra-${new Date().toISOString().slice(0, 10)}.json` } });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  render();
  return { refresh: render };
}
