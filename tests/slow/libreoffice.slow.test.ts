// [slow] The real LibreOffice download from the pinned URL, verified and unpacked into a
// private folder, then a real conversion. Set DUCKVERT_LO_CACHE to keep the result between runs
// (other tests can then use it with DUCKVERT_TEST_SOFFICE).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createInstaller } from '../../src/main/engines/libreoffice/install.ts';
import { parseLibreOfficeLock } from '../../src/main/engines/lock.ts';
import { REPO_ROOT } from '../helpers/paths.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

const platformKey = `${process.platform}-${process.arch}`;

test(`[slow] real LibreOffice download, verify, unpack and self-test on ${platformKey}`, {
  timeout: 3_600_000,
}, async (t) => {
  const lock = parseLibreOfficeLock(
    JSON.parse(readFileSync(join(REPO_ROOT, 'engines.lock.json'), 'utf8')),
    platformKey,
  );
  assert.ok(lock.ok, lock.ok ? '' : lock.error);
  if (!lock.ok) return;
  const userData = process.env.DUCKVERT_LO_CACHE
    ? resolve(process.env.DUCKVERT_LO_CACHE)
    : await tempDir(t);
  mkdirSync(userData, { recursive: true });
  const installer = createInstaller({ pinned: lock.value, userData, platform: process.platform });
  const phases: string[] = [];
  const started = Date.now();
  const result = await installer.install((p) => {
    if (phases.at(-1) !== p.phase) phases.push(p.phase);
  }, new AbortController().signal);
  t.diagnostic(
    `installed ${result.version} at ${result.path} in ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );
  assert.deepEqual(phases, ['download', 'verify', 'extract', 'test']);
  assert.match(result.version, /^\d+\.\d+/);
  const dir = await tempDir(t);
  const doc = join(dir, 'note.txt');
  writeFileSync(doc, 'Real LibreOffice conversion\n');
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: doc, format: 'txt' }],
      to: 'pdf',
      options: {},
      outputDir: null,
    },
    dir,
    {
      engines: { soffice: result.path, loProfileDir: join(dir, 'profile') },
      libreoffice: {
        available: async () => ({ soffice: result.path, profileDir: join(dir, 'profile') }),
        requestInstall: () => {},
      },
    },
  );
  assert.equal(job.status, 'done', JSON.stringify(job.error));
});
