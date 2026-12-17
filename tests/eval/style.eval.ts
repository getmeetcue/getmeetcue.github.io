// Do hints sound like a person talking? Old and new prompts on the same questions, for real.
// npm run eval:style. The report goes to tests/eval/out/style.html.
import Anthropic from '@anthropic-ai/sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { AiClient, type PromptBase } from '../../src/core/ai/client';
import { contextBlock, COUNTING, LANG, STOP_WORDS, suggestTask } from '../../src/core/ai/prompts';
import { selectionTask } from '../../src/core/ai/selectionPrompts';
import { answerText, type Card, parseCard } from '../../src/shared/card';
import { CONFIG } from '../../src/shared/config';
import type { Language } from '../../src/shared/types';
import { OLD_REPLY, oldSystemPrompt } from './style/before';
import { CASES, CV, type StyleCase } from './style/cases';

try {
  process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
} catch {
  // no such file
}
const KEY = process.env.ANTHROPIC_API_KEY?.trim() ?? '';
const ai = new AiClient(KEY);
const raw = new Anthropic({ apiKey: KEY, maxRetries: 3 });

const line = (c: StyleCase) => `[0:42] THEM: ${c.q}`;
const baseOf = (c: StyleCase): PromptBase => ({
  meetingType: c.meeting ?? 'interview',
  language: c.language,
  context: CV,
});

/** What the user message is, for either prompt. */
function task(c: StyleCase, old: boolean): string {
  if (c.via !== 'reply')
    return suggestTask(`<transcript>\n${line(c)}\n</transcript>`, 'THEM', c.q, []);
  if (!old) return selectionTask('reply', c.language, line(c), line(c));
  return `<transcript>\n${line(c)}\n</transcript>\n\n<selection>\n${line(c)}\n</selection>\n\n${OLD_REPLY}\nReply in ${LANG[c.language]}, whatever language the selection is in.`;
}

/** The same request as the app makes, with the system prompt as it used to be. */
async function oldHint(c: StyleCase): Promise<string> {
  const b = baseOf(c);
  const r = await raw.beta.messages.create({
    model: CONFIG.models.assistant,
    max_tokens: 2000,
    thinking: { type: 'between_tools' },
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [
      { type: 'text', text: oldSystemPrompt(b.meetingType, b.language) },
      { type: 'text', text: contextBlock(b.context) },
    ],
    messages: [{ role: 'user', content: task(c, true) }],
  });
  return r.content.flatMap((x) => (x.type === 'text' ? [x.text] : [])).join('');
}

const newHint = (c: StyleCase) =>
  ai.stream(baseOf(c), [{ role: 'user', content: task(c, false) }], () => undefined);

const LABELS = {
  ru: { start: 'Начни с', example: 'Пример', close: 'Добей', practice: 'На практике' },
  en: { start: 'Start with', example: 'Example', close: 'Close with', practice: 'In practice' },
};

/** What the user says aloud: the answer, without the questions to ask first. */
function speech(card: Card, language: Language): string {
  if (card.variants.length)
    return card.variants
      .filter((v) => v.kind === 'SHORT' || v.kind === 'DETAILED')
      .map((v) => `[${v.kind}] ${v.text}`)
      .join('\n\n');
  return answerText(card.answer, LABELS[language]);
}

/** A card as the user sees it. */
function shown(card: Card, language: Language): string {
  if (card.variants.length) return card.variants.map((v) => `[${v.kind}] ${v.text}`).join('\n\n');
  const clarify = card.clarify.map((q) => `- ${q}`).join('\n');
  const u = language === 'ru' ? ['Уточнить', 'Ответ'] : ['Clarify', 'Answer'];
  return `${u[0]}:\n${clarify}\n\n${u[1]}:\n${answerText(card.answer, LABELS[language])}`;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Russian words in all their forms; "данные" (data) is a word of the trade, not bookish. */
const STEMS: Record<Language, RegExp[]> = {
  ru: [
    /осуществл/i,
    /(^|[^\p{L}])явля(ет|ют|л|вш)/iu,
    /в рамках/i,
    /(^|[^\p{L}])данн(ый|ая|ое|ого|ой|ом|ую)([^\p{L}]|$)/iu,
    /следует отметить/i,
    /таким образом/i,
    /ключевым фактором/i,
    /комплексн\S* подход/i,
    /эффективн\S* коммуникац/i,
    /немаловажн/i,
    /в целях/i,
  ],
  en: STOP_WORDS.en.map((w) => new RegExp(`\\b${w.replace(/ /g, '\\s+')}`, 'i')),
};
const NUMBERS: Record<Language, RegExp[]> = {
  ru: [
    ...COUNTING.ru.map((w) => new RegExp(w, 'i')),
    /(два|три|четыре|пять|несколько) (ключевых |основных |главных )?(шага|этапа|способа|подхода|вещи|момента|принципа)/i,
    /^\s*\d+[.)]\s/m,
  ],
  en: [
    ...COUNTING.en.map((w) => new RegExp(`\\b${w}`, 'i')),
    /\b(two|three|four|five|several) (key |main )?(steps|things|ways|approaches|principles|stages)\b/i,
    /^\s*\d+[.)]\s/m,
  ],
};

const JUDGE = `You assess hints that an AI shows a job candidate during a live interview, for a senior business analyst role. The candidate glances at the hint and answers aloud.
Question: will what the candidate says, based on this hint, sound like the live speech of an experienced professional, rather than like reading out a text or quoting a textbook?
Where the hint is full sentences, judge them as if said word for word. Where it gives an opening line and short cues, judge the opening line as said word for word, and whether the cues lead to natural speech. A placeholder such as [your example: ...] stands for a story the candidate tells in their own words. Short cues are notes by design: do not mark them down for being terse or list-like, only judge where they lead.
5: sounds exactly like a confident senior person talking. 4: natural, with a phrase or two that sound written. 3: halfway. 2: mostly written language. 1: a textbook or a document read out.
Ignore whether the content is correct. reason: one short sentence.`;

async function judge(c: StyleCase, hint: string): Promise<{ score: number; reason: string }> {
  const r = await raw.messages.create({
    model: CONFIG.models.assistant,
    max_tokens: 3000,
    output_config: {
      effort: 'medium',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            score: { type: 'integer', enum: [1, 2, 3, 4, 5] },
            reason: { type: 'string' },
          },
          required: ['score', 'reason'],
          additionalProperties: false,
        },
      },
    },
    system: JUDGE,
    messages: [{ role: 'user', content: `<question>${c.q}</question>\n<hint>\n${hint}\n</hint>` }],
  });
  const text = r.content.flatMap((x) => (x.type === 'text' ? [x.text] : [])).join('');
  return JSON.parse(text) as { score: number; reason: string };
}

interface Row {
  c: StyleCase;
  old: string;
  fresh: string;
  card: Card;
  problems: string[];
  oldScore: { score: number; reason: string };
  newScore: { score: number; reason: string };
}

/** Everything that is wrong with a new hint, by the rules of the task. */
function check(c: StyleCase, card: Card, text: string): string[] {
  const p: string[] = [];
  if (text.trim().startsWith('SKIP')) return ['SKIP'];
  if (card.variants.length) p.push('old format');
  if (card.type !== c.type) p.push(`type ${card.type} ≠ ${c.type}`);
  const said = [card.title, ...card.clarify, ...card.answer.map((x) => x.text)].join('\n');
  for (const re of STEMS[c.language])
    if (re.test(said)) p.push(`stop word ${said.match(re)![0].trim()}`);
  if (c.type !== 'theory')
    for (const re of NUMBERS[c.language])
      if (re.test(said)) p.push(`counting: ${said.match(re)![0].trim()}`);
  if (card.clarify.length !== 2) p.push(`${card.clarify.length} clarifying questions`);
  for (const q of card.clarify) if (words(q) > 14) p.push(`a long question: ${words(q)} words`);
  const kinds = card.answer.map((x) => x.kind);
  const points = kinds.filter((k) => k === 'point').length;
  const answerWords = words(card.answer.map((x) => x.text).join(' '));
  if (card.type === 'theory') {
    if (kinds[0] !== 'text') p.push('no direct answer first');
    if (points < 2 || points > 3) p.push(`${points} points`);
    if (!kinds.includes('practice')) p.push('no PRACTICE');
    if (answerWords > 110) p.push(`theory answer of ${answerWords} words`);
  } else {
    if (kinds[0] !== 'start') p.push('no START first');
    if (points < 2 || points > 4) p.push(`${points} cues`);
    const cues = card.answer.filter((x) => x.kind === 'point');
    for (const cue of cues)
      if (words(cue.text) > 10) p.push(`a long cue: ${words(cue.text)} words`);
    if (!kinds.includes('example')) p.push('no EXAMPLE');
    if (answerWords > 150) p.push(`answer of ${answerWords} words`);
  }
  return p;
}

async function inParallel<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]!);
      }
    }),
  );
  return out;
}

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');

function report(rows: Row[], summary: string): string {
  const cells = rows
    .map(
      (
        r,
      ) => `<tr><td><b>${esc(r.c.q)}</b><br><small>${r.c.language.toUpperCase()} · ${r.c.type}${r.c.via ? ' · «Ответить»' : ''}${r.c.meeting === 'call' ? ' · звонок' : ''}<br>тип: ${r.card.type ?? '—'}</small></td>
<td><pre>${esc(shown(parseCard(r.old), r.c.language))}</pre><small>судья: ${r.oldScore.score} — ${esc(r.oldScore.reason)}</small></td>
<td><pre>${esc(shown(r.card, r.c.language))}</pre><small>судья: ${r.newScore.score} — ${esc(r.newScore.reason)}</small><br><small class="${r.problems.length ? 'bad' : 'ok'}">${r.problems.length ? esc(r.problems.join('; ')) : 'проверки пройдены'}</small></td></tr>`,
    )
    .join('\n');
  return `<!doctype html><meta charset="utf-8"><title>MeetCue: было / стало</title>
<style>body{font:15px/1.45 system-ui;margin:2rem;color:#1b1b19}table{border-collapse:collapse;width:100%}td{border:1px solid #ddd;padding:.6rem;vertical-align:top;width:33%}pre{white-space:pre-wrap;font:inherit;margin:0 0 .4rem}small{color:#555}.bad{color:#b42318}.ok{color:#0f766e}</style>
<h1>Подсказки: было / стало</h1><p>${summary}</p>
<table><tr><th>Вопрос</th><th>Было</th><th>Стало</th></tr>${cells}</table>`;
}

it('hints sound spoken, not read out', async () => {
  for (const m of ['interview', 'call'] as const)
    for (const language of ['ru', 'en'] as const)
      await ai.warmUp({ meetingType: m, language, context: CV });
  const rows = await inParallel(CASES, 4, async (c): Promise<Row> => {
    const [old, fresh] = await Promise.all([oldHint(c), newHint(c)]);
    const card = parseCard(fresh);
    const [oldScore, newScore] = await Promise.all([
      judge(c, speech(parseCard(old), c.language)),
      judge(c, speech(card, c.language)),
    ]);
    return { c, old, fresh, card, problems: check(c, card, fresh), oldScore, newScore };
  });

  const interview = rows.filter((r) => !r.c.via && r.c.meeting !== 'call');
  const spoken = interview.filter((r) => r.c.type !== 'theory');
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const typed = interview.filter((r) => r.card.type === r.c.type).length;
  const stats = {
    cases: rows.length,
    typeAccuracy: `${typed}/${interview.length}`,
    judgeOld: +mean(spoken.map((r) => r.oldScore.score)).toFixed(2),
    judgeNew: +mean(spoken.map((r) => r.newScore.score)).toFixed(2),
    judgeNewTheory: +mean(
      interview.filter((r) => r.c.type === 'theory').map((r) => r.newScore.score),
    ).toFixed(2),
    stopWords: rows.flatMap((r) => r.problems.filter((p) => p.startsWith('stop word'))).length,
    counting: rows.flatMap((r) => r.problems.filter((p) => p.startsWith('counting'))).length,
    withProblems: rows.filter((r) => r.problems.length).length,
  };
  const out = fileURLToPath(new URL('./out/', import.meta.url));
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}style.json`, JSON.stringify({ stats, rows }, null, 2));
  writeFileSync(
    `${out}style.html`,
    report(
      rows,
      `Вопросов: ${stats.cases}. Тип определён верно: ${stats.typeAccuracy}. Судья (1–5) на нетеоретических вопросах собеседования: было ${stats.judgeOld}, стало ${stats.judgeNew}. Стоп-слов: ${stats.stopWords}, счёта вслух: ${stats.counting}.`,
    ),
  );
  console.log(stats);
  for (const r of rows) if (r.problems.length) console.log(`✗ ${r.c.q}: ${r.problems.join('; ')}`);

  expect(stats.stopWords).toBe(0);
  expect(stats.counting).toBe(0);
  expect(typed / interview.length).toBeGreaterThanOrEqual(0.9);
  expect(stats.judgeNew).toBeGreaterThanOrEqual(4);
  // Never: a hint the user cannot use as a card.
  const broken = /^(SKIP|old format|\d+ clarifying)/;
  expect(rows.filter((r) => r.problems.some((p) => broken.test(p)))).toEqual([]);
  // Now and then a fifth cue or a long one: shown in the report, tolerated in a few cards.
  const loose = rows.filter((r) => r.problems.some((p) => !p.startsWith('type')));
  expect(loose.length).toBeLessThanOrEqual(Math.floor(rows.length * 0.2));
});
