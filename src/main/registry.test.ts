import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESCRIPTORS } from '../converters/descriptors.ts';
import { expandRoute } from '../converters/types.ts';
import { FORMATS } from '../shared/formats.ts';
import { ConvertError, type Op } from '../shared/jobs.ts';
import { validateOptions } from '../shared/options.ts';
import { createRegistry } from './registry.ts';

const registry = createRegistry(DESCRIPTORS);
/** Every (op, from, to, converter) covered by the descriptors. */
const EXPANDED = DESCRIPTORS.flatMap((d) =>
  d.routes.flatMap((r) => expandRoute(r).map((e) => ({ ...e, converterId: d.id }))),
);
/** A valid input list for an expanded route: merge routes take at least two files. */
const inputsFor = (e: { op: Op; from: string }) => (e.op === 'merge' ? [e.from, e.from] : [e.from]);
const registered = new Set(DESCRIPTORS.map((d) => d.id));

// One sample per row of CONVERSIONS.md: [op, from formats, to, converter, milestone that adds it].
const SAMPLES: [Op, string[], string, string, string][] = [
  ['convert', ['png'], 'jpg', 'image', 'M1'],
  ['convert', ['heic'], 'png', 'image', 'M1'],
  ['convert', ['svg'], 'webp', 'image', 'M1'],
  ['convert', ['bmp'], 'ico', 'image', 'M1'],
  ['compress', ['jpg'], 'jpg', 'image', 'M1'],
  ['compress', ['png'], 'png', 'image', 'M1'],
  ['convert', ['mkv'], 'mp4', 'video', 'M2'],
  ['convert', ['wmv'], 'webm', 'video', 'M2'],
  ['convert', ['mp4'], 'mp3', 'video', 'M2'],
  ['compress', ['mp4'], 'mp4', 'video', 'M2'],
  ['convert', ['mp4'], 'gif', 'gif', 'M2'],
  ['convert', ['gif'], 'mp4', 'gif', 'M2'],
  ['compress', ['gif'], 'gif', 'gif', 'M2'],
  ['convert', ['flac'], 'mp3', 'audio', 'M2'],
  ['convert', ['wma'], 'opus', 'audio', 'M2'],
  ['compress', ['mp3'], 'mp3', 'audio', 'M2'],
  ['convert', ['docx'], 'pdf', 'office', 'M3'],
  ['convert', ['xls'], 'csv', 'office', 'M3'],
  ['convert', ['pptx'], 'odp', 'office', 'M3'],
  ['convert', ['png'], 'pdf', 'pdf-from-images', 'M4'],
  ['merge', ['png', 'jpg'], 'pdf', 'pdf-from-images', 'M4'],
  ['merge', ['pdf', 'pdf'], 'pdf', 'pdf-merge', 'M4'],
  ['split', ['pdf'], 'pdf', 'pdf-split', 'M4'],
  ['compress', ['pdf'], 'pdf', 'pdf-compress', 'M6'],
  ['convert', ['pdf'], 'png', 'pdf-to-images', 'M4'],
  ['convert', ['pdf'], 'txt', 'pdf-to-text', 'M4'],
  ['convert', ['pdf'], 'docx', 'office', 'M4'],
  ['convert', ['md'], 'html', 'markup', 'M5'],
  ['convert', ['html'], 'pdf', 'markup', 'M5'],
  ['convert', ['md'], 'docx', 'markup', 'M5'],
  ['convert', ['csv'], 'json', 'data', 'M5'],
  ['convert', ['xlsx'], 'csv', 'data', 'M5'],
  ['convert', ['yaml'], 'xlsx', 'data', 'M5'],
];

test('U-REG-01 no duplicate (op, from, to) across all descriptors', () => {
  const seen = new Map<string, string>();
  for (const e of EXPANDED) {
    const key = `${e.op}:${e.from}>${e.to}`;
    assert.ok(!seen.has(key), `${key} claimed by ${seen.get(key)} and ${e.converterId}`);
    seen.set(key, e.converterId);
  }
});

test('U-REG-02 every descriptor has a runner with the same id, and the reverse', async () => {
  const { RUNNERS } = await import('../converters/runners.ts');
  assert.deepEqual(RUNNERS.map((r) => r.id).sort(), DESCRIPTORS.map((d) => d.id).sort());
  // Runners load on first use, so check that each entry loads the runner it is named after.
  for (const r of RUNNERS) assert.equal((await r.load()).id, r.id);
});

for (const [op, from, to, converter, milestone] of SAMPLES) {
  test(`U-REG-03 ${op} ${from.join('+')} → ${to} resolves to ${converter}`, {
    skip: registered.has(converter) ? false : `converter ${converter} arrives in ${milestone}`,
  }, () => {
    assert.equal(registry.resolve(op, from, to).descriptor.id, converter);
  });
}

test('U-REG-04 an unsupported pair gives unsupported-route', () => {
  assert.throws(
    () => registry.resolve('convert', ['png'], 'mp3'),
    (e) => e instanceof ConvertError && e.code === 'unsupported-route',
  );
  assert.throws(
    () => registry.resolve('convert', ['png'], 'png'),
    (e) => e instanceof ConvertError,
  );
});

test('U-REG-05 arity is enforced', () => {
  assert.throws(() => registry.resolve('convert', ['png', 'png'], 'jpg'));
  assert.throws(() => registry.resolve('convert', [], 'jpg'));
  if (registered.has('pdf-merge')) {
    assert.throws(() => registry.resolve('merge', ['pdf'], 'pdf'));
    assert.throws(() => registry.resolve('merge', ['pdf', 'docx'], 'pdf'));
  }
});

test('U-REG-06 compress requires the target to equal the input format', () => {
  assert.equal(registry.resolve('compress', ['jpg'], 'jpg').descriptor.id, 'image');
  assert.throws(() => registry.resolve('compress', ['jpg'], 'webp'));
});

test('U-REG-07 lane: markup → docx is office, markup → pdf is light', {
  skip: registered.has('markup') ? false : 'markup arrives in M5',
}, () => {
  assert.equal(registry.resolve('convert', ['md'], 'docx').lane, 'office');
  assert.equal(registry.resolve('convert', ['md'], 'pdf').lane, 'light');
});

test('U-REG-08 needsEngine is true exactly for LibreOffice routes', () => {
  for (const e of EXPANDED) {
    const r = registry.resolve(e.op, inputsFor(e), e.to);
    const expected = e.converterId === 'office' || (e.converterId === 'markup' && e.to === 'docx');
    assert.equal(r.needsEngine, expected, `${e.op} ${e.from}>${e.to}`);
    assert.equal(r.lane === 'office', expected, `lane of ${e.op} ${e.from}>${e.to}`);
  }
});

test('U-REG-09 read-only formats never appear as targets', () => {
  const readOnly = Object.values(FORMATS)
    .filter((f) => f.readOnly)
    .map((f) => f.id);
  assert.ok(
    readOnly.includes('heic') &&
      readOnly.includes('svg') &&
      readOnly.includes('wma') &&
      readOnly.includes('flv'),
  );
  for (const e of EXPANDED) assert.ok(!readOnly.includes(e.to), `${e.from} → ${e.to}`);
});

test('U-FMT-06 every format id used by a descriptor exists in the catalogue', () => {
  for (const d of DESCRIPTORS) {
    for (const r of d.routes)
      for (const f of [...r.from, ...r.to])
        assert.ok(FORMATS[f], `${d.id} uses unknown format ${f}`);
  }
});

test('U-OPT-10 every route: unique keys, defaults valid, showIf refers to existing keys', () => {
  for (const e of EXPANDED) {
    const r = registry.resolve(e.op, inputsFor(e), e.to);
    const fields = r.descriptor.options(r.resolved);
    const keys = fields.map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length, `duplicate keys on ${e.op} ${e.from}>${e.to}`);
    for (const f of fields)
      if (f.showIf) assert.ok(keys.includes(f.showIf.key), `${f.key} showIf ${f.showIf.key}`);
    assert.ok(validateOptions(fields, {}).ok, `defaults invalid on ${e.op} ${e.from}>${e.to}`);
  }
});

// Lossy targets per CONVERSIONS.md "Max file size" rows (and every Compress route).
const SIZE_TARGETS: Record<string, string[]> = {
  image: ['jpg', 'webp', 'avif', 'png', 'gif'],
  video: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'mp3', 'm4a', 'aac', 'ogg', 'opus'],
  gif: ['gif'],
  audio: ['mp3', 'm4a', 'aac', 'ogg', 'opus'],
};

test('U-OPT-11 lossy routes expose maxBytes of kind size; lossless-only routes do not', () => {
  for (const e of EXPANDED) {
    const r = registry.resolve(e.op, inputsFor(e), e.to);
    const field = r.descriptor.options(r.resolved).find((f) => f.key === 'maxBytes');
    const expected =
      e.op === 'compress'
        ? e.to !== 'flac'
        : (SIZE_TARGETS[e.converterId]?.includes(e.to) ?? false);
    assert.equal(Boolean(field), expected, `${e.converterId} ${e.op} ${e.from}>${e.to}`);
    if (field) assert.equal(field.kind, 'size');
  }
});
