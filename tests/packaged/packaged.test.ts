import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readFuses } from '../helpers/fuses.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { killTreeAndWait, waitFor } from '../helpers/process.ts';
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
  try {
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
  } finally {
    // Before the user-data folder is removed: Electron's helper processes still write to it.
    await killTreeAndWait(child);
  }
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

test('S-09 the packaged app refuses ELECTRON_RUN_AS_NODE and --inspect', {
  skip: app ? false : NOT_BUILT,
}, async (t) => {
  if (!app) return;
  const { createConnection } = await import('node:net');
  const userData = await tempDir(t);
  // As plain Node, this would run the script and exit at once, without writing a log.
  const asNode = spawn(app.executable, ['-e', '0'], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DUCKVERT_USER_DATA: userData,
      XDG_DATA_HOME: join(userData, 'xdg'),
    },
    stdio: 'ignore',
  });
  try {
    const log = join(userData, 'logs', 'main.log');
    const started = await waitFor(
      () => existsSync(log) && readFileSync(log, 'utf8').includes('starting'),
      30_000,
      200,
    );
    assert.ok(started, 'the app started as the app');
  } finally {
    // The whole tree, awaited: on Windows ChildProcess.kill leaves Electron running.
    await killTreeAndWait(asNode);
  }

  const port = 9339;
  const data2 = await tempDir(t);
  const inspect = spawn(app.executable, [`--inspect=127.0.0.1:${port}`], {
    env: { ...process.env, DUCKVERT_USER_DATA: data2, XDG_DATA_HOME: join(data2, 'xdg') },
    stdio: 'ignore',
  });
  try {
    const log2 = join(data2, 'logs', 'main.log');
    const started = await waitFor(
      () => existsSync(log2) && readFileSync(log2, 'utf8').includes('starting'),
      30_000,
      200,
    );
    assert.ok(started);
    const listening = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 5000);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    assert.equal(listening, false, 'an inspector port is open');
  } finally {
    await killTreeAndWait(inspect);
  }
});
