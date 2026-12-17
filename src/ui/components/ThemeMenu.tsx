import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { setTheme, THEMES, useTheme } from '../theme';
import { Icon, IconButton } from './ui';

/** Marks controls that a selection in the transcript survives. */
export const KEEPS_SELECTION = 'data-keeps-selection';

/** The theme button of every screen. Nothing on the page loses focus, selection or scroll to it. */
export function ThemeMenu({ className = '' }: { className?: string }) {
  const choice = useTheme();
  const close = () => {
    setOpen(false);
    if (byKeyboard.current) button.current?.focus();
  };
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const byKeyboard = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (byKeyboard.current) box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    // Opened with the mouse, the menu has no focus: Esc is caught before anyone else sees it,
    // so that it does not also drop the selection in the transcript.
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) items[(at + move + items.length) % items.length]?.focus();
    else if (e.key === 'Home') items[0]?.focus();
    else if (e.key === 'End') items.at(-1)?.focus();
    else if (e.key === 'Tab') return close();
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={box}
      className={`relative ${className}`}
      {...{ [KEEPS_SELECTION]: '' }}
      // The press neither moves the focus nor touches the selection.
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
    >
      <IconButton
        ref={button}
        label={t('theme')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          byKeyboard.current = e.detail === 0;
          setOpen((o) => !o);
        }}
      >
        <Icon name="theme" />
      </IconButton>
      {open && (
        <div
          role="menu"
          aria-label={t('theme')}
          className="absolute top-full right-0 z-30 mt-1 w-48 rounded-lg border border-line bg-panel p-1 text-text shadow-lg"
        >
          {THEMES.map((c) => (
            <button
              key={c}
              type="button"
              role="menuitemradio"
              aria-checked={c === choice}
              tabIndex={-1}
              onClick={() => {
                setTheme(c);
                close();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent-soft focus-visible:bg-accent-soft"
            >
              <span aria-hidden="true" className="w-4 font-bold text-accent">
                {c === choice ? '✓' : ''}
              </span>
              {t(`theme_${c}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
