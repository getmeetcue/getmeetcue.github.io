import { IMAGE_TYPES, kindOf } from '../../shared/attachments';
import { CONFIG } from '../../shared/config';
import type {
  AddFile,
  Attachment,
  AttachmentError,
  AttachmentPreview,
  AttachmentResult,
} from '../../shared/types';
import { download } from '../download';
import { log } from '../logger';
import type { SessionStore } from '../storage/sessions';
import type { Extracted } from './extract';

const C = CONFIG.attachments;

type Outcome = { ok: true; value: Extracted } | { ok: false; error: AttachmentError };

/** Files that the user attaches. Those of the preparation screen have no session yet. */
export class AttachmentService {
  constructor(
    private readonly store: SessionStore,
    private readonly changed: (sessionId: string | null) => void,
  ) {}

  async add(
    sessionId: string | null,
    file: AddFile,
    inContext: boolean,
  ): Promise<AttachmentResult> {
    const name = file.name.replace(/^.*[\\/]/, '').slice(-120);
    const type = kindOf(name);
    const fail = (error: AttachmentError): AttachmentResult => ({ ok: false, error });
    if (!type) return fail('unsupported');
    if (file.data.byteLength > C.maxBytes) return fail('too_big');
    if (this.store.attachments(sessionId).length >= C.maxCount) return fail('too_many');

    let text: string | null = null;
    let tokens: number;
    if (type.kind === 'image') {
      const { image } = file;
      if (!image || !IMAGE_TYPES.includes(image.mime)) return fail('unreadable');
      tokens = Math.ceil(image.width / 28) * Math.ceil(image.height / 28);
    } else {
      const r = await extractInWorker(type.ext, file.data);
      if (!r.ok) return fail(r.error);
      ({ text, tokens } = r.value);
    }
    const id = crypto.randomUUID();
    const mime = file.image?.mime ?? type.mime;
    const original = new Blob([file.data], { type: type.mime });
    const ai = file.image ? new Blob([file.image.data], { type: mime }) : original;
    try {
      await this.store.addAttachment(
        {
          id,
          sessionId,
          chatId: null,
          name,
          kind: type.kind,
          mime,
          size: original.size,
          aiSize: ai.size,
          tokens,
          text,
          thumb: file.image?.thumb ?? null,
          inContext,
          mode: 'full',
          digest: null,
        },
        { original, ai },
      );
    } catch {
      return fail('no_space');
    }
    log('attachment_added', { kind: type.kind, size: original.size, tokens });
    this.changed(sessionId);
    return { ok: true, value: this.store.attachment(id)! };
  }

  /** What was attached on the preparation screen goes with the session. */
  moveDraftsTo(sessionId: string): void {
    const drafts = this.store.attachments(null);
    for (const a of drafts) this.store.updateAttachment(a.id, { sessionId });
    if (!drafts.length) return;
    this.changed(null);
    this.changed(sessionId);
  }

  remove(id: string): void {
    const a = this.store.attachment(id);
    if (!a) return;
    this.store.removeAttachment(id);
    this.changed(a.sessionId);
  }

  /** Files chosen in the chat but never sent. */
  dropUnsent(sessionId: string): void {
    for (const a of this.store.attachments(sessionId))
      if (!a.inContext && !a.chatId) this.remove(a.id);
  }

  async preview(id: string): Promise<AttachmentPreview> {
    const a = this.store.attachment(id);
    if (!a) return { kind: 'none' };
    if (a.kind === 'text') return { kind: 'text', text: a.text ?? '' };
    const blobs = await this.store.blobs(id);
    if (!blobs) return { kind: 'none' };
    return { kind: a.kind, url: URL.createObjectURL(a.kind === 'pdf' ? blobs.original : blobs.ai) };
  }

  /** Saved, not opened: a file must never run as a part of this site. */
  async open(id: string): Promise<void> {
    const a = this.store.attachment(id);
    const blobs = a && (await this.store.blobs(id));
    if (blobs) download(blobs.original, a.name);
  }

  list(sessionId: string | null): Attachment[] {
    return this.store.attachments(sessionId).map(publicView);
  }
}

/** Off the main thread: the transcript must not stutter. */
function extractInWorker(ext: string, data: ArrayBuffer): Promise<Outcome> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const done = (r: Outcome) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, error: 'unreadable' }), 60_000);
    worker.onmessage = (e: MessageEvent<Outcome>) => done(e.data);
    worker.onerror = () => done({ ok: false, error: 'unreadable' });
    worker.postMessage({ ext, data: new Uint8Array(data) });
  });
}

/** Without the parts that can be large or that are of no use on screen. */
export function publicView(a: Attachment): Attachment {
  const { id, sessionId, chatId, name, kind, size, tokens, thumb, inContext, mode } = a;
  return { id, sessionId, chatId, name, kind, size, tokens, thumb, inContext, mode };
}
