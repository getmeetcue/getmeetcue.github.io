import { describe, expect, it } from 'vitest';
import { LatestQueue } from '../../src/main/ai/queue';

function setup() {
  const started: string[] = [];
  const release: Record<string, (fail?: boolean) => void> = {};
  const q = new LatestQueue<string>((job) => {
    started.push(job);
    return new Promise((res, rej) => (release[job] = (f) => (f ? rej(new Error()) : res())));
  });
  const tick = () => new Promise((r) => setTimeout(r));
  return { q, started, release, tick };
}

describe('LatestQueue', () => {
  it('does not interrupt the running job and keeps only the newest waiting one', async () => {
    const { q, started, release, tick } = setup();
    ['a', 'b', 'c', 'd'].forEach((j) => q.push(j));
    expect(started).toEqual(['a']);
    release.a!();
    await tick();
    expect(started).toEqual(['a', 'd']);
    release.d!();
    await tick();
    expect(started).toEqual(['a', 'd']);
  });

  it('continues after a failure and accepts jobs when idle again', async () => {
    const { q, started, release, tick } = setup();
    q.push('a');
    q.push('b');
    release.a!(true);
    await tick();
    expect(started).toEqual(['a', 'b']);
    release.b!();
    await tick();
    q.push('c');
    expect(started).toEqual(['a', 'b', 'c']);
  });

  it('clear drops the waiting job', async () => {
    const { q, started, release, tick } = setup();
    q.push('a');
    q.push('b');
    q.clear();
    release.a!();
    await tick();
    expect(started).toEqual(['a']);
  });
});
