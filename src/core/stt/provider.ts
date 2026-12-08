import type { ErrorCode, Language, SttStatus } from '../../shared/types';

export interface SttWord {
  text: string;
  tMs: number;
  endMs: number;
}

export interface SttSegment {
  text: string;
  speaker: number | null;
  /** Position in the captured audio, in ms. */
  tMs: number;
  endMs: number;
  words: SttWord[];
}

export interface SttHandlers {
  /** Not-yet-final text following the last final segment. */
  onInterim(segment: SttSegment): void;
  onFinal(segment: SttSegment): void;
  /**
   * The speaker paused: the phrase is complete. With `commitInterim`, the connection was lost and
   * interim text will never be finalized, so keep it as is.
   */
  onEndpoint(commitInterim?: boolean): void;
  onStatus(status: SttStatus, error?: ErrorCode): void;
}

export interface SttOptions {
  apiKey: string;
  language: Language;
  diarize: boolean;
}

/** One live stream of PCM16 mono 16 kHz audio. Implement this to add another STT vendor. */
export interface TranscriptionProvider {
  start(): void;
  sendAudio(pcm: ArrayBuffer): void;
  /** Flush what is buffered and close. */
  stop(): Promise<void>;
}

export type TranscriptionProviderFactory = (
  options: SttOptions,
  handlers: SttHandlers,
) => TranscriptionProvider;
