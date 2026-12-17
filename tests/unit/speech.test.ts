import { describe, expect, it } from 'vitest';
import { quickVerdict } from '../../src/core/ai/detector';
import { UtteranceAssembler } from '../../src/core/session/assembler';
import { toSegments } from '../../src/core/stt/deepgram';
import { answerText, classifySuggestion, parseCard } from '../../src/shared/card';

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
  it('reads cards of version 0.1, as they are in the history', () => {
    expect(parseCard('TITLE: Сроки\n## SHORT\nДавайте **уточню**.\n## CLARIFY\nКогда?')).toEqual({
      title: 'Сроки',
      type: null,
      clarify: [],
      answer: [],
      variants: [
        { kind: 'SHORT', text: 'Давайте **уточню**.' },
        { kind: 'CLARIFY', text: 'Когда?' },
      ],
    });
  });

  const full = [
    'TYPE: scenario',
    'TITLE: Поздние изменения',
    '## CLARIFY',
    '- За сколько до релиза?',
    '- Кто просит изменения?',
    '## ANSWER',
    'START: Если честно, такое бывает почти всегда.',
    '- сколько это стоит по времени',
    '- кто подписывается',
    'EXAMPLE: [вставь свой пример: поздний change request]',
    'CLOSE: Дальше это решение бизнеса.',
  ].join('\n');

  it('reads the questions to ask first, then the answer', () => {
    expect(parseCard(full)).toEqual({
      title: 'Поздние изменения',
      type: 'scenario',
      clarify: ['За сколько до релиза?', 'Кто просит изменения?'],
      answer: [
        { kind: 'start', text: 'Если честно, такое бывает почти всегда.' },
        { kind: 'point', text: 'сколько это стоит по времени' },
        { kind: 'point', text: 'кто подписывается' },
        { kind: 'example', text: '[вставь свой пример: поздний change request]' },
        { kind: 'close', text: 'Дальше это решение бизнеса.' },
      ],
      variants: [],
    });
    const labels = { start: 'Начни с', example: 'Пример', close: 'Добей', practice: 'На практике' };
    expect(answerText(parseCard(full).answer, labels)).toBe(
      'Начни с: Если честно, такое бывает почти всегда.\n- сколько это стоит по времени\n- кто подписывается\nПример: [вставь свой пример: поздний change request]\nДобей: Дальше это решение бизнеса.',
    );
  });

  it('a theory answer: a sentence, points and practice', () => {
    const card = parseCard(
      'TYPE: theory\nTITLE: AC\n## CLARIFY\n- На примере?\n- Про формат?\n## ANSWER\nКоротко: это условия приёмки.\n- пишу с PO\nPRACTICE: Given/When/Then.',
    );
    expect(card.answer.map((p) => p.kind)).toEqual(['text', 'point', 'practice']);
  });

  it('shows a card while it streams, without half markers', () => {
    // Every prefix parses, and nothing half-received shows up.
    for (let n = 0; n <= full.length; n++) {
      const card = parseCard(full.slice(0, n));
      expect(card.variants).toEqual([]);
      const shown = [card.title, ...card.clarify, ...card.answer.map((p) => p.text)].join(' ');
      expect(shown).not.toMatch(/\b(TYPE|TITLE|START|EXAMPLE|CLOSE|CLARIFY|ANSWER)\b|##/);
    }
    expect(parseCard('TYPE: scen').type).toBe(null);
    expect(parseCard('TYPE: open\nTITLE: x\n## CLARIFY\n- a').clarify).toEqual(['a']);
  });

  it('shows a reply that ignored the format', () => {
    expect(parseCard('Просто ответ').answer).toEqual([{ kind: 'text', text: 'Просто ответ' }]);
  });
});
