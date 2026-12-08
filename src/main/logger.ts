import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

let file: string | null = null;

export function initLogger(userData: string): void {
  const dir = join(userData, 'logs');
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'meetcue.log');
  try {
    if (statSync(file).size > 2_000_000) renameSync(file, file + '.old');
  } catch {
    // no log yet
  }
}

type Field = string | number | boolean | null | undefined;

/** Never pass conversation text or keys here: only codes, counts and states. */
export function log(event: string, fields: Record<string, Field> = {}): void {
  if (!file) return;
  try {
    appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), event, ...fields }) + '\n');
  } catch {
    // logging must never break the app
  }
}
