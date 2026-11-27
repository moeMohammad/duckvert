import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFuses } from '../helpers/fuses.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { waitFor } from '../helpers/process.ts';
import { tempDir } from '../helpers/temp.ts';
import { findPackagedApp, NOT_BUILT } from './packaged-app.ts';

const app = findPackagedApp();
const version = (
  JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }
).version;

test('K-01 the packaged app starts and reports its version', {
  skip: app ? false : NOT_BUILT,
}, async (t) => {
  if (!app) return;
  const userData = await tempDir(t);
  const child = spawn(app.executable, [], {
    // The packaged app adds its right-click entry on first start: under a throw-away folder.
    env: { ...process.env, DUCKVERT_USER_DATA: userData, XDG_DATA_HOME: join(userData, 'xdg') },
    stdio: 'ignore',
  });
  t.after(() => {
    child.kill('SIGKILL');
  });
  const log = join(userData, 'logs', 'main.log');
  const started = await waitFor(
    () => existsSync(log) && readFileSync(log, 'utf8').includes(`Duckvert ${version} starting`),
    30_000,
    200,
  );
  assert.ok(started, `no start-up line in ${log}`);
  assert.match(readFileSync(log, 'utf8'), /"packaged":true/);
  const windowUp = await waitFor(
    () => readFileSync(log, 'utf8').includes('window created'),
    30_000,
    200,
  );
  assert.ok(windowUp, 'window was not created');
});

test('K-05 the fuses have the documented values', { skip: app ? false : NOT_BUILT }, () => {
  if (!app) return;
  const fuses = readFuses(app.fuseBinary);
  assert.equal(fuses.RunAsNode, 'off');
  assert.equal(fuses.EnableNodeOptionsEnvironmentVariable, 'off');
  assert.equal(fuses.EnableNodeCliInspectArguments, 'off');
  assert.equal(fuses.OnlyLoadAppFromAsar, 'on');
  assert.equal(fuses.EnableEmbeddedAsarIntegrityValidation, 'on');
});
