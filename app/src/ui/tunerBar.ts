import type { PitchEvent, PitchReason } from '../dsp/pitch';
import { dbfs } from '../dsp/diagnostics';
import { median } from '../dsp/stats';
import { averageChroma } from '../dsp/chroma';
import { ALL_CHORDS, rankChords } from '../music/chords';
import { nearestNote } from '../music/notes';
import { getSettings } from '../settings';
import { t } from '../i18n';
import { el } from './shared';

const SMOOTHING = 5;
const MIN_VALID = 3;
const IN_TUNE_CENTS = 5;
/** Input level meter range (dBFS). */
const METER_MIN_DB = -80;
/** Live chord guess: frames averaged (~130 ms), quiet frames before clearing (~0.6 s), minimum cosine score. */
const CHORD_SMOOTHING = 6;
const CHORD_HOLD_FRAMES = 28;
const CHORD_MIN_SCORE = 0.75;

/** Muted text shown instead of a note when there is no valid reading. */
const REASON_HINT: Record<PitchReason, string> = {
  ok: t('Toca una cuerda'),
  quiet: t('nivel muy bajo'),
  unclear: t('lectura poco clara'),
  range: t('fuera de rango'),
};

/** Fixed top bar: note name, cents needle (-50..+50), green when within +-5 cents. */
export class TunerBar {
  private readonly history: (number | null)[] = [];
  private lastReason: PitchReason = 'ok';
  private readonly noteEl: HTMLElement;
  private readonly freqEl: HTMLElement;
  private readonly centsEl: HTMLElement;
  private readonly needleEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly levelFill: HTMLElement;
  private readonly root: HTMLElement;
  private readonly chordEl: HTMLElement;
  /** Recent chroma frames of loud audio (for the live chord guess). */
  private readonly chromaHistory: Float64Array[] = [];
  /** Consecutive quiet frames since the last loud one. */
  private quietFrames = 0;

  constructor(root: HTMLElement) {
    this.root = root;
    this.chordEl = el('div', { className: 'tuner-chord', text: t('Acorde: —') });
    this.noteEl = el('div', { className: 'tuner-note', text: '—' });
    this.freqEl = el('div', { className: 'tuner-freq', text: '' });
    this.centsEl = el('div', { className: 'tuner-cents', text: '' });
    this.statusEl = el('div', { className: 'tuner-status', text: t('Micrófono inactivo') });
    this.needleEl = el('div', { className: 'tuner-needle' });
    this.levelFill = el('div', { className: 'tuner-level-fill' });
    const track = el('div', { className: 'tuner-track', attrs: { 'aria-hidden': 'true' } }, [
      el('div', { className: 'tuner-center' }),
      this.needleEl,
    ]);
    const level = el('div', {
      className: 'tuner-level',
      attrs: { 'aria-hidden': 'true', title: t('Nivel de entrada (filtrado)') },
    }, [this.levelFill]);
    root.replaceChildren(
      el('div', { className: 'tuner-info' }, [this.noteEl, this.freqEl, this.centsEl, this.chordEl]),
      track,
      el('div', { className: 'tuner-foot' }, [this.statusEl, level]),
    );
    root.setAttribute('role', 'status');
    this.render(null);
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  /** Feed one analysis per frame. Uses the same reading as the tests, plus the input level. */
  update(ev: PitchEvent): void {
    const { analysis } = ev;
    this.lastReason = analysis.reason;
    const reading = analysis.reading;
    this.history.push(reading ? reading.freq : null);
    if (this.history.length > SMOOTHING) this.history.shift();
    const pct = Math.max(0, Math.min(1, (dbfs(analysis.raw.rms) - METER_MIN_DB) / -METER_MIN_DB));
    this.levelFill.style.width = `${(pct * 100).toFixed(1)}%`;

    const valid = this.history.filter((f): f is number => f !== null);
    if (valid.length < MIN_VALID) {
      this.render(null);
      return;
    }
    const freq = median(valid);
    this.render(nearestNote(freq, getSettings().a4), freq);
  }

  /**
   * Live chord guess. Pass the frame's chroma when the input is loud enough, or null when
   * it is quiet. The guess is the best match of the last few loud frames; it stays shown
   * briefly after the sound fades and is hidden when no chord fits well (e.g. a single note).
   */
  updateChord(chroma: Float64Array | null): void {
    if (chroma === null) {
      if (++this.quietFrames >= CHORD_HOLD_FRAMES) {
        this.chromaHistory.length = 0;
        this.chordEl.textContent = t('Acorde: —');
        this.chordEl.classList.remove('active');
      }
      return;
    }
    this.quietFrames = 0;
    this.chromaHistory.push(chroma);
    if (this.chromaHistory.length > CHORD_SMOOTHING) this.chromaHistory.shift();
    const [best] = rankChords(averageChroma(this.chromaHistory), ALL_CHORDS);
    const sure = best.score >= CHORD_MIN_SCORE;
    this.chordEl.textContent = sure ? t('Acorde: {chord}', { chord: best.chord }) : t('Acorde: ?');
    this.chordEl.title = t('Mejor coincidencia {chord} ({score})', { chord: best.chord, score: best.score.toFixed(2) });
    this.chordEl.classList.toggle('active', sure);
  }

  private render(note: ReturnType<typeof nearestNote> | null, freq?: number): void {
    this.root.classList.toggle('in-tune', note !== null && Math.abs(note.cents) <= IN_TUNE_CENTS);
    if (!note || freq === undefined) {
      this.noteEl.textContent = '—';
      this.freqEl.textContent = REASON_HINT[this.lastReason];
      this.centsEl.textContent = '';
      this.needleEl.style.left = '50%';
      this.needleEl.classList.add('idle');
      return;
    }
    const clamped = Math.max(-50, Math.min(50, note.cents));
    this.noteEl.textContent = note.name;
    this.freqEl.textContent = `${freq.toFixed(1)} Hz`;
    this.centsEl.textContent = t('{cents} cent', { cents: `${note.cents >= 0 ? '+' : ''}${note.cents.toFixed(0)}` });
    this.needleEl.style.left = `${50 + clamped}%`;
    this.needleEl.classList.remove('idle');
  }
}
