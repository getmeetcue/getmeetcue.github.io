import WebSocket from 'ws';
import { CONFIG } from '../../shared/config';
import type { ErrorCode } from '../../shared/types';
import { log } from '../logger';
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
  start?: number;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: { alternatives?: { transcript?: string; words?: Word[] }[] };
}

export function deepgramBase(): { http: string; ws: string } {
  const http = process.env.MEETCUE_DEEPGRAM_URL ?? 'https://api.deepgram.com';
  return { http, ws: http.replace(/^http/, 'ws') };
}

export function backoffMs(attempt: number): number {
  return Math.min(CONFIG.stt.reconnectMaxMs, CONFIG.stt.reconnectBaseMs * 2 ** attempt);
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

export class DeepgramProvider implements TranscriptionProvider {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private everConnected = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private keepAlive: NodeJS.Timeout | null = null;
  /** Audio waiting for a connection. */
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** All audio received so far, including any dropped. */
  private capturedBytes = 0;
  /** Where the current connection's t=0 sits in the captured audio. */
  private offsetMs = 0;

  constructor(
    private readonly opts: SttOptions,
    private readonly h: SttHandlers,
  ) {}

  start(): void {
    this.connect();
  }

  sendAudio(pcm: Buffer): void {
    if (this.stopped) return;
    this.capturedBytes += pcm.length;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(pcm);
      return;
    }
    this.pending.push(pcm);
    this.pendingBytes += pcm.length;
    while (this.pendingBytes > CONFIG.stt.maxBufferMs * BYTES_PER_MS)
      this.pendingBytes -= this.pending.shift()!.length;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const ws = this.ws;
    if (ws?.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        ws.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      });
    }
    this.dropSocket();
    this.h.onStatus('closed');
  }

  private connect(): void {
    this.h.onStatus(this.everConnected || this.attempt ? 'reconnecting' : 'connecting');
    const q = new URLSearchParams({
      model: CONFIG.stt.model,
      language: this.opts.language,
      encoding: 'linear16',
      sample_rate: String(CONFIG.audio.sampleRate),
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      endpointing: String(CONFIG.stt.endpointingMs),
      utterance_end_ms: String(CONFIG.stt.utteranceEndMs),
    });
    if (this.opts.diarize) q.set('diarize_model', 'latest');
    const ws = new WebSocket(`${deepgramBase().ws}/v1/listen?${q}`, {
      headers: { Authorization: `Token ${this.opts.apiKey}` },
      handshakeTimeout: 8000,
    });
    this.ws = ws;
    let fatal: ErrorCode | null = null;
    let openedAt = 0;

    ws.on('open', () => {
      if (this.stopped) return ws.close();
      openedAt = Date.now();
      this.everConnected = true;
      this.offsetMs = (this.capturedBytes - this.pendingBytes) / BYTES_PER_MS;
      for (const b of this.pending) ws.send(b);
      this.pending = [];
      this.pendingBytes = 0;
      this.keepAlive = setInterval(
        () => ws.send(JSON.stringify({ type: 'KeepAlive' })),
        CONFIG.stt.keepAliveMs,
      );
      log('stt_open');
      this.h.onStatus('connected');
    });
    ws.on('unexpected-response', (_req, res) => {
      log('stt_http', { status: res.statusCode });
      if (res.statusCode === 401 || res.statusCode === 403) fatal = 'invalid_key';
      else if (res.statusCode === 402) fatal = 'billing';
      else if (res.statusCode === 400) fatal = 'unknown';
      res.resume();
      ws.terminate();
    });
    ws.on('message', (data) => this.onMessage(String(data)));
    ws.on('error', () => undefined); // 'close' always follows
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.dropSocket();
      log('stt_close', { code });
      if (this.stopped) return;
      // Whatever was mid-phrase will not be continued by the next connection.
      this.h.onEndpoint(true);
      if (fatal) {
        this.stopped = true;
        this.h.onStatus('failed', fatal);
        return;
      }
      // Only a connection that lasted resets the backoff, so accept-then-drop loops still slow down.
      if (openedAt && Date.now() - openedAt > 10_000) this.attempt = 0;
      this.h.onStatus('reconnecting', 'network');
      this.retryTimer = setTimeout(() => this.connect(), backoffMs(this.attempt++));
    });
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
      // Speakers are not settled yet.
      const plain = words.map((w) => ({ ...w, speaker: undefined }));
      const [s] = toSegments(text, plain, this.offsetMs);
      if (s) this.h.onInterim(s);
    }
    if (m.speech_final) this.h.onEndpoint();
  }

  private dropSocket(): void {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    const ws = this.ws;
    this.ws = null;
    ws?.terminate();
  }
}
