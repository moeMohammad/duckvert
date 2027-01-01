import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invalidVariants, VALID_REQUESTS } from '../../tests/helpers/ipc-samples.ts';
import { INVOKE_CHANNELS, type InvokeChannel } from '../shared/ipc.ts';
import { ConvertError } from '../shared/jobs.ts';
import { defaultSettings } from '../shared/settings.ts';
import { initialUpdateStatus } from '../shared/update.ts';
import { createHandlers, createReceivedPaths, type HandlerDeps } from './handlers.ts';
import { createDispatcher, type Handlers, IpcRefusal, registerIpc } from './ipc.ts';

const quietLog = { warn: () => {}, error: () => {} };

function fakeDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    queue: {
      enqueue: async () => ({ ids: [], rejected: [] }),
      cancel: () => {},
      retry: async () => [],
      clearFinished: () => {},
      list: () => [],
      knownPaths: () => new Set<string>(),
    },
    inspect: async (paths) => ({
      files: paths.map((p) => ({ path: p, name: p, bytes: 1, format: 'png', category: 'image' })),
      truncated: false,
    }),
    dialogs: { pickFiles: async () => [], pickFolder: async () => null },
    previews: { get: async () => null },
    settings: {
      get: () => defaultSettings(),
      set: async () => ({ ok: true, value: defaultSettings() }),
    },
    shell: {
      showInFolder: () => {},
      openPath: async () => '',
      openLibreOfficeDownloadPage: async () => {},
    },
    engines: {
      status: async () => ({
        ffmpeg: { version: null },
        libreoffice: {
          state: 'missing',
          path: null,
          version: null,
          source: null,
          privateInstalled: false,
          download: null,
        },
      }),
      install: () => {},
      cancelInstall: () => {},
      decline: () => {},
      remove: async () => {
        throw new Error('unused');
      },
      setPath: async () => {
        throw new IpcRefusal('not-found', 'That file does not exist.');
      },
      pickProgram: async () => null,
    },
    integration: {
      status: async () => ({ supported: true, enabled: true, detail: '' }),
      set: async (enabled) => ({ supported: true, enabled, detail: '' }),
    },
    intake: { ready: () => {} },
    about: async () => ({ version: '0', electron: '', chrome: '', ffmpeg: null, licences: null }),
    updates: {
      status: () => initialUpdateStatus('0.1.0'),
      check: async () => initialUpdateStatus('0.1.0'),
      install: async () => {},
      openPage: async () => {},
    },
    received: createReceivedPaths(),
    ...overrides,
  };
}

function spyHandlers(): { handlers: Handlers; calls: string[] } {
  const calls: string[] = [];
  const real = createHandlers(fakeDeps());
  const handlers = {} as Record<string, (req: unknown) => unknown>;
  for (const channel of Object.keys(real)) {
    handlers[channel] = () => {
      calls.push(channel);
      return undefined;
    };
  }
  return { handlers: handlers as unknown as Handlers, calls };
}

test('U-IPC-01 every channel has a handler and every handler has a channel', () => {
  const handlers = createHandlers(fakeDeps());
  assert.deepEqual(Object.keys(handlers).sort(), [...INVOKE_CHANNELS].sort());
  const registered: string[] = [];
  registerIpc(
    { handle: (channel: string) => registered.push(channel) },
    async () => ({ ok: true, value: 1 }),
    () => true,
  );
  assert.deepEqual(registered.sort(), [...INVOKE_CHANNELS].sort());
});

test('U-IPC-02 an invalid payload never reaches the handler', async () => {
  const { handlers, calls } = spyHandlers();
  const dispatch = createDispatcher(handlers, quietLog);
  for (const channel of INVOKE_CHANNELS) {
    for (const bad of invalidVariants(VALID_REQUESTS[channel as InvokeChannel])) {
      const r = await dispatch(channel, bad, true);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.error.code, 'invalid-payload');
    }
  }
  assert.deepEqual(calls, []);
  for (const channel of INVOKE_CHANNELS) {
    const r = await dispatch(channel, VALID_REQUESTS[channel], true);
    assert.ok(r.ok);
  }
  assert.equal(calls.length, INVOKE_CHANNELS.length);
});

test('U-IPC-06 a throwing handler returns a structured error and is logged', async () => {
  const errors: string[] = [];
  const handlers = createHandlers(fakeDeps());
  handlers['jobs:list'] = () => {
    throw new Error('kaboom');
  };
  const dispatch = createDispatcher(handlers, { warn: () => {}, error: (m) => errors.push(m) });
  const r = await dispatch('jobs:list', undefined, true);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.code, 'internal');
    assert.ok(!r.error.message.includes('kaboom'));
  }
  assert.equal(errors.length, 1);
  handlers['jobs:list'] = () => {
    throw new ConvertError('permission-denied', 'No access');
  };
  const r2 = await createDispatcher(handlers, quietLog)('jobs:list', undefined, true);
  assert.deepEqual(r2, { ok: false, error: { code: 'permission-denied', message: 'No access' } });
});

test('U-IPC-07 requests from a frame other than the main frame are refused', async () => {
  const { handlers, calls } = spyHandlers();
  const dispatch = createDispatcher(handlers, quietLog);
  const r = await dispatch('jobs:list', undefined, false);
  assert.deepEqual(r, { ok: false, error: { code: 'forbidden', message: 'Request refused.' } });
  assert.deepEqual(calls, []);
  const unknown = await dispatch('fs:readEverything', undefined, true);
  assert.equal(unknown.ok, false);
});

test('U-IPC-03 shell and preview requests refuse paths that are not known inputs or outputs', async () => {
  const opened: string[] = [];
  const previewed: string[] = [];
  const handlers = createHandlers(
    fakeDeps({
      shell: {
        showInFolder: (p) => opened.push(p),
        openPath: async (p) => {
          opened.push(p);
          return '';
        },
        openLibreOfficeDownloadPage: async () => {},
      },
      previews: {
        get: async (p) => {
          previewed.push(p);
          return null;
        },
      },
    }),
  );
  const dispatch = createDispatcher(handlers, quietLog);
  const secret = process.platform === 'win32' ? 'C:\\Windows\\system.ini' : '/etc/passwd';
  const r = await dispatch('shell:openPath', { path: secret }, true);
  assert.deepEqual(r.ok ? null : r.error.code, 'forbidden');
  const given = process.platform === 'win32' ? 'C:\\data\\photo.png' : '/data/photo.png';
  await dispatch('files:inspect', { paths: [given] }, true);
  assert.ok((await dispatch('shell:showInFolder', { path: given }, true)).ok);
  assert.deepEqual(opened, [given]);
  const refused = await dispatch('pdf:preview', { path: secret, page: 1 }, true);
  assert.deepEqual(refused.ok ? null : refused.error.code, 'forbidden');
  assert.ok((await dispatch('pdf:preview', { path: given, page: 1 }, true)).ok);
  assert.deepEqual(previewed, [given]);
});

test('U-IPC-05 settings:set refuses invalid settings with the reason', async () => {
  const handlers = createHandlers(
    fakeDeps({
      settings: { get: defaultSettings, set: async () => ({ ok: false, error: 'bad theme' }) },
    }),
  );
  const r = await createDispatcher(handlers, quietLog)('settings:set', { theme: 'dark' }, true);
  assert.deepEqual(r, { ok: false, error: { code: 'invalid-settings', message: 'bad theme' } });
});

test('U-IPC-04 engines:libreoffice:setPath refuses a path that is not an existing file', async (t) => {
  const { createLibreOfficeManager } = await import('./engines/libreoffice/manager.ts');
  const { tempDir } = await import('../../tests/helpers/temp.ts');
  const { join } = await import('node:path');
  const dir = await tempDir(t);
  const saved: (string | null)[] = [];
  const manager = createLibreOfficeManager({
    locator: { locate: async () => null, clear: () => {} },
    installer: null,
    pinned: null,
    profileDir: join(dir, 'p'),
    emit: () => {},
    ffmpeg: { version: async () => null },
    settings: { setCustomPath: async (p) => void saved.push(p) },
    probe: async () => '26.8.3.1',
    onInstalled: () => {},
    onDeclined: () => {},
    officeBusy: () => false,
  });
  const handlers = createHandlers(
    fakeDeps({ engines: { ...fakeDeps().engines, setPath: (p) => manager.setPath(p) } }),
  );
  const dispatch = createDispatcher(handlers, quietLog);
  for (const path of [join(dir, 'missing-soffice'), dir]) {
    const r = await dispatch('engines:libreoffice:setPath', { path }, true);
    assert.equal(r.ok, false, path);
    if (!r.ok) assert.equal(r.error.code, 'not-found');
  }
  assert.deepEqual(saved, [], 'nothing was saved');
});
