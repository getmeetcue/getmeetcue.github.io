// Three voices on a call, with the real voice model in its own process. Speech recognition is a mock
// that hears a single speaker. Needs the voices of macOS.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const TALK = [
  ['Daniel', 'The budget for the next quarter has to be approved by Friday.'],
  ['Samantha', 'I am not sure the team can deliver that in two sprints.'],
  ['Rishi', 'Last week the customer was quite happy with the demonstration.'],
  ['Daniel', 'We already discussed this with the board last month.'],
  ['Samantha', 'Nobody owns the migration after the release yet.'],
  ['Rishi', 'I would rather cut the scope than move the date again.'],
  ['Samantha', 'Our security people need another review before that.'],
  ['Daniel', 'We are short of one engineer for the mobile application.'],
];

function buildCall(dir) {
  const parts = [Buffer.alloc(32 * 2500)];
  const turns = [];
  let bytes = parts[0].length;
  TALK.forEach(([voice, text], i) => {
    const file = join(dir, `say-${i}.wav`);
    execFileSync('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
    const wav = readFileSync(file);
    const pcm = wav.subarray(wav.indexOf('data') + 8);
    const from = bytes / 32000;
    parts.push(pcm, Buffer.alloc(32 * 400));
    bytes += pcm.length + 32 * 400;
    turns.push({ voice, text, from, to: from + pcm.length / 32000 });
  });
  const data = Buffer.concat(parts);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16000, 24);
  head.writeUInt32LE(32000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  const file = join(dir, 'call.wav');
  writeFileSync(file, Buffer.concat([head, data]));
  return { file, turns };
}

export async function speakers({ page, app, dg, ai, dir, step, shot }) {
  const { file, turns } = buildCall(dir);
  await page.evaluate(() => window.api.saveSettings({ listenMic: false, language: 'en' }));
  await page.reload();
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.getByRole('button', { name: /Начать запись/ }).click();
  await page.getByRole('button', { name: 'Стоп' }).waitFor();

  const rows = page.locator('section').first().locator('.group');
  const label = (text) => rows.filter({ hasText: text }).first().locator('.truncate').first();
  const labels = async () => Promise.all(turns.map((t) => label(t.text).textContent()));
  const latency = [];
  /** Sends what speech recognition would, and times how long the text takes to appear. */
  const hear = async (text, words, speaker) => {
    await page.evaluate((text) => {
      window.seen = new Promise((resolve) => {
        const t0 = performance.now();
        const look = () =>
          document.body.innerText.includes(text)
            ? resolve(performance.now() - t0)
            : setTimeout(look, 1);
        look();
      });
    }, text);
    dg.words(text, words, speaker);
    return page.evaluate(() => window.seen);
  };
  const bytesIn = () => [...dg.state.sockets].find((s) => s.source === 'them').bytes / 32000;
  for (const t of turns) {
    while (bytesIn() < t.to + 0.3) await wait(30);
    const ws = t.text.split(' ');
    const each = (t.to - t.from) / ws.length;
    const words = ws.map((word, i) => ({
      word,
      start: t.from + i * each,
      end: t.from + (i + 1) * each,
    }));
    latency.push(await hear(t.text, words, 0));
  }
  await wait(1500);
  const found = await labels();
  console.log('  ' + turns.map((t, i) => `${t.voice}=${found[i]}`).join(', '));
  const byVoice = new Map();
  turns.forEach((t, i) => byVoice.set(t.voice, (byVoice.get(t.voice) ?? new Set()).add(found[i])));
  assert.ok(
    [...byVoice.values()].every((s) => s.size === 1),
    'one voice, several labels',
  );
  assert.equal(new Set(found).size, 3);
  assert.ok(found.every((l) => /^Спикер \d$/.test(l)));
  await shot('12-speakers');
  step('speakers AC1: three voices are told apart although speech recognition hears one');

  const selected = () => page.evaluate(() => window.getSelection().toString());
  await page.evaluate((text) => {
    const el = [...document.querySelectorAll('[data-utterance]')].find((e) =>
      e.textContent.includes(text),
    );
    const b = el.getBoundingClientRect();
    window.at = { x: b.left + 4, y: b.top + 8 };
  }, turns[1].text);
  const at = await page.evaluate(() => window.at);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 120, at.y, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('toolbar').waitFor();
  const text = await selected();
  const scroll = () =>
    page.evaluate(() => document.querySelector('section .overflow-y-auto').scrollTop);
  const before = await scroll();
  const id = await page.evaluate(
    (t) =>
      [...document.querySelectorAll('[data-utterance]')].find((e) => e.textContent.includes(t))
        .dataset.utterance,
    turns[1].text,
  );
  const session = (await page.evaluate(() => window.api.listSessions('')))[0].id;
  await page.evaluate(([s, u]) => window.api.setSpeaker(s, u, 'new'), [session, id]);
  await wait(300);
  assert.equal(await label(turns[1].text).textContent(), 'Спикер 4');
  assert.equal(await selected(), text);
  assert.ok(await page.getByRole('toolbar').isVisible());
  assert.equal(await scroll(), before);
  await page.keyboard.press('Escape');
  step('speakers AC3: a label changes in place; selection and scroll stay');

  await rows.filter({ hasText: turns[1].text }).click({ button: 'right' });
  const menu = page.getByRole('dialog', { name: 'Это другой спикер' });
  await menu.getByRole('button', { name: found[1] }).click();
  await wait(300);
  assert.equal(await label(turns[1].text).textContent(), found[1]);
  step('speakers AC6: a right click corrects who said a line');

  await label(turns[0].text).click();
  await page.getByLabel('Имя').fill('Анна');
  await page.getByLabel('Роль').fill('PO');
  await page.keyboard.press('Enter');
  await wait(300);
  const renamed = await labels();
  turns.forEach((t, i) => assert.equal(renamed[i], t.voice === 'Daniel' ? 'Анна, PO' : found[i]));
  assert.equal(await page.getByRole('button', { name: 'Убрать цитату' }).count(), 0);
  await shot('13-renamed');
  step('speakers AC5: a name applies to every line of that speaker');

  const q = 'Could you tell us about your plan?';
  const now = bytesIn();
  await hear(
    q,
    q.split(' ').map((word, i) => ({ word, start: now + i * 0.05, end: now + (i + 1) * 0.05 })),
    0,
  );
  const hint = page.locator('article').last();
  await hint.waitFor();
  const asker = await label(q).textContent();
  await hint.getByText(asker, { exact: true }).waitFor();
  const prompt = ai.requests.findLast((r) => r.stream).messages.at(-1).content;
  const sent = typeof prompt === 'string' ? prompt : prompt.map((b) => b.text ?? '').join('\n');
  assert.match(sent, /THEM-\d \(Анна, PO\): The budget/);
  step(`speakers AC8: Claude gets the names, and the hint says who asked (${asker})`);

  const pid = await app.evaluate(
    ({ app }) =>
      app
        .getAppMetrics()
        .find(
          (m) => m.serviceName?.includes('MeetCue voices') || m.name?.includes('MeetCue voices'),
        )?.pid,
  );
  assert.ok(pid, 'no voice process');
  process.kill(pid, 'SIGKILL');
  await wait(300);
  const after = [];
  for (let i = 0; i < 8; i++) {
    const t = `Line number ${i} after the voices have crashed`;
    const s = bytesIn();
    after.push(
      await hear(
        t,
        t.split(' ').map((word, k) => ({ word, start: s + k * 0.2, end: s + k * 0.2 + 0.2 })),
        i % 2,
      ),
    );
    await wait(60);
  }
  await page.getByText('не получается надёжно различать голоса').waitFor();
  await page.getByText('Line number 7 after').waitFor();
  step('speakers AC7: with the voice process killed the transcript goes on, and the panel says so');
  const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];
  console.log(
    `  text on screen after ${median(latency).toFixed(0)} ms with voices, ${median(after).toFixed(0)} ms without`,
  );
  assert.ok(median(latency) < median(after) + 30);
  step('speakers AC2: text is no slower than without the voice model');

  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('button', { name: 'Назад' }).waitFor();
  assert.equal((await page.getByText('Анна, PO', { exact: true }).count()) >= 3, true);
  const menuRow = page.locator('[data-utterance]').filter({ hasText: turns[2].text });
  await menuRow.click({ button: 'right' });
  await menu.getByRole('button', { name: 'Анна, PO' }).click();
  await wait(300);
  assert.equal((await page.getByText('Анна, PO', { exact: true }).count()) >= 4, true);
  step('speakers: names are in the history and can be corrected there');
}
