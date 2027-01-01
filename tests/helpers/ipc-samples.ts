// One valid request per IPC channel. U-VAL and U-IPC derive their invalid variants from these.
import type { InvokeChannel, IpcRequest } from '../../src/shared/ipc.ts';

const ABS = process.platform === 'win32' ? 'C:\\data\\photo.png' : '/data/photo.png';
const DIR = process.platform === 'win32' ? 'C:\\data' : '/data';

export const VALID_REQUESTS: { [C in InvokeChannel]: IpcRequest<C> } = {
  'files:inspect': { paths: [ABS] },
  'files:pick': { multiple: true, category: 'image' },
  'dialog:pickFolder': undefined,
  'pdf:preview': { path: ABS, page: 1 },
  'jobs:enqueue': {
    specs: [
      {
        op: 'convert',
        inputs: [{ path: ABS, format: 'png' }],
        to: 'jpg',
        options: { quality: 80 },
        outputDir: null,
      },
    ],
  },
  'jobs:cancel': { ids: ['j1'] },
  'jobs:retry': { ids: ['j1'] },
  'jobs:clearFinished': { ids: ['j1'] },
  'jobs:list': undefined,
  'settings:get': undefined,
  'settings:set': { theme: 'dark' },
  'shell:showInFolder': { path: ABS },
  'shell:openPath': { path: DIR },
  'engines:status': undefined,
  'engines:libreoffice:install': undefined,
  'engines:libreoffice:cancelInstall': undefined,
  'engines:libreoffice:decline': undefined,
  'engines:libreoffice:remove': undefined,
  'engines:libreoffice:setPath': { path: ABS },
  'engines:libreoffice:choose': undefined,
  'engines:libreoffice:openDownloadPage': undefined,
  'integration:status': undefined,
  'integration:set': { enabled: false },
  'intake:ready': undefined,
  'app:about': undefined,
  'update:status': undefined,
  'update:check': undefined,
  'update:install': undefined,
  'update:openPage': undefined,
};

/** Payloads that every guard must reject for its channel. */
export function invalidVariants(valid: unknown): unknown[] {
  const base: unknown[] = [null, 42, 'text', [], true];
  if (valid === undefined) return [...base, {}, { extra: 1 }];
  const variants: unknown[] = [undefined, ...base];
  if (typeof valid === 'object' && valid !== null && !Array.isArray(valid)) {
    const obj = valid as Record<string, unknown>;
    const keys = Object.keys(obj);
    // settings:set accepts any subset, so only shape-level variants apply to it.
    if (keys.length === 1 && keys[0] === 'theme') return variants;
    variants.push({ ...obj, unexpected: 1 });
    for (const key of keys) {
      const missing = { ...obj };
      delete missing[key];
      if (key !== 'category') variants.push(missing);
      variants.push({ ...obj, [key]: Symbol.for('wrong') });
      variants.push({ ...obj, [key]: { nested: true } });
    }
  }
  return variants;
}
