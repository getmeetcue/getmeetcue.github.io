import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ErrorCode, SessionFull, SessionMeta } from '../../shared/types';
import { Chip } from '../components/attachments';
import { SessionPanes } from '../components/panes';
import { ThemeMenu } from '../components/ThemeMenu';
import { Button, clock, Icon, IconButton } from '../components/ui';
import { locale, t } from '../i18n';
import { upsert } from '../live';

const when = (ms: number) =>
  new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

const useSessionUpdates = (reload: () => void) =>
  useEffect(() => window.api.onEvent((e) => e.type === 'session-updated' && reload()), [reload]);

export function History(p: {
  onBack: () => void;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SessionMeta[] | null>(null);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads((n) => n + 1), []);
  useSessionUpdates(reload);
  useEffect(() => {
    let stale = false;
    const id = setTimeout(
      () => void window.api.listSessions(query).then((r) => !stale && setItems(r)),
      query ? 150 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [query, reloads]);

  return (
    <main className="mx-auto flex h-full max-w-3xl flex-col gap-4 p-5">
      <div className="flex items-center gap-2">
        <IconButton label={t('back')} onClick={p.onBack}>
          <Icon name="back" />
        </IconButton>
        <h1 className="text-lg font-semibold">{t('history')}</h1>
        <ThemeMenu className="ml-auto" />
      </div>
      <input
        type="search"
        value={query}
        aria-label={t('searchHistory')}
        placeholder={t('searchHistory')}
        onChange={(e) => setQuery(e.target.value)}
        className="rounded-lg border border-line bg-panel px-3 py-2"
      />
      {items && !items.length && (
        <p className="text-muted">{t(query ? 'nothingFound' : 'noSessions')}</p>
      )}
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        {items?.map((s) => (
          <li key={s.id} className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => p.onOpen(s.id)}
              className="min-w-0 flex-1 rounded-lg px-2 py-3 text-left hover:bg-accent-soft"
            >
              <div className="truncate font-medium">{s.title || when(s.startedAt)}</div>
              <div className="text-sm text-muted">
                {when(s.startedAt)} · {clock(s.durationMs)} · {t(s.meetingType)}
                {ended(s)}
              </div>
            </button>
            <Button
              onClick={() => {
                if (!confirm(t('confirmDelete'))) return;
                p.onDeleted(s.id);
                void window.api.deleteSession(s.id).then(reload);
              }}
            >
              {t('delete')}
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
}

/** Says so if a session has ended by itself. */
const ended = (s: SessionMeta) =>
  s.endReason && s.endReason !== 'manual' ? ` · ${t(s.endReason)}` : '';

export function SessionView(p: { id: string; onBack: () => void; onDeleted: () => void }) {
  const { id, onBack } = p;
  const [s, setSession] = useState<SessionFull | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorCode | null>(null);
  const load = useCallback(() => void window.api.getSession(id).then(setSession), [id]);
  useEffect(load, [load]);
  useSessionUpdates(load);
  useEffect(
    () =>
      window.api.onEvent((e) => {
        if (e.type === 'chat' && e.sessionId === id)
          setSession((x) => x && { ...x, chat: upsert(x.chat, e.item) });
      }),
    [id],
  );
  const lines = s?.utterances;
  const utterances = useMemo(() => lines?.map((u) => ({ ...u, interim: '' })) ?? [], [lines]);

  if (!s) return null;
  const summarize = async () => {
    setBusy(true);
    const r = await window.api.summarizeSession(id);
    setError(r.ok ? null : r.error);
    setBusy(false);
  };
  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <IconButton label={t('back')} onClick={onBack}>
          <Icon name="back" />
        </IconButton>
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="truncate font-semibold">{s.title || when(s.startedAt)}</h1>
          <p className="text-xs text-muted">
            {when(s.startedAt)} · {clock(s.durationMs)} · {s.language.toUpperCase()} ·{' '}
            {t(s.meetingType)}
            {ended(s)}
          </p>
        </div>
        {!s.summary && s.utterances.length > 0 && (
          <Button disabled={busy} onClick={() => void summarize()}>
            {t(busy ? 'makingSummary' : 'makeSummary')}
          </Button>
        )}
        <Button onClick={() => void window.api.exportSession(id)}>{t('export')}</Button>
        <Button
          onClick={() => {
            if (confirm(t('confirmDelete'))) {
              p.onDeleted();
              void window.api.deleteSession(id).then(onBack);
            }
          }}
        >
          {t('delete')}
        </Button>
        <ThemeMenu className="ml-auto" />
      </header>
      {error && <p className="px-4 py-2 text-sm text-danger">{t(`err_${error}`)}</p>}
      {(s.summary || s.context.trim() || s.attachments.length > 0) && (
        <div className="max-h-[35%] space-y-2 overflow-y-auto border-b border-line px-5 py-3 select-text">
          {s.summary && (
            <details open>
              <summary className="font-semibold">{t('summary')}</summary>
              <ul className="list-disc pl-5">
                {s.summary.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
              {s.summary.actionItems.length > 0 && (
                <>
                  <h2 className="mt-2 font-semibold">{t('actionItems')}</h2>
                  <ul className="list-disc pl-5">
                    {s.summary.actionItems.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                </>
              )}
            </details>
          )}
          {s.attachments.length > 0 && (
            <details open>
              <summary className="font-semibold">
                {t('files')}: {s.attachments.length}
              </summary>
              <div className="mt-1 flex flex-wrap gap-2">
                {s.attachments.map((a) => (
                  <Chip key={a.id} a={a} />
                ))}
              </div>
            </details>
          )}
          {s.context.trim() && (
            <details>
              <summary className="font-semibold">{t('context')}</summary>
              <p className="whitespace-pre-wrap">{s.context}</p>
            </details>
          )}
        </div>
      )}
      <SessionPanes
        sessionId={id}
        utterances={utterances}
        speakers={s.speakers}
        attachments={s.attachments}
        chat={s.chat}
        live={false}
        onError={setError}
      />
    </div>
  );
}
