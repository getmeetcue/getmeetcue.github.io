import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LiveUtterance, SelectionAction, SelectionFragment } from '../../../shared/types';
import { t } from '../i18n';

/** Marks the element that holds the text of an utterance, and nothing else. */
export const UTTERANCE_ATTR = 'data-utterance';

interface Picked {
  fragments: SelectionFragment[];
  ranges: Range[];
}

/** The selected part of the transcript in `box`, clipped to the text of the utterances. */
function readSelection(box: HTMLElement, utterances: LiveUtterance[]): Picked | null {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const picked: Picked = { fragments: [], ranges: [] };
  for (const el of box.querySelectorAll(`[${UTTERANCE_ATTR}]`)) {
    const u = utterances.find((x) => x.id === el.getAttribute(UTTERANCE_ATTR));
    if (!u || !range.intersectsNode(el)) continue;
    const part = document.createRange();
    part.selectNodeContents(el);
    const before = part.cloneRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
      part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
      part.setEnd(range.endContainer, range.endOffset);
    const raw = part.toString();
    const text = raw.trim();
    if (!text) continue;
    before.setEnd(part.startContainer, part.startOffset);
    picked.ranges.push(part);
    picked.fragments.push({
      utteranceId: u.id,
      source: u.source,
      speaker: u.speaker,
      tMs: u.tMs,
      start: before.toString().length + raw.length - raw.trimStart().length,
      text,
    });
  }
  return picked.fragments.length ? picked : null;
}

/** New utterances are let in, but those in `frozen` stay as they were. */
function withFrozen(current: LiveUtterance[], frozen: LiveUtterance[]): LiveUtterance[] {
  const byId = new Map(frozen.map((u) => [u.id, u]));
  const out = current.flatMap((u) => {
    const old = byId.get(u.id);
    // Cut off from a frozen one, where its text still is.
    if (!old && u.splitFrom && frozen.some((f) => f.id === u.splitFrom)) return [];
    byId.delete(u.id);
    return old ? { ...old, speaker: u.speaker } : u;
  });
  // Partial text that speech recognition has taken back meanwhile.
  return byId.size ? [...out, ...byId.values()].sort((a, b) => a.tMs - b.tMs) : out;
}

/**
 * Follows the user's selection in the transcript. The browser drops a selection when the text under
 * it changes, so from the press of the mouse until the selection is gone, what is on screen freezes.
 */
export function useTranscriptSelection(
  box: RefObject<HTMLElement | null>,
  utterances: LiveUtterance[],
) {
  const [frozen, setFrozen] = useState<LiveUtterance[] | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const shown = frozen ? withFrozen(utterances, frozen) : utterances;
  const now = useRef({ shown, active: false });
  useLayoutEffect(() => {
    now.current = { shown, active: frozen !== null };
  });
  /** The last press only dismissed a selection: it was not a click on a line. */
  const dismissed = useRef(false);

  const clear = useCallback(() => {
    getSelection()?.removeAllRanges();
    setPicked(null);
    setFrozen(null);
  }, []);

  useEffect(() => {
    let dragging = false;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      if (e.button !== 0 || target.closest('[role=toolbar]')) return;
      dismissed.current = now.current.active;
      if (box.current?.contains(target)) {
        dragging = true;
        setPicked(null);
        setFrozen((f) => f ?? now.current.shown);
      } else if (now.current.active) clear();
    };
    const onUp = (e: MouseEvent) => {
      if (e.button !== 0 || !dragging) return;
      // A click inside a selection clears it only after this event.
      setTimeout(() => {
        dragging = false;
        const p = box.current && readSelection(box.current, now.current.shown);
        setPicked(p);
        if (!p) setFrozen(null);
      });
    };
    const onChange = () => {
      if (dragging || !now.current.active || !getSelection()?.isCollapsed) return;
      setPicked(null);
      setFrozen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && now.current.active) clear();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('mouseup', onUp, true);
    document.addEventListener('selectionchange', onChange);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('mouseup', onUp, true);
      document.removeEventListener('selectionchange', onChange);
      document.removeEventListener('keydown', onKey);
    };
  }, [box, clear]);

  return { shown, picked, selecting: frozen !== null, dismissed, clear };
}

const GAP = 8;

export function SelectionToolbar(p: {
  ranges: Range[];
  /** The visible part of the transcript. */
  viewport: () => Element | null | undefined;
  onAction: (a: SelectionAction) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const place = () => {
    const bar = ref.current;
    const view = p.viewport()?.getBoundingClientRect();
    if (!bar || !view) return;
    const rects = p.ranges.map((r) => r.getBoundingClientRect());
    const inView = (y: number) => Math.max(view.top, Math.min(view.bottom, y));
    const top = inView(Math.min(...rects.map((r) => r.top)));
    const bottom = inView(Math.max(...rects.map((r) => r.bottom)));
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const fit = (v: number, size: number, max: number) =>
      Math.max(GAP, Math.min(v, max - size - GAP));
    const { offsetWidth: w, offsetHeight: h } = bar;
    const above = top - GAP - h;
    bar.style.left = `${fit((left + right - w) / 2, w, innerWidth)}px`;
    bar.style.top = `${fit(above >= GAP ? above : bottom + GAP, h, innerHeight)}px`;
  };
  // On every render too: new lines and banners move the text.
  useLayoutEffect(place);
  useEffect(() => {
    addEventListener('scroll', place, true);
    addEventListener('resize', place);
    return () => {
      removeEventListener('scroll', place, true);
      removeEventListener('resize', place);
    };
  });
  return (
    <div
      ref={ref}
      role="toolbar"
      // Keep the selection while a button is being pressed.
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-10 flex rounded-lg border border-line bg-panel p-0.5 shadow-lg"
    >
      {(['explain', 'reply'] as const).map((a) => (
        <button
          key={a}
          type="button"
          onClick={() => p.onAction(a)}
          className="rounded-md px-3 py-1.5 text-sm font-medium select-none hover:bg-accent-soft"
        >
          {t(a)}
        </button>
      ))}
    </div>
  );
}

/** Where `f` is in the text of `el` now. Partial text may have been rewritten since. */
function locate(el: Element, f: SelectionFragment): Range {
  const range = document.createRange();
  range.selectNodeContents(el);
  const content = el.textContent;
  const start = content.startsWith(f.text, f.start) ? f.start : content.indexOf(f.text);
  if (start < 0) return range;
  const end = start + f.text.length;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const next = pos + (n.nodeValue?.length ?? 0);
    if (start >= pos && start < next) range.setStart(n, start - pos);
    if (end > pos && end <= next) range.setEnd(n, end - pos);
    pos = next;
  }
  return range;
}

let fade = 0;

/** Scrolls the transcript to the fragments and highlights them for a moment. */
export function showFragments(
  box: HTMLElement,
  utterances: LiveUtterance[],
  fragments: SelectionFragment[],
): void {
  const ranges = fragments.flatMap((f) => {
    const distance = (u: LiveUtterance) =>
      u.id === f.utteranceId ? -1 : Math.abs(u.tMs - f.tMs) + (u.source === f.source ? 0 : 1e9);
    const u = utterances.toSorted((a, b) => distance(a) - distance(b))[0];
    const el = u && box.querySelector(`[${UTTERANCE_ATTR}="${u.id}"]`);
    return el ? [{ el, range: locate(el, f) }] : [];
  });
  ranges[0]?.el.scrollIntoView({ block: 'center' });
  CSS.highlights.set('source', new Highlight(...ranges.map((r) => r.range)));
  clearTimeout(fade);
  fade = window.setTimeout(() => CSS.highlights.delete('source'), 4000);
}
