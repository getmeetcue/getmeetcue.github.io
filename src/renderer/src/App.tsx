import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppEvent, ErrorCode, Result, SettingsView, Source } from '../../shared/types';
import { Capture, CaptureError, type CaptureState, type DeviceNotice } from './audio/capture';
import { SettingsDialog } from './components/SettingsDialog';
import { Button, Dialog } from './components/ui';
import { t } from './i18n';
import { loadLive, resetLive, setLiveSession } from './live';
import { type Ending, ResumeToast } from './components/autoEnd';
import { Call, type CallInfo } from './screens/Call';
import { History, SessionView } from './screens/History';
import { Prep, type PrepValues } from './screens/Prep';

type Screen =
  | { name: 'prep' }
  | { name: 'call'; info: CallInfo }
  | { name: 'history' }
  | { name: 'session'; id: string };

type Problem =
  { kind: 'system'; values: PrepValues } | { kind: 'mic' } | { kind: 'start'; error: ErrorCode };

const NO_DEVICES: CaptureState = { names: { them: '', me: '' }, lost: null };

export function App() {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'prep' });
  const [dialog, setDialog] = useState<'settings' | 'missing-key' | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [silent, setSilent] = useState(false);
  const [devices, setDevices] = useState<CaptureState>(NO_DEVICES);
  const [notice, setNotice] = useState<DeviceNotice | null>(null);
  const capture = useRef<Capture | null>(null);

  const reload = useCallback(() => window.api.getSettings().then(setSettings), []);
  useEffect(() => void reload(), [reload]);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [resumable, setResumable] = useState<{ id: string; until: number } | null>(null);
  const [lastCall, setLastCall] = useState<CallInfo | null>(null);
  const onEvent = useRef<(e: AppEvent) => void>(() => undefined);
  useEffect(() => window.api.onEvent((e) => onEvent.current(e)), []);
  if (!settings) return null;

  const openCapture = (values: PrepValues, micOnly: boolean) => {
    setBusy(true);
    setProblem(null);
    setSilent(false);
    setNotice(null);
    setEnding(null);
    const c = new Capture(
      {
        mode: micOnly ? 'mic-only' : 'normal',
        useMic: settings.listenMic,
        manualMic: { id: settings.micDeviceId, label: settings.micLabel },
        file: values.file,
      },
      {
        onChunk: (source, pcm) => capture.current === c && window.api.sendAudio(source, pcm),
        onSilence: setSilent,
        onState: setDevices,
        onNotice: setNotice,
      },
    );
    return c;
  };

  /** Runs `begin` once audio is being captured, and cleans up if that fails. */
  const record = async (
    values: PrepValues,
    micOnly: boolean,
    begin: (sources: Source[]) => Promise<Result<{ id: string; startedAt: number }>>,
  ) => {
    const c = openCapture(values, micOnly);
    try {
      const sources = await c.start();
      const r = await begin(sources);
      if (!r.ok) {
        c.stop();
        setProblem({ kind: 'start', error: r.error });
        return;
      }
      capture.current = c;
      setResumable(null);
      const { id: sessionId, startedAt } = r.value;
      const info = { ...values, sessionId, startedAt, micOnly, hasMic: sources.includes('me') };
      setLastCall(info);
      setScreen({ name: 'call', info });
    } catch (e) {
      c.stop();
      if (!(e instanceof CaptureError)) setProblem({ kind: 'start', error: 'unknown' });
      else setProblem(e.kind === 'system' ? { kind: 'system', values } : { kind: 'mic' });
    } finally {
      setBusy(false);
    }
  };

  const start = (values: PrepValues, micOnly = false) => {
    if (!settings.hasKey.anthropic || !settings.hasKey.deepgram) return setDialog('missing-key');
    return record(values, micOnly, async (sources) => {
      resetLive();
      const { language, meetingType, context, devSilenceSec } = values;
      await window.api.saveSettings({ language, context });
      const r = await window.api.startSession({
        language,
        meetingType,
        context,
        sources,
        devSilenceSec,
      });
      if (r.ok) setLiveSession(r.value.id);
      return r;
    });
  };

  const resume = (id: string) => {
    if (!lastCall || busy || capture.current) return;
    return record(lastCall, lastCall.micOnly, async (sources) => {
      const saved = await window.api.getSession(id);
      if (saved) loadLive(saved);
      const r = await window.api.resumeSession(id, sources);
      return r.ok ? { ok: true, value: { id, startedAt: Date.now() - r.value } } : r;
    });
  };

  /** The session is over, whoever has ended it. */
  const leaveCall = async (id: string) => {
    capture.current?.stop();
    capture.current = null;
    setEnding(null);
    await reload();
    setBusy(false);
    setScreen({ name: 'session', id });
  };

  const stop = async () => {
    setBusy(true);
    capture.current?.stop();
    const id = await window.api.stopSession();
    // Otherwise it has just ended by itself, and an event will follow.
    if (id) await leaveCall(id);
  };

  onEvent.current = (e) => {
    if (e.type === 'auto-end') setEnding(e);
    else if (e.type === 'auto-end-cancelled') setEnding(null);
    else if (e.type === 'resume-requested') void resume(e.id);
    else if (e.type === 'session-ended') {
      setResumable({ id: e.id, until: e.resumableUntil });
      void leaveCall(e.id);
    }
  };

  const back = (to: Screen) => void reload().then(() => setScreen(to));

  return (
    <>
      {screen.name === 'prep' && (
        <Prep
          settings={settings}
          starting={busy}
          onStart={(v) => void start(v)}
          onHistory={() => setScreen({ name: 'history' })}
          onSettings={() => setDialog('settings')}
        />
      )}
      {screen.name === 'call' && (
        <Call
          info={screen.info}
          stopping={busy}
          silent={silent}
          capture={devices}
          notice={notice}
          onNoticeDone={() => setNotice(null)}
          ending={ending}
          showConsent={!settings.consentShown}
          onConsent={() => void window.api.saveSettings({ consentShown: true }).then(reload)}
          onDismissSilence={() => setSilent(false)}
          onReopen={(kind) => void capture.current?.reopen(kind)}
          onStop={() => void stop()}
        />
      )}
      {screen.name === 'history' && (
        <History
          onBack={() => back({ name: 'prep' })}
          onOpen={(id) => setScreen({ name: 'session', id })}
          onDeleted={(id) => setResumable((r) => (r?.id === id ? null : r))}
        />
      )}
      {screen.name === 'session' && (
        <SessionView
          id={screen.id}
          onBack={() => back({ name: 'history' })}
          onDeleted={() => setResumable((r) => (r?.id === screen.id ? null : r))}
        />
      )}

      {resumable && screen.name !== 'call' && (
        <ResumeToast
          key={resumable.id}
          until={resumable.until}
          busy={busy}
          onResume={() => void resume(resumable.id)}
          onClose={() => setResumable(null)}
        />
      )}

      {dialog && (
        <SettingsDialog
          settings={settings}
          highlight={dialog === 'missing-key'}
          onChange={() => void reload()}
          onClose={() => setDialog(null)}
        />
      )}
      {problem && (
        <Dialog
          key={problem.kind}
          title={t(problem.kind === 'system' ? 'captureFailed' : 'start')}
          onClose={() => setProblem(null)}
        >
          <div className="space-y-4">
            {problem.kind === 'system' && (
              <>
                <p>
                  {t(settings.platform === 'darwin' ? 'captureHelp_darwin' : 'captureHelp_other')}
                </p>
                <p className="text-muted">{t('micOnlyHelp')}</p>
              </>
            )}
            {problem.kind === 'mic' && <p>{t('micDenied')}</p>}
            {problem.kind === 'start' && <p>{t(`err_${problem.error}`)}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {problem.kind === 'system' && (
                <Button onClick={() => void start(problem.values, true)}>{t('useMicOnly')}</Button>
              )}
              {problem.kind !== 'start' && settings.platform !== 'linux' && (
                <Button
                  primary
                  onClick={() =>
                    void window.api.openPrivacySettings(
                      problem.kind === 'mic' ? 'microphone' : 'system-audio',
                    )
                  }
                >
                  {t('openSystemSettings')}
                </Button>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
