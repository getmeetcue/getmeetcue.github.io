import { parentPort, workerData } from 'node:worker_threads';
import { extract, ExtractError } from './extract';

const { ext, data } = workerData as { ext: string; data: Uint8Array };
try {
  parentPort!.postMessage({ ok: true, value: extract(ext, data) });
} catch (e) {
  parentPort!.postMessage({ ok: false, error: e instanceof ExtractError ? e.code : 'unreadable' });
}
