import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invalidVariants, VALID_REQUESTS } from '../../tests/helpers/ipc-samples.ts';
import { INVOKE_CHANNELS } from './ipc.ts';
import {
  absolutePath,
  arrayOf,
  MAX_PATH_LENGTH,
  MAX_PATHS,
  object,
  string,
  validateRequest,
} from './validate.ts';

test('U-VAL-01 a correct payload passes for every channel', () => {
  for (const channel of INVOKE_CHANNELS) {
    const r = validateRequest(channel, VALID_REQUESTS[channel]);
    assert.ok(r.ok, `${channel}: ${r.ok ? '' : r.error}`);
  }
});

test('U-VAL-02 malformed payloads are rejected for every channel', () => {
  for (const channel of INVOKE_CHANNELS) {
    for (const bad of invalidVariants(VALID_REQUESTS[channel])) {
      const r = validateRequest(channel, bad);
      assert.equal(r.ok, false, `${channel} accepted ${JSON.stringify(bad)}`);
    }
  }
});

test('U-VAL-03 path fields reject empty, relative, NUL and over-long strings', () => {
  for (const bad of [
    '',
    'relative/file.png',
    './x',
    '/a\0b',
    `/${'a'.repeat(MAX_PATH_LENGTH)}`,
    5,
  ]) {
    assert.equal(absolutePath(bad).ok, false, JSON.stringify(bad).slice(0, 40));
  }
  for (const good of [
    '/home/u/a.png',
    'C:\\Users\\u\\a.png',
    'D:/x.png',
    '\\\\server\\share\\a.png',
  ]) {
    assert.ok(absolutePath(good).ok, good);
  }
});

test('U-VAL-04 array fields reject more than the stated maximum', () => {
  const guard = arrayOf(absolutePath, MAX_PATHS);
  assert.ok(guard(Array.from({ length: MAX_PATHS }, (_, i) => `/f${i}`)).ok);
  assert.equal(guard(Array.from({ length: MAX_PATHS + 1 }, (_, i) => `/f${i}`)).ok, false);
});

test('U-VAL-05 guards never throw', () => {
  const nasty: unknown[] = [
    Object.create(null),
    new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('boom');
        },
      },
    ),
    Symbol('s'),
    () => 1,
    BigInt(1),
  ];
  for (const channel of INVOKE_CHANNELS) {
    for (const value of nasty) assert.doesNotThrow(() => validateRequest(channel, value));
  }
  const g = object({ a: string });
  for (const value of nasty) assert.doesNotThrow(() => g(value));
});

test('U-VAL-06 __proto__ and constructor keys do not alter prototypes', () => {
  const g = object({ a: string }, ['a']);
  const payload = JSON.parse('{"__proto__": {"polluted": true}, "a": "x"}');
  const r = g(payload);
  assert.equal(r.ok, false);
  const r2 = g(JSON.parse('{"constructor": {"prototype": {"polluted": true}}}'));
  assert.equal(r2.ok, false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const ok = g({ a: 'x' });
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(Object.getPrototypeOf(ok.value), Object.prototype);
});

test('U-VAL-07 a page list holds only numbers, ranges and commas, and a page number is a positive integer', () => {
  const merge = (pages: unknown) =>
    validateRequest('jobs:enqueue', {
      specs: [
        {
          op: 'merge',
          inputs: [{ path: '/a.pdf', format: 'pdf', pages }],
          to: 'pdf',
          options: {},
          outputDir: null,
        },
      ],
    }).ok;
  for (const good of ['1', '3,1-2', '10-']) assert.ok(merge(good), good);
  for (const bad of ['', 'one', '1;2', 5, null, '1,'.repeat(60_000)]) {
    assert.equal(merge(bad), false, String(bad).slice(0, 20));
  }
  const preview = (page: unknown) => validateRequest('pdf:preview', { path: '/a.pdf', page }).ok;
  assert.ok(preview(1));
  for (const bad of [0, -1, 1.5, Number.NaN, '1', null]) assert.equal(preview(bad), false);
});
