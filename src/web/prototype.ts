// A trial of the riskiest part: does the sound of a call reach Deepgram from a browser?
import { UtteranceAssembler } from '../main/session/assembler';
import { EchoFilter } from '../main/session/echo';
import type { Language, LiveUtterance, Source } from '../shared/types';
import { NoSharedAudio, Recorder, shareAudio } from './capture';
import { DeepgramStream, type StreamHandlers } from './deepgram';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const KEY = 'meetcue-prototype-deepgram';
const params = new URLSearchParams(location.search);
// Tests put a stand-in here.
const url = (import.meta.env.DEV && params.get('stt')) || 'wss://api.deepgram.com';

const keyInput = $<HTMLInputElement>('key');
keyInput.value = localStorage.getItem(KEY) ?? '';

let running: { stop(): Promise<void> } | null = null;
const say = (text: string, bad = false) => {
  $('status').textContent = text;
  $('status').className = bad ? 'bad' : '';
};
const show = (id: string, on: boolean) => $(id).toggleAttribute('hidden', !on);

const rows = new Map<string, HTMLElement>();
function draw(u: LiveUtterance): void {
  let row = rows.get(u.id);
  if (!row) {
    row = document.createElement('p');
    rows.set(u.id, row);
    $('transcript').append(row);
  }
  const who = document.createElement('b');
  who.className = u.source;
  who.textContent =
    u.source === 'me' ? 'Я' : u.speaker === null ? 'Собеседник' : `Спикер ${u.speaker + 1}`;
  const interim = document.createElement('i');
  interim.textContent = u.interim;
  row.replaceChildren(who, ` ${u.text} `, interim);
  row.scrollIntoView({ block: 'nearest' });
}

async function start(): Promise<void> {
  const key = keyInput.value.trim();
  if (!key) return say('Сначала вставьте ключ Deepgram.', true);
  localStorage.setItem(KEY, key);
  show('help', false);

  // The choice of what to share comes first: it needs the click.
  let shared;
  try {
    shared = await shareAudio();
  } catch (e) {
    if (e instanceof NoSharedAudio) {
      show('help', true);
      return say('Вы поделились картинкой без звука.', true);
    }
    const why = e instanceof Error ? ` (${e.name}: ${e.message})` : '';
    return say(`Доступ не дан. Нажмите кнопку ещё раз и выберите вкладку или экран.${why}`, true);
  }
  let mic: MediaStream | null = null;
  if ($<HTMLInputElement>('mic').checked)
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      say('Микрофон недоступен, слушаю только собеседника.', true);
    }

  rows.clear();
  $('transcript').replaceChildren();
  const language = $<HTMLSelectElement>('language').value as Language;
  const sources: Source[] = mic ? ['them', 'me'] : ['them'];
  const streams = new Map<Source, DeepgramStream>();
  const states = new Map<Source, string>();

  const assemble = (source: Source) =>
    new UtteranceAssembler(source, {
      onUpdate: draw,
      onCommit: () => undefined,
      onEnd: () => undefined,
      onRemove: (id) => {
        rows.get(id)?.remove();
        rows.delete(id);
      },
    });
  const them = assemble('them');
  const me = assemble('me');
  const echo = new EchoFilter(
    {
      interim: (s) => me.interim(s),
      final: (s) => me.final(s),
      drop: () => me.drop(),
      endpoint: (c) => me.end(c),
    },
    () => true,
  );
  const onStatus = (source: Source) => (status: string) => {
    states.set(source, status);
    const all = [...states.values()];
    if (all.includes('failed')) {
      if (status === 'failed')
        void running
          ?.stop()
          .then(() => say('Deepgram не отвечает: ключ не подошёл или нет связи.', true));
    } else if (all.includes('reconnecting')) say('Связь прервалась, переподключаюсь…', true);
    else if (all.every((s) => s === 'connected')) say('Слушаю. Текст появится ниже.');
    else if (all.includes('connecting')) say('Подключаюсь к Deepgram…');
  };
  const handlers: Record<Source, StreamHandlers> = {
    them: {
      onInterim: (s) => {
        echo.theyInterim(s);
        them.interim(s);
      },
      onFinal: (s) => {
        echo.theyFinal(s);
        them.final(s);
      },
      onEndpoint: (c) => them.end(c),
      onStatus: onStatus('them'),
    },
    me: {
      onInterim: (s) => echo.interim(s),
      onFinal: (s) => echo.final(s),
      onEndpoint: (c) => echo.endpoint(c),
      onStatus: onStatus('me'),
    },
  };
  const recorder = new Recorder((source, pcm) => streams.get(source)?.send(pcm));
  await recorder.start(sources);
  for (const source of sources) {
    const s = new DeepgramStream(
      { key, language, diarize: source === 'them', url },
      handlers[source],
    );
    streams.set(source, s);
    s.start();
  }
  recorder.plug('them', shared.stream);
  if (mic) recorder.plug('me', mic);

  const meter = setInterval(() => {
    for (const s of ['them', 'me'] as const) {
      const db = 20 * Math.log10(recorder.levels[s] + 1e-6);
      $(`level-${s}`).style.width = `${Math.max(0, Math.min(100, ((db + 60) / 55) * 100))}%`;
    }
  }, 100);
  const stop = async () => {
    running = null;
    clearInterval(meter);
    shared.stream.getTracks().forEach((t) => t.stop());
    mic?.getTracks().forEach((t) => t.stop());
    recorder.stop();
    await Promise.all([...streams.values()].map((s) => s.stop()));
    echo.flush();
    them.end(true);
    me.end(true);
    $('go').textContent = 'Подключить звук';
  };
  running = { stop };
  $('go').textContent = 'Остановить';
  shared.stream.getAudioTracks()[0]!.onended = () =>
    void stop().then(() => say('Вы прекратили доступ к звуку. Текст сохранён на экране.', true));
}

$('go').onclick = () => {
  if (!running) return void start();
  void running.stop().then(() => say('Остановлено.'));
};
$('forget').onclick = () => {
  localStorage.removeItem(KEY);
  keyInput.value = '';
  say('Ключ удалён из браузера.');
};
if (!('getDisplayMedia' in (navigator.mediaDevices ?? {})) || !/Chrome\//.test(navigator.userAgent))
  say('Откройте эту страницу в Chrome или Edge.', true);
