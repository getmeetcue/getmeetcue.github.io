import { useSyncExternalStore } from 'react';
import type {
  AppEvent,
  ChatItem,
  ErrorCode,
  LiveUtterance,
  SessionFull,
  Source,
  Speaker,
  SttStatus,
} from '../../shared/types';

export interface LiveState {
  sessionId: string | null;
  utterances: LiveUtterance[];
  speakers: Speaker[];
  /** Voices cannot be told apart well, or at all. */
  degraded: boolean;
  chat: ChatItem[];
  stt: Partial<Record<Source, { status: SttStatus; error?: ErrorCode }>>;
  aiError: ErrorCode | null;
}

const EMPTY: LiveState = {
  sessionId: null,
  utterances: [],
  speakers: [],
  degraded: false,
  chat: [],
  stt: {},
  aiError: null,
};

export function upsert<T extends { id: string; tMs: number }>(list: T[], item: T): T[] {
  const i = list.findLastIndex((x) => x.id === item.id);
  if (i >= 0) return list.with(i, item);
  // Two streams finish out of order: keep the list sorted by time.
  let at = list.length;
  while (at > 0 && list[at - 1]!.tMs > item.tMs) at--;
  return list.toSpliced(at, 0, item);
}

function reduce(s: LiveState, e: AppEvent): LiveState {
  switch (e.type) {
    case 'utterance':
      return { ...s, utterances: upsert(s.utterances, e.utterance) };
    case 'utterances':
      return { ...s, utterances: e.utterances.reduce((list, u) => upsert(list, u), s.utterances) };
    case 'speakers':
      return e.sessionId === s.sessionId ? { ...s, speakers: e.speakers } : s;
    case 'diarization-degraded':
      return { ...s, degraded: true };
    case 'utterance-removed':
      return { ...s, utterances: s.utterances.filter((u) => u.id !== e.id) };
    case 'chat':
      // A card of a saved session may still be streaming.
      if (e.sessionId !== s.sessionId) return s;
      return {
        ...s,
        chat: upsert(s.chat, e.item),
        aiError: e.item.status === 'done' ? null : s.aiError,
      };
    case 'stt':
      return { ...s, stt: { ...s.stt, [e.source]: { status: e.status, error: e.error } } };
    case 'ai-error':
      return { ...s, aiError: e.error };
    default:
      return s;
  }
}

let state = EMPTY;
const listeners = new Set<() => void>();
const set = (next: LiveState) => {
  if (next === state) return;
  state = next;
  listeners.forEach((l) => l());
};

window.api.onEvent((e) => set(reduce(state, e)));

export const resetLive = () => set(EMPTY);
export const loadLive = (x: SessionFull) =>
  set({
    ...EMPTY,
    sessionId: x.id,
    utterances: x.utterances.map((u) => ({ ...u, interim: '' })),
    chat: x.chat,
    speakers: x.speakers,
  });
export const setLiveSession = (sessionId: string) => set({ ...state, sessionId });
export const dismissDegraded = () => set({ ...state, degraded: false });
export const setAiError = (aiError: ErrorCode | null) => set({ ...state, aiError });
export const useLive = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
