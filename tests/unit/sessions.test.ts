import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toMarkdown } from '../../src/main/storage/markdown';
import { SessionStore } from '../../src/main/storage/sessions';
import type { Utterance } from '../../src/shared/types';

let dir: string;
let store: SessionStore;
const open = () => new SessionStore(join(dir, 't.db'));
const utt = (id: string, text: string, tMs = 0): Utterance => ({
  id,
  source: 'them',
  speaker: null,
  tMs,
  text,
});
const create = () => store.create({ language: 'ru', meetingType: 'call', context: 'ctx' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'meetcue-'));
  store = open();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true });
});

describe('SessionStore', () => {
  it('recovers a session that was never finished (AC9)', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'Привет', 1000));
    store.upsertUtterance(s.id, utt('2', 'Как дела', 9000));
    store.upsertChat(s.id, {
      id: 'c',
      kind: 'answer',
      tMs: 1,
      text: 'par',
      quote: null,
      fragments: null,
      status: 'streaming',
    });
    // No finish() and no close(): a second connection sees what a restart would see.
    const after = open();
    expect(after.recover()).toBe(1);
    const got = after.get(s.id)!;
    expect(got.status).toBe('ended');
    expect(got.durationMs).toBe(9000);
    expect(got.utterances.map((u) => u.text)).toEqual(['Привет', 'Как дела']);
    expect(got.chat[0]!.status).toBe('done');
    expect(after.recover()).toBe(0);
    after.close();
  });

  it('updates an utterance in place', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'раз'));
    store.upsertUtterance(s.id, utt('1', 'раз два'));
    expect(store.get(s.id)!.utterances.map((u) => u.text)).toEqual(['раз два']);
  });

  it('finds a session by a word of its transcript, ignoring case (AC10)', () => {
    const a = create();
    const b = create();
    store.upsertUtterance(a.id, utt('1', 'Обсудим Бюджет на квартал'));
    store.upsertUtterance(a.id, utt('2', 'и ещё Salesforce'));
    store.upsertUtterance(b.id, utt('3', 'Погода хорошая'));
    const ids = (q: string) => store.list(q).map((s) => s.id);
    expect(ids('бюджет')).toEqual([a.id]);
    expect(ids('БЮДЖ salesforce')).toEqual([a.id]);
    expect(ids('бюджет погода')).toEqual([]);
    expect(ids('')).toHaveLength(2);
    expect(ids('"*()')).toEqual([]);
  });

  it('search follows edits and deletion', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'старое'));
    store.upsertUtterance(s.id, utt('1', 'новое'));
    expect(store.list('старое')).toEqual([]);
    expect(store.list('новое')).toHaveLength(1);
    store.delete(s.id);
    expect(store.list('новое')).toEqual([]);
    expect(store.get(s.id)).toBeNull();
  });

  it('exports Markdown', () => {
    const s = create();
    store.upsertUtterance(s.id, utt('1', 'Когда будет готово?', 65_000));
    store.upsertChat(s.id, {
      id: 'c',
      kind: 'suggestion',
      tMs: 70_000,
      text: 'TITLE: Сроки\n## SHORT\nУточню',
      quote: null,
      fragments: null,
      status: 'done',
    });
    store.setSummary(s.id, 'Сроки релиза', { bullets: ['пункт'], actionItems: ['дело'] });
    const md = toMarkdown(store.get(s.id)!);
    for (const part of [
      '# Сроки релиза',
      '- пункт',
      '- [ ] дело',
      '**Собеседник** [01:05]: Когда',
      'Подсказка [01:10]: Сроки',
      '- Уточню',
    ])
      expect(md).toContain(part);
  });
});
