import { useEffect, useState } from 'react';
import type { SttStatus } from '../../shared/types';
import type { CaptureState, DeviceNotice } from '../audio/capture';
import { useAttachments, usePending } from '../components/attachments';
import { type Ending, EndingBanner } from '../components/autoEnd';
import { Composer, SessionPanes } from '../components/panes';
import { ThemeMenu } from '../components/ThemeMenu';
import { Banner, Button, clock, LevelMeter, Toast } from '../components/ui';
import { t } from '../i18n';
import { dismissNotSaved, setAiError, useLive } from '../live';
import type { PrepValues } from './Prep';

export interface CallInfo extends PrepValues {
  sessionId: string;
  startedAt: number;
  micOnly: boolean;
  hasMic: boolean;
}

function Timer({ from }: { from: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="flex items-center gap-2 font-semibold tabular-nums">
      <span className="size-2.5 rounded-full bg-danger" />
      {clock(Math.max(0, now - from))}
    </span>
  );
}

export function Call(p: {
  info: CallInfo;
  stopping: boolean;
  silent: boolean;
  capture: CaptureState;
  notice: DeviceNotice | null;
  onNoticeDone: () => void;
  ending: Ending | null;
  showConsent: boolean;
  onConsent: () => void;
  onReopen: (kind: 'system' | 'mic') => void;
  onDismissSilence: () => void;
  onStop: () => void;
}) {
  const live = useLive();
  const { names, lost } = p.capture;
  const pending = usePending(p.info.sessionId);
  const files = useAttachments(p.info.sessionId);
  const [quote, setQuote] = useState<string | null>(null);
  const states = Object.values(live.stt);
  const has = (s: SttStatus) => states.find((x) => x.status === s);
  const failed = has('failed');

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-panel px-4 py-2">
        <Timer from={p.info.startedAt} />
        <LevelMeter source="them" label={t('them')} device={names.them || t('noDevice')} />
        {p.info.hasMic && (
          <LevelMeter source="me" label={t('me')} device={names.me || t('noDevice')} />
        )}
        <span className="text-xs text-muted">
          {p.info.language.toUpperCase()} · {t(p.info.meetingType)}
        </span>
        <ThemeMenu className="ml-auto" />
        <button
          type="button"
          disabled={p.stopping}
          onClick={p.onStop}
          className="rounded-lg border border-danger px-4 py-1.5 text-sm font-semibold text-danger disabled:opacity-50"
        >
          {t(p.stopping ? 'stopping' : 'stop')}
        </button>
      </header>
      {p.ending && <EndingBanner ending={p.ending} />}
      {p.showConsent && (
        <Banner actions={<Button onClick={p.onConsent}>{t('gotIt')}</Button>}>
          {t('consent')}
        </Banner>
      )}
      {p.info.micOnly && <Banner>{t('micOnlyBanner')}</Banner>}
      {p.notice && (
        <Toast
          key={JSON.stringify(p.notice)}
          text={`${t(p.notice.kind === 'fallback' ? 'micFallback' : 'switchedTo')} ${p.notice.name}`}
          onDone={p.onNoticeDone}
        />
      )}
      {lost === 'mic' && (
        <Banner actions={<Button onClick={() => p.onReopen('mic')}>{t('reconnect')}</Button>}>
          {t('micLost')}
        </Banner>
      )}
      {lost === 'system' && (
        <Banner
          actions={
            <>
              <Button primary onClick={() => p.onReopen('system')}>
                {t('reconnectSound')}
              </Button>
              <Button onClick={p.onStop}>{t('endAndSave')}</Button>
            </>
          }
        >
          {t('systemLost')}
        </Banner>
      )}
      {p.silent && !lost && (
        <Banner
          actions={
            <>
              <Button onClick={() => p.onReopen('system')}>{t('chooseAgain')}</Button>
              <Button onClick={p.onDismissSilence}>{t('dismiss')}</Button>
            </>
          }
        >
          {t('noSystemSound')}
        </Banner>
      )}
      {failed ? (
        <Banner>
          {t('sttFailed')} {t(`err_${failed.error ?? 'unknown'}`)}
        </Banner>
      ) : has('reconnecting') ? (
        <Banner>{t('sttReconnecting')}</Banner>
      ) : has('connecting') ? (
        <Banner>{t('sttConnecting')}</Banner>
      ) : null}
      {live.notSaved && (
        <Banner actions={<Button onClick={dismissNotSaved}>{t('dismiss')}</Button>}>
          {t('notSaved')}
        </Banner>
      )}
      {live.aiError && (
        <Banner actions={<Button onClick={() => setAiError(null)}>{t('dismiss')}</Button>}>
          {t('ai')}: {t(`err_${live.aiError}`)}
        </Banner>
      )}
      <SessionPanes
        sessionId={p.info.sessionId}
        utterances={live.utterances}
        speakers={live.speakers}
        chat={live.chat}
        live
        pending={pending}
        composer={<Composer quote={quote} onQuote={setQuote} pending={pending} />}
        attachments={files}
        onQuote={setQuote}
        onError={setAiError}
      />
    </div>
  );
}
