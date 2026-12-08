/**
 * Runs one job at a time and keeps at most one waiting: a newer job replaces the one that waits.
 * The running job is never interrupted (AC5).
 */
export class LatestQueue<T> {
  private running = false;
  private waiting: { job: T } | null = null;

  constructor(private readonly run: (job: T) => Promise<void>) {}

  push(job: T): void {
    if (this.running) {
      this.waiting = { job };
      return;
    }
    void this.loop(job);
  }

  clear(): void {
    this.waiting = null;
  }

  private async loop(first: T): Promise<void> {
    this.running = true;
    let next: { job: T } | null = { job: first };
    while (next) {
      try {
        await this.run(next.job);
      } catch {
        // the job reports its own errors; the queue must keep going
      }
      next = this.waiting;
      this.waiting = null;
    }
    this.running = false;
  }
}
