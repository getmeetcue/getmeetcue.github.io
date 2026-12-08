/**
 * Suggestions stream as light markup so a half-received card can be rendered:
 *
 *   TITLE: what they are asking
 *   ## SHORT
 *   text...
 *   ## DETAILED
 *   text...
 *
 * The reply `SKIP` means "no hint needed".
 */
export type VariantKind = 'SHORT' | 'DETAILED' | 'CLARIFY' | 'NOTE';
export interface Variant {
  kind: VariantKind;
  text: string;
}
export interface Card {
  title: string;
  variants: Variant[];
}

const KINDS: readonly string[] = ['SHORT', 'DETAILED', 'CLARIFY', 'NOTE'];

/** 'pending' while the text received so far could still turn out to be SKIP. */
export function classifySuggestion(text: string): 'pending' | 'skip' | 'card' {
  const t = text.trimStart();
  if (t.startsWith('SKIP')) return 'skip';
  return 'SKIP'.startsWith(t) ? 'pending' : 'card';
}

export function parseCard(text: string): Card {
  const card: Card = { title: '', variants: [] };
  let current: Variant | null = null;
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const isLast = i === lines.length - 1;
    const heading = /^##\s*([A-Z]+)\s*$/.exec(line);
    if (heading && KINDS.includes(heading[1]!)) {
      current = { kind: heading[1] as VariantKind, text: '' };
      card.variants.push(current);
    } else if (isLast && /^#{1,2}(\s*[A-Z]*)?$/.test(line)) {
      // a heading still being streamed
    } else if (current) {
      current.text += (current.text ? '\n' : '') + line;
    } else if (line.startsWith('TITLE:')) {
      card.title = line.slice(6).trim();
    }
  });
  for (const v of card.variants) v.text = v.text.trim();
  // The model ignored the format: still show what it said.
  if (!card.title && !card.variants.length && !'TITLE:'.startsWith(text.trim())) {
    card.variants.push({ kind: 'SHORT', text: text.trim() });
  }
  return card;
}
