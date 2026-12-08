import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';

/** Scroll area that follows new content until the user scrolls up. */
export function Feed(p: {
  /** Changes whenever the content does. */
  dep: unknown;
  /** Follow from the start, and offer a button to catch up. */
  live: boolean;
  /** Hold still for now, then catch up. */
  paused?: boolean;
  /** When this changes, go to the end and follow. */
  followKey?: unknown;
  /** When this changes, stop following. */
  releaseKey?: unknown;
  children: ReactNode;
}) {
  const { dep, live, paused = false, followKey, releaseKey } = p;
  const ref = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(live);
  const keys = useRef({ followKey, releaseKey });
  const toEnd = useCallback(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    if (stuck && !paused) toEnd();
  }, [dep, stuck, paused, toEnd]);
  useLayoutEffect(() => {
    if (followKey !== keys.current.followKey) setStuck(true);
    if (releaseKey !== keys.current.releaseKey) setStuck(false);
    keys.current = { followKey, releaseKey };
  }, [followKey, releaseKey]);
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={ref}
        className="h-full overflow-y-auto px-4 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          setStuck(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
        }}
      >
        {p.children}
      </div>
      {live && !stuck && (
        <button
          type="button"
          onClick={() => setStuck(true)}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-line bg-panel px-4 py-1.5 text-sm font-medium shadow-md"
        >
          {t('toLatest')}
        </button>
      )}
    </div>
  );
}
