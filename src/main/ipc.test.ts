import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invalidVariants, VALID_REQUESTS } from '../../tests/helpers/ipc-samples.ts';
import { INVOKE_CHANNELS, type InvokeChannel } from '../shared/ipc.ts';
import { ConvertError } from '../shared/jobs.ts';
import { createHandlers, type HandlerDeps } from './handlers.ts';
import { createDispatcher, type Handlers, registerIpc } from './ipc.ts';

const quietLog = { warn: () => {}, error: () => {} };

function fakeDeps(): HandlerDeps {
  return { jobs: { list: () => [] } };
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
