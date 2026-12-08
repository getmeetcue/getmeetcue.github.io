type Field = string | number | boolean | null | undefined;

/** For development only. Never pass conversation text or keys: codes, counts and states. */
export function log(event: string, fields: Record<string, Field> = {}): void {
  if (import.meta.env?.DEV && import.meta.env.MODE !== 'test') console.debug(event, fields);
}
