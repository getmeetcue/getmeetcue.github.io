import { useEffect, useState } from 'react';
import { CONFIG } from '../../shared/config';
import type { Settings, SettingsView } from '../../shared/types';
import { isReal } from '../audio/devices';
import { t } from '../i18n';
import { setTheme, THEMES, type ThemeChoice, useTheme } from '../theme';
import { KeyFields } from './keys';
import { Button, Dialog } from './ui';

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
  const [message, setMessage] = useState('');
  const theme = useTheme();

  const toggle = (
    key: 'listenMic' | 'autoEndFarewell' | 'autoEndSilence' | 'notify',
    onChange = (on: boolean) => save({ [key]: on }),
  ) => (
    <label className="flex items-center justify-between gap-4">
      <span className="text-sm font-medium">{t(key)}</span>
      <input
        type="checkbox"
        role="switch"
        checked={s[key]}
        onChange={(e) => onChange(e.target.checked)}
        className="size-5 shrink-0 accent-accent"
      />
    </label>
  );
  const setNotify = async (on: boolean) => {
    if (on && Notification.permission !== 'granted') {
      // Asked for only now that it is wanted.
      on = (await Notification.requestPermission()) === 'granted';
      if (!on) setMessage(t('notifyDenied'));
    }
    save({ notify: on });
  };
  const importHistory = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const r = await window.api.importAll(file);
      setMessage(r.ok ? `${t('imported')} ${r.value}` : t(`err_${r.error}`));
    };
    input.click();
  };
  return (
    <Dialog title={t('settings')} onClose={p.onClose}>
      <div className="space-y-4">
        <KeyFields settings={s} highlight={p.highlight} onChange={p.onChange} />
        <label className="flex items-center justify-between gap-4 border-t border-line pt-4">
          <span className="text-sm font-medium">{t('theme')}</span>
          <select
            value={theme}
            onChange={(e) => setTheme(e.target.value as ThemeChoice)}
            className="rounded-lg border border-line bg-bg px-3 py-1.5"
          >
            {THEMES.map((c) => (
              <option key={c} value={c}>
                {t(`theme_${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 border-t border-line pt-4">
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
        {'Notification' in window && toggle('notify', (on) => void setNotify(on))}
        <section className="space-y-2 border-t border-line pt-4">
          <h3 className="text-sm font-medium">{t('historyData')}</h3>
          <p className="text-xs text-muted">{t('historyWhere')}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void window.api.exportAll()}>{t('exportAll')}</Button>
            <Button onClick={importHistory}>{t('importAll')}</Button>
          </div>
        </section>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </Dialog>
  );
}
