// Drives the built app against mock services: npm run test:e2e
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright-core';
import electronPath from 'electron';
import { attachments } from './attachments.mjs';
import { autoEnd } from './autoEnd.mjs';
import { deviceChanges } from './devices.mjs';
import { historySelection, liveSelection } from './selection.mjs';
import { speakers } from './speakers.mjs';
import { mockClaude, mockDeepgram } from './mocks.mjs';

const dir = mkdtempSync(join(tmpdir(), 'meetcue-e2e-'));
const shots = process.env.SHOTS ?? join(dir, 'shots');
mkdirSync(shots, { recursive: true });
const userData = join(dir, 'data');
mkdirSync(userData);
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({ settings: { language: 'ru', listenMic: false }, secrets: {} }),
);

// 60 s of a 440 Hz tone at 44.1 kHz, to exercise resampling.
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
const env = {
  ...process.env,
  MEETCUE_USER_DATA: userData,
  MEETCUE_DEEPGRAM_URL: dg.url,
  MEETCUE_ANTHROPIC_URL: ai.url,
};
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let page;
async function launch() {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: ['.', '--use-mock-keychain', '--lang=ru'],
    env,
  });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.setDefaultTimeout(8000);
  await page.getByRole('button', { name: /Начать запись/ }).waitFor();
  return app;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log('✓', s);
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const hints = () => page.locator('article');
const startCall = async () => {
  await page.locator('input[type=file]').setInputFiles(wav);
  await page.getByRole('button', { name: /Начать запись/ }).click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await wait(1200);
};

let app = await launch();
try {
  await page.getByRole('button', { name: /Начать запись/ }).click();
  assert.equal(await page.locator('[aria-invalid=true]').count(), 2);
  await shot('1-missing-keys');
  step('AC2: a missing key opens Settings with the fields highlighted');

  const dgKey = page.getByLabel(/Deepgram/);
  const check = page.getByRole('button', { name: 'Проверить', exact: true });
  await dgKey.fill('bad-key');
  await check.nth(1).click();
  await page.getByText('API-ключ не принят').waitFor();
  await dgKey.fill('good-key');
  await check.nth(1).click();
  await page.getByText('Ключ работает').waitFor();
  await page.getByLabel(/Anthropic/).fill('test-key');
  await check.nth(0).click();
  await page.getByText('Ключ работает').nth(1).waitFor();
  const saved = readFileSync(join(userData, 'settings.json'), 'utf8');
  assert.ok(!saved.includes('good-key') && !saved.includes('test-key'));
  step('keys are checked and stored encrypted');
  await page.getByRole('button', { name: 'Закрыть' }).click();

  const area = page.getByLabel('Контекст и инструкции');
  await area.fill('слово '.repeat(10_000));
  const t0 = Date.now();
  await area.press('End');
  await page.keyboard.type('12345');
  assert.ok(Date.now() - t0 < 1500, 'typing is slow');
  step('AC3: 60 000 characters of context, typing stays quick');
  await area.fill('Я аналитик, три года с Salesforce. Не соглашайся на сроки.');
  await shot('2-prep');

  await startCall();
  await page.getByText('Предупредите участников').waitFor();
  await page.getByRole('button', { name: 'Понятно' }).click();
  assert.ok(dg.state.bytes > 16_000, `audio: ${dg.state.bytes}`);
  assert.ok(dg.state.peak > 9000, `peak: ${dg.state.peak}`);
  const q = new URL(dg.state.urls[0], dg.url).searchParams;
  assert.equal(q.get('language'), 'ru');
  assert.equal(q.get('diarize_model'), 'latest');
  const b0 = dg.state.bytes;
  await wait(2000);
  const rate = (dg.state.bytes - b0) / 2;
  assert.ok(Math.abs(rate - 32000) < 5000, `rate: ${rate}`);
  step('audio reaches the STT as 16 kHz PCM16');

  dg.interim('Расскажите про');
  await page.getByText('Расскажите про').waitFor();
  const beforeHint = Date.now();
  dg.final('Расскажите про ваш опыт с Salesforce?');
  await hints().first().waitFor();
  console.log(`  hint visible ${Date.now() - beforeHint} ms after the final phrase (mock AI)`);
  await page.getByText('настройка').waitFor();
  assert.ok(Date.now() - beforeHint > 700);
  await shot('3-call');
  const req = ai.requests.find((r) => r.stream);
  assert.equal(req.model, 'claude-sonnet-5-5');
  assert.deepEqual(req.system.at(-1).cache_control, { type: 'ephemeral', ttl: '1h' });
  step('partial text becomes final; a question produces a hint card');

  for (const s of ['Угу.', 'Мы вчера выкатили релиз на прод.', 'Какая сегодня погода?']) {
    dg.final(s);
    await wait(1400);
  }
  assert.equal(await hints().count(), 1);
  step('AC4: fillers, statements and small talk produce none');
  dg.final('Нам бы это всё к пятнице получить.');
  await hints().nth(1).waitFor();
  step('AC4: an implicit request, judged by the fast model, does');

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
  step('AC8: reconnects and replays the audio buffered meanwhile');

  for (let i = 0; i < 30; i++) dg.final(`Строка номер ${i} просто текст`);
  await page.getByText('Строка номер 29').waitFor();
  const feed = page.locator('section').first().locator('.overflow-y-auto');
  await feed.evaluate((e) => (e.scrollTop = 0));
  await wait(200);
  dg.final('Ещё одна строка');
  await wait(400);
  assert.equal(await feed.evaluate((e) => e.scrollTop), 0);
  await page
    .getByRole('button', { name: /К последней реплике/ })
    .first()
    .click();
  await wait(200);
  assert.ok((await feed.evaluate((e) => e.scrollTop)) > 100);
  step('autoscroll pauses when scrolled up and resumes');

  await page.setViewportSize({ width: 500, height: 700 });
  await wait(200);
  assert.ok(await page.getByRole('tab', { name: 'Транскрипт' }).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot('4-narrow');
  await page.setViewportSize({ width: 1180, height: 780 });
  step('narrow window: tabs, no sideways scrolling');

  await liveSelection({ page, app, dg, ai, step, shot });

  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('heading', { name: 'Обсуждение сроков релиза' }).waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('5-session-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  step('Stop saves the session and generates its title and summary');
  await historySelection({ page, ai, step, shot });

  await page.getByRole('button', { name: 'Назад' }).click();
  await page.getByRole('button', { name: 'Назад' }).click();
  await startCall();
  dg.final('Кодовое слово фламинго');
  await page.getByText('фламинго').waitFor();
  app.process().kill('SIGKILL');
  await wait(1000);
  app = await launch();
  assert.equal(
    await page.getByLabel('Контекст и инструкции').inputValue(),
    'Я аналитик, три года с Salesforce. Не соглашайся на сроки.',
  );
  await page.getByRole('button', { name: 'История' }).click();
  assert.equal(
    (await page.locator('li').count()) || (await wait(500), await page.locator('li').count()),
    2,
  );
  await page.getByRole('searchbox').fill('ФЛАМИНГО');
  await wait(500);
  assert.equal(await page.locator('li').count(), 1);
  await shot('6-history');
  await page.locator('li button').first().click();
  await page.getByText('Кодовое слово фламинго').waitFor();
  step('AC9, AC10: a killed call is in History, and search finds it');

  await deviceChanges({ page, app, dg, step, shot });
  await page.getByRole('button', { name: 'Назад' }).click();
  await attachments({ page, app, dg, ai, dir, wav, userData, step, shot });
  if (process.platform === 'darwin') await speakers({ page, app, dg, ai, dir, step, shot });

  await autoEnd({ page, app, dg, wav, step, shot });

  const logs = readFileSync(join(userData, 'logs', 'meetcue.log'), 'utf8');
  for (const secret of ['фламинго', 'Salesforce', 'good-key', 'test-key'])
    assert.ok(!logs.includes(secret));
  step('logs hold no conversation text or keys');
  assert.deepEqual(errors, []);
  step('no errors in the renderer console');
} catch (e) {
  await shot('failure').catch(() => undefined);
  console.error(e, errors, shots);
  process.exitCode = 1;
} finally {
  await app.close().catch(() => undefined);
  dg.close();
  ai.close();
}
process.exit();
