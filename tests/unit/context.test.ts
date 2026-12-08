import { describe, expect, it } from 'vitest';
import { buildTranscript, EMPTY_SUMMARY, toSummarize } from '../../src/core/ai/context';
import type { Utterance } from '../../src/shared/types';

const MIN = 60_000;
const u = (min: number, text = `at${min}`): Utterance => ({
  id: String(min),
  source: 'them',
  speaker: null,
  tMs: min * MIN,
  text,
});

describe('context', () => {
  const all = [0, 3, 6, 9, 12, 15].map((m) => u(m));

  it('has nothing to summarize in the first ten minutes', () => {
    expect(toSummarize(all.slice(0, 3), EMPTY_SUMMARY, 8 * MIN)).toEqual([]);
  });

  it('summarizes only what is older than ten minutes and not covered yet', () => {
    expect(toSummarize(all, EMPTY_SUMMARY, 16 * MIN).map((x) => x.id)).toEqual(['0', '3']);
    expect(toSummarize(all, { text: 's', covered: 2 }, 20 * MIN).map((x) => x.id)).toEqual([
      '6',
      '9',
    ]);
  });

  it('includes the summary and every utterance after it, without a gap', () => {
    const t = buildTranscript(all, { text: 'SUMMARY', covered: 2 });
    expect(t).toContain('SUMMARY');
    expect(t).not.toContain('at3');
    for (const m of [6, 9, 12, 15]) expect(t).toContain(`at${m}`);
    expect(t.indexOf('at6')).toBeLessThan(t.indexOf('at15'));
  });

  it('keeps old lines verbatim while the summary is late', () => {
    expect(buildTranscript(all, EMPTY_SUMMARY)).toContain('at0');
  });

  it('drops the oldest lines beyond the hard cap', () => {
    const big = [u(0, 'OLDEST ' + 'x'.repeat(40_000)), u(1, 'NEWEST ' + 'y'.repeat(40_000))];
    const t = buildTranscript(big, EMPTY_SUMMARY);
    expect(t).toContain('NEWEST');
    expect(t).not.toContain('OLDEST');
  });
});
