import { CONFIG } from '../../shared/config';
import type { AutoEndReason } from '../../shared/types';
import { quickVerdict } from '../ai/detector';
import { mayBeFarewell } from './farewell';

const C = CONFIG.autoEnd;

export interface AutoEndOptions {
  farewell: boolean;
  /** Null: never because of silence. */
  silenceMs: number | null;
}

export interface AutoEndHandlers {
  /** Asks the model whether the meeting is over, going by the latest part of the transcript. */
  isOver(): Promise<{ ended: boolean; confidence: number }>;
  onCountdown(reason: AutoEndReason, endsAt: number): void;
  onCancel(): void;
  onEnd(reason: AutoEndReason): void;
}

/**
 * Notices that a call is over and ends the session after a countdown. Ending one by mistake is worse
 * than recording a minute too many, so anything that speaks against it wins.
 */
export class AutoEnd {
  private readonly timer: NodeJS.Timeout;
  private lastSpeech = Date.now();
  /** When the current stretch without recognized speech began. */
  private silentSince = Date.now();
  /** Counts whatever is heard, to tell if an answer of the model is still to the point. */
  private heardCount = 0;
  /** A goodbye was said. `wordsSince`: how much has been said after it. */
  private farewell: { wordsSince: number } | null = null;
  private asking = false;
  private verdict: { at: number; over: boolean } | null = null;
  private failures = 0;
  private online = false;
  private countdown: { reason: AutoEndReason; endsAt: number } | null = null;
  private done = false;

  constructor(
    private readonly o: AutoEndOptions,
    private readonly h: AutoEndHandlers,
  ) {
    this.timer = setInterval(() => this.tick(), 250);
  }

  /** Recognized speech, on either side. */
  heard(text: string, final: boolean): void {
    if (!text.trim() || this.done) return;
    this.heardCount++;
    this.lastSpeech = Date.now();
    if (final) this.silentSince = Date.now();
    if (this.countdown) this.cancel();
    if (!final) return;
    if (mayBeFarewell(text)) {
      this.farewell = { wordsSince: 0 };
    } else if (this.farewell) {
      this.farewell.wordsSince += text.split(/\s+/).length;
      // "Bye" - "Oh, one more question?"
      if (quickVerdict(text) === 'likely' || this.farewell.wordsSince > C.wordsAfterFarewell)
        this.farewell = null;
    }
  }

  /** While speech recognition is not connected, hearing nothing means nothing. */
  setOnline(online: boolean): void {
    if (!online && this.countdown) this.cancel();
    if (online && !this.online) this.lastSpeech = this.silentSince = Date.now();
    this.online = online;
  }

  /** The user wants to go on. Only a new goodbye, or a whole new silence, will ask again. */
  keepGoing(): void {
    if (this.countdown) this.cancel();
  }

  endNow(): void {
    if (this.countdown) this.end(this.countdown.reason);
  }

  stop(): void {
    this.done = true;
    clearInterval(this.timer);
  }

  private tick(): void {
    const now = Date.now();
    if (this.countdown) {
      if (now >= this.countdown.endsAt) this.end(this.countdown.reason);
      return;
    }
    if (!this.online) return;
    const { silenceMs } = this.o;
    if (silenceMs !== null && now - this.silentSince >= silenceMs)
      return this.begin('auto_silence', C.silenceCountdownMs);
    if (!this.o.farewell || !this.farewell) return;
    const quiet = now - this.lastSpeech;
    const verdict = this.verdict?.at === this.heardCount ? this.verdict : null;
    if (verdict?.over && quiet >= C.quietAfterFarewellMs)
      return this.begin('auto_farewell', C.farewellCountdownMs);
    // Asked ahead of time, so that the answer is there when it is needed.
    const askAt = C.askAfterMs * (1 + this.failures);
    if (!verdict && !this.asking && quiet >= askAt && this.failures < 3) void this.ask();
  }

  private async ask(): Promise<void> {
    const at = this.heardCount;
    this.asking = true;
    try {
      const r = await this.h.isOver();
      this.failures = 0;
      this.verdict = { at, over: r.ended && r.confidence >= C.confidence };
    } catch {
      this.failures++;
    } finally {
      this.asking = false;
    }
  }

  private begin(reason: AutoEndReason, ms: number): void {
    this.countdown = { reason, endsAt: Date.now() + ms };
    this.h.onCountdown(reason, this.countdown.endsAt);
  }

  private cancel(): void {
    this.countdown = null;
    this.farewell = null;
    this.verdict = null;
    this.failures = 0;
    this.silentSince = Date.now();
    this.h.onCancel();
  }

  private end(reason: AutoEndReason): void {
    this.stop();
    this.countdown = null;
    this.h.onEnd(reason);
  }
}
