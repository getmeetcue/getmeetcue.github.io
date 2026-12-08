import type { ChatItem, Speaker, Utterance } from './types';

type Said = Pick<Utterance, 'source' | 'speaker'>;

/** "Anna, PO", or an empty string if the user has not named this speaker. */
export function givenName(speakers: Speaker[], id: number | null): string {
  const s = speakers.find((x) => x.id === id);
  return s ? [s.name, s.role].filter(Boolean).join(', ') : '';
}

/** How a speaker is called on screen. One nameless person on the other side needs no number. */
export function speakerName(
  u: Said,
  speakers: Speaker[],
  several: boolean,
  words: { me: string; them: string; speaker: string },
): string {
  if (u.source === 'me') return words.me;
  if (u.speaker === null) return words.them;
  return (
    givenName(speakers, u.speaker) || (several ? `${words.speaker} ${u.speaker + 1}` : words.them)
  );
}

/** Speakers of a session, in order, whether or not they have names. */
export function speakerIds(utterances: Utterance[]): number[] {
  const ids = new Set<number>();
  for (const u of utterances) if (u.source === 'them' && u.speaker !== null) ids.add(u.speaker);
  return [...ids].sort((a, b) => a - b);
}

/** The utterance that a hint answers. */
export function askedBy<T extends Utterance>(hint: ChatItem, utterances: T[]): T | undefined {
  const id = hint.fragments?.at(-1)?.utteranceId;
  return id ? utterances.find((u) => u.id === id) : undefined;
}
