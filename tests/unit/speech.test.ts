import { describe, expect, it } from 'vitest';
import { quickVerdict } from '../../src/main/ai/detector';
import { UtteranceAssembler } from '../../src/main/session/assembler';
import { backoffMs, toSegments } from '../../src/main/stt/deepgram';
import { classifySuggestion, parseCard } from '../../src/shared/card';

describe('quickVerdict', () => {
  it.each(['Угу.', 'Ok, great.', 'Да, хорошо.', ''])('ignores %j', (s) =>
    expect(quickVerdict(s)).toBe('no'),
  );
  it.each([
    'Расскажите о себе.',
    'Ну а почему вы ушли',
    'Walk me through your last project',
    'И что насчёт сроков?',
    'Could you send it by Friday',
  ])('is quick about %j', (s) => expect(quickVerdict(s)).toBe('likely'));
  it.each(['Мы вчера выкатили релиз на прод.', 'We need this by Friday.'])(
    'leaves %j to the model',
    (s) => expect(quickVerdict(s)).toBe('unsure'),
  );
});

describe('UtteranceAssembler', () => {
  const setup = () => {
    const ended: string[] = [];
    const removed: string[] = [];
    const a = new UtteranceAssembler('them', {
      onUpdate: () => undefined,
      onCommit: () => undefined,
      onEnd: (u) => ended.push(u.text),
      onRemove: (id) => removed.push(id),
    });
    const seg = (text: string, speaker: number | null = null) => ({
      text,
      speaker,
      tMs: 0,
      endMs: 0,
      words: [],
    });
    return { a, ended, removed, seg };
  };
  it('joins final segments until the pause', () => {
    const { a, ended, seg } = setup();
    a.interim(seg('при'));
    a.final(seg('Привет.'));
    a.interim(seg('как'));
    a.final(seg('Как дела?'));
    expect(ended).toEqual([]);
    a.end();
    a.end();
    expect(ended).toEqual(['Привет. Как дела?']);
  });
  it('splits when the speaker changes', () => {
    const { a, ended, seg } = setup();
    a.final(seg('One.', 0));
    a.final(seg('Two.', 1));
    a.end();
    expect(ended).toEqual(['One.', 'Two.']);
  });
  it('keeps interim text when the connection drops', () => {
    const { a, ended, seg } = setup();
    a.final(seg('Начало'));
    a.interim(seg('и хвост'));
    a.end(true);
    expect(ended).toEqual(['Начало и хвост']);
  });
});

describe('deepgram helpers', () => {
  it('groups words by speaker', () => {
    const w = (word: string, start: number, speaker: number) => ({
      word,
      start,
      end: start + 0.5,
      speaker,
    });
    const got = toSegments('a b c', [w('a', 5, 0), w('b', 6, 0), w('c', 7, 1)], 1000);
    expect(got).toMatchObject([
      { text: 'a b', speaker: 0, tMs: 6000, endMs: 7500 },
      { text: 'c', speaker: 1, tMs: 8000, endMs: 8500 },
    ]);
  });
  it('backs off up to a limit', () => {
    expect([0, 1, 2, 20].map(backoffMs)).toEqual([500, 1000, 2000, 15_000]);
  });
});

describe('card', () => {
  it('waits until it is clear that the reply is not SKIP', () => {
    expect(['', 'SK', 'SKIP', 'SKIP\n', 'TITLE'].map(classifySuggestion)).toEqual([
      'pending',
      'pending',
      'skip',
      'skip',
      'card',
    ]);
  });
  it('parses a half-received card', () => {
    expect(parseCard('TITLE: Сроки\n## SHORT\nДавайте **уточню**.\n## DETA')).toEqual({
      title: 'Сроки',
      variants: [{ kind: 'SHORT', text: 'Давайте **уточню**.' }],
    });
    expect(parseCard('TIT').variants).toEqual([]);
  });
  it('shows a reply that ignored the format', () => {
    expect(parseCard('Просто ответ').variants[0]!.text).toBe('Просто ответ');
  });
});
