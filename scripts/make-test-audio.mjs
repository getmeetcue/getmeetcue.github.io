// Makes the recordings in test-audio/ from the voices of macOS. Needs ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = new URL('../test-audio/', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'meetcue-audio-'));

/** [voice, seconds of silence after it, text] */
const CALLS = {
  'interview-ru': [
    ['Milena', 2, 'Здравствуйте! Рада познакомиться. Как настроение, как добрались?'],
    ['Milena', 10, 'Начнём. Расскажите, пожалуйста, немного о себе и о вашем опыте.'],
    [
      'Milena',
      3,
      'Хорошо, понятно. У нас команда из восьми человек, работаем двухнедельными спринтами.',
    ],
    ['Milena', 12, 'Расскажите о ситуации, когда сроки проекта срывались. Что вы сделали?'],
    ['Milena', 12, 'А чем ретроспектива отличается от ревью спринта?'],
    ['Milena', 12, 'Как вы приоритизируете задачи, если у заказчика всё срочно?'],
    ['Milena', 12, 'Какие у вас ожидания по зарплате?'],
    ['Milena', 12, 'У вас есть вопросы к нам?'],
    ['Milena', 1, 'Спасибо вам за время. Мы вернёмся с ответом на следующей неделе.'],
    ['Milena', 45, 'Хорошего дня, до свидания!'],
  ],
  'meeting-en': [
    [
      'Daniel',
      0.6,
      'Good morning everyone. Let us start with the release plan, and then we look at the budget.',
    ],
    [
      'Samantha',
      0.6,
      'The mobile application is almost ready. We are waiting for the security review to finish.',
    ],
    [
      'Rishi',
      0.6,
      'The review will take another week, because we found two problems with the SSO integration.',
    ],
    [
      'Daniel',
      9,
      'That is a risk for the deadline. Could you tell us if your team can deliver by Friday?',
    ],
    [
      'Moira',
      0.6,
      'From the customer side, they care about the reports much more than about the mobile application.',
    ],
    ['Samantha', 0.6, 'Then I would rather cut the scope than move the date again.'],
    [
      'Rishi',
      9,
      'I agree with that. What do you think about moving the mobile part to the next release?',
    ],
    ['Daniel', 0.6, 'Good. Let us wrap up this point, we still have the budget to discuss.'],
    ['Daniel', 0.6, 'Moira, thank you, we do not need you for the next part, you can drop off.'],
    ['Moira', 20, 'Thanks everyone, talk soon, bye!'],
    [
      'Daniel',
      0.6,
      'So, the budget. We have already spent eighty percent of it, and the RTO requirement will cost extra.',
    ],
    ['Samantha', 9, 'Can you prepare a new estimate, and when can we see it?'],
    ['Rishi', 0.6, 'I will send you the numbers for the infrastructure this afternoon.'],
    ['Daniel', 0.6, 'Perfect, that is all for today. Thank you for your time, everyone.'],
    ['Samantha', 0.5, 'Thank you, have a great day!'],
    ['Rishi', 45, 'Bye everyone, see you next week!'],
  ],
};

mkdirSync(OUT, { recursive: true });
for (const [name, lines] of Object.entries(CALLS)) {
  const parts = [Buffer.alloc(32_000 * 3)];
  lines.forEach(([voice, pause, text], i) => {
    const file = join(dir, `${name}-${i}.wav`);
    execFileSync('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
    const wav = readFileSync(file);
    parts.push(wav.subarray(wav.indexOf('data') + 8), Buffer.alloc(Math.round(pause * 16_000) * 2));
  });
  const raw = join(dir, `${name}.raw`);
  writeFileSync(raw, Buffer.concat(parts));
  execFileSync('ffmpeg', [
    ...['-loglevel', 'error', '-y', '-f', 's16le', '-ar', '16000', '-ac', '1', '-i', raw],
    ...['-b:a', '64k', join(OUT, `${name}.mp3`)],
  ]);
}
