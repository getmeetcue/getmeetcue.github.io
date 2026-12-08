import { randomUUID } from 'node:crypto';
import { CONFIG } from '../../shared/config';
import type { SttWord } from '../stt/provider';
import type { VoiceEmbedder } from './embedder';
import { type Changes, mean, SpeakerTracker } from './tracker';

const C = CONFIG.speakers;
const BYTES_PER_MS = (CONFIG.audio.sampleRate * 2) / 1000;

/** The last minutes of a stream, addressed by time. */
export class AudioHistory {
  private chunks: Buffer[] = [];
  private start: number;
  private end: number;

  /** `baseMs`: the time of the first sound. */
  constructor(baseMs = 0) {
    this.start = this.end = Math.round(baseMs * (BYTES_PER_MS / 2)) * 2;
  }

  add(pcm: Buffer): void {
    this.chunks.push(pcm);
    this.end += pcm.length;
    while (this.end - this.start - this.chunks[0]!.length > C.audioMs * BYTES_PER_MS)
      this.start += this.chunks.shift()!.length;
  }

  slice(fromMs: number, toMs: number): Buffer {
    const at = (ms: number) => {
      const byte = Math.round(ms * (BYTES_PER_MS / 2)) * 2;
      return Math.max(this.start, Math.min(this.end, byte));
    };
    const [from, to] = [at(fromMs), at(toMs)];
    const parts: Buffer[] = [];
    let pos = this.start;
    for (const c of this.chunks) {
      if (pos < to && pos + c.length > from)
        parts.push(c.subarray(Math.max(0, from - pos), Math.min(c.length, to - pos)));
      pos += c.length;
    }
    return Buffer.concat(parts);
  }
}

/** Cuts a phrase into pieces long enough to tell a voice by. Returns the first word of each. */
export function cutPieces(words: SttWord[]): number[] {
  const starts = [0];
  words.forEach((w, i) => {
    if (w.tMs - words[starts.at(-1)!]!.tMs >= C.pieceMs) starts.push(i);
  });
  const last = starts.at(-1)!;
  if (starts.length > 1 && words.at(-1)!.endMs - words[last]!.tMs < C.pieceMs * 0.7) starts.pop();
  return starts;
}

export interface DiarizerHandlers {
  onChanges(changes: Changes): void;
  /** The words from `at` on are by someone else: make them an utterance with this id. */
  onSplit(id: string, at: number, words: SttWord[], newId: string): void;
  /** Voices are not available any more. */
  onFailure(): void;
}

/** Speakers of the other side. It only ever adds to the transcript after the fact. */
export class Diarizer {
  private readonly tracker = new SpeakerTracker();
  private audioHistory = new AudioHistory();
  private connection = 0;
  private busy: Promise<void> = Promise.resolve();
  private waiting = 0;
  private closed = false;

  constructor(
    private embedder: VoiceEmbedder | null,
    private readonly h: DiarizerHandlers,
  ) {
    if (embedder) embedder.onDeath = () => this.fail();
    else this.tracker.fastOnly = true;
  }

  /** Goes on after `close`, with the voices met so far. */
  reopen(embedder: VoiceEmbedder | null, baseMs: number): void {
    this.closed = false;
    this.audioHistory = new AudioHistory(baseMs);
    if (this.tracker.fastOnly || !embedder) {
      embedder?.close();
      this.tracker.fastOnly = true;
      return;
    }
    this.embedder = embedder;
    embedder.onDeath = () => this.fail();
  }

  audio(pcm: Buffer): void {
    if (this.embedder) this.audioHistory.add(pcm);
  }

  /** Speech recognition numbers the speakers anew on each connection. */
  connected(): void {
    // Without voices to tell, assume that the numbering has stayed the same.
    if (this.tracker.knowsVoices) this.connection++;
  }

  /** The best guess right now for a speaker as numbered by speech recognition. */
  resolve(label: number | null): number | null {
    return this.tracker.resolve(this.key(label));
  }

  phrase(id: string, words: SttWord[], label: number | null): void {
    const key = this.key(label);
    const first = words[0];
    const last = words.at(-1);
    if (!first || !last) return;
    const ms = last.endMs - first.tMs;
    if (!this.embedder || ms < C.minMs || this.waiting >= C.maxWaiting) {
      this.h.onChanges(this.tracker.addMute(id, ms, key));
      return;
    }
    // The first guess, to be improved on once the voice is known.
    this.h.onChanges(this.tracker.add(id, null, ms, key));
    // Cut now: the audio is not kept for long.
    const cuts = cutPieces(words).slice(0, C.maxPieces);
    const pieces = cuts.map((at, i) => {
      const next = cuts[i + 1];
      const end = next === undefined ? last.endMs : words[next]!.tMs;
      return this.audioHistory.slice(words[at]!.tMs, Math.min(end, words[at]!.tMs + C.pieceMs * 3));
    });
    const whole = this.audioHistory.slice(first.tMs, Math.min(last.endMs, first.tMs + C.wholeMs));
    this.waiting++;
    this.busy = this.busy
      .then(() => this.process(id, words, key, ms, cuts, [whole, ...pieces]))
      .catch(() => this.fail())
      .finally(() => this.waiting--);
  }

  manual(id: string, to: number | 'new', was: number | null): number {
    const { speaker, changes } = this.tracker.manual(id, to, was);
    this.h.onChanges(changes);
    return speaker;
  }

  name(speaker: number): void {
    this.tracker.name(speaker);
  }

  /** Finishes what is in progress, but not for long. */
  async close(): Promise<void> {
    await Promise.race([this.busy, new Promise((r) => setTimeout(r, 1500))]);
    this.closed = true;
    this.embedder?.close();
    this.embedder = null;
  }

  private async process(
    id: string,
    words: SttWord[],
    key: string | null,
    ms: number,
    cuts: number[],
    audio: Buffer[],
  ): Promise<void> {
    if (!this.embedder || audio[0]!.length < C.minMs * BYTES_PER_MS * 0.5) return;
    const several = audio.length > 2;
    const [whole, ...pieces] = await this.embedder.embed(several ? audio : audio.slice(0, 1));
    if (this.closed || !whole) return;
    const change = several ? this.tracker.findChange(pieces) : null;
    if (change === null) {
      this.h.onChanges(this.tracker.add(id, whole, ms, key));
      return;
    }
    const at = cuts[change]!;
    const boundary = words[at]!.tMs;
    const newId = randomUUID();
    this.h.onSplit(id, at, words, newId);
    const first = mean(pieces.slice(0, change));
    const second = mean(pieces.slice(change));
    // Speech recognition took them for one, so its label says nothing about either.
    this.h.onChanges(this.tracker.add(id, first, boundary - words[0]!.tMs, null));
    this.h.onChanges(this.tracker.add(newId, second, words.at(-1)!.endMs - boundary, null));
  }

  private fail(): void {
    if (this.closed || !this.embedder) return;
    this.embedder = null;
    this.h.onChanges(this.tracker.giveUpOnVoices());
    this.h.onFailure();
  }

  private key(label: number | null): string | null {
    if (label === null) return null;
    return `${this.connection}:${label}`;
  }
}
