import { strToU8, zipSync } from 'fflate';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decode, extract, ExtractError } from '../../src/main/attachments/extract';
import { type Block, contextBlocks, fileBlocks, withPrefix } from '../../src/main/ai/fileBlocks';
import { SessionFiles } from '../../src/main/session/files';
import { toMarkdown } from '../../src/main/storage/markdown';
import { SessionStore, type StoredAttachment } from '../../src/main/storage/sessions';
import { kindOf } from '../../src/shared/attachments';

const read = (name: string) => extract(name.split('.')[1]!, readFileSync(`tests/fixtures/${name}`));
const error = (ext: string, data: Uint8Array) => {
  try {
    extract(ext, data);
  } catch (e) {
    return (e as ExtractError).code;
  }
  return null;
};

describe('extracting text', () => {
  it('DOCX: headings, formatting across runs, lists and tables', () => {
    expect(read('cv.docx').text).toBe(
      [
        '# Резюме',
        'Анна Петрова, аналитик',
        '- Вела миграцию CRM',
        '| Компания | Годы |\n| --- | --- |\n| Ромашка \\| Ко | 2021–2024 |\n| Вектор | 2019–2021 |',
        'После таблицы',
      ].join('\n\n'),
    );
  });

  it('XLSX: sheets, numbers, dates, formulas and gaps', () => {
    const { text } = read('budget.xlsx');
    expect(text).toContain('## Бюджет');
    expect(text).toContain('| Реклама | 1200.5 | 2026-03-15 | TRUE |');
    expect(text).toContain('| Разработка | 2401 |  | FALSE |');
    expect(text).toContain('далеко |');
    expect(text).toContain('| x | 0.3 |');
    expect(text).not.toContain('Пусто');
  });

  it('XLSX: one cell at the far end does not blow the table up', () => {
    const data = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="a"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="a" Target="worksheets/s.xml"/></Relationships>',
      ),
      'xl/worksheets/s.xml': strToU8(
        '<worksheet><sheetData><row><c r="A1"><v>1</v></c><c r="XFD1"><v>2</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(extract('xlsx', data).text).toBe('## S\n\n| 1 | 2 |\n| --- | --- |');
  });

  it('PPTX: slides in order, tables and notes', () => {
    expect(read('roadmap.pptx').text).toBe(
      '## Slide 1\n\nДорожная карта\nNotes: Сказать про риски\n\n## Slide 2\n\n| Этап | Срок |\n| --- | --- |\n| Пилот | Май |',
    );
  });

  it('text in the encodings that come up', () => {
    expect(decode(Buffer.from('Привет'))).toBe('Привет');
    expect(decode(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]))).toBe('Привет');
    expect(decode(Buffer.from('﻿Привет', 'utf16le'))).toBe('Привет');
  });

  it('PDF: left to Claude, but checked', () => {
    expect(read('cv.pdf').text).toBeNull();
    expect(error('pdf', strToU8('not a pdf'))).toBe('unreadable');
    expect(error('pdf', strToU8('%PDF-1.7 trailer << /Encrypt 5 0 R >>'))).toBe('pdf_locked');
    expect(error('pdf', strToU8('%PDF-1.7 ' + '/Type /Page '.repeat(601)))).toBe('pdf_pages');
    expect(
      extract('pdf', strToU8('%PDF-1.7 /Type /Pages ' + '/Type /Page '.repeat(3))).tokens,
    ).toBe(6900);
  });

  it('bad files are reported, not thrown up', () => {
    for (const ext of ['docx', 'xlsx', 'pptx']) {
      expect(error(ext, strToU8('garbage'))).toBe('unreadable');
      expect(error(ext, zipSync({ 'a.xml': strToU8('<a/>') }))).toBe('unreadable');
    }
    expect(error('txt', strToU8(' \n '))).toBe('unreadable');
    expect(error('txt', Buffer.from([65, 0, 66]))).toBe('unreadable');
    expect(error('csv', strToU8('x'.repeat(600_001)))).toBe('too_long');
  });

  it('knows what is supported', () => {
    expect(kindOf('Фото.JPEG')?.kind).toBe('image');
    for (const name of ['a.exe', 'noext', 'a.doc', 'a.constructor', 'a.mp3'])
      expect(kindOf(name)).toBeNull();
  });
});

describe('for Claude', () => {
  const file = (name: string, over: Partial<StoredAttachment> = {}) =>
    ({
      name,
      kind: 'text',
      text: `text of ${name}`,
      mode: 'full',
      digest: null,
      ...over,
    }) as StoredAttachment;
  const src = { type: 'file' as const, file_id: 'f1' };
  const brief = (blocks: Block[]) =>
    blocks.map((b) => (b.type === 'text' ? b.text.replace(/\n/g, ' ') : b.type));

  it('each kind goes its own way', () => {
    expect(brief(fileBlocks(file('a.md'), null))).toEqual([
      '<file name="a.md"> text of a.md </file>',
    ]);
    expect(fileBlocks(file('a.pdf', { kind: 'pdf', text: null }), src)).toEqual([
      { type: 'document', title: 'a.pdf', source: src },
    ]);
    expect(brief(fileBlocks(file('"a".png', { kind: 'image', text: null }), src))).toEqual([
      '<file name=" a .png"> (the image below)',
      'image',
    ]);
  });

  it('keeps the order and marks the end of what is cached', () => {
    const files = ['1.txt', '2.txt', '3.txt'].map((n) => ({ file: file(n), source: null }));
    const blocks = contextBlocks(files);
    expect(brief(blocks).map((b) => b.slice(12, 17))).toEqual(['1.txt', '2.txt', '3.txt']);
    expect(blocks.map((b) => 'cache_control' in b)).toEqual([false, false, true]);
    // A file added later leaves what was before it as it was.
    const more = contextBlocks([...files, { file: file('4.txt'), source: null }]);
    expect(more.slice(0, 2)).toEqual(blocks.slice(0, 2));
  });

  it('uses a digest once there is one', () => {
    const one = (o: Partial<StoredAttachment>) =>
      brief(contextBlocks([{ file: file('a.md', o), source: null }]))[0];
    expect(one({ mode: 'digest', digest: null })).toContain('text of a.md');
    expect(one({ mode: 'digest', digest: 'SHORT' })).toBe(
      '<file name="a.md" summary="true"> SHORT </file>',
    );
  });

  it('puts files before everything else', () => {
    const turns = [
      { role: 'user' as const, content: 'q1' },
      { role: 'assistant' as const, content: 'a1' },
      { role: 'user' as const, content: 'q2' },
    ];
    const out = withPrefix([{ type: 'text', text: 'FILE' }], turns);
    expect(brief(out[0]!.content as Block[])).toEqual(['FILE', 'q1']);
    expect(out.slice(1)).toEqual(turns.slice(1));
    expect(withPrefix([], turns)).toBe(turns);
  });
});

describe('in a session', () => {
  let dir: string;
  let store: SessionStore;
  let session: string;
  let n: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'meetcue-'));
    store = new SessionStore(join(dir, 't.db'));
    session = store.create({ language: 'ru', meetingType: 'call', context: '' }).id;
    n = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
    rmSync(dir, { recursive: true });
  });

  const add = (name: string, over: Partial<StoredAttachment> = {}) => {
    const id = `a${n++}`;
    const path = join(dir, id);
    writeFileSync(path, 'data');
    store.addAttachment({
      id,
      sessionId: session,
      chatId: null,
      name,
      kind: 'text',
      mime: 'text/plain',
      size: 4,
      tokens: 1,
      path,
      aiPath: path,
      text: `text of ${name}`,
      thumb: null,
      inContext: true,
      mode: 'full',
      digest: null,
      ...over,
    });
    return id;
  };
  const pdf = { kind: 'pdf' as const, mime: 'application/pdf', text: null };
  function files(upload = true) {
    const ai = {
      uploadFile: vi.fn(async (name: string) => `id-${name}`),
      deleteFile: vi.fn(async () => undefined),
      digest: vi.fn(async () => 'DIGEST'),
    };
    const onProblem = vi.fn();
    return { ai, onProblem, f: new SessionFiles({ store, ai, upload, onProblem }, session, 'ru') };
  }
  const text = (blocks: Block[]) => JSON.stringify(blocks);

  it('context files go with everything, files of one question only with it', async () => {
    add('cv.md');
    const once = add('shot.md', { inContext: false });
    const { f } = files();
    expect(text(await f.context(100))).toContain('cv.md');
    expect(text(await f.context(100))).not.toContain('shot.md');
    expect(text(await f.forQuestion([once]))).toContain('shot.md');
    expect(await f.forQuestion([])).toEqual([]);
    store.updateAttachment(once, { inContext: true });
    expect(text(await f.context(100))).toContain('shot.md');
    expect(await f.forQuestion([once])).toEqual([]); // it is there already
    store.updateAttachment(once, { inContext: false });
    expect(text(await f.context(100))).not.toContain('shot.md');
  });

  it('uploads a file once, and deletes it in the end', async () => {
    add('a.pdf', pdf);
    const { f, ai } = files();
    const first = await f.context(1000);
    expect(await f.context(1000)).toEqual(first);
    expect(first[0]).toMatchObject({ type: 'document', source: { file_id: 'id-a.pdf' } });
    expect(ai.uploadFile).toHaveBeenCalledTimes(1);
    await f.cleanUp();
    expect(ai.deleteFile).toHaveBeenCalledWith('id-a.pdf');
  });

  it('sends a file along when it cannot be uploaded, and says so when that is impossible', async () => {
    add('a.pdf', pdf);
    const { f, ai, onProblem } = files();
    ai.uploadFile.mockRejectedValue(new Error());
    expect((await f.context(1000))[0]).toMatchObject({
      source: { type: 'base64', data: 'ZGF0YQ==' },
    });
    expect(onProblem).not.toHaveBeenCalled();
    add('gone.pdf', { ...pdf, aiPath: join(dir, 'nowhere') });
    expect(await f.context(1000)).toHaveLength(1);
    expect(onProblem).toHaveBeenCalledTimes(1);
  });

  it('a slow upload does not hold a hint up', async () => {
    add('cv.md');
    add('slow.pdf', pdf);
    const { f, ai } = files();
    let done!: (id: string) => void;
    ai.uploadFile.mockReturnValue(new Promise((r) => (done = r)));
    const t0 = Date.now();
    expect(text(await f.context(50))).not.toContain('slow.pdf');
    expect(Date.now() - t0).toBeLessThan(1000);
    done('late');
    expect(text(await f.context(50))).toContain('late');
  });

  it('hints get digests, typed questions get the files', async () => {
    add('big.md', { mode: 'digest' });
    const { f, ai } = files();
    expect(text(await f.context(100))).toContain('text of big.md');
    expect(await f.makeDigests()).toBe(true);
    expect(await f.makeDigests()).toBe(false);
    expect(ai.digest).toHaveBeenCalledTimes(1);
    expect(text(await f.context(100))).toContain('DIGEST');
    expect(text(await f.context(100))).not.toContain('text of big.md');
    expect(text(await f.forQuestion([]))).toContain('text of big.md');
  });

  it('are stored with it, exported by name and deleted with it', () => {
    const draft = add('draft.md', { sessionId: null });
    add('cv.md');
    expect(store.attachments(null).map((a) => a.name)).toEqual(['draft.md']);
    store.moveAttachment(draft, session, 'p', 'p');
    expect(store.attachments(null)).toEqual([]);
    const chat = {
      id: 'c',
      kind: 'question' as const,
      tMs: 0,
      text: '',
      quote: null,
      fragments: null,
      status: 'done' as const,
    };
    store.upsertChat(session, { ...chat, attachments: [draft] });
    const s = store.get(session)!;
    expect(s.chat[0]!.attachments).toEqual([draft]);
    expect(s.attachments[0]).toMatchObject({ name: 'draft.md', inContext: true });
    expect(toMarkdown(s)).toContain('## Файлы\n\n- draft.md\n- cv.md');
    store.delete(session);
    expect(store.attachment(draft)).toBeNull();
  });
});
