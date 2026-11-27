import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionOf, FORMATS, formatFromExtension, getFormat } from './formats.ts';

const CATALOGUE_IDS = [
  ...['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'heic', 'svg', 'ico'],
  ...['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'mpeg', '3gp', 'ts'],
  ...['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff', 'wma'],
  ...['doc', 'docx', 'odt', 'rtf', 'txt', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp'],
  ...['pdf', 'md', 'html', 'csv', 'tsv', 'json', 'yaml', 'xml'],
];

test('U-FMT-01 every format has an id, label, extension, MIME type and category', () => {
  const categories = ['image', 'video', 'audio', 'document', 'pdf', 'markup', 'data'];
  assert.deepEqual(Object.keys(FORMATS).sort(), [...CATALOGUE_IDS].sort());
  for (const [key, format] of Object.entries(FORMATS)) {
    assert.equal(format.id, key);
    assert.ok(format.label.length > 0, `${key} label`);
    assert.ok(format.extensions.length > 0, `${key} extensions`);
    assert.ok(
      format.extensions.every((ext) => ext === ext.toLowerCase() && !ext.startsWith('.')),
      `${key} extensions are lowercase without a dot`,
    );
    assert.ok(format.mime.length > 0, `${key} mime`);
    assert.ok(categories.includes(format.category), `${key} category`);
    assert.equal(format.family !== undefined, format.category === 'document', `${key} family`);
  }
});

test('U-FMT-01 read-only formats are the ones the catalogue marks', () => {
  const readOnly = Object.values(FORMATS)
    .filter((f) => f.readOnly)
    .map((f) => f.id)
    .sort();
  assert.deepEqual(readOnly, ['3gp', 'flv', 'heic', 'mpeg', 'svg', 'ts', 'wma', 'wmv']);
});

test('U-FMT-01 only text formats lack a content signature', () => {
  const withoutSignature = Object.values(FORMATS)
    .filter((f) => !f.signature)
    .map((f) => f.id)
    .sort();
  assert.deepEqual(withoutSignature, [
    'csv',
    'html',
    'json',
    'md',
    'svg',
    'tsv',
    'txt',
    'xml',
    'yaml',
  ]);
});

test('U-FMT-02 no extension maps to two formats', () => {
  const owner = new Map<string, string>();
  for (const format of Object.values(FORMATS)) {
    for (const ext of format.extensions) {
      assert.equal(
        owner.get(ext),
        undefined,
        `.${ext} is claimed by ${owner.get(ext)} and ${format.id}`,
      );
      owner.set(ext, format.id);
    }
  }
});

test('U-FMT-03 formatFromExtension is case-insensitive and accepts a leading dot', () => {
  for (const ext of ['png', 'PNG', '.png', '.PnG']) {
    assert.equal(formatFromExtension(ext)?.id, 'png', ext);
  }
  assert.equal(formatFromExtension('.JPEG')?.id, 'jpg');
});

test('U-FMT-04 unknown extension returns undefined', () => {
  for (const ext of ['', '.', 'exe', 'zip', 'constructor', '__proto__', 'toString', '..png']) {
    assert.equal(formatFromExtension(ext), undefined, JSON.stringify(ext));
  }
  assert.equal(getFormat('constructor'), undefined);
  assert.equal(getFormat('nope'), undefined);
  assert.equal(getFormat('png')?.label, 'PNG');
});

test('U-FMT-05 aliases resolve to their format', () => {
  const aliases: [string, string][] = [
    ['jpeg', 'jpg'],
    ['tif', 'tiff'],
    ['htm', 'html'],
    ['yml', 'yaml'],
    ['m4v', 'mp4'],
    ['markdown', 'md'],
    ['heif', 'heic'],
    ['oga', 'ogg'],
    ['aif', 'aiff'],
    ['mpg', 'mpeg'],
  ];
  for (const [alias, id] of aliases) assert.equal(formatFromExtension(alias)?.id, id, alias);
});

test('U-FMT-05 the first extension is the one named after the format', () => {
  assert.equal(FORMATS.jpg?.extensions[0], 'jpg');
  assert.equal(FORMATS.tiff?.extensions[0], 'tiff');
  assert.equal(FORMATS.html?.extensions[0], 'html');
  assert.equal(FORMATS.yaml?.extensions[0], 'yaml');
  assert.equal(FORMATS.mp4?.extensions[0], 'mp4');
});

test('U-FMT-03 extensionOf returns the lowercase extension without a dot', () => {
  const cases: [string, string][] = [
    ['photo.PNG', 'png'],
    ['archive.tar.gz', 'gz'],
    ['trailing.dot..png', 'png'],
    ['.env', ''],
    ['README', ''],
    ['name.', ''],
    ['', ''],
    ['/some.dir/file', ''],
    ['C:\\some.dir\\file.Docx', 'docx'],
    ['ünïcødé 文件 🦆.png', 'png'],
  ];
  for (const [name, ext] of cases) assert.equal(extensionOf(name), ext, name);
});
