import { extract, ExtractError } from './extract';

addEventListener('message', (e: MessageEvent<{ ext: string; data: Uint8Array }>) => {
  const { ext, data } = e.data;
  try {
    postMessage({ ok: true, value: extract(ext, data) });
  } catch (error) {
    postMessage({ ok: false, error: error instanceof ExtractError ? error.code : 'unreadable' });
  }
});
