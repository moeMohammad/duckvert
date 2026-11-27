// [slow] tests: large media. Run with npm run test:slow (nightly and before a release).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FFMPEG } from '../helpers/engines.ts';
import { probeMedia } from '../helpers/probes.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

function makeLarge(file: string, seconds: number, bitrate: string): void {
  const r = spawnSync(
    FFMPEG.ffmpeg,
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=1920x1080:r=30:d=${seconds}`,
      '-f',
      'lavfi',
      '-i',
      `sine=d=${seconds}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      bitrate,
      '-c:a',
      'aac',
      '-shortest',
      file,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
}

test('R-11 [slow] stream copy of a 1 GB mkv → mp4 finishes in under 60 s', {
  timeout: 3_600_000,
}, async (t) => {
  const dir = await tempDir(t);
  if (statfsSync(dir).bavail * statfsSync(dir).bsize < 3 * 1024 ** 3) {
    t.skip('needs 3 GB free in the temp folder');
    return;
  }
  const src = join(dir, 'big.mkv');
  makeLarge(src, 660, '13M');
  const started = Date.now();
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: src, format: 'mkv' }],
      to: 'mp4',
      options: {},
      outputDir: null,
    },
    dir,
  );
  const ms = Date.now() - started;
  t.diagnostic(`R-11 ${ms} ms for ${(probeMedia(src).size / 1024 ** 3).toFixed(2)} GB`);
  assert.equal(job.status, 'done');
  assert.ok(ms < 60_000);
});

test('R-12 [slow] a 2 GB video encode completes with the right duration', {
  timeout: 7_200_000,
}, async (t) => {
  const dir = await tempDir(t);
  if (statfsSync(dir).bavail * statfsSync(dir).bsize < 5 * 1024 ** 3) {
    t.skip('needs 5 GB free in the temp folder');
    return;
  }
  const src = join(dir, 'huge.mp4');
  makeLarge(src, 1200, '13M');
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: src, format: 'mp4' }],
      to: 'mkv',
      options: { copy: false, speed: 'faster' },
      outputDir: null,
    },
    dir,
  );
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  assert.ok(Math.abs(probeMedia(job.outputs[0]?.path ?? '').duration - 1200) < 0.5);
});
