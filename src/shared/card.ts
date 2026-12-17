/**
 * Suggestions stream as light markup, so that a half-received card can already be shown:
 *
 *   TYPE: scenario
 *   TITLE: what they are asking
 *   ## CLARIFY
 *   - a question to ask first
 *   - another one
 *   ## ANSWER
 *   START: the first sentence, word for word
 *   - a cue
 *   EXAMPLE: which story to tell
 *   CLOSE: a closing line
 *
 * A theory answer is a sentence, "- " lines and PRACTICE:. The reply `SKIP` means "no hint needed".
 *
 * Cards saved by version 0.1 had SHORT, DETAILED, CLARIFY and NOTE sections instead. They are
 * stored as the text the model sent, so the history still shows them in that form.
 */
export const QUESTION_TYPES = ['theory', 'open', 'scenario', 'behavioral', 'opinion'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** `point`: a "- " line, a cue or a point of a theory answer. `text`: any other line. */
export type PartKind = 'start' | 'point' | 'example' | 'close' | 'practice' | 'text';
export interface Part {
  kind: PartKind;
  text: string;
}

/** Version 0.1. */
export type VariantKind = 'SHORT' | 'DETAILED' | 'CLARIFY' | 'NOTE';
export interface Variant {
  kind: VariantKind;
  text: string;
}

export interface Card {
  title: string;
  type: QuestionType | null;
  /** Questions to ask before answering. */
  clarify: string[];
  answer: Part[];
  /** Only in cards of version 0.1; then `clarify` and `answer` are empty. */
  variants: Variant[];
}

const SECTIONS = ['CLARIFY', 'ANSWER', 'SHORT', 'DETAILED', 'NOTE'];
const MARKERS: Record<string, PartKind> = {
  START: 'start',
  EXAMPLE: 'example',
  CLOSE: 'close',
  PRACTICE: 'practice',
};
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/;

/** 'pending' while the text received so far could still turn out to be SKIP. */
export function classifySuggestion(text: string): 'pending' | 'skip' | 'card' {
  const t = text.trimStart();
  if (t.startsWith('SKIP')) return 'skip';
  return 'SKIP'.startsWith(t) ? 'pending' : 'card';
}

export function parseCard(text: string): Card {
  const card: Card = { title: '', type: null, clarify: [], answer: [], variants: [] };
  let typed = false;
  const sections: { name: string; lines: string[] }[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const streaming = i === lines.length - 1;
    const heading = /^##\s*([A-Z]+)\s*$/.exec(line.trim());
    const current = sections.at(-1);
    if (heading && SECTIONS.includes(heading[1]!)) {
      sections.push({ name: heading[1]!, lines: [] });
    } else if (streaming && /^(#{1,2}\s*)?[A-Z]{0,8}$/.test(line.trim())) {
      // A heading or a marker that is still arriving.
    } else if (current) {
      current.lines.push(line);
    } else if (line.startsWith('TITLE:')) {
      card.title = line.slice(6).trim();
    } else if (line.startsWith('TYPE:')) {
      typed = true;
      const type = line.slice(5).trim().toLowerCase();
      if ((QUESTION_TYPES as readonly string[]).includes(type)) card.type = type as QuestionType;
    }
  });

  const modern = typed || sections.some((s) => s.name === 'ANSWER');
  for (const s of sections) {
    const body = s.lines.map((l) => l.trim()).filter(Boolean);
    if (modern && s.name === 'CLARIFY') {
      card.clarify.push(...body.map((l) => BULLET.exec(l)?.[1] ?? l));
    } else if (modern && s.name === 'ANSWER') {
      card.answer.push(...body.map(toPart));
    } else if (!modern) {
      card.variants.push({ kind: s.name as VariantKind, text: s.lines.join('\n').trim() });
    }
  }
  // The model ignored the format: still show what it said.
  const prefix = (p: string) => p.startsWith(text.trim());
  if (!card.title && !sections.length && !typed && !prefix('TITLE:') && !prefix('TYPE:')) {
    card.answer.push({ kind: 'text', text: text.trim() });
  }
  return card;
}

function toPart(line: string): Part {
  const marker = /^([A-Z]+):\s*(.*)$/.exec(line);
  const kind = marker && MARKERS[marker[1]!];
  if (kind) return { kind, text: marker[2]! };
  const bullet = BULLET.exec(line);
  return bullet ? { kind: 'point', text: bullet[1]! } : { kind: 'text', text: line };
}

/** Labels of the answer's parts, in the language they are shown in. */
export type PartLabels = Record<'start' | 'example' | 'close' | 'practice', string>;

/** The answer as plain text, for the clipboard and for the Markdown export. */
export function answerText(parts: Part[], labels: PartLabels): string {
  return parts
    .map((p) => {
      if (p.kind === 'point') return `- ${p.text}`;
      if (p.kind === 'text') return p.text;
      return `${labels[p.kind]}: ${p.text}`;
    })
    .join('\n');
}
