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

export function integer(min: number, max: number): Guard<number> {
  return (value, path = 'value') =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? pass(value)
      : fail(`${path} must be an integer from ${min} to ${max}`);
}

export function finiteNumber(): Guard<number> {
  return (value, path = 'value') =>
    typeof value === 'number' && Number.isFinite(value)
      ? pass(value)
      : fail(`${path} must be a number`);
}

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
export function object<S extends Shape, O extends keyof S = never>(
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

/** Request guard for every invoke channel. Typed so a channel without a guard does not compile. */
export const REQUEST_GUARDS: { [C in InvokeChannel]: Guard<IpcRequest<C>> } = {
  'jobs:list': noPayload,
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
