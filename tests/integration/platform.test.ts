// X-…: tests that only make sense on one OS. Each is skipped elsewhere with the reason.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { run } from '../../src/converters/lib/spawn.ts';
import { ConvertError } from '../../src/shared/jobs.ts';
import { FFMPEG } from '../helpers/engines.ts';
import { processAlive, waitFor } from '../helpers/process.ts';

async function killMidEncode(): Promise<{ pid: number; ms: number }> {
  const controller = new AbortController();
  let pid = 0;
  const p = run(
    FFMPEG.ffmpeg,
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=1280x720:r=30:d=60',
      '-c:v',
      'libx264',
      '-preset',
      'slower',
      '-f',
      'null',
      process.platform === 'win32' ? 'NUL' : '/dev/null',
    ],
    {
      signal: controller.signal,
      onSpawn: (id) => {
        pid = id;
      },
    },
  );
  await new Promise((r) => setTimeout(r, 500));
  const started = Date.now();
  controller.abort();
  await assert.rejects(p, (e) => e instanceof ConvertError && e.code === 'cancelled');
  return { pid, ms: Date.now() - started };
}

test('X-LNX-01 process-group kill removes ffmpeg', {
  skip: process.platform !== 'linux' ? 'Linux only' : false,
}, async () => {
  const { pid, ms } = await killMidEncode();
  assert.ok(await waitFor(() => !processAlive(pid), 2000));
  assert.ok(ms < 2000, `${ms} ms`);
});

test('X-WIN-02 taskkill removes the ffmpeg process tree', {
  skip: process.platform !== 'win32' ? 'Windows only' : false,
}, async () => {
  const { pid, ms } = await killMidEncode();
  assert.ok(await waitFor(() => !processAlive(pid), 2000));
  assert.ok(ms < 2000, `${ms} ms`);
});

test('X-MAC-02 bundled ffmpeg and ffprobe are signed and run on arm64', {
  skip: process.platform !== 'darwin' ? 'macOS only' : false,
}, () => {
  for (const bin of [FFMPEG.ffmpeg, FFMPEG.ffprobe]) {
    const sig = spawnSync('codesign', ['--verify', '--verbose', bin], { encoding: 'utf8' });
    assert.equal(sig.status, 0, sig.stderr);
    const file = spawnSync('file', [bin], { encoding: 'utf8' });
    assert.match(file.stdout, /arm64/);
    assert.equal(spawnSync(bin, ['-version']).status, 0);
  }
  assert.ok(readFileSync(FFMPEG.ffmpeg).length > 0);
});

test('R-08 cancel latency for ffmpeg is under 2 s', async (t) => {
  const { pid, ms } = await killMidEncode();
  t.diagnostic(`R-08 ffmpeg cancel ${ms} ms`);
  assert.ok(ms < 2000);
  assert.ok(await waitFor(() => !processAlive(pid), 2000));
});

test('X-LNX-03 the Linux entry is written under XDG_DATA_HOME and removed again', {
  skip: process.platform !== 'linux' ? 'Linux only' : false,
}, async (t) => {
  const { mkdirSync, existsSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tempDir } = await import('../helpers/temp.ts');
  const { createShellIntegration } = await import('../../src/main/shell-integration/index.ts');
  const { linuxPaths } = await import('../../src/main/shell-integration/linux.ts');
  const data = await tempDir(t);
  for (const d of ['dolphin', 'nautilus', 'nemo']) mkdirSync(join(data, d));
  const integration = createShellIntegration({
    platform: process.platform,
    env: { XDG_DATA_HOME: data },
    home: '/nonexistent-home',
    execPath: process.execPath,
  });
  assert.ok(integration);
  await integration.install();
  const paths = Object.values(linuxPaths(data));
  for (const p of paths) assert.ok(existsSync(p), p);
  assert.ok((statSync(linuxPaths(data).nautilus).mode & 0o100) !== 0, 'script is executable');
  // The Nautilus script really runs: with a stand-in executable it receives every selected path.
  const { writeFileSync, chmodSync, readFileSync } = await import('node:fs');
  const fakeExe = join(data, 'fake-duckvert');
  const outFile = join(data, 'args.txt');
  writeFileSync(fakeExe, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${outFile}'\n`);
  chmodSync(fakeExe, 0o755);
  const withFake = createShellIntegration({
    platform: process.platform,
    env: { XDG_DATA_HOME: data },
    home: '/nonexistent-home',
    execPath: fakeExe,
  });
  await withFake?.install();
  const selection = ['/tmp/a b.png', '/tmp/c*.jpg', '/tmp/$HOME.pdf'];
  const r = spawnSync(linuxPaths(data).nautilus, [], {
    env: { ...process.env, NAUTILUS_SCRIPT_SELECTED_FILE_PATHS: `${selection.join('\n')}\n` },
  });
  assert.equal(r.status, 0, String(r.stderr));
  assert.deepEqual(readFileSync(outFile, 'utf8').trim().split('\n'), selection);
  await integration.uninstall();
  for (const p of paths) assert.equal(existsSync(p), false, p);
  assert.equal((await integration.status()).enabled, false);
});
