/**
 * YouTube video as the audio source of a song. Nothing is downloaded: the official embedded
 * player (IFrame API) plays the video and this class exposes the same surface as StemPlayer,
 * so the ribbon, the sync points and the metronome follow the video's clock.
 */
import { Emitter } from './emitter';
import { t } from '../i18n';

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  setPlaybackRate(r: number): void;
  getAvailablePlaybackRates(): number[];
  setVolume(v: number): void;
  getPlayerState(): number;
  destroy(): void;
}
interface YTApi {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTApi> | null = null;
function loadApi(): Promise<YTApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise<YTApi>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT) resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => {
      apiPromise = null;
      reject(new Error(t('No se pudo cargar el reproductor de YouTube (¿sin internet?).')));
    };
    document.head.append(s);
  });
  return apiPromise;
}

/** Video id from a youtube.com / youtu.be link (or a bare 11-character id), else null. */
export function parseYouTubeId(input: string): string | null {
  const t = input.trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  try {
    const u = new URL(t);
    if (u.hostname.endsWith('youtu.be')) return u.pathname.slice(1, 12) || null;
    const v = u.searchParams.get('v');
    if (v && /^[\w-]{11}$/.test(v)) return v;
    const m = /\/(?:embed|shorts)\/([\w-]{11})/.exec(u.pathname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

const POLL_MS = 30;

export class YouTubeStem {
  readonly time = new Emitter<number>();
  readonly ended = new Emitter<void>();
  private player: YTPlayer | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private rate = 1;
  private vol = 1;
  private playing = false;
  private disposed = false;
  private durationMs = 0;
  private ctxOwn: AudioContext | null = null;
  semitones = 0;

  private constructor(private readonly host: HTMLElement) {}

  static async create(host: HTMLElement, videoId: string): Promise<YouTubeStem> {
    const yt = await loadApi();
    const me = new YouTubeStem(host);
    const mount = document.createElement('div');
    host.replaceChildren(mount);
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(t('El video de YouTube no respondió.'))), 15000);
      me.player = new yt.Player(mount, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 1, disablekb: 1 },
        events: {
          onReady: () => {
            clearTimeout(timeout);
            me.durationMs = (me.player?.getDuration() ?? 0) * 1000;
            resolve();
          },
          onError: () => {
            clearTimeout(timeout);
            reject(new Error(t('YouTube no permite reproducir este video aquí. Prueba con otro link.')));
          },
          onStateChange: (e: { data: number }) => {
            if (e.data === 0) {
              me.playing = false;
              me.ended.emit();
            }
          },
        },
      });
    });
    return me;
  }

  /** The metronome and count-in need an AudioContext. */
  get context(): AudioContext {
    this.ctxOwn ??= new AudioContext();
    return this.ctxOwn;
  }
  get backingTrackDuration(): number {
    const d = (this.player?.getDuration() ?? 0) * 1000;
    return d > 0 ? d : this.durationMs;
  }
  get playbackRate(): number {
    return this.rate;
  }
  set playbackRate(v: number) {
    // YouTube only offers fixed steps: pick the closest.
    const rates = this.player?.getAvailablePlaybackRates() ?? [v];
    this.rate = rates.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), rates[0]);
    this.player?.setPlaybackRate(this.rate);
  }
  get masterVolume(): number {
    return this.vol;
  }
  set masterVolume(v: number) {
    this.vol = Math.max(0, Math.min(1, v));
    this.player?.setVolume(this.vol * 100);
  }
  get currentTimeMs(): number {
    return (this.player?.getCurrentTime() ?? 0) * 1000;
  }
  get isPlaying(): boolean {
    return this.playing;
  }
  get kinds(): never[] {
    return [];
  }
  async load(): Promise<void> {}
  setVolume(): void {}
  getVolume(): number {
    return 1;
  }
  setLoop(): void {}

  play(): void {
    if (this.disposed || !this.player) return;
    this.playing = true;
    this.player.playVideo();
    this.timer ??= setInterval(() => {
      if (this.playing) this.time.emit(this.currentTimeMs);
    }, POLL_MS);
  }
  pause(): void {
    if (!this.player) return;
    this.playing = false;
    this.player.pauseVideo();
  }
  seekTo(ms: number): void {
    if (!this.player) return;
    this.player.seekTo(Math.max(0, ms / 1000), true);
    this.time.emit(Math.max(0, ms));
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) clearInterval(this.timer);
    try {
      this.player?.destroy();
    } catch {
      // ignore
    }
    this.host.replaceChildren();
    if (this.ctxOwn) void this.ctxOwn.close().catch(() => undefined);
  }
}
