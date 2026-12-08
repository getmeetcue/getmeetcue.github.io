import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClient, PromptBase } from '../../src/main/ai/client';
import type { Turn } from '../../src/main/ai/fileBlocks';
import { surroundings } from '../../src/main/ai/context';
import { SessionChat } from '../../src/main/session/chat';
import { SessionController } from '../../src/main/session/controller';
import { toMarkdown } from '../../src/main/storage/markdown';
import { SessionStore } from '../../src/main/storage/sessions';
import type { SttHandlers } from '../../src/main/stt/provider';
import type { SelectionFragment, Utterance } from '../../src/shared/types';

const SEC = 1000;
const utt = (id: string, sec: number, over: Partial<Utterance> = {}): Utterance => ({
  id,
  source: 'them',
  speaker: null,
  tMs: sec * SEC,
  text: `text-${id}`,
  ...over,
});
const frag = (u: Utterance, text = u.text): SelectionFragment => ({
  utteranceId: u.id,
  source: u.source,
  speaker: u.speaker,
  tMs: u.tMs,
  start: Math.max(0, u.text.indexOf(text)),
  text,
});

/** Claude whose replies the test finishes by hand. */
function fakeAi() {
  const calls: { prompt: string; signal?: AbortSignal; finish: (text: string) => void }[] = [];
  const stream = (
    _base: PromptBase,
    turns: Turn[],
    onText: (t: string) => void,
    signal?: AbortSignal,
  ) =>
    new Promise<string>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
      calls.push({
        prompt: String(turns.at(-1)!.content),
        signal,
        finish: (text) => {
          onText(text);
          resolve(text);
        },
      });
    });
  const ai = { stream, warmUp: async () => undefined, needsResponse: async () => true };
  return { calls, ai: ai as unknown as AiClient };
}

let dir: string;
let store: SessionStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'meetcue-'));
  store = new SessionStore(join(dir, 't.db'));
});
afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(dir, { recursive: true });
});

describe('surroundings', () => {
  const all = [0, 60, 179, 180, 300, 420, 421, 900].map((s) => utt(String(s), s));
  const ids = (f: Utterance[]) =>
    surroundings(
      all,
      f.map((u) => frag(u)),
    ).map((u) => u.id);

  it('takes two minutes each way', () => {
    expect(ids([all[4]!])).toEqual(['180', '300', '420']);
  });
  it('stretches from the first to the last selected utterance', () => {
    expect(ids([all[1]!, all[4]!])).toEqual(['0', '60', '179', '180', '300', '420']);
  });
  it('puts late arrivals in order and leaves the input alone', () => {
    const mixed = [utt('b', 10), utt('a', 5)];
    expect(surroundings(mixed, [frag(mixed[0]!)]).map((u) => u.id)).toEqual(['a', 'b']);
    expect(mixed[0]!.id).toBe('b');
  });
});

describe('the request to Claude', () => {
  const run = async (fragments: SelectionFragment[], utterances: Utterance[]) => {
    const { ai, calls } = fakeAi();
    const s = store.create({ language: 'ru', meetingType: 'call', context: '' });
    const chat = new SessionChat({ store, ai, emit: () => undefined }, s.id, s as never);
    const done = chat.select('explain', fragments, utterances, 0);
    calls[0]!.finish('ok');
    await done;
    const tag = (name: string) =>
      new RegExp(`<${name}>\n([^]*?)\n</${name}>`).exec(calls[0]!.prompt)![1]!;
    return { selection: tag('selection'), transcript: tag('transcript'), prompt: calls[0]!.prompt };
  };

  it('labels every speaker of a selection across utterances', async () => {
    const all = [
      utt('1', 5, { speaker: 0, text: 'Нужен SLA' }),
      utt('2', 8, { speaker: 1, text: 'И RTO' }),
      utt('3', 9, { source: 'me', text: 'Понял вас' }),
    ];
    const r = await run([frag(all[0]!, 'SLA'), frag(all[1]!), frag(all[2]!, 'Понял')], all);
    expect(r.selection).toBe('[0:05] THEM-1: SLA\n[0:08] THEM-2: И RTO\n[0:09] ME: Понял');
    expect(r.transcript).toContain('THEM-1: Нужен SLA');
  });

  it('sends partial text as selected, though the transcript does not have it yet', async () => {
    const partial = utt('live', 30, { text: 'ну вот этот ваш эс эл' });
    const r = await run([frag(partial, 'эс эл')], [utt('1', 10)]);
    expect(r.selection).toBe('[0:30] THEM: эс эл');
    expect(r.transcript).toBe('[0:10] THEM: text-1');
  });

  it('asks for the language of the call', async () => {
    const u = utt('1', 1, { text: 'English words' });
    expect((await run([frag(u)], [u])).prompt).toContain('Reply in Russian');
  });
});

describe('priority over automatic hints', () => {
  it('starts at once, interrupts nothing, and outlives Stop', async () => {
    vi.useFakeTimers();
    const { ai, calls } = fakeAi();
    let stt!: SttHandlers;
    const c = new SessionController(
      { language: 'en', meetingType: 'call', context: '', sources: ['them'] },
      {
        store,
        ai,
        sttKey: 'k',
        emit: () => undefined,
        audioDir: null,
        autoEnd: { farewell: false, silenceMs: null },
        onAutoEnd: () => undefined,
        voices: null,
        createProvider: (_o, h) => {
          stt = h;
          return {
            start: () => undefined,
            sendAudio: () => undefined,
            stop: async () => undefined,
          };
        },
      },
    );
    c.start();
    const say = async (text: string) => {
      stt.onFinal({ text, speaker: 0, tMs: 0, endMs: 0, words: [] });
      stt.onEndpoint();
      await vi.advanceTimersByTimeAsync(1000);
    };
    await say('Could you tell us about Salesforce?');
    await say('And how much would it cost?');
    expect(calls).toHaveLength(1); // one hint is running, one is waiting

    const said = store.get(c.meta.id)!.utterances[0]!;
    const selected = c.select('reply', [frag(said)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).toContain('TASK: REPLY');
    expect(calls[0]!.signal!.aborted).toBe(false);

    calls[0]!.finish('TITLE: x\n## SHORT\ny');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[2]!.prompt).toContain('how much'); // the waiting hint was not lost

    await c.stop();
    expect(calls[2]!.signal!.aborted).toBe(true);
    calls[1]!.finish('TITLE: t\n## SHORT\nYes');
    await selected;
    const card = store.get(c.meta.id)!.chat.find((i) => i.kind === 'reply')!;
    expect(card).toMatchObject({ status: 'done', text: 'TITLE: t\n## SHORT\nYes' });
  });
});

describe('storage', () => {
  it('keeps the quote and its source, and exports them', () => {
    const s = store.create({ language: 'ru', meetingType: 'call', context: '' });
    const fragments = [frag(utt('1', 1, { text: 'раз' })), frag(utt('2', 2, { text: 'два' }))];
    const base = { tMs: 0, quote: 'раз\nдва', fragments, status: 'done' as const };
    store.upsertChat(s.id, { ...base, id: 'a', kind: 'explain', text: 'Смысл' });
    store.upsertChat(s.id, { ...base, id: 'b', kind: 'reply', text: 'TITLE: Т\n## SHORT\nДа' });
    const got = store.get(s.id)!;
    expect(got.chat.map((c) => c.fragments)).toEqual([fragments, fragments]);
    const md = toMarkdown(got);
    for (const part of ['**Пояснение [00:00]**', '> раз\n> два', 'Смысл', '- Да'])
      expect(md).toContain(part);
  });

  it('upgrades a database made by version 0.1.0', () => {
    const path = join(dir, 'old.db');
    new SessionStore(path).close();
    const raw = new Database(path);
    raw.exec('ALTER TABLE chat DROP COLUMN fragments');
    raw.exec(
      "INSERT INTO sessions (id, started_at, language, meeting_type, context) VALUES ('s',1,'ru','call','')",
    );
    raw.exec(
      "INSERT INTO chat (id, session_id, kind, t_ms, text, status) VALUES ('c','s','answer',0,'old','done')",
    );
    raw.close();
    const upgraded = new SessionStore(path);
    expect(upgraded.get('s')!.chat[0]).toMatchObject({ text: 'old', fragments: null });
    upgraded.close();
  });
});
