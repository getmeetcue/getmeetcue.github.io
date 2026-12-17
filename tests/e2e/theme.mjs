// Themes: chosen in a menu on every screen, and changed in the middle of a call without disturbing it.
import assert from 'node:assert/strict';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const NAMES = { light: 'Светлая', gray: 'Серая', dark: 'Тёмная', system: 'Как в системе' };

export async function themes({ page, dg, ai, wav, step, shot }) {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const menuButton = () => page.getByRole('button', { name: 'Тема', exact: true });
  const pick = async (choice) => {
    await menuButton().click();
    await page.getByRole('menuitemradio', { name: NAMES[choice] }).click();
    await page.getByRole('menu').waitFor({ state: 'detached' });
  };
  const begin = page.getByRole('button', { name: /Начать запись/ });

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    localStorage.removeItem('meetcue.theme');
    return window.api.saveSettings({
      listenMic: false,
      language: 'ru',
      autoEndFarewell: true,
      autoEndSilence: false,
      consentShown: true,
    });
  });
  await page.reload();
  await begin.waitFor();

  // ---- The menu
  await menuButton().click();
  const items = page.getByRole('menuitemradio');
  assert.deepEqual(await items.allTextContents(), ['Светлая', 'Серая', 'Тёмная', '✓Как в системе']);
  assert.equal(
    await page.getByRole('menuitemradio', { checked: true }).textContent(),
    '✓Как в системе',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  for (const t of ['light', 'gray', 'dark']) {
    await pick(t);
    assert.equal(await theme(), t);
    await wait(250);
    await shot(`theme-prep-${t}`);
  }
  step('themes: a menu of four, the current one marked, on the preparation screen');

  // ---- The same choice in the settings
  await page.getByRole('button', { name: 'Настройки' }).click();
  const select = page.getByRole('dialog').getByRole('combobox', { name: /^Тема/ });
  assert.equal(await select.inputValue(), 'dark');
  await select.selectOption('gray');
  assert.equal(await theme(), 'gray');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await menuButton().click();
  assert.equal(await page.getByRole('menuitemradio', { checked: true }).textContent(), '✓Серая');
  await page.keyboard.press('Escape');
  step('themes: the settings show and change the same choice');

  // ---- Kept, and there before the first paint
  await pick('dark');
  await page.addInitScript(() => {
    new MutationObserver((_, o) => {
      if (!document.body) return;
      window.firstTheme = document.documentElement.dataset.theme;
      o.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await begin.waitFor();
  assert.equal(await page.evaluate(() => window.firstTheme), 'dark');
  assert.equal(await page.evaluate(() => localStorage.getItem('meetcue.theme')), 'dark');
  step('themes: the choice is kept, and in place before anything is drawn');

  // ---- Same as the system
  await pick('system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  step('themes: "same as the system" follows the system at once');

  // ---- 150 ms, or none with reduced motion
  const switchAndRead = async (choice) => {
    await menuButton().click();
    return page.evaluate((name) => {
      [...document.querySelectorAll('[role=menuitemradio]')]
        .find((b) => b.textContent.includes(name))
        .click();
      return getComputedStyle(document.body).transitionDuration;
    }, NAMES[choice]);
  };
  assert.equal(await switchAndRead('gray'), '0.15s');
  await wait(300);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).transitionDuration), '0s');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await switchAndRead('dark'), '0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  step('themes: a 150 ms change, without one when the system asks for less motion');

  // ---- During a call
  await pick('light');
  ai.state.delay = 5;
  await page.locator('input[type=file]').setInputFiles(wav);
  await begin.click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await wait(1200);
  dg.final('Хорошо, импорт у нас выглядит нормально.');
  dg.final('Вы успеете закончить всю миграцию к пятнице?', 1);
  const hints = page.locator('article');
  await hints.first().waitFor();
  await page.getByText('аналитика').first().waitFor();
  for (const t of ['light', 'gray', 'dark']) {
    await pick(t);
    await wait(250);
    await shot(`theme-call-${t}`);
  }
  for (let i = 0; i < 3; i++) {
    dg.final(`А к пятнице ещё и отчёт, вопрос ${i}?`);
    await hints
      .nth(i + 1)
      .getByText('аналитика')
      .waitFor();
  }
  for (let i = 0; i < 40; i++) dg.final(`Реплика номер ${i}, обсуждаем план работ на неделю`);
  await page.getByText('Реплика номер 39,').waitFor();
  await wait(300);

  const draft = 'Недописанный вопрос про сро';
  await page.getByLabel('Спросите AI').fill(draft);
  // Up from the bottom, so that neither follows new text.
  const scrollers = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.overflow-y-auto')]
        .filter((e) => e.scrollHeight > e.clientHeight)
        .map((e) => Math.round(e.scrollTop)),
    );
  await page.evaluate(() => {
    for (const e of document.querySelectorAll('.overflow-y-auto'))
      if (e.scrollHeight > e.clientHeight) e.scrollTop = Math.round(e.scrollHeight / 3);
  });
  await wait(300);
  const line = await page.evaluate(() => {
    const feed = document.querySelector('section .overflow-y-auto');
    const view = feed.getBoundingClientRect();
    const el = [...feed.querySelectorAll('[data-utterance]')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.top > view.top + 60 && r.bottom < view.bottom - 60;
    });
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getClientRects()[0];
    return { x1: r.left + 1, x2: r.right - 1, y: r.top + r.height / 2 };
  });
  await page.mouse.move(line.x1, line.y);
  await page.mouse.down();
  await page.mouse.move(line.x2, line.y, { steps: 6 });
  await page.mouse.up();
  const toolbar = page.getByRole('toolbar');
  await toolbar.waitFor();
  const selected = () => page.evaluate(() => getSelection().toString());
  const chosen = await selected();
  assert.match(chosen, /Реплика номер \d+/);

  ai.state.delay = 150;
  const streams = () => ai.requests.filter((r) => r.stream).length;
  dg.final('Так что с пятницей, успеваете?');
  await hints.nth(4).waitFor();
  await hints.nth(4).getByText('три года').waitFor();
  const latest = () => hints.nth(4).textContent();
  assert.doesNotMatch(await latest(), /аналитика/, 'the hint has already been streamed');

  await page.evaluate(() => {
    window.probes = [
      document.querySelector('header'),
      document.querySelector('[data-utterance]'),
      document.querySelectorAll('article')[4],
      document.querySelector('textarea, [aria-label="Спросите AI"]'),
    ];
  });
  const before = {
    scroll: await scrollers(),
    sockets: dg.state.sockets.size,
    connections: dg.state.urls.length,
    streams: streams(),
    text: (await latest()).length,
  };
  const bytes = dg.state.bytes;
  const t0 = Date.now();
  for (const t of ['gray', 'dark', 'system', 'light', 'gray', 'dark', 'light']) {
    await pick(t);
    assert.equal(await theme(), t === 'system' ? 'light' : t);
    assert.ok(await toolbar.isVisible(), `the toolbar is gone after ${t}`);
    assert.equal(await selected(), chosen, `the selection is lost after ${t}`);
  }
  const rate = (dg.state.bytes - bytes) / ((Date.now() - t0) / 1000);
  assert.ok(Math.abs(rate - 32000) < 3000, `audio rate ${rate}`);
  assert.deepEqual(await scrollers(), before.scroll);
  assert.equal(await page.getByLabel('Спросите AI').inputValue(), draft);
  assert.deepEqual(await page.evaluate(() => window.probes.map((e) => e.isConnected)), [
    true,
    true,
    true,
    true,
  ]);
  assert.equal(dg.state.sockets.size, before.sockets);
  assert.equal(dg.state.urls.length, before.connections, 'speech recognition reconnected');
  assert.equal(streams(), before.streams, 'the hint was asked for again');
  assert.ok((await latest()).length > before.text, 'the hint stopped streaming');
  await hints.nth(4).getByText('аналитика').waitFor({ timeout: 10_000 });
  assert.equal(streams(), before.streams);
  step(
    'themes: seven changes in a call keep the audio, the connection, the streamed hint, scroll, selection and the draft',
  );

  // ---- The countdown of the auto-end goes on
  await page.keyboard.press('Escape');
  ai.state.delay = 20;
  dg.final('Всем спасибо, до связи!');
  const banner = page.getByRole('alert').filter({ hasText: 'Сессия завершится через' });
  await banner.waitFor({ timeout: 25_000 });
  const left = async () => Number(/через (\d+) с/.exec(await banner.textContent())[1]);
  const n0 = await left();
  const t1 = Date.now();
  for (const t of ['gray', 'dark', 'light', 'system']) await pick(t);
  await wait(1000);
  const n1 = await left();
  const passed = (Date.now() - t1) / 1000;
  assert.ok(Math.abs(n0 - n1 - passed) <= 1.5, `countdown ${n0} → ${n1} in ${passed} s`);
  await page.getByRole('button', { name: 'Продолжить запись' }).click();
  await banner.waitFor({ state: 'detached' });
  step('themes: the auto-end countdown goes on through a change');

  // ---- History
  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('heading', { name: 'Обсуждение сроков релиза' }).waitFor();
  await page.evaluate(() => {
    for (const e of document.querySelectorAll('.overflow-y-auto')) e.scrollTop = 0;
  });
  for (const t of ['light', 'gray', 'dark']) {
    await pick(t);
    await wait(250);
    await shot(`theme-history-${t}`);
  }
  await page.getByRole('button', { name: 'Назад' }).click();
  if (!(await page.getByRole('searchbox').isVisible()))
    await page.getByRole('button', { name: 'История' }).click();
  await page.getByRole('searchbox').waitFor();
  await menuButton().waitFor();
  await pick('system');
  step('themes: on the history screens too');
}
