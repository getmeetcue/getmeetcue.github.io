import { useEffect, useRef, useState } from 'react';
import { CONFIG } from '../../../shared/config';
import type { SecretName, Settings, SettingsView, Source } from '../../../shared/types';
import { Capture, CaptureError, type CaptureState } from '../audio/capture';
import { isReal } from '../audio/devices';
import { t } from '../i18n';
import { Button, Dialog, LevelMeter } from './ui';

function KeyField(p: {
  name: SecretName;
  label: string;
  saved: boolean;
  highlight: boolean;
  onChange: () => void;
}) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = p.highlight && !p.saved && !value;

  const save = async (v: string) => {
    const r = await window.api.setSecret(p.name, v);
    if (!r.ok) setState({ text: t(`err_${r.error}`), bad: true });
    else setValue('');
    p.onChange();
    return r.ok;
  };
  const check = async () => {
    setBusy(true);
    setState(null);
    if (!value.trim() || (await save(value))) {
      const r = await window.api.verifySecret(p.name);
      setState(
        r.ok ? { text: t('verified'), bad: false } : { text: t(`err_${r.error}`), bad: true },
      );
    }
    setBusy(false);
  };

  return (
    <div className="space-y-1">
      <label className="text-sm font-medium" htmlFor={`key-${p.name}`}>
        {p.label}
      </label>
      <div className="flex gap-2">
        <input
          id={`key-${p.name}`}
          type="password"
          autoComplete="off"
          value={value}
          aria-invalid={missing}
          placeholder={p.saved ? `•••••••• ${t('keySaved')}` : t('keyPlaceholder')}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value.trim() && void save(value)}
          className={`min-w-0 flex-1 rounded-lg border bg-bg px-3 py-1.5 ${missing ? 'border-danger ring-2 ring-danger' : 'border-line'}`}
        />
        <Button disabled={busy || (!p.saved && !value.trim())} onClick={() => void check()}>
          {t(busy ? 'verifying' : 'verify')}
        </Button>
        {p.saved && <Button onClick={() => void save('')}>{t('remove')}</Button>}
      </div>
      {missing && <p className="text-sm text-danger">{t('keyRequired')}</p>}
      {state && (
        <p className={`text-sm ${state.bad ? 'text-danger' : 'text-accent'}`}>{state.text}</p>
      )}
    </div>
  );
}

function AudioTest({ settings }: { settings: SettingsView }) {
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [state, setState] = useState<CaptureState | null>(null);
  const capture = useRef<Capture | null>(null);
  const timer = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      capture.current?.stop();
    },
    [],
  );

  const run = async () => {
    const chunks: Record<Source, ArrayBuffer[]> = { them: [], me: [] };
    const c = new Capture(
      {
        mode: 'normal',
        useMic: true,
        manualMic: { id: settings.micDeviceId, label: settings.micLabel },
        file: null,
      },
      {
        onChunk: (s, pcm) => chunks[s].push(pcm),
        onSilence: () => undefined,
        onState: setState,
        onNotice: () => undefined,
      },
    );
    capture.current = c;
    setRunning(true);
    setMessage('');
    try {
      const sources = await c.start();
      timer.current = window.setTimeout(() => {
        c.stop();
        setRunning(false);
        const files = sources.map(async (source) => ({
          source,
          pcm: await new Blob(chunks[source]).arrayBuffer(),
        }));
        void Promise.all(files)
          .then(window.api.saveAudioTest)
          .then(() => setMessage(t('audioTestDone')));
      }, 10_000);
    } catch (e) {
      setRunning(false);
      const mic = e instanceof CaptureError && e.kind === 'mic';
      setMessage(
        t(
          mic
            ? 'micDenied'
            : settings.platform === 'darwin'
              ? 'captureHelp_darwin'
              : 'captureHelp_other',
        ),
      );
    }
  };
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <Button disabled={running} onClick={() => void run()}>
        {t(running ? 'audioTestRunning' : 'audioTest')}
      </Button>
      {running && (
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <LevelMeter source="them" label={t('them')} device={state?.names.them} />
          <LevelMeter source="me" label={t('me')} device={state?.names.me} />
        </div>
      )}
      {message && <p className="text-sm text-muted">{message}</p>}
    </div>
  );
}

export function SettingsDialog(p: {
  settings: SettingsView;
  highlight: boolean;
  onChange: () => void;
  onClose: () => void;
}) {
  const s = p.settings;
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    void navigator.mediaDevices
      .enumerateDevices()
      .then((all) => setMics(all.filter((d) => d.kind === 'audioinput' && d.label && isReal(d))));
  }, []);
  // Found by its label if its id has changed; kept in the list while it is unplugged.
  const chosen =
    mics.find((m) => m.deviceId === s.micDeviceId) ?? mics.find((m) => m.label === s.micLabel);
  const selected = chosen?.deviceId ?? s.micDeviceId;
  const save = (patch: Partial<Settings>) => void window.api.saveSettings(patch).then(p.onChange);
  const toggle = (key: 'listenMic' | 'saveAudio' | 'autoEndFarewell' | 'autoEndSilence') => (
    <label className="flex items-center justify-between gap-4">
      <span className="text-sm font-medium">{t(key)}</span>
      <input
        type="checkbox"
        role="switch"
        checked={s[key]}
        onChange={(e) => save({ [key]: e.target.checked })}
        className="size-5 accent-accent"
      />
    </label>
  );
  return (
    <Dialog title={t('settings')} onClose={p.onClose}>
      <div className="space-y-4">
        {(['anthropic', 'deepgram'] as const).map((name) => (
          <KeyField
            key={name}
            name={name}
            label={t(`${name}Key`)}
            saved={s.hasKey[name]}
            highlight={p.highlight}
            onChange={p.onChange}
          />
        ))}
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('microphone')}</span>
          <select
            value={selected}
            onChange={(e) => {
              const mic = mics.find((m) => m.deviceId === e.target.value);
              save({ micDeviceId: e.target.value, micLabel: mic?.label ?? '' });
            }}
            className="w-full rounded-lg border border-line bg-bg px-3 py-1.5"
          >
            <option value="">{t('defaultDevice')}</option>
            {selected && !chosen && (
              <option value={selected}>
                {s.micLabel || t('microphone')} ({t('notConnected')})
              </option>
            )}
            {mics.map((m) => (
              <option key={m.deviceId} value={m.deviceId}>
                {m.label}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted">{t('bluetoothHint')}</span>
        </label>
        {toggle('listenMic')}
        {toggle('saveAudio')}
        {toggle('autoEndFarewell')}
        {toggle('autoEndSilence')}
        {s.autoEndSilence && (
          <label className="flex items-center justify-between gap-4 pl-4">
            <span className="text-sm">{t('silenceMinutes')}</span>
            <input
              type="number"
              min={CONFIG.autoEnd.minSilenceMinutes}
              max={CONFIG.autoEnd.maxSilenceMinutes}
              defaultValue={s.silenceMinutes}
              key={s.silenceMinutes}
              onBlur={(e) => {
                const { minSilenceMinutes: min, maxSilenceMinutes: max } = CONFIG.autoEnd;
                const n = e.target.value ? Math.round(Number(e.target.value)) : s.silenceMinutes;
                const silenceMinutes = Math.max(min, Math.min(max, n));
                e.target.value = String(silenceMinutes);
                save({ silenceMinutes });
              }}
              className="w-20 rounded-lg border border-line bg-bg px-2 py-1"
            />
          </label>
        )}
        <AudioTest settings={s} />
      </div>
    </Dialog>
  );
}
