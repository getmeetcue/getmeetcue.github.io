import { CONFIG } from '../../shared/config';
import type { Language } from '../../shared/types';
import type { AiClient } from '../ai/client';
import { type Block, contextBlocks, fileBlocks, type FileSource } from '../ai/fileBlocks';
import { log } from '../logger';
import type { SessionStore, StoredAttachment } from '../storage/sessions';
import { toBase64 } from '../storage/transfer';

const C = CONFIG.attachments;

export interface FilesDeps {
  store: SessionStore;
  ai: Pick<AiClient, 'digest'>;
  /** A file cannot be given to Claude. */
  onProblem?: () => void;
}

/**
 * The files of one session, the way Claude gets them: along with each request, since its file store
 * cannot be reached from a browser. So hints only carry so much; what is over goes as a digest.
 */
export class SessionFiles {
  private readonly sources = new Map<string, Promise<FileSource | null>>();
  private readonly ready = new Map<string, FileSource | null>();
  private readonly digesting = new Set<string>();

  constructor(
    private readonly d: FilesDeps,
    private readonly sessionId: string,
    private readonly language: Language,
  ) {}

  /** Files for every request. Those that are not ready within `waitMs` are left out for now. */
  async context(waitMs: number): Promise<Block[]> {
    const files = this.inContext().filter((f) => !f.heavy || f.file.digest);
    const all = Promise.all(files.map((f) => this.source(f.file)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
    clearTimeout(timer);
    return contextBlocks(
      files
        .filter((f) => this.ready.has(f.file.id))
        .map(({ file, heavy }) => ({
          file: heavy ? { ...file, mode: 'digest' as const } : file,
          source: this.ready.get(file.id)!,
        })),
    );
  }

  /** For a typed question: files only for it, and those that otherwise go as a digest, in full. */
  async forQuestion(ids: string[]): Promise<Block[]> {
    const context = this.inContext();
    const files = this.d.store.attachments(this.sessionId).filter((f) => {
      if (!f.inContext) return ids.includes(f.id);
      const heavy = context.find((x) => x.file.id === f.id)!.heavy;
      return heavy || (f.mode === 'digest' && f.digest);
    });
    const sources = await Promise.all(files.map((f) => this.source(f)));
    return files.flatMap((f, i) => fileBlocks(f, sources[i]!));
  }

  /** Makes the digests that are needed and not there yet. Resolves once there is something new. */
  async makeDigests(): Promise<boolean> {
    const todo = this.inContext().filter(
      ({ file, heavy }) =>
        (heavy || file.mode === 'digest') && !file.digest && !this.digesting.has(file.id),
    );
    const done = await Promise.all(
      todo.map(async ({ file }) => {
        this.digesting.add(file.id);
        try {
          const blocks = fileBlocks(file, await this.source(file));
          const text = await this.d.ai.digest(blocks, this.language);
          this.d.store.updateAttachment(file.id, { digest: text });
          return true;
        } catch {
          log('digest_failed');
          return false;
        } finally {
          this.digesting.delete(file.id);
        }
      }),
    );
    return done.includes(true);
  }

  /** Lets go of the copies in memory. */
  cleanUp(): void {
    this.sources.clear();
    this.ready.clear();
  }

  /** In the order they were added. `heavy`: too much to send with every hint. */
  private inContext(): { file: StoredAttachment; heavy: boolean }[] {
    let total = 0;
    return this.d.store
      .attachments(this.sessionId)
      .filter((f) => f.inContext)
      .map((file) => {
        if (file.kind === 'text' || file.mode === 'digest') return { file, heavy: false };
        const heavy = total + file.aiSize > C.maxInlineBytes;
        if (!heavy) total += file.aiSize;
        return { file, heavy };
      });
  }

  private source(f: StoredAttachment): Promise<FileSource | null> {
    let s = this.sources.get(f.id);
    if (!s) {
      s = this.load(f).catch(() => {
        log('attachment_load_failed', { kind: f.kind });
        this.d.onProblem?.();
        return null;
      });
      this.sources.set(f.id, s);
      void s.then((x) => this.ready.set(f.id, x));
    }
    return s;
  }

  private async load(f: StoredAttachment): Promise<FileSource | null> {
    if (f.kind === 'text') return null;
    const blobs = await this.d.store.blobs(f.id);
    if (!blobs) throw new Error('missing');
    return { type: 'base64', media_type: f.mime, data: await toBase64(blobs.ai) };
  }
}
