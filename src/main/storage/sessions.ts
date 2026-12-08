import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type {
  Attachment,
  ChatItem,
  EndReason,
  Language,
  MeetingType,
  SelectionFragment,
  SessionFull,
  SessionMeta,
  SessionSummary,
  Speaker,
  Utterance,
} from '../../shared/types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL,
  meeting_type TEXT NOT NULL,
  context TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'recording',
  end_reason TEXT
);
CREATE TABLE IF NOT EXISTS utterances (
  n INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  speaker INTEGER,
  t_ms INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS utterances_session ON utterances(session_id, t_ms);
CREATE TABLE IF NOT EXISTS chat (
  n INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  t_ms INTEGER NOT NULL,
  text TEXT NOT NULL,
  quote TEXT,
  status TEXT NOT NULL,
  error TEXT,
  fragments TEXT,
  attachments TEXT
);
CREATE INDEX IF NOT EXISTS chat_session ON chat(session_id, n);
CREATE TABLE IF NOT EXISTS speakers (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  id INTEGER NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
);
CREATE TABLE IF NOT EXISTS attachments (
  n INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  chat_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  path TEXT NOT NULL,
  ai_path TEXT NOT NULL,
  text TEXT,
  thumb TEXT,
  in_context INTEGER NOT NULL,
  mode TEXT NOT NULL,
  digest TEXT,
  added_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_session ON attachments(session_id);
CREATE VIRTUAL TABLE IF NOT EXISTS utterances_fts USING fts5(text, session_id UNINDEXED, tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS utt_ai AFTER INSERT ON utterances BEGIN
  INSERT INTO utterances_fts(rowid, text, session_id) VALUES (new.n, new.text, new.session_id);
END;
CREATE TRIGGER IF NOT EXISTS utt_au AFTER UPDATE OF text ON utterances BEGIN
  UPDATE utterances_fts SET text = new.text WHERE rowid = new.n;
END;
CREATE TRIGGER IF NOT EXISTS utt_ad AFTER DELETE ON utterances BEGIN
  DELETE FROM utterances_fts WHERE rowid = old.n;
END;
`;

const META = `id, started_at AS startedAt, duration_ms AS durationMs, language,
  meeting_type AS meetingType, title, status, end_reason AS endReason`;

export interface StoredAttachment extends Attachment {
  mime: string;
  path: string;
  /** What Claude gets: for an image, a copy of a sensible size. */
  aiPath: string;
  /** Contents of a text or Office file. */
  text: string | null;
  digest: string | null;
  addedAt: number;
}

const ATTACHMENT = `id, session_id AS sessionId, chat_id AS chatId, name, kind, mime, size, tokens,
  path, ai_path AS aiPath, text, thumb, in_context AS inContext, mode, digest, added_at AS addedAt`;

const withFlag = (a: StoredAttachment): StoredAttachment => ({ ...a, inContext: !!a.inContext });

/** Every write is a committed transaction, so a crash loses nothing already received. */
export class SessionStore {
  private readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA);
    // Databases made by version 0.1.0 lack these columns.
    this.addColumns('chat', ['fragments', 'attachments']);
    this.addColumns('sessions', ['end_reason']);
  }

  private addColumns(table: string, names: string[]): void {
    const columns = this.db.pragma(`table_info(${table})`) as { name: string }[];
    for (const name of names)
      if (!columns.some((c) => c.name === name))
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT`);
  }

  create(s: { language: Language; meetingType: MeetingType; context: string }): SessionMeta {
    const id = randomUUID();
    this.db
      .prepare(
        'INSERT INTO sessions (id, started_at, language, meeting_type, context) VALUES (?,?,?,?,?)',
      )
      .run(id, Date.now(), s.language, s.meetingType, s.context);
    return this.meta(id)!;
  }

  touch(id: string, durationMs: number): void {
    this.db.prepare('UPDATE sessions SET duration_ms = ? WHERE id = ?').run(durationMs, id);
  }

  finish(id: string, durationMs: number, reason: EndReason): void {
    this.db
      .prepare("UPDATE sessions SET duration_ms = ?, status = 'ended', end_reason = ? WHERE id = ?")
      .run(durationMs, reason, id);
  }

  /** The session goes on. */
  reopen(id: string): void {
    this.db
      .prepare("UPDATE sessions SET status = 'recording', end_reason = NULL WHERE id = ?")
      .run(id);
  }

  setSummary(id: string, title: string, summary: SessionSummary): void {
    this.db
      .prepare('UPDATE sessions SET title = ?, summary = ? WHERE id = ?')
      .run(title, JSON.stringify(summary), id);
  }

  upsertUtterance(sessionId: string, u: Utterance): void {
    this.db
      .prepare(
        `INSERT INTO utterances (id, session_id, source, speaker, t_ms, text) VALUES (?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET text = excluded.text, speaker = excluded.speaker`,
      )
      .run(u.id, sessionId, u.source, u.speaker, u.tMs, u.text);
  }

  setSpeaker(sessionId: string, utteranceId: string, speaker: number): void {
    this.db
      .prepare(
        "UPDATE utterances SET speaker = ? WHERE id = ? AND session_id = ? AND source = 'them'",
      )
      .run(speaker, utteranceId, sessionId);
  }

  /** Without a name and a role the speaker is just a number again. */
  nameSpeaker(sessionId: string, s: Speaker): void {
    if (!s.name && !s.role)
      this.db.prepare('DELETE FROM speakers WHERE session_id = ? AND id = ?').run(sessionId, s.id);
    else
      this.db
        .prepare('INSERT OR REPLACE INTO speakers (session_id, id, name, role) VALUES (?,?,?,?)')
        .run(sessionId, s.id, s.name, s.role);
  }

  speakers(sessionId: string): Speaker[] {
    return this.db
      .prepare('SELECT id, name, role FROM speakers WHERE session_id = ? ORDER BY id')
      .all(sessionId) as Speaker[];
  }

  addAttachment(a: Omit<StoredAttachment, 'addedAt'>): void {
    this.db
      .prepare(
        `INSERT INTO attachments (id, session_id, chat_id, name, kind, mime, size, tokens, path,
           ai_path, text, thumb, in_context, mode, digest, added_at)
         VALUES (@id, @sessionId, @chatId, @name, @kind, @mime, @size, @tokens, @path,
           @aiPath, @text, @thumb, @inContext, @mode, @digest, @addedAt)`,
      )
      .run({ ...a, inContext: Number(a.inContext), addedAt: Date.now() });
  }

  /** In the order they were added. Null: those of the preparation screen. */
  attachments(sessionId: string | null): StoredAttachment[] {
    return (
      this.db
        .prepare(`SELECT ${ATTACHMENT} FROM attachments WHERE session_id IS ? ORDER BY n`)
        .all(sessionId) as StoredAttachment[]
    ).map(withFlag);
  }

  attachment(id: string): StoredAttachment | null {
    const a = this.db.prepare(`SELECT ${ATTACHMENT} FROM attachments WHERE id = ?`).get(id);
    return a ? withFlag(a as StoredAttachment) : null;
  }

  updateAttachment(
    id: string,
    patch: Partial<Pick<StoredAttachment, 'inContext' | 'mode' | 'chatId' | 'digest'>>,
  ): void {
    const a = this.attachment(id);
    if (!a) return;
    const x = { ...a, ...patch };
    this.db
      .prepare(
        'UPDATE attachments SET in_context = ?, mode = ?, chat_id = ?, digest = ? WHERE id = ?',
      )
      .run(Number(x.inContext), x.mode, x.chatId, x.digest, id);
  }

  moveAttachment(id: string, sessionId: string, path: string, aiPath: string): void {
    this.db
      .prepare('UPDATE attachments SET session_id = ?, path = ?, ai_path = ? WHERE id = ?')
      .run(sessionId, path, aiPath, id);
  }

  removeAttachment(id: string): void {
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  }

  upsertChat(sessionId: string, c: ChatItem): void {
    this.db
      .prepare(
        `INSERT INTO chat (id, session_id, kind, t_ms, text, quote, status, error, fragments, attachments)
         VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET text = excluded.text, status = excluded.status,
           error = excluded.error`,
      )
      .run(
        c.id,
        sessionId,
        c.kind,
        c.tMs,
        c.text,
        c.quote,
        c.status,
        c.error ?? null,
        c.fragments && JSON.stringify(c.fragments),
        c.attachments ? JSON.stringify(c.attachments) : null,
      );
  }

  /** After a crash: close sessions that were still recording. Returns how many. */
  recover(): number {
    this.db.prepare("UPDATE chat SET status = 'done' WHERE status = 'streaming'").run();
    return this.db
      .prepare(
        `UPDATE sessions SET status = 'ended', duration_ms = MAX(duration_ms,
           COALESCE((SELECT MAX(t_ms) FROM utterances u WHERE u.session_id = sessions.id), 0))
         WHERE status = 'recording'`,
      )
      .run().changes;
  }

  meta(id: string): SessionMeta | null {
    return (this.db.prepare(`SELECT ${META} FROM sessions WHERE id = ?`).get(id) ??
      null) as SessionMeta | null;
  }

  /** Every word of the query must occur (as a prefix) in the transcript, or the title must match. */
  list(query = ''): SessionMeta[] {
    const tokens = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!tokens.length) {
      if (query.trim()) return [];
      return this.db
        .prepare(`SELECT ${META} FROM sessions ORDER BY started_at DESC`)
        .all() as SessionMeta[];
    }
    const inTranscript = tokens
      .map(() => 'SELECT session_id FROM utterances_fts WHERE utterances_fts MATCH ?')
      .join(' INTERSECT ');
    const hits = new Set(
      this.db
        .prepare(inTranscript)
        .pluck()
        .all(...tokens.map((t) => `text : "${t}"*`)) as string[],
    );
    return this.list().filter(
      (s) => hits.has(s.id) || tokens.every((t) => s.title.toLowerCase().includes(t)),
    );
  }

  get(id: string): SessionFull | null {
    const row = this.db
      .prepare(`SELECT ${META}, context, summary FROM sessions WHERE id = ?`)
      .get(id) as (SessionMeta & { context: string; summary: string | null }) | undefined;
    if (!row) return null;
    const utterances = this.db
      .prepare(
        'SELECT id, source, speaker, t_ms AS tMs, text FROM utterances WHERE session_id = ? ORDER BY t_ms, n',
      )
      .all(id) as Utterance[];
    const chat = this.db
      .prepare(
        'SELECT id, kind, t_ms AS tMs, text, quote, status, error, fragments, attachments FROM chat WHERE session_id = ? ORDER BY n',
      )
      .all(id) as (Omit<ChatItem, 'fragments' | 'attachments'> & {
      fragments: string | null;
      attachments: string | null;
    })[];
    const summary = row.summary ? (JSON.parse(row.summary) as SessionSummary) : null;
    return {
      ...row,
      summary,
      utterances,
      speakers: this.speakers(id),
      attachments: this.attachments(id),
      chat: chat.map((c) => ({
        ...c,
        attachments: c.attachments ? (JSON.parse(c.attachments) as string[]) : null,
        fragments: c.fragments ? (JSON.parse(c.fragments) as SelectionFragment[]) : null,
      })),
    };
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  close(): void {
    this.db.close();
  }
}
