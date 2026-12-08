import { useEffect, useState } from 'react';
import type { AppEvent } from '../../../shared/types';
import { locale, t } from '../i18n';
import { Button, Icon, IconButton } from './ui';

export type Ending = Extract<AppEvent, { type: 'auto-end' }>;

function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** "5 minutes", "20 seconds", declined as the language requires. */
function span(sec: number): string {
  const [n, unit] = sec % 60 ? [sec, 'second'] : [sec / 60, 'minute'];
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
}

/** The session is about to end by itself. */
export function EndingBanner({ ending }: { ending: Ending }) {
  const left = Math.max(0, Math.ceil((ending.endsAt - useNow()) / 1000));
  const why =
    ending.reason === 'auto_farewell'
      ? t('seemsOver')
      : t('silenceFor').replace('{span}', span(ending.silenceSec));
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b-2 border-accent bg-accent-soft px-4 py-3"
    >
      <span className="min-w-0 flex-1 basis-60 font-medium tabular-nums">
        {why} {t('endsIn').replace('{n}', String(left))}
      </span>
      <Button primary onClick={() => void window.api.keepRecording()}>
        {t('keepRecording')}
      </Button>
      <Button onClick={() => void window.api.endNow()}>{t('endNow')}</Button>
    </div>
  );
}

/** The session has ended by itself; for a while it can be taken up again. */
export function ResumeToast(p: {
  until: number;
  busy: boolean;
  onResume: () => void;
  onClose: () => void;
}) {
  if (useNow() >= p.until && !p.busy) return null;
  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 z-20 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-line bg-panel py-2 pr-2 pl-4 shadow-lg"
    >
      <span className="font-medium">{t('sessionSaved')}</span>
      <Button primary disabled={p.busy} onClick={p.onResume}>
        {t(p.busy ? 'starting' : 'resume')}
      </Button>
      <IconButton label={t('close')} onClick={p.onClose}>
        <Icon name="close" size={16} />
      </IconButton>
    </div>
  );
}
