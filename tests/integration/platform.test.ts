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
