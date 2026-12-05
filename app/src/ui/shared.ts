import type { Emitter } from '../audio/emitter';
import type { MicCapture } from '../audio/mic';
import type { PitchEvent } from '../dsp/pitch';
import { updateSettings } from '../settings';
import type { NavParams, ViewName } from '../core/contracts';
import { t } from '../i18n';

/** What the UI panels need from the audio layer. */
export interface AppContext {
  /** Pitch analyses, one per frame (shared by tuner, diagnostics, and tests). */
  pitch: Emitter<PitchEvent>;
  /** Calls `cb` once the microphone is running (immediately if it already is). */
  whenMic(cb: (mic: MicCapture) => void): void;
  /** The running microphone, or null when it is not active. */
  currentMic(): MicCapture | null;
  /** Starts the microphone if it is not running (same as the "Activar micrófono" button). */
  startMic(): Promise<MicCapture | null>;
  /** Switches to a top-level view. */
  navigate(view: ViewName, params?: NavParams): void;
  /** Leaves Práctica for the screen it was opened from. */
  back(): void;
  /** Name of that screen, for the "← Volver" button. */
  backLabel(): string;
}

/** What a top-level view returns from its mount function. */
export interface ViewHandle {
  /** Called every time the view becomes visible. */
  onShow?(params: NavParams): void;
  /** Called when another view is shown (pause playback, stop listening...). */
  onHide?(): void;
}

type Props = { className?: string; text?: string; attrs?: Record<string, string> };

/** Tiny DOM builder. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

export function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function randomItem<T>(items: readonly T[]): T {
  return items[randomInt(0, items.length - 1)];
}

export function percentText(ok: number, total: number): string {
  return total === 0 ? '—' : `${Math.round((100 * ok) / total)} %`;
}

export function signed(n: number, digits = 0): string {
  const s = n.toFixed(digits);
  return n >= 0 ? `+${s}` : s;
}

/**
 * Saves the chosen input device and switches the running microphone to it.
 * Returns an error message in Spanish, or null on success.
 */
export async function chooseDevice(app: AppContext, deviceId: string): Promise<string | null> {
  updateSettings({ deviceId });
  const mic = app.currentMic();
  if (!mic) return null;
  try {
    await mic.setDevice(deviceId);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : t('No se pudo cambiar el micrófono.');
  }
}

/** Resolves when AudioContext time reaches `time`. `onTick` runs about every 50 ms (display only). */
export function waitUntilContextTime(
  ctx: AudioContext,
  time: number,
  onTick?: () => void,
): Promise<void> {
  return new Promise((resolve) => {
    const tick = (): void => {
      onTick?.();
      if (ctx.currentTime >= time) resolve();
      else setTimeout(tick, 50);
    };
    tick();
  });
}

/** Coloured difficulty pill ("3/10"), colour = level, reasons as tooltip. */
export function difficultyPill(d: { rating: number; level: number; label: string; reasons: readonly string[] }): HTMLElement {
  return el('span', {
    className: `diff-pill diff-${d.level}`,
    text: `${d.rating}/10`,
    attrs: { title: `${d.label}. ${d.reasons.join('. ')}` },
  });
}
