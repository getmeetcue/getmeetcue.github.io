import { CONFIG } from '../../shared/config';
import type { SttSegment, SttWord } from '../stt/provider';

const E = CONFIG.echo;

const norm = (s: string) =>
  s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** 1 for equal strings, 0 for nothing in common. */
export function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  if (!longest) return 1;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, row[j]! + 1, next[j - 1]! + 1));
    }
    row = next;
  }
  return 1 - row[b.length]! / longest;
}

/**
 * How much `mine` sounds like something the other side said at the same time. The two streams are
 * cut into phrases differently, so it is compared with every run of their words that starts close.
 */
export function echoScore(mine: SttSegment, theirs: SttWord[]): number {
  const text = norm(mine.text);
  if (!text) return 0;
  const count = text.split(' ').length;
  // "Yes" in reply to "..., yes?" is not an echo. An echo of it would come at the same instant.
  const window = count < E.shortWords ? E.shortWindowMs : E.windowMs;
  let best = 0;
  theirs.forEach((w, i) => {
    if (Math.abs(w.tMs - mine.tMs) > window) return;
    for (const size of [count - 1, count, count + 1]) {
      if (size < 1 || i + size > theirs.length) continue;
      const run = norm(
        theirs
          .slice(i, i + size)
          .map((x) => x.text)
          .join(' '),
      );
      best = Math.max(best, similarity(text, run));
    }
  });
  return best;
}

export interface EchoOutput {
  interim(s: SttSegment): void;
  final(s: SttSegment): void;
  /** Forget interim text that was passed on. */
  drop(): void;
  endpoint(commitInterim?: boolean): void;
}

type Held = { segment: SttSegment; deadline: number } | { commit: boolean | undefined };

/**
 * Keeps the other side's voice, heard by the microphone from the speakers, from being transcribed as
 * the user's. While the other side is silent, everything passes at once; otherwise a phrase waits
 * briefly for their text to compare with.
 */
export class EchoFilter {
  private theirs: SttWord[] = [];
  private theirInterim: SttWord[] = [];
  private held: Held[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly out: EchoOutput,
    /** Whether the other side's audio carried sound within this time. */
    private readonly theyWereHeard: (fromMs: number, toMs: number) => boolean,
  ) {}

  theyInterim(s: SttSegment): void {
    this.theirInterim = s.words;
    this.pump();
  }

  theyFinal(s: SttSegment): void {
    this.theirInterim = [];
    this.theirs.push(...s.words);
    this.theirs = this.theirs.filter((w) => w.tMs > s.tMs - E.memoryMs);
    this.pump();
  }

  interim(s: SttSegment): void {
    if (this.held.length) return;
    // Not shown until it is clearly different from what they are saying.
    const clear = s.words.length >= E.shortWords && this.score(s) < E.threshold / 2;
    if (!this.suspect(s) || (clear && this.caughtUp(s))) this.out.interim(s);
  }

  final(s: SttSegment): void {
    this.held.push({ segment: s, deadline: Date.now() + E.holdMs });
    this.pump();
  }

  endpoint(commit?: boolean): void {
    this.held.push({ commit });
    this.pump();
  }

  /** Let go of everything that is not an echo. */
  flush(): void {
    this.pump(true);
  }

  private suspect(s: SttSegment): boolean {
    return this.theyWereHeard(s.tMs - E.tailMs, s.endMs);
  }

  private score(s: SttSegment): number {
    return echoScore(s, [...this.theirs, ...this.theirInterim]);
  }

  /** Their speech has been recognized up to the end of this phrase. */
  private caughtUp(s: SttSegment): boolean {
    const last = this.theirInterim.at(-1) ?? this.theirs.at(-1);
    return !!last && last.endMs >= s.endMs;
  }

  private pump(force = false): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (let h = this.held[0]; h; h = this.held[0]) {
      if ('commit' in h) {
        this.out.endpoint(h.commit);
      } else if (this.suspect(h.segment) && this.score(h.segment) >= E.threshold) {
        this.out.drop();
      } else {
        const wait = h.deadline - Date.now();
        if (!force && wait > 0 && this.suspect(h.segment) && !this.caughtUp(h.segment)) {
          this.timer = setTimeout(() => this.pump(), wait);
          return;
        }
        this.out.final(h.segment);
      }
      this.held.shift();
    }
  }
}

/** Remembers when a stream carried sound. */
export class SoundLog {
  private readonly loud: boolean[] = [];
  private bytes = 0;

  /** `baseMs`: the time of the first sound. */
  constructor(private readonly baseMs = 0) {}

  add(buffer: ArrayBuffer): void {
    const pcm = new Int16Array(buffer);
    let sum = 0;
    for (const v of pcm) sum += (v / 32768) ** 2;
    const loud = Math.sqrt(sum / Math.max(1, pcm.length)) > E.soundLevel;
    const slot = Math.floor(this.slotOf(this.bytes / (CONFIG.audio.sampleRate / 500)));
    this.loud[slot] = loud || !!this.loud[slot];
    this.bytes += buffer.byteLength;
  }

  heard(fromMs: number, toMs: number): boolean {
    const slot = (ms: number) => Math.max(0, Math.floor(this.slotOf(ms - this.baseMs)));
    return this.loud.slice(slot(fromMs), slot(toMs) + 1).includes(true);
  }

  private slotOf(ms: number): number {
    return ms / CONFIG.audio.chunkMs;
  }
}
