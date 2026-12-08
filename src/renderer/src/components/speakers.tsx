import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { givenName, speakerName } from '../../../shared/speakers';
import type { Speaker, Utterance } from '../../../shared/types';
import { t } from '../i18n';
import { Button } from './ui';

export interface Point {
  x: number;
  y: number;
}
export type Said = Pick<Utterance, 'source' | 'speaker'>;

const COLORS = 8;

export function nameOf(u: Said, speakers: Speaker[], several: boolean): string {
  return speakerName(u, speakers, several, {
    me: t('me'),
    them: t('them'),
    speaker: t('speaker'),
  });
}

export function colorOf(u: Said, speakers: Speaker[], several: boolean): string {
  if (u.source === 'me') return 'var(--me)';
  if (u.speaker === null) return several ? 'var(--muted)' : 'var(--accent)';
  if (!several && !givenName(speakers, u.speaker)) return 'var(--accent)';
  return `var(--spk-${u.speaker % COLORS})`;
}

export type SpeakerMenuState =
  | { kind: 'rename'; speaker: number; at: Point }
  | { kind: 'reassign'; utteranceId: string; speaker: number | null; at: Point };

/** Names a speaker, or corrects who said a line. */
export function SpeakerMenu(p: {
  menu: SpeakerMenuState;
  sessionId: string;
  ids: number[];
  speakers: Speaker[];
  onClose: () => void;
}) {
  const { menu, onClose } = p;
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    const fit = (v: number, size: number, max: number) => Math.max(8, Math.min(v, max - size - 8));
    el.style.left = `${fit(menu.at.x, el.offsetWidth, innerWidth)}px`;
    el.style.top = `${fit(menu.at.y, el.offsetHeight, innerHeight)}px`;
    el.querySelector<HTMLElement>('input, button')?.focus();
  }, [menu]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const assign = (to: number | 'new') => {
    if (menu.kind === 'reassign') void window.api.setSpeaker(p.sessionId, menu.utteranceId, to);
    onClose();
  };
  const item = 'block w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent-soft';
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t(menu.kind === 'rename' ? 'renameSpeaker' : 'otherSpeaker')}
      className="fixed z-20 max-h-[80vh] w-60 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-lg"
    >
      {menu.kind === 'rename' ? (
        <RenameForm
          current={p.speakers.find((s) => s.id === menu.speaker)}
          onSave={(name, role) => {
            void window.api.renameSpeaker(p.sessionId, { id: menu.speaker, name, role });
            onClose();
          }}
        />
      ) : (
        <>
          <p className="px-3 py-1.5 text-xs font-semibold text-muted">{t('otherSpeaker')}</p>
          {p.ids
            .filter((id) => id !== menu.speaker)
            .map((id) => (
              <button
                key={id}
                type="button"
                className={item}
                style={{ color: `var(--spk-${id % COLORS})` }}
                onClick={() => assign(id)}
              >
                {nameOf({ source: 'them', speaker: id }, p.speakers, true)}
              </button>
            ))}
          <button type="button" className={item} onClick={() => assign('new')}>
            {t('newSpeaker')}
          </button>
        </>
      )}
    </div>
  );
}

function RenameForm(p: {
  current: Speaker | undefined;
  onSave: (name: string, role: string) => void;
}) {
  const [name, setName] = useState(p.current?.name ?? '');
  const [role, setRole] = useState(p.current?.role ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    p.onSave(name, role);
  };
  const field = 'w-full rounded-md border border-line bg-bg px-2 py-1 text-sm';
  return (
    <form onSubmit={submit} className="space-y-2 p-2">
      <input
        value={name}
        maxLength={60}
        aria-label={t('speakerName')}
        placeholder={t('speakerName')}
        onChange={(e) => setName(e.target.value)}
        className={field}
      />
      <input
        value={role}
        maxLength={60}
        aria-label={t('speakerRole')}
        placeholder={t('speakerRole')}
        onChange={(e) => setRole(e.target.value)}
        className={field}
      />
      <Button primary type="submit" className="w-full">
        {t('save')}
      </Button>
    </form>
  );
}
