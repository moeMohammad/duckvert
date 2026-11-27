import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../tests/helpers/temp.ts';
import { createLogger } from './log.ts';

const fixed = () => new Date('2026-11-27T10:00:00.000Z');

test('U-LOG-01 lines are appended with timestamp and level', async (t) => {
  const dir = await tempDir(t);
  const log = createLogger({ dir, now: fixed });
  log.info('first');
  log.error('second', { a: 1 });
  const text = readFileSync(join(dir, 'main.log'), 'utf8');
  assert.equal(
    text,
    '2026-11-27T10:00:00.000Z INFO  first\n2026-11-27T10:00:00.000Z ERROR second {"a":1}\n',
  );
});

test('U-LOG-02 the file rotates once at the size limit and the older rotation is replaced', async (t) => {
  const dir = await tempDir(t);
  const log = createLogger({ dir, now: fixed, maxBytes: 200 });
  for (let i = 0; i < 20; i++) log.info(`line ${i} ${'x'.repeat(20)}`);
  const main = join(dir, 'main.log');
  const rotated = `${main}.1`;
  assert.ok(statSync(main).size <= 200);
  assert.ok(statSync(rotated).size <= 200);
  assert.match(readFileSync(main, 'utf8'), /line 19/);
  assert.doesNotMatch(readFileSync(rotated, 'utf8'), /line 0 /);
});

test('U-LOG-03 an unwritable log folder does not crash the app', async (t) => {
  const dir = await tempDir(t);
  const blocker = join(dir, 'file-not-folder');
  writeFileSync(blocker, 'x');
  const log = createLogger({ dir: join(blocker, 'logs'), now: fixed });
  assert.doesNotThrow(() => {
    log.info('one');
    log.warn('two');
  });
});

test('U-LOG-04 binary data is logged as its length only', async (t) => {
  const dir = await tempDir(t);
  const log = createLogger({ dir, now: fixed });
  const secret = Buffer.from('TOP-SECRET-CONTENT');
  log.info('read', { data: secret, nested: [new Uint8Array(7)] });
  const text = readFileSync(join(dir, 'main.log'), 'utf8');
  assert.ok(!text.includes('TOP-SECRET'));
  assert.match(text, /<18 bytes>/);
  assert.match(text, /<7 bytes>/);
});
