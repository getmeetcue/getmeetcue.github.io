import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { SpeakerLabels } from '../../src/core/session/labels';
import { IdbPersistence } from '../../src/core/storage/idb';
import { toMarkdown } from '../../src/core/storage/markdown';
import { SessionStore, type StoredAttachment } from '../../src/core/storage/sessions';
import { exportHistory, importHistory, toBase64 } from '../../src/core/storage/transfer';
import type { Utterance } from '../../src/shared/types';
import { browserProblem } from '../../src/ui/browser';
import { newStore } from './memory';

let store: SessionStore;
beforeEach(() => {
  store = newStore();
});

const utt = (id: string, text: string, tMs = 0): Utterance => ({
  id,
  source: 'them',
  speaker: null,
  tMs,
  text,
});
const create = (s = store) => s.create({ language: 'ru', meetingType: 'call', context: 'ctx' });
const file = (id: string, sessionId: string | null): Omit<StoredAttachment, 'addedAt'> => ({
  id,
  sessionId,
  chatId: null,
  name: 'cv.pdf',
  kind: 'pdf',
  mime: 'application/pdf',
  size: 4,
  aiSize: 4,
  tokens: 1,
  text: null,
  thumb: null,
  inContext: true,
  mode: 'full',
  digest: null,
});
const blob = (text: string) => new Blob([text], { type: 'application/pdf' });

describe('SessionStore', () => {
  it('updates an utterance in place and keeps them in order', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'раз', 1000));
    store.upsertUtterance(s.id, utt('2', 'позже', 5000));
    store.upsertUtterance(s.id, utt('3', 'между', 3000));
    store.upsertUtterance(s.id, utt('1', 'раз два', 1000));
    expect(store.get(s.id)!.utterances.map((u) => u.text)).toEqual(['раз два', 'между', 'позже']);
  });

  it('finds a session by words of its transcript', () => {
    const a = create();
    const b = create();
    store.upsertUtterance(a.id, utt('1', 'Обсудим Бюджет на квартал'));
    store.upsertUtterance(a.id, utt('2', 'и ещё Salesforce'));
    store.upsertUtterance(b.id, utt('3', 'Погода хорошая'));
    const ids = (q: string) => store.list(q).map((s) => s.id);
    expect(ids('бюджет')).toEqual([a.id]);
    expect(ids('БЮДЖ salesforce')).toEqual([a.id]);
    expect(ids('еще')).toEqual([a.id]);
    expect(ids('юджет')).toEqual([]); // the beginning of a word, not its middle
    expect(ids('бюджет погода')).toEqual([]);
    expect(ids('')).toHaveLength(2);
    expect(ids('"*()')).toEqual([]);
    store.upsertUtterance(a.id, utt('1', 'другое'));
    expect(ids('бюджет')).toEqual([]);
    store.setSummary(b.id, 'Про отпуск', { bullets: [], actionItems: [] });
    expect(ids('отпуск')).toEqual([b.id]);
  });

  it('gives out copies', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'x'));
    store.get(s.id)!.utterances.pop();
    expect(store.get(s.id)!.utterances).toHaveLength(1);
  });

  it('keeps names of speakers', () => {
    const s = create();
    store.nameSpeaker(s.id, { id: 1, name: 'Анна', role: 'PO' });
    store.nameSpeaker(s.id, { id: 0, name: 'Иван', role: '' });
    store.nameSpeaker(s.id, { id: 1, name: 'Анна', role: 'CPO' });
    expect(store.speakers(s.id).map((x) => x.name + x.role)).toEqual(['Иван', 'АннаCPO']);
    store.nameSpeaker(s.id, { id: 0, name: '', role: '' });
    expect(store.speakers(s.id)).toHaveLength(1);
  });

  it('deletes files together with their session', async () => {
    const s = create();
    await store.addAttachment(file('f', s.id), { original: blob('a'), ai: blob('a') });
    await store.addAttachment(file('draft', null), { original: blob('b'), ai: blob('b') });
    store.delete(s.id);
    expect(store.get(s.id)).toBeNull();
    expect(store.attachment('f')).toBeNull();
    expect(await store.blobs('f')).toBeNull();
    expect(store.attachments(null)).toHaveLength(1);
  });

  it('exports Markdown', () => {
    const s = create();
    store.upsertUtterance(s.id, { ...utt('1', 'Когда будет готово?', 65_000), speaker: 0 });
    store.upsertUtterance(s.id, { ...utt('2', 'Да', 66_000), speaker: 1 });
    store.nameSpeaker(s.id, { id: 0, name: 'Анна', role: 'PO' });
    store.upsertChat(s.id, {
      id: 'c',
      kind: 'suggestion',
      tMs: 70_000,
      text: 'TITLE: Сроки\n## SHORT\nУточню',
      quote: null,
      fragments: [{ ...utt('1', ''), utteranceId: '1', start: 0 }],
      status: 'done',
    });
    store.setSummary(s.id, 'Сроки релиза', { bullets: ['пункт'], actionItems: ['дело'] });
    const md = toMarkdown(store.get(s.id)!);
    for (const part of [
      '# Сроки релиза',
      '- пункт',
      '- [ ] дело',
      '**Анна, PO** [01:05]: Когда',
      '**Спикер 2** [01:06]: Да',
      'Подсказка [01:10, Анна, PO]: Сроки',
      '- Уточню',
    ])
      expect(md).toContain(part);
  });
});

describe('in IndexedDB', () => {
  let n = 0;
  let name = '';
  beforeEach(() => {
    name = `test-${n++}`;
  });
  const open = async () => {
    const db = await IdbPersistence.open(() => {
      throw new Error('not saved');
    }, name);
    const s = new SessionStore(db);
    await s.load();
    return { db, s };
  };

  it('a call cut short by closing the tab is all there', async () => {
    const { db, s } = await open();
    const { id } = create(s);
    s.upsertUtterance(id, utt('1', 'Привет', 1000));
    s.upsertUtterance(id, utt('2', 'Как дела', 9000));
    s.upsertChat(id, {
      id: 'c',
      kind: 'answer',
      tMs: 1,
      text: 'par',
      quote: null,
      fragments: null,
      status: 'streaming',
    });
    await db.flush();
    const after = await open();
    expect(after.s.recover()).toBe(1);
    expect(after.s.recover()).toBe(0);
    const got = after.s.get(id)!;
    expect(got).toMatchObject({ status: 'ended', durationMs: 9000, context: 'ctx' });
    expect(got.utterances.map((u) => u.text)).toEqual(['Привет', 'Как дела']);
    expect(got.chat[0]!.status).toBe('done');
  });

  it('saves by itself within a second', async () => {
    const { s } = await open();
    const { id } = create(s);
    s.upsertUtterance(id, utt('1', 'Привет'));
    await new Promise((r) => setTimeout(r, 800));
    expect((await open()).s.get(id)!.utterances).toHaveLength(1);
  });

  it('keeps files, in order, until they are deleted', async () => {
    const { db, s } = await open();
    const { id } = create(s);
    for (const f of ['b', 'a', 'c'])
      await s.addAttachment(file(f, id), { original: blob(f), ai: blob(f) });
    s.updateAttachment('a', { digest: 'D' });
    await db.flush();
    const again = await open();
    expect(again.s.attachments(id).map((a) => a.id)).toEqual(['b', 'a', 'c']);
    expect(again.s.attachment('a')!.digest).toBe('D');
    again.s.delete(id);
    await again.db.flush();
    const last = await open();
    expect(last.s.list()).toEqual([]);
    expect(last.s.attachments(id)).toEqual([]);
    expect(await last.s.blobs('a')).toBeNull();
  });

  it('a deleted session does not come back with a late save', async () => {
    const { db, s } = await open();
    const { id } = create(s);
    await db.flush();
    s.touch(id, 5);
    s.delete(id);
    await db.flush();
    expect((await open()).s.list()).toEqual([]);
  });
});

describe('moving the history to another computer', () => {
  const bytes = (text: string) => Buffer.from(text);

  it('brings sessions and files over, once', async () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'Привет'));
    store.nameSpeaker(s.id, { id: 0, name: 'Анна', role: '' });
    await store.addAttachment(file('f', s.id), { original: blob('ORIGINAL'), ai: blob('AI') });
    await store.addAttachment(file('draft', null), { original: blob('x'), ai: blob('x') });
    const text = await (await exportHistory(store)).text();

    const other = newStore();
    create(other);
    expect(await importHistory(other, text)).toBe(1);
    expect(await importHistory(other, text)).toBe(0);
    expect(other.list()).toHaveLength(2);
    const got = other.get(s.id)!;
    expect(got.utterances[0]!.text).toBe('Привет');
    expect(got.speakers[0]!.name).toBe('Анна');
    expect(got.attachments.map((a) => a.id)).toEqual(['f']);
    const blobs = (await other.blobs('f'))!;
    expect(await blobs.original.text()).toBe('ORIGINAL');
    expect(await blobs.ai.text()).toBe('AI');
    expect(other.attachments(null)).toEqual([]);
  });

  it('refuses other files and skips what is damaged', async () => {
    for (const bad of ['', 'nope', '[]', '{}', '{"format":"x","sessions":[]}'])
      await expect(importHistory(store, bad)).rejects.toThrow();
    const good = { ...store.get(create().id)!, id: 'ok' };
    const sessions = [
      null,
      5,
      { id: 'x' },
      { ...good, utterances: [{}] },
      { ...good, language: 'xx' },
      good,
    ];
    const text = JSON.stringify({ format: 'meetcue-history', sessions, attachments: [null, {}] });
    expect(await importHistory(newStore(), text)).toBe(1);
  });

  it('does not believe what a file says it is', async () => {
    const s = create();
    const text = JSON.stringify({
      format: 'meetcue-history',
      sessions: [{ ...store.get(s.id)!, id: 'new' }],
      attachments: [
        {
          meta: { ...file('evil', 'new'), name: 'a.png', mime: 'text/html', thumb: 'javascript:1' },
          original: btoa('<script>'),
          ai: btoa('<script>'),
        },
        { meta: { ...file('exe', 'new'), name: 'a.html' }, original: '', ai: '' },
        { meta: { ...file('alien', 'elsewhere') }, original: '', ai: '' },
      ],
    });
    await importHistory(store, text);
    expect(store.attachment('evil')).toMatchObject({
      kind: 'image',
      mime: 'image/png',
      thumb: null,
    });
    expect((await store.blobs('evil'))!.ai.type).toBe('image/png');
    expect(store.attachment('exe')).toBeNull();
    expect(store.attachment('alien')).toBeNull();
  });

  it('encodes large files', async () => {
    const big = Buffer.alloc(200_000, 7);
    expect(await toBase64(new Blob([big]))).toBe(big.toString('base64'));
    expect(await toBase64(new Blob([bytes('')]))).toBe('');
  });
});

describe('SpeakerLabels', () => {
  it('follows speech recognition, around speakers the user has made up', () => {
    const l = new SpeakerLabels();
    expect([l.resolve(0), l.resolve(1), l.resolve(0), l.resolve(null)]).toEqual([0, 1, 0, null]);
    expect(l.newSpeaker()).toBe(2);
    expect(l.resolve(2)).toBe(3);
    expect(l.resolve(2)).toBe(3);
  });
});

it('knows which browsers will do', () => {
  const mac =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
  expect(browserProblem(`${mac} Chrome/158.0.0.0 Safari/537.36`)).toBeNull();
  expect(browserProblem(`${mac} Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0`)).toBeNull();
  expect(browserProblem(`${mac} Chrome/120.0.0.0 Safari/537.36`)).toBe('old');
  expect(browserProblem('Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/27.2 Safari/605')).toBe(
    'browser',
  );
  expect(browserProblem('Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe(
    'browser',
  );
  expect(browserProblem('Mozilla/5.0 (Linux; Android 15) Chrome/158.0.0.0 Mobile')).toBe('mobile');
});
