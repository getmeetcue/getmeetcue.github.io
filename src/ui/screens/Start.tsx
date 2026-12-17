import { type ReactNode, useEffect, useState } from 'react';
import type { SettingsView } from '../../shared/types';
import { KeyFields } from '../components/keys';
import { ThemeMenu } from '../components/ThemeMenu';
import { Button, Icon, IconButton } from '../components/ui';
import { t } from '../i18n';

const Page = ({ children }: { children: ReactNode }) => (
  <>
    <ThemeMenu className="fixed! top-3 right-3" />
    <main className="mx-auto flex min-h-full max-w-xl flex-col justify-center gap-5 p-6">
      {children}
    </main>
  </>
);

/** Instead of the app, when it cannot run here. */
export function Blocked({ why }: { why: 'browser' | 'old' | 'mobile' | 'other-tab' | 'storage' }) {
  return (
    <Page>
      <h1 className="text-2xl font-semibold">{t(`blocked_${why}`)}</h1>
      <p className="text-muted">{t(`blocked_${why}_help`)}</p>
      {why === 'other-tab' && (
        <Button primary className="self-start" onClick={() => location.reload()}>
          {t('tryAgain')}
        </Button>
      )}
    </Page>
  );
}

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer"
    className="font-medium text-accent underline underline-offset-2"
  >
    {children}
  </a>
);

/** The first thing a new user sees: how to get the keys. */
export function Welcome(p: { settings: SettingsView; onChange: () => void; onDone: () => void }) {
  const { hasKey } = p.settings;
  const step = 'flex gap-4';
  const number =
    'flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-on-accent';
  return (
    <Page>
      <div>
        <h1 className="text-2xl font-semibold">{t('welcome')}</h1>
        <p className="mt-1 text-muted">{t('welcomeWhy')}</p>
      </div>
      <ol className="space-y-4">
        <li className={step}>
          <span className={number}>1</span>
          <p>
            {t('stepAnthropic')}{' '}
            <Link href="https://platform.claude.com/settings/keys">platform.claude.com</Link>
          </p>
        </li>
        <li className={step}>
          <span className={number}>2</span>
          <p>
            {t('stepDeepgram')}{' '}
            <Link href="https://console.deepgram.com/signup">console.deepgram.com</Link>
          </p>
        </li>
        <li className={step}>
          <span className={number}>3</span>
          <p>{t('stepPaste')}</p>
        </li>
      </ol>
      <KeyFields settings={p.settings} highlight={false} onChange={p.onChange} />
      <p className="rounded-xl bg-accent-soft p-4 text-sm">{t('privacyShort')}</p>
      <Button
        primary
        className="self-start py-2"
        disabled={!hasKey.anthropic || !hasKey.deepgram}
        onClick={p.onDone}
      >
        {t('begin')}
      </Button>
    </Page>
  );
}

/** Chrome's own dialog, drawn: which tab of it to take and where the sound switch is. */
export function SharePicture({ kind }: { kind: 'tab' | 'screen' }) {
  const tabs = [t('pickTab'), t('pickWindow'), t('pickScreen')];
  const active = kind === 'tab' ? 0 : 2;
  return (
    <svg viewBox="0 0 320 190" role="img" aria-label={t('sharePicture')} className="w-full">
      <rect x="1" y="1" width="318" height="188" rx="10" fill="var(--panel)" stroke="var(--line)" />
      {tabs.map((label, i) => (
        <g key={label}>
          <text
            x={56 + i * 104}
            y="28"
            textAnchor="middle"
            fontSize="11"
            fontWeight={i === active ? 700 : 400}
            fill={i === active ? 'var(--accent)' : 'var(--muted)'}
          >
            {label}
          </text>
          {i === active && (
            <rect x={14 + i * 104} y="36" width="84" height="3" rx="1.5" fill="var(--accent)" />
          )}
        </g>
      ))}
      <line x1="0" x2="320" y1="40" y2="40" stroke="var(--line)" />
      <rect x="16" y="52" width="288" height="84" rx="6" fill="var(--bg)" stroke="var(--line)" />
      <rect
        x="26"
        y="62"
        width={kind === 'tab' ? 170 : 110}
        height={kind === 'tab' ? 14 : 62}
        rx="4"
        fill="var(--accent-soft)"
        stroke="var(--accent)"
      />
      {kind === 'tab' &&
        [86, 106].map((y) => (
          <rect key={y} x="26" y={y} width="130" height="10" rx="4" fill="var(--line)" />
        ))}
      <rect
        x="12"
        y="144"
        width="210"
        height="36"
        rx="8"
        fill="none"
        stroke="var(--danger)"
        strokeWidth="2.5"
      />
      <rect x="22" y="154" width="28" height="16" rx="8" fill="var(--accent)" />
      <circle cx="42" cy="162" r="6" fill="var(--on-accent)" />
      <text x="56" y="165.5" fontSize="10" fill="var(--text)">
        {t(kind === 'tab' ? 'alsoTabAudio' : 'alsoSystemAudio')}
      </text>
      <rect x="230" y="150" width="78" height="24" rx="12" fill="var(--accent)" />
      <text x="269" y="165.5" textAnchor="middle" fontSize="10" fill="var(--on-accent)">
        {t('share')}
      </text>
    </svg>
  );
}

export function SoundHelp() {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {(['tab', 'screen'] as const).map((kind) => (
        <section key={kind} className="space-y-2">
          <h3 className="font-semibold">{t(`sound_${kind}`)}</h3>
          <SharePicture kind={kind} />
          <p className="text-sm text-muted">{t(`sound_${kind}_help`)}</p>
        </section>
      ))}
    </div>
  );
}

declare const __BUILD__: string;

/** A newer version of the site has been published while this tab was open. */
export function UpdateToast() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const check = async () => {
      try {
        const r = await fetch('../version.json', { cache: 'no-store' });
        const { build } = (await r.json()) as { build: string };
        if (r.ok && build !== __BUILD__) setReady(true);
      } catch {
        // offline, say
      }
    };
    const onShow = () => !document.hidden && void check();
    const id = setInterval(() => void check(), 15 * 60_000);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, []);
  if (!ready) return null;
  return (
    <div
      role="status"
      className="fixed top-4 left-1/2 z-20 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-line bg-panel py-2 pr-2 pl-4 shadow-lg"
    >
      <span className="font-medium">{t('newVersion')}</span>
      <Button primary onClick={() => location.reload()}>
        {t('update')}
      </Button>
      <IconButton label={t('close')} onClick={() => setReady(false)}>
        <Icon name="close" size={16} />
      </IconButton>
    </div>
  );
}
