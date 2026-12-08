// Headphones put on and taken off during a call. The devices are fake, and each plays its own tone,
// so that what reaches speech recognition tells which device it came from.
import assert from 'node:assert/strict';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page. */
function installFakes() {
  const tones = { mic: 700, 'ap-in': 900, usb: 1100, spk: 300, 'ap-out': 500 };
  const names = {
    mic: 'MacBook Air Microphone (Built-in)',
    'ap-in': 'AirPods Pro Mic (Bluetooth)',
    usb: 'USB Mic (046d:0a38)',
    spk: 'MacBook Air Speakers (Built-in)',
    'ap-out': 'AirPods Pro (Bluetooth)',
  };
  const fake = (window.fake = { inputs: ['mic'], outputs: ['spk'], live: [], opened: [] });
  const group = (id) => (id.startsWith('ap') ? 'ap' : id);
  const play = (id, sampleRate) => {
    const ctx = new window.AudioContext({ sampleRate });
    const osc = ctx.createOscillator();
    osc.frequency.value = tones[id];
    const gain = ctx.createGain();
    gain.gain.value = 0.3;
    const out = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(out);
    osc.start();
    fake.live.push({ id, track: out.stream.getAudioTracks()[0] });
    fake.opened.push(id);
    return out.stream;
  };
  const md = navigator.mediaDevices;
  // The first one is the system default.
  md.enumerateDevices = async () =>
    [
      ['audioinput', fake.inputs],
      ['audiooutput', fake.outputs],
    ].flatMap(([kind, ids]) => [
      ...ids.slice(0, 1).map((id) => ({
        kind,
        deviceId: 'default',
        groupId: group(id),
        label: `Default - ${names[id]}`,
      })),
      ...ids.map((id) => ({ kind, deviceId: id, groupId: group(id), label: names[id] })),
    ]);
  md.getUserMedia = async ({ audio }) => {
    fake.constraints = audio;
    const id = audio.deviceId?.exact ?? fake.inputs[0];
    if (!fake.inputs.includes(id)) throw new window.DOMException('', 'NotFoundError');
    // A Bluetooth headset in its call profile delivers 8 kHz.
    return play(id, id === 'ap-in' ? 8000 : 48000);
  };
  md.getDisplayMedia = async () => {
    if (!navigator.userActivation.isActive) throw new window.DOMException('', 'InvalidStateError');
    const stream = play(fake.outputs[0], 44100);
    stream.addTrack(document.createElement('canvas').captureStream().getVideoTracks()[0]);
    return stream;
  };
  fake.change = (inputs, outputs) => {
    const gone = [...fake.inputs, ...fake.outputs].filter(
      (id) => ![...inputs, ...outputs].includes(id),
    );
    Object.assign(fake, { inputs, outputs });
    for (const l of fake.live)
      if (gone.includes(l.id)) {
        l.track.stop();
        l.track.dispatchEvent(new window.Event('ended'));
      }
    for (let i = 0; i < 3; i++) md.dispatchEvent(new window.Event('devicechange'));
  };
}

/** Frequency of the last 400 ms. */
function tone(chunks) {
  const b = Buffer.concat(chunks.slice(-4));
  let crossings = 0;
  for (let i = 2; i + 1 < b.length; i += 2)
    if (b.readInt16LE(i - 2) < 0 !== b.readInt16LE(i) < 0) crossings++;
  return Math.round(crossings / 2 / (b.length / 32000));
}

export async function deviceChanges({ page, app, dg, step, shot }) {
  // The real one would ask for permission on behalf of whoever runs the test.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('mic:request');
    ipcMain.handle('mic:request', () => true);
  });
  const prepare = async (settings) => {
    await page.evaluate((s) => window.api.saveSettings(s), { listenMic: true, ...settings });
    await page.reload();
    await page.getByRole('button', { name: /Начать запись/ }).waitFor();
    await page.evaluate(installFakes);
  };
  const start = async () => {
    dg.state.me.length = dg.state.them.length = 0;
    await page.getByRole('button', { name: /Начать запись/ }).click();
    await page.getByRole('button', { name: 'Стоп' }).waitFor();
  };
  const header = page.locator('header');
  const near = (a, b) => Math.abs(a - b) < b * 0.06;
  /** Waits until both streams carry these tones. Returns how long it took. */
  const hear = async (them, me, limit = 2000) => {
    const t0 = Date.now();
    for (;;) {
      const now = [tone(dg.state.them), tone(dg.state.me)];
      if (near(now[0], them) && near(now[1], me)) return Date.now() - t0;
      assert.ok(Date.now() - t0 < limit + 500, `hearing ${now}, not ${[them, me]}`);
      await wait(50);
    }
  };
  const change = (inputs, outputs) =>
    page.evaluate(([i, o]) => window.fake.change(i, o), [inputs, outputs]);
  const devices = async (them, me) => {
    await header.getByText(`Собеседник: ${them}`, { exact: true }).waitFor();
    await header.getByText(`Я: ${me}`, { exact: true }).waitFor();
  };

  await prepare({ micDeviceId: '', micLabel: '' });
  const urls = dg.state.urls.length;
  await start();
  await hear(300, 700);
  await devices('MacBook Air Speakers', 'MacBook Air Microphone');
  const c = await page.evaluate(() => window.fake.constraints);
  assert.ok(c.echoCancellation && c.noiseSuppression && c.autoGainControl);
  step('devices AC1, AC5: each side comes from its own device, and the panel names them');

  dg.final('Фраза собеседника до переключения');
  await page.getByText('до переключения').waitFor();
  await wait(5500); // the click that started the call no longer counts as a user gesture
  const t0 = Date.now();
  const bytes = dg.state.bytes;
  await change(['ap-in', 'mic'], ['ap-out', 'spk']);
  const on = await hear(500, 900);
  assert.ok(on <= 2000, `took ${on} ms`);
  await devices('AirPods Pro', 'AirPods Pro Mic');
  await page.getByText('Переключено на: AirPods Pro, AirPods Pro Mic').waitFor();
  await shot('11-devices');
  step(`devices AC2, AC4, AC7: AirPods with an 8 kHz microphone are picked up in ${on} ms`);

  await wait(1500);
  await hear(500, 900);
  const opened = await page.evaluate(() => window.fake.opened);
  assert.equal(opened.filter((id) => id === 'ap-out').length, 2);
  step('after the headset changes its Bluetooth profile, system audio is reopened');

  await change(['mic'], ['spk']);
  const off = await hear(300, 700);
  assert.ok(off <= 2000, `took ${off} ms`);
  await devices('MacBook Air Speakers', 'MacBook Air Microphone');
  dg.final('Фраза собеседника после переключения');
  await page.getByText('после переключения').waitFor();
  const rate = (dg.state.bytes - bytes) / ((Date.now() - t0) / 1000);
  assert.ok(Math.abs(rate - 32000) < 2000, `rate ${rate}`);
  assert.equal(dg.state.urls.length, urls + 2, 'speech recognition was reopened');
  step(`devices AC4: taken off, both are back in ${off} ms; one STT session, no gap in the audio`);

  const line = 'А теперь расскажите про ваш последний проект';
  const mine = page.locator('section').first().locator('.group').filter({ hasText: /^Я\d/ });
  dg.meInterim(line);
  dg.interim(line);
  await wait(100);
  dg.meFinal(line.toLowerCase());
  await wait(100);
  dg.final(line);
  await wait(2000);
  assert.equal(await mine.count(), 0);
  dg.meFinal('Последний проект был про логистику');
  await mine.getByText('про логистику').waitFor();
  assert.equal(await mine.count(), 1);
  step('devices AC3: their voice from the speakers is not shown as mine, my own words are');

  await change([], ['spk']);
  await header.getByText('Я: нет устройства').waitFor();
  await page.getByText('Микрофон отключился').waitFor();
  await change(['mic'], ['spk']);
  await hear(300, 700);
  await page.getByText('Микрофон отключился').waitFor({ state: 'hidden' });
  step('with no microphone left the call goes on, and one plugged in later is used');

  await page.getByRole('button', { name: 'Стоп' }).click();
  for (const s of ['до переключения', 'после переключения', 'про логистику'])
    await page.getByText(s).first().waitFor();
  assert.equal(await page.getByText(line, { exact: true }).count(), 1);
  step('devices AC4: everything is in one session');

  await page.evaluate(() => window.fake.live.forEach((l) => l.track.stop()));
  await prepare({ micDeviceId: 'usb', micLabel: 'USB Mic (046d:0a38)' });
  await page.evaluate(() => window.fake.change(['mic', 'usb'], ['spk']));
  await start();
  await hear(300, 1100);
  await change(['mic'], ['spk']);
  await hear(300, 700);
  await page
    .getByText('Выбранный микрофон не подключён. Переключено на: MacBook Air Microphone')
    .waitFor();
  await change(['ap-in', 'mic', 'usb'], ['ap-out', 'spk']);
  await hear(500, 1100);
  await devices('AirPods Pro', 'USB Mic');
  step('devices AC6: the chosen microphone wins, falls back when unplugged, and comes back');
  await page.getByRole('button', { name: 'Стоп' }).click();
  await page.getByRole('button', { name: 'Назад' }).waitFor();
}
