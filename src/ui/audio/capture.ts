import { CONFIG } from '../../shared/config';
import type { Source } from '../../shared/types';
import { t } from '../i18n';
import { chooseDevices, type Choice, cleanName, type ManualMic, type Picked } from './devices';
import workletUrl from './worklet.js?url';

export type Kind = 'system' | 'mic';

/** 'denied': the user shared nothing. 'no-audio': a picture without sound. */
export class CaptureError extends Error {
  constructor(readonly kind: 'denied' | 'no-audio' | 'mic') {
    super(kind);
  }
}

/** Current input level (0..1) per stream, read by the meters on every frame. */
export const levels: Record<Source, number> = { them: 0, me: 0 };

export interface CaptureOptions {
  /** 'mic-only' puts the microphone on the "them" stream, so that hints still work. */
  mode: 'normal' | 'mic-only';
  useMic: boolean;
  manualMic: ManualMic;
  /** Development: feed this file in place of the call. */
  file: File | null;
}

export interface CaptureState {
  /** What each stream is captured from; empty if from nothing. */
  names: Record<Source, string>;
  lost: Kind | null;
}

/** 'fallback': the microphone the user chose has gone, so this is the system default. */
export interface DeviceNotice {
  kind: 'switched' | 'fallback';
  name: string;
}

export interface CaptureHandlers {
  onChunk(source: Source, pcm: ArrayBuffer): void;
  /** The shared sound has been nothing but digital silence, or has just come alive. */
  onSilence(silent: boolean): void;
  onState(state: CaptureState): void;
  onNotice(notice: DeviceNotice): void;
}

interface Input {
  key: string;
  name: string;
  close(): void;
}

const T = CONFIG.devices;

/**
 * Captures both sides of a call. Each source has one worklet that runs for the whole call and sends
 * silence when nothing is plugged into it, so inputs can be swapped without the speech recognition
 * or its timecodes noticing.
 */
export class Capture {
  private ctx: AudioContext | null = null;
  private stopped = false;
  private readonly taps = new Map<Source, AudioWorkletNode>();
  private readonly inputs = new Map<Kind, Input>();
  private failures = 0;
  private choice: Choice = { output: null, mic: null, manualMissing: false };
  private published: CaptureState | null = null;
  private wasMissing = false;
  private busy: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private silenceTimer = 0;
  private heard = false;

  constructor(
    private readonly o: CaptureOptions,
    private readonly h: CaptureHandlers,
  ) {}

  private get usesShare(): boolean {
    return this.o.mode === 'normal' && !this.o.file;
  }

  private get usesMic(): boolean {
    return this.o.mode === 'mic-only' || this.o.useMic;
  }

  private get micSource(): Source {
    return this.o.mode === 'normal' ? 'me' : 'them';
  }

  /** Call from a click: the browser asks what to share. */
  async start(): Promise<Source[]> {
    try {
      // This comes first: the microphone prompt could outlive the click.
      const shared = this.usesShare ? await shareAudio() : null;
      // No output device: ours must not be tied to headphones that may go away.
      const options = { sampleRate: CONFIG.audio.sampleRate, sinkId: { type: 'none' } };
      const ctx = new AudioContext(options as AudioContextOptions);
      this.ctx = ctx;
      ctx.onstatechange = () => {
        if (!this.stopped && ctx.state !== 'running') void ctx.resume();
      };
      await ctx.resume();
      await ctx.audioWorklet.addModule(workletUrl);

      const sources: Source[] = ['them'];
      if (this.usesMic && this.micSource === 'me') sources.push('me');
      for (const s of sources) this.taps.set(s, this.createTap(s));
      if (shared) this.plugShared(shared);
      if (this.o.file) await this.playFile(this.o.file);
      await this.look();
      if (this.usesMic) await this.startMic();
      navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange);
      await this.reconcile();
      return sources;
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  private async startMic(): Promise<void> {
    try {
      this.attach('mic', await this.openMic(this.choice.mic), this.choice.mic);
    } catch (e) {
      // Without any microphone a call can still be listened to; one may be plugged in later.
      if (e instanceof CaptureError || this.o.mode === 'mic-only') throw new CaptureError('mic');
    }
  }

  /** The user asks to try again. For 'system', call from a click. */
  async reopen(kind: Kind): Promise<void> {
    if (kind === 'system') {
      this.plugShared(await shareAudio());
      this.publish();
    } else {
      this.failures = 0;
      await this.reconcile();
    }
  }

  stop(): void {
    this.stopped = true;
    navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange);
    clearTimeout(this.timer);
    clearTimeout(this.silenceTimer);
    for (const n of this.inputs.values()) n.close();
    this.inputs.clear();
    for (const tap of this.taps.values()) tap.port.close();
    void this.ctx?.close();
    this.ctx = null;
    levels.them = levels.me = 0;
  }

  // Putting on a headset fires several events in a row.
  private readonly onDeviceChange = () => {
    this.failures = 0;
    this.schedule(T.settleMs);
  };

  private schedule(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.reconcile(), ms);
  }

  private async look(): Promise<void> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    this.choice = chooseDevices(devices, this.o.manualMic);
  }

  /** Brings the microphone in line with the current devices. Passes never overlap. */
  private reconcile(): Promise<void> {
    this.again = true;
    this.busy ??= (async () => {
      while (this.again && !this.stopped) {
        this.again = false;
        await this.pass();
      }
    })().finally(() => (this.busy = null));
    return this.busy;
  }

  private async pass(): Promise<void> {
    await this.look();
    const want = this.choice.mic;
    const current = this.inputs.get('mic');
    let retry = 0;
    if (this.usesMic && want && current?.key !== want.key) {
      try {
        this.attach('mic', await this.openMic(want), want);
        this.failures = 0;
      } catch {
        // The device may need a moment. Whatever was open stays open meanwhile.
        retry = T.retryMs[this.failures++] ?? 0;
      }
    }
    if (this.stopped) return;
    this.publish();
    if (retry) this.schedule(retry);
  }

  private publish(): void {
    if (this.stopped) return;
    const { mic, manualMissing } = this.choice;
    const system = this.o.file ? this.o.file.name : (this.inputs.get('system')?.name ?? '');
    const micName = this.inputs.get('mic')?.name ?? '';
    const names: Record<Source, string> =
      this.o.mode === 'mic-only' ? { them: micName, me: '' } : { them: system, me: micName };
    const micLost = this.usesMic && !this.inputs.has('mic') && (this.failures > 1 || !mic);
    const shareLost = this.usesShare && !this.inputs.has('system');
    const before = this.published;
    this.published = { names, lost: shareLost ? 'system' : micLost ? 'mic' : null };
    this.h.onState(this.published);

    const fallback = this.usesMic && manualMissing && !this.wasMissing;
    this.wasMissing = manualMissing;
    const was = this.o.mode === 'mic-only' ? before?.names.them : before?.names.me;
    if (fallback && mic) this.h.onNotice({ kind: 'fallback', name: mic.name });
    else if (before && micName && was !== micName)
      this.h.onNotice({ kind: 'switched', name: micName });
  }

  private plugShared({ stream, surface }: Shared): void {
    const name = t(surface === 'browser' || surface === 'window' ? surface : 'monitor');
    this.attach('system', stream, { id: '', key: crypto.randomUUID(), name, groupId: '' });
    this.heard = false;
    clearTimeout(this.silenceTimer);
    this.silenceTimer = window.setTimeout(() => {
      if (!this.heard) this.h.onSilence(true);
    }, CONFIG.silenceWarningMs);
  }

  /** Plugs a stream into its worklet in place of the previous one. */
  private attach(kind: Kind, stream: MediaStream, device: Picked | null): void {
    const track = stream.getAudioTracks()[0];
    const tap = this.taps.get(kind === 'system' ? 'them' : this.micSource);
    if (this.stopped || !this.ctx || !tap || !track) {
      stream.getTracks().forEach((x) => x.stop());
      return;
    }
    const node = this.ctx.createMediaStreamSource(stream);
    node.connect(tap);
    this.inputs.get(kind)?.close();
    const input: Input = {
      key: device?.key ?? '',
      name: device?.name || cleanName(track.label),
      close: () => {
        track.onended = null;
        node.disconnect();
        track.stop();
      },
    };
    this.inputs.set(kind, input);
    track.onended = () => {
      input.close();
      this.inputs.delete(kind);
      // Sharing was stopped by the user: only the user can start it again.
      if (kind === 'system') this.publish();
      else this.schedule(T.endedMs);
    };
  }

  private async openMic(device: Picked | null): Promise<MediaStream> {
    const clean = this.o.mode === 'normal';
    const audio: MediaTrackConstraints = {
      echoCancellation: clean,
      noiseSuppression: clean,
      autoGainControl: true,
    };
    const exact = device?.id && device.id !== 'default' ? { deviceId: { exact: device.id } } : {};
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, ...exact } });
    } catch (e) {
      throw e instanceof DOMException && e.name === 'NotAllowedError' ? new CaptureError('mic') : e;
    }
  }

  private async playFile(file: File): Promise<void> {
    const node = this.ctx!.createBufferSource();
    node.buffer = await this.ctx!.decodeAudioData(await file.arrayBuffer());
    node.connect(this.taps.get('them')!);
    node.start();
  }

  private createTap(source: Source): AudioWorkletNode {
    const ctx = this.ctx!;
    const tap = new AudioWorkletNode(ctx, 'pcm-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: {
        chunkSamples: (CONFIG.audio.sampleRate * CONFIG.audio.chunkMs) / 1000,
      },
    });
    tap.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
      const { pcm, level } = e.data;
      levels[source] = level;
      if (source === 'them' && level > 0 && !this.heard) {
        this.heard = true;
        this.h.onSilence(false);
      }
      this.h.onChunk(source, pcm);
    };
    // The worklet outputs silence; the connection only keeps the graph running.
    tap.connect(ctx.destination);
    return tap;
  }
}

interface Shared {
  stream: MediaStream;
  /** 'browser' for a tab, 'window' or 'monitor'. */
  surface: string;
}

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

/** Asks what to listen to. Must be called from a click. */
async function shareAudio(): Promise<Shared> {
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
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(options);
  } catch {
    throw new CaptureError('denied');
  }
  const video = stream.getVideoTracks();
  const surface = String(video[0]?.getSettings().displaySurface ?? '');
  if (!stream.getAudioTracks().length) {
    video.forEach((x) => x.stop());
    throw new CaptureError('no-audio');
  }
  // Only the sound is needed, and it goes on without the picture.
  for (const v of video) {
    v.stop();
    stream.removeTrack(v);
  }
  return { stream, surface };
}
