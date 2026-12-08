import { useState } from 'react';
import type { SecretName, SettingsView } from '../../shared/types';
import { t } from '../i18n';
import { Button } from './ui';

function KeyField(p: {
  name: SecretName;
  saved: boolean;
  highlight: boolean;
  onChange: () => void;
}) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = p.highlight && !p.saved && !value;

  const save = async (v: string) => {
    await window.api.setSecret(p.name, v);
    setValue('');
    p.onChange();
  };
  const check = async () => {
    setBusy(true);
    setState(null);
    if (value.trim()) await save(value);
    const r = await window.api.verifySecret(p.name);
    setState(r.ok ? { text: t('verified'), bad: false } : { text: t(`err_${r.error}`), bad: true });
    setBusy(false);
  };
  return (
    <div className="space-y-1">
      <label className="text-sm font-medium" htmlFor={`key-${p.name}`}>
        {t(`${p.name}Key`)}
      </label>
      <div className="flex gap-2">
        <input
          id={`key-${p.name}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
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
      </div>
      {missing && <p className="text-sm text-danger">{t('keyRequired')}</p>}
      {state && (
        <p className={`text-sm ${state.bad ? 'text-danger' : 'text-accent'}`}>{state.text}</p>
      )}
    </div>
  );
}

export function KeyFields(p: { settings: SettingsView; highlight: boolean; onChange: () => void }) {
  const { hasKey, rememberKeys } = p.settings;
  return (
    <div className="space-y-4">
      {(['anthropic', 'deepgram'] as const).map((name) => (
        <KeyField
          key={name}
          name={name}
          saved={hasKey[name]}
          highlight={p.highlight}
          onChange={p.onChange}
        />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={rememberKeys}
            onChange={(e) =>
              void window.api.saveSettings({ rememberKeys: e.target.checked }).then(p.onChange)
            }
            className="size-4 accent-accent"
          />
          {t('rememberKeys')}
        </label>
        {(hasKey.anthropic || hasKey.deepgram) && (
          <Button onClick={() => void window.api.forgetKeys().then(p.onChange)}>
            {t('forgetKeys')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted">{t('keysWhere')}</p>
    </div>
  );
}
