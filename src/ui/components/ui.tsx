import {
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { Source } from '../../shared/types';
import { levels } from '../audio/capture';
import { t } from '../i18n';

export function Button({
  primary,
  className = '',
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  const look = primary
    ? 'bg-accent text-on-accent border-accent'
    : 'bg-panel border-line hover:border-muted';
  return (
    <button
      type="button"
      className={`rounded-lg border px-3 py-1.5 text-sm font-medium whitespace-nowrap disabled:opacity-50 ${look} ${className}`}
      {...p}
    />
  );
}

export function IconButton(
  p: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: Ref<HTMLButtonElement> },
) {
  const { label, ...rest } = p;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="rounded-lg p-2 text-muted hover:text-text disabled:opacity-50"
      {...rest}
    />
  );
}

const PATHS = {
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  clip: 'M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7',
  theme: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 3v18M12 7.5h5M12 12h6.5M12 16.5h5',
};
export function Icon({ name, size = 20 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Segmented<T extends string>(p: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={p.label}
      className="inline-flex rounded-lg border border-line"
    >
      {p.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === p.value}
          onClick={() => p.onChange(o.value)}
          className={`rounded-[7px] px-4 py-1.5 text-sm font-medium ${
            o.value === p.value ? 'bg-accent text-on-accent' : 'text-muted hover:text-text'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Dialog(p: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-label={p.title}
      onClose={p.onClose}
      className={`m-auto ${p.wide ? 'w-[min(44rem,calc(100vw-2rem))]' : 'w-[min(30rem,calc(100vw-2rem))]'} rounded-xl border border-line bg-panel p-5 text-text backdrop:bg-scrim`}
    >
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">{p.title}</h2>
        <IconButton label={t('close')} onClick={() => ref.current?.close()}>
          <Icon name="close" />
        </IconButton>
      </div>
      {p.children}
    </dialog>
  );
}

export function Banner({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-warn-bg px-4 py-2 text-sm text-warn-text"
    >
      <span className="min-w-0 flex-1 basis-60">{children}</span>
      {actions}
    </div>
  );
}

/** Updates the DOM directly on each frame, so that meters do not re-render React. */
export function LevelMeter(p: { source: Source; label: string; device?: string }) {
  const { source, label, device } = p;
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id = 0;
    let shown = 0;
    const tick = () => {
      const db = 20 * Math.log10(levels[source] + 1e-6);
      const target = Math.max(0, Math.min(1, (db + 60) / 55));
      shown = Math.max(target, shown * 0.9);
      if (bar.current) bar.current.style.transform = `scaleX(${shown})`;
      id = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(id);
  }, [source]);
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <span className="max-w-56 truncate" title={device}>
        {device ? `${label}: ${device}` : label}
      </span>
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-line">
        <div
          ref={bar}
          className="h-full origin-left bg-accent"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>
    </div>
  );
}

/** Goes away by itself. Give it a new `key` for each message. */
export function Toast({ text, onDone }: { text: string; onDone: () => void }) {
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const id = setTimeout(() => done.current(), 5000);
    return () => clearTimeout(id);
  }, []);
  return (
    <div
      role="status"
      className="pointer-events-none fixed top-16 left-1/2 z-20 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-lg bg-text px-4 py-2 text-sm text-bg shadow-lg"
    >
      {text}
    </div>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="shrink-0 text-xs text-muted hover:text-text"
      onClick={() => {
        void navigator.clipboard.writeText(text.replaceAll('**', ''));
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? t('copied') : t('copy')}
    </button>
  );
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

/** The small part of Markdown that the prompts ask for: bold, code, bullets, headings. */
export function Md({ text }: { text: string }) {
  return (
    <div className="space-y-1.5 select-text">
      {text
        .split('\n')
        .filter((l) => l.trim())
        .map((line, i) => {
          const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
          if (bullet)
            return (
              <div key={i} className="flex gap-2">
                <span className="text-muted">•</span>
                <span className="min-w-0">{inline(bullet[1]!)}</span>
              </div>
            );
          const heading = /^#+\s+(.*)$/.exec(line);
          return heading ? (
            <p key={i} className="font-semibold">
              {inline(heading[1]!)}
            </p>
          ) : (
            <p key={i}>{inline(line)}</p>
          );
        })}
    </div>
  );
}

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
