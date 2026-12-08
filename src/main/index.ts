import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Notification,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG } from '../shared/config';
import { speakerIds } from '../shared/speakers';
import type {
  AddFile,
  AppEvent,
  Attachment,
  EndReason,
  ErrorCode,
  Result,
  SecretName,
  SelectionAction,
  SelectionFragment,
  SessionMeta,
  Settings,
  SettingsView,
  Source,
  Speaker,
  StartConfig,
} from '../shared/types';
import { AiClient, AiError } from './ai/client';
import { formatLines } from './ai/context';
import { AttachmentService, publicView } from './attachments/service';
import { initLogger, log } from './logger';
import { SessionChat } from './session/chat';
import { SessionFiles } from './session/files';
import { SessionController } from './session/controller';
import { toMarkdown } from './storage/markdown';
import { SessionStore } from './storage/sessions';
import { SettingsStore } from './storage/settings';
import { UtilityEmbedder, type VoiceEmbedder } from './speakers/embedder';
import { WavWriter } from './storage/wav';
import { deepgramBase, DeepgramProvider } from './stt/deepgram';

// Service URLs may be pointed at mocks in development only.
if (app.isPackaged) {
  delete process.env.MEETCUE_DEEPGRAM_URL;
  delete process.env.MEETCUE_ANTHROPIC_URL;
  delete process.env.MEETCUE_DIARIZATION;
} else if (process.env.MEETCUE_USER_DATA) {
  app.setPath('userData', process.env.MEETCUE_USER_DATA);
}

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(main);

function main(): void {
  const userData = app.getPath('userData');
  initLogger(userData);
  process.on('uncaughtException', (e) => log('uncaught', { name: e.name }));
  process.on('unhandledRejection', (e) =>
    log('unhandled', { name: e instanceof Error ? e.name : 'unknown' }),
  );

  const settings = new SettingsStore();
  const store = new SessionStore(join(userData, 'meetcue.db'));
  const recovered = store.recover();
  if (recovered) log('recovered_sessions', { count: recovered });
  const audioDir = join(userData, 'audio');
  const attachments = new AttachmentService(
    store,
    userData,
    join(__dirname, 'extract.js'),
    (sessionId) => emit({ type: 'attachments', sessionId }),
  );

  let win: BrowserWindow | null = null;
  let current: SessionController | null = null;
  /** A session that has ended by itself, for as long as the user may want it back. */
  let resumable: {
    controller: SessionController;
    until: number;
    cleanUp: NodeJS.Timeout;
  } | null = null;
  const isDev = !app.isPackaged || process.argv.includes('--dev-tools');
  const emit = (e: AppEvent) => {
    if (win && !win.isDestroyed()) win.webContents.send('event', e);
  };

  let loopback: Loopback = 'loopbackAllDevices';
  setUpPermissions(() => loopback);
  win = createWindow();
  app.on('second-instance', () => {
    win?.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting || !current) return;
    e.preventDefault();
    quitting = true;
    const c = current;
    current = null;
    void c.stop().finally(() => app.quit());
  });
  app.on('will-quit', () => store.close());

  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R) =>
    ipcMain.handle(channel, (_e, ...args) => fn(...(args as A)));

  handle('settings:get', (): SettingsView => ({
    ...settings.get(),
    hasKey: {
      anthropic: settings.hasSecret('anthropic'),
      deepgram: settings.hasSecret('deepgram'),
    },
    devMode: isDev,
    platform: process.platform,
  }));
  handle('settings:save', (patch: Partial<Settings>) => {
    const { minSilenceMinutes, maxSilenceMinutes } = CONFIG.autoEnd;
    const n = patch.silenceMinutes;
    const silenceMinutes =
      n === undefined || !Number.isFinite(n)
        ? undefined
        : Math.min(maxSilenceMinutes, Math.max(minSilenceMinutes, Math.round(n)));
    settings.save({ ...patch, silenceMinutes });
  });
  handle('secret:set', (name: SecretName, value: string): Result<null> =>
    settings.setSecret(name, value) ? { ok: true, value: null } : fail('unknown'),
  );
  handle('secret:verify', async (name: SecretName): Promise<Result<null>> => {
    const key = settings.getSecret(name);
    if (!key) return fail('no_key');
    return name === 'anthropic' ? attempt(() => new AiClient(key).verify()) : verifyDeepgram(key);
  });

  handle('mic:request', async (): Promise<boolean> => {
    if (process.platform !== 'darwin') return true;
    return systemPreferences.askForMediaAccess('microphone');
  });
  handle('system-audio:prepare', async (allOutputs: boolean) => {
    loopback = allOutputs ? 'loopbackAllDevices' : 'loopback';
    // getDisplayMedia requires a recent click, and there is none when headphones are put on.
    await win?.webContents.executeJavaScript('undefined', true);
  });
  handle('privacy:open', async (kind: 'system-audio' | 'microphone') => {
    const mac = kind === 'microphone' ? 'Privacy_Microphone' : 'Privacy_ScreenCapture';
    if (process.platform === 'darwin')
      await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${mac}`);
    else if (process.platform === 'win32')
      await shell.openExternal('ms-settings:privacy-microphone');
  });

  handle('session:start', async (config: StartConfig): Promise<Result<SessionMeta>> => {
    const aiKey = settings.getSecret('anthropic');
    const sttKey = settings.getSecret('deepgram');
    if (!aiKey || !sttKey) return fail('no_key');
    if (current) await endSession('manual');
    resumable = null;
    const s = settings.get();
    const silenceSec = isDev && config.devSilenceSec ? config.devSilenceSec : s.silenceMinutes * 60;
    current = new SessionController(config, {
      store,
      ai: new AiClient(aiKey),
      sttKey,
      createProvider: (o, h) => new DeepgramProvider(o, h),
      emit,
      audioDir: s.saveAudio ? audioDir : null,
      voices: createVoices(),
      autoEnd: {
        farewell: s.autoEndFarewell,
        silenceMs: s.autoEndSilence ? silenceSec * 1000 : null,
      },
      onAutoEnd: (reason) => void endSession(reason),
    });
    await attachments.moveDraftsTo(current.meta.id).catch(() => log('drafts_failed'));
    current.start();
    if (!CONFIG.speakers.enabled || process.env.MEETCUE_DIARIZATION === 'off')
      emit({ type: 'diarization-degraded' });
    return { ok: true, value: current.meta };
  });
  /** Every way to end a session, short of quitting, comes here. */
  async function endSession(reason: EndReason): Promise<string | null> {
    const c = current;
    if (!c) return null;
    current = null;
    const { id } = c.meta;
    await c.stop(reason);
    // The write-up takes a while; the session is already saved without it.
    void summarize(id);
    void attachments.dropUnsent(id);
    // Answers that are still being written need the files for a while.
    const cleanUp = setTimeout(() => void c.files.cleanUp(), 60_000);
    if (reason !== 'manual') {
      const resumableUntil = Date.now() + CONFIG.autoEnd.resumeMs;
      resumable = { controller: c, until: resumableUntil, cleanUp };
      emit({ type: 'session-ended', id, resumableUntil });
      if (win && !win.isDestroyed() && !win.isFocused()) notifyEnded(id);
    }
    return id;
  }

  function notifyEnded(id: string): void {
    if (!Notification.isSupported()) return;
    const text = app.getLocale().startsWith('ru')
      ? { title: 'Сессия сохранена', body: 'Похоже, встреча закончилась.', resume: 'Возобновить' }
      : { title: 'Session saved', body: 'The meeting seems to be over.', resume: 'Resume' };
    const n = new Notification({
      title: text.title,
      body: text.body,
      actions: [{ type: 'button', text: text.resume }],
    });
    const show = () => {
      win?.restore();
      win?.show();
    };
    n.on('click', show);
    n.on('action', () => {
      show();
      emit({ type: 'resume-requested', id });
    });
    n.show();
  }

  handle('session:stop', () => endSession('manual'));
  handle('auto-end:keep', () => current?.keepGoing());
  handle('auto-end:now', () => current?.endNow());
  handle('session:resume', (id: string, sources: Source[]): Result<number> => {
    const r = resumable;
    if (current || !r || r.controller.meta.id !== id || Date.now() > r.until || !store.meta(id))
      return fail('unknown');
    resumable = null;
    clearTimeout(r.cleanUp);
    current = r.controller;
    return { ok: true, value: current.resume(sources, createVoices()) };
  });
  ipcMain.on('audio', (_e, source: Source, pcm: ArrayBuffer) =>
    current?.audio(source, Buffer.from(pcm)),
  );
  handle(
    'chat:ask',
    (text: string, quote: string | null, files: { id: string; inContext: boolean }[]) =>
      current?.ask(text, quote, files),
  );

  handle('attachment:add', (sessionId: string | null, file: AddFile, inContext: boolean) =>
    attachments.add(sessionId, file, inContext),
  );
  handle('attachment:list', (sessionId: string | null) => attachments.list(sessionId));
  handle('attachment:preview', (id: string) => attachments.preview(id));
  handle('attachment:open', (id: string) => attachments.open(id));
  handle('attachment:remove', async (id: string) => {
    const a = store.attachment(id);
    await attachments.remove(id);
    if (a?.inContext && a.sessionId === current?.meta.id) void current?.filesChanged();
  });
  handle(
    'attachment:update',
    (id: string, { inContext, mode }: Partial<Pick<Attachment, 'inContext' | 'mode'>>) => {
      const a = store.attachment(id);
      if (!a) return;
      store.updateAttachment(id, {
        inContext: inContext ?? a.inContext,
        mode: mode ?? a.mode,
      });
      emit({ type: 'attachments', sessionId: a.sessionId });
      if (a.sessionId && a.sessionId === current?.meta.id) void current.filesChanged();
    },
  );

  handle(
    'chat:selection',
    async (
      id: string,
      action: SelectionAction,
      fragments: SelectionFragment[],
    ): Promise<Result<null>> => {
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
      const files = new SessionFiles({ store, ai, upload: false }, id, s.language);
      const chat = new SessionChat({ store, ai, emit }, id, s, files);
      // At the end of the call, so that the card goes below everything said during it.
      return attempt(() => chat.select(action, fragments, s.utterances, s.durationMs, s.speakers));
    },
  );

  handle('speaker:rename', (id: string, speaker: Speaker) => {
    const tidy = { id: speaker.id, name: speaker.name.trim(), role: speaker.role.trim() };
    if (current?.meta.id === id) return current.renameSpeaker(tidy);
    if (!store.meta(id)) return;
    store.nameSpeaker(id, tidy);
    emit({ type: 'session-updated', id });
  });
  handle('speaker:set', (id: string, utteranceId: string, to: number | 'new') => {
    if (current?.meta.id === id) return current.setSpeaker(utteranceId, to);
    const s = store.get(id);
    if (!s) return;
    const used = [...speakerIds(s.utterances), ...s.speakers.map((x) => x.id)];
    store.setSpeaker(id, utteranceId, to === 'new' ? Math.max(-1, ...used) + 1 : to);
    emit({ type: 'session-updated', id });
  });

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

  handle('history:list', (q: string) => store.list(q));
  handle('history:get', (id: string) => {
    const s = store.get(id);
    return s && { ...s, attachments: s.attachments.map(publicView) };
  });
  handle('history:summarize', summarize);
  handle('history:delete', (id: string) => {
    if (!store.meta(id) || current?.meta.id === id) return;
    store.delete(id);
    void attachments.deleteSession(id);
    for (const s of ['them', 'me']) rmSync(join(audioDir, `${id}-${s}.wav`), { force: true });
  });
  handle('history:export', async (id: string): Promise<boolean> => {
    const s = store.get(id);
    if (!s || !win) return false;
    const day = new Date(s.startedAt).toISOString().slice(0, 10);
    const name = `${day} ${s.title || 'MeetCue'}`.replace(/[\\/:*?"<>|]/g, '-');
    const r = await dialog.showSaveDialog(win, {
      defaultPath: join(app.getPath('documents'), `${name}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (r.canceled || !r.filePath) return false;
    writeFileSync(r.filePath, toMarkdown(s));
    return true;
  });

  handle('audio-test:save', (files: { source: Source; pcm: ArrayBuffer }[]): string => {
    const dir = join(userData, 'audio-test');
    mkdirSync(dir, { recursive: true });
    for (const f of files) {
      const w = new WavWriter(join(dir, f.source === 'me' ? 'me.wav' : 'them.wav'));
      w.write(Buffer.from(f.pcm));
      w.close();
    }
    void shell.openPath(dir);
    return dir;
  });
}

/** The voice model runs in a process of its own. Null if it cannot. */
function createVoices(): VoiceEmbedder | null | 'off' {
  if (!CONFIG.speakers.enabled || process.env.MEETCUE_DIARIZATION === 'off') return 'off';
  const model = app.isPackaged
    ? join(process.resourcesPath, 'models', 'voice.onnx')
    : join(app.getAppPath(), 'resources', 'models', 'voice.onnx');
  // A missing model makes the process exit, which is reported like any other failure.
  return new UtilityEmbedder(join(__dirname, 'voices.js'), model);
}

function fail(error: ErrorCode): { ok: false; error: ErrorCode } {
  return { ok: false, error };
}

async function attempt(fn: () => Promise<void>): Promise<Result<null>> {
  try {
    await fn();
    return { ok: true, value: null };
  } catch (e) {
    return fail(e instanceof AiError ? e.code : 'unknown');
  }
}

async function verifyDeepgram(key: string): Promise<Result<null>> {
  try {
    const r = await fetch(`${deepgramBase().http}/v1/auth/token`, {
      headers: { Authorization: `Token ${key}` },
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return { ok: true, value: null };
    return fail(r.status === 401 || r.status === 403 ? 'invalid_key' : 'unknown');
  } catch {
    return fail('network');
  }
}

/**
 * 'loopback' is the default output only. 'loopbackAllDevices' is whatever the computer plays on any
 * output. Electron passes it on to Chromium, but does not list it in its types.
 */
type Loopback = 'loopback' | 'loopbackAllDevices';

function setUpPermissions(loopback: () => Loopback): void {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  // We only want the system audio, but getDisplayMedia insists on a video source. On macOS our own
  // window serves as a dummy one, so that the Screen Recording permission is not needed.
  ses.setDisplayMediaRequestHandler((request, callback) => {
    const audio = loopback() as 'loopback';
    if (process.platform === 'darwin' && request.frame) {
      callback({ video: request.frame, audio });
      return;
    }
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const video = sources[0];
        callback(video ? { video, audio } : {});
      })
      .catch(() => callback({}));
  });
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 420,
    minHeight: 520,
    title: 'MeetCue',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      // Audio must keep flowing while the call app is in front.
      backgroundThrottling: false,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const dev = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && dev) void win.loadURL(dev);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}
