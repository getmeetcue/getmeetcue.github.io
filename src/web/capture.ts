import { CONFIG } from '../shared/config';
import type { Source } from '../shared/types';
import workletUrl from '../renderer/src/audio/worklet.js?url';

/** Newer than the types that TypeScript ships with. */
type DisplayOptions = DisplayMediaStreamOptions & {
  systemAudio?: 'include' | 'exclude';
  windowAudio?: 'system' | 'window' | 'exclude';
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  controller?: object;
};

interface FocusController {
  setFocusBehavior(b: 'no-focus-change'): void;
}

export class NoSharedAudio extends Error {}

/** What the user was shown when sharing: a tab, a window or a screen. */
export interface Shared {
  stream: MediaStream;
  surface: string;
}

/** Asks what to listen to. Must be called from a click. */
export async function shareAudio(): Promise<Shared> {
  // Chrome would jump to the tab that is shared.
  const Controller = (window as { CaptureController?: new () => FocusController })
    .CaptureController;
  const controller = Controller && new Controller();
  controller?.setFocusBehavior('no-focus-change');
  const options: DisplayOptions = {
    controller,
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: 'include',
    windowAudio: 'system',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const video = stream.getVideoTracks()[0];
  const surface = String(video?.getSettings().displaySurface ?? '');
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new NoSharedAudio();
  }
  // Only the sound is needed, and it goes on without the picture.
  stream.getVideoTracks().forEach((t) => {
    t.stop();
    stream.removeTrack(t);
  });
  return { stream, surface };
}

/** Feeds streams to speech recognition as PCM16 16 kHz. */
export class Recorder {
  readonly levels: Record<Source, number> = { them: 0, me: 0 };
  private ctx: AudioContext | null = null;
  private readonly taps = new Map<Source, AudioWorkletNode>();

  constructor(private readonly onChunk: (source: Source, pcm: ArrayBuffer) => void) {}

  async start(sources: Source[]): Promise<void> {
    const options = { sampleRate: CONFIG.audio.sampleRate, sinkId: { type: 'none' } };
    const ctx = new AudioContext(options as AudioContextOptions);
    this.ctx = ctx;
    await ctx.resume();
    await ctx.audioWorklet.addModule(workletUrl);
    for (const source of sources) {
      const tap = new AudioWorkletNode(ctx, 'pcm-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: {
          chunkSamples: (CONFIG.audio.sampleRate * CONFIG.audio.chunkMs) / 1000,
        },
      });
      tap.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
        this.levels[source] = e.data.level;
        this.onChunk(source, e.data.pcm);
      };
      tap.connect(ctx.destination);
      this.taps.set(source, tap);
    }
  }

  plug(source: Source, stream: MediaStream): void {
    const tap = this.taps.get(source);
    if (this.ctx && tap) this.ctx.createMediaStreamSource(stream).connect(tap);
  }

  stop(): void {
    void this.ctx?.close();
    this.ctx = null;
    this.levels.them = this.levels.me = 0;
  }
}
