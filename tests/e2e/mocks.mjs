// Local stand-ins for Deepgram and the Claude API.
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const listen = (server) =>
  new Promise((r) =>
    server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)),
  );

export async function mockDeepgram() {
  const state = {
    sockets: new Set(),
    bytes: 0,
    peak: 0,
    urls: [],
    me: [],
    them: [],
    keepAlives: 0,
  };
  const server = createServer((req, res) => {
    res.statusCode = req.headers.authorization === 'Token good-key' ? 200 : 401;
    res.end('{}');
  });
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => (offered.has('token') ? 'token' : false),
  });
  server.on('upgrade', (req, socket, head) => {
    const offered = (req.headers['sec-websocket-protocol'] ?? '').replace(/\s/g, '');
    if (offered !== 'token,good-key' || state.refuse) {
      socket.end(`HTTP/1.1 ${state.refuse ? 503 : 401} x\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      state.urls.push(req.url);
      ws.source = req.url.includes('diarize_model=') ? 'them' : 'me';
      ws.bytes = 0;
      state.sockets.add(ws);
      ws.on('close', () => state.sockets.delete(ws));
      ws.on('message', (data, binary) => {
        if (!binary) {
          const type = JSON.parse(String(data)).type;
          if (type === 'CloseStream') ws.close();
          if (type === 'KeepAlive') state.keepAlives++;
          return;
        }
        ws.bytes += data.length;
        if (ws.source === 'me') {
          state.me.push(data);
          return;
        }
        state.them.push(data);
        state.bytes += data.length;
        for (let i = 0; i + 1 < data.length; i += 2)
          state.peak = Math.max(state.peak, Math.abs(data.readInt16LE(i)));
      });
    });
  });
  const send = (source, transcript, is_final, speech_final = false, speaker = 0) => {
    for (const ws of state.sockets) {
      if (ws.source !== source) continue;
      const start = ws.bytes / 32000;
      const words = transcript.split(' ').map((word, i) => ({
        word,
        punctuated_word: word,
        start: start + i / 10,
        end: start + i / 10 + 0.1,
        ...(is_final && source === 'them' ? { speaker } : {}),
      }));
      const alternatives = [{ transcript, words }];
      ws.send(
        JSON.stringify({
          type: 'Results',
          start,
          is_final,
          speech_final,
          channel: { alternatives },
        }),
      );
    }
  };
  const url = await listen(server);
  return {
    url,
    state,
    meInterim: (t) => send('me', t, false),
    meFinal: (t) => send('me', t, true, true),
    interim: (t) => send('them', t, false),
    final: (t, speaker) => send('them', t, true, true, speaker),
    /** A final phrase with given word times. */
    words: (transcript, words, speaker) => {
      const alternatives = [{ transcript, words: words.map((w) => ({ ...w, speaker })) }];
      const m = {
        type: 'Results',
        start: 0,
        is_final: true,
        speech_final: true,
        channel: { alternatives },
      };
      for (const ws of state.sockets) if (ws.source === 'them') ws.send(JSON.stringify(m));
    },
    drop: () => state.sockets.forEach((s) => s.terminate()),
    close: () => server.close(),
  };
}

export async function mockClaude() {
  const requests = [];
  // delay: between the parts of a streamed answer, ms.
  const state = { keys: new Set(), delay: 20 };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      // It is called from a page of another site.
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', '*');
      if (req.headers.authorization) state.keys.add(req.headers.authorization);
      if (req.method === 'OPTIONS') return res.end();
      const body = raw.toString();
      const json = body ? JSON.parse(body) : {};
      requests.push(json);
      const message = (text) => ({
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: json.model,
        content: text ? [{ type: 'text', text }] : [],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      if (!json.stream) {
        res.setHeader('content-type', 'application/json');
        const props = json.output_config?.format?.schema?.properties;
        const reply = props?.title
          ? {
              title: 'Обсуждение сроков релиза',
              bullets: ['Обсудили опыт', 'Обсудили сроки'],
              action_items: ['Прислать план до пятницы'],
            }
          : props?.meeting_ended
            ? {
                meeting_ended: !/drop off|подождите, забыл сказать\.$/.test(
                  json.messages[0].content.split('\n').at(-2),
                ),
                confidence: 0.95,
              }
            : props?.needs_response
              ? {
                  needs_response: /пятниц/.test(json.messages[0].content.split('Last phrase')[1]),
                  question_summary: '',
                }
              : null;
        if (/Condense this file/.test(body))
          return res.end(JSON.stringify(message('DIGEST of it')));
        return res.end(JSON.stringify(message(reply ? JSON.stringify(reply) : '')));
      }
      const last = json.messages.at(-1).content;
      const prompt = typeof last === 'string' ? last : last.at(-1).text;
      const text = prompt.includes('TASK: EXPLAIN')
        ? '**SLA** и **RTO** — это про доступность сервиса.\n- **RTO**: за сколько его поднимут после сбоя.'
        : prompt.includes('TASK: REPLY')
          ? 'TYPE: scenario\nTITLE: Бюджет и риски\n## CLARIFY\n- Какие риски для вас **главные**?\n- Бюджет уже утверждён?\n## ANSWER\nSTART: Уложимся в **текущий бюджет**, если зафиксируем объём.\n- риски по срокам\n- резерв на интеграции'
          : prompt.includes('TASK: ANSWER')
            ? 'Скажите, что **уточните сроки** у команды.'
            : /погод/.test(prompt.split('TASK: SUGGEST')[1])
              ? 'SKIP'
              : 'TYPE: behavioral\nTITLE: Опыт с Salesforce\n## CLARIFY\n- Вам интереснее **настройка** или отчёты?\n- Рассказать на примере из банка?\n## ANSWER\nSTART: Да, я **три года** работал аналитиком по Salesforce.\n- миграция CRM в банке\n- требования и процессы\n- запуск пилота\nEXAMPLE: [вставь свой пример: отчёты и аналитика]';
      res.setHeader('content-type', 'text/event-stream');
      const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
      ev({ type: 'message_start', message: { ...message(''), stop_reason: null } });
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      for (const part of text.match(/[\s\S]{1,12}/g)) {
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } });
        await new Promise((r) => setTimeout(r, state.delay ?? 20));
      }
      ev({ type: 'content_block_stop', index: 0 });
      ev({
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 9 },
      });
      ev({ type: 'message_stop' });
      res.end();
    });
  });
  const url = await listen(server);
  return { url, requests, state, close: () => server.close() };
}
