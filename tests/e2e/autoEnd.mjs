// Sessions that end by themselves. The audio is a steady tone, that is, noise without speech.
import assert from 'node:assert/strict';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function autoEnd({ page, app, dg, wav, step, shot }) {
  // Not to bother whoever runs the test.
  await app.evaluate(({ Notification }) => {
    globalThis.notified = 0;
    Notification.prototype.show = function () {
      globalThis.notified++;
      globalThis.lastNotification = this;
    };
  });
  const banner = page.getByRole('alert').filter({ hasText: 'Сессия завершится через' });
  const start = async (settings, { silence = 0, lang = 'ru' } = {}) => {
    await page.evaluate((s) => window.api.saveSettings(s), {
      listenMic: false,
      language: lang,
      autoEndFarewell: true,
      autoEndSilence: true,
      ...settings,
    });
    await page.reload();
    await page.locator('input[type=file]').setInputFiles(wav);
    if (silence) await page.getByLabel('Dev: завершать после тишины').fill(String(silence));
    await page.getByRole('button', { name: /Начать запись/ }).click();
    await page.getByRole('button', { name: 'Стоп' }).waitFor();
    await wait(1200);
  };
  const stop = async () => {
    await page.getByRole('button', { name: 'Стоп' }).click();
    await page.getByRole('button', { name: 'Экспорт в Markdown' }).waitFor();
  };
  const sessions = () => page.evaluate(() => window.api.listSessions(''));
  const full = (id) => page.evaluate((id) => window.api.getSession(id), id);
  const within = (ms) => ({ timeout: ms });

  await start();
  dg.final('Договорились, план пришлю в пятницу');
  dg.final('Всем спасибо, до связи!');
  const t0 = Date.now();
  await banner.waitFor(within(25_000));
  const shown = Date.now() - t0;
  assert.ok(shown > 14_000 && shown < 18_000, `banner after ${shown} ms`);
  assert.match(
    await banner.textContent(),
    /Похоже, встреча закончилась\. Сессия завершится через 1\d с/,
  );
  await shot('18-ending');
  await wait(2000);
  dg.interim('ой подождите');
  await banner.waitFor({ state: 'detached' });
  dg.final('Ой, подождите, забыл сказать.');
  await wait(18_000);
  assert.equal(await banner.count(), 0);
  step('auto-end AC3: speech during the countdown calls it off');

  dg.final('Ну теперь точно всем пока!');
  await banner.waitFor(within(25_000));
  const before = dg.state.bytes;
  await page.getByRole('button', { name: 'Продолжить запись' }).click();
  await banner.waitFor({ state: 'detached' });
  await wait(17_000);
  assert.equal(await banner.count(), 0);
  assert.ok(dg.state.bytes - before > 16 * 32_000);
  step('auto-end AC5: "keep recording" calls it off, and the audio never stops');

  const said = await full((await sessions())[0].id);
  const lastLine = said.utterances.at(-1);
  dg.final('Всё, всем пока!');
  await banner.waitFor(within(25_000));
  const toast = page.getByRole('status').filter({ hasText: 'Сессия сохранена' });
  await toast.waitFor(within(22_000));
  await page.getByRole('heading', { name: 'Обсуждение сроков релиза' }).waitFor();
  const [one] = await sessions();
  const saved = await full(one.id);
  assert.equal(saved.endReason, 'auto_farewell');
  assert.equal(saved.status, 'ended');
  assert.equal(saved.utterances.length, said.utterances.length + 1);
  assert.ok(saved.summary.bullets.length > 0);
  const end = saved.utterances.at(-1).tMs;
  assert.ok(end > lastLine.tMs && saved.durationMs >= end && saved.durationMs - end < 2000);
  await page.getByText('Завершено автоматически: прощание').waitFor();
  await shot('19-resume');
  step(
    'auto-end AC1, AC6: after a goodbye the session ends, saved in full, without the quiet tail',
  );

  const count = (await sessions()).length;
  await toast.getByRole('button', { name: 'Возобновить' }).click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await page.getByText('Договорились, план пришлю').waitFor();
  await wait(1500);
  dg.final('Мы снова на связи после паузы в разговоре');
  await page.getByText('снова на связи').waitFor();
  const timer = await page.locator('header').first().textContent();
  const [m, s] = /(\d\d):(\d\d)/.exec(timer).slice(1).map(Number);
  assert.ok((m * 60 + s) * 1000 >= saved.durationMs, timer);
  await stop();
  assert.equal((await sessions()).length, count);
  const again = await full(one.id);
  assert.equal(again.endReason, 'manual');
  assert.equal(again.utterances.length, saved.utterances.length + 1);
  assert.ok(again.utterances.at(-1).tMs >= saved.durationMs);
  assert.equal(await toast.count(), 0);
  step('auto-end AC7: "resume" goes on with the same session and its clock');

  await start({}, { lang: 'en' });
  dg.final('Anna, thanks, you can drop off now, bye!');
  await wait(19_000);
  assert.equal(await banner.count(), 0);
  step('auto-end AC2: a goodbye to one participant does not end the meeting');
  dg.final('Bye!');
  await wait(1500);
  dg.final('Wait, could you send the report?');
  await wait(18_000);
  assert.equal(await banner.count(), 0);
  step('auto-end AC3: a question after a goodbye keeps the meeting going');
  dg.final('Thanks everyone, talk soon, bye!');
  await banner.waitFor(within(25_000));
  await page.getByRole('button', { name: 'Завершить сейчас' }).click();
  await toast.waitFor();
  assert.equal((await sessions())[0].endReason, 'auto_farewell');
  step('auto-end AC9: English goodbyes work; "end now" does not wait');

  await start({}, { silence: 6 });
  dg.final('Последняя фраза перед тишиной');
  // The noise is loud all the while, and is sometimes taken for the beginning of a word.
  await wait(3000);
  dg.interim('э');
  await banner.waitFor(within(8000));
  assert.match(await banner.textContent(), /6 секунд тишины\. Сессия завершится через (30|29) с/);
  await shot('20-silence');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.prototype.isFocused = () => false;
  });
  await toast.waitFor(within(35_000));
  const [quiet] = await sessions();
  assert.equal(quiet.endReason, 'auto_silence');
  assert.ok(quiet.durationMs < 4000, `length ${quiet.durationMs}`);
  assert.ok((await app.evaluate(() => globalThis.notified)) >= 1);
  step('auto-end AC4, AC6: noise without speech ends the session; a notification is sent');
  await app.evaluate(() => globalThis.lastNotification.emit('action', {}, 0));
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  await stop();
  step('"resume" works from the notification as well');
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.getByText('Завершено автоматически: прощание').first().waitFor();

  await start({ autoEndFarewell: false, autoEndSilence: false }, { silence: 3 });
  dg.final('Всем спасибо, пока!');
  await wait(20_000);
  assert.equal(await banner.count(), 0);
  await stop();
  step('auto-end AC8: turned off, neither trigger works');

  await page.evaluate(() => window.api.saveSettings({ silenceMinutes: 99 }));
  assert.equal((await page.evaluate(() => window.api.getSettings())).silenceMinutes, 30);
  await page.reload();
  await page.getByRole('button', { name: 'Настройки' }).click();
  await page.getByLabel('Автозавершение по тишине').click();
  await page.getByLabel('Минут тишины').fill('0');
  await page.getByLabel('Минут тишины').blur();
  await wait(200);
  assert.equal((await page.evaluate(() => window.api.getSettings())).silenceMinutes, 1);
  await shot('21-settings');
  await page.getByRole('button', { name: 'Закрыть' }).click();
  step('settings: minutes of silence are kept within 1 to 30');
}
