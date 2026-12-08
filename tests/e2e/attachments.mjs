// Files as context, before and during a call.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FIX = 'tests/fixtures';

export async function attachments({ page, app, dg, ai, dir, wav, userData, step, shot }) {
  // A real screenshot of the app, large enough to be scaled down.
  const png = join(dir, 'board.png');
  await page.setViewportSize({ width: 2000, height: 1200 });
  await page.screenshot({ path: png });
  await page.setViewportSize({ width: 1180, height: 780 });

  await page.evaluate(() => window.api.saveSettings({ listenMic: false, language: 'ru' }));
  await page.reload();
  const start = page.getByRole('button', { name: /Начать запись/ });
  await start.waitFor();
  const area = page.getByLabel('Контекст и инструкции');
  const chip = (name) =>
    page.getByRole('button', { name: new RegExp(`^(\\w{2,4} ?)?${name}`) }).first();

  const contents = (path) => ({
    name: basename(path),
    base64: readFileSync(path).toString('base64'),
  });
  const transfer = (path, type) =>
    page.evaluateHandle(
      ([f, type]) => {
        const bytes = Uint8Array.from(window.atob(f.base64), (c) => c.charCodeAt(0));
        const data = new window.DataTransfer();
        data.items.add(new window.File([bytes], f.name, { type }));
        return data;
      },
      [contents(path), type],
    );
  const drop = async (target, path, type) => {
    const dataTransfer = await transfer(path, type);
    await target.dispatchEvent('dragover', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
  };
  const paste = async (target, path, type) => {
    const data = await transfer(path, type);
    await target.evaluate(
      (el, data) =>
        el.dispatchEvent(
          new window.ClipboardEvent('paste', {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        ),
      data,
    );
  };
  const choose = async (...paths) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Прикрепить файл' }).click(),
    ]);
    await chooser.setFiles(paths);
  };
  const names = (id) =>
    page.evaluate((id) => window.api.listAttachments(id).then((l) => l.map((a) => a.name)), id);
  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await wait(50);
    }
    assert.fail(what);
  };
  const added = (count, id = null) =>
    until(async () => (await names(id)).length === count, `not ${count} files`);
  const copy = (from, to) => {
    const path = join(dir, to);
    writeFileSync(path, readFileSync(from));
    return path;
  };

  const pdf = `${FIX}/cv.pdf`;
  await drop(area, copy(png, 'drop.png'), 'image/png');
  await added(1);
  await drop(area, copy(pdf, 'drop.pdf'), 'application/pdf');
  await added(2);
  await paste(area, png, 'image/png');
  await added(3);
  await paste(area, copy(pdf, 'paste.pdf'), 'application/pdf');
  await added(4);
  await choose(copy(png, 'pick.png'), copy(pdf, 'pick.pdf'));
  await added(6);
  assert.deepEqual(await names(null), [
    'drop.png',
    'drop.pdf',
    'board.png',
    'paste.pdf',
    'pick.png',
    'pick.pdf',
  ]);
  await shot('14-prep-files');
  step('files AC1: drop, paste and the button all take pictures and PDFs');

  await area.fill('');
  await area.evaluate((el) => {
    const data = new window.DataTransfer();
    data.setData('text/plain', 'просто текст');
    data.items.add(new window.File(['x'], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(
      new window.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await wait(300);
  assert.equal((await names(null)).length, 6);
  step('text copied from Word or Excel is pasted as text');

  const big = join(dir, 'huge.pdf');
  writeFileSync(big, Buffer.alloc(21 * 1024 * 1024));
  const exe = join(dir, 'app.exe');
  writeFileSync(exe, 'MZ');
  const broken = join(dir, 'broken.docx');
  writeFileSync(broken, 'not a zip');
  const badPng = join(dir, 'bad.png');
  writeFileSync(badPng, 'not a picture');
  for (const [path, message] of [
    [big, 'больше 20 МБ'],
    [exe, 'формат не поддерживается'],
    [broken, 'не удалось прочитать'],
    [badPng, 'не удалось прочитать'],
  ]) {
    await drop(area, path === big ? exe : path, '');
    if (path === big) {
      // Too large to pass through the test bridge: made in the page.
      await area.evaluate((el) => {
        const data = new window.DataTransfer();
        data.items.add(new window.File([new Uint8Array(21 * 1024 * 1024)], 'huge.pdf'));
        el.dispatchEvent(
          new window.DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
        );
      });
    }
    await page.getByRole('alert').getByText(message).waitFor();
  }
  await choose(...[1, 2, 3, 4, 5].map((i) => copy(pdf, `more${i}.pdf`)));
  await page.getByRole('alert').getByText('не больше 10 файлов').waitFor();
  assert.equal((await names(null)).length, 10);
  step('files AC6: too large, unsupported, damaged and too many are explained');

  await chip('drop.png').click();
  await page.getByRole('dialog').getByRole('img').waitFor();
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await chip('drop.pdf').click();
  await page.getByRole('dialog').getByRole('img').waitFor();
  await shot('15-preview');
  await page.getByRole('button', { name: 'Закрыть' }).click();
  for (const name of await names(null))
    if (name !== 'drop.png' && name !== 'drop.pdf')
      await page.getByRole('button', { name: `Удалить: ${name}` }).click();
  await added(2);
  await choose(`${FIX}/cv.docx`, `${FIX}/budget.xlsx`, `${FIX}/roadmap.pptx`);
  await added(5);
  await chip('budget.xlsx').click();
  await page.getByRole('dialog').getByText('| Реклама | 1200.5 |').waitFor();
  await page.getByRole('button', { name: 'Закрыть' }).click();
  step('previews: a picture, the first page of a PDF, the text of a table');

  await page.reload();
  await start.waitFor();
  assert.equal((await names(null)).length, 5);
  const uploads = ai.files.length;
  await page.locator('input[type=file]').setInputFiles(wav);
  await start.click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();
  const id = (await page.evaluate(() => window.api.listSessions('')))[0].id;
  await added(5, id);
  assert.deepEqual(await names(null), []);
  await wait(1200);

  const last = (task) =>
    ai.requests.findLast((r) => r.stream && JSON.stringify(r.messages).includes(`TASK: ${task}`));
  const brief = (r) =>
    r.messages[0].content.map((b) =>
      b.type === 'text' ? b.text.slice(0, 40).split('\n')[0] : `${b.type}:${b.source.type}`,
    );
  const hints = page.locator('article');
  dg.final('Расскажите о себе и вашем опыте?');
  await hints.nth(0).waitFor();
  const r1 = last('SUGGEST');
  assert.deepEqual(brief(r1).slice(0, 6), [
    '<file name="drop.png"> (the image below)',
    'image:file',
    'document:file',
    '<file name="cv.docx">',
    '<file name="budget.xlsx">',
    '<file name="roadmap.pptx">',
  ]);
  assert.match(JSON.stringify(r1.messages), /Анна Петрова, аналитик/);
  assert.equal(r1.messages[0].content[5].cache_control.ttl, '1h');
  assert.equal(ai.files.length, uploads + 2);
  const image = ai.files.at(-2).body.includes('image/png') ? ai.files.at(-2) : ai.files.at(-1);
  // The size is in the PNG header.
  const at = image.raw.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(image.raw.readUInt32BE(at + 16), 1568);
  assert.match(image.body, /expires_in_seconds/);
  step('files AC2: the very first hint comes with every file, pictures scaled, PDFs whole, cached');

  const input = page.getByLabel('Спросите AI');
  const bytes = dg.state.bytes;
  const t0 = Date.now();
  await paste(input, copy(png, 'screen.png'), 'image/png');
  await page.getByLabel('Использовать: screen.png').selectOption('once');
  await input.fill('Что на этом скриншоте?');
  await page.keyboard.press('Enter');
  await page.getByText('уточните сроки').last().waitFor();
  const r2 = last('ANSWER');
  const lastTurn = r2.messages.at(-1).content.map((b) => b.type);
  assert.deepEqual(lastTurn.slice(-3), ['text', 'image', 'text']);
  // The beginning is the same, byte for byte: the cache is used.
  assert.deepEqual(r2.messages[0].content.slice(0, 6), r1.messages[0].content.slice(0, 6));
  assert.deepEqual(r2.system, r1.system);
  await page
    .locator('.bg-line')
    .filter({ hasText: 'Что на этом скриншоте?' })
    .getByText('screen.png')
    .waitFor();
  step('files AC3: a screenshot pasted into the chat goes with the question');

  const count = await hints.count();
  dg.final('А какие у вас планы на развитие?');
  await hints.nth(count).waitFor();
  assert.deepEqual(
    last('SUGGEST').messages[0].content.slice(0, 6),
    r1.messages[0].content.slice(0, 6),
  );
  assert.ok(!JSON.stringify(last('SUGGEST').messages).includes('screen.png'));

  const notes = join(dir, 'notes.md');
  writeFileSync(notes, 'Кодовое имя проекта: Фламинго');
  await drop(input, notes, 'text/markdown');
  await page.getByLabel('Использовать: notes.md').waitFor();
  await shot('16-chat-files');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await page.getByText('Контекст сессии, файлов: 6').waitFor();
  await wait(500);
  dg.final('Как называется ваш проект?');
  await hints.nth(count + 1).waitFor();
  const r3 = last('SUGGEST');
  assert.equal(brief(r3)[6], '<file name="notes.md">');
  step('files AC4: a file added to the context is in later hints; one for a question is not');

  const rate = (dg.state.bytes - bytes) / ((Date.now() - t0) / 1000);
  assert.ok(Math.abs(rate - 32000) < 2000, `audio rate ${rate}`);
  step('files AC5: audio flows evenly all the while');

  await page.getByText('Контекст сессии, файлов: 6').click();
  await page.getByRole('button', { name: 'Удалить: notes.md' }).click();
  await page.getByText('Контекст сессии, файлов: 5').waitFor();
  dg.final('Когда вы сможете начать?');
  await hints.nth(count + 2).waitFor();
  assert.ok(!JSON.stringify(last('SUGGEST').messages).includes('notes.md'));
  step('a file can be taken out of the context');

  const large = join(dir, 'large.txt');
  writeFileSync(large, 'Длинный документ. '.repeat(7000));
  await drop(input, large, 'text/plain');
  await page.getByLabel('Использовать: large.txt').waitFor();
  await page.getByRole('button', { name: 'Отправить' }).click();
  await page.getByText('подсказки могут запаздывать').waitFor();
  await page.getByRole('button', { name: 'Взять выжимку' }).click();
  await page.getByText('подсказки могут запаздывать').waitFor({ state: 'detached' });
  await wait(700);
  dg.final('Что написано в документе?');
  await hints.nth(count + 3).waitFor();
  assert.match(
    JSON.stringify(last('SUGGEST').messages),
    /large.txt\\" summary=\\"true\\">\\n\*?DIGEST/,
  );
  await input.fill('А подробнее?');
  await page.keyboard.press('Enter');
  await wait(600);
  assert.match(JSON.stringify(last('ANSWER').messages.at(-1)), /Длинный документ/);
  step('large files: a warning, then a digest for hints and the whole file for questions');

  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByText('Файлы: 8').waitFor();
  await chip('cv.docx').click();
  await page.getByRole('dialog').getByText('Анна Петрова').waitFor();
  await shot('17-history-files');
  await page.getByRole('button', { name: 'Закрыть' }).click();
  const folder = join(userData, 'sessions', id, 'attachments');
  assert.ok(readdirSync(folder).length >= 8);
  await app.evaluate(({ shell }) => {
    shell.openPath = async (p) => ((globalThis.opened = p), '');
  });
  await page.evaluate(
    (id) =>
      window.api
        .listAttachments(id)
        .then((l) => window.api.openAttachment(l.find((a) => a.name === 'cv.docx').id)),
    id,
  );
  assert.ok(existsSync(await app.evaluate(() => globalThis.opened)));
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.getByRole('searchbox').waitFor();
  await wait(300);
  assert.ok(!existsSync(folder));
  step('files AC7: they are in the history, can be opened, and go when the session is deleted');
}
