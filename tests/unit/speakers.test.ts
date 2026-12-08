import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClient } from '../../src/main/ai/client';
import { buildTranscript, EMPTY_SUMMARY } from '../../src/main/ai/context';
import { SessionController } from '../../src/main/session/controller';
import { AudioHistory, cutPieces } from '../../src/main/speakers/diarizer';
import type { VoiceEmbedder } from '../../src/main/speakers/embedder';
import { SpeakerTracker } from '../../src/main/speakers/tracker';
import { toMarkdown } from '../../src/main/storage/markdown';
import { SessionStore } from '../../src/main/storage/sessions';
import type { SttHandlers } from '../../src/main/stt/provider';
import type { AppEvent } from '../../src/shared/types';

const DIM = 64;
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
/** A phrase by person `who`: their own direction, plus some noise. */
function voice(who: number, noise = 0.06): Float32Array {
  return Float32Array.from({ length: DIM }, (_, i) => (i === who ? 1 : 0) + rnd() * noise);
}
const blend = (a: Float32Array, b: Float32Array) => a.map((x, i) => x + b[i]!);

beforeEach(() => {
  seed = 42;
});

/** Adds phrases and keeps the labels as a transcript would. */
function session(t = new SpeakerTracker()) {
  const labels = new Map<string, number>();
  let n = 0;
  const apply = (c: Map<string, number>) => c.forEach((s, id) => labels.set(id, s));
  const say = (vec: Float32Array | null, fast: string | null, ms = 3000) => {
    const id = `u${n++}`;
    apply(t.add(id, vec, ms, fast));
    return id;
  };
  return { t, labels, say, apply, at: (id: string) => labels.get(id) };
}

describe('SpeakerTracker', () => {
  it('tells people apart by voice when speech recognition hears one speaker', () => {
    const s = session();
    const ids = [0, 1, 2, 0, 1, 2, 0].map((who) => s.say(voice(who), 'a:0'));
    expect(ids.map(s.at)).toEqual([0, 1, 2, 0, 1, 2, 0]);
  });

  it('keeps one person whom speech recognition hears as two', () => {
    const s = session();
    const ids = ['a:0', 'a:1', 'a:0', 'a:3'].map((fast) => s.say(voice(0), fast));
    expect(ids.map(s.at)).toEqual([0, 0, 0, 0]);
  });

  it('keeps numbers when speech recognition starts numbering anew', () => {
    const s = session();
    s.say(voice(0), '1:0');
    s.say(voice(1), '1:1');
    expect([s.say(voice(1), '2:0'), s.say(voice(0), '2:1')].map(s.at)).toEqual([1, 0]);
  });

  it('merges two labels once their voices prove to be one, and reuses the free number', () => {
    const s = session();
    const a = s.say(voice(0), null);
    // So noisy at first that it looked like someone else.
    const odd = s.say(
      blend(
        voice(0),
        voice(5).map((x) => x * 4),
      ),
      null,
    );
    expect(s.at(odd)).toBe(1);
    const between = [1, 1.5, 2, 2.5, 3].map((k) =>
      s.say(
        blend(
          voice(0),
          voice(5).map((x) => x * k),
        ),
        null,
      ),
    );
    s.say(voice(0), null);
    expect(new Set([a, odd, ...between].map(s.at)).size).toBeLessThanOrEqual(2);
  });

  it('splits two people who were taken for one', () => {
    const s = session();
    // Alike enough to be confused while little has been said.
    const [a, b] = [blend(voice(0), voice(9)), blend(voice(1), voice(9))];
    const like = (v: Float32Array) => v.map((x) => x + rnd() * 0.03);
    const ids = [a, b, a, b, a, b, a, b].map((v) => s.say(like(v), 'a:0'));
    expect(ids.map(s.at)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
  });

  it('labels by speech recognition what is too short to hear a voice in', () => {
    const s = session();
    s.say(voice(0), 'a:0');
    s.say(voice(1), 'a:1');
    expect(s.at(s.say(null, 'a:1', 200))).toBe(1);
    expect(s.t.resolve('a:1')).toBe(1);
    expect(s.t.resolve('a:7')).toBeNull();
  });

  it('labels an early short phrase as soon as its label becomes known', () => {
    const s = session();
    const early = s.say(null, 'a:0', 200);
    expect(s.at(early)).toBeUndefined();
    s.say(voice(0), 'a:0');
    expect(s.at(early)).toBe(0);
  });

  it('believes speech recognition until it hears a first voice', () => {
    const s = session();
    const short = [0, 1, 0].map((n) => {
      s.apply(s.t.addMute(`m${s.labels.size}`, 200, `a:${n}`));
      return s.at(`m${s.labels.size - 1}`);
    });
    expect(short).toEqual([0, 1, 0]);
    expect(s.at(s.say(voice(4), 'a:1'))).toBe(1);
  });

  it('a correction by the user stays and guides what follows', () => {
    const s = session();
    const wrong = s.say(voice(0), 'a:0');
    s.say(voice(0), 'a:0');
    const m = s.t.manual(wrong, 'new', 0);
    s.apply(m.changes);
    expect(m.speaker).toBe(1);
    expect(s.at(wrong)).toBe(1);
    for (let i = 0; i < 4; i++) s.say(voice(0), 'a:0');
    expect(s.at(wrong)).toBe(1);

    const t = session();
    const first = t.say(voice(3), 'a:0', 800);
    t.say(voice(1), 'a:1');
    t.apply(t.t.manual(first, 'new', t.at(first)!).changes);
    expect(t.at(t.say(voice(3), 'a:0'))).toBe(t.at(first));
  });

  it('never merges two people with names', () => {
    const s = session();
    s.say(voice(0), null);
    s.say(voice(1), null);
    s.t.name(0);
    s.t.name(1);
    const ids = [1, 2, 3].map(() => s.say(blend(voice(0), voice(1)), null));
    ids.forEach((id) => expect([0, 1, 2]).toContain(s.at(id)));
    expect(new Set(s.labels.values())).toContain(0);
    expect(new Set(s.labels.values())).toContain(1);
  });

  it('lives on with the labels of speech recognition alone', () => {
    const s = session();
    const unknown = s.say(null, 'a:4', 200);
    s.apply(s.t.giveUpOnVoices());
    expect(s.at(unknown)).toBe(0);
    expect([s.t.resolve('a:4'), s.t.resolve('a:2'), s.t.resolve('a:4')]).toEqual([0, 1, 0]);
  });

  it('finds where the voice changes inside a phrase', () => {
    const t = new SpeakerTracker();
    const [a, b] = [() => voice(0), () => voice(1)];
    expect(t.findChange([a(), a(), b(), b()])).toBe(2);
    expect(t.findChange([a(), a(), a(), a()])).toBeNull();
    expect(t.findChange([a(), b()])).toBeNull(); // too short for strangers
    t.add('1', voice(0), 3000, null);
    t.add('2', voice(1), 3000, null);
    expect(t.findChange([a(), b()])).toBe(1); // but not for people already met
  });
});

describe('audio', () => {
  it('AudioHistory returns audio by time, across chunks and past its ends', () => {
    const h = new AudioHistory();
    for (let i = 0; i < 10; i++) h.add(Buffer.alloc(3200, i)); // 100 ms each
    expect([...new Set(h.slice(250, 450))]).toEqual([2, 3, 4]);
    expect(h.slice(250, 450)).toHaveLength(200 * 32);
    expect(h.slice(900, 5000)).toHaveLength(100 * 32);
    for (let i = 0; i < 1300; i++) h.add(Buffer.alloc(3200));
    expect(h.slice(0, 500)).toHaveLength(0);
  });

  it('cutPieces leaves no short tail', () => {
    const words = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ text: 'w', tMs: i * 500, endMs: i * 500 + 500 }));
    expect(cutPieces(words(2))).toEqual([0]);
    expect(cutPieces(words(6))).toEqual([0, 3]);
    expect(cutPieces(words(7))).toEqual([0, 3]);
  });
});

describe('in a session', () => {
  let dir: string;
  let store: SessionStore;
  let events: AppEvent[];
  let stt: SttHandlers;
  let replies: ((v: Float32Array[]) => void)[];
  let fail: (() => void) | null;
  let controller: SessionController;

  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), 'meetcue-'));
    store = new SessionStore(join(dir, 't.db'));
    events = [];
    replies = [];
    fail = null;
    const embedder: VoiceEmbedder = {
      embed: () =>
        new Promise((resolve, reject) => {
          replies.push(resolve);
          fail = () => reject(new Error());
        }),
      close: () => undefined,
    };
    const prompts: string[] = [];
    const ai = {
      warmUp: async () => undefined,
      needsResponse: async () => true,
      stream: async (_b: unknown, turns: { content: string }[], onText: (t: string) => void) => {
        prompts.push(turns.at(-1)!.content);
        onText('TITLE: t\n## SHORT\nx');
      },
      prompts,
    };
    controller = new SessionController(
      { language: 'ru', meetingType: 'call', context: '', sources: ['them'] },
      {
        store,
        ai: ai as unknown as AiClient,
        sttKey: 'k',
        emit: (e) => events.push(e),
        audioDir: null,
        autoEnd: { farewell: false, silenceMs: null },
        onAutoEnd: () => undefined,
        voices: embedder,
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
    controller.start();
    stt.onStatus('connected');
    controller.audio('them', Buffer.alloc(32 * 60_000, 1));
    Object.assign(globalThis, { prompts });
  });
  afterEach(async () => {
    vi.useRealTimers();
    store.close();
    rmSync(dir, { recursive: true });
  });

  let clock = 0;
  beforeEach(() => {
    clock = 0;
  });
  const say = (text: string, label = 0, wordMs = 500) => {
    const words = text
      .split(' ')
      .map((w, i) => ({ text: w, tMs: clock + i * wordMs, endMs: clock + (i + 1) * wordMs }));
    const s = { text, speaker: label, tMs: clock, endMs: words.at(-1)!.endMs, words };
    clock = s.endMs + 500;
    stt.onFinal(s);
    stt.onEndpoint();
  };
  const answer = async (...v: Float32Array[]) => {
    await vi.advanceTimersByTimeAsync(0);
    replies.shift()!(v);
    await vi.advanceTimersByTimeAsync(0);
  };
  const lines = () =>
    store.get(controller.meta.id)!.utterances.map((u) => `${u.speaker ?? '?'}: ${u.text}`);

  it('shows the text at once, and the speaker when it is known', async () => {
    say('Раз два три четыре');
    expect(lines()).toEqual(['?: Раз два три четыре']);
    const before = events.filter((e) => e.type === 'utterance').length;
    await answer(voice(0));
    expect(lines()).toEqual(['0: Раз два три четыре']);
    expect(events.filter((e) => e.type === 'utterance')).toHaveLength(before);
    const fixes = events.filter((e) => e.type === 'utterances');
    expect(fixes).toHaveLength(1);
    expect(fixes[0]!.utterances[0]).toMatchObject({ speaker: 0, interim: '' });
  });

  it('guesses at once once it has met the speaker', async () => {
    say('Раз два три четыре', 3);
    await answer(voice(0));
    say('Пять шесть семь', 3);
    expect(lines()[1]).toBe('0: Пять шесть семь');
  });

  it('splits an utterance by two people in place', async () => {
    say('a1 a2 a3 a4 a5 a6 b1 b2 b3 b4 b5 b6');
    await answer(voice(0), voice(0), voice(0), voice(1), voice(1));
    expect(lines()).toEqual(['0: a1 a2 a3 a4 a5 a6', '1: b1 b2 b3 b4 b5 b6']);
    const [first, second] = store.get(controller.meta.id)!.utterances;
    const split = events.find((e) => e.type === 'utterances')!;
    expect(split.utterances[1]).toMatchObject({ id: second!.id, splitFrom: first!.id, tMs: 3000 });
    expect(store.list('b4')).toHaveLength(1);
  });

  it('a failure of the voices does not stop the transcript', async () => {
    say('Раз два три четыре', 0);
    await vi.advanceTimersByTimeAsync(0);
    fail!();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.filter((e) => e.type === 'diarization-degraded')).toHaveLength(1);
    say('Пять шесть семь', 1);
    say('Восемь девять десять', 0);
    expect(lines()).toEqual([
      '0: Раз два три четыре',
      '1: Пять шесть семь',
      '0: Восемь девять десять',
    ]);
    expect(events.filter((e) => e.type === 'diarization-degraded')).toHaveLength(1);
  });

  it('hung voices do not hold up the transcript either', () => {
    for (let i = 0; i < 40; i++) say(`Фраза номер ${i} подряд`);
    expect(lines()).toHaveLength(40);
  });

  it('names and corrections are saved, sent to Claude and exported', async () => {
    say('Когда будет готов релиз?', 0);
    await answer(voice(0));
    say('Я бы не торопился с этим', 1);
    await answer(voice(1));
    controller.renameSpeaker({ id: 0, name: 'Анна', role: 'PO' });
    const [first, second] = store.get(controller.meta.id)!.utterances;
    controller.setSpeaker(second!.id, 'new');
    expect(lines()[1]).toMatch(/^2: /);
    controller.setSpeaker(second!.id, 0);
    expect(lines()[1]).toMatch(/^0: /);
    controller.setSpeaker(second!.id, 1);

    say('Вы успеете до пятницы?', 0);
    await answer(voice(0));
    await vi.advanceTimersByTimeAsync(2000);
    const { prompts } = globalThis as unknown as { prompts: string[] };
    expect(prompts.at(-1)).toContain('THEM-1 (Анна, PO): Когда будет готов релиз?');
    expect(prompts.at(-1)).toContain('THEM-1 (Анна, PO) just said:');

    const s = store.get(controller.meta.id)!;
    expect(s.speakers).toEqual([{ id: 0, name: 'Анна', role: 'PO' }]);
    const hint = s.chat.findLast((c) => c.kind === 'suggestion')!;
    expect(hint.fragments!.at(-1)!.utteranceId).toBe(s.utterances[2]!.id);
    const md = toMarkdown(s);
    expect(md).toContain('**Анна, PO** [00:00]: Когда');
    expect(md).toContain(', Анна, PO]');
    expect(md).toContain('**Спикер 2**');
    expect(first!.speaker).toBe(0);
    store.nameSpeaker(s.id, { id: 0, name: '', role: '' });
    expect(store.speakers(s.id)).toEqual([]);
  });

  it('transcripts without names are as before', () => {
    const u = { id: '1', source: 'them' as const, speaker: 1, tMs: 0, text: 'x' };
    expect(buildTranscript([u], EMPTY_SUMMARY)).toContain('[0:00] THEM-2: x');
  });
});
