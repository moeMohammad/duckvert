// Settings schema, defaults and field-by-field checking. Shared so the renderer and main agree.
import type { OptionValue } from './options.ts';
import { isAbsolutePath, isPlainObject } from './validate.ts';

export type Theme = 'system' | 'light' | 'dark';
export type ConflictRule = 'rename' | 'overwrite' | 'skip';
export type OutputSetting = { mode: 'beside-source' } | { mode: 'folder'; folder: string };

export interface Settings {
  theme: Theme;
  output: OutputSetting;
  onConflict: ConflictRule;
  concurrency: { light: 'auto' | number; heavy: 1 | 2 };
  notifyOnFinish: boolean;
  libreoffice: { customPath: string | null; timeoutSeconds: number };
  integration: { contextMenu: boolean };
  /** Look for a new version on GitHub at start-up and every few hours. */
  updates: { autoCheck: boolean };
  /** key: `${op}:${from}>${to}` */
  lastOptions: Record<string, Record<string, OptionValue>>;
}

export const LIGHT_MIN = 1;
export const LIGHT_MAX = 16;
export const TIMEOUT_MIN = 10;
export const TIMEOUT_MAX = 3600;
export const LAST_OPTIONS_CAP = 200;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  output: { mode: 'beside-source' },
  onConflict: 'rename',
  concurrency: { light: 'auto', heavy: 1 },
  notifyOnFinish: true,
  libreoffice: { customPath: null, timeoutSeconds: 300 },
  integration: { contextMenu: true },
  updates: { autoCheck: true },
  lastOptions: {},
};

export function defaultSettings(): Settings {
  return structuredClone(DEFAULT_SETTINGS);
}

export function routeKey(op: string, from: string, to: string): string {
  return `${op}:${from}>${to}`;
}

/** Light lane limit for 'auto': half the cores, between 1 and 4. */
export function lightLimit(setting: 'auto' | number, cores: number): number {
  if (setting === 'auto') return Math.min(4, Math.max(1, Math.floor(cores / 2)));
  return setting;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

type FieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

const fields = {
  theme(v: unknown): FieldResult<Theme> {
    return v === 'system' || v === 'light' || v === 'dark'
      ? { ok: true, value: v }
      : { ok: false, error: 'theme must be system, light or dark' };
  },
  output(v: unknown): FieldResult<OutputSetting> {
    if (!isPlainObject(v)) return { ok: false, error: 'output must be an object' };
    if (v.mode === 'beside-source') return { ok: true, value: { mode: 'beside-source' } };
    if (v.mode === 'folder') {
      if (typeof v.folder !== 'string' || !isAbsolutePath(v.folder) || v.folder.includes('\0')) {
        return { ok: false, error: 'output folder is missing or not absolute' };
      }
      return { ok: true, value: { mode: 'folder', folder: v.folder } };
    }
    return { ok: false, error: 'output.mode must be beside-source or folder' };
  },
  onConflict(v: unknown): FieldResult<ConflictRule> {
    return v === 'rename' || v === 'overwrite' || v === 'skip'
      ? { ok: true, value: v }
      : { ok: false, error: 'onConflict must be rename, overwrite or skip' };
  },
  concurrency(v: unknown): FieldResult<Settings['concurrency']> {
    if (!isPlainObject(v)) return { ok: false, error: 'concurrency must be an object' };
    let light: 'auto' | number;
    if (v.light === 'auto') light = 'auto';
    else if (typeof v.light === 'number' && Number.isFinite(v.light))
      light = clamp(v.light, LIGHT_MIN, LIGHT_MAX);
    else return { ok: false, error: 'concurrency.light must be auto or a number' };
    if (typeof v.heavy !== 'number' || !Number.isFinite(v.heavy)) {
      return { ok: false, error: 'concurrency.heavy must be a number' };
    }
    const heavy = clamp(v.heavy, 1, 2) as 1 | 2;
    return { ok: true, value: { light, heavy } };
  },
  notifyOnFinish(v: unknown): FieldResult<boolean> {
    return typeof v === 'boolean'
      ? { ok: true, value: v }
      : { ok: false, error: 'notifyOnFinish must be true or false' };
  },
  libreoffice(v: unknown): FieldResult<Settings['libreoffice']> {
    if (!isPlainObject(v)) return { ok: false, error: 'libreoffice must be an object' };
    const p = v.customPath;
    if (p !== null && (typeof p !== 'string' || !isAbsolutePath(p) || p.includes('\0'))) {
      return { ok: false, error: 'libreoffice.customPath must be an absolute path or null' };
    }
    if (typeof v.timeoutSeconds !== 'number' || !Number.isFinite(v.timeoutSeconds)) {
      return { ok: false, error: 'libreoffice.timeoutSeconds must be a number' };
    }
    return {
      ok: true,
      value: { customPath: p, timeoutSeconds: clamp(v.timeoutSeconds, TIMEOUT_MIN, TIMEOUT_MAX) },
    };
  },
  integration(v: unknown): FieldResult<Settings['integration']> {
    if (!isPlainObject(v) || typeof v.contextMenu !== 'boolean') {
      return { ok: false, error: 'integration.contextMenu must be true or false' };
    }
    return { ok: true, value: { contextMenu: v.contextMenu } };
  },
  updates(v: unknown): FieldResult<Settings['updates']> {
    if (!isPlainObject(v) || typeof v.autoCheck !== 'boolean') {
      return { ok: false, error: 'updates.autoCheck must be true or false' };
    }
    return { ok: true, value: { autoCheck: v.autoCheck } };
  },
  lastOptions(v: unknown): FieldResult<Settings['lastOptions']> {
    if (!isPlainObject(v)) return { ok: false, error: 'lastOptions must be an object' };
    const out: Settings['lastOptions'] = {};
    const keys = Object.keys(v).filter((k) =>
      /^[a-z]+:[a-z0-9]+(?:\+[a-z0-9]+)*>[a-z0-9]+$/.test(k),
    );
    for (const key of keys.slice(-LAST_OPTIONS_CAP)) {
      const opts = v[key];
      if (!isPlainObject(opts)) continue;
      const clean: Record<string, OptionValue> = {};
      for (const [k, x] of Object.entries(opts)) {
        if (
          /^[A-Za-z][A-Za-z0-9]*$/.test(k) &&
          (x === null || ['string', 'number', 'boolean'].includes(typeof x))
        ) {
          clean[k] = x as OptionValue;
        }
      }
      out[key] = clean;
    }
    return { ok: true, value: out };
  },
} as const;

type Key = keyof Settings;
const KEYS = Object.keys(fields) as Key[];

/** Read a stored settings object: invalid or missing fields fall back to defaults, unknown fields are dropped. */
export function sanitizeSettings(raw: unknown): Settings {
  const out = defaultSettings();
  if (!isPlainObject(raw)) return out;
  for (const key of KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const r = fields[key](raw[key]);
    if (r.ok) (out as unknown as Record<string, unknown>)[key] = r.value;
  }
  return out;
}

/** Apply a partial update from the renderer. Any invalid field rejects the whole update. */
export function applySettingsPatch(
  current: Settings,
  patch: unknown,
): { ok: true; value: Settings } | { ok: false; error: string } {
  if (!isPlainObject(patch)) return { ok: false, error: 'settings must be an object' };
  const next = structuredClone(current) as unknown as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (!(KEYS as string[]).includes(key)) return { ok: false, error: `unknown setting "${key}"` };
    const r = fields[key as Key](patch[key]);
    if (!r.ok) return { ok: false, error: r.error };
    next[key] = r.value;
  }
  return { ok: true, value: next as unknown as Settings };
}

/** Record the options last used for a route, keeping the most recent LAST_OPTIONS_CAP routes. */
export function withLastOptions(
  settings: Settings,
  key: string,
  values: Record<string, OptionValue>,
): Settings {
  const entries = Object.entries(settings.lastOptions).filter(([k]) => k !== key);
  entries.push([key, { ...values }]);
  return { ...settings, lastOptions: Object.fromEntries(entries.slice(-LAST_OPTIONS_CAP)) };
}
