// R-10 [slow]: repeated mixed batches with random cancels, in real worker processes, for 30
// minutes (DUCKVERT_SOAK_MINUTES changes that). Afterwards nothing may be left over: worker or
// engine processes, staging folders, open files, or main-process memory beyond 50 MB of growth.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { killTree } from '../../src/converters/lib/spawn.ts';
import { createWorkerPool } from '../../src/main/queue/worker-pool.ts';
import type { JobSpec } from '../../src/shared/jobs.ts';
import { fixture } from '../helpers/fixtures.ts';
import { nodeWorkerFork } from '../helpers/node-worker.ts';
import { processAlive, waitFor } from '../helpers/process.ts';
import { jobHarness } from '../helpers/run-job.ts';
import { seeded } from '../helpers/seeded.ts';
import { tempDir } from '../helpers/temp.ts';

const MINUTES = Number(process.env.DUCKVERT_SOAK_MINUTES ?? 30);
const SEED = 20261127;

const MIX: [string, string, string][] = [
  ['gradient.png', 'png', 'webp'],
  ['photo.jpg', 'jpg', 'avif'],
  ['tone.wav', 'wav', 'mp3'],
  ['clip.mp4', 'mp4', 'webm'],
  ['text.pdf', 'pdf', 'png'],
  ['people.csv', 'csv', 'json'],
  ['flat.json', 'json', 'xlsx'],
];

function fdTargets(): string[] {
  try {
    return readdirSync('/proc/self/fd').map((fd) => {
      try {
        return readlinkSync(`/proc/self/fd/${fd}`);
      } catch {
        return '?';
      }
    });
  } catch {
    return [];
  }
}

function openFiles(): number {
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return -1;
  }
}

test(`R-10 soak: ${MINUTES} minutes of mixed batches with random cancels (seed ${SEED})`, {
  timeout: (MINUTES + 10) * 60_000,
}, async (t) => {
  const rnd = seeded(SEED);
  const root = await tempDir(t);
  const forks = nodeWorkerFork();
  const pool = createWorkerPool({ fork: forks.fork, killTree: (pid) => killTree(pid) });
  const h = jobHarness(join(root, 'data'), {
    pool,
    settings: { concurrency: { light: 3, heavy: 1 } },
  });
  const fdBefore = openFiles();
  const targetsBefore = fdTargets();
  global.gc?.();
  const rssBefore = process.memoryUsage().rss;
  const end = Date.now() + MINUTES * 60_000;
  let round = 0;
  let cancelled = 0;
  let done = 0;
  while (Date.now() < end) {
    round++;
    const dir = join(root, `round-${round}`);
    mkdirSync(dir);
    const specs: JobSpec[] = [];
    for (let i = 0; i < rnd.int(3, 10); i++) {
      const [name, from, to] = rnd.pick(MIX);
      const src = join(dir, `${i}-${name}`);
      copyFileSync(fixture(name), src);
      specs.push({
        op: 'convert',
        inputs: [{ path: src, format: from }],
        to,
        options: {},
        outputDir: null,
      });
    }
    const r = await h.queue.enqueue(specs);
    assert.equal(r.rejected.length, 0);
    for (const id of r.ids)
      if (rnd.next() < 0.25) {
        await new Promise((res) => setTimeout(res, rnd.int(0, 300)));
        h.queue.cancel([id]);
      }
    const jobs = await h.waitFor(r.ids);
    for (const j of jobs) {
      assert.ok(
        ['done', 'cancelled'].includes(j.status),
        `round ${round}: ${j.status} ${j.error?.message}`,
      );
      if (j.status === 'cancelled') cancelled++;
      else done++;
    }
    const left = readdirSync(dir).filter((n) => n.startsWith('.duckvert-partial'));
    assert.deepEqual(left, [], `round ${round} left staging folders`);
    h.queue.clearFinished();
  }
  t.diagnostic(`${round} rounds, ${done} done, ${cancelled} cancelled`);
  await pool.shutdown();
  // Every worker, and so every engine below it, is gone.
  const pids = forks.children.map((c) => c.pid).filter((p): p is number => typeof p === 'number');
  assert.ok(
    await waitFor(() => pids.every((p) => !processAlive(p)), 10_000),
    'workers still running',
  );
  global.gc?.();
  const growth = (process.memoryUsage().rss - rssBefore) / 1024 / 1024;
  t.diagnostic(`main memory growth ${growth.toFixed(1)} MB`);
  assert.ok(growth < 50, `memory grew by ${growth.toFixed(1)} MB`);
  if (fdBefore >= 0) {
    // Pipes to workers that just exited close a moment later.
    await waitFor(() => openFiles() <= fdBefore + 5, 5000);
    const extra = fdTargets().filter((x) => !targetsBefore.includes(x));
    assert.ok(
      openFiles() <= fdBefore + 5,
      `open files ${fdBefore} → ${openFiles()}: ${extra.join(', ')}`,
    );
  }
});
