import { app, safeStorage } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SecretName, Settings } from '../../shared/types';
import { log } from '../logger';

interface FileShape {
  settings: Partial<Settings>;
  /** base64 of safeStorage-encrypted values */
  secrets: Partial<Record<SecretName, string>>;
}

const DEFAULTS: Settings = {
  language: 'en',
  context: '',
  micDeviceId: '',
  micLabel: '',
  listenMic: true,
  saveAudio: false,
  autoEndFarewell: true,
  autoEndSilence: true,
  silenceMinutes: 5,
  consentShown: false,
};

export class SettingsStore {
  private readonly path = join(app.getPath('userData'), 'settings.json');
  private data: FileShape = { settings: {}, secrets: {} };

  constructor() {
    try {
      this.data = { ...this.data, ...(JSON.parse(readFileSync(this.path, 'utf8')) as FileShape) };
    } catch {
      DEFAULTS.language = app.getLocale().startsWith('ru') ? 'ru' : 'en';
    }
  }

  get(): Settings {
    return { ...DEFAULTS, ...this.data.settings };
  }

  save(patch: Partial<Settings>): void {
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      if (patch[key] !== undefined) Object.assign(this.data.settings, { [key]: patch[key] });
    }
    this.write();
  }

  hasSecret(name: SecretName): boolean {
    return !!this.data.secrets[name];
  }

  getSecret(name: SecretName): string | null {
    const enc = this.data.secrets[name];
    if (!enc) return null;
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      log('secret_decrypt_failed', { name });
      return null;
    }
  }

  /** Returns false if the OS offers no encryption; the key is then not stored. */
  setSecret(name: SecretName, value: string): boolean {
    const v = value.trim();
    if (!v) {
      delete this.data.secrets[name];
    } else {
      if (!safeStorage.isEncryptionAvailable()) return false;
      this.data.secrets[name] = safeStorage.encryptString(v).toString('base64');
    }
    this.write();
    return true;
  }

  private write(): void {
    const tmp = this.path + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
