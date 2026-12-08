// Every kind of request the app makes to Claude, once, for real: npm run eval:claude
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AiClient, type PromptBase } from '../../src/main/ai/client';
import { contextBlocks, fileBlocks, withPrefix } from '../../src/main/ai/fileBlocks';
import { answerTask, suggestTask } from '../../src/main/ai/prompts';
import { selectionTask } from '../../src/main/ai/selectionPrompts';
import type { StoredAttachment } from '../../src/main/storage/sessions';
import { classifySuggestion, parseCard } from '../../src/shared/card';

try {
  process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
} catch {
  // no such file
}
const ai = new AiClient(process.env.ANTHROPIC_API_KEY?.trim() ?? '');
const base: PromptBase = {
  meetingType: 'interview',
  language: 'ru',
  context: 'Я системный аналитик, 4 года опыта, последний проект: внедрение CRM в банке.',
};
const said = (text: string) => `<transcript>\n[0:10] THEM: ${text}\n</transcript>`;

async function ask(task: string, files: Parameters<typeof withPrefix>[0] = []) {
  const t0 = performance.now();
  let first = 0;
  let text = '';
  await ai.stream(base, withPrefix(files, [{ role: 'user', content: task }]), (full) => {
    first ||= performance.now() - t0;
    text = full;
  });
  console.log(
    `\n[first word ${Math.round(first)} ms, all ${Math.round(performance.now() - t0)} ms]\n${text}`,
  );
  return text;
}

describe('Claude', () => {
  it('the key', () => ai.verify());
  it('warming the cache', () => ai.warmUp(base));

  it('a hint', async () => {
    const q = 'Расскажите немного о себе и вашем опыте.';
    const text = await ask(suggestTask(said(q), 'THEM', q, []));
    const card = parseCard(text);
    expect(classifySuggestion(text)).toBe('card');
    expect(card.title).not.toBe('');
    expect(card.variants.length).toBeGreaterThanOrEqual(2);
    expect(text).toMatch(/[а-я]/);
  });

  it.each([
    'Какая сегодня погода хорошая, да?',
    'Здравствуйте! Как настроение, как добрались?',
    'Меня хорошо слышно?',
    'How are you doing today?',
    'Did you have a nice weekend?',
  ])('no hint for small talk: %s', async (q) => {
    expect(classifySuggestion(await ask(suggestTask(said(q), 'THEM', q, [])))).toBe('skip');
  });

  it.each([
    'Расскажите о ситуации, когда сроки проекта срывались.',
    'Какие у вас ожидания по зарплате?',
    'У вас есть вопросы к нам?',
    'Could you tell us if your team can deliver by Friday?',
    'Как вы себя чувствуете в конфликтных ситуациях?',
  ])('a hint for: %s', async (q) => {
    expect(classifySuggestion(await ask(suggestTask(said(q), 'THEM', q, [])))).toBe('card');
  });

  it('a typed question', () => ask(answerTask(said('Нам важен SLA.'), 'Что такое SLA?', null)));

  it('explain and reply', async () => {
    const line = '[0:10] THEM: We need a lower RTO before we sign.';
    const explained = await ask(selectionTask('explain', 'ru', line, line));
    expect(explained).not.toContain('## SHORT');
    const card = parseCard(await ask(selectionTask('reply', 'ru', line, line)));
    expect(card.variants.length).toBeGreaterThanOrEqual(2);
  });

  it('whether a phrase needs a reply', async () => {
    const asks = 'Нам бы это всё к пятнице получить от вас.';
    const tells = 'Мы вчера выкатили новый релиз на прод.';
    expect(await ai.needsResponse(`[0:10] THEM: ${asks}`, asks)).toBe(true);
    expect(await ai.needsResponse(`[0:10] THEM: ${tells}`, tells)).toBe(false);
  });

  it('a running summary', async () => {
    expect(await ai.updateSummary('', '[0:10] THEM: Бюджет миллион.')).toMatch(
      /миллион|million|1/i,
    );
  });

  it('a write-up', async () => {
    const r = await ai.finalSummary('ru', '', said('Бюджет миллион. Пришлите план до пятницы.'));
    console.log(r);
    expect(r.title).not.toBe('');
    expect(r.summary.actionItems.length).toBeGreaterThan(0);
  });

  it('files: upload, read, digest, delete', async () => {
    const pdf = readFileSync('tests/fixtures/cv.pdf');
    const id = await ai.uploadFile('cv.pdf', 'application/pdf', pdf);
    try {
      const file = { name: 'cv.pdf', kind: 'pdf', mode: 'full', text: null, digest: null };
      const source = { type: 'file' as const, file_id: id };
      const blocks = contextBlocks([{ file: file as StoredAttachment, source }]);
      await ai.warmUp(base, blocks);
      const text = await ask(
        answerTask(said('-'), 'Чьё резюме приложено? Только имя.', null),
        blocks,
      );
      expect(text).toMatch(/Anna|Анн/);
      expect(await ai.digest(fileBlocks(file as StoredAttachment, source), 'ru')).toMatch(
        /Petrova|Петров/,
      );
    } finally {
      await ai.deleteFile(id);
    }
  });
});
