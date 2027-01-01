import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../tests/helpers/temp.ts';
import type { ConverterRunner, RunMessage, WorkerToMain } from '../converters/types.ts';
import { ConvertError } from '../shared/jobs.ts';
import { createWorkerLoop, parentAlive } from './loop.ts';

function setup(runners: ConverterRunner[]) {
  const posted: WorkerToMain[] = [];
  const exits: number[] = [];
  const loop = createWorkerLoop({
    runners,
    post: (m) => posted.push(m),
    exit: (c) => exits.push(c),
  });
  return { loop, posted, exits };
}

// The worker checks that inputs exist and are not empty before any runner starts.
const INPUT = join(mkdtempSync(join(tmpdir(), 'duckvert-loop-')), 'in.png');
writeFileSync(INPUT, 'png bytes');

const run = (stagingDir: string, converterId = 'r', jobId = 'j1'): RunMessage => ({
  type: 'run',
  jobId,
  converterId,
  request: {
    op: 'convert',
    inputs: [{ path: INPUT, format: 'png' }],
    to: 'jpg',
    options: {},
    stagingDir,
    baseName: 'in',
  },
  engines: { ffmpeg: '/f', ffprobe: '/p' },
});

const result = (posted: WorkerToMain[]) => posted.filter((m) => m.type === 'result');

test('U-WRK-07 ConvertError keeps its code; any other throw becomes internal', async () => {
  const a = setup([
    {
      id: 'r',
      run: async () => {
        throw new ConvertError('input-corrupt', 'bad file');
      },
    },
  ]);
  a.loop.handle(run('/s'));
  await a.loop.idle();
  assert.deepEqual(result(a.posted), [
    {
      type: 'result',
      jobId: 'j1',
      ok: false,
      error: { code: 'input-corrupt', message: 'bad file' },
    },
  ]);
  const b = setup([
    {
      id: 'r',
      run: async () => {
        throw new TypeError('oops');
      },
    },
  ]);
  b.loop.handle(run('/s'));
  await b.loop.idle();
  assert.deepEqual(result(b.posted), [
    { type: 'result', jobId: 'j1', ok: false, error: { code: 'internal', message: 'oops' } },
  ]);
});

test('U-WRK-08 a second run while one is active is refused', async () => {
  const { promise: started, resolve: markStarted } = Promise.withResolvers<void>();
  const { promise: finish, resolve: release } = Promise.withResolvers<void>();
  const s = setup([
    {
      id: 'r',
      run: async () => {
        markStarted();
        await finish;
        return { outputs: [], warnings: [], skipped: 'already-optimal' };
      },
    },
  ]);
  s.loop.handle(run('/s', 'r', 'j1'));
  s.loop.handle(run('/s', 'r', 'j2'));
  await started;
  const refused = result(s.posted)[0];
  assert.equal(refused?.jobId, 'j2');
  assert.equal(refused?.ok, false);
  release();
  await s.loop.idle();
  assert.equal(result(s.posted).find((r) => r.jobId === 'j1')?.ok, true);
});

test('U-WRK-09 cancel aborts the signal, replies cancelled and exits', async () => {
  const early = setup([
    { id: 'r', run: async () => assert.fail('runner must not start after an early cancel') },
  ]);
  early.loop.handle(run('/s'));
  early.loop.handle({ type: 'cancel', jobId: 'j1' });
  await early.loop.idle();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(result(early.posted).length, 1);

  let aborted = false;
  const s = setup([
    {
      id: 'r',
      run: (_req, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new ConvertError('cancelled'));
          });
        }),
    },
  ]);
  s.loop.handle(run('/s'));
  // Let the input check finish so the runner is running when the cancel arrives.
  await new Promise((r) => setTimeout(r, 20));
  s.loop.handle({ type: 'cancel', jobId: 'j1' });
  assert.equal(aborted, true);
  assert.deepEqual(result(s.posted), [
    { type: 'result', jobId: 'j1', ok: false, error: { code: 'cancelled', message: 'Cancelled.' } },
  ]);
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(s.exits, [0]);
  assert.equal(result(s.posted).length, 1);
});

test('U-WRK-10 outputs outside staging, missing or empty become internal', async (t) => {
  const dir = await tempDir(t);
  const empty = join(dir, 'empty.jpg');
  writeFileSync(empty, '');
  const good = join(dir, 'good.jpg');
  writeFileSync(good, 'x');
  const cases = ['/etc/passwd', join(dir, '..', 'escape.jpg'), join(dir, 'missing.jpg'), empty];
  for (const out of cases) {
    const s = setup([{ id: 'r', run: async () => ({ outputs: [out], warnings: [] }) }]);
    s.loop.handle(run(dir));
    await s.loop.idle();
    const r = result(s.posted)[0];
    assert.equal(r?.ok, false, out);
    if (r && !r.ok) assert.equal(r.error.code, 'internal');
  }
  const ok = setup([{ id: 'r', run: async () => ({ outputs: [good], warnings: [] }) }]);
  ok.loop.handle(run(dir));
  await ok.loop.idle();
  assert.equal(result(ok.posted)[0]?.ok, true);
});

test('U-WRK-11 an unknown converterId gives unsupported-route', async () => {
  const s = setup([]);
  s.loop.handle(run('/s', 'ghost'));
  await s.loop.idle();
  const r = result(s.posted)[0];
  assert.ok(r && !r.ok && r.error.code === 'unsupported-route');
});

test('U-WRK-12 a missing or empty input fails before the runner starts', async (t) => {
  const dir = await tempDir(t);
  let ran = false;
  const runner: ConverterRunner = {
    id: 'r',
    run: async () => {
      ran = true;
      return { outputs: [], warnings: [] };
    },
  };
  const empty = join(dir, 'empty.png');
  writeFileSync(empty, '');
  for (const [path, code] of [
    [join(dir, 'missing.png'), 'input-unreadable'],
    [empty, 'input-corrupt'],
  ] as const) {
    const s = setup([runner]);
    s.loop.handle({
      ...run(dir),
      request: { ...run(dir).request, inputs: [{ path, format: 'png' }] },
    });
    await s.loop.idle();
    const r = result(s.posted)[0];
    assert.ok(r && !r.ok && r.error.code === code, path);
  }
  assert.equal(ran, false);
});

test('U-WRK-13 when main is gone the worker aborts its job and exits, posting nothing', async () => {
  let signal: AbortSignal | null = null;
  const s = setup([
    {
      id: 'r',
      run: (_req, ctx) => {
        signal = ctx.signal;
        return new Promise(() => {});
      },
    },
  ]);
  s.loop.handle(run('/s'));
  while (signal === null) await new Promise((r) => setTimeout(r, 1));
  const before = s.posted.length;
  s.loop.orphaned();
  assert.equal((signal as AbortSignal | null)?.aborted, true, 'the engine trees are killed');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(s.exits, [1]);
  assert.equal(s.posted.length, before, 'nothing is posted to a dead parent');
  assert.equal(parentAlive(process.pid), true);
  assert.equal(parentAlive(0), false);
  assert.equal(
    parentAlive(1234, () => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    }),
    false,
  );
  assert.equal(
    parentAlive(1234, () => {
      throw Object.assign(new Error('not yours'), { code: 'EPERM' });
    }),
    true,
  );
});

test('U-WRK-16 a runner that cannot write because the disk is full fails with disk-full', async () => {
  for (const code of ['ENOSPC', 'EDQUOT']) {
    const s = setup([
      {
        id: 'r',
        run: async () => {
          throw Object.assign(new Error(`${code}: cannot write`), { code });
        },
      },
    ]);
    s.loop.handle(run('/s'));
    await s.loop.idle();
    const r = result(s.posted)[0];
    assert.ok(r && !r.ok);
    assert.equal(r.error.code, 'disk-full');
  }
});

test('U-WRK-17 a preview request is answered with the same id; any failure is ok: false', async () => {
  const posted: WorkerToMain[] = [];
  const image = new Uint8Array([1]);
  const loop = createWorkerLoop({
    runners: [],
    post: (m) => posted.push(m),
    exit: () => {},
    preview: async (path, page) => {
      if (path !== INPUT) throw new Error('unexpected');
      return { pages: page, image };
    },
  });
  loop.handle({ type: 'preview', id: 7, path: INPUT, page: 2 });
  loop.handle({ type: 'preview', id: 8, path: `${INPUT}.missing`, page: 1 });
  while (posted.length < 2) await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    posted.sort((a, b) => ('id' in a && 'id' in b ? a.id - b.id : 0)),
    [
      { type: 'preview-result', id: 7, ok: true, pages: 2, image },
      { type: 'preview-result', id: 8, ok: false },
    ],
  );
});
