import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type OptionField, validateOptions, visibleValues } from './options.ts';

const FIELDS: OptionField[] = [
  {
    key: 'mode',
    label: 'Mode',
    kind: 'enum',
    choices: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ],
    default: 'a',
  },
  { key: 'quality', label: 'Quality', kind: 'number', min: 1, max: 100, step: 1, default: 82 },
  { key: 'ratio', label: 'Ratio', kind: 'number', min: 0, max: 1, step: 0.1, default: 0.5 },
  { key: 'lossless', label: 'Lossless', kind: 'boolean', default: false },
  { key: 'maxBytes', label: 'Max size', kind: 'size', default: null },
  { key: 'pages', label: 'Pages', kind: 'text', pattern: '[0-9, -]*', default: '' },
  { key: 'bg', label: 'Background', kind: 'color', default: '#ffffff' },
  {
    key: 'onlyB',
    label: 'Only B',
    kind: 'number',
    min: 0,
    max: 10,
    step: 1,
    default: 3,
    showIf: { key: 'mode', equals: 'b' },
  },
];

function ok(raw: unknown) {
  const r = validateOptions(FIELDS, raw);
  assert.ok(r.ok, JSON.stringify(r));
  return r.values;
}
function bad(raw: unknown) {
  const r = validateOptions(FIELDS, raw);
  assert.equal(r.ok, false);
  return r.ok ? {} : r.errors;
}

test('U-OPT-01 missing keys get defaults for each kind', () => {
  assert.deepEqual(ok({}), {
    mode: 'a',
    quality: 82,
    ratio: 0.5,
    lossless: false,
    maxBytes: null,
    pages: '',
    bg: '#ffffff',
    onlyB: 3,
  });
});

test('U-OPT-02 unknown keys are rejected with the key named', () => {
  const errors = bad({ qualty: 5 });
  assert.ok(Object.hasOwn(errors, 'qualty'));
  assert.match(errors.qualty ?? '', /qualty/);
});

test('U-OPT-03 numbers are clamped and snapped to the step', () => {
  assert.equal(ok({ quality: 0 }).quality, 1);
  assert.equal(ok({ quality: 1000 }).quality, 100);
  assert.equal(ok({ quality: 41.6 }).quality, 42);
  assert.equal(ok({ ratio: 0.34 }).ratio, 0.3);
  assert.equal(ok({ ratio: 0.36 }).ratio, 0.4);
});

test('U-OPT-04 wrong types are rejected for each kind', () => {
  assert.ok('quality' in bad({ quality: '50' }));
  assert.ok('lossless' in bad({ lossless: 1 }));
  assert.ok('mode' in bad({ mode: 1 }));
  assert.ok('maxBytes' in bad({ maxBytes: '10MB' }));
  assert.ok('pages' in bad({ pages: 3 }));
  assert.ok('bg' in bad({ bg: 0xffffff }));
  assert.ok('quality' in bad({ quality: Number.NaN }));
});

test('U-OPT-05 enum rejects a value not in choices', () => {
  assert.ok('mode' in bad({ mode: 'c' }));
});

test('U-OPT-06 size accepts null and positive integers only', () => {
  assert.equal(ok({ maxBytes: null }).maxBytes, null);
  assert.equal(ok({ maxBytes: 1024 }).maxBytes, 1024);
  for (const v of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.ok('maxBytes' in bad({ maxBytes: v }), String(v));
  }
});

test('U-OPT-07 text with a pattern rejects a non-matching value', () => {
  assert.equal(ok({ pages: '1-3, 7' }).pages, '1-3, 7');
  assert.ok('pages' in bad({ pages: 'abc' }));
});

test('U-OPT-08 color accepts #rgb and #rrggbb only', () => {
  assert.equal(ok({ bg: '#FFF' }).bg, '#fff');
  assert.equal(ok({ bg: '#a0b1c2' }).bg, '#a0b1c2');
  for (const v of ['fff', '#ffff', '#gggggg', 'red', '#ffffffff'])
    assert.ok('bg' in bad({ bg: v }), v);
});

test('U-OPT-09 a field hidden by showIf is ignored and gets its default', () => {
  assert.equal(ok({ onlyB: 9 }).onlyB, 3);
  assert.equal(ok({ mode: 'b', onlyB: 9 }).onlyB, 9);
  assert.deepEqual(Object.keys(visibleValues(FIELDS, ok({}))).includes('onlyB'), false);
});

test('U-OPT-12 input that is not an object is rejected without throwing', () => {
  for (const raw of [null, undefined, [], 'x', 5, true]) {
    assert.doesNotThrow(() => validateOptions(FIELDS, raw));
    assert.equal(validateOptions(FIELDS, raw).ok, false);
  }
});
