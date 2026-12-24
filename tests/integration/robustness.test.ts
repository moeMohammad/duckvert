import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { killTree } from '../../src/converters/lib/spawn.ts';
import type { ConverterDescriptor } from '../../src/converters/types.ts';
import { inspectPaths } from '../../src/main/inspect.ts';
import { createQueue } from '../../src/main/queue/queue.ts';
import { createWorkerPool } from '../../src/main/queue/worker-pool.ts';
import { createRegistry } from '../../src/main/registry.ts';
import type { JobEvent, JobSpec } from '../../src/shared/jobs.ts';
import { defaultSettings } from '../../src/shared/settings.ts';
import { fakeWorkers, settle } from '../helpers/fake-worker.ts';
import { fixture } from '../helpers/fixtures.ts';
import { nodeWorkerFork } from '../helpers/node-worker.ts';
import { processAlive } from '../helpers/process.ts';
import { tempDir } from '../helpers/temp.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

const LITE: ConverterDescriptor[] = [
  {
    id: 'lite',
    lane: 'light',
    routes: [{ op: 'convert', from: ['a'], to: ['b'], arity: 'one-to-one' }],
    options: () => [],
  },
];

function fakeQueue(behaviour: Parameters<typeof fakeWorkers>[0], light: number) {
  const settings = defaultSettings();
  settings.concurrency.light = light;
  const events: JobEvent[] = [];
  const { fork } = fakeWorkers(behaviour);
  let n = 0;
  const queue = createQueue({
    registry: createRegistry(LITE),
    pool: createWorkerPool({ fork, killTree: () => {} }),
    staging: { create: async (id) => `/s/${id}`, remove: async () => {} },
    commit: async (r) => ({ outputs: r.outputs.map((p) => ({ path: p, bytes: 1 })), warnings: [] }),
    settings: () => settings,
    engines: () => ({ ffmpeg: '', ffprobe: '' }),
    emit: (e) => events.push(e),
    cores: 8,
    platform: 'linux',
    statBytes: async () => 1,
    newId: () => `j${++n}`,
    now: () => Date.now(),
  });
  return { queue, events };
}

const spec = (i: number): JobSpec => ({
  op: 'convert',
  inputs: [{ path: `/in/${i}.a`, format: 'a' }],
  to: 'b',
  options: {},
  outputDir: null,
});

test('R-03 inspecting 5,000 files takes under 5 s', async (t) => {
  const dir = await tempDir(t);
  const png = readFileSync(fixture('pixel.png'));
  const { writeFileSync } = await import('node:fs');
  for (let i = 0; i < 5000; i++) {
    const sub = join(dir, `d${i % 50}`);
    if (i < 50) mkdirSync(sub);
    writeFileSync(join(sub, `f${i}.png`), png);
  }
  // The faster of two passes: other test files run at the same time, and one busy moment on a
  // shared CI runner (5.9 s once on Windows, against 2.1-2.3 s otherwise) is not the app's speed.
  let ms = Number.POSITIVE_INFINITY;
  for (let pass = 0; pass < 2; pass++) {
    const started = performance.now();
    const r = await inspectPaths([dir]);
    ms = Math.min(ms, performance.now() - started);
    assert.equal(r.files.length, 5000);
  }
  t.diagnostic(`R-03 measured ${ms.toFixed(0)} ms`);
  assert.ok(ms < 5000, `${ms} ms`);
});

test('R-04 main memory after 2,000 finished jobs and Clear finished stays within 30 MB', async () => {
  gc();
  const before = process.memoryUsage().heapUsed;
  const { queue, events } = fakeQueue('succeed', 4);
  const { ids } = await queue.enqueue(Array.from({ length: 2000 }, (_, i) => spec(i)));
  while (queue.activeCount() > 0) await settle();
  assert.equal(ids.length, 2000);
  queue.clearFinished();
  events.length = 0;
  await settle();
  gc();
  const grown = process.memoryUsage().heapUsed - before;
  assert.ok(grown < 30 * 1024 * 1024, `heap grew by ${(grown / 1048576).toFixed(1)} MB`);
});

test('R-09 with 8 jobs running, progress events stay at or under 10 per second per job', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const senders: ((f: number) => void)[] = [];
    const { queue, events } = fakeQueue((run, w) => {
      senders.push((f) => w.send({ type: 'progress', jobId: run.jobId, fraction: f }));
    }, 8);
    await queue.enqueue(Array.from({ length: 8 }, (_, i) => spec(i)));
    await settle();
    assert.equal(senders.length, 8);
    for (let ms = 0; ms < 2000; ms += 5) {
      for (const s of senders) s(ms / 2000);
      mock.timers.tick(5);
    }
    const perJob = new Map<string, number>();
    for (const e of events) {
      if (e.type === 'updated' && e.patch.progress !== undefined && e.patch.status === undefined) {
        perJob.set(e.id, (perJob.get(e.id) ?? 0) + 1);
      }
    }
    for (const [id, n] of perJob) assert.ok(n <= 21, `${id}: ${n} events in 2 s`);
  } finally {
    mock.timers.reset();
  }
});

test('R-15 main spends under 3 s of CPU on the bookkeeping of a 10,000-job batch', async (t) => {
  const settings = defaultSettings();
  let n = 0;
  const queue = createQueue({
    registry: createRegistry(LITE),
    // Every conversion finishes at once, so what is measured is the queue itself.
    pool: {
      run: (_lane, _message, callbacks) => {
        setImmediate(() => callbacks.onResult({ ok: true, outputs: ['/s/x'], warnings: [] }));
        return { cancel: () => {} };
      },
    },
    staging: { create: async (id) => `/s/${id}`, remove: async () => {} },
    commit: async () => ({ outputs: [{ path: '/o/x', bytes: 1 }], warnings: [] }),
    settings: () => settings,
    engines: () => ({ ffmpeg: '', ffprobe: '' }),
    emit: () => {},
    cores: 8,
    platform: 'linux',
    statBytes: async () => 1,
    newId: () => `j${++n}`,
  });
  const start = process.cpuUsage();
  await queue.enqueue(Array.from({ length: 10_000 }, (_, i) => spec(i)));
  while (queue.activeCount() > 0) await new Promise((r) => setTimeout(r, 5));
  assert.equal(queue.list().filter((j) => j.status === 'done').length, 10_000);
  queue.clearFinished();
  assert.equal(queue.list().length, 0);
  const used = process.cpuUsage(start);
  const ms = (used.user + used.system) / 1000;
  t.diagnostic(`R-15 measured ${ms.toFixed(0)} ms`);
  assert.ok(ms < 3000, `${ms} ms`);
});

test('R-14 100 workers started and stopped in sequence leave no zombies', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'a.png');
  copyFileSync(fixture('pixel.png'), src);
  const pids: number[] = [];
  const alive: number[] = [];
  for (let i = 0; i < 100; i++) {
    const forks = nodeWorkerFork();
    const pool = createWorkerPool({ fork: forks.fork, killTree: (pid) => killTree(pid) });
    await new Promise<void>((resolve) => {
      pool.run(
        'light',
        {
          type: 'run',
          jobId: `j${i}`,
          converterId: 'missing',
          request: {
            op: 'convert',
            inputs: [{ path: src, format: 'png' }],
            to: 'jpg',
            options: {},
            stagingDir: dir,
            baseName: 'a',
          },
          engines: { ffmpeg: '', ffprobe: '' },
        },
        { onProgress: () => {}, onLog: () => {}, onResult: () => resolve() },
      );
    });
    const batch = forks.children.flatMap((c) => (c.pid ? [c.pid] : []));
    pids.push(...batch);
    pool.shutdown();
    await Promise.all(
      forks.children.map((c) =>
        c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => c.once('exit', r)),
      ),
    );
    // Checked at once: Windows hands a freed PID to the next new process within seconds, and
    // other test files start processes in parallel, so a check after the loop can hit a stranger.
    alive.push(...batch.filter((p) => processAlive(p)));
  }
  assert.equal(pids.length, 100);
  assert.deepEqual(alive, []);
  if (process.platform === 'linux') {
    const { readdirSync } = await import('node:fs');
    const zombies = readdirSync('/proc')
      .filter((p) => /^\d+$/.test(p))
      .filter((p) => {
        try {
          const stat = readFileSync(`/proc/${p}/stat`, 'utf8');
          return stat.includes(`) Z ${process.pid} `);
        } catch {
          return false;
        }
      });
    assert.deepEqual(zombies, []);
  }
});
