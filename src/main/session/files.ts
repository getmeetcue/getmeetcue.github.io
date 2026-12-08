import { readFile } from 'node:fs/promises';
import { CONFIG } from '../../shared/config';
import type { Language } from '../../shared/types';
import type { AiClient } from '../ai/client';
import { type Block, contextBlocks, fileBlocks, type FileSource } from '../ai/fileBlocks';
import { log } from '../logger';
import type { SessionStore, StoredAttachment } from '../storage/sessions';

const C = CONFIG.attachments;

export interface FilesDeps {
  store: SessionStore;
  ai: Pick<AiClient, 'uploadFile' | 'deleteFile' | 'digest'>;
  /** Upload once and refer to it, or send along with each request. */
  upload: boolean;
  /** A file cannot be given to Claude. */
  onProblem?: () => void;
}

/** The files of one session, the way Claude gets them. */
export class SessionFiles {
  private readonly sources = new Map<string, Promise<FileSource | null>>();
  private readonly ready = new Map<string, FileSource | null>();
  private readonly digesting = new Set<string>();
  private uploaded: string[] = [];

  constructor(
    private readonly d: FilesDeps,
    private readonly sessionId: string,
    private readonly language: Language,
  ) {}

  /** Files for every request. Those that are not ready within `waitMs` are left out for now. */
  async context(waitMs: number): Promise<Block[]> {
    const files = this.inContext();
    const all = Promise.all(files.map((f) => this.source(f)));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
    clearTimeout(timer);
    return contextBlocks(
      files
        .filter((f) => this.ready.has(f.id))
        .map((file) => ({ file, source: this.ready.get(file.id)! })),
    );
  }

  /** For a typed question: files only for it, and those that otherwise go as a digest, in full. */
  async forQuestion(ids: string[]): Promise<Block[]> {
    const files = this.d.store
      .attachments(this.sessionId)
      .filter((f) => (f.inContext ? f.mode === 'digest' && f.digest : ids.includes(f.id)));
    const sources = await Promise.all(files.map((f) => this.source(f)));
    return files.flatMap((f, i) => fileBlocks(f, sources[i]!));
  }

  /** Makes the digests that are asked for and not there yet. Resolves once there is something new. */
  async makeDigests(): Promise<boolean> {
    const todo = this.inContext().filter(
      (f) => f.mode === 'digest' && !f.digest && !this.digesting.has(f.id),
    );
    const done = await Promise.all(
      todo.map(async (f) => {
        this.digesting.add(f.id);
        try {
          const text = await this.d.ai.digest(fileBlocks(f, await this.source(f)), this.language);
          this.d.store.updateAttachment(f.id, { digest: text });
          return true;
        } catch {
          // The whole file is used instead.
          log('digest_failed');
          return false;
        } finally {
          this.digesting.delete(f.id);
        }
      }),
    );
    return done.includes(true);
  }

  /** Removes what was uploaded. Anything missed expires by itself. */
  async cleanUp(): Promise<void> {
    const ids = this.uploaded;
    this.uploaded = [];
    this.sources.clear();
    this.ready.clear();
    await Promise.allSettled(ids.map((id) => this.d.ai.deleteFile(id)));
  }

  private inContext(): StoredAttachment[] {
    return this.d.store.attachments(this.sessionId).filter((f) => f.inContext);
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
    const data = await readFile(f.aiPath);
    if (this.d.upload)
      try {
        const id = await this.d.ai.uploadFile(f.name, f.mime, data);
        this.uploaded.push(id);
        return { type: 'file', file_id: id };
      } catch {
        log('attachment_upload_failed', { kind: f.kind });
      }
    if (data.length > C.maxInlineBytes) throw new Error('too large to send along');
    return { type: 'base64', media_type: f.mime, data: data.toString('base64') };
  }
}
