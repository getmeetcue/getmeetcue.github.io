import type {
  Attachment,
  ChatItem,
  EndReason,
  Language,
  MeetingType,
  SessionFull,
  SessionMeta,
  SessionSummary,
  Speaker,
  Utterance,
} from '../../shared/types';

export type SessionRecord = Omit<SessionFull, 'attachments'>;

export interface StoredAttachment extends Attachment {
  mime: string;
  /** Size of what Claude gets: for an image, a copy of a sensible size. */
  aiSize: number;
  /** Contents of a text or Office file. */
  text: string | null;
  digest: string | null;
  addedAt: number;
}

/** The file as it was attached, and as Claude gets it. */
export interface Blobs {
  original: Blob;
  ai: Blob;
}

/** Where the data really lives. Writes may be gathered and done a little later. */
export interface Persistence {
  load(): Promise<{ sessions: SessionRecord[]; attachments: StoredAttachment[] }>;
  saveSession(s: SessionRecord): void;
  deleteSession(id: string): void;
  saveAttachment(a: StoredAttachment): void;
  deleteAttachment(id: string): void;
  putBlobs(id: string, blobs: Blobs): Promise<void>;
  getBlobs(id: string): Promise<Blobs | null>;
}

const metaOf = (s: SessionRecord): SessionMeta => ({
  id: s.id,
  startedAt: s.startedAt,
  durationMs: s.durationMs,
  language: s.language,
  meetingType: s.meetingType,
  title: s.title,
  status: s.status,
  endReason: s.endReason,
});

const searchable = (s: string) => s.toLowerCase().replaceAll('ё', 'е');

/** All sessions, in memory. Every change is passed on to be saved. */
export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly files = new Map<string, StoredAttachment>();

  constructor(private readonly db: Persistence) {}

  async load(): Promise<void> {
    const { sessions, attachments } = await this.db.load();
    for (const s of sessions) this.sessions.set(s.id, s);
    for (const a of attachments.sort((x, y) => x.addedAt - y.addedAt)) this.files.set(a.id, a);
  }

  create(s: { language: Language; meetingType: MeetingType; context: string }): SessionMeta {
    const record: SessionRecord = {
      id: crypto.randomUUID(),
      startedAt: Date.now(),
      durationMs: 0,
      language: s.language,
      meetingType: s.meetingType,
      context: s.context,
      title: '',
      summary: null,
      status: 'recording',
      endReason: null,
      utterances: [],
      speakers: [],
      chat: [],
    };
    this.sessions.set(record.id, record);
    this.db.saveSession(record);
    return metaOf(record);
  }

  touch(id: string, durationMs: number): void {
    this.change(id, (s) => (s.durationMs = durationMs));
  }

  finish(id: string, durationMs: number, reason: EndReason): void {
    this.change(id, (s) => Object.assign(s, { durationMs, status: 'ended', endReason: reason }));
  }

  /** The session goes on. */
  reopen(id: string): void {
    this.change(id, (s) => Object.assign(s, { status: 'recording', endReason: null }));
  }

  setSummary(id: string, title: string, summary: SessionSummary): void {
    this.change(id, (s) => Object.assign(s, { title, summary }));
  }

  upsertUtterance(sessionId: string, u: Utterance): void {
    this.change(sessionId, (s) => {
      const i = s.utterances.findLastIndex((x) => x.id === u.id);
      if (i >= 0) s.utterances[i] = u;
      else {
        // Two streams finish out of order.
        let at = s.utterances.length;
        while (at > 0 && s.utterances[at - 1]!.tMs > u.tMs) at--;
        s.utterances.splice(at, 0, u);
      }
    });
  }

  setSpeaker(sessionId: string, utteranceId: string, speaker: number): void {
    this.change(sessionId, (s) => {
      s.utterances = s.utterances.map((u) =>
        u.id === utteranceId && u.source === 'them' ? { ...u, speaker } : u,
      );
    });
  }

  /** Without a name and a role the speaker is just a number again. */
  nameSpeaker(sessionId: string, speaker: Speaker): void {
    this.change(sessionId, (s) => {
      const others = s.speakers.filter((x) => x.id !== speaker.id);
      s.speakers = speaker.name || speaker.role ? [...others, speaker] : others;
      s.speakers.sort((a, b) => a.id - b.id);
    });
  }

  speakers(sessionId: string): Speaker[] {
    return [...(this.sessions.get(sessionId)?.speakers ?? [])];
  }

  upsertChat(sessionId: string, item: ChatItem): void {
    this.change(sessionId, (s) => {
      const copy = { ...item };
      const i = s.chat.findLastIndex((x) => x.id === item.id);
      if (i >= 0) s.chat[i] = copy;
      else s.chat.push(copy);
    });
  }

  /** After the tab was closed during a call. Returns how many sessions that concerns. */
  recover(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      const open = s.status === 'recording';
      const streaming = s.chat.some((c) => c.status === 'streaming');
      if (!open && !streaming) continue;
      if (open) count++;
      this.change(s.id, () => {
        s.status = 'ended';
        s.durationMs = Math.max(s.durationMs, s.utterances.at(-1)?.tMs ?? 0);
        for (const c of s.chat) if (c.status === 'streaming') c.status = 'done';
      });
    }
    return count;
  }

  meta(id: string): SessionMeta | null {
    const s = this.sessions.get(id);
    return s ? metaOf(s) : null;
  }

  /** Every word of the query must begin a word of the transcript, or be in the title. */
  list(query = ''): SessionMeta[] {
    const tokens = searchable(query).match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!tokens.length && query.trim()) return [];
    const patterns = tokens.map((t) => new RegExp(`(?<![\\p{L}\\p{N}])${t}`, 'u'));
    return [...this.sessions.values()]
      .filter((s) => {
        if (!tokens.length) return true;
        const title = searchable(s.title);
        if (tokens.every((t) => title.includes(t))) return true;
        const text = searchable(s.utterances.map((u) => u.text).join('\n'));
        return patterns.every((p) => p.test(text));
      })
      .sort((a, b) => b.startedAt - a.startedAt)
      .map(metaOf);
  }

  get(id: string): SessionFull | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    return {
      ...s,
      utterances: [...s.utterances],
      speakers: [...s.speakers],
      chat: s.chat.map((c) => ({ ...c })),
      attachments: this.attachments(id),
    };
  }

  delete(id: string): void {
    for (const a of this.attachments(id)) this.removeAttachment(a.id);
    this.sessions.delete(id);
    this.db.deleteSession(id);
  }

  /** Everything, for export. */
  records(): SessionRecord[] {
    return [...this.sessions.values()];
  }

  /** From an export. An existing session is left alone. */
  add(s: SessionRecord): boolean {
    if (this.sessions.has(s.id)) return false;
    this.sessions.set(s.id, s);
    this.db.saveSession(s);
    return true;
  }

  async addAttachment(a: Omit<StoredAttachment, 'addedAt'>, blobs: Blobs): Promise<void> {
    await this.db.putBlobs(a.id, blobs);
    const last = [...this.files.values()].at(-1)?.addedAt ?? 0;
    // The order has to be kept, even for files added in the same instant.
    const stored = { ...a, addedAt: Math.max(Date.now(), last + 1) };
    this.files.set(a.id, stored);
    this.db.saveAttachment(stored);
  }

  /** In the order they were added. Null: those of the preparation screen. */
  attachments(sessionId: string | null): StoredAttachment[] {
    return [...this.files.values()].filter((a) => a.sessionId === sessionId).map((a) => ({ ...a }));
  }

  attachment(id: string): StoredAttachment | null {
    const a = this.files.get(id);
    return a ? { ...a } : null;
  }

  updateAttachment(
    id: string,
    patch: Partial<
      Pick<StoredAttachment, 'inContext' | 'mode' | 'chatId' | 'digest' | 'sessionId'>
    >,
  ): void {
    const a = this.files.get(id);
    if (!a) return;
    Object.assign(a, patch);
    this.db.saveAttachment(a);
  }

  removeAttachment(id: string): void {
    this.files.delete(id);
    this.db.deleteAttachment(id);
  }

  blobs(id: string): Promise<Blobs | null> {
    return this.db.getBlobs(id);
  }

  private change(id: string, edit: (s: SessionRecord) => unknown): void {
    const s = this.sessions.get(id);
    if (!s) return;
    edit(s);
    this.db.saveSession(s);
  }
}
