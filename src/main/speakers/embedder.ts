import { type UtilityProcess, utilityProcess } from 'electron';

/** Turns pieces of PCM16 16 kHz speech into vectors: the closer two are, the more alike the voices. */
export interface VoiceEmbedder {
  /** Rejects once the embedder is of no use any more. */
  embed(pieces: Buffer[]): Promise<Float32Array[]>;
  close(): void;
  /** Called if it dies by itself. */
  onDeath?: () => void;
}

const TIMEOUT_MS = 20_000;

interface Job {
  resolve(v: Float32Array[]): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

export class UtilityEmbedder implements VoiceEmbedder {
  onDeath?: () => void;
  private readonly child: UtilityProcess;
  private readonly jobs = new Map<number, Job>();
  private next = 0;
  private dead = false;

  constructor(script: string, model: string) {
    this.child = utilityProcess.fork(script, [model], { serviceName: 'MeetCue voices' });
    this.child.on('message', (m: { id: number; vectors: Float32Array[] }) => {
      const job = this.jobs.get(m.id);
      this.jobs.delete(m.id);
      clearTimeout(job?.timer);
      job?.resolve(m.vectors);
    });
    this.child.on('exit', () => {
      this.fail();
      this.onDeath?.();
    });
  }

  embed(pieces: Buffer[]): Promise<Float32Array[]> {
    if (this.dead) return Promise.reject(new Error('voices: not running'));
    return new Promise((resolve, reject) => {
      const id = this.next++;
      // Hung. Killing it counts as its death.
      const timer = setTimeout(() => this.child.kill(), TIMEOUT_MS);
      this.jobs.set(id, { resolve, reject, timer });
      this.child.postMessage({ id, pieces });
    });
  }

  close(): void {
    this.onDeath = undefined;
    this.child.kill();
    this.fail();
  }

  private fail(): void {
    this.dead = true;
    for (const j of this.jobs.values()) {
      clearTimeout(j.timer);
      j.reject(new Error('voices: stopped'));
    }
    this.jobs.clear();
  }
}
