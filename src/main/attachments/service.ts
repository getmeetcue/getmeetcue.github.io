import { nativeImage, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { IMAGE_TYPES, kindOf } from '../../shared/attachments';
import { CONFIG } from '../../shared/config';
import type {
  AddFile,
  Attachment,
  AttachmentError,
  AttachmentPreview,
  AttachmentResult,
} from '../../shared/types';
import { log } from '../logger';
import type { SessionStore } from '../storage/sessions';
import type { Extracted } from './extract';

const C = CONFIG.attachments;

type Outcome = { ok: true; value: Extracted } | { ok: false; error: AttachmentError };

/** Files that the user attaches. Those of the preparation screen have no session yet. */
export class AttachmentService {
  constructor(
    private readonly store: SessionStore,
    private readonly userData: string,
    private readonly workerScript: string,
    private readonly changed: (sessionId: string | null) => void,
  ) {}

  async add(
    sessionId: string | null,
    file: AddFile,
    inContext: boolean,
  ): Promise<AttachmentResult> {
    const name = basename(file.name).slice(-120);
    const type = kindOf(name);
    const fail = (error: AttachmentError): AttachmentResult => ({ ok: false, error });
    if (!type) return fail('unsupported');
    if (file.data.byteLength > C.maxBytes) return fail('too_big');
    if (this.store.attachments(sessionId).length >= C.maxCount) return fail('too_many');
    if (sessionId && !this.store.meta(sessionId)) return fail('unreadable');

    let text: string | null = null;
    let tokens: number;
    if (type.kind === 'image') {
      const { image } = file;
      if (!image || !IMAGE_TYPES.includes(image.mime)) return fail('unreadable');
      tokens = Math.ceil(image.width / 28) * Math.ceil(image.height / 28);
    } else {
      const r = await this.extract(type.ext, new Uint8Array(file.data));
      if (!r.ok) return fail(r.error);
      ({ text, tokens } = r.value);
    }

    const id = randomUUID();
    const dir = this.dir(sessionId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${id.slice(0, 8)}-${name.replace(/[^\p{L}\p{N}._ -]/gu, '_')}`);
    await writeFile(path, Buffer.from(file.data));
    let aiPath = path;
    if (file.image) {
      aiPath = join(dir, `${id}.ai`);
      await writeFile(aiPath, Buffer.from(file.image.data));
    }
    this.store.addAttachment({
      id,
      sessionId,
      chatId: null,
      name,
      kind: type.kind,
      mime: file.image?.mime ?? type.mime,
      size: file.data.byteLength,
      tokens,
      path,
      aiPath,
      text,
      thumb: file.image?.thumb ?? null,
      inContext,
      mode: 'full',
      digest: null,
    });
    log('attachment_added', { kind: type.kind, size: file.data.byteLength, tokens });
    this.changed(sessionId);
    return { ok: true, value: this.store.attachment(id)! };
  }

  /** What was attached on the preparation screen goes with the session. */
  async moveDraftsTo(sessionId: string): Promise<void> {
    const drafts = this.store.attachments(null);
    if (!drafts.length) return;
    const dir = this.dir(sessionId);
    await mkdir(dir, { recursive: true });
    for (const a of drafts) {
      const to = (p: string) => join(dir, basename(p));
      await rename(a.path, to(a.path));
      if (a.aiPath !== a.path) await rename(a.aiPath, to(a.aiPath));
      this.store.moveAttachment(a.id, sessionId, to(a.path), to(a.aiPath));
    }
    this.changed(null);
    this.changed(sessionId);
  }

  async remove(id: string): Promise<void> {
    const a = this.store.attachment(id);
    if (!a) return;
    this.store.removeAttachment(id);
    await rm(a.path, { force: true });
    await rm(a.aiPath, { force: true });
    this.changed(a.sessionId);
  }

  /** Files chosen in the chat but never sent. */
  async dropUnsent(sessionId: string): Promise<void> {
    for (const a of this.store.attachments(sessionId))
      if (!a.inContext && !a.chatId) await this.remove(a.id);
  }

  async deleteSession(sessionId: string): Promise<void> {
    await rm(join(this.userData, 'sessions', sessionId), { recursive: true, force: true });
  }

  async preview(id: string): Promise<AttachmentPreview> {
    const a = this.store.attachment(id);
    if (!a) return { kind: 'none' };
    if (a.kind === 'text') return { kind: 'text', text: a.text ?? '' };
    try {
      if (a.kind === 'image') {
        const data = await readFile(a.aiPath);
        return { kind: 'image', url: `data:${a.mime};base64,${data.toString('base64')}` };
      }
      const page = await nativeImage.createThumbnailFromPath(a.path, { width: 800, height: 1000 });
      return page.isEmpty() ? { kind: 'none' } : { kind: 'image', url: page.toDataURL() };
    } catch {
      return { kind: 'none' };
    }
  }

  async open(id: string): Promise<void> {
    const a = this.store.attachment(id);
    if (a) await shell.openPath(a.path);
  }

  list(sessionId: string | null): Attachment[] {
    return this.store.attachments(sessionId).map(publicView);
  }

  private dir(sessionId: string | null): string {
    return sessionId
      ? join(this.userData, 'sessions', sessionId, 'attachments')
      : join(this.userData, 'drafts', 'attachments');
  }

  /** In a thread of its own: audio flows through this one. */
  private extract(ext: string, data: Uint8Array): Promise<Outcome> {
    return new Promise((resolve) => {
      const worker = new Worker(this.workerScript, { workerData: { ext, data } });
      const done = (r: Outcome) => {
        clearTimeout(timer);
        resolve(r);
        void worker.terminate();
      };
      const timer = setTimeout(() => done({ ok: false, error: 'unreadable' }), 60_000);
      worker.once('message', done);
      worker.once('error', () => done({ ok: false, error: 'unreadable' }));
    });
  }
}

/** Without the parts that can be large or that are of no use on screen. */
export function publicView(a: Attachment): Attachment {
  const { id, sessionId, chatId, name, kind, size, tokens, thumb, inContext, mode } = a;
  return { id, sessionId, chatId, name, kind, size, tokens, thumb, inContext, mode };
}
