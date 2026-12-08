import { randomUUID } from 'node:crypto';
import { CONFIG } from '../../shared/config';
import type {
  AppEvent,
  ChatItem,
  SelectionAction,
  SelectionFragment,
  Speaker,
  Utterance,
} from '../../shared/types';
import { AiError, type AiClient, type PromptBase } from '../ai/client';
import { type Turn, withPrefix } from '../ai/fileBlocks';
import { formatLines, surroundings } from '../ai/context';
import { selectionTask } from '../ai/selectionPrompts';
import type { SessionFiles } from './files';
import type { SessionStore } from '../storage/sessions';

export interface ChatDeps {
  store: SessionStore;
  ai: Pick<AiClient, 'stream'>;
  emit: (e: AppEvent) => void;
}

interface StreamOptions {
  /** The card appears only once this accepts its text. */
  visible?: (text: string) => boolean;
  signal?: AbortSignal;
}

/** The AI chat of one session, live or opened from the history. */
export class SessionChat {
  readonly items: ChatItem[] = [];

  constructor(
    private readonly d: ChatDeps,
    private readonly sessionId: string,
    private readonly base: PromptBase,
    private readonly files: Pick<SessionFiles, 'context'> | null = null,
  ) {}

  create(init: Pick<ChatItem, 'kind' | 'tMs'> & Partial<Omit<ChatItem, 'id'>>): ChatItem {
    return {
      id: randomUUID(),
      text: '',
      quote: null,
      fragments: null,
      status: 'streaming',
      ...init,
    };
  }

  put(item: ChatItem, save = true): void {
    const known = this.items.some((c) => c.id === item.id);
    if (!known) this.items.push(item);
    if (save || !known) this.d.store.upsertChat(this.sessionId, item);
    this.d.emit({ type: 'chat', sessionId: this.sessionId, item: { ...item } });
  }

  /** Returns an error that no card shows, if any. */
  async stream(item: ChatItem, turns: Turn[], o: StreamOptions = {}): Promise<unknown> {
    const { visible = () => true, signal } = o;
    const { hintWaitMs, questionWaitMs } = CONFIG.attachments;
    let saved = Date.now();
    try {
      const hint = item.kind === 'suggestion';
      const files = this.files ? await this.files.context(hint ? hintWaitMs : questionWaitMs) : [];
      await this.d.ai.stream(
        this.base,
        withPrefix(files, turns),
        (text) => {
          item.text = text;
          if (!visible(text)) return;
          const save = Date.now() - saved > 1000;
          if (save) saved = Date.now();
          this.put(item, save);
        },
        signal,
      );
      item.status = 'done';
      if (visible(item.text)) this.put(item);
      return null;
    } catch (e) {
      if (signal?.aborted) {
        // Stopped by the user: keep what has arrived.
        item.status = 'done';
        if (item.text && visible(item.text)) this.put(item);
        return null;
      }
      item.status = 'error';
      item.error = e instanceof AiError ? e.code : 'unknown';
      const onScreen = this.items.some((c) => c.id === item.id);
      if (onScreen) this.put(item);
      return onScreen ? null : e;
    }
  }

  /**
   * "Explain" or "Reply" on selected text. It starts at once, bypassing the queue of automatic
   * hints, and Stop does not abort it: the user asked for it.
   */
  async select(
    action: SelectionAction,
    fragments: SelectionFragment[],
    utterances: Utterance[],
    tMs: number,
    speakers: Speaker[] = [],
  ): Promise<void> {
    const item = this.create({
      kind: action,
      tMs,
      quote: fragments.map((f) => f.text).join('\n'),
      fragments,
    });
    this.put(item);
    const content = selectionTask(
      action,
      this.base.language,
      formatLines(surroundings(utterances, fragments), speakers),
      formatLines(fragments, speakers),
    );
    await this.stream(item, [{ role: 'user', content }]);
  }
}
