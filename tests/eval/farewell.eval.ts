// How well the end of a meeting is told: npm run eval:farewell
//
// Asks the real fast model. With ANTHROPIC_API_KEY (from .env or the environment), through the very code of the app; without it,
// through Claude Code (`claude -p`) if that is signed in. RUNS=3 asks about each fragment three times.
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { AiClient } from '../../src/core/ai/client';
import { formatLines } from '../../src/core/ai/context';
import { ENDED_SYSTEM } from '../../src/core/ai/prompts';
import { AutoEnd } from '../../src/core/session/autoEnd';
import { CONFIG } from '../../src/shared/config';
import type { Utterance } from '../../src/shared/types';
import { type Case, CASES, type Group } from './farewellCases';

const RUNS = Number(process.env.RUNS ?? 1);
const PARALLEL = 4;
const MODEL = CONFIG.models.fast;
try {
  // Does not override what is set already.
  process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
} catch {
  // no such file
}
const key = process.env.ANTHROPIC_API_KEY?.trim();

type Verdict = { ended: boolean; confidence: number };

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: { meeting_ended: { type: 'boolean' }, confidence: { type: 'number' } },
  required: ['meeting_ended', 'confidence'],
  additionalProperties: false,
});
const ms: number[] = [];

async function viaClaudeCode(transcript: string): Promise<Verdict> {
  const call = promisify(execFile)(
    'claude',
    [
      ...['-p', `<transcript>\n${transcript}\n</transcript>`],
      ...['--model', MODEL, '--effort', 'low', '--system-prompt', ENDED_SYSTEM],
      ...['--json-schema', SCHEMA, '--output-format', 'json'],
      ...['--tools', '', '--strict-mcp-config', '--setting-sources', ''],
      ...['--disable-slash-commands', '--no-session-persistence'],
    ],
    // Away from the project, so that nothing about it gets into the request.
    { cwd: tmpdir(), timeout: 120_000, env: { ...process.env, MAX_THINKING_TOKENS: '0' } },
  );
  // It would wait for more input otherwise.
  call.child.stdin?.end();
  const { stdout } = await call.catch((e: { stdout?: string }) => {
    // With an error it exits with a code, and says what it was on stdout.
    if (!e.stdout) throw e;
    return { stdout: e.stdout };
  });
  const r = JSON.parse(stdout) as {
    is_error: boolean;
    result?: string;
    structured_output?: { meeting_ended: boolean; confidence: number };
    modelUsage?: Record<string, unknown>;
  };
  if (r.is_error || !r.structured_output)
    throw new Error(`Claude Code: ${r.result ?? 'no answer'}`);
  const models = Object.keys(r.modelUsage ?? {});
  if (!models.some((m) => m.startsWith(MODEL))) throw new Error(`answered by ${models.join()}`);
  return { ended: r.structured_output.meeting_ended, confidence: r.structured_output.confidence };
}

const viaApi = key ? new AiClient(key) : null;

async function ask(transcript: string): Promise<Verdict> {
  const t0 = performance.now();
  for (let attempt = 1; ; attempt++)
    try {
      const v = await (viaApi ? viaApi.meetingEnded(transcript) : viaClaudeCode(transcript));
      ms.push(performance.now() - t0);
      return v;
    } catch (e) {
      // A failure here is one of the network or the limits, and says nothing about the answer.
      if (attempt === 3) throw e;
    }
}

function utterances(c: Case): Utterance[] {
  let t = 25 * 60_000;
  return c.lines.map(([who, text], i) => {
    const u: Utterance = {
      id: String(i),
      source: who === 'me' ? 'me' : 'them',
      speaker: who === 'me' ? null : Number(who) - 1,
      tMs: t,
      text,
    };
    t += 1500 + text.length * 60;
    return u;
  });
}

/** Whether the app would come to the point of asking the model at all. */
async function getsAsked(c: Case): Promise<boolean> {
  vi.useFakeTimers();
  let asked = false;
  const a = new AutoEnd(
    { farewell: true, silenceMs: null },
    {
      isOver: async () => {
        asked = true;
        return { ended: false, confidence: 1 };
      },
      onCountdown: () => undefined,
      onCancel: () => undefined,
      onEnd: () => undefined,
    },
  );
  a.setOnline(true);
  for (const [, text] of c.lines) {
    a.heard(text, true);
    await vi.advanceTimersByTimeAsync(1500);
  }
  await vi.advanceTimersByTimeAsync(30_000);
  a.stop();
  vi.useRealTimers();
  return asked;
}

const NAMES: Record<Group, string> = {
  ended: 'Meeting really over',
  oneLeaves: 'One person leaves',
  topic: 'Only a topic is closed',
  byeThenMore: 'Goodbye, then more',
  pause: 'Break, quote, rejoining',
};

it(`farewells, by ${MODEL}`, async () => {
  const asked = new Map<Case, boolean>();
  for (const c of CASES) asked.set(c, await getsAsked(c));

  console.log('\nThe word filter passes on to the model:');
  for (const group of Object.keys(NAMES) as Group[]) {
    const of = CASES.filter((c) => c.group === group);
    const passed = of.filter((c) => asked.get(c)).length;
    console.log(`${NAMES[group].padEnd(26)} ${passed}/${of.length}`);
  }
  for (const c of CASES)
    if (c.group === 'ended' && !asked.get(c))
      console.log(`- misses an ending: ${c.lines.map((l) => l.join(': ')).join(' / ')}`);

  // One call first: without access there is no point in a hundred.
  await ask('[25:00] THEM: Hello').catch((e: Error) => {
    throw new Error(
      `No access to ${MODEL}. Put ANTHROPIC_API_KEY into .env, or run: claude auth login\n${e.message}`,
    );
  });
  ms.length = 0;

  const jobs = CASES.flatMap((c) => Array.from({ length: RUNS }, () => c));
  const results: { c: Case; v: Verdict }[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let c = jobs[next++]; c; c = jobs[next++])
        results.push({ c, v: await ask(formatLines(utterances(c))) });
    }),
  );
  const says = (v: Verdict) => v.ended && v.confidence >= CONFIG.autoEnd.confidence;
  const ends = ({ c, v }: (typeof results)[number]) => says(v) && asked.get(c)!;
  const shown = (
    part: typeof results,
    group: Group,
    test: (r: (typeof results)[number]) => boolean,
  ) => {
    const good = part.filter((r) => test(r) === (group === 'ended')).length;
    return `${good}/${part.length}`.padStart(8);
  };
  console.log(
    `\n${MODEL} via ${viaApi ? 'the API' : 'Claude Code'}, ${CASES.length} fragments x ${RUNS}, threshold ${CONFIG.autoEnd.confidence}`,
  );
  console.log(
    `${'correct'.padEnd(26)}${'model RU'.padStart(9)}${'EN'.padStart(8)}${'tuned'.padStart(8)}${'holdout'.padStart(8)}${'in app'.padStart(8)}`,
  );
  for (const group of Object.keys(NAMES) as Group[]) {
    const of = results.filter((r) => r.c.group === group);
    const cells = [
      of.filter((r) => r.c.lang === 'ru'),
      of.filter((r) => r.c.lang === 'en'),
      of.filter((r) => !r.c.holdout),
      of.filter((r) => r.c.holdout),
    ].map((part) => shown(part, group, (r) => says(r.v)));
    console.log(`${NAMES[group].padEnd(26)} ${cells.join('')}${shown(of, group, ends)}`);
  }
  console.log('\nModel mistakes:');
  for (const c of CASES) {
    const bad = results.filter((r) => r.c === c && says(r.v) !== (c.group === 'ended'));
    if (!bad.length) continue;
    const got = bad.map((r) => `${r.v.ended ? 'over' : 'not over'} ${r.v.confidence}`).join(', ');
    const note = `${asked.get(c) ? '' : ', never asked in the app'}${process.env.SHOW_HOLDOUT || !c.holdout ? '' : ', holdout'}`;
    const text =
      c.holdout && !process.env.SHOW_HOLDOUT
        ? '(hidden)'
        : c.lines.map((l) => l.join(': ')).join(' / ');
    console.log(`- ${NAMES[c.group]} ${c.lang} [${got}]${note}: ${text}`);
  }
  const of = (group: Group) => results.filter((r) => r.c.group === group);
  const conf = (rs: typeof results) => rs.map((r) => (r.v.ended ? r.v.confidence : 0)).sort();
  console.log(`\nlowest confidence when over: ${conf(of('ended')).slice(0, 5).join(' ')}`);
  const other = results.filter((r) => r.c.group !== 'ended');
  console.log(`highest when not: ${conf(other).slice(-5).join(' ')}`);
  ms.sort((a, b) => a - b);
  console.log(`time per answer: median ${Math.round(ms[ms.length >> 1]!)} ms\n`);

  // Ending a meeting by mistake is what must not happen.
  expect(of('oneLeaves').filter((r) => says(r.v))).toHaveLength(0);
  expect(of('topic').filter((r) => says(r.v))).toHaveLength(0);
});
