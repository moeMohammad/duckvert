// Hand-written payload guards. Every guard returns a result and never throws, and builds a
// fresh object from known keys only, so a payload cannot smuggle `__proto__` into main.
import type { InvokeChannel, IpcRequest } from './ipc.ts';

export type Check<T> = { ok: true; value: T } | { ok: false; error: string };
export type Guard<T> = (value: unknown, path?: string) => Check<T>;

export const MAX_PATH_LENGTH = 32_767;
export const MAX_PATHS = 5_000;
export const MAX_SPECS = 5_000;

const pass = <T>(value: T): Check<T> => ({ ok: true, value });
const fail = (error: string): Check<never> => ({ ok: false, error });

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export const noPayload: Guard<undefined> = (value, path = 'payload') =>
  value === undefined ? pass(undefined) : fail(`${path} must be empty`);

export const string: Guard<string> = (value, path = 'value') =>
  typeof value === 'string' ? pass(value) : fail(`${path} must be a string`);

export const boolean: Guard<boolean> = (value, path = 'value') =>
  typeof value === 'boolean' ? pass(value) : fail(`${path} must be a boolean`);

export function oneOf<const T extends readonly (string | number | boolean | null)[]>(
  choices: T,
): Guard<T[number]> {
  return (value, path = 'value') =>
    choices.includes(value as T[number])
      ? pass(value as T[number])
      : fail(`${path} must be one of ${choices.join(', ')}`);
}

/** Absolute on POSIX (`/x`), Windows (`C:\x`, `C:/x`) or a UNC share (`\\server\share`). */
export function isAbsolutePath(value: string): boolean {
  return (
    value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)
  );
}

export const absolutePath: Guard<string> = (value, path = 'path') => {
  if (typeof value !== 'string') return fail(`${path} must be a string`);
  if (value.length === 0) return fail(`${path} must not be empty`);
  if (value.length > MAX_PATH_LENGTH) return fail(`${path} is too long`);
  if (value.includes('\0')) return fail(`${path} must not contain a NUL character`);
  if (!isAbsolutePath(value)) return fail(`${path} must be absolute`);
  return pass(value);
};

export function nullable<T>(guard: Guard<T>): Guard<T | null> {
  return (value, path) => (value === null ? pass(null) : guard(value, path));
}

export function arrayOf<T>(guard: Guard<T>, max: number, min = 0): Guard<T[]> {
  return (value, path = 'value') => {
    if (!Array.isArray(value)) return fail(`${path} must be a list`);
    if (value.length > max) return fail(`${path} has more than ${max} items`);
    if (value.length < min) return fail(`${path} needs at least ${min} items`);
    const out: T[] = [];
    for (let i = 0; i < value.length; i++) {
      const r = guard(value[i], `${path}[${i}]`);
      if (!r.ok) return r;
      out.push(r.value);
    }
    return pass(out);
  };
}

type Shape = Record<string, Guard<unknown>>;
type FromShape<S extends Shape, O extends keyof S = never> = {
  [K in Exclude<keyof S, O>]: S[K] extends Guard<infer T> ? T : never;
} & { [K in O]?: S[K] extends Guard<infer T> ? T : never };

/** Exact object: every required key present, no unknown keys. */
export function object<S extends Shape>(shape: S): Guard<FromShape<S>>;
export function object<S extends Shape, O extends keyof S>(
  shape: S,
  optional: readonly O[],
): Guard<FromShape<S, O>>;
export function object<S extends Shape, O extends keyof S>(
  shape: S,
  optional: readonly O[] = [],
): Guard<FromShape<S, O>> {
  return (value, path = 'payload') => {
    try {
      return checkObject(value, path);
    } catch {
      return fail(`${path} could not be read`);
    }
  };
  function checkObject(value: unknown, path: string): Check<FromShape<S, O>> {
    if (!isPlainObject(value)) return fail(`${path} must be an object`);
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key)) return fail(`${path} has an unknown field "${key}"`);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(shape)) {
      const guard = shape[key];
      if (!guard) continue;
      if (!Object.hasOwn(value, key)) {
        if ((optional as readonly string[]).includes(key)) continue;
        return fail(`${path}.${key} is missing`);
      }
      const r = guard(value[key], `${path}.${key}`);
      if (!r.ok) return r;
      out[key] = r.value;
    }
    return pass(out as FromShape<S, O>);
  }
}

const CATEGORIES = ['image', 'video', 'audio', 'document', 'pdf', 'markup', 'data'] as const;
const OPS = ['convert', 'compress', 'merge', 'split'] as const;
/** Above any list a person builds: "Cancel all" names every unfinished job on its screen. */
const MAX_IDS = 100_000;
/** Merge lists a file once per run of its pages: two long scans merged page by page need many. */
const MAX_INPUTS = 20_000;
const MAX_PAGES_TEXT = 100_000;

const id: Guard<string> = (value, path = 'id') =>
  typeof value === 'string' && value.length > 0 && value.length <= 100 && /^[\w-]+$/.test(value)
    ? pass(value)
    : fail(`${path} must be a job id`);

const formatId: Guard<string> = (value, path = 'format') =>
  typeof value === 'string' && /^[a-z0-9]{1,10}$/.test(value)
    ? pass(value)
    : fail(`${path} must be a format id`);

const pageList: Guard<string> = (value, path = 'pages') =>
  typeof value === 'string' && value.length <= MAX_PAGES_TEXT && /^[\d\s,-]+$/.test(value)
    ? pass(value)
    : fail(`${path} must be a list of pages`);

const pageNumber: Guard<number> = (value, path = 'page') =>
  Number.isSafeInteger(value) && (value as number) >= 1
    ? pass(value as number)
    : fail(`${path} must be a page number`);

const jobInput = object({ path: absolutePath, format: formatId, pages: pageList }, ['pages']);

/** Option values: a flat object of strings, numbers, booleans and nulls. Checked in depth later. */
export const optionValues: Guard<Record<string, string | number | boolean | null>> = (
  value,
  path = 'options',
) => {
  try {
    if (!isPlainObject(value)) return fail(`${path} must be an object`);
    const keys = Object.keys(value);
    if (keys.length > 100) return fail(`${path} has too many fields`);
    const out: Record<string, string | number | boolean | null> = {};
    for (const key of keys) {
      if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(key))
        return fail(`${path} has an invalid field name`);
      const v = value[key];
      if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
        return fail(`${path}.${key} has an invalid value`);
      }
      if (typeof v === 'string' && v.length > 10_000) return fail(`${path}.${key} is too long`);
      out[key] = v;
    }
    return pass(out);
  } catch {
    return fail(`${path} could not be read`);
  }
};

export const jobSpec = object({
  op: oneOf(OPS),
  inputs: arrayOf(jobInput, MAX_INPUTS, 1),
  to: formatId,
  options: optionValues,
  outputDir: nullable(absolutePath),
});

/** Settings patches are checked field by field by the settings code; here only the outer shape. */
const settingsPatch: Guard<Record<string, unknown>> = (value, path = 'settings') => {
  try {
    if (!isPlainObject(value)) return fail(`${path} must be an object`);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype')
        return fail(`${path} has a forbidden key`);
      out[key] = value[key];
    }
    return pass(out);
  } catch {
    return fail(`${path} could not be read`);
  }
};

/** Request guard for every invoke channel. Typed so a channel without a guard does not compile. */
export const REQUEST_GUARDS: { [C in InvokeChannel]: Guard<IpcRequest<C>> } = {
  'files:inspect': object({ paths: arrayOf(absolutePath, MAX_PATHS, 1) }),
  'files:pick': object({ multiple: boolean, category: oneOf(CATEGORIES) }, ['category']),
  'dialog:pickFolder': noPayload,
  'pdf:preview': object({ path: absolutePath, page: pageNumber }),
  'jobs:enqueue': object({ specs: arrayOf(jobSpec, MAX_SPECS, 1) }),
  'jobs:cancel': object({ ids: arrayOf(id, MAX_IDS) }),
  'jobs:retry': object({ ids: arrayOf(id, MAX_IDS) }),
  'jobs:clearFinished': object({ ids: arrayOf(id, MAX_IDS) }),
  'jobs:list': noPayload,
  'settings:get': noPayload,
  'settings:set': settingsPatch as Guard<IpcRequest<'settings:set'>>,
  'shell:showInFolder': object({ path: absolutePath }),
  'shell:openPath': object({ path: absolutePath }),
  'engines:status': noPayload,
  'engines:libreoffice:install': noPayload,
  'engines:libreoffice:cancelInstall': noPayload,
  'engines:libreoffice:decline': noPayload,
  'engines:libreoffice:remove': noPayload,
  'engines:libreoffice:setPath': object({ path: nullable(absolutePath) }),
  'engines:libreoffice:choose': noPayload,
  'engines:libreoffice:openDownloadPage': noPayload,
  'integration:status': noPayload,
  'integration:set': object({ enabled: boolean }),
  'intake:ready': noPayload,
  'app:about': noPayload,
  'update:status': noPayload,
  'update:check': noPayload,
  'update:install': noPayload,
  'update:openPage': noPayload,
};

export function validateRequest<C extends InvokeChannel>(
  channel: C,
  payload: unknown,
): Check<IpcRequest<C>> {
  try {
    const guard = REQUEST_GUARDS[channel] as Guard<IpcRequest<C>> | undefined;
    if (!guard) return fail(`unknown channel ${channel}`);
    return guard(payload);
  } catch {
    return fail('payload could not be checked');
  }
}
