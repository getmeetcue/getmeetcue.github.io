import { CONFIG } from '../shared/config';
import type { SecretName, Settings } from '../shared/types';

const SETTINGS = 'meetcue.settings';
const KEYS = 'meetcue.keys';

const DEFAULTS: Settings = {
  language: 'en',
  context: '',
  micDeviceId: '',
  micLabel: '',
  listenMic: true,
  autoEndFarewell: true,
  autoEndSilence: true,
  silenceMinutes: 5,
  notify: false,
  rememberKeys: true,
  consentShown: false,
  soundHelpShown: false,
};

function read<T>(storage: Storage, key: string): Partial<T> {
  try {
    return JSON.parse(storage.getItem(key) ?? '{}') as Partial<T>;
  } catch {
    return {};
  }
}

function write(storage: Storage, key: string, value: object): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Blocked or full: what is in memory still works until the tab is closed.
  }
}

/** Settings and API keys. Nothing here ever leaves this browser by itself. */
export class SettingsStore {
  private settings: Partial<Settings>;
  private keys: Partial<Record<SecretName, string>>;

  constructor() {
    DEFAULTS.language = navigator.language.startsWith('ru') ? 'ru' : 'en';
    this.settings = read<Settings>(localStorage, SETTINGS);
    // A key that is not to be remembered lasts until the tab is closed.
    this.keys = { ...read(sessionStorage, KEYS), ...read(localStorage, KEYS) };
  }

  get(): Settings {
    return { ...DEFAULTS, ...this.settings };
  }

  save(patch: Partial<Settings>): void {
    const { minSilenceMinutes: min, maxSilenceMinutes: max } = CONFIG.autoEnd;
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[])
      if (patch[key] !== undefined) Object.assign(this.settings, { [key]: patch[key] });
    const n = Number(this.settings.silenceMinutes ?? DEFAULTS.silenceMinutes);
    this.settings.silenceMinutes = Math.max(min, Math.min(max, Math.round(n) || min));
    write(localStorage, SETTINGS, this.settings);
    if (patch.rememberKeys !== undefined) this.saveKeys();
  }

  getSecret(name: SecretName): string | null {
    return this.keys[name] || null;
  }

  setSecret(name: SecretName, value: string): void {
    const v = value.trim();
    if (v) this.keys[name] = v;
    else delete this.keys[name];
    this.saveKeys();
  }

  forgetKeys(): void {
    this.keys = {};
    this.saveKeys();
  }

  private saveKeys(): void {
    const [here, notHere] = this.get().rememberKeys
      ? [localStorage, sessionStorage]
      : [sessionStorage, localStorage];
    try {
      notHere.removeItem(KEYS);
    } catch {
      // see write()
    }
    write(here, KEYS, this.keys);
  }
}
