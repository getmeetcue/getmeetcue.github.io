import { CONFIG } from '../../shared/config';
import { givenName } from '../../shared/speakers';
import type { SelectionFragment, Speaker, Utterance } from '../../shared/types';

export interface RollingSummary {
  text: string;
  /** How many utterances, from the start, the summary covers. */
  covered: number;
}

export const EMPTY_SUMMARY: RollingSummary = { text: '', covered: 0 };

type Line = Pick<Utterance, 'source' | 'speaker' | 'tMs' | 'text'>;

/** Who said it, for a prompt: ME, THEM, THEM-2, or "THEM-2 (Anna, PO)". */
export function speakerTag(u: Pick<Line, 'source' | 'speaker'>, speakers: Speaker[] = []): string {
  if (u.source === 'me') return 'ME';
  if (u.speaker === null) return 'THEM';
  const name = givenName(speakers, u.speaker).replace(/\s+/g, ' ');
  return `THEM-${u.speaker + 1}${name && ` (${name})`}`;
}

export function formatUtterance(u: Line, speakers: Speaker[] = []): string {
  const s = Math.floor(u.tMs / 1000);
  const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return `[${time}] ${speakerTag(u, speakers)}: ${u.text}`;
}

export function formatLines(lines: Line[], speakers: Speaker[] = []): string {
  return lines.map((u) => formatUtterance(u, speakers)).join('\n');
}

/** Utterances older than the verbatim window that the summary does not cover yet. */
export function toSummarize(all: Utterance[], summary: RollingSummary, nowMs: number): Utterance[] {
  const out: Utterance[] = [];
  for (const u of all.slice(summary.covered)) {
    if (u.tMs >= nowMs - CONFIG.context.verbatimMs) break;
    out.push(u);
  }
  return out;
}

/**
 * Transcript for a prompt: the summary plus everything it does not cover. Nothing falls in between,
 * even when a background summary is late. A hard cap drops the oldest lines as a last resort.
 */
export function buildTranscript(
  all: Utterance[],
  summary: RollingSummary,
  speakers: Speaker[] = [],
): string {
  const lines: string[] = [];
  let chars = 0;
  for (let i = all.length - 1; i >= summary.covered; i--) {
    const line = formatUtterance(all[i]!, speakers);
    if (chars + line.length > CONFIG.context.maxVerbatimChars) break;
    chars += line.length + 1;
    lines.push(line);
  }
  lines.reverse();
  const parts: string[] = [];
  if (summary.text) parts.push(`<earlier_summary>\n${summary.text}\n</earlier_summary>`);
  parts.push(`<transcript>\n${lines.join('\n') || '(nothing said yet)'}\n</transcript>`);
  return parts.join('\n\n');
}

/** Utterances around selected text, in order. The ones it was selected in are always included. */
export function surroundings(all: Utterance[], fragments: SelectionFragment[]): Utterance[] {
  const ids = new Set(fragments.map((f) => f.utteranceId));
  const times = fragments.map((f) => f.tMs);
  const from = Math.min(...times) - CONFIG.context.selectionWindowMs;
  const to = Math.max(...times) + CONFIG.context.selectionWindowMs;
  return all
    .filter((u) => ids.has(u.id) || (u.tMs >= from && u.tMs <= to))
    .sort((a, b) => a.tMs - b.tMs);
}
