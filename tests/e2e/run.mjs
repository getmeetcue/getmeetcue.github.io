// Drives the app in real Chrome against stand-ins for Deepgram and Claude: npm run test:e2e
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { attachments } from './attachments.mjs';
import { autoEnd } from './autoEnd.mjs';
import { mockClaude, mockDeepgram } from './mocks.mjs';
import { historySelection, liveSelection } from './selection.mjs';
import { themes } from './theme.mjs';

const dir = mkdtempSync(join(tmpdir(), 'meetcue-e2e-'));
const shots = process.env.SHOTS ?? join(dir, 'shots');
mkdirSync(shots, { recursive: true });

/** A minute of a 440 Hz tone at 44.1 kHz, to exercise resampling. */
const wav = join(dir, 'tone.wav');
const n = 44100 * 60;
const b = Buffer.alloc(44 + n * 2);
b.write('RIFF', 0);
b.writeUInt32LE(36 + n * 2, 4);
b.write('WAVEfmt ', 8);
b.writeUInt32LE(16, 16);
b.writeUInt16LE(1, 20);
b.writeUInt16LE(1, 22);
b.writeUInt32LE(44100, 24);
b.writeUInt32LE(88200, 28);
b.writeUInt16LE(2, 32);
b.writeUInt16LE(16, 34);
b.write('data', 36);
b.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++)
  b.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 440) / 44100) * 12000), 44 + i * 2);
writeFileSync(wav, b);

const dg = await mockDeepgram();
const ai = await mockClaude();
const vite = await createServer({
  configFile: 'vite.config.mts',
  server: { port: 5299 },
  logLevel: 'error',
});
await vite.listen();
const URL_APP = 'http://localhost:5299/app/';
/** A page that makes a sound, to be shared like a call. */
const call = createHttp((_q, s) => {
  s.setHeader('content-type', 'text/html');
  s.end('<title>THE CALL</title>');
}).listen(5298);

const context = await chromium.launchPersistentContext(join(dir, 'profile'), {
  channel: 'chrome',
  headless: true,
  // Muted, Chrome has no sound to share either.
  ignoreDefaultArgs: ['--mute-audio'],
  locale: 'ru-RU',
  viewport: { width: 1180, height: 780 },
  permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--auto-select-tab-capture-source-by-title=THE CALL',
    '--use-fake-device-for-media-stream',
  ],
});
await context.addInitScript(
  (test) => sessionStorage.setItem('meetcue.test', JSON.stringify(test)),
  { deepgram: dg.url.replace('http', 'ws'), anthropic: ai.url },
);
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(`${e.message} at ${p.url()}\n${e.stack}`));
  p.on('console', (m) => {
    // Refused connections are part of the tests.
    if (m.type() === 'error' && !/WebSocket|ERR_/.test(m.text())) errors.push(m.text());
  });
  p.setDefaultTimeout(8000);
};
let page = context.pages()[0];
watch(page);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log('✓', s);
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const hints = () => page.locator('article');
const begin = () => page.getByRole('button', { name: /Начать запись/ });
const startCall = async () => {
  await page.locator('input[type=file]').setInputFiles(wav);
  await begin().click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await wait(1200);
};
const feed = () => page.locator('section').first().locator('.overflow-y-auto');
let failed = false;
try {
  // ---- The first visit
  await page.goto(URL_APP);
  await page.getByRole('heading', { name: 'Перед первым звонком' }).waitFor();
  await shot('1-welcome');
  const check = page.getByRole('button', { name: 'Проверить', exact: true });
  const dgKey = page.getByLabel(/Deepgram \(/);
  await dgKey.fill('bad-key');
  await check.nth(1).click();
  await page.getByText('Deepgram не отвечает').waitFor();
  await dgKey.fill('good-key');
  await check.nth(1).click();
  await page.getByText('Ключ работает').waitFor();
  await page.getByLabel(/ключ Anthropic/).fill('test-key');
  await check.nth(0).click();
  await page.getByText('Ключ работает').nth(1).waitFor();
  assert.deepEqual([...ai.state.keys], ['Bearer test-key']);
  const kept = (where) => page.evaluate((w) => window[w].getItem('meetcue.keys') ?? '', where);
  assert.match(await kept('localStorage'), /good-key/);
  await page.getByLabel('Запомнить на этом устройстве').uncheck();
  await wait(100);
  assert.doesNotMatch(await kept('localStorage'), /good-key/);
  assert.match(await kept('sessionStorage'), /good-key/);
  await page.getByLabel('Запомнить на этом устройстве').check();
  await page.getByRole('button', { name: 'Продолжить' }).click();
  step('a new user is told how to begin; keys are checked, and remembered only if allowed');

  const area = page.getByLabel('Контекст и инструкции');
  await area.fill('слово '.repeat(10_000));
  const t0 = Date.now();
  await area.press('End');
  await page.keyboard.type('12345');
  assert.ok(Date.now() - t0 < 1500, 'typing is slow');
  await area.fill('Я аналитик, три года с Salesforce. Не соглашайся на сроки.');
  await shot('2-prep');

  const second = await context.newPage();
  await second.goto(URL_APP);
  await second.getByText('MeetCue уже открыт в другой вкладке').waitFor();
  await second.close();
  step('a second tab is kept out');

  // ---- Sharing the sound of a tab
  const sounding = await context.newPage();
  await sounding.goto('http://localhost:5298/');
  await sounding.evaluate(async () => {
    const c = new window.AudioContext();
    const o = c.createOscillator();
    const g = c.createGain();
    g.gain.value = 0.02; // quiet, but enough to count as speech
    o.connect(g).connect(c.destination);
    o.start();
    await c.resume();
  });
  await page.bringToFront();
  await begin().click();
  await page.getByRole('heading', { name: 'Как подключить звук' }).waitFor();
  await shot('3-sound-help');
  await page.getByRole('button', { name: 'Выбрать звук' }).click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await page.getByText('Предупредите участников').waitFor();
  await wait(2000);
  const header = page.locator('header').first();
  await header.getByText('Собеседник: Вкладка').waitFor();
  assert.ok(dg.state.peak > 100, `peak ${dg.state.peak}`);
  assert.ok(dg.state.me.length > 10, 'no microphone');
  const b0 = dg.state.bytes;
  await wait(2000);
  const rate = (dg.state.bytes - b0) / 2;
  assert.ok(Math.abs(rate - 32000) < 4000, `rate ${rate}`);
  const q = new URL(
    dg.state.urls.find((u) => u.includes('diarize')),
    dg.url,
  ).searchParams;
  assert.deepEqual(
    [q.get('language'), q.get('diarize_model'), q.get('mip_opt_out')],
    ['ru', 'latest', 'true'],
  );
  step('the sound of a shared tab and the microphone reach speech recognition');

  dg.final('Фраза собеседника до обрыва');
  await page.getByText('до обрыва').waitFor();
  dg.meFinal('А это говорю я сам про своё');
  await page.getByText('говорю я сам').waitFor();
  const echoed = 'Расскажите нам подробнее про последний проект';
  dg.final(echoed);
  dg.meFinal(echoed);
  await wait(2000);
  assert.equal(await page.getByText(echoed).count(), 1);
  step('what the microphone hears of the other side is not taken for the user');

  await sounding.close(); // the same as the browser's own "Stop sharing"
  await page.getByText('Доступ к звуку прекращён').waitFor();
  await shot('4-share-lost');
  const again = await context.newPage();
  await again.goto('http://localhost:5298/');
  await page.bringToFront();
  await page.getByRole('button', { name: 'Подключить звук снова' }).click();
  await page.getByText('Доступ к звуку прекращён').waitFor({ state: 'hidden' });
  dg.final('Фраза собеседника после обрыва');
  await page.getByText('после обрыва').waitFor();
  assert.ok(await page.getByText('до обрыва').isVisible());
  step('sharing stopped in the middle of a call: the session goes on');
  let warned = false;
  page.once('dialog', (d) => {
    warned = d.type() === 'beforeunload';
    void d.dismiss();
  });
  await page.evaluate(() => (location.href = '../'));
  await wait(500);
  assert.ok(warned, 'no warning');
  step('closing the tab during a call is warned about');
  await page.getByRole('button', { name: 'Понятно' }).click();
  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('heading', { name: 'Обсуждение сроков релиза' }).waitFor();
  await again.close();

  // ---- No sound in what is shared, and nothing shared
  const stub = (code) =>
    page.evaluate((c) => {
      navigator.mediaDevices.getDisplayMedia =
        c === 'deny'
          ? () => Promise.reject(new window.DOMException('', 'NotAllowedError'))
          : async () => document.createElement('canvas').captureStream();
    }, code);
  const prep = async () => {
    await page.goto(URL_APP);
    await begin().waitFor();
  };
  await prep();
  await stub('picture');
  await begin().click();
  await page.getByRole('heading', { name: 'Звука нет' }).waitFor();
  await page.getByRole('img', { name: /переключатель звука/ }).waitFor();
  await page.getByRole('button', { name: 'Выбрать снова' }).waitFor();
  await shot('5-no-sound');
  await prep();
  await stub('deny');
  await begin().click();
  await page.getByRole('heading', { name: 'Доступ не дан' }).waitFor();
  step('sharing without sound, or not at all, is explained');

  // ---- A call, from a file
  await prep();
  await page.evaluate(() => window.api.saveSettings({ listenMic: false }));
  await page.reload();
  await begin().waitFor();
  await startCall();
  dg.interim('Расскажите про');
  await page.getByText('Расскажите про').waitFor();
  const beforeHint = Date.now();
  dg.final('Расскажите про ваш опыт с Salesforce?');
  await hints().first().waitFor();
  console.log(`  hint visible ${Date.now() - beforeHint} ms after the final phrase (mock AI)`);
  await page.getByText('настройка').waitFor();
  await shot('6-call');
  const req = ai.requests.find((r) => r.stream);
  assert.equal(req.model, 'claude-sonnet-5-5');
  assert.deepEqual(req.system.at(-1).cache_control, { type: 'ephemeral', ttl: '1h' });
  step('partial text becomes final; a question produces a hint');

  for (const s of ['Угу.', 'Мы вчера выкатили релиз на прод.', 'Какая сегодня погода?']) {
    dg.final(s);
    await wait(1400);
  }
  assert.equal(await hints().count(), 1);
  dg.final('Нам бы это всё к пятнице получить.');
  await hints().nth(1).waitFor();
  step('fillers, statements and small talk produce none; an implicit request does');

  await page.getByText('Нам бы это всё к пятнице').click();
  await page.getByLabel('Спросите AI').fill('Что ответить?');
  await page.keyboard.press('Enter');
  await page.getByText('уточните сроки').waitFor();
  assert.match(ai.requests.at(-1).messages.at(-1).content, /<quote>Нам бы это/);
  step('a typed question with a quoted line gets an answer');

  dg.state.refuse = true;
  dg.drop();
  await page.getByText('Связь с распознаванием').waitFor();
  const before = dg.state.bytes;
  await wait(2500);
  dg.state.refuse = false;
  await page.getByText('Связь с распознаванием').waitFor({ state: 'hidden', timeout: 10_000 });
  await wait(300);
  assert.ok(dg.state.bytes - before > 2500 * 32, 'buffered audio was not replayed');
  step('a lost connection is restored, and the audio meanwhile is not lost');

  for (let i = 0; i < 30; i++) dg.final(`Строка номер ${i} просто текст`);
  await page.getByText('Строка номер 29').waitFor();
  await feed().evaluate((e) => (e.scrollTop = 0));
  await wait(200);
  dg.final('Ещё одна строка');
  await wait(400);
  assert.equal(await feed().evaluate((e) => e.scrollTop), 0);
  await page
    .getByRole('button', { name: /К последней реплике/ })
    .first()
    .click();
  await wait(200);
  assert.ok((await feed().evaluate((e) => e.scrollTop)) > 100);
  await page.setViewportSize({ width: 500, height: 700 });
  await wait(200);
  assert.ok(await page.getByRole('tab', { name: 'Транскрипт' }).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 1180, height: 780 });
  step('autoscroll pauses and resumes; a narrow window gets tabs');

  await liveSelection({ page, dg, ai, step, shot });

  dg.final('Сколько это будет стоить?', 1);
  const label = () =>
    page.locator('.group').filter({ hasText: 'Сколько это будет' }).locator('.truncate').first();
  await label().waitFor();
  assert.equal(await label().textContent(), 'Спикер 2');
  await label().click();
  await page.getByLabel('Имя').fill('Анна');
  await page.getByLabel('Роль').fill('PO');
  await page.keyboard.press('Enter');
  await wait(300);
  assert.equal(await label().textContent(), 'Анна, PO');
  await page.locator('.group').filter({ hasText: 'Сколько это будет' }).click({ button: 'right' });
  const menu = page.getByRole('dialog', { name: 'Это другой спикер' });
  await menu.getByRole('button', { name: 'Новый спикер' }).click();
  await wait(300);
  assert.equal(await label().textContent(), 'Спикер 3');
  step('speakers are told apart, named and corrected');

  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('heading', { name: 'Обсуждение сроков релиза' }).waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('7-session-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  step('Stop saves the session with a title and a summary');
  await historySelection({ page, ai, step, shot });
  const [md] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Экспорт в Markdown' }).click(),
  ]);
  assert.match(readFileSync(await md.path(), 'utf8'), /Расскажите про ваш опыт/);

  // ---- A crash
  await prep();
  await startCall();
  dg.final('Кодовое слово фламинго');
  await page.getByText('фламинго').waitFor();
  await wait(1000);
  const crashed = page;
  page = await context.newPage();
  watch(page);
  await crashed.close({ runBeforeUnload: false });
  await prep();
  assert.match(await page.getByLabel('Контекст и инструкции').inputValue(), /^Я аналитик/);
  await page.getByRole('button', { name: 'История' }).click();
  await page.getByRole('searchbox').fill('ФЛАМИНГО');
  await wait(500);
  assert.equal(await page.locator('li').count(), 1);
  await page.locator('li button').first().click();
  await page.getByText('Кодовое слово фламинго').waitFor();
  step('a call in a tab that was closed is in the history, and search finds it');

  // ---- Moving the history
  await prep();
  const settings = page.getByRole('button', { name: 'Настройки' });
  await settings.click();
  await shot('8-settings');
  const [backup] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Сохранить всё в файл' }).click(),
  ]);
  const saved = join(dir, 'history.json');
  await backup.saveAs(saved);
  const count = (await page.evaluate(() => window.api.listSessions(''))).length;
  await page.evaluate(async () => {
    for (const s of await window.api.listSessions('')) await window.api.deleteSession(s.id);
  });
  const load = async (path) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Загрузить из файла' }).click(),
    ]);
    await chooser.setFiles(path);
  };
  await load(wav);
  await page.getByText('Это не файл истории MeetCue').waitFor();
  await load(saved);
  await page.getByText(`Добавлено сессий: ${count}`).waitFor();
  await page.reload();
  await begin().waitFor();
  assert.equal((await page.evaluate(() => window.api.listSessions('фламинго'))).length, 1);
  step('the whole history can be saved to a file and loaded back');

  // A session saved by version 0.1, whose hints had short and detailed answers.
  const history = JSON.parse(readFileSync(saved, 'utf8'));
  const from = history.sessions.find((x) => x.chat.some((c) => c.kind === 'suggestion'));
  const old = {
    ...from,
    id: 'saved-by-0.1',
    title: 'Сессия версии 0.1',
    startedAt: from.startedAt - 86_400_000,
    chat: from.chat.map((c) =>
      c.kind === 'suggestion' || c.kind === 'reply'
        ? {
            ...c,
            text: 'TITLE: Старая подсказка\n## SHORT\nКороткий вариант.\n## DETAILED\nПодробный вариант.\n## CLARIFY\nКогда нужно?',
          }
        : c,
    ),
  };
  const oldFile = join(dir, 'old.json');
  writeFileSync(oldFile, JSON.stringify({ ...history, sessions: [old], attachments: [] }));
  await settings.click();
  await load(oldFile);
  await page.getByText('Добавлено сессий: 1').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'История' }).click();
  await page.getByText('Сессия версии 0.1').click();
  const oldCard = page.locator('article').filter({ hasText: 'Старая подсказка' }).first();
  await oldCard.getByText('Короткий ответ').waitFor();
  await oldCard.getByText('Развёрнутый ответ').waitFor();
  assert.equal(await oldCard.getByText('Начни с').count(), 0);
  await page.getByRole('button', { name: 'Назад' }).click();
  step('sessions of version 0.1 open in their own form');

  await attachments({ page, dg, ai, dir, wav, step, shot });
  await page.getByRole('button', { name: 'Назад' }).click();
  await autoEnd({ page, dg, wav, step, shot });
  await themes({ page, dg, ai, wav, step, shot });

  await prep();
  await settings.click();
  await page.getByRole('button', { name: 'Удалить ключи' }).click();
  await wait(100);
  assert.equal(await kept('localStorage'), '{}');
  step('the keys can be deleted');

  for (const [agent, text] of [
    ['Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0', 'Откройте MeetCue в Chrome'],
    [
      'Mozilla/5.0 (Macintosh) AppleWebKit/605 Version/27.2 Safari/605',
      'Откройте MeetCue в Chrome',
    ],
    ['Mozilla/5.0 (iPhone) AppleWebKit Mobile Safari', 'MeetCue работает на компьютере'],
  ]) {
    const other = await context.newPage();
    await other.addInitScript((ua) => {
      Object.defineProperty(navigator, 'userAgent', { get: () => ua });
    }, agent);
    await other.goto(URL_APP);
    await other.getByText(text).waitFor();
    await other.getByRole('button', { name: 'Тема', exact: true }).waitFor();
    await other.close();
  }
  step('Firefox, Safari and phones are told to use Chrome or Edge');
  assert.deepEqual(errors, []);
  step('no errors in the console');
} catch (e) {
  failed = true;
  await shot('failure').catch(() => undefined);
  console.error(e, errors, shots);
}
await context.close();
call.close();
dg.close();
ai.close();
await vite.close();
process.exit(failed ? 1 : 0);
