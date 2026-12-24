import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from '../../tests/helpers/paths.ts';
import { lazyRunner } from './runners.ts';
import type { RunContext, RunRequest } from './types.ts';

test('U-WRK-14 a cancel while a runner is loading stops the job before the runner starts', async () => {
  const controller = new AbortController();
  let started = false;
  const runner = lazyRunner('r', async () => {
    controller.abort();
    return {
      id: 'r',
      run: async () => {
        started = true;
        return { outputs: [], warnings: [] };
      },
    };
  });
  const ctx = { signal: controller.signal } as RunContext;
  await assert.rejects(runner.run({} as RunRequest, ctx), { code: 'cancelled' });
  assert.equal(started, false);
});

test('U-WRK-15 starting a worker loads no conversion library', () => {
  const url = pathToFileURL(join(REPO_ROOT, 'src', 'converters', 'runners.ts')).href;
  // sharp is CommonJS, so once loaded it shows up in the module cache.
  const code = `
    import { createRequire } from 'node:module';
    const { RUNNERS } = await import(${JSON.stringify(url)});
    const cache = createRequire(${JSON.stringify(url)}).cache;
    const sharp = () => Object.keys(cache).some((p) => /[\\\\/]node_modules[\\\\/]sharp[\\\\/]/.test(p));
    const before = sharp();
    await RUNNERS.find((r) => r.id === 'image').load();
    console.log(JSON.stringify([before, sharp()]));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [false, true]);
});
