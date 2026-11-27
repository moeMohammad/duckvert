import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { FFMPEG } from '../helpers/engines.ts';

const REQUIRED = [
  'libx264',
  'libx265',
  'libvpx-vp9',
  'libsvtav1',
  'libmp3lame',
  'libopus',
  'libvorbis',
  'aac',
  'flac',
];

test('X-ALL-02 the bundled ffmpeg lists every required encoder', () => {
  assert.ok(existsSync(FFMPEG.ffmpeg), `missing ${FFMPEG.ffmpeg}; run npm run engines:fetch`);
  const r = spawnSync(FFMPEG.ffmpeg, ['-hide_banner', '-encoders'], {
    encoding: 'utf8',
    maxBuffer: 16 << 20,
  });
  assert.equal(r.status, 0, r.stderr);
  const names = new Set(
    r.stdout
      .split('\n')
      .map((l) => /^\s*[A-Z.]{6}\s+(\S+)/.exec(l)?.[1])
      .filter((x): x is string => Boolean(x)),
  );
  for (const encoder of REQUIRED) assert.ok(names.has(encoder), `missing encoder ${encoder}`);
  const probe = spawnSync(FFMPEG.ffprobe, ['-hide_banner', '-version'], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});
