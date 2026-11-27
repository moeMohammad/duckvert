import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { fakeWorkers, settle } from '../../../tests/helpers/fake-worker.ts';
import type { RunMessage, WorkerResult } from '../../converters/types.ts';
import { createWorkerPool, IDLE_MS, READY_TIMEOUT_MS } from './worker-pool.ts';

const msg = (jobId: string): RunMessage => ({
  type: 'run',
  jobId,
  converterId: 'x',
  request: {
    op: 'convert',
    inputs: [{ path: '/a.png', format: 'png' }],
    to: 'jpg',
    options: {},
    stagingDir: '/s',
    baseName: 'a',
  },
  engines: { ffmpeg: '/f', ffprobe: '/p' },
});

function collector() {
  const results: WorkerResult[] = [];
  return {
    results,
    callbacks: {
      onProgress: () => {},
      onLog: () => {},
      onResult: (r: WorkerResult) => results.push(r),
    },
  };
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
afterEach(() => mock.timers.reset());

test('U-WRK-01 a worker starts on demand and gets run only after ready', async () => {
  const { fork, workers } = fakeWorkers('never-ready');
  const pool = createWorkerPool({ fork, killTree: () => {} });
  assert.equal(workers.length, 0);
  pool.run('light', msg('j1'), collector().callbacks);
  assert.equal(workers.length, 1);
  await settle();
  assert.deepEqual(workers[0]?.received, []);
  workers[0]?.send({ type: 'ready' });
  assert.equal((workers[0]?.received[0] as { type: string } | undefined)?.type, 'run');
});

test('U-WRK-02 an idle worker is reused for the next job in the lane', async () => {
  const { fork, workers } = fakeWorkers('succeed');
  const pool = createWorkerPool({ fork, killTree: () => {} });
  const c = collector();
  pool.run('light', msg('j1'), c.callbacks);
  await settle();
  pool.run('light', msg('j2'), c.callbacks);
  await settle();
  assert.equal(workers.length, 1);
  assert.equal(c.results.length, 2);
  pool.run('heavy', msg('j3'), c.callbacks);
  await settle();
  assert.equal(workers.length, 2);
});

test('U-WRK-03 an idle worker exits after 60 s; a job at 59 s keeps it', async () => {
  const { fork, workers } = fakeWorkers('succeed');
  const pool = createWorkerPool({ fork, killTree: () => {} });
  pool.run('light', msg('j1'), collector().callbacks);
  await settle();
  mock.timers.tick(IDLE_MS - 1000);
  pool.run('light', msg('j2'), collector().callbacks);
  await settle();
  assert.equal(workers.length, 1);
  assert.equal(workers[0]?.killed, false);
  mock.timers.tick(IDLE_MS);
  assert.equal(workers[0]?.killed, true);
  assert.equal(pool.size(), 0);
});

test('U-WRK-04 a worker that never sends ready within 10 s is killed and the job fails', async () => {
  const { fork, workers } = fakeWorkers('never-ready');
  const pool = createWorkerPool({ fork, killTree: () => {} });
  const c = collector();
  pool.run('light', msg('j1'), c.callbacks);
  mock.timers.tick(READY_TIMEOUT_MS);
  assert.equal(workers[0]?.killed, true);
  assert.deepEqual(c.results, [
    { ok: false, error: { code: 'internal', message: 'The conversion process did not start.' } },
  ]);
});

test('U-WRK-05 malformed worker messages are ignored and logged', async () => {
  const warnings: string[] = [];
  const { fork, workers } = fakeWorkers('hang');
  const pool = createWorkerPool({
    fork,
    killTree: () => {},
    log: { warn: (m) => warnings.push(m) },
  });
  const c = collector();
  pool.run('light', msg('j1'), c.callbacks);
  await settle();
  for (const bad of [
    null,
    5,
    'x',
    { type: 'result' },
    { type: 'progress', jobId: 1 },
    { type: 'spawned', jobId: 'j1', pid: -1 },
    { type: 'nope' },
  ]) {
    assert.doesNotThrow(() => workers[0]?.send(bad as Record<string, unknown>));
  }
  assert.equal(c.results.length, 0);
  assert.equal(warnings.length, 7);
});

test('U-WRK-06 host-call printToPdf is forwarded and answered with the same callId', async () => {
  const printed: string[][] = [];
  const { fork, workers } = fakeWorkers('hang');
  const pool = createWorkerPool({
    fork,
    killTree: () => {},
    host: {
      printToPdf: async (html, _out, _page, folders) => void printed.push([html, ...folders]),
    },
  });
  pool.run('light', msg('j1'), collector().callbacks);
  await settle();
  const w = workers[0];
  const page = { pageSize: 'A4', landscape: false, marginMm: 20, printBackground: true };
  w?.send({
    type: 'host-call',
    callId: 7,
    method: 'printToPdf',
    args: ['/s/a.html', '/s/a.pdf', page],
  });
  w?.send({ type: 'host-call', callId: 8, method: 'readSecrets', args: [] });
  w?.send({
    type: 'host-call',
    callId: 9,
    method: 'printToPdf',
    args: ['/s/a.html', '/elsewhere/a.pdf', page],
  });
  await settle();
  assert.deepEqual(printed, [[resolve('/s/a.html'), resolve('/s'), resolve('/')]]);
  const replies = w?.received.filter((m) => (m as { type: string }).type === 'host-result');
  assert.deepEqual(replies, [
    { type: 'host-result', callId: 8, ok: false, error: 'Unknown host method readSecrets' },
    {
      type: 'host-result',
      callId: 9,
      ok: false,
      error: 'The PDF must be written in the staging folder.',
    },
    { type: 'host-result', callId: 7, ok: true },
  ]);
});
