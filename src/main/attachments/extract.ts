import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import { unzipSync } from 'fflate';
import { CONFIG } from '../../shared/config';
import type { AttachmentError } from '../../shared/types';

export class ExtractError extends Error {
  constructor(readonly code: AttachmentError) {
    super(code);
  }
}

export interface Extracted {
  /** Null for a PDF, which Claude reads itself. */
  text: string | null;
  tokens: number;
}

/** Everything that can be slow or fail on a bad file. Runs in a worker. */
export function extract(ext: string, data: Uint8Array): Extracted {
  if (ext === 'pdf') return inspectPdf(data);
  let text: string;
  try {
    text = readers[ext]!(data).trim();
  } catch (e) {
    throw e instanceof ExtractError ? e : new ExtractError('unreadable');
  }
  if (!text) throw new ExtractError('unreadable');
  if (text.length > CONFIG.attachments.maxTextChars) throw new ExtractError('too_long');
  return { text, tokens: Math.ceil(text.length / 3) };
}

const readers: Record<string, (data: Uint8Array) => string> = {
  txt: decode,
  md: decode,
  json: decode,
  csv: decode,
  docx,
  xlsx,
  pptx,
};

function inspectPdf(data: Uint8Array): Extracted {
  const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
  if (!raw.slice(0, 1024).includes('%PDF-')) throw new ExtractError('unreadable');
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(raw)) throw new ExtractError('pdf_locked');
  // Newer files keep their page list compressed; then only the size tells anything.
  const pages = raw.match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0;
  if (pages > CONFIG.attachments.maxPdfPages) throw new ExtractError('pdf_pages');
  return { text: null, tokens: (pages || Math.ceil(data.length / 80_000)) * 2300 };
}

export function decode(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // What Excel in Russian saves CSV as.
    text = new TextDecoder('windows-1251').decode(data);
  }
  if (text.includes('\0')) throw new ExtractError('unreadable');
  return text;
}

// ---- Office files: XML in a zip

type Parts = (name: string) => Element | null;

function openOffice(data: Uint8Array): { names: string[]; part: Parts } {
  let total = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      if (!/\.(xml|rels)$/.test(f.name)) return false;
      total += f.originalSize;
      // A zip bomb, or close to it.
      if (total > CONFIG.attachments.maxUnzipped) throw new ExtractError('too_long');
      return true;
    },
  });
  return {
    names: Object.keys(files),
    part: (name) => {
      const file = files[name];
      if (!file) return null;
      const xml = new TextDecoder().decode(file);
      return new DOMParser({ onError: () => undefined }).parseFromString(xml, 'text/xml')
        .documentElement;
    },
  };
}

const isElement = (n: Node): n is Element => n.nodeType === 1;
const children = (n: Node): Element[] => Array.from(n.childNodes).filter(isElement);
const all = (n: Element, tag: string): Element[] => Array.from(n.getElementsByTagName(tag));
const first = (n: Element | undefined, tag: string) => n?.getElementsByTagName(tag)[0];

export function markdownTable(rows: string[][]): string {
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width) return '';
  const cell = (s: string | undefined) =>
    (s ?? '')
      .replace(/\s*\n\s*/g, ' ')
      .replaceAll('|', '\\|')
      .trim();
  const line = (r: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cell(r[i])).join(' | ')} |`;
  const [head, ...body] = rows;
  return [line(head!), `|${' --- |'.repeat(width)}`, ...body.map(line)].join('\n');
}

/** Relationship targets of a part, by id. */
function relations(part: Parts, name: string): Map<string, string> {
  const dir = name.slice(0, name.lastIndexOf('/') + 1);
  const rels = part(`${dir}_rels/${name.slice(dir.length)}.rels`);
  const out = new Map<string, string>();
  for (const r of rels ? all(rels, 'Relationship') : []) {
    const target = r.getAttribute('Target') ?? '';
    const path = target.startsWith('/')
      ? target.slice(1)
      : new URL(target, `file:///${dir}`).pathname.slice(1);
    out.set(r.getAttribute('Id') ?? '', decodeURIComponent(path));
  }
  return out;
}

function docx(data: Uint8Array): string {
  const { part } = openOffice(data);
  const body = first(part('word/document.xml') ?? undefined, 'w:body');
  if (!body) throw new ExtractError('unreadable');

  const runs = (n: Element): string =>
    children(n)
      .map((c) => {
        if (c.tagName === 'w:t') return c.textContent ?? '';
        if (c.tagName === 'w:tab') return '\t';
        if (c.tagName === 'w:br') return '\n';
        // Text that was deleted with change tracking on.
        if (c.tagName === 'w:del' || c.tagName === 'w:pPr' || c.tagName === 'w:rPr') return '';
        return runs(c);
      })
      .join('');
  const paragraph = (p: Element): string => {
    const text = runs(p).trim();
    if (!text) return '';
    const style = first(p, 'w:pStyle')?.getAttribute('w:val') ?? '';
    const level = /^(?:heading|заголовок)?\s*([1-6])$/i.exec(style)?.[1];
    if (level) return `${'#'.repeat(Number(level))} ${text}`;
    return first(p, 'w:numPr') ? `- ${text}` : text;
  };
  const blocks = (n: Element): string[] =>
    children(n).flatMap((c) => {
      if (c.tagName === 'w:p') return [paragraph(c)];
      if (c.tagName === 'w:tbl') {
        const rows = children(c).filter((r) => r.tagName === 'w:tr');
        const cells = (r: Element) => children(r).filter((x) => x.tagName === 'w:tc');
        return [markdownTable(rows.map((r) => cells(r).map((x) => blocks(x).join('\n'))))];
      }
      // Content controls and the like.
      return c.tagName === 'w:sectPr' || c.tagName === 'w:tcPr' ? [] : blocks(c);
    });
  return blocks(body).filter(Boolean).join('\n\n');
}

function xlsx(data: Uint8Array): string {
  const { part } = openOffice(data);
  const book = part('xl/workbook.xml');
  if (!book) throw new ExtractError('unreadable');
  const rels = relations(part, 'xl/workbook.xml');
  const text = (n: Element) =>
    all(n, 't')
      // Phonetic hints in East Asian text repeat what is already there.
      .filter((x) => (x.parentNode as Element).tagName !== 'rPh')
      .map((x) => x.textContent ?? '')
      .join('');
  const stringsPart = part('xl/sharedStrings.xml');
  const strings = stringsPart ? children(stringsPart).map(text) : [];
  const isDate = dateStyles(part('xl/styles.xml'));
  const epoch1904 = first(book, 'workbookPr')?.getAttribute('date1904') === '1';

  const value = (c: Element): string => {
    const raw = first(c, 'v')?.textContent ?? '';
    switch (c.getAttribute('t')) {
      case 's':
        return strings[Number(raw)] ?? '';
      case 'inlineStr':
        return text(c);
      case 'b':
        return raw === '1' ? 'TRUE' : 'FALSE';
      case 'str':
      case 'e':
        return raw;
      default:
        if (raw && isDate(Number(c.getAttribute('s') ?? 0)))
          return excelDate(Number(raw), epoch1904);
        // 0.30000000000000004 -> 0.3
        return raw && Number.isFinite(Number(raw))
          ? String(Number(Number(raw).toPrecision(12)))
          : raw;
    }
  };
  const sheets = all(book, 'sheet').map((s) => {
    const sheet = part(rels.get(s.getAttribute('r:id') ?? '') ?? '');
    const cells: Map<number, string>[] = [];
    const used = new Set<number>();
    for (const r of sheet ? all(sheet, 'row') : []) {
      const row = new Map<number, string>();
      let next = 0;
      for (const c of all(r, 'c')) {
        const column = columnOf(c.getAttribute('r')) ?? next;
        next = column + 1;
        const v = value(c);
        if (!v) continue;
        row.set(column, v);
        used.add(column);
      }
      if (row.size) cells.push(row);
    }
    // Columns with nothing in them are left out: there can be thousands.
    const columns = [...used].sort((a, b) => a - b);
    const rows = cells.map((row) => columns.map((c) => row.get(c) ?? ''));
    return rows.length ? `## ${s.getAttribute('name')}\n\n${markdownTable(rows)}` : '';
  });
  return sheets.filter(Boolean).join('\n\n');
}

/** "AB12" -> 27 */
function columnOf(ref: string | null): number | null {
  const letters = /^[A-Z]{1,3}/.exec(ref ?? '')?.[0];
  if (!letters) return null;
  return [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;
}

function dateStyles(styles: Element | null): (style: number) => boolean {
  if (!styles) return () => false;
  const custom = new Map(
    all(styles, 'numFmt').map((f) => [
      f.getAttribute('numFmtId'),
      f.getAttribute('formatCode') ?? '',
    ]),
  );
  const formats = first(styles, 'cellXfs');
  const dates = (formats ? children(formats) : []).map((xf) => {
    const id = xf.getAttribute('numFmtId');
    const n = Number(id);
    if ((n >= 14 && n <= 22) || (n >= 45 && n <= 47)) return true;
    // Quoted text, colours and conditions may contain these letters as well.
    return /[dmyhs]/i.test((custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  });
  return (style) => dates[style] ?? false;
}

function excelDate(serial: number, epoch1904: boolean): string {
  const iso = new Date(
    Math.round((serial - (epoch1904 ? 24107 : 25569)) * 86_400_000),
  ).toISOString();
  if (serial < 1) return iso.slice(11, 16);
  return serial % 1 ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
}

function pptx(data: Uint8Array): string {
  const { part } = openOffice(data);
  const deck = part('ppt/presentation.xml');
  if (!deck) throw new ExtractError('unreadable');
  const rels = relations(part, 'ppt/presentation.xml');

  const paragraph = (p: Element): string =>
    children(p)
      .map((c) =>
        c.tagName === 'a:br'
          ? '\n'
          : all(c, 'a:t')
              .map((x) => x.textContent ?? '')
              .join(''),
      )
      .join('');
  const texts = (n: Element): string[] =>
    children(n).flatMap((c) => {
      if (c.tagName === 'a:p') return [paragraph(c).trim()];
      if (c.tagName === 'a:tbl') {
        const rows = children(c).filter((r) => r.tagName === 'a:tr');
        const cells = (r: Element) => children(r).filter((x) => x.tagName === 'a:tc');
        return [markdownTable(rows.map((r) => cells(r).map((x) => texts(x).join('\n'))))];
      }
      return texts(c);
    });
  const slides = all(deck, 'p:sldId').map((s, i) => {
    const name = rels.get(s.getAttribute('r:id') ?? '') ?? '';
    const slide = part(name);
    const lines = slide ? texts(slide).filter(Boolean) : [];
    const notesName = [...relations(part, name).values()].find((r) => r.includes('notesSlide'));
    const notes = notesName ? part(notesName) : null;
    // The notes page also repeats the slide number.
    const said = notes ? texts(notes).filter((t) => t && !/^\d+$/.test(t)) : [];
    if (said.length) lines.push(`Notes: ${said.join('\n')}`);
    return lines.length ? `## Slide ${i + 1}\n\n${lines.join('\n')}` : '';
  });
  return slides.filter(Boolean).join('\n\n');
}
