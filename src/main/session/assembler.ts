import { randomUUID } from 'node:crypto';
import type { LiveUtterance, Source, Utterance } from '../../shared/types';
import type { SttSegment, SttWord } from '../stt/provider';

export interface Details {
  words: SttWord[];
  /** The speaker as numbered by speech recognition. */
  label: number | null;
}

export interface AssemblerHandlers {
  onUpdate(u: LiveUtterance): void;
  /** Text was finalized: persist it. */
  onCommit(u: Utterance): void;
  /** The phrase is over. */
  onEnd(u: Utterance, details: Details): void;
  onRemove(id: string): void;
}

/** Turns the STT segments of one stream into utterances. */
export class UtteranceAssembler {
  private open: LiveUtterance | null = null;
  private details: Details = { words: [], label: null };

  constructor(
    private readonly source: Source,
    private readonly h: AssemblerHandlers,
    /** Who that number is likely to be. */
    private readonly speakerOf: (label: number | null) => number | null = (label) => label,
  ) {}

  interim(s: SttSegment): void {
    const u = this.ensureOpen(s);
    u.interim = s.text;
    this.h.onUpdate({ ...u });
  }

  final(s: SttSegment): void {
    const { label } = this.details;
    if (this.open?.text && s.speaker !== null && label !== null && label !== s.speaker) this.end();
    const u = this.ensureOpen(s);
    this.details.label ??= s.speaker;
    this.details.words.push(...s.words);
    u.speaker = this.speakerOf(this.details.label);
    u.text = u.text ? `${u.text} ${s.text}` : s.text;
    u.interim = '';
    this.h.onUpdate({ ...u });
    this.h.onCommit(this.plain(u));
  }

  /** The interim text turned out not to be speech of this source. */
  drop(): void {
    const u = this.open;
    if (!u?.interim) return;
    u.interim = '';
    if (u.text) return this.h.onUpdate({ ...u });
    this.open = null;
    this.h.onRemove(u.id);
  }

  end(commitInterim = false): void {
    const u = this.open;
    if (!u) return;
    if (commitInterim && u.interim) {
      u.text = u.text ? `${u.text} ${u.interim}` : u.interim;
      this.h.onCommit(this.plain(u));
    }
    // Interim text of a phrase that has no final part yet: it is still being recognized.
    if (!u.text && !commitInterim) return;
    this.open = null;
    u.interim = '';
    if (!u.text) return this.h.onRemove(u.id);
    this.h.onUpdate({ ...u });
    this.h.onEnd(this.plain(u), this.details);
  }

  private ensureOpen(s: SttSegment): LiveUtterance {
    if (!this.open) {
      this.details = { words: [], label: null };
      this.open = {
        id: randomUUID(),
        source: this.source,
        speaker: null,
        tMs: Math.max(0, s.tMs),
        text: '',
        interim: '',
      };
    }
    return this.open;
  }

  private plain({ id, source, speaker, tMs, text }: LiveUtterance): Utterance {
    return { id, source, speaker, tMs, text };
  }
}
