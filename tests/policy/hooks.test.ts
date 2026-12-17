import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTestHooks } from '../../src/main/test-hooks.ts';
import { sourceFiles } from './sources.ts';

const env = {
  DUCKVERT_USER_DATA: '/tmp/ud',
  DUCKVERT_TEST_LO: 'missing',
  DUCKVERT_TEST_LOCK: '/tmp/lock.json',
  DUCKVERT_TEST_UPDATE_URL: 'http://127.0.0.1:1/latest',
  DUCKVERT_TEST_UPDATE_KEY: 'a2V5',
};

test('P-HOOK-01 test-only environment variables are ignored when packaged', () => {
  const packaged = readTestHooks(env, true);
  assert.equal(packaged.userData, '/tmp/ud');
  assert.equal(packaged.libreoffice, null);
  assert.equal(packaged.lockFile, null);
  assert.equal(packaged.update, null, 'a packaged app always checks the real release service');
  const dev = readTestHooks(env, false);
  assert.deepEqual(dev.libreoffice, { mode: 'missing' });
  assert.equal(dev.lockFile, '/tmp/lock.json');
  assert.deepEqual(dev.update, { apiUrl: 'http://127.0.0.1:1/latest', publicKey: 'a2V5' });
  assert.deepEqual(
    readTestHooks({ ...env, DUCKVERT_TEST_LO: '/opt/lo/soffice' }, false).libreoffice,
    {
      mode: 'path',
      path: '/opt/lo/soffice',
    },
  );
  // No other file may read the hooks directly and bypass the packaged check.
  for (const file of sourceFiles()) {
    if (file.isTest || file.rel === 'src/main/test-hooks.ts') continue;
    assert.ok(!/DUCKVERT_TEST_/.test(file.text), `${file.rel} reads a test hook directly`);
  }
});
