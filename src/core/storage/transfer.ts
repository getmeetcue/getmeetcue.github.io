import { IMAGE_TYPES, kindOf } from '../../shared/attachments';
import type { SessionRecord, SessionStore, StoredAttachment } from './sessions';

const FORMAT = 'meetcue-history';

export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  // Too many arguments at once would overflow the stack.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(data: string, type: string): Blob {
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type });
}

/** The whole history with its files, as one JSON file. */
export async function exportHistory(store: SessionStore): Promise<Blob> {
  const sessions = store.records();
  const parts: string[] = [`{"format":"${FORMAT}","version":1,"sessions":`];
  parts.push(JSON.stringify(sessions), ',"attachments":[');
  let first = true;
  for (const s of sessions)
    for (const meta of store.attachments(s.id)) {
      const blobs = await store.blobs(meta.id);
      if (!blobs) continue;
      const [original, ai] = await Promise.all([toBase64(blobs.original), toBase64(blobs.ai)]);
      parts.push(first ? '' : ',', JSON.stringify({ meta, original, ai }));
      first = false;
    }
  parts.push(']}');
  return new Blob(parts, { type: 'application/json' });
}

type Json = Record<string, unknown>;
const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null;
const isText = (x: unknown): x is string => typeof x === 'string';
const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function isSession(x: unknown): x is SessionRecord & Json {
  if (!isObject(x)) return false;
  return (
    isText(x.id) &&
    isNumber(x.startedAt) &&
    isNumber(x.durationMs) &&
    (x.language === 'ru' || x.language === 'en') &&
    (x.meetingType === 'interview' || x.meetingType === 'call') &&
    isText(x.title) &&
    isText(x.context) &&
    Array.isArray(x.utterances) &&
    x.utterances.every(
      (u) =>
        isObject(u) &&
        isText(u.id) &&
        (u.source === 'me' || u.source === 'them') &&
        isNumber(u.tMs) &&
        isText(u.text),
    ) &&
    Array.isArray(x.speakers) &&
    x.speakers.every((s) => isObject(s) && isNumber(s.id) && isText(s.name) && isText(s.role)) &&
    Array.isArray(x.chat) &&
    x.chat.every((c) => isObject(c) && isText(c.id) && isText(c.kind) && isText(c.text)) &&
    (x.summary === null ||
      (isObject(x.summary) &&
        Array.isArray(x.summary.bullets) &&
        Array.isArray(x.summary.actionItems)))
  );
}

/** Adds sessions from an export. Those already here are skipped. Throws if it is not an export. */
export async function importHistory(store: SessionStore, text: string): Promise<number> {
  const data = JSON.parse(text) as unknown;
  if (!isObject(data) || data.format !== FORMAT || !Array.isArray(data.sessions))
    throw new Error('not an export');
  const added = new Set<string>();
  for (const s of data.sessions)
    if (isSession(s) && store.add({ ...s, status: 'ended' })) added.add(s.id);
  for (const item of Array.isArray(data.attachments) ? data.attachments : []) {
    if (!isObject(item) || !isObject(item.meta) || !isText(item.original) || !isText(item.ai))
      continue;
    const meta = item.meta as unknown as StoredAttachment;
    const type = isText(meta.name) ? kindOf(meta.name) : null;
    if (!type || !isText(meta.id) || !meta.sessionId || !added.has(meta.sessionId)) continue;
    // The file says what it likes; what it is comes from its name.
    const mime = type.kind === 'image' && IMAGE_TYPES.includes(meta.mime) ? meta.mime : type.mime;
    const thumb = isText(meta.thumb) && meta.thumb.startsWith('data:image/') ? meta.thumb : null;
    await store.addAttachment(
      { ...meta, kind: type.kind, mime, thumb },
      { original: fromBase64(item.original, type.mime), ai: fromBase64(item.ai, mime) },
    );
  }
  return added.size;
}
