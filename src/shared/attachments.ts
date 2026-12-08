import type { AttachmentKind } from './types';

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

const TYPES: Record<string, { kind: AttachmentKind; mime: string }> = {
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
  txt: { kind: 'text', mime: 'text/plain' },
  md: { kind: 'text', mime: 'text/markdown' },
  json: { kind: 'text', mime: 'application/json' },
  csv: { kind: 'text', mime: 'text/csv' },
  docx: { kind: 'text', mime: 'application/octet-stream' },
  xlsx: { kind: 'text', mime: 'application/octet-stream' },
  pptx: { kind: 'text', mime: 'application/octet-stream' },
};

export const ACCEPT = Object.keys(TYPES)
  .map((e) => `.${e}`)
  .join(',');

/** Null if files with such a name are not supported. */
export function kindOf(name: string): { ext: string; kind: AttachmentKind; mime: string } | null {
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  const type = Object.hasOwn(TYPES, ext) ? TYPES[ext] : undefined;
  return type ? { ext, ...type } : null;
}
