// I-PIP: queue, worker pool, staging and commit together, with real worker processes.
import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { killTree } from '../../src/converters/lib/spawn.ts';
import { createWorkerPool } from '../../src/main/queue/worker-pool.ts';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { listTree } from '../helpers/list-tree.ts';
import { nodeWorkerFork } from '../helpers/node-worker.ts';
import { jobHarness } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const posixPerms =
  process.platform === 'win32' ? 'POSIX permissions' : isRoot ? 'running as root' : false;

function realPool(t: Ctx, env: Record<string, string> = {}) {
  const forks = nodeWorkerFork(env);
  const pool = createWorkerPool({ fork: forks.fork, killTree: (pid) => killTree(pid) });
  t.after(() => pool.shutdown());
  return pool;
}

function spec(src: string, to: string, extra: Partial<JobSpec> = {}): JobSpec {
  const format = src.split('.').pop() === 'jpg' ? 'jpg' : 'png';
  return {
    op: 'convert',
    inputs: [{ path: src, format }],
    to,
    options: {},
    outputDir: null,
    ...extra,
  };
}

function put(dir: string, name: string, from = 'gradient.png'): string {
  const p = join(dir, name);
  copyFileSync(fixture(from), p);
  return p;
}

function staging(dir: string): string[] {
  return readdirSync(dir).filter((n) => n.startsWith('.duckvert-partial-'));
}

test('I-PIP-01 200 jobs all finish, every output exists, lane limits are never exceeded', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t),
    settings: { concurrency: { light: 3, heavy: 1 } },
  });
  const targets = ['jpg', 'webp', 'gif', 'tiff', 'bmp', 'avif', 'ico'];
  const specs = Array.from({ length: 200 }, (_, i) =>
    spec(put(dir, `f${i}.png`), targets[i % targets.length] as string),
  );
  let running = 0;
  let max = 0;
  const watcher = setInterval(() => {
    running = h.queue.list().filter((j) => j.status === 'running').length;
    max = Math.max(max, running);
  }, 5);
  const { ids } = await h.queue.enqueue(specs);
  const jobs = await h.waitFor(ids);
  clearInterval(watcher);
  assert.equal(
    jobs.filter((j) => j.status === 'done').length,
    200,
    JSON.stringify(jobs.find((j) => j.status !== 'done')?.error),
  );
  for (const j of jobs) assert.ok(existsSync(j.outputs[0]?.path ?? ''));
  assert.ok(max <= 3, `max running ${max}`);
  assert.deepEqual(staging(dir), []);
});

test('I-PIP-02 a crash inside a runner fails that job only; the next job runs', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t, { DUCKVERT_TEST_CRASH_ON: 'crashme' }),
    settings: { concurrency: { light: 1, heavy: 1 } },
  });
  const { ids } = await h.queue.enqueue([
    spec(put(dir, 'crashme.png'), 'jpg'),
    spec(put(dir, 'fine.png'), 'jpg'),
  ]);
  const [a, b] = (await h.waitFor(ids)) as [Job, Job];
  assert.equal(a.status, 'failed');
  assert.equal(a.error?.code, 'internal');
  assert.equal(b.status, 'done');
  assert.deepEqual(staging(dir), []);
});

function slowSpecs(dir: string, n: number): JobSpec[] {
  // An 8000 × 8000 image to BMP: sharp decodes, then ffmpeg encodes — slow enough to interrupt.
  return Array.from({ length: n }, (_, i) => spec(put(dir, `big${i}.png`, 'huge-8000.png'), 'bmp'));
}

function ffmpegProcessesFor(dir: string): number[] {
  if (process.platform !== 'linux') return [];
  const pids: number[] = [];
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue;
    try {
      const cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8');
      if (cmd.includes('ffmpeg') && cmd.includes(dir)) pids.push(Number(p));
    } catch {
      // Gone.
    }
  }
  return pids;
}

test('I-PIP-03 cancel all mid-batch stops everything: no engine processes, no staging', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t),
    settings: { concurrency: { light: 2, heavy: 1 } },
  });
  const { ids } = await h.queue.enqueue(slowSpecs(dir, 6));
  while (!h.queue.list().some((j) => j.status === 'running'))
    await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 150));
  const started = Date.now();
  h.queue.cancel('all');
  const jobs = await h.waitFor(ids);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  assert.ok(jobs.every((j) => j.status === 'cancelled' || j.status === 'done'));
  assert.ok(jobs.some((j) => j.status === 'cancelled'));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(ffmpegProcessesFor(dir), []);
  assert.deepEqual(staging(dir), []);
});

test('I-PIP-05 an input deleted before it runs fails with input-unreadable; others continue', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t),
    settings: { concurrency: { light: 1, heavy: 1 } },
  });
  const [slow] = slowSpecs(dir, 1);
  const doomed = put(dir, 'doomed.png');
  const after = put(dir, 'after.png');
  const { ids } = await h.queue.enqueue([slow as JobSpec, spec(doomed, 'jpg'), spec(after, 'jpg')]);
  rmSync(doomed);
  const jobs = await h.waitFor(ids);
  assert.equal(jobs[1]?.status, 'failed');
  assert.ok(
    ['input-unreadable', 'input-corrupt'].includes(jobs[1]?.error?.code ?? ''),
    jobs[1]?.error?.code,
  );
  assert.equal(jobs[2]?.status, 'done');
});

test('I-PIP-06 the destination deleted mid-job fails cleanly', async (t) => {
  const dir = await tempDir(t);
  const out = join(dir, 'out');
  mkdirSync(out);
  const h = jobHarness(dir, { pool: realPool(t) });
  const [slow] = slowSpecs(dir, 1);
  const { ids } = await h.queue.enqueue([{ ...(slow as JobSpec), outputDir: out }]);
  while (h.queue.get(ids[0] as string)?.status !== 'running')
    await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 100));
  rmSync(out, { recursive: true, force: true });
  const [job] = await h.waitFor(ids);
  assert.equal(job?.status, 'failed');
  assert.ok(
    ['permission-denied', 'internal', 'engine-failed'].includes(job?.error?.code ?? ''),
    job?.error?.code,
  );
  assert.equal(existsSync(out), false);
});

test('I-PIP-07 a destination made read-only before commit gives permission-denied', {
  skip: posixPerms,
}, async (t) => {
  const dir = await tempDir(t);
  const out = join(dir, 'out');
  mkdirSync(out);
  const h = jobHarness(dir, { pool: realPool(t) });
  const [slow] = slowSpecs(dir, 1);
  const { ids } = await h.queue.enqueue([{ ...(slow as JobSpec), outputDir: out }]);
  while (h.queue.get(ids[0] as string)?.status !== 'running')
    await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 100));
  chmodSync(out, 0o555);
  try {
    const [job] = await h.waitFor(ids);
    assert.equal(job?.status, 'failed');
    assert.equal(job?.error?.code, 'permission-denied');
    // The staging folder cannot be removed from a read-only folder; its contents are.
    for (const s of staging(out)) assert.deepEqual(readdirSync(join(out, s)), []);
  } finally {
    chmodSync(out, 0o755);
  }
});

test('I-PIP-08 two jobs with the same input and target finish with distinct names', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t),
    settings: { concurrency: { light: 4, heavy: 1 } },
  });
  const src = put(dir, 'same.png');
  const { ids } = await h.queue.enqueue([spec(src, 'jpg'), spec(src, 'jpg')]);
  const jobs = await h.waitFor(ids);
  const names = jobs.map((j) => j.outputs[0]?.path);
  assert.equal(new Set(names).size, 2);
  assert.deepEqual(
    readdirSync(dir)
      .filter((n) => !n.startsWith('journal-'))
      .sort(),
    ['same (1).jpg', 'same.jpg', 'same.png'],
  );
});

test('I-PIP-09 one input queued for five targets at once: all succeed', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, {
    pool: realPool(t),
    settings: { concurrency: { light: 4, heavy: 1 } },
  });
  const src = put(dir, 'multi.png');
  const before = readFileSync(src);
  const { ids } = await h.queue.enqueue(
    ['jpg', 'webp', 'gif', 'tiff', 'bmp'].map((to) => spec(src, to)),
  );
  const jobs = await h.waitFor(ids);
  assert.ok(jobs.every((j) => j.status === 'done'));
  assert.deepEqual(readFileSync(src), before);
});

test('I-PIP-10 an input still being written fails or succeeds, never hangs', async (t) => {
  const dir = await tempDir(t);
  const h = jobHarness(dir, { pool: realPool(t) });
  const src = put(dir, 'growing.png');
  let writing = true;
  const writer = (async () => {
    while (writing) {
      await appendFile(src, Buffer.alloc(4096, 1));
      await new Promise((r) => setTimeout(r, 5));
    }
  })();
  const { ids } = await h.queue.enqueue([spec(src, 'jpg')]);
  const timeout = new Promise<'hang'>((r) => setTimeout(() => r('hang'), 30_000));
  const result = await Promise.race([h.waitFor(ids), timeout]);
  writing = false;
  await writer;
  assert.notEqual(result, 'hang');
});

test('I-PIP-11 a read-only source folder with a chosen output folder works', {
  skip: posixPerms,
}, async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'ro');
  const out = join(dir, 'out');
  mkdirSync(src);
  mkdirSync(out);
  const file = put(src, 'a.png');
  chmodSync(src, 0o555);
  try {
    const h = jobHarness(dir, { pool: realPool(t) });
    const { ids } = await h.queue.enqueue([spec(file, 'webp', { outputDir: out })]);
    const [job] = await h.waitFor(ids);
    assert.equal(job?.status, 'done', JSON.stringify(job?.error));
    assert.deepEqual(readdirSync(out), ['a.webp']);
  } finally {
    chmodSync(src, 0o755);
  }
});

function otherMount(base: string): string | null {
  const candidates = [process.env.XDG_RUNTIME_DIR, '/dev/shm'].filter((x): x is string =>
    Boolean(x),
  );
  for (const c of candidates) {
    try {
      if (statSync(c).dev !== statSync(base).dev) return c;
    } catch {
      // Not available.
    }
  }
  return null;
}

test('I-PIP-12 source and output on different file systems work', async (t) => {
  const dir = await tempDir(t);
  const mount = otherMount(dir);
  if (!mount) {
    t.skip('no second file system available on this machine');
    return;
  }
  const out = join(mount, `duckvert-test-${process.pid}-${Date.now()}`);
  mkdirSync(out);
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const h = jobHarness(dir, { pool: realPool(t) });
  const { ids } = await h.queue.enqueue([spec(put(dir, 'x.png'), 'jpg', { outputDir: out })]);
  const [job] = await h.waitFor(ids);
  assert.equal(job?.status, 'done', JSON.stringify(job?.error));
  assert.deepEqual(readdirSync(out), ['x.jpg']);
});

test('I-PIP-13 an output folder with spaces and non-ASCII characters works', async (t) => {
  const dir = await tempDir(t);
  const names = ['with spaces', 'ünïcødé 文件 🦆'];
  // Over 260 characters in all; one name may not exceed 255 on NTFS.
  if (process.platform === 'win32') names.push(join(...Array(4).fill('long'.repeat(20))));
  for (const n of names) {
    const out = join(dir, n);
    mkdirSync(out, { recursive: true });
    const h = jobHarness(dir, { pool: realPool(t) });
    const { ids } = await h.queue.enqueue([spec(put(dir, 'p.png'), 'webp', { outputDir: out })]);
    const [job] = await h.waitFor(ids);
    assert.equal(job?.status, 'done', `${n}: ${JSON.stringify(job?.error)}`);
    assert.deepEqual(await listTree(out), ['p.webp']);
  }
});
