import {
  type Blobs,
  type Persistence,
  SessionStore,
  type StoredAttachment,
} from '../../src/core/storage/sessions';

/** Keeps files for as long as a test lasts, and nothing else. */
export class MemoryPersistence implements Persistence {
  readonly files = new Map<string, Blobs>();
  load = async () => ({ sessions: [], attachments: [] as StoredAttachment[] });
  saveSession = () => undefined;
  deleteSession = () => undefined;
  saveAttachment = () => undefined;
  deleteAttachment = (id: string) => void this.files.delete(id);
  putBlobs = async (id: string, blobs: Blobs) => void this.files.set(id, blobs);
  getBlobs = async (id: string) => this.files.get(id) ?? null;
}

export const newStore = () => new SessionStore(new MemoryPersistence());
