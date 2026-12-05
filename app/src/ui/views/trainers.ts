import { el, type AppContext, type ViewHandle } from '../shared';
import type { TrainerHandle } from '../trainers/common';
import { mountMetronome } from '../trainers/metronome';
import { mountChordChanges } from '../trainers/chordChanges';
import { mountNoteGame } from '../trainers/noteGame';
import { mountRhythm } from '../trainers/rhythm';
import { t } from '../../i18n';

interface TrainerEntry {
  label: string;
  mount: (root: HTMLElement, app: AppContext) => TrainerHandle;
}

const TRAINERS: TrainerEntry[] = [
  { label: t('Metrónomo'), mount: (root) => mountMetronome(root) },
  { label: t('Cambios de acordes (60 s)'), mount: (root, app) => mountChordChanges(root, app) },
  { label: t('Notas en las cuerdas 6 y 5'), mount: (root, app) => mountNoteGame(root, app) },
  { label: t('Ritmo'), mount: (root, app) => mountRhythm(root, app) },
];

export function mountTrainers(root: HTMLElement, app: AppContext): ViewHandle {
  const tabBar = el('div', { className: 'trainer-tabs', attrs: { role: 'tablist' } });
  const buttons: HTMLButtonElement[] = [];
  const panels: HTMLElement[] = [];
  const handles: TrainerHandle[] = [];

  TRAINERS.forEach((t, i) => {
    const btn = el('button', { text: t.label, attrs: { type: 'button', role: 'tab' } });
    const panel = el('section', { className: 'trainer-panel', attrs: { role: 'tabpanel' } });
    panel.hidden = i !== 0;
    btn.addEventListener('click', () => select(i));
    buttons.push(btn);
    panels.push(panel);
    handles.push(t.mount(panel, app));
    tabBar.append(btn);
  });

  root.replaceChildren(tabBar, ...panels);

  /** Shows one trainer and stops the others (a running metronome or mic session must not keep going). */
  function select(index: number): void {
    handles.forEach((h, j) => {
      if (j !== index) h.stop();
    });
    buttons.forEach((b, j) => {
      b.setAttribute('aria-selected', String(j === index));
      b.setAttribute('aria-pressed', String(j === index));
      b.classList.toggle('active', j === index);
    });
    panels.forEach((p, j) => {
      p.hidden = j !== index;
    });
  }

  select(0);

  return {
    onShow(params): void {
      if (params.trainer !== undefined && params.trainer >= 0 && params.trainer < TRAINERS.length) select(params.trainer);
    },
    onHide(): void {
      for (const h of handles) h.stop();
    },
  };
}
