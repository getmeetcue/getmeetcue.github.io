export type Language = 'ru' | 'en';
export type MeetingType = 'interview' | 'call';
export type Source = 'them' | 'me';
export type SecretName = 'anthropic' | 'deepgram';

/** Someone on the other side. A speaker without a name has no record. */
export interface Speaker {
  id: number;
  name: string;
  role: string;
}

export interface Utterance {
  id: string;
  source: Source;
  /** Who on the other side, the same for the whole session; null when unknown. */
  speaker: number | null;
  /** Milliseconds from the start of the session. */
  tMs: number;
  text: string;
}

/** An utterance on screen: `interim` is the not-yet-final tail. */
export interface LiveUtterance extends Utterance {
  interim: string;
}

export type AttachmentKind = 'image' | 'pdf' | 'text';

export interface Attachment {
  id: string;
  /** Null until the call starts. */
  sessionId: string | null;
  /** The message it was sent with. */
  chatId: string | null;
  name: string;
  kind: AttachmentKind;
  size: number;
  /** Estimate. */
  tokens: number;
  /** A small picture, as a data URL. */
  thumb: string | null;
  /** Goes with every request, not just with one question. */
  inContext: boolean;
  /** 'digest': hints get a summary; typed questions still get the file. */
  mode: 'full' | 'digest';
}

/** A file to attach. Images come with a copy prepared for Claude. */
export interface AddFile {
  name: string;
  data: ArrayBuffer;
  image?: { mime: string; data: ArrayBuffer; width: number; height: number; thumb: string };
}

export type AttachmentError =
  | 'unsupported'
  | 'too_big'
  | 'too_many'
  | 'too_long'
  | 'unreadable'
  | 'pdf_locked'
  | 'pdf_pages'
  | 'no_space';

export type AttachmentResult =
  { ok: true; value: Attachment } | { ok: false; error: AttachmentError };

export type AttachmentPreview =
  { kind: 'image' | 'pdf'; url: string } | { kind: 'text'; text: string } | { kind: 'none' };

/** What can be done with selected transcript text. */
export type SelectionAction = 'explain' | 'reply';

/** The selected part of one utterance, as it looked when it was selected. */
export interface SelectionFragment {
  utteranceId: string;
  source: Source;
  speaker: number | null;
  tMs: number;
  /** Position of `text` in the utterance. */
  start: number;
  text: string;
}

export type ChatKind = 'suggestion' | 'question' | 'answer' | SelectionAction;
export type ChatStatus = 'streaming' | 'done' | 'error';

export interface ChatItem {
  id: string;
  kind: ChatKind;
  tMs: number;
  text: string;
  /** Quoted utterance (question), or the phrase that triggered a suggestion. */
  quote: string | null;
  /** Where in the transcript a card comes from. */
  fragments: SelectionFragment[] | null;
  /** Files sent with a question. */
  attachments?: string[] | null;
  status: ChatStatus;
  error?: ErrorCode;
}

export interface SessionSummary {
  bullets: string[];
  actionItems: string[];
}

export type AutoEndReason = 'auto_farewell' | 'auto_silence';
export type EndReason = 'manual' | AutoEndReason;

export interface SessionMeta {
  id: string;
  startedAt: number;
  durationMs: number;
  language: Language;
  meetingType: MeetingType;
  title: string;
  status: 'recording' | 'ended';
  /** Null: still recording, or ended by a crash. */
  endReason: EndReason | null;
}

export interface SessionFull extends SessionMeta {
  context: string;
  summary: SessionSummary | null;
  utterances: Utterance[];
  speakers: Speaker[];
  attachments: Attachment[];
  chat: ChatItem[];
}

export interface StartConfig {
  language: Language;
  meetingType: MeetingType;
  context: string;
  /** Which streams will be captured. */
  sources: Source[];
  /** Development: silence after which to end, instead of the one in the settings. */
  devSilenceSec?: number;
}

export interface Settings {
  language: Language;
  context: string;
  micDeviceId: string;
  micLabel: string;
  listenMic: boolean;
  autoEndFarewell: boolean;
  autoEndSilence: boolean;
  silenceMinutes: number;
  /** Tell when a session has ended by itself. */
  notify: boolean;
  /** Keep the keys after the tab is closed. */
  rememberKeys: boolean;
  consentShown: boolean;
  soundHelpShown: boolean;
}

export interface SettingsView extends Settings {
  hasKey: Record<SecretName, boolean>;
  devMode: boolean;
}

export type ErrorCode =
  | 'invalid_key'
  | 'no_key'
  | 'rate_limit'
  | 'billing'
  | 'overloaded'
  | 'network'
  | 'refusal'
  | 'stt_refused'
  | 'bad_import'
  | 'bad_file'
  | 'unknown';

export type SttStatus = 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'closed';

export type AppEvent =
  | { type: 'utterance'; utterance: LiveUtterance }
  /** Corrections made after the fact. */
  | { type: 'utterances'; utterances: LiveUtterance[] }
  | { type: 'speakers'; sessionId: string; speakers: Speaker[] }
  /** Something could not be saved. */
  | { type: 'storage-error' }
  | { type: 'attachments'; sessionId: string | null }
  | { type: 'utterance-removed'; id: string }
  | { type: 'chat'; sessionId: string; item: ChatItem }
  | { type: 'stt'; source: Source; status: SttStatus; error?: ErrorCode }
  | { type: 'ai-error'; error: ErrorCode }
  | { type: 'session-updated'; id: string }
  /** The session is about to end by itself. */
  | { type: 'auto-end'; reason: AutoEndReason; endsAt: number; silenceSec: number }
  | { type: 'auto-end-cancelled' }
  /** It has ended by itself, and can be resumed until then. */
  | { type: 'session-ended'; id: string; resumableUntil: number };

export type Result<T> = { ok: true; value: T } | { ok: false; error: ErrorCode };

export interface Api {
  getSettings(): Promise<SettingsView>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  /** An empty value removes the key. */
  setSecret(name: SecretName, value: string): Promise<void>;
  forgetKeys(): Promise<void>;
  verifySecret(name: SecretName): Promise<Result<null>>;
  startSession(config: StartConfig): Promise<Result<SessionMeta>>;
  stopSession(): Promise<string | null>;
  /** Goes on with a session that has ended by itself. Returns its length so far. */
  resumeSession(id: string, sources: Source[]): Promise<Result<number>>;
  keepRecording(): Promise<void>;
  endNow(): Promise<void>;
  sendAudio(source: Source, pcm: ArrayBuffer): void;
  /** `text` may be empty if files are only to be added to the context. */
  ask(
    text: string,
    quote: string | null,
    files: { id: string; inContext: boolean }[],
  ): Promise<void>;
  /** Without a session: for the next call. */
  addAttachment(
    sessionId: string | null,
    file: AddFile,
    inContext: boolean,
  ): Promise<AttachmentResult>;
  listAttachments(sessionId: string | null): Promise<Attachment[]>;
  updateAttachment(
    id: string,
    patch: Partial<Pick<Attachment, 'inContext' | 'mode'>>,
  ): Promise<void>;
  removeAttachment(id: string): Promise<void>;
  previewAttachment(id: string): Promise<AttachmentPreview>;
  openAttachment(id: string): Promise<void>;
  /** Works for the current call and for any saved session. */
  selectionAction(
    sessionId: string,
    action: SelectionAction,
    fragments: SelectionFragment[],
  ): Promise<Result<null>>;
  renameSpeaker(sessionId: string, speaker: Speaker): Promise<void>;
  /** Corrects who said something. */
  setSpeaker(sessionId: string, utteranceId: string, speaker: number | 'new'): Promise<void>;
  listSessions(query: string): Promise<SessionMeta[]>;
  getSession(id: string): Promise<SessionFull | null>;
  deleteSession(id: string): Promise<void>;
  exportSession(id: string): Promise<void>;
  /** The whole history, as a file. */
  exportAll(): Promise<void>;
  /** Returns how many sessions were added. */
  importAll(file: File): Promise<Result<number>>;
  summarizeSession(id: string): Promise<Result<null>>;
  onEvent(cb: (e: AppEvent) => void): () => void;
}
