import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { type Behaviour, fakeWorkers, settle } from '../../../tests/helpers/fake-worker.ts';
import type { ConverterDescriptor } from '../../converters/types.ts';
import { ConvertError, type JobEvent, type JobSpec } from '../../shared/jobs.ts';
import { defaultSettings, lightLimit, type Settings } from '../../shared/settings.ts';
import { createRegistry } from '../registry.ts';
import {
  createQueue,
  type DrainSummary,
  LOG_LINES,
  type QueueDeps,
  shouldNotify,
} from './queue.ts';
import { createWorkerPool } from './worker-pool.ts';

const DESCRIPTORS: ConverterDescriptor[] = [
  {
    id: 'lite',
    lane: 'light',
    routes: [{ op: 'convert', from: ['a'], to: ['b'], arity: 'one-to-one' }],
    options: () => [],
  },
  {
    id: 'hvy',
    lane: 'heavy',
    routes: [{ op: 'convert', from: ['v'], to: ['w'], arity: 'one-to-one' }],
    options: () => [],
  },
  {
    id: 'off',
    lane: 'office',
    engine: 'libreoffice',
    routes: [{ op: 'convert', from: ['d'], to: ['p'], arity: 'one-to-one' }],
    options: () => [],
  },
];

const spec = (from = 'a', to = 'b', name = 'file'): JobSpec => ({
  op: 'convert',
  inputs: [{ path: `/in/${name}.${from}`, format: from }],
  to,
  options: {},
  outputDir: null,
});

interface Harness {
  queue: ReturnType<typeof createQueue>;
  events: JobEvent[];
  workers: ReturnType<typeof fakeWorkers>['workers'];
  settings: Settings;
  killed: number[];
  drained: DrainSummary[];
  bar: (number | null)[];
  staged: string[];
  removed: string[];
  lo: { present: boolean; asked: number };
}

function harness(
  behaviour: Behaviour = 'succeed',
  extra: Partial<QueueDeps> = {},
  cores = 8,
): Harness {
  const events: JobEvent[] = [];
  const settings = defaultSettings();
  const { fork, workers } = fakeWorkers(behaviour);
  const killed: number[] = [];
  const drained: DrainSummary[] = [];
  const bar: (number | null)[] = [];
  const staged: string[] = [];
  const removed: string[] = [];
  const lo = { present: true, asked: 0 };
  let id = 0;
  const pool = createWorkerPool({ fork, killTree: (pid) => killed.push(pid) });
  const queue = createQueue({
    registry: createRegistry(DESCRIPTORS),
    pool,
    staging: {
      create: async (jobId) => {
        const dir = `/stage/${jobId}`;
        staged.push(dir);
        return dir;
      },
      remove: async (dir) => {
        removed.push(dir);
      },
    },
    commit: async (req) => ({
      outputs: req.outputs.map((p) => ({ path: p.replace('/stage/', '/out/'), bytes: 5 })),
      warnings: [],
    }),
    settings: () => settings,
    engines: () => ({ ffmpeg: '/ff', ffprobe: '/fp' }),
    libreoffice: {
      available: async () =>
        lo.present ? { soffice: '/lo/soffice', profileDir: '/lo/profile' } : null,
      requestInstall: () => {
        lo.asked++;
      },
    },
    emit: (e) => events.push(e),
    cores,
    platform: 'linux',
    statBytes: async () => 100,
    newId: () => `j${++id}`,
    log: { warn: () => {} },
    onDrained: (s) => drained.push(s),
    onProgressBar: (v) => bar.push(v),
    ...extra,
  });
  return { queue, events, workers, settings, killed, drained, bar, staged, removed, lo };
}

const statusOf = (h: Harness, id: string) => h.queue.get(id)?.status;
const runningCount = (h: Harness) => h.queue.list().filter((j) => j.status === 'running').length;

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
afterEach(() => mock.timers.reset());

test('U-QUE-01 jobs in one lane start in the order they were added', async () => {
  const h = harness('hang');
  h.settings.concurrency.light = 1;
  const { ids } = await h.queue.enqueue([
    spec('a', 'b', 'x'),
    spec('a', 'b', 'y'),
    spec('a', 'b', 'z'),
  ]);
  await settle();
  assert.deepEqual(
    ids.map((i) => statusOf(h, i)),
    ['running', 'queued', 'queued'],
  );
});

test('U-QUE-02 never more than the lane limit run at once', async () => {
  const h = harness((run, w) => {
    setTimeout(
      () =>
        w.send({
          type: 'result',
          jobId: run.jobId,
          ok: true,
          outputs: ['/stage/o.b'],
          warnings: [],
        }),
      10,
    );
  });
  h.settings.concurrency.light = 2;
  const max: number[] = [];
  await h.queue.enqueue(Array.from({ length: 7 }, (_, i) => spec('a', 'b', `f${i}`)));
  for (let i = 0; i < 10; i++) {
    await settle();
    max.push(runningCount(h));
    mock.timers.tick(10);
  }
  await settle();
  assert.ok(Math.max(...max) <= 2);
  assert.equal(max[0], 2);
  assert.equal(h.queue.list().filter((j) => j.status === 'done').length, 7);
});

test('U-QUE-03 lanes are independent', async () => {
  const h = harness('hang');
  await h.queue.enqueue([spec('v', 'w', 'v1'), spec('v', 'w', 'v2'), spec('a', 'b', 'a1')]);
  await settle();
  const list = h.queue.list();
  assert.equal(list.find((j) => j.spec.inputs[0]?.path.endsWith('a1.a'))?.status, 'running');
  assert.equal(list.filter((j) => j.lane === 'heavy' && j.status === 'running').length, 1);
});

test('U-QUE-04 light limit auto is clamp(floor(cores / 2), 1, 4)', () => {
  assert.deepEqual(
    [1, 2, 4, 8, 64].map((c) => lightLimit('auto', c)),
    [1, 1, 2, 4, 4],
  );
});

test('U-QUE-05 a new lane limit applies to the next job without disturbing running ones', async () => {
  const h = harness('hang');
  h.settings.concurrency.light = 1;
  await h.queue.enqueue([spec('a', 'b', '1'), spec('a', 'b', '2'), spec('a', 'b', '3')]);
  await settle();
  assert.equal(runningCount(h), 1);
  h.settings.concurrency.light = 3;
  await h.queue.enqueue([spec('a', 'b', '4')]);
  await settle();
  assert.equal(runningCount(h), 3);
});

test('U-QUE-06 status moves only along allowed transitions', async () => {
  const warnings: string[] = [];
  const h = harness('succeed', { log: { warn: (m) => warnings.push(m) } });
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  assert.equal(statusOf(h, ids[0] as string), 'done');
  h.queue.cancel(ids);
  assert.equal(statusOf(h, ids[0] as string), 'done');
  const statuses = h.events
    .filter(
      (e): e is Extract<JobEvent, { type: 'updated' }> =>
        e.type === 'updated' && e.patch.status !== undefined,
    )
    .map((e) => e.patch.status);
  assert.deepEqual(statuses, ['running', 'done']);
});

test('U-QUE-07 each transition emits one updated event with only changed fields', async () => {
  const h = harness('succeed');
  await h.queue.enqueue([spec()]);
  await settle();
  const updates = h.events.filter((e) => e.type === 'updated');
  for (const u of updates) {
    if (u.type !== 'updated') continue;
    assert.ok(!('spec' in u.patch));
    assert.ok(!('id' in u.patch));
  }
  assert.equal(updates.filter((u) => u.type === 'updated' && u.patch.status === 'done').length, 1);
});

test('U-QUE-08 progress events are limited to 10 per second, final values never dropped', async () => {
  const h = harness('hang');
  const jobId = (await h.queue.enqueue([spec()])).ids[0] as string;
  await settle();
  const w = h.workers[0];
  assert.ok(w);
  for (let i = 1; i <= 100; i++) {
    w.send({ type: 'progress', jobId, fraction: i / 100 });
    mock.timers.tick(10);
  }
  const progressEvents = h.events.filter(
    (e) => e.type === 'updated' && e.patch.progress !== undefined && e.patch.status === undefined,
  );
  assert.ok(progressEvents.length <= 11, `${progressEvents.length} progress events in 1 s`);
  w.send({ type: 'result', jobId, ok: true, outputs: ['/stage/x.b'], warnings: [] });
  await settle();
  const job = h.queue.get(jobId);
  assert.equal(job?.status, 'done');
  assert.equal(job?.progress, 1);
});

test('U-QUE-09 progress never goes backwards and stays within 0–1', async () => {
  const h = harness('hang');
  const jobId = (await h.queue.enqueue([spec()])).ids[0] as string;
  await settle();
  const seen: number[] = [];
  for (const f of [0.5, 0.3, 7, -2, Number.NaN]) {
    h.workers[0]?.send({ type: 'progress', jobId, fraction: f });
    mock.timers.tick(200);
    seen.push(h.queue.get(jobId)?.progress ?? -1);
  }
  assert.deepEqual(seen, [0.5, 0.5, 1, 1, 1]);
});

test('U-QUE-10 cancelling a queued job means it never starts', async () => {
  const h = harness('hang');
  h.settings.concurrency.light = 1;
  const { ids } = await h.queue.enqueue([spec('a', 'b', '1'), spec('a', 'b', '2')]);
  h.queue.cancel([ids[1] as string]);
  await settle();
  assert.equal(statusOf(h, ids[1] as string), 'cancelled');
  assert.equal(h.staged.length, 1);
});

test('U-QUE-11 cancelling a running job sends cancel and removes staging', async () => {
  const h = harness('hang');
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  h.queue.cancel(ids);
  await settle();
  assert.equal(statusOf(h, ids[0] as string), 'cancelled');
  assert.ok(h.workers[0]?.received.some((m) => (m as { type: string }).type === 'cancel'));
  assert.deepEqual(h.removed, h.staged);
});

test('U-QUE-12 a worker that ignores cancel is killed after 2 s with its reported PIDs', async () => {
  const h = harness('ignore-cancel');
  const pool = h.workers;
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  const w = pool[0];
  assert.ok(w);
  w.send({ type: 'spawned', jobId: ids[0] as string, pid: 4242 });
  h.queue.cancel(ids);
  await settle();
  assert.equal(statusOf(h, ids[0] as string), 'running');
  mock.timers.tick(2000);
  await settle();
  assert.equal(statusOf(h, ids[0] as string), 'cancelled');
  assert.ok(w.killed);
  assert.deepEqual(h.killed, [4242]);
});

test('U-QUE-13 cancel all stops queued, waiting and running jobs and leaves finished ones', async () => {
  const h = harness((run, w) => {
    if (run.request.inputs[0]?.path.includes('quick')) {
      w.send({ type: 'result', jobId: run.jobId, ok: true, outputs: ['/stage/q.b'], warnings: [] });
    }
  });
  h.settings.concurrency.light = 2;
  h.lo.present = false;
  const { ids } = await h.queue.enqueue([
    spec('a', 'b', 'quick'),
    spec('a', 'b', 'slow'),
    spec('a', 'b', 'later'),
    spec('d', 'p', 'doc'),
  ]);
  await settle();
  h.queue.cancel('all');
  await settle();
  assert.deepEqual(
    ids.map((i) => statusOf(h, i)),
    ['done', 'cancelled', 'cancelled', 'cancelled'],
  );
});

test('U-QUE-14 cancelling a finished job does nothing', async () => {
  const h = harness('succeed');
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  const before = h.events.length;
  h.queue.cancel(ids);
  assert.equal(h.events.length, before);
});

test('U-QUE-15 retry creates a new job with the same spec', async () => {
  const h = harness('fail');
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  const [newId] = await h.queue.retry(ids);
  assert.ok(newId && newId !== ids[0]);
  assert.deepEqual(h.queue.get(newId)?.spec, h.queue.get(ids[0] as string)?.spec);
  assert.equal(statusOf(h, ids[0] as string), 'failed');
});

test('U-QUE-16 a worker exiting without a result fails the job with internal; the lane continues', async () => {
  const h = harness((run, w) => {
    if (run.request.inputs[0]?.path.includes('crash')) w.exit(3);
    else
      w.send({ type: 'result', jobId: run.jobId, ok: true, outputs: ['/stage/o.b'], warnings: [] });
  });
  h.settings.concurrency.light = 1;
  const { ids } = await h.queue.enqueue([spec('a', 'b', 'crash'), spec('a', 'b', 'fine')]);
  await settle(10);
  const crashed = h.queue.get(ids[0] as string);
  assert.equal(crashed?.status, 'failed');
  assert.equal(crashed?.error?.code, 'internal');
  assert.ok(crashed?.error?.log.some((l) => l.includes('code 3')));
  assert.equal(statusOf(h, ids[1] as string), 'done');
});

test('U-QUE-17 a result for an unknown or finished job is ignored', async () => {
  const h = harness('succeed');
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  const w = h.workers[0];
  const before = h.events.length;
  w?.send({
    type: 'result',
    jobId: ids[0] as string,
    ok: false,
    error: { code: 'internal', message: 'late' },
  });
  w?.send({ type: 'result', jobId: 'nope', ok: true, outputs: [], warnings: [] });
  await settle();
  assert.equal(h.events.length, before);
  assert.equal(statusOf(h, ids[0] as string), 'done');
});

test('U-QUE-18 a mix of valid and invalid specs queues the valid ones', async () => {
  const h = harness('hang');
  const r = await h.queue.enqueue([
    spec(),
    spec('a', 'zzz'),
    { ...spec(), options: { nope: 1 } },
    spec('v', 'w'),
  ]);
  assert.equal(r.ids.length, 2);
  assert.deepEqual(
    r.rejected.map((x) => [x.index, x.code]),
    [
      [1, 'unsupported-route'],
      [2, 'unsupported-route'],
    ],
  );
});

test('U-QUE-19 jobs needing absent LibreOffice wait, and one needed event is sent', async () => {
  const h = harness('hang');
  h.lo.present = false;
  const { ids } = await h.queue.enqueue([
    spec('d', 'p', '1'),
    spec('d', 'p', '2'),
    spec('d', 'p', '3'),
  ]);
  await h.queue.enqueue([spec('d', 'p', '4')]);
  await settle();
  assert.ok(ids.every((i) => statusOf(h, i) === 'waiting-engine'));
  assert.equal(h.lo.asked, 1);
});

test('U-QUE-20 after install, waiting jobs are queued in their original order', async () => {
  const h = harness('hang');
  h.lo.present = false;
  const { ids } = await h.queue.enqueue([spec('d', 'p', '1'), spec('d', 'p', '2')]);
  await settle();
  h.lo.present = true;
  h.queue.engineInstalled();
  await settle();
  assert.deepEqual(
    ids.map((i) => statusOf(h, i)),
    ['running', 'queued'],
  );
});

test('U-QUE-29 after install, jobs that waited start before later ones; cancelled ones never start', async () => {
  const h = harness('hang');
  h.lo.present = false;
  const waited = (await h.queue.enqueue([spec('d', 'p', '1'), spec('d', 'p', '2')])).ids;
  h.lo.present = true;
  const later = (await h.queue.enqueue([spec('d', 'p', '3'), spec('d', 'p', '4')])).ids;
  h.queue.engineInstalled();
  await settle();
  const all = [...waited, ...later] as [string, string, string, string];
  const statuses = () => all.map((i) => statusOf(h, i));
  assert.deepEqual(statuses(), ['queued', 'queued', 'running', 'queued']);
  h.queue.cancel([all[1]]);
  const finish = async (jobId: string) => {
    h.workers[0]?.send({ type: 'result', jobId, ok: true, outputs: ['/stage/o.p'], warnings: [] });
    await settle();
  };
  await finish(all[2]);
  assert.deepEqual(statuses(), ['running', 'cancelled', 'done', 'queued']);
  await finish(all[0]);
  assert.deepEqual(statuses(), ['done', 'cancelled', 'done', 'running']);
});

test('U-QUE-21 declining fails waiting jobs with engine-missing; other lanes are untouched', async () => {
  const h = harness('hang');
  h.lo.present = false;
  const { ids } = await h.queue.enqueue([spec('d', 'p', '1'), spec('a', 'b', 'img')]);
  await settle();
  h.queue.engineDeclined();
  assert.equal(h.queue.get(ids[0] as string)?.error?.code, 'engine-missing');
  assert.equal(statusOf(h, ids[1] as string), 'running');
});

test('U-QUE-22 clearFinished removes finished jobs and emits removed for each', async () => {
  const h = harness((run, w) => {
    const p = run.request.inputs[0]?.path ?? '';
    if (p.includes('ok'))
      w.send({ type: 'result', jobId: run.jobId, ok: true, outputs: ['/stage/o.b'], warnings: [] });
    if (p.includes('bad'))
      w.send({
        type: 'result',
        jobId: run.jobId,
        ok: false,
        error: { code: 'engine-failed', message: 'x' },
      });
  });
  const { ids } = await h.queue.enqueue([
    spec('a', 'b', 'ok'),
    spec('a', 'b', 'bad'),
    spec('a', 'b', 'hang'),
  ]);
  await settle();
  h.queue.clearFinished('all');
  assert.deepEqual(
    h.queue.list().map((j) => j.id),
    [ids[2]],
  );
  assert.deepEqual(
    h.events.filter((e) => e.type === 'removed').map((e) => (e as { id: string }).id),
    [ids[0], ids[1]],
  );
});

test('U-QUE-23 list returns the state the events would have built', async () => {
  const h = harness('succeed');
  await h.queue.enqueue([spec('a', 'b', '1'), spec('a', 'b', '2'), spec('v', 'w', '3')]);
  await settle();
  const built = new Map<string, Record<string, unknown>>();
  for (const e of h.events) {
    if (e.type === 'added')
      built.set(e.job.id, structuredClone(e.job) as unknown as Record<string, unknown>);
    if (e.type === 'updated') Object.assign(built.get(e.id) ?? {}, e.patch);
    if (e.type === 'removed') built.delete(e.id);
  }
  assert.deepEqual([...built.values()], h.queue.list());
});

test('U-QUE-24 log lines per job are capped at 200, keeping the most recent', async () => {
  const h = harness((run, w) => {
    for (let i = 0; i < 500; i++) w.send({ type: 'log', jobId: run.jobId, line: `line ${i}` });
    w.send({
      type: 'result',
      jobId: run.jobId,
      ok: false,
      error: { code: 'engine-failed', message: 'x' },
    });
  });
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  const log = h.queue.get(ids[0] as string)?.error?.log ?? [];
  assert.equal(log.length, LOG_LINES);
  assert.equal(log.at(-1), 'line 499');
  assert.equal(log[0], 'line 300');
});

test('U-QUE-25 notification only when drained unfocused with the setting on and not all cancelled', () => {
  const s = { done: 2, failed: 0, cancelled: 0 };
  assert.equal(shouldNotify(s, false, true), true);
  assert.equal(shouldNotify(s, true, true), false);
  assert.equal(shouldNotify(s, false, false), false);
  assert.equal(shouldNotify({ done: 0, failed: 0, cancelled: 3 }, false, true), false);
});

test('U-QUE-25 the queue reports one drain per batch', async () => {
  const h = harness('succeed');
  await h.queue.enqueue([spec('a', 'b', '1'), spec('a', 'b', '2')]);
  await settle();
  assert.deepEqual(h.drained, [{ done: 2, failed: 0, cancelled: 0 }]);
});

test('U-QUE-26 taskbar progress is the mean of running jobs and is cleared when empty', async () => {
  const h = harness('hang');
  const { ids: jobIds } = await h.queue.enqueue([spec('a', 'b', '1'), spec('a', 'b', '2')]);
  await settle();
  const sends = h.workers.map((w) => w.send);
  sends[0]?.({ type: 'progress', jobId: jobIds[0], fraction: 0.2 });
  sends[1]?.({ type: 'progress', jobId: jobIds[1], fraction: 0.6 });
  assert.ok(Math.abs((h.bar.at(-1) ?? 0) - 0.4) < 1e-9);
  sends[0]?.({ type: 'result', jobId: jobIds[0], ok: true, outputs: ['/stage/a.b'], warnings: [] });
  sends[1]?.({ type: 'result', jobId: jobIds[1], ok: true, outputs: ['/stage/b.b'], warnings: [] });
  await settle();
  assert.equal(h.bar.at(-1), null);
});

test('U-QUE-27 10,000 jobs queued, cancelled and cleared leave nothing retained', async () => {
  const h = harness('hang');
  h.settings.concurrency.light = 1;
  await h.queue.enqueue(Array.from({ length: 10_000 }, (_, i) => spec('a', 'b', `n${i}`)));
  await settle();
  h.queue.cancel('all');
  await settle();
  h.queue.clearFinished('all');
  assert.equal(h.queue.list().length, 0);
  assert.equal(h.queue.knownPaths().size, 0);
});

test('U-QUE-28 shutdown cancels running jobs and removes their staging before resolving', async () => {
  const h = harness('hang');
  await h.queue.enqueue([spec('a', 'b', '1'), spec('v', 'w', '2')]);
  await settle();
  await h.queue.shutdown();
  assert.equal(h.queue.activeCount(), 0);
  assert.deepEqual([...h.removed].sort(), [...h.staged].sort());
});

test('U-QUE-30 a job cancelled while it is set up ends as cancelled even if the set-up fails', async () => {
  const h = harness('hang', {
    staging: {
      create: async (jobId) => {
        h.queue.cancel([jobId]);
        throw new ConvertError('disk-full', 'No room for the staging folder.');
      },
      remove: async () => {},
    },
  });
  const { ids } = await h.queue.enqueue([spec()]);
  await settle();
  assert.equal(statusOf(h, ids[0] as string), 'cancelled');
  assert.equal(h.queue.get(ids[0] as string)?.error, undefined);
  assert.deepEqual(h.drained, [{ done: 0, failed: 0, cancelled: 1 }]);
});

test('U-QUE-31 clearFinished with ids forgets only those jobs, and only if they are finished', async () => {
  const h = harness((run, w) => {
    if (run.request.inputs[0]?.path.includes('ok'))
      w.send({ type: 'result', jobId: run.jobId, ok: true, outputs: ['/stage/o.b'], warnings: [] });
  });
  const { ids } = await h.queue.enqueue([
    spec('a', 'b', 'ok1'),
    spec('a', 'b', 'ok2'),
    spec('a', 'b', 'hang'),
  ]);
  await settle();
  h.queue.clearFinished([ids[0] as string, ids[2] as string, 'unknown']);
  assert.deepEqual(
    h.queue.list().map((j) => j.id),
    [ids[1], ids[2]],
  );
});
