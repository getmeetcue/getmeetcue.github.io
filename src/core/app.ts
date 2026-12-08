import { speakerIds } from '../shared/speakers';
import { CONFIG } from '../shared/config';
import type {
  Api,
  AppEvent,
  EndReason,
  ErrorCode,
  Result,
  Source,
  StartConfig,
} from '../shared/types';
import { AiClient, AiError } from './ai/client';
import { formatLines } from './ai/context';
import { AttachmentService, publicView } from './attachments/service';
import { download } from './download';
import { log } from './logger';
import { SessionChat } from './session/chat';
import { SessionController } from './session/controller';
import { SessionFiles } from './session/files';
import { SettingsStore } from './settings';
import { IdbPersistence } from './storage/idb';
import { toMarkdown } from './storage/markdown';
import { SessionStore } from './storage/sessions';
import { exportHistory, importHistory } from './storage/transfer';
import { checkDeepgramKey, DeepgramProvider } from './stt/deepgram';

const fail = (error: ErrorCode): { ok: false; error: ErrorCode } => ({ ok: false, error });

async function attempt(fn: () => Promise<unknown>): Promise<Result<null>> {
  try {
    await fn();
    return { ok: true, value: null };
  } catch (e) {
    return fail(e instanceof AiError ? e.code : 'unknown');
  }
}

/** All of the app but its screens. There is no server: this is it. */
export async function createApi(): Promise<Api> {
  const listeners = new Set<(e: AppEvent) => void>();
  const emit = (e: AppEvent) => listeners.forEach((l) => l(e));

  const settings = new SettingsStore();
  const db = await IdbPersistence.open(() => emit({ type: 'storage-error' }));
  const store = new SessionStore(db);
  await store.load();
  store.recover();
  const attachments = new AttachmentService(store, (sessionId) =>
    emit({ type: 'attachments', sessionId }),
  );
  // The last chance to save before the tab is closed or put to sleep.
  document.addEventListener('visibilitychange', () => document.hidden && void db.flush());
  window.addEventListener('pagehide', () => void db.flush());

  let current: SessionController | null = null;
  /** A session that has ended by itself, for as long as the user may want it back. */
  let resumable: { controller: SessionController; until: number } | null = null;

  const isDev = import.meta.env.DEV || new URLSearchParams(location.search).has('dev');

  /** Every way to end a session, short of closing the tab, comes here. */
  async function endSession(reason: EndReason): Promise<string | null> {
    const c = current;
    if (!c) return null;
    current = null;
    const { id } = c.meta;
    await c.stop(reason);
    attachments.dropUnsent(id);
    void db.flush();
    // The write-up takes a while; the session is already saved without it.
    void summarize(id);
    if (reason !== 'manual') {
      const resumableUntil = Date.now() + CONFIG.autoEnd.resumeMs;
      resumable = { controller: c, until: resumableUntil };
      emit({ type: 'session-ended', id, resumableUntil });
      notifyEnded();
    }
    return id;
  }

  function notifyEnded(): void {
    if (!settings.get().notify || document.hasFocus()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const [title, body] =
      document.documentElement.lang === 'ru'
        ? ['Сессия сохранена', 'Похоже, встреча закончилась. Её можно возобновить.']
        : ['Session saved', 'The meeting seems to be over. You can resume it.'];
    const n = new Notification(title, { body });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  }

  async function summarize(id: string): Promise<Result<null>> {
    const key = settings.getSecret('anthropic');
    const s = store.get(id);
    if (!key) return fail('no_key');
    if (!s || !s.utterances.length) return fail('unknown');
    return attempt(async () => {
      const transcript = formatLines(s.utterances, s.speakers);
      const r = await new AiClient(key).finalSummary(
        s.language,
        s.context,
        `<transcript>\n${transcript}\n</transcript>`,
      );
      store.setSummary(id, r.title, r.summary);
      emit({ type: 'session-updated', id });
    });
  }

  return {
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    getSettings: async () => ({
      ...settings.get(),
      hasKey: {
        anthropic: !!settings.getSecret('anthropic'),
        deepgram: !!settings.getSecret('deepgram'),
      },
      devMode: isDev,
    }),
    saveSettings: async (patch) => settings.save(patch),
    setSecret: async (name, value) => settings.setSecret(name, value),
    forgetKeys: async () => settings.forgetKeys(),
    verifySecret: async (name) => {
      const key = settings.getSecret(name);
      if (!key) return fail('no_key');
      if (name === 'anthropic') return attempt(() => new AiClient(key).verify());
      return (await checkDeepgramKey(key)) ? { ok: true, value: null } : fail('stt_refused');
    },

    startSession: async (config: StartConfig) => {
      const aiKey = settings.getSecret('anthropic');
      const sttKey = settings.getSecret('deepgram');
      if (!aiKey || !sttKey) return fail('no_key');
      if (current) await endSession('manual');
      resumable = null;
      // So that the browser does not clear the history when space runs low.
      void navigator.storage?.persist?.();
      const s = settings.get();
      const silenceSec =
        isDev && config.devSilenceSec ? config.devSilenceSec : s.silenceMinutes * 60;
      const c = new SessionController(config, {
        store,
        ai: new AiClient(aiKey),
        sttKey,
        createProvider: (o, h) => new DeepgramProvider(o, h),
        emit,
        autoEnd: {
          farewell: s.autoEndFarewell,
          silenceMs: s.autoEndSilence ? silenceSec * 1000 : null,
        },
        onAutoEnd: (reason) => void endSession(reason),
      });
      current = c;
      attachments.moveDraftsTo(c.meta.id);
      c.start();
      return { ok: true, value: c.meta };
    },
    stopSession: () => endSession('manual'),
    resumeSession: async (id, sources) => {
      const r = resumable;
      if (current || !r || r.controller.meta.id !== id || Date.now() > r.until || !store.meta(id))
        return fail('unknown');
      resumable = null;
      current = r.controller;
      return { ok: true, value: current.resume(sources) };
    },
    keepRecording: async () => current?.keepGoing(),
    endNow: async () => current?.endNow(),
    sendAudio: (source: Source, pcm: ArrayBuffer) => current?.audio(source, pcm),
    ask: async (text, quote, files) => current?.ask(text, quote, files),

    selectionAction: async (id, action, fragments) => {
      if (!fragments.length) return fail('unknown');
      if (current?.meta.id === id) {
        const c = current;
        return attempt(() => c.select(action, fragments));
      }
      const key = settings.getSecret('anthropic');
      const s = store.get(id);
      if (!key) return fail('no_key');
      if (!s) return fail('unknown');
      const ai = new AiClient(key);
      const files = new SessionFiles({ store, ai }, id, s.language);
      const chat = new SessionChat({ store, ai, emit }, id, s, files);
      // At the end of the call, so that the card goes below everything said during it.
      return attempt(() => chat.select(action, fragments, s.utterances, s.durationMs, s.speakers));
    },

    renameSpeaker: async (id, speaker) => {
      const tidy = { id: speaker.id, name: speaker.name.trim(), role: speaker.role.trim() };
      if (current?.meta.id === id) return current.renameSpeaker(tidy);
      store.nameSpeaker(id, tidy);
      emit({ type: 'session-updated', id });
    },
    setSpeaker: async (id, utteranceId, to) => {
      if (current?.meta.id === id) return current.setSpeaker(utteranceId, to);
      const s = store.get(id);
      if (!s) return;
      const used = [...speakerIds(s.utterances), ...s.speakers.map((x) => x.id)];
      store.setSpeaker(id, utteranceId, to === 'new' ? Math.max(-1, ...used) + 1 : to);
      emit({ type: 'session-updated', id });
    },

    addAttachment: (sessionId, file, inContext) => attachments.add(sessionId, file, inContext),
    listAttachments: async (sessionId) => attachments.list(sessionId),
    previewAttachment: (id) => attachments.preview(id),
    openAttachment: (id) => attachments.open(id),
    removeAttachment: async (id) => {
      const a = store.attachment(id);
      attachments.remove(id);
      if (a?.inContext && a.sessionId && a.sessionId === current?.meta.id)
        void current.filesChanged();
    },
    updateAttachment: async (id, { inContext, mode }) => {
      const a = store.attachment(id);
      if (!a) return;
      store.updateAttachment(id, { inContext: inContext ?? a.inContext, mode: mode ?? a.mode });
      emit({ type: 'attachments', sessionId: a.sessionId });
      if (a.sessionId && a.sessionId === current?.meta.id) void current.filesChanged();
    },

    listSessions: async (query) => store.list(query),
    getSession: async (id) => {
      const s = store.get(id);
      return s && { ...s, attachments: s.attachments.map(publicView) };
    },
    deleteSession: async (id) => {
      if (current?.meta.id !== id) store.delete(id);
    },
    summarizeSession: summarize,
    exportSession: async (id) => {
      const s = store.get(id);
      if (!s) return;
      const day = new Date(s.startedAt).toISOString().slice(0, 10);
      const name = `${day} ${s.title || 'MeetCue'}`.replace(/[\\/:*?"<>|]/g, '-');
      download(new Blob([toMarkdown(s)], { type: 'text/markdown' }), `${name}.md`);
    },
    exportAll: async () => {
      const day = new Date().toISOString().slice(0, 10);
      download(await exportHistory(store), `meetcue-history-${day}.json`);
    },
    importAll: async (file) => {
      try {
        const count = await importHistory(store, await file.text());
        await db.flush();
        return { ok: true, value: count };
      } catch {
        log('import_failed');
        return fail('bad_import');
      }
    },
  };
}
