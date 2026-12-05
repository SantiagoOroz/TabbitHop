/**
 * Take recording (MediaRecorder on a MediaStream) and playback of a recorded take.
 */

import { t } from '../i18n';

/** Container types in order of preference. An empty string means "browser default". */
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/ogg', 'audio/mp4'];

/** Returns the first mimeType the browser can record, or '' when none is listed. */
export function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}

export interface TakeResult {
  blob: Blob;
  mimeType: string;
  /** performance.now() ms when recording started. */
  startedPerfMs: number;
}

export class TakeRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType = '';
  private startedPerfMs = 0;

  /** True while a recording is running (including paused, which this class never uses). */
  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state !== 'inactive';
  }

  /** Starts recording the stream. Throws if a recording is already running. */
  start(stream: MediaStream): void {
    if (this.isRecording) throw new Error(t('Ya hay una grabación en curso.'));
    if (typeof MediaRecorder === 'undefined') {
      throw new Error(t('Este navegador no permite grabar audio.'));
    }
    this.mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
    this.chunks = [];
    recorder.ondataavailable = (e: BlobEvent) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    this.recorder = recorder;
    this.startedPerfMs = performance.now();
    recorder.start(1000);
  }

  /** Stops the recording and resolves with the take. */
  stop(): Promise<TakeResult> {
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') {
      return Promise.reject(new Error(t('No hay ninguna grabación en curso.')));
    }
    return new Promise<TakeResult>((resolve, reject) => {
      recorder.onerror = (e: Event) => {
        this.recorder = null;
        const detail = (e as Event & { error?: Error }).error?.message;
        reject(new Error(detail ? t('Error al grabar: {detail}', { detail }) : t('Error al grabar.')));
      };
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || this.mimeType;
        const blob = new Blob(this.chunks, { type: mimeType });
        const startedPerfMs = this.startedPerfMs;
        this.chunks = [];
        this.recorder = null;
        resolve({ blob, mimeType, startedPerfMs });
      };
      recorder.stop();
    });
  }
}

export interface BlobPlayback {
  stop(): void;
  /** Resolves when playback ends or is stopped; rejects if the blob cannot be played. */
  done: Promise<void>;
}

/**
 * Plays a recorded take. With `ctx`, decodes and plays through Web Audio (same clock as the
 * backing track). Without it, uses an HTMLAudioElement.
 */
export function playBlob(blob: Blob, ctx?: AudioContext): BlobPlayback {
  if (ctx) return playWithContext(blob, ctx);
  return playWithElement(blob);
}

function playWithContext(blob: Blob, ctx: AudioContext): BlobPlayback {
  let source: AudioBufferSourceNode | null = null;
  let stopped = false;
  let finish: () => void = () => undefined;
  let fail: (err: Error) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  void (async () => {
    try {
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      if (stopped) return finish();
      void ctx.resume();
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      node.onended = () => finish();
      source = node;
      node.start();
    } catch {
      fail(new Error(t('No se pudo reproducir la grabación.')));
    }
  })();
  return {
    stop() {
      stopped = true;
      try {
        source?.stop();
      } catch {
        // Not started yet or already stopped.
      }
      finish();
    },
    done,
  };
}

function playWithElement(blob: Blob): BlobPlayback {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  let finish: () => void = () => undefined;
  let fail: (err: Error) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const cleanup = () => URL.revokeObjectURL(url);
  audio.onended = () => {
    cleanup();
    finish();
  };
  audio.onerror = () => {
    cleanup();
    fail(new Error(t('No se pudo reproducir la grabación.')));
  };
  void audio.play().catch(() => {
    cleanup();
    fail(new Error(t('No se pudo reproducir la grabación.')));
  });
  return {
    stop() {
      audio.pause();
      cleanup();
      finish();
    },
    done,
  };
}
