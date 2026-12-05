import { MicCapture } from '../audio/mic';
import type { HumHz } from '../dsp/filters';
import { getLang, setLang, t, type Lang } from '../i18n';
import { DEFAULT_SETTINGS, getSettings, resetSettings, updateSettings, type GateMode, type Settings } from '../settings';
import { chooseDevice, el, type AppContext } from './shared';

type NumericKey = 'a4' | 'toleranceCents' | 'rmsThreshold' | 'clarityThreshold' | 'chordMargin';

interface NumberField {
  key: NumericKey;
  label: string;
  hint: string;
  step: string;
  min: string;
  max: string;
}

const FIELDS: Record<NumericKey, NumberField> = {
  a4: { key: 'a4', label: t('Referencia A4 (Hz)'), hint: t('Normalmente 440. Algunos usan 432.'), step: '0.1', min: '400', max: '480' },
  toleranceCents: { key: 'toleranceCents', label: t('Tolerancia de nota (cent)'), hint: t('Desvío máximo aceptado en la prueba de notas.'), step: '1', min: '5', max: '100' },
  rmsThreshold: { key: 'rmsThreshold', label: t('Umbral de volumen manual (RMS)'), hint: t('Solo se usa con "Umbral manual". Con "Automático" se calcula solo.'), step: '0.001', min: '0.001', max: '0.2' },
  clarityThreshold: { key: 'clarityThreshold', label: t('Claridad mínima de la nota (0.70–0.99)'), hint: t('Más alto = más estricto con lecturas dudosas.'), step: '0.01', min: '0.7', max: '0.99' },
  chordMargin: { key: 'chordMargin', label: t('Margen de acorde'), hint: t('Cuánto puede quedar el acorde esperado detrás del mejor candidato.'), step: '0.01', min: '0', max: '0.5' },
};

const ICONS = {
  lang: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  gate: '<path d="M3 12h3l2-6 4 12 3-9 2 3h4"/>',
  note: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
};

function icon(path: string): HTMLElement {
  const span = el('span', { className: 'set-ico' });
  span.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  return span;
}

function card(ico: string, title: string, intro: string, rows: HTMLElement[]): HTMLElement {
  return el('section', { className: 'set-card' }, [
    el('header', { className: 'set-card-head' }, [
      icon(ico),
      el('div', {}, [el('h3', { text: title }), el('p', { className: 'muted small', text: intro })]),
    ]),
    ...rows,
  ]);
}

function row(label: string, hint: string, control: HTMLElement): HTMLElement {
  return el('label', { className: 'set-row' }, [
    el('span', { className: 'set-text' }, [
      el('span', { className: 'set-label', text: label }),
      el('span', { className: 'muted small', text: hint }),
    ]),
    control,
  ]);
}

/** Settings panel. Values are validated and persisted by settings.ts. */
export function mountSettingsPanel(root: HTMLElement, app: AppContext): void {
  const inputs = new Map<NumericKey, HTMLInputElement>();
  const auto = el('input', { attrs: { type: 'checkbox', id: 'set-auto', role: 'switch' } });
  auto.className = 'switch';
  const status = el('p', { className: 'set-status small', attrs: { 'aria-live': 'polite' } });

  const deviceSel = el('select', { attrs: { id: 'set-device' } });
  const humSel = el('select', { attrs: { id: 'set-hum' } });
  const gateSel = el('select', { attrs: { id: 'set-gate' } });

  let statusTimer = 0;
  const say = (text: string): void => {
    status.textContent = text;
    status.classList.add('show');
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => status.classList.remove('show'), 2600);
  };

  const syncFromStore = (): void => {
    const s = getSettings();
    for (const f of Object.values(FIELDS)) {
      const input = inputs.get(f.key);
      if (input) input.value = String(s[f.key]);
    }
    auto.checked = s.autoAdvance;
    humSel.value = String(s.humHz);
    gateSel.value = s.gateMode;
    if (deviceSel.value !== s.deviceId && [...deviceSel.options].some((o) => o.value === s.deviceId)) {
      deviceSel.value = s.deviceId;
    }
  };

  const numberRow = (key: NumericKey): HTMLElement => {
    const f = FIELDS[key];
    const input = el('input', {
      attrs: { type: 'number', id: `set-${f.key}`, step: f.step, min: f.min, max: f.max },
    });
    inputs.set(f.key, input);
    input.addEventListener('change', () => {
      updateSettings({ [f.key]: Number(input.value) } as Partial<Settings>);
      syncFromStore();
      say(t('Ajustes guardados.'));
    });
    return row(f.label, f.hint, input);
  };

  async function loadDevices(): Promise<void> {
    try {
      const list = await MicCapture.listInputs();
      const opts = [el('option', { text: t('Predeterminado del sistema'), attrs: { value: '' } })];
      for (const d of list) opts.push(el('option', { text: d.label, attrs: { value: d.deviceId } }));
      deviceSel.replaceChildren(...opts);
      syncFromStore();
    } catch {
      say(t('No se pudo leer la lista de micrófonos.'));
    }
  }
  deviceSel.addEventListener('change', async () => {
    const err = await chooseDevice(app, deviceSel.value);
    say(err ?? t('Micrófono guardado.'));
  });

  const humOptions: [HumHz, string][] = [
    [50, t('50 Hz (Europa, gran parte de Latinoamérica)')],
    [60, t('60 Hz (América del Norte, parte de Sudamérica)')],
    ['off', t('Desactivado')],
  ];
  humSel.replaceChildren(...humOptions.map(([v, text]) => el('option', { text, attrs: { value: String(v) } })));
  humSel.addEventListener('change', () => {
    const v = humSel.value === 'off' ? 'off' : (Number(humSel.value) as 50 | 60);
    updateSettings({ humHz: v });
    say(t('Ajustes guardados.'));
  });

  const gateOptions: [GateMode, string][] = [
    ['auto', t('Automático (según el ruido medido)')],
    ['manual', t('Umbral manual (campo de abajo)')],
  ];
  gateSel.replaceChildren(...gateOptions.map(([v, text]) => el('option', { text, attrs: { value: v } })));
  gateSel.addEventListener('change', () => {
    updateSettings({ gateMode: gateSel.value === 'manual' ? 'manual' : 'auto' });
    say(t('Ajustes guardados.'));
  });

  auto.addEventListener('change', () => {
    updateSettings({ autoAdvance: auto.checked });
    say(t('Ajustes guardados.'));
  });

  // Language: segmented control (changing it reloads the page).
  const langBtns = (['en', 'es'] as Lang[]).map((code) => {
    const b = el('button', {
      className: 'seg-btn',
      text: code === 'en' ? 'English' : 'Español',
      attrs: { type: 'button', 'aria-pressed': String(getLang() === code) },
    });
    b.addEventListener('click', () => setLang(code));
    return b;
  });
  const langControl = el('div', { className: 'segmented', attrs: { role: 'group', 'aria-label': t('Idioma') } }, langBtns);

  const reset = el('button', { text: t('Restaurar valores'), attrs: { type: 'button' } });
  reset.addEventListener('click', () => {
    resetSettings();
    syncFromStore();
    say(t('Valores restaurados (A4 {hz} Hz).', { hz: DEFAULT_SETTINGS.a4 }));
  });

  root.replaceChildren(
    el('div', { className: 'set-head' }, [
      el('h2', { text: t('Ajustes') }),
      el('p', { className: 'muted', text: t('Se guardan en este navegador. Los valores fuera de rango se ajustan automáticamente.') }),
    ]),
    card(ICONS.lang, t('Idioma'), t('Cambiarlo recarga la app.'), [
      row(t('Idioma de la app'), t('English o español.'), langControl),
    ]),
    card(ICONS.mic, t('Micrófono'), t('Qué entrada usar y cómo limpiar el sonido.'), [
      row(t('Micrófono'), t('Elige la entrada que quieres usar. Si no aparece, activa el micrófono una vez.'), deviceSel),
      row(t('Filtro de zumbido eléctrico'), t('Quita el zumbido de 50 o 60 Hz. El Diagnóstico lo detecta solo.'), humSel),
    ]),
    card(ICONS.gate, t('Detección'), t('Cuándo cuenta algo como una nota tocada.'), [
      row(t('Umbral de volumen'), t('Automático: se adapta al ruido de fondo de tu micrófono.'), gateSel),
      numberRow('rmsThreshold'),
      numberRow('clarityThreshold'),
      numberRow('chordMargin'),
    ]),
    card(ICONS.note, t('Notas'), t('Afinación de referencia y tolerancia.'), [
      numberRow('a4'),
      numberRow('toleranceCents'),
      row(t('Avanzar automáticamente en la prueba de notas'), t('Pasa solo a la siguiente nota tras un resultado.'), auto),
    ]),
    el('div', { className: 'set-foot' }, [reset, status]),
  );
  syncFromStore();
  void loadDevices();
}
