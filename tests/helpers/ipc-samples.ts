// One valid request per IPC channel. U-VAL and U-IPC derive their invalid variants from these.
import type { InvokeChannel, IpcRequest } from '../../src/shared/ipc.ts';

export const VALID_REQUESTS: { [C in InvokeChannel]: IpcRequest<C> } = {
  'jobs:list': undefined,
};

/** Payloads that every guard must reject for its channel. */
export function invalidVariants(valid: unknown): unknown[] {
  const base: unknown[] = [null, 42, 'text', [], true];
  if (valid === undefined) return [...base, {}, { extra: 1 }];
  const variants: unknown[] = [undefined, ...base];
  if (typeof valid === 'object' && valid !== null && !Array.isArray(valid)) {
    const obj = valid as Record<string, unknown>;
    variants.push({ ...obj, unexpected: 1 });
    for (const key of Object.keys(obj)) {
      const missing = { ...obj };
      delete missing[key];
      variants.push(missing);
      variants.push({ ...obj, [key]: Symbol.for('wrong') });
      variants.push({ ...obj, [key]: { nested: true } });
    }
  }
  return variants;
}
