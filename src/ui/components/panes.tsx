import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { answerText, type Card, type Part, type PartLabels, parseCard } from '../../shared/card';
import type {
  Attachment,
  ChatItem,
  ErrorCode,
  LiveUtterance,
  SelectionAction,
  SelectionFragment,
  Speaker,
} from '../../shared/types';
import { askedBy, speakerIds } from '../../shared/speakers';
import { t } from '../i18n';
import {
  AttachButton,
  Chip,
  ContextPanel,
  DropZone,
  pasteInto,
  type Pending,
  PendingFiles,
} from './attachments';
import { Feed } from './Feed';
import {
  SelectionToolbar,
  showFragments,
  useTranscriptSelection,
  UTTERANCE_ATTR,
} from './selection';
import {
  colorOf,
  nameOf,
  type Point,
  type Said,
  SpeakerMenu,
  type SpeakerMenuState,
} from './speakers';
import { Button, clock, CopyButton, Icon, IconButton, Md } from './ui';

interface RowActions {
  quote?: (text: string) => void;
  rename: (speaker: number, at: Point) => void;
  reassign: (u: LiveUtterance, at: Point) => void;
}

const Row = memo(function Row(p: {
  u: LiveUtterance;
  who: string;
  color: string;
  actions: RowActions;
}) {
  const { u, who, color, actions } = p;
  const { speaker } = u;
  const quote = actions.quote && (() => actions.quote!((u.text || u.interim).trim()));
  const label = 'font-semibold text-left truncate';
  return (
    <div
      onClick={quote}
      onContextMenu={(e) => {
        if (u.source !== 'them' || !u.text) return;
        e.preventDefault();
        actions.reassign(u, { x: e.clientX, y: e.clientY });
      }}
      className={`rounded-lg px-2 py-1.5 ${quote ? 'group hover:bg-accent-soft' : ''}`}
    >
      <div className="flex items-baseline gap-2 text-xs select-none">
        {u.source === 'me' || speaker === null ? (
          <span className={label} style={{ color }}>
            {who}
          </span>
        ) : (
          <button
            type="button"
            title={t('renameSpeaker')}
            style={{ color }}
            className={`${label} hover:underline`}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              actions.rename(speaker, { x: r.left, y: r.bottom + 4 });
            }}
          >
            {who}
          </button>
        )}
        <span className="text-muted tabular-nums">{clock(u.tMs)}</span>
        {quote && (
          <button
            type="button"
            className="ml-auto shrink-0 text-accent opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          >
            {t('askAi')}
          </button>
        )}
      </div>
      <div {...{ [UTTERANCE_ATTR]: u.id }} className="cursor-text">
        {u.text} {u.interim && <span className="text-muted italic">{u.interim}</span>}
      </div>
    </div>
  );
});

/** A request to show where a card comes from. A new object each time. */
export interface Jump {
  fragments: SelectionFragment[];
}

export function TranscriptPane(p: {
  utterances: LiveUtterance[];
  live: boolean;
  jump: Jump | null;
  sessionId: string;
  speakers: Speaker[];
  onQuote?: (text: string) => void;
  onAction: (action: SelectionAction, fragments: SelectionFragment[]) => void;
}) {
  const { onQuote, jump } = p;
  const box = useRef<HTMLDivElement>(null);
  const { shown, picked, selecting, dismissed, clear } = useTranscriptSelection(box, p.utterances);

  // Selecting text ends in a click as well, which must not quote the line.
  const quote = useCallback(
    (text: string) => {
      if (!dismissed.current && getSelection()?.isCollapsed !== false) onQuote?.(text);
    },
    [onQuote, dismissed],
  );
  const latest = useRef(shown);
  useLayoutEffect(() => {
    latest.current = shown;
  });
  useLayoutEffect(() => {
    if (jump && box.current) showFragments(box.current, latest.current, jump.fragments);
  }, [jump]);

  const [menu, setMenu] = useState<SpeakerMenuState | null>(null);
  const actions = useMemo<RowActions>(
    () => ({
      quote: onQuote && quote,
      rename: (speaker, at) => setMenu({ kind: 'rename', speaker, at }),
      reassign: (u, at) => setMenu({ kind: 'reassign', utteranceId: u.id, speaker: u.speaker, at }),
    }),
    [onQuote, quote],
  );
  const ids = speakerIds(shown);
  const several = ids.length > 1;
  return (
    <>
      <Feed dep={shown} live={p.live} paused={selecting} releaseKey={jump}>
        {!shown.length && <p className="px-2 text-muted">{t('transcriptEmpty')}</p>}
        <div ref={box}>
          {shown.map((u) => (
            <Row
              key={u.id}
              u={u}
              who={nameOf(u, p.speakers, several)}
              color={colorOf(u, p.speakers, several)}
              actions={actions}
            />
          ))}
        </div>
      </Feed>
      {menu && (
        <SpeakerMenu
          key={JSON.stringify(menu)}
          menu={menu}
          sessionId={p.sessionId}
          ids={ids}
          speakers={p.speakers}
          onClose={() => setMenu(null)}
        />
      )}
      {picked && (
        <SelectionToolbar
          ranges={picked.ranges}
          viewport={() => box.current?.parentElement}
          onAction={(action) => {
            p.onAction(action, picked.fragments);
            clear();
          }}
        />
      )}
    </>
  );
}

const labels = (): PartLabels => ({
  start: t('startWith'),
  example: t('example'),
  close: t('closeWith'),
  practice: t('practice'),
});

function Answer({ parts }: { parts: Part[] }) {
  const l = labels();
  return (
    <div className="space-y-1.5 text-lg leading-snug">
      {parts.map((p, i) =>
        p.kind === 'point' ? (
          <div key={i} className="flex gap-2">
            <span className="text-muted">•</span>
            <div className="min-w-0">
              <Md text={p.text} />
            </div>
          </div>
        ) : p.kind === 'text' ? (
          <Md key={i} text={p.text} />
        ) : (
          <div key={i}>
            <span className="text-xs font-semibold text-muted">{l[p.kind]}</span>
            <Md text={p.text} />
          </div>
        ),
      )}
    </div>
  );
}

/** Questions to ask first, then the answer. Cards of version 0.1 keep their own form. */
function CardBody({ card }: { card: Card }) {
  if (card.variants.length) return <Variants card={card} />;
  return (
    <div className="space-y-3">
      {card.clarify.length > 0 && (
        <section aria-label={t('clarifyBlock')}>
          <h4 className="mb-1 text-xs font-semibold text-muted">{t('clarifyBlock')}</h4>
          <ul className="space-y-1.5">
            {card.clarify.map((q, i) => (
              <li
                key={i}
                className="flex items-start justify-between gap-3 rounded-lg border border-line px-3 py-1.5"
              >
                <div className="min-w-0 text-[17px] leading-snug">
                  <Md text={q} />
                </div>
                <CopyButton text={q} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {card.answer.length > 0 && (
        <section aria-label={t('answerBlock')} className="rounded-lg bg-accent-soft px-3 py-2">
          <div className="mb-1 flex justify-between gap-3">
            <h4 className="text-xs font-semibold text-muted">{t('answerBlock')}</h4>
            <CopyButton text={answerText(card.answer, labels())} />
          </div>
          <Answer parts={card.answer} />
        </section>
      )}
    </div>
  );
}

const TypeLabel = ({ card }: { card: Card }) =>
  card.type && (
    <span className="rounded-full border border-line px-1.5">{t(`type_${card.type}`)}</span>
  );

/** Version 0.1: short, detailed, clarify. */
function Variants({ card }: { card: Card }) {
  return (
    <div className="space-y-3">
      {card.variants.map((v, i) => (
        <section key={i} className="rounded-lg bg-accent-soft px-3 py-2">
          <div className="mb-0.5 flex justify-between gap-3">
            <span className="text-xs font-semibold text-muted">{t(v.kind)}</span>
            <CopyButton text={v.text} />
          </div>
          <div className="text-lg leading-snug">
            <Md text={v.text} />
          </div>
        </section>
      ))}
    </div>
  );
}

function Suggestion({ item, asker }: { item: ChatItem; asker: string }) {
  const card = parseCard(item.text);
  return (
    <article className="rounded-xl border-2 border-accent bg-panel p-4">
      <header className="mb-3">
        <div className="flex gap-2 text-xs text-muted">
          <span className="font-semibold text-accent">{t('hint')}</span>
          {asker && <span className="font-semibold">{asker}</span>}
          <span className="tabular-nums">{clock(item.tMs)}</span>
          <TypeLabel card={card} />
        </div>
        <h3 className="text-base font-semibold">{card.title || '…'}</h3>
      </header>
      <CardBody card={card} />
      {item.error && <p className="mt-2 text-sm text-danger">{t(`err_${item.error}`)}</p>}
    </article>
  );
}

/** Two lines at most until expanded. A click on the text shows it in the transcript. */
function Quote(p: { fragments: SelectionFragment[]; names: string[]; onJump: () => void }) {
  const { fragments, names, onJump } = p;
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (open || !ref.current) return;
    const el = ref.current.firstElementChild!;
    const watch = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1));
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  return (
    <div className="border-b border-line bg-line/40 px-4 py-2 text-sm">
      <button
        ref={ref}
        type="button"
        title={t('showInTranscript')}
        onClick={onJump}
        className="block w-full text-left hover:underline"
      >
        <span className={open ? 'block' : 'line-clamp-2'}>
          {fragments.map((f, i) => (
            <span key={i} className="block">
              {fragments.length > 1 && <b>{names[i]}: </b>}
              {f.text}
            </span>
          ))}
        </span>
      </button>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 text-xs text-muted hover:text-text"
        >
          {t(open ? 'showLess' : 'showMore')}
        </button>
      )}
    </div>
  );
}

/** The result of "Explain" or "Reply" on selected text. */
function SelectionCard(p: { item: ChatItem; names: string[]; onJump: (j: Jump) => void }) {
  const { item, names, onJump } = p;
  const fragments = item.fragments ?? [];
  const card = item.kind === 'reply' ? parseCard(item.text) : null;
  return (
    <article className="overflow-hidden rounded-xl border border-dashed border-muted bg-panel">
      <Quote fragments={fragments} names={names} onJump={() => onJump({ fragments })} />
      <div className="space-y-2 p-4">
        <div className="flex gap-2 text-xs text-muted">
          <span className="rounded-full border border-muted px-2 font-semibold">
            {t(item.kind === 'reply' ? 'replyCard' : 'explanationCard')}
          </span>
          <span className="tabular-nums">{clock(fragments[0]?.tMs ?? item.tMs)}</span>
          {card && <TypeLabel card={card} />}
        </div>
        {!item.text && item.status === 'streaming' && <p className="text-muted">{t('thinking')}</p>}
        {item.text &&
          (card ? (
            <>
              <h3 className="text-base font-semibold">{card.title}</h3>
              <CardBody card={card} />
            </>
          ) : (
            <div className="text-[17px]">
              <Md text={item.text} />
            </div>
          ))}
        {item.error && <p className="text-sm text-danger">{t(`err_${item.error}`)}</p>}
      </div>
    </article>
  );
}

const ChatRow = memo(function ChatRow(p: {
  item: ChatItem;
  files: Attachment[];
  asker: string;
  /** Who said each of the fragments, one per line. */
  names: string;
  onJump: (j: Jump) => void;
}) {
  const { item } = p;
  if (item.kind === 'suggestion') return <Suggestion item={item} asker={p.asker} />;
  if (item.kind === 'explain' || item.kind === 'reply')
    return <SelectionCard item={item} names={p.names.split('\n')} onJump={p.onJump} />;
  if (item.kind === 'question')
    return (
      <div className="ml-auto w-fit max-w-[85%] rounded-xl bg-line px-3 py-2 select-text">
        {item.quote && (
          <p className="mb-1 border-l-2 border-muted pl-2 text-sm text-muted">{item.quote}</p>
        )}
        {p.files.length > 0 && (
          <div className="mb-1 flex flex-wrap gap-1">
            {p.files.map((a) => (
              <Chip key={a.id} a={a} />
            ))}
          </div>
        )}
        {item.text}
      </div>
    );
  return (
    <div className="px-1 text-[17px]">
      {item.text ? (
        <Md text={item.text} />
      ) : (
        item.status === 'streaming' && <span className="text-muted">{t('thinking')}</span>
      )}
      {item.error && <p className="text-sm text-danger">{t(`err_${item.error}`)}</p>}
    </div>
  );
});

const NO_FILES: Attachment[] = [];
function filesOf(item: ChatItem, all: Attachment[]): Attachment[] {
  return item.attachments ? all.filter((a) => item.attachments!.includes(a.id)) : NO_FILES;
}

export function ChatPane(p: {
  items: ChatItem[];
  live: boolean;
  composer?: ReactNode;
  attachments: Attachment[];
  nameOf: (u: Said) => string;
  askerOf: (item: ChatItem) => string;
  onJump: (j: Jump) => void;
}) {
  // What the user asked for is brought into view; hints that come by themselves are not.
  const asked = p.items.findLast((c) => c.kind !== 'suggestion' && c.kind !== 'answer');
  return (
    <>
      <Feed dep={p.items} live={p.live} followKey={asked?.id}>
        {!p.items.length && p.live && <p className="text-muted">{t('chatEmpty')}</p>}
        <div className="space-y-4">
          {p.items.map((c) => (
            <ChatRow
              key={c.id}
              item={c}
              files={filesOf(c, p.attachments)}
              asker={c.kind === 'suggestion' ? p.askerOf(c) : ''}
              names={(c.fragments ?? []).map(p.nameOf).join('\n')}
              onJump={p.onJump}
            />
          ))}
        </div>
      </Feed>
      {p.composer}
    </>
  );
}

export function Composer(p: {
  quote: string | null;
  onQuote: (q: null) => void;
  pending: Pending;
}) {
  const { quote, onQuote, pending } = p;
  const [text, setText] = useState('');
  // Files for the context need no question; files for one question do.
  const onlyContext = pending.files.length > 0 && pending.files.every((f) => f.inContext);
  const canSend = !pending.intake.busy && (!!text.trim() || onlyContext);
  const send = () => {
    const q = text.trim();
    if (!canSend) return;
    void window.api.ask(
      q,
      quote,
      pending.files.map(({ a, inContext }) => ({ id: a.id, inContext })),
    );
    pending.clear();
    setText('');
    onQuote(null);
  };
  return (
    <div className="border-t border-line p-3">
      {quote && (
        <div className="mb-2 flex items-start gap-2 rounded-lg bg-accent-soft px-3 py-1 text-sm">
          <span className="line-clamp-2 flex-1 py-1">{quote}</span>
          <IconButton label={t('removeQuote')} onClick={() => onQuote(null)}>
            <Icon name="close" size={14} />
          </IconButton>
        </div>
      )}
      <PendingFiles pending={pending} />
      <div className="flex items-end gap-2">
        <AttachButton intake={pending.intake} />
        <textarea
          value={text}
          rows={Math.min(4, text.split('\n').length)}
          aria-label={t('askPlaceholder')}
          placeholder={t('askPlaceholder')}
          onChange={(e) => setText(e.target.value)}
          onPaste={pasteInto(pending.intake)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          className="flex-1 resize-none rounded-lg border border-line bg-panel px-3 py-2"
        />
        <Button primary className="py-2.5" onClick={send} disabled={!canSend}>
          {t('send')}
        </Button>
      </div>
    </div>
  );
}

/** Side by side, or tabs when the window is narrow. */
export function SessionPanes(p: {
  sessionId: string;
  utterances: LiveUtterance[];
  chat: ChatItem[];
  live: boolean;
  composer?: ReactNode;
  speakers: Speaker[];
  attachments: Attachment[];
  pending?: Pending;
  onQuote?: (text: string) => void;
  onError: (e: ErrorCode) => void;
}) {
  const [tab, setTab] = useState<'left' | 'right'>('right');
  const [jump, setJump] = useState<Jump | null>(null);
  const onJump = useCallback((j: Jump) => {
    setTab('left');
    setJump(j);
  }, []);
  const onAction = (action: SelectionAction, fragments: SelectionFragment[]) => {
    setTab('right');
    void window.api
      .selectionAction(p.sessionId, action, fragments)
      .then((r) => !r.ok && p.onError(r.error));
  };
  const several = speakerIds(p.utterances).length > 1;
  const chatName = (u: Said) => nameOf(u, p.speakers, several);
  const askerOf = (item: ChatItem) => {
    const u = askedBy(item, p.utterances);
    return u ? chatName(u) : '';
  };
  const pane = (id: 'left' | 'right', extra: string) =>
    `min-h-0 min-w-0 flex-1 flex-col md:flex ${tab === id ? 'flex' : 'hidden'} ${extra}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" className="flex border-b border-line md:hidden">
        {(['left', 'right'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 border-b-2 py-2 text-sm font-medium ${
              tab === id ? 'border-accent' : 'border-transparent text-muted'
            }`}
          >
            {t(id === 'left' ? 'transcript' : 'ai')}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1">
        <section
          aria-label={t('transcript')}
          className={pane('left', 'md:border-r md:border-line')}
        >
          <TranscriptPane
            utterances={p.utterances}
            live={p.live}
            jump={jump}
            sessionId={p.sessionId}
            speakers={p.speakers}
            onQuote={p.onQuote}
            onAction={onAction}
          />
        </section>
        <section aria-label={t('ai')} className={pane('right', 'md:flex-[1.3]')}>
          <DropZone intake={p.pending?.intake ?? null} className="flex min-h-0 flex-1 flex-col">
            {p.live && <ContextPanel items={p.attachments} />}
            <ChatPane
              items={p.chat}
              live={p.live}
              composer={p.composer}
              attachments={p.attachments}
              nameOf={chatName}
              askerOf={askerOf}
              onJump={onJump}
            />
          </DropZone>
        </section>
      </div>
    </div>
  );
}
