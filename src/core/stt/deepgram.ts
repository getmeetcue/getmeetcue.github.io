import { CONFIG } from '../../shared/config';
import { endpoints } from '../endpoints';
import type { SttHandlers, SttOptions, SttSegment, TranscriptionProvider } from './provider';

const BYTES_PER_MS = (CONFIG.audio.sampleRate * 2) / 1000;

interface Word {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  speaker?: number;
}

interface Message {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: { alternatives?: { transcript?: string; words?: Word[] }[] };
}

/** Turns a recognition result into segments, one per run of words by the same speaker. */
export function toSegments(transcript: string, words: Word[], offsetMs: number): SttSegment[] {
  const at = (sec: number) => Math.round(offsetMs + sec * 1000);
  const diarized = words.some((w) => w.speaker !== undefined);
  const out: SttSegment[] = [];
  for (const w of words) {
    const word = { text: w.punctuated_word ?? w.word, tMs: at(w.start), endMs: at(w.end) };
    const last = out.at(-1);
    const speaker = w.speaker ?? last?.speaker ?? null;
    if (last && last.speaker === speaker) {
      last.text += ' ' + word.text;
      last.endMs = word.endMs;
      last.words.push(word);
    } else out.push({ text: word.text, speaker, tMs: word.tMs, endMs: word.endMs, words: [word] });
  }
  if (!diarized && out[0]) out[0].text = transcript;
  return out;
}

/** One live stream of PCM16 mono 16 kHz audio, straight from the browser to Deepgram. */
export class DeepgramProvider implements TranscriptionProvider {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private everOpened = false;
  private retry = 0;
  private keepAlive = 0;
  private pending: ArrayBuffer[] = [];
  private pendingBytes = 0;
  private capturedBytes = 0;
  private offsetMs = 0;

  constructor(
    private readonly o: SttOptions,
    private readonly h: SttHandlers,
  ) {}

  start(): void {
    this.connect();
  }

  sendAudio(pcm: ArrayBuffer): void {
    if (this.stopped) return;
    this.capturedBytes += pcm.byteLength;
    if (this.ws?.readyState === WebSocket.OPEN) return this.ws.send(pcm);
    this.pending.push(pcm);
    this.pendingBytes += pcm.byteLength;
    while (this.pendingBytes > CONFIG.stt.maxBufferMs * BYTES_PER_MS)
      this.pendingBytes -= this.pending.shift()!.byteLength;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retry);
    const ws = this.ws;
    if (ws?.readyState === WebSocket.OPEN)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        ws.addEventListener('close', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      });
    this.drop();
    this.h.onStatus('closed');
  }

  private connect(): void {
    this.h.onStatus(this.everOpened ? 'reconnecting' : 'connecting');
    const q = new URLSearchParams({
      model: CONFIG.stt.model,
      language: this.o.language,
      encoding: 'linear16',
      sample_rate: String(CONFIG.audio.sampleRate),
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      endpointing: String(CONFIG.stt.endpointingMs),
      utterance_end_ms: String(CONFIG.stt.utteranceEndMs),
      // Not to be kept for training.
      mip_opt_out: 'true',
    });
    if (this.o.diarize) q.set('diarize_model', 'latest');
    // A page cannot set an Authorization header on a WebSocket; this is Deepgram's way around it.
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${endpoints.deepgram}/v1/listen?${q}`, ['token', this.o.apiKey]);
    } catch {
      this.stopped = true;
      return this.h.onStatus('failed', 'stt_refused');
    }
    this.ws = ws;
    let openedAt = 0;
    ws.onopen = () => {
      if (this.stopped) return ws.close();
      openedAt = Date.now();
      this.everOpened = true;
      this.offsetMs = (this.capturedBytes - this.pendingBytes) / BYTES_PER_MS;
      for (const b of this.pending) ws.send(b);
      this.pending = [];
      this.pendingBytes = 0;
      this.keepAlive = window.setInterval(
        () => ws.send(JSON.stringify({ type: 'KeepAlive' })),
        CONFIG.stt.keepAliveMs,
      );
      this.h.onStatus('connected');
    };
    ws.onmessage = (e) => this.onMessage(String(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.drop();
      if (this.stopped) return;
      this.h.onEndpoint(true);
      // The browser does not say why a connection was refused. If none ever succeeded, it is most
      // likely the key, so do not go on forever.
      if (!this.everOpened && this.attempt >= 2) {
        this.stopped = true;
        this.h.onStatus('failed', 'stt_refused');
        return;
      }
      if (openedAt && Date.now() - openedAt > 10_000) this.attempt = 0;
      const delay = Math.min(
        CONFIG.stt.reconnectMaxMs,
        CONFIG.stt.reconnectBaseMs * 2 ** this.attempt++,
      );
      this.h.onStatus(this.everOpened ? 'reconnecting' : 'connecting');
      this.retry = window.setTimeout(() => this.connect(), delay);
    };
  }

  private onMessage(raw: string): void {
    let m: Message;
    try {
      m = JSON.parse(raw) as Message;
    } catch {
      return;
    }
    if (m.type === 'UtteranceEnd') return this.h.onEndpoint();
    if (m.type !== 'Results') return;
    const alt = m.channel?.alternatives?.[0];
    const text = alt?.transcript?.trim() ?? '';
    const words = alt?.words ?? [];
    if (text && m.is_final)
      for (const s of toSegments(text, words, this.offsetMs)) this.h.onFinal(s);
    else if (text) {
      const plain = words.map((w) => ({ ...w, speaker: undefined }));
      const [s] = toSegments(text, plain, this.offsetMs);
      if (s) this.h.onInterim(s);
    }
    if (m.speech_final) this.h.onEndpoint();
  }

  private drop(): void {
    clearInterval(this.keepAlive);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}

/** A page cannot see why Deepgram refuses a connection, only that it does. */
export function checkDeepgramKey(key: string): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${endpoints.deepgram}/v1/listen?model=${CONFIG.stt.model}`, [
        'token',
        key,
      ]);
    } catch {
      // A key with characters that no key can have.
      return resolve(false);
    }
    const timer = setTimeout(() => finish(false), 8000);
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      ws.onopen = ws.onerror = ws.onclose = null;
      ws.close();
      resolve(ok);
    };
    ws.onopen = () => finish(true);
    ws.onerror = ws.onclose = () => finish(false);
  });
}
