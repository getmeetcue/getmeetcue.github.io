import type Anthropic from '@anthropic-ai/sdk';
import type { StoredAttachment } from '../storage/sessions';

export type Block = Anthropic.Beta.BetaContentBlockParam;

export interface Turn {
  role: 'user' | 'assistant';
  content: string | Block[];
}

/** Where Claude gets an image or a PDF from. */
export type FileSource =
  { type: 'file'; file_id: string } | { type: 'base64'; media_type: string; data: string };

type Meta = Pick<StoredAttachment, 'name' | 'kind' | 'text' | 'mode' | 'digest'>;

const attr = (s: string) => s.replace(/["<>\n]/g, ' ');

function textFile(name: string, text: string, kind = ''): Block {
  return { type: 'text', text: `<file name="${attr(name)}"${kind}>\n${text}\n</file>` };
}

/** One attached file in full. */
export function fileBlocks(a: Meta, source: FileSource | null): Block[] {
  if (a.kind === 'text') return a.text ? [textFile(a.name, a.text)] : [];
  if (!source) return [];
  if (a.kind === 'pdf')
    return [{ type: 'document', title: a.name, source } as Anthropic.Beta.BetaRequestDocumentBlock];
  return [
    { type: 'text', text: `<file name="${attr(a.name)}"> (the image below)` },
    { type: 'image', source } as Anthropic.Beta.BetaImageBlockParam,
  ];
}

/**
 * The session's files, as the beginning of every conversation with Claude. They are cached, so the
 * order must not change: by the time they were added.
 */
export function contextBlocks(files: { file: Meta; source: FileSource | null }[]): Block[] {
  const blocks = files.flatMap(({ file, source }) =>
    file.mode === 'digest' && file.digest
      ? [textFile(file.name, file.digest, ' summary="true"')]
      : fileBlocks(file, source),
  );
  const last = blocks.at(-1);
  if (last)
    blocks[blocks.length - 1] = {
      ...last,
      cache_control: { type: 'ephemeral', ttl: '1h' },
    } as Block;
  return blocks;
}

/** Puts blocks in front of the first turn. */
export function withPrefix(prefix: Block[], turns: Turn[]): Turn[] {
  const [first, ...rest] = turns;
  if (!prefix.length || !first) return turns;
  return [{ ...first, content: [...prefix, ...asBlocks(first.content)] }, ...rest];
}

export const asBlocks = (content: string | Block[]): Block[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : content;
