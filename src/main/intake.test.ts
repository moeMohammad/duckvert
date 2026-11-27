import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../tests/helpers/temp.ts';
import type { InspectResult } from '../shared/ipc.ts';
import { inspectPaths } from './inspect.ts';
import { createIntake, pathsFromArgv, startOrHandOver } from './intake.ts';

const fakeInspect = async (paths: string[]): Promise<InspectResult> => ({
  files: paths.map((p) => ({ path: p, name: p, bytes: 1, format: 'png', category: 'image' })),
  truncated: false,
});

test('U-INT-01 arguments: the executable, the app path and flags are dropped; the rest are paths', () => {
  const abs = resolve('/files/a.png');
  assert.deepEqual(
    pathsFromArgv(['/opt/Duckvert/duckvert', '--no-sandbox', abs, '-psn_0_123'], {
      cwd: '/',
      defaultApp: false,
    }),
    [abs],
  );
  // Development run: electron <flags> <app path> <files>
  assert.deepEqual(
    pathsFromArgv(['/x/electron', '--inspect=0', '/repo', abs, '--allow-file-access'], {
      cwd: '/',
      defaultApp: true,
    }),
    [abs],
  );
  assert.deepEqual(pathsFromArgv(['/opt/duckvert'], { cwd: '/', defaultApp: false }), []);
});

test('U-INT-02 relative paths resolve against the launching process working folder', () => {
  const cwd = resolve('/home/u/pictures');
  assert.deepEqual(
    pathsFromArgv(['exe', 'a.png', join('sub', 'b.png')], { cwd, defaultApp: false }),
    [join(cwd, 'a.png'), join(cwd, 'sub', 'b.png')],
  );
});

test('U-INT-03 a file named --help.png passed as an absolute path is accepted', () => {
  const p = resolve('/files/--help.png');
  assert.deepEqual(pathsFromArgv(['exe', p], { cwd: '/', defaultApp: false }), [p]);
});

test('U-INT-04 twenty launches within 300 ms make one batch, in order, without duplicates', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const batches: string[][] = [];
  const intake = createIntake({
    inspect: fakeInspect,
    deliver: (r) => batches.push(r.files.map((f) => f.path)),
    now: () => Date.now(),
  });
  intake.ready();
  const paths = Array.from({ length: 20 }, (_, i) => `/f/${i}.png`);
  for (const p of paths) {
    intake.add([p]);
    t.mock.timers.tick(10);
  }
  intake.add([paths[3] ?? '']);
  t.mock.timers.tick(300);
  t.mock.timers.reset();
  await intake.settled();
  assert.deepEqual(batches, [paths]);
});

test('U-INT-05 launches 400 ms apart make two batches', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const batches: string[][] = [];
  const intake = createIntake({
    inspect: fakeInspect,
    deliver: (r) => batches.push(r.files.map((f) => f.path)),
  });
  intake.ready();
  intake.add(['/a.png']);
  t.mock.timers.tick(400);
  t.mock.timers.reset();
  await intake.settled();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  intake.add(['/b.png']);
  t.mock.timers.tick(400);
  t.mock.timers.reset();
  await intake.settled();
  assert.deepEqual(batches, [['/a.png'], ['/b.png']]);
});

test('U-INT-06 files that arrive before the renderer is ready are held until it signals', async () => {
  const batches: string[][] = [];
  const intake = createIntake({
    inspect: fakeInspect,
    deliver: (r) => batches.push(r.files.map((f) => f.path)),
    delayMs: 1,
  });
  intake.add(['/early.png']);
  await intake.settled();
  assert.deepEqual(batches, []);
  intake.ready();
  assert.deepEqual(batches, [['/early.png']]);
  // A reload holds again.
  intake.notReady();
  intake.add(['/later.png']);
  await intake.settled();
  assert.equal(batches.length, 1);
  intake.ready();
  assert.deepEqual(batches.at(-1), ['/later.png']);
});

test('U-INT-07 open-file events before the app is ready are collected', async () => {
  // main registers open-file in will-finish-launching and calls add(); the intake needs nothing
  // from Electron to collect them.
  const batches: string[][] = [];
  const intake = createIntake({
    inspect: fakeInspect,
    deliver: (r) => batches.push(r.files.map((f) => f.path)),
    delayMs: 1,
  });
  intake.add(['/Users/u/a.heic']);
  intake.add(['/Users/u/b.mov']);
  await intake.settled();
  intake.ready();
  assert.deepEqual(batches, [['/Users/u/a.heic', '/Users/u/b.mov']]);
});

test('U-INT-08 paths that do not exist are reported as unsupported entries', async (t) => {
  const dir = await tempDir(t);
  const missing = join(dir, 'gone.png');
  const batches: InspectResult[] = [];
  const intake = createIntake({
    inspect: (p) => inspectPaths(p),
    deliver: (r) => batches.push(r),
    delayMs: 1,
  });
  intake.ready();
  intake.add([missing]);
  await intake.settled();
  const f = batches[0]?.files[0];
  assert.equal(f?.path, missing);
  assert.equal(f?.format, null);
  assert.ok((f?.reason ?? '').length > 5);
});

test('U-INT-09 without the single-instance lock the app quits and makes no window', () => {
  const calls: string[] = [];
  const first = startOrHandOver({
    lock: () => false,
    quit: () => calls.push('quit'),
    start: () => calls.push('start'),
  });
  assert.equal(first, false);
  assert.deepEqual(calls, ['quit']);
  assert.equal(
    startOrHandOver({
      lock: () => true,
      quit: () => calls.push('quit'),
      start: () => calls.push('start'),
    }),
    true,
  );
  assert.deepEqual(calls, ['quit', 'start']);
});
