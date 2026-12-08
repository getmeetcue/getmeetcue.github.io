// How well speakers are told apart: npm run eval:speakers (macOS only: the voices come from `say`).
// The real voice model and the real logic; only speech recognition is simulated.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sherpa from 'sherpa-onnx-node';
import { expect, it } from 'vitest';
import { Diarizer } from '../../src/main/speakers/diarizer';
import type { VoiceEmbedder } from '../../src/main/speakers/embedder';
import type { SttWord } from '../../src/main/stt/provider';

const CACHE = join(tmpdir(), 'meetcue-voices');
mkdirSync(CACHE, { recursive: true });

/** Every opening goes with every ending, so that phrases hardly repeat. */
const TEXT = {
  en: [
    [
      'I think',
      'Well, honestly,',
      'As far as I can see,',
      'Right, so',
      'From our side',
      'To be fair,',
      'Just to be clear,',
      'If I understood you,',
      'Look,',
      'In my opinion',
      'Yes, but',
      'Last week we agreed that',
    ],
    [
      'the budget has to be approved by Friday.',
      'two sprints are not enough for that.',
      'the billing integration is the main risk.',
      'the customer was happy with the demo.',
      'nobody owns the migration yet.',
      'we should cut the scope, not move the date.',
      'security needs another review.',
      'we are short of one engineer for mobile.',
      'it works.',
      'the contract says something else, and legal will not like it.',
      'the numbers for March look wrong to me.',
      'we can start on Monday.',
    ],
  ],
  ru: [
    [
      'Мне кажется,',
      'Честно говоря,',
      'Насколько я вижу,',
      'Хорошо, значит',
      'С нашей стороны',
      'Если честно,',
      'Просто уточню:',
      'Если я правильно понял,',
      'Смотрите,',
      'По моему мнению,',
      'Да, но',
      'На прошлой неделе решили, что',
    ],
    [
      'бюджет нужно согласовать до пятницы.',
      'двух спринтов на это не хватит.',
      'главный риск в интеграции с биллингом.',
      'заказчику понравилась демонстрация.',
      'за миграцию пока никто не отвечает.',
      'лучше сократить объём, чем двигать срок.',
      'безопасность надо проверить ещё раз.',
      'нам не хватает одного мобильного разработчика.',
      'всё работает.',
      'в договоре написано другое, и юристам это не понравится.',
      'цифры за март выглядят странно.',
      'можем начать в понедельник.',
    ],
  ],
};
const EN = ['Daniel', 'Samantha', 'Rishi', 'Moira'];
// The only Cyrillic voices of macOS: Russian, Bulgarian and Ukrainian. All are women.
const RU = ['Milena', 'Daria', 'Lesya'];

function pcmOf(wav: string): Buffer {
  const b = readFileSync(wav);
  return Buffer.from(b.subarray(b.indexOf('data') + 8));
}
function speak(voice: string, text: string, index: string): Buffer {
  const file = join(CACHE, `${voice}-${index}.wav`);
  if (!existsSync(file))
    execFileSync('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
  return pcmOf(file);
}

const extractor = new sherpa.SpeakerEmbeddingExtractor({
  model: 'resources/models/voice.onnx',
  numThreads: 1,
  debug: false,
});
let embedMs = 0;
const embedder: VoiceEmbedder = {
  embed: async (pieces) => {
    const t0 = performance.now();
    const out = pieces.map((p) => {
      const samples = Float32Array.from(
        { length: p.length / 2 },
        (_, i) => p.readInt16LE(i * 2) / 32768,
      );
      const s = extractor.createStream();
      s.acceptWaveform({ sampleRate: 16000, samples });
      s.inputFinished();
      return extractor.compute(s, false);
    });
    embedMs += performance.now() - t0;
    return out;
  },
  close: () => undefined,
};

/** Repeatable random numbers. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

interface Turn {
  who: number;
  pcm: Buffer;
  words: number;
}
type Labels = 'right' | 'one' | 'noisy';

/** Feeds a conversation as it would come from a call, and compares who was found with who it was. */
async function run(
  turns: Turn[],
  labels: Labels,
  o: { joined?: boolean; overlapMs?: number } = {},
) {
  const rnd = random(7);
  const spans: { id: string; from: number; to: number }[] = [];
  const speakerOf = new Map<string, number>();
  const d = new Diarizer(embedder, {
    onChanges: (c) => c.forEach((s, id) => speakerOf.set(id, s)),
    onSplit: (id, at, words, newId) => {
      const span = spans.find((s) => s.id === id)!;
      spans.push({ id: newId, from: words[at]!.tMs, to: span.to });
      span.to = words[at]!.tMs;
    },
    onFailure: () => {
      throw new Error('failed');
    },
  });
  const settle = () => (d as unknown as { busy: Promise<void> }).busy;
  d.connected();
  const truth: { who: number; from: number; to: number }[] = [];
  let now = 0;
  for (let i = 0; i < turns.length; i += o.joined ? 2 : 1) {
    const group = turns.slice(i, i + (o.joined ? 2 : 1));
    const words: SttWord[] = [];
    let audio = Buffer.alloc(0);
    for (const t of group) {
      const overlap = Math.min((o.overlapMs ?? 0) * 32, audio.length);
      const from = audio.length - overlap;
      const mixed = Buffer.alloc(from + t.pcm.length);
      audio.copy(mixed);
      for (let k = 0; k + 1 < t.pcm.length; k += 2) {
        const sum = mixed.readInt16LE(from + k) + t.pcm.readInt16LE(k);
        mixed.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), from + k);
      }
      audio = mixed;
      const ms = t.pcm.length / 32;
      truth.push({ who: t.who, from: now + from / 32, to: now + from / 32 + ms });
      for (let w = 0; w < t.words; w++)
        words.push({
          text: 'w',
          tMs: now + from / 32 + (ms * w) / t.words,
          endMs: now + from / 32 + (ms * (w + 1)) / t.words,
        });
    }
    words.sort((a, b) => a.tMs - b.tMs);
    const silence = Buffer.alloc(32 * 400);
    d.audio(audio);
    d.audio(silence);
    const label =
      labels === 'one'
        ? 0
        : labels === 'noisy' && rnd() < 0.3
          ? Math.floor(rnd() * 5)
          : group[0]!.who;
    spans.push({ id: String(i), from: now, to: now + audio.length / 32 });
    d.phrase(String(i), words, label);
    now += (audio.length + silence.length) / 32;
    await settle();
  }
  // Time shared by each true and each found speaker, then the best pairing.
  const shared = new Map<string, number>();
  let all = 0;
  for (const t of truth)
    for (const s of spans) {
      const ms = Math.min(t.to, s.to) - Math.max(t.from, s.from);
      if (ms <= 0) continue;
      all += ms;
      const key = `${t.who}:${speakerOf.get(s.id)}`;
      shared.set(key, (shared.get(key) ?? 0) + ms);
    }
  const usedA = new Set<string>();
  const usedB = new Set<string>();
  let right = 0;
  for (const [key, ms] of [...shared].sort((a, b) => b[1] - a[1])) {
    const [a, b] = key.split(':') as [string, string];
    if (usedA.has(a) || usedB.has(b)) continue;
    usedA.add(a);
    usedB.add(b);
    right += ms;
  }
  return { accuracy: right / all, found: new Set(speakerOf.values()).size, minutes: now / 60_000 };
}

function conversation(lang: 'en' | 'ru', voices: string[], count: number): Turn[] {
  const rnd = random(count + voices.length);
  const turns: Turn[] = [];
  let who = 0;
  for (let i = 0; i < count; i++) {
    const pick = () => Math.floor(rnd() * 12);
    const [a, b] = [pick(), pick()];
    const text = `${TEXT[lang][0]![a]} ${TEXT[lang][1]![b]}`;
    const pcm = speak(voices[who]!, text, `${lang}-${a}-${b}`);
    turns.push({ who, pcm, words: text.split(' ').length });
    who = (who + 1 + Math.floor(rnd() * (voices.length - 1))) % voices.length;
  }
  return turns;
}

const report = (
  name: string,
  r: { accuracy: number; found: number; minutes: number },
  real: number,
) =>
  console.log(
    `${name.padEnd(52)} ${(r.accuracy * 100).toFixed(1).padStart(5)} %   speakers ${r.found}/${real}   ${r.minutes.toFixed(1)} min`,
  );

const WHAT: Record<Labels, string> = {
  right: 'Deepgram labels right',
  noisy: 'Deepgram labels 30 % wrong',
  one: 'Deepgram hears one speaker',
};

for (const [lang, voices] of [
  ['en', EN.slice(0, 2)],
  ['en', EN],
  ['ru', RU.slice(0, 2)],
  ['ru', RU],
] as const)
  for (const labels of ['right', 'noisy', 'one'] as const)
    it(`${lang} ${voices.length} ${labels}`, async () => {
      const r = await run(conversation(lang, [...voices], 40), labels);
      report(`${lang.toUpperCase()}, ${voices.length} speakers, ${WHAT[labels]}`, r, voices.length);
      expect(r.accuracy).toBeGreaterThan(0.8);
    });

it('two people in one phrase', async () => {
  const r = await run(conversation('en', EN, 40), 'one', { joined: true });
  report('EN, 4 speakers, two people in each phrase', r, 4);
});

it('interruptions', async () => {
  const r = await run(conversation('en', EN, 40), 'noisy', { joined: true, overlapMs: 1000 });
  report('EN, 4 speakers, talking over each other for 1 s', r, 4);
});

it('a long meeting', async () => {
  embedMs = 0;
  const r = await run(conversation('en', EN, 560), 'noisy');
  report('EN, 4 speakers, long, Deepgram labels 30 % wrong', r, 4);
  console.log(
    `  voice model: ${((embedMs / (r.minutes * 60_000)) * 100).toFixed(1)} % of one CPU core`,
  );
  expect(r.minutes).toBeGreaterThan(30);
  expect(r.accuracy).toBeGreaterThan(0.9);
});

// Recordings of real people, if given: VOICES=<folder with wav files "<speakers>-<name>.wav", 16 kHz mono>
const dir = process.env.VOICES;
for (const file of dir ? readdirSync(dir).filter((f) => /^\d-.*\.wav$/.test(f)) : [])
  it(file, async () => {
    const pcm = pcmOf(join(dir!, file));
    // Phrases are what lies between pauses.
    const turns: Turn[] = [];
    let from = -1;
    let quiet = 0;
    const step = 32 * 50;
    for (let at = 0; at + step <= pcm.length; at += step) {
      let sum = 0;
      for (let k = at; k < at + step; k += 2) sum += (pcm.readInt16LE(k) / 32768) ** 2;
      const loud = Math.sqrt(sum / (step / 2)) > 0.01;
      quiet = loud ? 0 : quiet + 1;
      if (loud && from < 0) from = at;
      if (from >= 0 && (quiet >= 6 || at + step * 2 > pcm.length)) {
        const part = Buffer.from(pcm.subarray(from, at));
        turns.push({ who: 0, pcm: part, words: Math.max(1, Math.round(part.length / 32 / 350)) });
        from = -1;
      }
    }
    const r = await run(turns, 'one');
    console.log(
      `real: ${file.padEnd(46)} speakers ${r.found}/${file[0]}   ${turns.length} phrases`,
    );
  });
