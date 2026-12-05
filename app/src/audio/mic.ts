import captureWorkletUrl from './capture-processor.ts?worker&url';
import { Emitter } from './emitter';
import { OnsetDetector } from '../dsp/onset';
import { InputFilter, type HumHz } from '../dsp/filters';
import { getLatencyMs } from '../storage';
import { t } from '../i18n';

/** Analysis frame: newest 4096 samples, emitted once per 1024-sample hop. */
export interface AnalysisFrame {
  samples: Float32Array;
  /** AudioContext time (s) of the NEWEST sample in `samples`. */
  time: number;
}

/** A chunk of samples with the AudioContext time of its first sample. */
export interface ChunkEvent {
  samples: Float32Array;
  time: number;
}

export interface InputDevice {
  deviceId: string;
  label: string;
}

export interface MicStartOptions {
  /** Preferred device. Falls back to the system default when it is missing. */
  deviceId?: string;
  humHz?: HumHz;
}

export const HOP_SIZE = 1024;
export const FRAME_SIZE = 4096;
const RING_SIZE = 8192;

/** Constraints: the browser must not process the signal (we do our own filtering). */
const AUDIO_CONSTRAINTS = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

/** Error with a message that can be shown to the user (in Spanish). */
export class MicError extends Error {}

function describeGetUserMediaError(err: unknown): MicError {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new MicError(
      t('Permiso de micrófono denegado. Permite el micrófono para este sitio (icono de candado en la barra de direcciones) y recarga la página.'),
    );
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return new MicError(t('No se encontró ningún micrófono conectado.'));
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return new MicError(t('El micrófono está siendo usado por otra aplicación o no responde.'));
  }
  return new MicError(err instanceof Error ? t('No se pudo acceder al micrófono: {msg}', { msg: err.message }) : t('No se pudo acceder al micrófono.'));
}

/**
 * Single shared microphone capture. Subscribers (tuner, note test, chord test,
 * calibration, diagnostics) all listen to the same streams.
 *
 * Signal path: getUserMedia -> AudioWorklet (1024-sample chunks) -> `rawChunks` (unfiltered)
 * -> InputFilter -> `chunks`, onsets, ring buffer -> `frames`.
 */
export class MicCapture {
  /** Unfiltered chunks (for the raw level meter). */
  readonly rawChunks = new Emitter<ChunkEvent>();
  /** Filtered chunks (hum removed). Every downstream consumer uses this stream. */
  readonly chunks = new Emitter<ChunkEvent>();
  /** Analysis frames every hop (filtered audio). */
  readonly frames = new Emitter<AnalysisFrame>();
  /** Onset times (AudioContext clock, uncorrected for latency). */
  readonly onsets = new Emitter<number>();

  private readonly ring = new Float32Array(RING_SIZE);
  private writePos = 0;
  private written = 0;
  private readonly onset: OnsetDetector;
  private filter: InputFilter;
  private humHz: HumHz;
  private stream: MediaStream;
  private source: MediaStreamAudioSourceNode;

  private constructor(
    readonly context: AudioContext,
    stream: MediaStream,
    source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
    humHz: HumHz,
  ) {
    this.stream = stream;
    this.source = source;
    this.humHz = humHz;
    this.onset = new OnsetDetector({ sampleRate: context.sampleRate });
    this.filter = new InputFilter({ sampleRate: context.sampleRate, humHz });
    node.port.onmessage = (e: MessageEvent<ChunkEvent>) => {
      this.handleChunk(e.data.samples, e.data.time);
    };
  }

  get sampleRate(): number {
    return this.context.sampleRate;
  }

  /** deviceId of the microphone in use ('' when unknown). */
  get deviceId(): string {
    return this.stream.getAudioTracks()[0]?.getSettings().deviceId ?? '';
  }

  /** Label of the microphone in use (may be empty without permission). */
  get deviceLabel(): string {
    return this.stream.getAudioTracks()[0]?.label ?? '';
  }

  get mediaStream(): MediaStream {
    return this.stream;
  }

  /** Lists audio inputs. Labels are only filled in after microphone permission is granted. */
  static async listInputs(): Promise<InputDevice[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || t('Micrófono {n}', { n: i + 1 }) }));
  }

  /** Requests the microphone and starts capture. Must be called from a user gesture. */
  static async start(options: MicStartOptions = {}): Promise<MicCapture> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new MicError(
        t('Este navegador no permite usar el micrófono aquí. Abre la app con "npm run dev" en Chrome o Edge (http://localhost).'),
      );
    }

    const stream = await MicCapture.openStream(options.deviceId, true);
    const context = new AudioContext({ latencyHint: 'interactive' });
    try {
      await context.audioWorklet.addModule(captureWorkletUrl);
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, 'capture-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      // Silent sink: keeps the worklet pulled without playing the mic back.
      const mute = context.createGain();
      mute.gain.value = 0;
      source.connect(node);
      node.connect(mute);
      mute.connect(context.destination);
      return new MicCapture(context, stream, source, node, options.humHz ?? 50);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      void context.close();
      throw new MicError(
        err instanceof Error ? t('No se pudo iniciar el procesamiento de audio: {msg}', { msg: err.message }) : t('No se pudo iniciar el procesamiento de audio.'),
      );
    }
  }

  /**
   * Opens a stream on `deviceId` (exact). With `allowFallback`, a missing device silently
   * falls back to the default input; otherwise the error is reported.
   */
  private static async openStream(deviceId: string | undefined, allowFallback: boolean): Promise<MediaStream> {
    if (deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...AUDIO_CONSTRAINTS, deviceId: { exact: deviceId } },
        });
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        const missing = name === 'OverconstrainedError' || name === 'NotFoundError';
        if (!allowFallback || !missing) throw describeGetUserMediaError(err);
      }
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
    } catch (err) {
      throw describeGetUserMediaError(err);
    }
  }

  /**
   * Switches the input device without rebuilding the AudioContext: the new stream is
   * connected to the same worklet, so every subscriber keeps receiving frames.
   */
  async setDevice(deviceId: string): Promise<void> {
    const stream = await MicCapture.openStream(deviceId, false);
    this.source.disconnect();
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = stream;
    this.source = this.context.createMediaStreamSource(stream);
    this.source.connect(this.node);
  }

  /** Rebuilds the input filter when the mains hum setting changes. */
  setHumHz(humHz: HumHz): void {
    if (humHz === this.humHz) return;
    this.humHz = humHz;
    this.filter = new InputFilter({ sampleRate: this.sampleRate, humHz });
  }

  /** Output latency info reported by the browser (seconds, may be undefined). */
  get baseLatency(): number | undefined {
    return this.context.baseLatency;
  }

  get outputLatency(): number | undefined {
    return (this.context as AudioContext & { outputLatency?: number }).outputLatency;
  }

  /** Calibrated input latency in seconds (see calibration). */
  getLatencySeconds(): number {
    return getLatencyMs() / 1000;
  }

  private handleChunk(raw: Float32Array, time: number): void {
    this.rawChunks.emit({ samples: raw, time });

    const samples = this.filter.process(raw);
    this.chunks.emit({ samples, time });

    for (const t of this.onset.process(samples, time)) this.onsets.emit(t);

    for (let i = 0; i < samples.length; i++) {
      this.ring[this.writePos] = samples[i];
      this.writePos = (this.writePos + 1) % RING_SIZE;
    }
    this.written += samples.length;
    if (this.written >= FRAME_SIZE) {
      const out = new Float32Array(FRAME_SIZE);
      const start = (this.writePos - FRAME_SIZE + RING_SIZE) % RING_SIZE;
      for (let i = 0; i < FRAME_SIZE; i++) out[i] = this.ring[(start + i) % RING_SIZE];
      const newestTime = time + (samples.length - 1) / this.sampleRate;
      this.frames.emit({ samples: out, time: newestTime });
    }
  }

  /** Stops the microphone and closes the AudioContext. */
  async stop(): Promise<void> {
    this.node.port.onmessage = null;
    this.stream.getTracks().forEach((t) => t.stop());
    await this.context.close();
  }
}
