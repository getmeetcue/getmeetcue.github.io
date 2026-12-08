// "Explain" and "Reply" on selected transcript text.
import assert from 'node:assert/strict';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lastTask = (ai, task) =>
  ai.requests
    .findLast((r) => r.stream && r.messages.at(-1).content.includes(`TASK: ${task}`))
    ?.messages.at(-1).content;
const tag = (prompt, name) => prompt.split(`<${name}>\n`)[1].split(`\n</${name}>`)[0];

function tools(page) {
  const toolbar = page.getByRole('toolbar');
  const selected = () => page.evaluate(() => window.getSelection().toString());
  /** Screen position of the start or the end of `text` inside the transcript. */
  const point = (text, edge) =>
    page.evaluate(
      ([text, edge]) => {
        for (const el of [...document.querySelectorAll('[data-utterance]')].reverse()) {
          const walker = document.createTreeWalker(el, 4);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.nodeValue.indexOf(text);
            if (i < 0) continue;
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + text.length);
            const rects = r.getClientRects();
            const b = edge === 'start' ? rects[0] : rects[rects.length - 1];
            return { x: edge === 'start' ? b.left + 0.5 : b.right - 0.5, y: b.top + b.height / 2 };
          }
        }
        throw new Error('not in the transcript: ' + text);
      },
      [text, edge],
    );
  const drag = async (from, to) => {
    const a = await point(from, 'start');
    const b = await point(to, 'end');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 4 });
    await page.mouse.up();
  };
  const select = async (from, to = from) => {
    await drag(from, to);
    await toolbar.waitFor();
  };
  const inWindow = async () => {
    const b = await toolbar.boundingBox();
    const w = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    assert.ok(
      b.x >= 0 && b.y >= 0 && b.x + b.width <= w[0] && b.y + b.height <= w[1],
      'off screen',
    );
  };
  const press = (name) => toolbar.getByRole('button', { name }).click();
  return { toolbar, selected, point, drag, select, inWindow, press };
}

export async function liveSelection({ page, app, dg, ai, step, shot }) {
  const { toolbar, selected, drag, select, inWindow, press } = tools(page);
  const feed = page.locator('section').first().locator('.overflow-y-auto');
  const scroll = () => feed.evaluate((e) => e.scrollTop);
  const atEnd = () => feed.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 5);

  dg.interim('Нам важны SLA и RTO в первую');
  await page.getByText('SLA и RTO').waitFor();
  await wait(300);
  assert.ok(await atEnd());
  await page.evaluate(() => {
    document.addEventListener(
      'mouseup',
      () => {
        const t0 = performance.now();
        const look = () => {
          if (document.querySelector('[role=toolbar]')) window.shownIn ??= performance.now() - t0;
          else if (performance.now() - t0 < 2000) setTimeout(look, 5);
        };
        look();
      },
      { once: true, capture: true },
    );
  });
  await select('SLA и RTO');
  const ms = await page.evaluate(() => window.shownIn);
  assert.ok(ms <= 200, `toolbar took ${ms} ms`);
  assert.deepEqual(await toolbar.getByRole('button').allTextContents(), ['Пояснить', 'Ответить']);
  await inWindow();
  step(`selection AC1, AC3: the toolbar with two buttons appears in ${Math.round(ms)} ms`);

  const before = await scroll();
  dg.interim('Нам важны SLA и RTO в первую очередь');
  dg.final('Нам важны СЛА и РТО в первую очередь.');
  for (let i = 0; i < 8; i++) dg.final(`Новая реплика ${i}`);
  await page.getByText('Новая реплика 7').waitFor();
  await wait(300);
  assert.equal(await selected(), 'SLA и RTO');
  assert.ok(await toolbar.isVisible());
  assert.equal(await scroll(), before);
  await inWindow();
  await shot('7-toolbar');

  // Cmd+C is the standard menu command. Not invoked, to leave the clipboard of the tester alone.
  const canCopy = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu().items.some((m) => m.submenu?.items.some((i) => i.role === 'copy')),
  );
  assert.ok(canCopy);

  const t0 = Date.now();
  await press('Пояснить');
  const explain = page.locator('article').filter({ hasText: 'Пояснение' });
  await explain.getByText('доступность сервиса').waitFor();
  console.log(`  explanation after ${Date.now() - t0} ms (mock AI)`);
  assert.equal(await toolbar.count(), 0);
  assert.equal(await selected(), '');
  await wait(200);
  assert.ok(await atEnd(), 'autoscroll did not resume');
  assert.match(tag(lastTask(ai, 'EXPLAIN'), 'selection'), /^\[\d+:\d\d\] THEM: SLA и RTO$/);
  assert.equal(await page.getByRole('button', { name: 'Убрать цитату' }).count(), 0);
  step('selection AC6: new lines leave it alone, partial text is sent as seen, autoscroll resumes');

  dg.final('Первый спрашивает про бюджет', 0);
  dg.final('Второй спрашивает про риски', 1);
  await page.getByText('про риски').waitFor();
  await wait(300);
  await select('про бюджет', 'Второй спрашивает');
  await press('Ответить');
  const reply = page.locator('article').filter({ hasText: 'Бюджет и риски' });
  await reply.getByText('Короткий ответ').waitFor();
  await reply.getByText('Уточнить').waitFor();
  assert.match(
    tag(lastTask(ai, 'REPLY'), 'selection'),
    /^\[\S+\] THEM-1: про бюджет\n\[\S+\] THEM-2: Второй спрашивает$/,
  );
  step('selection AC4, AC8: Reply gives variants; two speakers keep their labels');

  await select('про риски');
  await page.keyboard.press('Escape');
  await toolbar.waitFor({ state: 'detached' });
  await select('про риски');
  await page.getByLabel('Спросите AI').click();
  await toolbar.waitFor({ state: 'detached' });
  await select('про риски');
  await page.getByText('Первый спрашивает про бюджет').click();
  await toolbar.waitFor({ state: 'detached' });
  assert.equal(await selected(), '');
  assert.equal(await page.getByRole('button', { name: 'Убрать цитату' }).count(), 0);
  step('selection AC2: Esc and a click elsewhere dismiss the toolbar');

  const answer = await page.getByText('доступность сервиса').boundingBox();
  await page.mouse.move(answer.x + 2, answer.y + 8);
  await page.mouse.down();
  await page.mouse.move(answer.x + 90, answer.y + 8, { steps: 4 });
  await page.mouse.up();
  await wait(300);
  assert.notEqual(await selected(), '');
  assert.equal(await toolbar.count(), 0);
  step('selection AC1: selecting outside the transcript shows no toolbar');

  await drag('Первый', 'про риски');
  await toolbar.waitFor();
  await press('Пояснить');
  await wait(500);
  const long = page.locator('article').filter({ hasText: 'Первый спрашивает' }).last();
  await shot('8-cards');

  for (let i = 0; i < 25; i++) dg.final(`Хвост ${i}`);
  await page.getByText('Хвост 24').waitFor();
  await long.getByTitle('Показать в транскрипте').click();
  await wait(200);
  const jump = await page.evaluate(() => {
    const ranges = [...(window.CSS.highlights.get('source') ?? [])];
    const box = document.querySelector('section .overflow-y-auto').getBoundingClientRect();
    const r = ranges[0]?.getBoundingClientRect();
    return { text: ranges.map(String), visible: !!r && r.top >= box.top && r.bottom <= box.bottom };
  });
  assert.deepEqual(
    jump.text.map((s) => s.trim()),
    ['Первый спрашивает про бюджет', 'Второй спрашивает про риски'],
  );
  assert.ok(jump.visible, 'the fragment is not in view');
  await shot('9-jump');
  step('a click on the quote scrolls to its source and highlights it');

  await page
    .getByRole('button', { name: /К последней реплике/ })
    .first()
    .click();
  await wait(200);
  await select('Хвост 14', 'Хвост 24');
  await press('Пояснить');
  const more = page.getByRole('button', { name: 'Развернуть' });
  await more.click();
  await page.getByRole('button', { name: 'Свернуть' }).click();
  step('a long quote is folded to two lines and unfolds');
}

export async function historySelection({ page, ai, step, shot }) {
  const { toolbar, select, inWindow, press } = tools(page);
  const cards = page.locator('article').filter({ has: page.getByTitle('Показать в транскрипте') });
  assert.equal(await cards.count(), 4);
  await page.getByText('Кодовое').count();
  await select('Расскажите', 'опыт');
  await inWindow();
  await press('Ответить');
  await cards.nth(4).getByText('Короткий ответ').waitFor();
  assert.equal(await toolbar.count(), 0);
  await wait(500);
  assert.match(tag(lastTask(ai, 'REPLY'), 'selection'), /Расскажите про ваш опыт$/);
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.locator('li button').first().click();
  await cards.nth(4).getByText('Короткий ответ').waitFor();
  await cards.first().getByTitle('Показать в транскрипте').click();
  assert.equal(await page.evaluate(() => window.CSS.highlights.get('source').size), 1);
  await page.setViewportSize({ width: 500, height: 700 });
  await page.getByRole('tab', { name: 'AI' }).click();
  await cards.nth(4).getByTitle('Показать в транскрипте').click();
  await page.getByText('Расскажите про ваш опыт с Salesforce?').waitFor();
  await select('Salesforce');
  await inWindow();
  await press('Пояснить');
  await cards.nth(5).getByText('доступность сервиса').waitFor();
  await shot('10-narrow-card');
  await page.setViewportSize({ width: 1180, height: 780 });
  step('selection AC9: cards are in the history, and the toolbar works there');
}
