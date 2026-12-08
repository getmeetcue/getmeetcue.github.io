import {
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from 'react';
import { ACCEPT, kindOf } from '../../shared/attachments';
import { CONFIG } from '../../shared/config';
import type { AddFile, Attachment, AttachmentError, AttachmentPreview } from '../../shared/types';
import { t } from '../i18n';
import { Button, Dialog, Icon, IconButton } from './ui';

const C = CONFIG.attachments;

// ---- Preparing files

async function prepareImage(file: File): Promise<AddFile['image']> {
  const bitmap = await createImageBitmap(file);
  const draw = (side: number) => {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const size = (n: number) => Math.max(1, Math.round(n * scale));
    const canvas = new OffscreenCanvas(size(bitmap.width), size(bitmap.height));
    const ctx = canvas.getContext('2d')!;
    // Transparent areas would turn black in a JPEG.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  const canvas = draw(C.imageSide);
  // Text in screenshots stays crisp in a PNG; photos would be huge.
  let blob = await canvas.convertToBlob({ type: 'image/png' });
  if (blob.size > 1_500_000)
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  const small = await draw(96).convertToBlob({ type: 'image/webp', quality: 0.8 });
  const thumb = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(small);
  });
  const { width, height } = canvas;
  bitmap.close();
  return { mime: blob.type, data: await blob.arrayBuffer(), width, height, thumb };
}

export interface FileProblem {
  name: string;
  error: AttachmentError;
}

async function prepare(file: File): Promise<AddFile | FileProblem> {
  const problem = (error: AttachmentError) => ({ name: file.name, error });
  const type = kindOf(file.name);
  if (!type) return problem('unsupported');
  if (file.size > C.maxBytes) return problem('too_big');
  try {
    const data = await file.arrayBuffer();
    if (type.kind !== 'image') return { name: file.name, data };
    return { name: file.name, data, image: await prepareImage(file) };
  } catch {
    return problem('unreadable');
  }
}

/** Takes in files one after another, so that they keep their order. */
export function useIntake(
  sessionId: string | null,
  inContext: boolean,
  onAdded: (a: Attachment) => void = () => undefined,
) {
  const [busy, setBusy] = useState(0);
  const [problems, setProblems] = useState<FileProblem[]>([]);
  const add = async (files: File[]) => {
    if (!files.length) return;
    setProblems([]);
    setBusy((n) => n + 1);
    for (const file of files) {
      const ready = await prepare(file);
      const r =
        'error' in ready
          ? { ok: false as const, error: ready.error }
          : await window.api
              .addAttachment(sessionId, ready, inContext)
              .catch(() => ({ ok: false as const, error: 'unreadable' as const }));
      if (r.ok) onAdded(r.value);
      else setProblems((p) => [...p, { name: file.name, error: r.error }]);
    }
    setBusy((n) => n - 1);
  };
  return {
    add: (files: File[]) => void add(files),
    busy: busy > 0,
    problems,
    dismiss: () => setProblems([]),
  };
}
export type Intake = ReturnType<typeof useIntake>;

/** Files on the clipboard, unless they only accompany copied text. */
function pastedFiles(e: ClipboardEvent): File[] {
  const { clipboardData: data } = e;
  const files = [...data.files];
  const text = data.getData('text/plain').trim();
  // Word and Excel put a picture of the text next to the text; a copied file has its name there.
  if (text && !files.some((f) => text.includes(f.name))) return [];
  const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '-');
  return files.map((f) =>
    f.name === 'image.png' ? new File([f], `${t('screenshot')} ${time}.png`, { type: f.type }) : f,
  );
}

export const pasteInto = (intake: Intake) => (e: ClipboardEvent) => {
  const files = pastedFiles(e);
  if (!files.length) return;
  e.preventDefault();
  intake.add(files);
};

export function pickFiles(intake: Intake): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = ACCEPT;
  input.onchange = () => intake.add([...(input.files ?? [])]);
  input.click();
}

/** Accepts files dropped anywhere on it. */
export function DropZone(p: { intake: Intake | null; className: string; children: ReactNode }) {
  const { intake } = p;
  const [over, setOver] = useState(false);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  if (!intake) return <div className={p.className}>{p.children}</div>;
  return (
    <div
      className={`relative ${p.className}`}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        intake.add([...e.dataTransfer.files]);
      }}
    >
      {p.children}
      {over && (
        <div className="pointer-events-none absolute inset-1 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent-soft/90 font-semibold">
          {t('dropHere')}
        </div>
      )}
    </div>
  );
}

// ---- Showing files

/** The files of a session, or of the preparation screen. */
export function useAttachments(sessionId: string | null): Attachment[] {
  const [items, setItems] = useState<Attachment[]>([]);
  const load = useCallback(
    () => void window.api.listAttachments(sessionId).then(setItems),
    [sessionId],
  );
  useEffect(load, [load]);
  useEffect(
    () =>
      window.api.onEvent((e) => {
        if (e.type === 'attachments' && e.sessionId === sessionId) load();
      }),
    [sessionId, load],
  );
  return items;
}

export function fileSize(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb >= 1 ? `${mb.toFixed(1)} ${t('mb')}` : `${Math.ceil(bytes / 1024)} ${t('kb')}`;
}

function Badge({ a }: { a: Attachment }) {
  if (a.thumb) return <img src={a.thumb} alt="" className="size-7 shrink-0 rounded object-cover" />;
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded bg-line text-[9px] font-bold uppercase">
      {a.name.split('.').pop()?.slice(0, 4)}
    </span>
  );
}

export function Chip(p: { a: Attachment; children?: ReactNode; onRemove?: () => void }) {
  const { a } = p;
  const [preview, setPreview] = useState(false);
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-lg border border-line bg-panel py-0.5 pr-1 pl-0.5 text-sm text-text">
      <button
        type="button"
        title={t('preview')}
        onClick={() => setPreview(true)}
        className="flex min-w-0 items-center gap-2 rounded px-1 text-left hover:underline"
      >
        <Badge a={a} />
        <span className="max-w-44 truncate">{a.name}</span>
        <span className="shrink-0 text-xs text-muted">
          {a.inContext && a.mode === 'digest' ? t('digest') : fileSize(a.size)}
        </span>
      </button>
      {p.children}
      {p.onRemove && (
        <button
          type="button"
          aria-label={`${t('remove')}: ${a.name}`}
          onClick={p.onRemove}
          className="rounded p-1 text-muted hover:text-text"
        >
          <Icon name="close" size={14} />
        </button>
      )}
      {preview && <Preview a={a} onClose={() => setPreview(false)} />}
    </span>
  );
}

const PREVIEW_CHARS = 50_000;

function Preview({ a, onClose }: { a: Attachment; onClose: () => void }) {
  const [content, setContent] = useState<AttachmentPreview | null>(null);
  useEffect(() => {
    let url = '';
    let closed = false;
    void window.api.previewAttachment(a.id).then((c) => {
      if ('url' in c) url = c.url;
      if (closed) URL.revokeObjectURL(url);
      else setContent(c);
    });
    return () => {
      closed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [a.id]);
  return (
    <Dialog title={a.name} onClose={onClose}>
      <div className="max-h-[60vh] min-h-24 overflow-auto rounded-lg border border-line">
        {content?.kind === 'image' && <img src={content.url} alt={a.name} className="w-full" />}
        {content?.kind === 'pdf' && (
          <iframe
            src={`${content.url}#toolbar=0&view=FitH`}
            title={a.name}
            className="h-[55vh] w-full"
          />
        )}
        {content?.kind === 'text' && (
          <pre className="p-3 font-sans text-sm whitespace-pre-wrap select-text">
            {content.text.slice(0, PREVIEW_CHARS)}
            {content.text.length > PREVIEW_CHARS && '\n…'}
          </pre>
        )}
        {content?.kind === 'none' && <p className="p-4 text-muted">{t('noPreview')}</p>}
      </div>
      <div className="mt-4 flex justify-end">
        <Button onClick={() => void window.api.openAttachment(a.id)}>{t('openFile')}</Button>
      </div>
    </Dialog>
  );
}

export function Problems({ intake }: { intake: Intake }) {
  if (!intake.problems.length) return null;
  return (
    <div role="alert" className="flex items-start gap-2 text-sm text-danger">
      <div className="min-w-0 flex-1">
        {intake.problems.map((p, i) => (
          <p key={i} className="truncate">
            {p.name}: {t(`file_${p.error}`)}
          </p>
        ))}
      </div>
      <IconButton label={t('dismiss')} onClick={intake.dismiss}>
        <Icon name="close" size={14} />
      </IconButton>
    </div>
  );
}

export function AttachButton({ intake }: { intake: Intake }) {
  return (
    <IconButton label={t('attach')} onClick={() => pickFiles(intake)} disabled={intake.busy}>
      <Icon name="clip" />
    </IconButton>
  );
}

/** Warns that large files slow hints down, and offers to use digests of them. */
export function SlowFiles({ items }: { items: Attachment[] }) {
  const [kept, setKept] = useState(false);
  const full = items.filter((a) => a.inContext && a.mode === 'full');
  const total = full.reduce((n, a) => n + a.tokens, 0);
  const large = full.filter((a) => a.kind !== 'image' && a.tokens >= C.digestTokens);
  if (kept || total <= C.slowTokens || !large.length) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-lg bg-warn-bg px-3 py-2 text-sm text-warn-text"
    >
      <span className="min-w-0 flex-1 basis-52">{t('filesSlow')}</span>
      <Button
        onClick={() =>
          large.forEach((a) => void window.api.updateAttachment(a.id, { mode: 'digest' }))
        }
      >
        {t('useDigest')}
      </Button>
      <Button onClick={() => setKept(true)}>{t('keepFull')}</Button>
    </div>
  );
}

/** All files of a call in progress, folded away above the chat. */
export function ContextPanel({ items }: { items: Attachment[] }) {
  const context = items.filter((a) => a.inContext);
  if (!context.length) return null;
  return (
    <div className="space-y-2 border-b border-line px-4 py-2">
      <details>
        <summary className="text-sm font-medium">
          {t('sessionContext')}: {context.length}
        </summary>
        <div className="mt-2 flex flex-wrap gap-2">
          {context.map((a) => (
            <Chip
              key={a.id}
              a={a}
              onRemove={() => void window.api.updateAttachment(a.id, { inContext: false })}
            />
          ))}
        </div>
      </details>
      <SlowFiles items={items} />
    </div>
  );
}

// ---- Files being written into a message

export interface PendingFile {
  a: Attachment;
  inContext: boolean;
}

export function usePending(sessionId: string) {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const intake = useIntake(sessionId, false, (a) =>
    setFiles((f) => [...f, { a, inContext: true }]),
  );
  return {
    files,
    intake,
    setScope: (id: string, inContext: boolean) =>
      setFiles((f) => f.map((x) => (x.a.id === id ? { ...x, inContext } : x))),
    remove: (id: string) => {
      setFiles((f) => f.filter((x) => x.a.id !== id));
      void window.api.removeAttachment(id);
    },
    clear: () => setFiles([]),
  };
}
export type Pending = ReturnType<typeof usePending>;

export function PendingFiles({ pending }: { pending: Pending }) {
  return (
    <>
      <Problems intake={pending.intake} />
      {(pending.files.length > 0 || pending.intake.busy) && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {pending.files.map(({ a, inContext }) => (
            <Chip key={a.id} a={a} onRemove={() => pending.remove(a.id)}>
              <select
                aria-label={`${t('scope')}: ${a.name}`}
                value={inContext ? 'context' : 'once'}
                onChange={(e) => pending.setScope(a.id, e.target.value === 'context')}
                className="rounded border border-line bg-bg px-1 py-0.5 text-xs"
              >
                <option value="context">{t('scopeContext')}</option>
                <option value="once">{t('scopeOnce')}</option>
              </select>
            </Chip>
          ))}
          {pending.intake.busy && <span className="text-sm text-muted">{t('preparingFile')}</span>}
        </div>
      )}
    </>
  );
}
