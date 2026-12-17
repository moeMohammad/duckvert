// settings.json in the user-data folder. Loaded field by field (a bad field falls back to its
// default); a file that is not valid JSON is kept as settings.json.bad and defaults are used.
// Saves go through a temporary file and a rename, one at a time, so the last save wins.
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import type { OptionValue } from '../shared/options.ts';
import {
  applySettingsPatch,
  defaultSettings,
  type Settings,
  sanitizeSettings,
  withLastOptions,
} from '../shared/settings.ts';

export interface SettingsFs {
  readFile(path: string, enc: 'utf8'): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, opts: { force: boolean }): Promise<void>;
  mkdir(path: string, opts: { recursive: boolean }): Promise<unknown>;
}

export interface SettingsStore {
  get(): Settings;
  set(patch: unknown): Promise<{ ok: true; value: Settings } | { ok: false; error: string }>;
  rememberOptions(key: string, values: Record<string, OptionValue>): Promise<void>;
  /** Resolves when every queued save has finished. */
  flush(): Promise<void>;
  /**
   * At quit: if a save has not finished, write the current settings synchronously, so the
   * process cannot exit before they reach the disk. Does nothing when everything is saved.
   */
  saveNowIfPending(): void;
}

export async function openSettingsStore(options: {
  dir: string;
  fs?: SettingsFs;
  onChange?: (settings: Settings) => void;
  log?: { warn(message: string, data?: unknown): void };
}): Promise<SettingsStore> {
  const fs: SettingsFs = options.fs ?? (fsp as unknown as SettingsFs);
  const file = join(options.dir, 'settings.json');
  let current = defaultSettings();
  try {
    const text = await fs.readFile(file, 'utf8');
    try {
      current = sanitizeSettings(JSON.parse(text));
    } catch {
      options.log?.warn('settings.json is not valid JSON; kept as settings.json.bad');
      await fs.rename(file, `${file}.bad`).catch(() => {});
    }
  } catch {
    // Missing file: defaults.
  }

  let chain: Promise<void> = Promise.resolve();
  let pending = 0;
  const save = (value: Settings) => {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    pending++;
    chain = chain.then(async () => {
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        await fs.mkdir(options.dir, { recursive: true });
        await fs.writeFile(tmp, text);
        await fs.rename(tmp, file);
      } catch (err) {
        options.log?.warn('could not save settings', err);
        await fs.rm(tmp, { force: true }).catch(() => {});
      } finally {
        pending--;
      }
    });
    return chain;
  };

  return {
    get: () => current,
    async set(patch) {
      const r = applySettingsPatch(current, patch);
      if (!r.ok) return r;
      current = r.value;
      options.onChange?.(current);
      await save(current);
      return { ok: true, value: current };
    },
    async rememberOptions(key, values) {
      current = withLastOptions(current, key, values);
      options.onChange?.(current);
      await save(current);
    },
    flush: () => chain,
    saveNowIfPending() {
      if (pending === 0) return;
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        mkdirSync(options.dir, { recursive: true });
        writeFileSync(tmp, `${JSON.stringify(current, null, 2)}\n`);
        renameSync(tmp, file);
      } catch (err) {
        options.log?.warn('could not save settings at quit', err);
        rmSync(tmp, { force: true });
      }
    },
  };
}
