import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EchoFilter, echoScore, similarity, SoundLog } from '../../src/main/session/echo';
import type { SttSegment } from '../../src/main/stt/provider';

/** Words of 300 ms each. */
const seg = (text: string, tMs: number): SttSegment => {
  const words = text
    .split(' ')
    .map((w, i) => ({ text: w, tMs: tMs + i * 300, endMs: tMs + (i + 1) * 300 }));
  return { text, speaker: null, tMs, endMs: words.at(-1)!.endMs, words };
};
const PHRASE = 'Расскажите, пожалуйста, про ваш опыт с Salesforce';

describe('similarity', () => {
  it('is 1 for equal, 0 for unrelated, and gradual in between', () => {
    expect(similarity('abc', 'abc')).toBe(1);
    expect(similarity('abc', 'xyz')).toBe(0);
    expect(similarity('abcdefghij', 'abcdefghXY')).toBeCloseTo(0.8);
    expect(similarity('', '')).toBe(1);
  });
});

describe('echoScore', () => {
  const score = (mine: SttSegment, ...theirs: SttSegment[]) =>
    echoScore(
      mine,
      theirs.flatMap((s) => s.words),
    );

  it('ignores case, punctuation and small recognition errors', () => {
    const heard = seg('расскажите пожалуста про ваш опыт сэйлсфорс', 1100);
    expect(score(seg(PHRASE.toLowerCase().replaceAll(',', ''), 1100), seg(PHRASE, 1000))).toBe(1);
    expect(
      score(seg('расскажите пожалуста про вашь опыт с salesforce', 1100), seg(PHRASE, 1000)),
    ).toBeGreaterThan(0.9);
    expect(score(heard, seg(PHRASE, 1000))).toBeGreaterThan(0.6);
  });

  it('is limited to two seconds', () => {
    const at = (ms: number) => score(seg(PHRASE, 10_000 + ms), seg(PHRASE, 10_000));
    expect(at(2000)).toBe(1);
    expect(at(-2000)).toBe(1);
    expect(at(6000)).toBeLessThan(0.8);
    expect(at(-6000)).toBeLessThan(0.8);
  });

  it('finds an echo of a part of a longer phrase, and of two phrases', () => {
    expect(score(seg('про ваш опыт с', 1700), seg(PHRASE, 1000))).toBe(1);
    const two = [seg('Хорошо, тогда вопрос', 1000), seg('про ваш опыт', 1900)];
    expect(score(seg('тогда вопрос про ваш', 1400), ...two)).toBe(1);
  });

  it('spares a reply that repeats a few of their words', () => {
    expect(score(seg('Мой опыт с Salesforce три года', 4000), seg(PHRASE, 1000))).toBeLessThan(0.8);
  });

  it('demands exact timing of a short phrase', () => {
    const theirs = seg('Вы согласны да', 1000); // their "да" is at 1600
    expect(score(seg('Да', 1700), theirs)).toBe(1);
    expect(score(seg('Да', 2400), theirs)).toBe(0);
  });

  it('copes with nothing', () => {
    expect(score(seg('Да', 0))).toBe(0);
    expect(score(seg('...', 0), seg('...', 0))).toBe(0);
  });
});

describe('EchoFilter', () => {
  let shown: string[];
  let filter: EchoFilter;
  let theyTalk: boolean;
  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    theyTalk = true;
    filter = new EchoFilter(
      {
        interim: (s) => shown.push(`~${s.text}`),
        final: (s) => shown.push(s.text),
        drop: () => shown.push('(drop)'),
        endpoint: () => shown.push('|'),
      },
      () => theyTalk,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('removes an echo whose original came first', () => {
    filter.theyFinal(seg(PHRASE, 1000));
    filter.final(seg(PHRASE, 1100));
    filter.endpoint();
    vi.runAllTimers();
    expect(shown).toEqual(['(drop)', '|']);
  });

  it('removes an echo that came before its original', () => {
    filter.interim(seg('Расскажите', 1100));
    filter.interim(seg('Расскажите, пожалуйста, про', 1100));
    filter.final(seg(PHRASE, 1100));
    filter.endpoint();
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1000);
    filter.theyInterim(seg(PHRASE, 1000));
    expect(shown).toEqual(['(drop)', '|']);
  });

  it('lets through what the user says over them, in order', () => {
    filter.theyFinal(seg(PHRASE, 1000));
    filter.final(seg('Секунду, я включу экран', 2000));
    filter.endpoint();
    filter.final(seg('Вот теперь видно', 3500));
    vi.runAllTimers();
    expect(shown).toEqual(['Секунду, я включу экран', '|', 'Вот теперь видно']);
  });

  it('holds a phrase no longer than 1.5 s', () => {
    filter.final(seg('Секунду, я включу экран', 2000));
    vi.advanceTimersByTime(1499);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(['Секунду, я включу экран']);
  });

  it('delays nothing while the other side is silent', () => {
    theyTalk = false;
    filter.interim(seg('Да', 5000));
    filter.final(seg('Да, конечно', 5000));
    filter.endpoint();
    expect(shown).toEqual(['~Да', 'Да, конечно', '|']);
  });

  it('keeps the same words when they are said while the other side is silent', () => {
    filter.theyFinal(seg(PHRASE, 1000));
    theyTalk = false;
    filter.final(seg(PHRASE, 1500));
    expect(shown).toEqual([PHRASE]);
  });

  it('lets go of what it holds at the end', () => {
    filter.final(seg('Всем спасибо, пока', 2000));
    filter.flush();
    expect(shown).toEqual(['Всем спасибо, пока']);
    vi.runAllTimers();
    expect(shown).toHaveLength(1);
  });
});

it('SoundLog knows when there was sound', () => {
  const log = new SoundLog();
  const chunk = (value: number) => {
    const b = Buffer.alloc(3200);
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(value, i);
    return b;
  };
  for (const v of [0, 0, 5000, 0, 0, 0]) log.add(chunk(v)); // sound from 200 to 300 ms
  expect(log.heard(200, 299)).toBe(true);
  expect(log.heard(-500, 250)).toBe(true);
  expect(log.heard(0, 150)).toBe(false);
  expect(log.heard(300, 9999)).toBe(false);
});
