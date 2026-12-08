import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClient } from '../../src/main/ai/client';
import { AutoEnd, type AutoEndOptions } from '../../src/main/session/autoEnd';
import { SessionController } from '../../src/main/session/controller';
import { mayBeFarewell } from '../../src/main/session/farewell';
import { SoundLog } from '../../src/main/session/echo';
import { AudioHistory } from '../../src/main/speakers/diarizer';
import type { VoiceEmbedder } from '../../src/main/speakers/embedder';
import { SessionStore } from '../../src/main/storage/sessions';
import type { SttHandlers } from '../../src/main/stt/provider';
import type { AppEvent } from '../../src/shared/types';

const SEC = 1000;
const MIN = 60 * SEC;

describe('mayBeFarewell', () => {
  it.each([
    'Всем спасибо, до связи!',
    'Хорошего дня.',
    'Ну всё, созвонимся.',
    'Пока!',
    'Да, всем пока',
    'Пока-пока',
    'Спасибо за встречу',
    'На этом всё, коллеги',
    'До свидания',
    'Давайте закругляться',
    'Анна, спасибо, можешь отключаться, до завтра',
    'Thanks everyone, bye!',
    'Talk soon.',
    "Let's wrap up here",
    'Have a great weekend',
    'Thank you for your time',
    'See you on Monday',
    'Okay, take care',
  ])('%j may be one', (s) => expect(mayBeFarewell(s)).toBe(true));

  it.each([
    'Пока не знаю, посмотрим',
    'Мы пока на этапе проектирования',
    'Добрый день, коллеги',
    'Когда будет готово?',
    'Спасибо, понял',
    'Это хороший вопрос',
    'По байту читаем файл',
    'We maintain two bytes of state',
    'Thanks, got it',
    'Could you see the screen?',
    'I will take care of the report',
    '',
  ])('%j is not', (s) => expect(mayBeFarewell(s)).toBe(false));
});

function setup(o: Partial<AutoEndOptions> = {}) {
  const events: string[] = [];
  const isOver = vi.fn(async () => ({ ended: true, confidence: 0.9 }));
  const a = new AutoEnd(
    { farewell: true, silenceMs: 5 * MIN, ...o },
    {
      isOver,
      onCountdown: (reason, endsAt) => events.push(`${reason} in ${(endsAt - Date.now()) / SEC}`),
      onCancel: () => events.push('cancel'),
      onEnd: (reason) => events.push(`END ${reason}`),
    },
  );
  a.setOnline(true);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { a, events, isOver, pass, say: (text: string) => a.heard(text, true) };
}

describe('AutoEnd', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('after a goodbye', () => {
    it('waits 15 s, counts down 15 s, ends', async () => {
      const { events, pass, say, isOver } = setup();
      say('Всем спасибо, пока!');
      await pass(14.5 * SEC);
      expect(events).toEqual([]);
      await pass(SEC);
      expect(events).toEqual(['auto_farewell in 15']);
      await pass(14 * SEC);
      expect(events).toHaveLength(1);
      await pass(1.5 * SEC);
      expect(events.at(-1)).toBe('END auto_farewell');
      expect(isOver).toHaveBeenCalledTimes(1);
      await pass(10 * MIN);
      expect(events).toHaveLength(2);
    });

    it('asks the model only after a goodbye', async () => {
      const { pass, say, isOver } = setup();
      say('Мы вчера выкатили релиз');
      await pass(MIN);
      expect(isOver).not.toHaveBeenCalled();
    });

    it.each([
      { ended: false, confidence: 0.95 },
      { ended: true, confidence: 0.79 },
    ])('does nothing on %j', async (r) => {
      const { events, pass, say, isOver } = setup();
      isOver.mockResolvedValue(r);
      say('Анна, спасибо, до завтра');
      await pass(2 * MIN);
      expect(events).toEqual([]);
      expect(isOver).toHaveBeenCalledTimes(1);
    });

    it('a question after it means that the meeting goes on', async () => {
      const { events, pass, say, isOver } = setup();
      say('Всем пока');
      await pass(3 * SEC);
      say('А, стойте, когда будет релиз?');
      await pass(2 * MIN);
      expect(events).toEqual([]);
      expect(isOver).not.toHaveBeenCalled();
    });

    it('so does a longer conversation', async () => {
      const { events, pass, say } = setup();
      say('Bye everyone');
      await pass(5 * SEC);
      for (let i = 0; i < 4; i++) say('By the way the second report is ready');
      await pass(2 * MIN);
      expect(events).toEqual([]);
    });

    it('a short "ok" only starts the wait again, and the model is asked again', async () => {
      const { events, pass, say, isOver } = setup();
      say('До связи');
      await pass(10 * SEC);
      say('Ага, давай');
      await pass(14 * SEC);
      expect(events).toEqual([]);
      await pass(2 * SEC);
      expect(events).toEqual(['auto_farewell in 15']);
      expect(isOver).toHaveBeenCalledTimes(2);
    });

    it('an answer that came after new speech does not count', async () => {
      const { a, events, pass, say, isOver } = setup();
      let answer!: (r: { ended: boolean; confidence: number }) => void;
      isOver.mockReturnValueOnce(new Promise((r) => (answer = r)));
      isOver.mockResolvedValue({ ended: false, confidence: 1 });
      say('Пока');
      await pass(5 * SEC);
      a.heard('подождите', false);
      answer({ ended: true, confidence: 1 });
      await pass(MIN);
      expect(events).toEqual([]);
    });

    it('speech during the countdown cancels it, partial speech included', async () => {
      const { a, events, pass, say } = setup();
      say('Всем пока');
      await pass(16 * SEC);
      a.heard('ой', false);
      await pass(2 * MIN);
      expect(events).toEqual(['auto_farewell in 15', 'cancel']);
      say('Ну теперь точно всем пока');
      await pass(16 * SEC);
      expect(events.at(-1)).toBe('auto_farewell in 15');
    });

    it('"keep recording" holds until a new goodbye', async () => {
      const { a, events, pass, say } = setup({ silenceMs: null });
      say('Всем пока');
      await pass(16 * SEC);
      a.keepGoing();
      await pass(30 * MIN);
      expect(events).toEqual(['auto_farewell in 15', 'cancel']);
      say('Да, пока');
      await pass(16 * SEC);
      expect(events).toHaveLength(3);
    });

    it('"end now" does not wait', async () => {
      const { a, events, pass, say } = setup();
      say('Всем пока');
      await pass(16 * SEC);
      a.endNow();
      expect(events.at(-1)).toBe('END auto_farewell');
    });

    it('survives failures of the model, but does not keep asking', async () => {
      const { events, pass, say, isOver } = setup();
      isOver.mockRejectedValueOnce(new Error());
      say('Всем пока');
      await pass(16 * SEC);
      expect(events).toEqual(['auto_farewell in 15']);

      const b = setup();
      b.isOver.mockRejectedValue(new Error());
      b.say('Всем пока');
      await b.pass(2 * MIN);
      expect(b.events).toEqual([]);
      expect(b.isOver).toHaveBeenCalledTimes(3);
    });

    it('can be turned off', async () => {
      const { events, pass, say, isOver } = setup({ farewell: false });
      say('Всем пока');
      await pass(2 * MIN);
      expect(events).toEqual([]);
      expect(isOver).not.toHaveBeenCalled();
    });
  });

  describe('in silence', () => {
    it('counts down 30 s after 5 minutes', async () => {
      const { events, pass } = setup();
      await pass(5 * MIN - SEC);
      expect(events).toEqual([]);
      await pass(2 * SEC);
      expect(events).toEqual(['auto_silence in 30']);
      await pass(30 * SEC);
      expect(events.at(-1)).toBe('END auto_silence');
    });

    it('a phrase starts it over', async () => {
      const { events, pass, say } = setup();
      await pass(4 * MIN);
      say('Алло');
      await pass(4 * MIN);
      expect(events).toEqual([]);
      await pass(MIN + SEC);
      expect(events).toHaveLength(1);
    });

    it('noise that is never recognized for good does not', async () => {
      const { a, events, pass } = setup();
      for (let i = 0; i < 10; i++) {
        await pass(30 * SEC);
        a.heard('эм', false);
        a.heard('  ', true);
      }
      await pass(SEC);
      expect(events[0]).toBe('auto_silence in 30');
    });

    it('asks again only after a whole new silence', async () => {
      const { a, events, pass } = setup();
      await pass(5 * MIN + SEC);
      a.keepGoing();
      await pass(5 * MIN - 2 * SEC);
      expect(events).toEqual(['auto_silence in 30', 'cancel']);
      await pass(3 * SEC);
      expect(events.at(-1)).toBe('auto_silence in 30');
    });

    it('is not what a lost connection sounds like', async () => {
      const { a, events, pass } = setup();
      await pass(4 * MIN);
      a.setOnline(false);
      await pass(20 * MIN);
      a.setOnline(true);
      await pass(4 * MIN);
      expect(events).toEqual([]);
      await pass(MIN + SEC);
      expect(events).toHaveLength(1);
      a.setOnline(false);
      expect(events.at(-1)).toBe('cancel');
    });

    it('can be turned off', async () => {
      const { events, pass } = setup({ silenceMs: null });
      await pass(60 * MIN);
      expect(events).toEqual([]);
    });
  });
});

describe('audio that goes on from a given time', () => {
  it('SoundLog', () => {
    const log = new SoundLog(10_000);
    log.add(Buffer.alloc(3200, 60));
    expect(log.heard(10_000, 10_050)).toBe(true);
    expect(log.heard(0, 9000)).toBe(true); // before the start: the first moment
    expect(log.heard(10_200, 10_300)).toBe(false);
  });
  it('AudioHistory', () => {
    const h = new AudioHistory(10_000);
    h.add(Buffer.alloc(3200, 1));
    expect(h.slice(10_000, 10_100)).toHaveLength(3200);
    expect(h.slice(0, 100)).toHaveLength(0);
  });
});

describe('ending and resuming a session', () => {
  let dir: string;
  let store: SessionStore;
  let events: AppEvent[];
  let stt: SttHandlers[];
  let voices: number[];
  let c: SessionController;
  let ended: Promise<void> | null;

  const embedder = (): VoiceEmbedder => ({
    embed: async () => [Float32Array.from({ length: 8 }, (_, i) => (i === voices[0] ? 1 : 0.01))],
    close: () => undefined,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), 'meetcue-'));
    store = new SessionStore(join(dir, 't.db'));
    events = [];
    stt = [];
    voices = [];
    ended = null;
    const ai = {
      warmUp: async () => undefined,
      needsResponse: async () => false,
      meetingEnded: async () => ({ ended: true, confidence: 0.95 }),
      stream: async () => '',
      deleteFile: async () => undefined,
    };
    c = new SessionController(
      { language: 'ru', meetingType: 'call', context: '', sources: ['them'] },
      {
        store,
        ai: ai as unknown as AiClient,
        sttKey: 'k',
        emit: (e) => events.push(e),
        audioDir: dir,
        voices: embedder(),
        autoEnd: { farewell: true, silenceMs: 5 * MIN },
        onAutoEnd: (reason) => (ended = c.stop(reason)),
        createProvider: (_o, h) => {
          stt.push(h);
          return {
            start: () => undefined,
            sendAudio: () => undefined,
            stop: async () => undefined,
          };
        },
      },
    );
    c.start();
    stt.at(-1)!.onStatus('connected');
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
    rmSync(dir, { recursive: true });
  });

  /** Something said at a given second of the current run. */
  const say = async (text: string, sec: number, who: number, label = 0) => {
    voices = [who];
    c.audio('them', Buffer.alloc(32 * 10_000, 60));
    const words = text
      .split(' ')
      .map((w, i) => ({ text: w, tMs: sec * SEC + i * 500, endMs: sec * SEC + (i + 1) * 500 }));
    const s = { text, speaker: label, tMs: sec * SEC, endMs: words.at(-1)!.endMs, words };
    stt.at(-1)!.onFinal(s);
    stt.at(-1)!.onEndpoint();
    await vi.advanceTimersByTimeAsync(10);
  };
  const saved = () => store.get(c.meta.id)!;
  const lines = () => saved().utterances.map((u) => `${u.tMs / SEC} ${u.speaker}: ${u.text}`);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('saves the reason, and a length without the silent tail', async () => {
    await say('Раз два три четыре', 2, 0);
    await pass(5 * MIN + 31 * SEC);
    await pass(3 * SEC);
    await ended;
    expect(saved()).toMatchObject({ status: 'ended', endReason: 'auto_silence', durationMs: 4000 });
    expect(events.some((e) => e.type === 'auto-end' && e.silenceSec === 300)).toBe(true);
  });

  it('a session stopped by hand is as long as it was', async () => {
    await say('Раз два три четыре', 2, 0);
    await pass(MIN);
    void c.stop();
    await pass(3 * SEC);
    expect(saved().endReason).toBe('manual');
    expect(saved().durationMs).toBeGreaterThanOrEqual(MIN);
  });

  it('goes on as the same session: times, voices and all', async () => {
    await say('Первый говорит вот это', 2, 0);
    await say('Второй отвечает вот так', 5, 1, 1);
    await say('Всем спасибо и пока', 8, 0);
    await pass(31 * SEC);
    await pass(3 * SEC);
    await ended;
    const { id } = c.meta;
    expect(saved()).toMatchObject({ endReason: 'auto_farewell', durationMs: 10_000 });
    const wav = join(dir, `${id}-them.wav`);
    const size = statSync(wav).size;
    store.nameSpeaker(id, { id: 0, name: 'Анна', role: '' });

    await pass(MIN);
    expect(c.resume(['them'], embedder())).toBe(10_000);
    expect(saved()).toMatchObject({ status: 'recording', endReason: null });
    stt.at(-1)!.onStatus('connected');
    // Speech recognition now calls them the other way round.
    await say('Снова второй что-то говорит', 1, 1, 0);
    await say('И снова первый говорит', 4, 0, 1);
    expect(lines()).toEqual([
      '2 0: Первый говорит вот это',
      '5 1: Второй отвечает вот так',
      '8 0: Всем спасибо и пока',
      '11 1: Снова второй что-то говорит',
      '14 0: И снова первый говорит',
    ]);
    expect(store.list()).toHaveLength(1);
    expect(saved().speakers[0]!.name).toBe('Анна');

    void c.stop();
    await pass(3 * SEC);
    expect(saved().endReason).toBe('manual');
    expect(saved().durationMs).toBeGreaterThan(10_000);
    expect(existsSync(wav) && statSync(wav).size).toBeGreaterThan(size);
  });

  it('after resuming, it can end by itself again', async () => {
    await say('Всем спасибо и пока', 1, 0);
    await pass(34 * SEC);
    await ended;
    ended = null;
    c.resume(['them'], embedder());
    stt.at(-1)!.onStatus('connected');
    await pass(2 * MIN);
    expect(ended).toBeNull(); // the old goodbye is forgotten
    await say('Вот теперь всем пока', 1, 0);
    await pass(34 * SEC);
    await ended;
    expect(saved()).toMatchObject({ endReason: 'auto_farewell', durationMs: 6000 });
  });
});
