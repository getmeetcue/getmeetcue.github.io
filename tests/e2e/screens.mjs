// Takes the pictures for the site: node tests/e2e/screens.mjs
import { mkdtempSync, mkdirSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { mockDeepgram } from './mocks.mjs';

const TEXT = {
  en: {
    start: 'Start recording',
    choose: 'Choose the sound',
    ok: 'Got it',
    context: 'I lead the CRM migration. Release date: not before the security review.',
    said: ['Good, the import looks fine on our side.', 'One thing worries me, though.'],
    question: 'Can you have the whole migration ready by Friday?',
    hint: 'TYPE: scenario\nTITLE: Deadline for the migration\n## CLARIFY\n- Do you need **a demo** on Friday, or the live system?\n- Is the security review booked yet?\n## ANSWER\nSTART: Honestly, the import by Friday, **yes**. The switch itself I would not promise before the security review.\n- import shown on **your own data**\n- switch right after the review\n- nothing to roll back later\nCLOSE: Would a demo on Friday work for you?',
  },
  ru: {
    start: 'Начать запись',
    choose: 'Выбрать звук',
    ok: 'Понятно',
    context: 'Я веду миграцию CRM. Релиз не раньше проверки безопасности.',
    said: ['Хорошо, импорт у нас выглядит нормально.', 'Но меня беспокоит одна вещь.'],
    question: 'Вы успеете закончить всю миграцию к пятнице?',
    hint: 'TYPE: scenario\nTITLE: Срок миграции\n## CLARIFY\n- Вам к пятнице нужно **демо** или рабочая система?\n- Проверка безопасности уже назначена?\n## ANSWER\nSTART: Если честно, импорт к пятнице — **да**. А переключение до проверки безопасности обещать не буду.\n- импорт покажем на **ваших данных**\n- переключаемся сразу после проверки\n- ничего не придётся откатывать\nCLOSE: Демо в пятницу вам подойдёт?',
  },
};
const out = 'site/images';
mkdirSync(out, { recursive: true });
const dg = await mockDeepgram();
let hint = '';
const ai = createHttp((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') return res.end();
    const m = { id: 'm', type: 'message', role: 'assistant', model: 'x', stop_sequence: null };
    const usage = { input_tokens: 1, output_tokens: 1 };
    if (!JSON.parse(body || '{}').stream) {
      res.setHeader('content-type', 'application/json');
      const text = JSON.stringify({ needs_response: true, question_summary: '' });
      return res.end(
        JSON.stringify({ ...m, stop_reason: 'end_turn', usage, content: [{ type: 'text', text }] }),
      );
    }
    res.setHeader('content-type', 'text/event-stream');
    for (const e of [
      { type: 'message_start', message: { ...m, stop_reason: null, usage, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: hint } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
      { type: 'message_stop' },
    ])
      res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    res.end();
  });
}).listen(5297);
const call = createHttp((_q, s) => s.end('<title>THE CALL</title>')).listen(5298);
const vite = await createServer({
  configFile: 'vite.config.mts',
  server: { port: 5299 },
  logLevel: 'error',
});
await vite.listen();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const [lang, text] of Object.entries(TEXT)) {
  hint = text.hint;
  const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'mc')), {
    channel: 'chrome',
    headless: true,
    locale: lang === 'ru' ? 'ru-RU' : 'en-US',
    viewport: { width: 1180, height: 640 },
    deviceScaleFactor: 2,
    permissions: ['microphone'],
    args: [
      '--auto-select-tab-capture-source-by-title=THE CALL',
      '--use-fake-device-for-media-stream',
    ],
  });
  await context.addInitScript(
    ([test, settings, keys]) => {
      sessionStorage.setItem('meetcue.test', test);
      window.localStorage.setItem('meetcue.settings', settings);
      window.localStorage.setItem('meetcue.keys', keys);
    },
    [
      JSON.stringify({
        deepgram: dg.url.replace('http', 'ws'),
        anthropic: 'http://localhost:5297',
      }),
      JSON.stringify({
        language: lang,
        context: text.context,
        consentShown: true,
        listenMic: false,
      }),
      JSON.stringify({ anthropic: 'test-key', deepgram: 'good-key' }),
    ],
  );
  const page = context.pages()[0];
  const shared = await context.newPage();
  await shared.goto('http://localhost:5298/');
  await page.bringToFront();
  await page.goto('http://localhost:5299/app/');
  const begin = page.getByRole('button', { name: text.start });
  await begin.waitFor();
  await begin.click();
  await page.getByRole('button', { name: text.choose }).waitFor();
  await page.screenshot({ path: `${out}/sound-${lang}.png` });
  await page.getByRole('button', { name: text.choose }).click();
  await wait(2500);
  const ok = page.getByRole('button', { name: text.ok });
  if (await ok.isVisible()) await ok.click();
  for (const s of text.said) {
    dg.final(s);
    await wait(150);
  }
  dg.final(text.question, 1);
  await page.locator('article').first().waitFor();
  await wait(1000);
  await page.screenshot({ path: `${out}/call-${lang}.png` });
  await context.close();
}
await vite.close();
ai.close();
call.close();
process.exit();
