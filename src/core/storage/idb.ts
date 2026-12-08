import type { Blobs, Persistence, SessionRecord, StoredAttachment } from './sessions';

const STORES = ['sessions', 'attachments', 'blobs'] as const;
type Store = (typeof STORES)[number];

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage'));
  });

function open(name: string): Promise<IDBDatabase> {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => {
    for (const s of STORES) r.result.createObjectStore(s, s === 'blobs' ? {} : { keyPath: 'id' });
  };
  return done(r);
}

/** How long changes are gathered before they are written. This much can be lost in a crash. */
const DELAY_MS = 500;

/** Keeps everything in this browser's IndexedDB. */
export class IdbPersistence implements Persistence {
  private readonly dirty = new Map<string, SessionRecord>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: Promise<void> = Promise.resolve();

  private constructor(
    private readonly db: IDBDatabase,
    private readonly onError: () => void,
  ) {}

  static async open(onError: () => void, name = 'meetcue'): Promise<IdbPersistence> {
    return new IdbPersistence(await open(name), onError);
  }

  async load() {
    const tx = this.db.transaction(['sessions', 'attachments']);
    const [sessions, attachments] = await Promise.all([
      done(tx.objectStore('sessions').getAll()) as Promise<SessionRecord[]>,
      done(tx.objectStore('attachments').getAll()) as Promise<StoredAttachment[]>,
    ]);
    return { sessions, attachments };
  }

  saveSession(s: SessionRecord): void {
    this.dirty.set(s.id, s);
    this.timer ??= setTimeout(() => void this.flush(), DELAY_MS);
  }

  /** At once: these change rarely. */
  saveAttachment(a: StoredAttachment): void {
    this.write(['attachments'], (tx) => tx.objectStore('attachments').put(a));
  }

  deleteSession(id: string): void {
    this.dirty.delete(id);
    this.write(['sessions'], (tx) => tx.objectStore('sessions').delete(id));
  }

  deleteAttachment(id: string): void {
    this.write(['attachments', 'blobs'], (tx) => {
      tx.objectStore('attachments').delete(id);
      tx.objectStore('blobs').delete(id);
    });
  }

  putBlobs(id: string, blobs: Blobs): Promise<void> {
    return this.transact(['blobs'], (tx) => tx.objectStore('blobs').put(blobs, id));
  }

  async getBlobs(id: string): Promise<Blobs | null> {
    const r = this.db.transaction('blobs').objectStore('blobs').get(id) as IDBRequest<
      Blobs | undefined
    >;
    return (await done(r)) ?? null;
  }

  /** Writes what has been gathered. Call when the page may be about to go away. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.dirty.size) {
      this.write(['sessions'], (tx) => {
        for (const s of this.dirty.values()) tx.objectStore('sessions').put(s);
      });
      this.dirty.clear();
    }
    return this.last;
  }

  private write(stores: Store[], run: (tx: IDBTransaction) => void): void {
    this.last = this.transact(stores, run).catch(() => this.onError());
  }

  private transact(stores: Store[], run: (tx: IDBTransaction) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(stores, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('storage'));
      run(tx);
      // Without waiting for the page, which may be going away.
      tx.commit();
    });
  }
}
