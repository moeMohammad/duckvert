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

// One sample per row of CONVERSIONS.md: [op, from formats, to, converter].
const SAMPLES: [Op, string[], string, string][] = [
  ['convert', ['png'], 'jpg', 'image'],
  ['convert', ['heic'], 'png', 'image'],
  ['convert', ['svg'], 'webp', 'image'],
  ['convert', ['bmp'], 'ico', 'image'],
  ['compress', ['jpg'], 'jpg', 'image'],
  ['compress', ['png'], 'png', 'image'],
  ['convert', ['mkv'], 'mp4', 'video'],
  ['convert', ['wmv'], 'webm', 'video'],
  ['convert', ['mp4'], 'mp3', 'video'],
  ['compress', ['mp4'], 'mp4', 'video'],
  ['convert', ['mp4'], 'gif', 'gif'],
  ['convert', ['gif'], 'mp4', 'gif'],
  ['compress', ['gif'], 'gif', 'gif'],
  ['convert', ['flac'], 'mp3', 'audio'],
  ['convert', ['wma'], 'opus', 'audio'],
  ['compress', ['mp3'], 'mp3', 'audio'],
  ['convert', ['docx'], 'pdf', 'office'],
  ['convert', ['xls'], 'csv', 'office'],
  ['convert', ['pptx'], 'odp', 'office'],
  ['convert', ['png'], 'pdf', 'pdf-from-images'],
  ['merge', ['png', 'jpg'], 'pdf', 'pdf-from-images'],
  ['merge', ['pdf', 'pdf'], 'pdf', 'pdf-merge'],
  ['split', ['pdf'], 'pdf', 'pdf-split'],
  ['compress', ['pdf'], 'pdf', 'pdf-compress'],
  ['convert', ['pdf'], 'png', 'pdf-to-images'],
  ['convert', ['pdf'], 'txt', 'pdf-to-text'],
  ['convert', ['pdf'], 'docx', 'office'],
  ['convert', ['md'], 'html', 'markup'],
  ['convert', ['html'], 'pdf', 'markup'],
  ['convert', ['md'], 'docx', 'markup'],
  ['convert', ['csv'], 'json', 'data'],
  ['convert', ['csv'], 'pdf', 'data'],
  ['convert', ['xlsx'], 'csv', 'data'],
  ['convert', ['yaml'], 'xlsx', 'data'],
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

for (const [op, from, to, converter] of SAMPLES) {
  test(`U-REG-03 ${op} ${from.join('+')} → ${to} resolves to ${converter}`, () => {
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
  assert.throws(() => registry.resolve('merge', ['pdf'], 'pdf'));
  assert.throws(() => registry.resolve('merge', ['pdf', 'docx'], 'pdf'));
});

test('U-REG-06 compress requires the target to equal the input format', () => {
  assert.equal(registry.resolve('compress', ['jpg'], 'jpg').descriptor.id, 'image');
  assert.throws(() => registry.resolve('compress', ['jpg'], 'webp'));
});

test('U-REG-07 lane: markup → docx is office, markup → pdf is light', () => {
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
