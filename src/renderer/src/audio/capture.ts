import { CONFIG } from '../../../shared/config';
import type { Source } from '../../../shared/types';
import {
  chooseDevices,
  type Choice,
  cleanName,
  type ManualMic,
  type Picked,
  sameHeadset,
} from './devices';
import workletCode from './worklet.js?raw';

export type Kind = 'system' | 'mic';

export class CaptureError extends Error {
  constructor(readonly kind: Kind) {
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
  /** Development: feed this file in place of the system audio. */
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
  /** The system stream has carried nothing but digital silence, or has just come alive. */
  onSilence(silent: boolean): void;
  onState(state: CaptureState): void;
  onNotice(notice: DeviceNotice): void;
}

interface Input {
  key: string;
  close(): void;
}

const T = CONFIG.devices;

/**
 * Captures both sides of a call. Each source has one worklet that runs for the whole call and sends
 * silence when nothing is plugged into it, so devices can be swapped without the speech recognition
 * or its timecodes noticing.
 */
export class Capture {
  private ctx: AudioContext | null = null;
  private stopped = false;
  private readonly taps = new Map<Source, AudioWorkletNode>();
  private readonly inputs = new Map<Kind, Input>();
  /** Inputs to reopen although their device is the same. */
  private readonly force = new Set<Kind>();
  private readonly failures: Record<Kind, number> = { system: 0, mic: 0 };
  private choice: Choice = { output: null, mic: null, manualMissing: false };
  private published: CaptureState | null = null;
  private wasMissing = false;
  private busy: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private headsetTimer = 0;
  private silenceTimer = 0;
  private heard = false;

  constructor(
    private readonly o: CaptureOptions,
    private readonly h: CaptureHandlers,
  ) {}

  private get kinds(): Kind[] {
    const kinds: Kind[] = [];
    if (this.o.mode === 'normal' && !this.o.file) kinds.push('system');
    if (this.o.mode === 'mic-only' || this.o.useMic) kinds.push('mic');
    return kinds;
  }

  private source(kind: Kind): Source {
    return kind === 'mic' && this.o.mode === 'normal' ? 'me' : 'them';
  }

  /** Throws a CaptureError if the system audio, or access to the microphone, is denied. */
  async start(): Promise<Source[]> {
    try {
      const system = this.kinds.includes('system') ? await openSystem() : null;
      // No output device: ours must not be tied to headphones that may go away.
      const options = { sampleRate: CONFIG.audio.sampleRate, sinkId: { type: 'none' } };
      const ctx = new AudioContext(options as AudioContextOptions);
      this.ctx = ctx;
      ctx.onstatechange = () => {
        if (!this.stopped && ctx.state !== 'running') void ctx.resume();
      };
      await ctx.resume();
      const url = URL.createObjectURL(new Blob([workletCode], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);

      const sources = [...new Set<Source>(['them', ...this.kinds.map((k) => this.source(k))])];
      for (const s of sources) this.taps.set(s, this.createTap(s));
      await this.look();
      if (system) this.attach('system', system, this.choice.output);
      if (this.o.file) await this.playFile(this.o.file);
      if (this.kinds.includes('mic')) await this.startMic();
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

  /** The user asks to try again. */
  async reopen(kind: Kind): Promise<void> {
    this.failures[kind] = 0;
    this.force.add(kind);
    await this.reconcile();
  }

  stop(): void {
    this.stopped = true;
    navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange);
    for (const t of [this.timer, this.headsetTimer, this.silenceTimer]) clearTimeout(t);
    for (const n of this.inputs.values()) n.close();
    this.inputs.clear();
    for (const t of this.taps.values()) t.port.close();
    void this.ctx?.close();
    this.ctx = null;
    levels.them = levels.me = 0;
  }

  // Putting on a headset fires several events in a row.
  private readonly onDeviceChange = () => {
    this.failures.system = this.failures.mic = 0;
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

  /** Brings the inputs in line with the current devices. Passes never overlap. */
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
    let retry = 0;
    for (const kind of this.kinds) {
      const want = kind === 'system' ? this.choice.output : this.choice.mic;
      const current = this.inputs.get(kind);
      const same = current && (!want || current.key === want.key);
      if ((same && !this.force.has(kind)) || (kind === 'mic' && !want)) continue;
      try {
        const stream = kind === 'system' ? await openSystem() : await this.openMic(want);
        this.attach(kind, stream, want);
        this.force.delete(kind);
        this.failures[kind] = 0;
      } catch {
        // The device may need a moment. Whatever was open stays open meanwhile.
        const delay = T.retryMs[this.failures[kind]++];
        if (delay) retry = retry ? Math.min(retry, delay) : delay;
        else this.force.delete(kind);
      }
      if (this.stopped) return;
    }
    this.publish();
    if (retry) this.schedule(retry);
  }

  private publish(): void {
    const { output, mic, manualMissing } = this.choice;
    const name = (kind: Kind, p: Picked | null) => (this.inputs.has(kind) ? (p?.name ?? '') : '');
    const system = this.o.file ? this.o.file.name : name('system', output);
    const names: Record<Source, string> =
      this.o.mode === 'mic-only'
        ? { them: name('mic', mic), me: '' }
        : { them: system, me: name('mic', mic) };
    const isLost = (k: Kind) =>
      !this.inputs.has(k) && (this.failures[k] > 1 || (k === 'mic' && !mic));
    const before = this.published;
    this.published = { names, lost: this.kinds.find(isLost) ?? null };
    this.h.onState(this.published);

    const fallback = this.kinds.includes('mic') && manualMissing && !this.wasMissing;
    this.wasMissing = manualMissing;
    const changed = (['them', 'me'] as const).filter(
      (s) => before && names[s] && names[s] !== before.names[s],
    );
    if (fallback && mic) this.h.onNotice({ kind: 'fallback', name: mic.name });
    else if (changed.length) {
      const unique = [...new Set(changed.map((s) => names[s]))];
      this.h.onNotice({ kind: 'switched', name: unique.join(', ') });
    }
  }

  /** Plugs a stream into its worklet in place of the previous one. */
  private attach(kind: Kind, stream: MediaStream, device: Picked | null): void {
    const tracks = stream.getAudioTracks();
    const track = tracks[0];
    const tap = this.taps.get(this.source(kind));
    if (this.stopped || !this.ctx || !tap || !track) {
      tracks.forEach((t) => t.stop());
      return;
    }
    const node = this.ctx.createMediaStreamSource(stream);
    node.connect(tap);
    const previous = this.inputs.get(kind);
    previous?.close();
    const input: Input = {
      key: device?.key ?? '',
      close: () => {
        track.onended = null;
        node.disconnect();
        track.stop();
      },
    };
    this.inputs.set(kind, input);
    if (device && !device.name) device.name = cleanName(track.label);
    track.onended = () => {
      input.close();
      this.inputs.delete(kind);
      this.schedule(T.endedMs);
    };
    if (kind === 'system') {
      if (previous?.key !== input.key) this.watchSilence();
    } else if (sameHeadset(this.choice.mic, this.choice.output)) {
      // The OS is now switching the headset to its low-quality call profile, which can break a
      // capture opened before that.
      clearTimeout(this.headsetTimer);
      this.headsetTimer = window.setTimeout(() => {
        if (!this.kinds.includes('system')) return;
        this.force.add('system');
        void this.reconcile();
      }, T.headsetMs);
    }
  }

  private watchSilence(): void {
    this.heard = false;
    clearTimeout(this.silenceTimer);
    this.silenceTimer = window.setTimeout(() => {
      if (!this.heard) this.h.onSilence(true);
    }, CONFIG.silenceWarningMs);
  }

  private async openMic(device: Picked | null): Promise<MediaStream> {
    if (!(await window.api.requestMic())) throw new CaptureError('mic');
    const clean = this.o.mode === 'normal';
    const audio: MediaTrackConstraints = {
      echoCancellation: clean,
      noiseSuppression: clean,
      autoGainControl: true,
    };
    const exact = device && device.id !== 'default' ? { deviceId: { exact: device.id } } : {};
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

/** All outputs if the OS can, so that it does not matter where the call app plays its sound. */
async function openSystem(): Promise<MediaStream> {
  for (const allOutputs of [true, false]) {
    try {
      // Also stands in for the click that getDisplayMedia insists on.
      await window.api.prepareSystemAudio(allOutputs);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      stream.getVideoTracks().forEach((t) => {
        t.stop();
        stream.removeTrack(t);
      });
      const track = stream.getAudioTracks()[0];
      // Without the macOS permission there is no error: the track is simply born dead.
      await new Promise((r) => setTimeout(r, 200));
      if (track && track.readyState === 'live') return stream;
    } catch {
      // try the next way
    }
  }
  throw new CaptureError('system');
}
