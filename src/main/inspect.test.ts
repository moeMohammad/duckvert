import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, open, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { tempDir } from '../../tests/helpers/temp.ts';
import { FORMATS } from '../shared/formats.ts';
import {
  detectFromBytes,
  expandPaths,
  HEAD_BYTES,
  inspectFile,
  inspectPaths,
  MAX_FILES,
  readHead,
} from './inspect.ts';

type Part = number[] | string | Uint8Array;

/** Concatenate byte arrays and Latin-1 strings, then pad with zeros to `length`. */
function bytes(parts: Part[], length = 0): Uint8Array {
  const chunks = parts.map((p) =>
    typeof p === 'string' ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : Uint8Array.from(p),
  );
  const total = Math.max(
    length,
    chunks.reduce((n, c) => n + c.length, 0),
  );
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const u32be = (n: number): number[] => [
  (n >>> 24) & 255,
  (n >>> 16) & 255,
  (n >>> 8) & 255,
  n & 255,
];
const u32le = (n: number): number[] => u32be(n).reverse();
const u16le = (n: number): number[] => [n & 255, (n >>> 8) & 255];

function ftyp(major: string, compatible: string[] = []): Uint8Array {
  const size = 16 + 4 * compatible.length;
  return bytes([u32be(size), 'ftyp', major, [0, 0, 0, 0], ...compatible, u32be(8), 'mdat'], 64);
}

function ebml(docType: string): Uint8Array {
  const body = bytes([
    [0x42, 0x86, 0x81, 0x01], // EBMLVersion 1
    [0x42, 0xf7, 0x81, 0x01], // EBMLReadVersion 1
    [0x42, 0x82, 0x80 | docType.length],
    docType,
    [0x42, 0x87, 0x81, 0x04], // DocTypeVersion 4
  ]);
  return bytes([[0x1a, 0x45, 0xdf, 0xa3, 0x80 | body.length], body, [0x18, 0x53, 0x80, 0x67]], 64);
}

function oggPage(payload: string): Uint8Array {
  return bytes(['OggS', [0, 2], new Array(20).fill(0), [1, payload.length], payload], 128);
}

function zipEntry(name: string, content: string, method = 0): Uint8Array {
  return bytes(
    [
      'PK',
      [3, 4, 20, 0, 0, 0],
      u16le(method),
      [0, 0, 0, 0],
      [0, 0, 0, 0], // crc
      u32le(content.length),
      u32le(content.length),
      u16le(name.length),
      u16le(0),
      name,
      content,
    ],
    256,
  );
}

const odf = (kind: string): Uint8Array =>
  zipEntry('mimetype', `application/vnd.oasis.opendocument.${kind}`);
const ooxml = zipEntry('[Content_Types].xml', '<?xml version="1.0"?>', 8);
const ole2 = bytes([[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]], 512);
const asf = bytes([[0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa]], 64);
const png = bytes([[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], u32be(13), 'IHDR'], 64);

function tsPackets(count: number): Uint8Array {
  const out = new Uint8Array(188 * count);
  for (let i = 0; i < count; i++) out.set([0x47, 0x40, 0x00, 0x10], i * 188);
  return out;
}

/** One hand-built head per format that content alone identifies, with no extension needed. */
const BY_CONTENT: Record<string, Uint8Array> = {
  png,
  jpg: bytes([[0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 'JFIF', [0]], 64),
  webp: bytes(['RIFF', u32le(100), 'WEBP', 'VP8 '], 64),
  avif: ftyp('avif', ['avif', 'mif1', 'miaf']),
  gif: bytes(['GIF89a', [1, 0, 1, 0, 0, 0, 0]], 64),
  tiff: bytes([[0x49, 0x49, 0x2a, 0x00, 0x08, 0, 0, 0]], 64),
  bmp: bytes(['BM', u32le(70), [0, 0, 0, 0], u32le(54), u32le(40), u32le(1), u32le(1)], 70),
  heic: ftyp('heic', ['mif1', 'heic']),
  ico: bytes([[0, 0, 1, 0, 1, 0], [16, 16, 0, 0, 1, 0, 32, 0], u32le(40), u32le(22)], 64),
  mp4: ftyp('isom', ['isom', 'iso2', 'avc1', 'mp41']),
  mkv: ebml('matroska'),
  webm: ebml('webm'),
  mov: ftyp('qt  ', ['qt  ']),
  avi: bytes(['RIFF', u32le(100), 'AVI ', 'LIST'], 64),
  flv: bytes(['FLV', [1, 5, 0, 0, 0, 9]], 64),
  wmv: asf,
  mpeg: bytes([[0x00, 0x00, 0x01, 0xba, 0x44, 0x00, 0x04, 0x00]], 64),
  '3gp': ftyp('3gp5', ['3gp5', 'isom']),
  ts: tsPackets(3),
  mp3: bytes(['ID3', [4, 0, 0, 0, 0, 0, 10], new Array(10).fill(0), [0xff, 0xfb, 0x90, 0x64]], 64),
  wav: bytes(['RIFF', u32le(100), 'WAVE', 'fmt '], 64),
  flac: bytes(['fLaC', [0, 0, 0, 0x22]], 64),
  m4a: ftyp('M4A ', ['M4A ', 'mp42', 'isom']),
  aac: bytes([[0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]], 64),
  ogg: oggPage('\x01vorbis'),
  opus: oggPage('OpusHead'),
  aiff: bytes(['FORM', u32be(100), 'AIFF', 'COMM'], 64),
  odt: odf('text'),
  rtf: bytes(['{\\rtf1\\ansi\\deff0 hello}']),
  ods: odf('spreadsheet'),
  odp: odf('presentation'),
  pdf: bytes(['%PDF-1.7\n%\xe2\xe3\xcf\xd3\n']),
};

/** Formats with a signature that also need the extension to choose among siblings. */
const BY_CONTENT_AND_EXTENSION: Record<string, Uint8Array> = {
  doc: ole2,
  xls: ole2,
  ppt: ole2,
  docx: ooxml,
  xlsx: ooxml,
  pptx: ooxml,
  wma: asf,
};

test('U-DET-01 each format with a signature is detected from content with no extension', () => {
  for (const [id, head] of Object.entries(BY_CONTENT)) {
    assert.deepEqual(detectFromBytes(head, 'sample'), { format: id }, id);
  }
});

test('U-DET-01 every format with a signature has a detection sample', () => {
  const covered = new Set([...Object.keys(BY_CONTENT), ...Object.keys(BY_CONTENT_AND_EXTENSION)]);
  for (const format of Object.values(FORMATS)) {
    if (format.signature) assert.ok(covered.has(format.id), `no sample for ${format.id}`);
  }
});

test('U-DET-01 formats sharing a container are detected with their own extension, no note', () => {
  for (const [id, head] of Object.entries(BY_CONTENT_AND_EXTENSION)) {
    assert.deepEqual(detectFromBytes(head, `sample.${id}`), { format: id }, id);
  }
  assert.equal(detectFromBytes(asf, 'sample').format, 'wmv');
});

test('U-DET-01 real encoder output is detected from content', async () => {
  const base = sharp({ create: { width: 8, height: 6, channels: 3, background: '#3366cc' } });
  const encoded: [string, Buffer][] = [
    ['png', await base.clone().png().toBuffer()],
    ['jpg', await base.clone().jpeg().toBuffer()],
    ['webp', await base.clone().webp().toBuffer()],
    ['avif', await base.clone().avif().toBuffer()],
    ['tiff', await base.clone().tiff().toBuffer()],
    ['gif', await base.clone().gif().toBuffer()],
  ];
  for (const [id, buffer] of encoded) {
    assert.equal(detectFromBytes(buffer.subarray(0, HEAD_BYTES), 'image').format, id, id);
  }
});

test('U-DET-01 an MP3 without an ID3 tag is detected from its frame header', () => {
  assert.equal(detectFromBytes(bytes([[0xff, 0xfb, 0x90, 0x64]], 64), 'x').format, 'mp3');
});

test('U-DET-01 audio behind an ID3 tag is detected from what follows the tag', () => {
  const tag = (after: number[] | string): Uint8Array =>
    bytes(['ID3', [3, 0, 0, 0, 0, 0, 4], 'abcd', after], 64);
  assert.equal(detectFromBytes(tag('fLaC'), 'x').format, 'flac');
  assert.equal(detectFromBytes(tag([0xff, 0xf1, 0x50, 0x80]), 'x').format, 'aac');
  assert.equal(detectFromBytes(tag([0xff, 0xfb, 0x90, 0x64]), 'x').format, 'mp3');
  const longTag = bytes(['ID3', [3, 0, 0, 0, 0x7f, 0x7f, 0x7f]], 64);
  assert.equal(detectFromBytes(longTag, 'x').format, 'mp3');
  assert.deepEqual(detectFromBytes(longTag, 'x.flac'), { format: 'flac' });
});

test('U-DET-02 mp4, mov, m4a, heic, avif and 3gp are told apart by their ftyp brand', () => {
  const cases: [Uint8Array, string][] = [
    [ftyp('mp42', ['mp42', 'isom']), 'mp4'],
    [ftyp('M4V ', ['M4V ', 'mp42']), 'mp4'],
    [ftyp('qt  ', ['qt  ']), 'mov'],
    [ftyp('M4A ', ['M4A ']), 'm4a'],
    [ftyp('M4B ', ['M4B ']), 'm4a'],
    [ftyp('heic', ['mif1', 'heic']), 'heic'],
    [ftyp('heix', []), 'heic'],
    [ftyp('mif1', ['mif1', 'heic']), 'heic'],
    [ftyp('mif1', ['mif1', 'miaf']), 'heic'],
    [ftyp('avif', ['avif']), 'avif'],
    [ftyp('mif1', ['avif', 'mif1', 'miaf']), 'avif'],
    [ftyp('avis', ['avis']), 'avif'],
    [ftyp('3gp4', []), '3gp'],
    [ftyp('3g2a', []), '3gp'],
  ];
  for (const [head, id] of cases) assert.equal(detectFromBytes(head, 'clip').format, id, id);
});

test('U-DET-02 a generic MP4 brand keeps an m4a, mov or 3gp extension without a note', () => {
  const generic = ftyp('isom', ['isom', 'mp41']);
  assert.deepEqual(detectFromBytes(generic, 'song.m4a'), { format: 'm4a' });
  assert.deepEqual(detectFromBytes(generic, 'clip.mov'), { format: 'mov' });
  assert.deepEqual(detectFromBytes(generic, 'clip.3gp'), { format: '3gp' });
  assert.deepEqual(detectFromBytes(generic, 'clip.m4v'), { format: 'mp4' });
  assert.deepEqual(detectFromBytes(ftyp('qt  '), 'clip.mp4'), {
    format: 'mov',
    note: 'Content is MOV, but the extension says .mp4',
  });
});

test('U-DET-02 an unknown ftyp brand is unsupported unless the extension names the family', () => {
  const unknown = ftyp('crx ', ['crx ']);
  assert.equal(detectFromBytes(unknown, 'photo.cr3').format, null);
  assert.equal(detectFromBytes(unknown, 'clip').format, null);
  assert.deepEqual(detectFromBytes(unknown, 'clip.mp4'), { format: 'mp4' });
});

test('U-DET-03 mkv and webm are told apart by EBML doctype', () => {
  assert.deepEqual(detectFromBytes(ebml('matroska'), 'a.webm'), {
    format: 'mkv',
    note: 'Content is MKV, but the extension says .webm',
  });
  assert.deepEqual(detectFromBytes(ebml('webm'), 'a.mkv'), {
    format: 'webm',
    note: 'Content is WebM, but the extension says .mkv',
  });
  assert.equal(detectFromBytes(ebml('matroska'), 'a.mkv').format, 'mkv');
  assert.equal(detectFromBytes(ebml('webm'), 'a.webm').format, 'webm');
});

test('U-DET-04 odt, ods and odp are told apart by the mimetype entry', () => {
  assert.equal(detectFromBytes(odf('text'), 'a.odt').format, 'odt');
  assert.equal(detectFromBytes(odf('spreadsheet'), 'a.ods').format, 'ods');
  assert.equal(detectFromBytes(odf('presentation'), 'a.odp').format, 'odp');
  assert.deepEqual(detectFromBytes(odf('spreadsheet'), 'a.odt'), {
    format: 'ods',
    note: 'Content is OpenDocument Spreadsheet (ODS), but the extension says .odt',
  });
  assert.equal(detectFromBytes(odf('graphics'), 'a.odg').format, null);
  assert.equal(
    detectFromBytes(zipEntry('mimetype', 'application/epub+zip'), 'a.epub').format,
    null,
  );
});

test('U-DET-05 docx, xlsx and pptx fall back to the extension; another ZIP is unsupported', () => {
  assert.deepEqual(detectFromBytes(ooxml, 'Report.DOCX'), { format: 'docx' });
  assert.deepEqual(detectFromBytes(ooxml, 'b.xlsx'), { format: 'xlsx' });
  assert.deepEqual(detectFromBytes(ooxml, 'c.pptx'), { format: 'pptx' });
  for (const name of ['archive.zip', 'archive', 'notes.txt', 'book.odt']) {
    const result = detectFromBytes(ooxml, name);
    assert.equal(result.format, null, name);
    assert.ok(result.reason, name);
  }
  assert.equal(
    detectFromBytes(ooxml, 'archive.zip').reason,
    'This is a ZIP archive. Archives are not supported',
  );
});

test('U-DET-05 an old Office file needs a doc, xls or ppt extension', () => {
  assert.equal(detectFromBytes(ole2, 'a.doc').format, 'doc');
  assert.equal(detectFromBytes(ole2, 'a.msg').format, null);
  const noExt = detectFromBytes(ole2, 'a');
  assert.equal(noExt.format, null);
  assert.match(noExt.reason ?? '', /older Office file/);
});

test('U-DET-06 text formats are detected by extension', () => {
  const text = bytes(['name,value\nduck,1\n']);
  const cases: [string, string][] = [
    ['a.csv', 'csv'],
    ['a.tsv', 'tsv'],
    ['a.json', 'json'],
    ['a.yaml', 'yaml'],
    ['a.yml', 'yaml'],
    ['a.xml', 'xml'],
    ['a.md', 'md'],
    ['a.markdown', 'md'],
    ['a.html', 'html'],
    ['a.HTM', 'html'],
    ['a.txt', 'txt'],
    ['a.svg', 'svg'],
  ];
  for (const [name, id] of cases)
    assert.deepEqual(detectFromBytes(text, name), { format: id }, name);
});

test('U-DET-06 UTF-16 text is not mistaken for an MP3 frame', () => {
  const utf16 = bytes([[0xff, 0xfe], 'a\0,\0b\0\n\0']);
  assert.deepEqual(detectFromBytes(utf16, 'data.csv'), { format: 'csv' });
});

test('U-DET-06 a binary file with a text extension is unsupported', () => {
  const result = detectFromBytes(bytes([[1, 2, 0, 3, 4]], 64), 'data.csv');
  assert.equal(result.format, null);
  assert.equal(result.reason, 'The file content does not look like a CSV file');
});

test('U-DET-06 a TypeScript source named .ts is not taken for video', () => {
  const line = "export const greeting: string = 'Hello';\n";
  const source = bytes([`Greeting module\n${line.repeat(20)}`]);
  const result = detectFromBytes(source, 'index.ts');
  assert.equal(result.format, null);
  assert.equal(result.reason, 'The file content does not look like an MPEG-TS file');
  const short = detectFromBytes(bytes(['G', 'x'.repeat(200)]), 'index.ts');
  assert.equal(short.format, null);
});

test('U-DET-07 png named .jpg is detected as png with a note', () => {
  assert.deepEqual(detectFromBytes(png, 'photo.jpg'), {
    format: 'png',
    note: 'Content is PNG, but the extension says .jpg',
  });
  assert.deepEqual(detectFromBytes(png, 'photo.PNG'), { format: 'png' });
  assert.equal(
    detectFromBytes(png, 'photo.bin').note,
    'Content is PNG, but the extension says .bin',
  );
});

test('U-DET-08 text named .png, an empty file and a truncated header are unsupported', () => {
  assert.deepEqual(detectFromBytes(bytes(['hello, world\n']), 'fake.png'), {
    format: null,
    reason: 'The file content does not look like a PNG file',
  });
  assert.deepEqual(detectFromBytes(new Uint8Array(0), 'empty.png'), {
    format: null,
    reason: 'The file is empty',
  });
  assert.equal(detectFromBytes(new Uint8Array(0), 'empty.txt').reason, 'The file is empty');
  for (const [id, head] of Object.entries({ ...BY_CONTENT, ...BY_CONTENT_AND_EXTENSION })) {
    for (const length of [1, 2, 3, 5, 9, 13]) {
      const name = `short.${FORMATS[id]?.extensions[0] ?? id}`;
      assert.doesNotThrow(() => detectFromBytes(head.subarray(0, length), name), `${id} ${length}`);
    }
  }
  assert.equal(detectFromBytes(png.subarray(0, 3), 'short.png').format, null);
  assert.equal(
    detectFromBytes(bytes(['hello']), 'file.xyz').reason,
    'This file type is not supported',
  );
  assert.equal(detectFromBytes(bytes(['hello']), 'README').format, null);
});

test('U-DET-08 inspectFile reports a zero-byte file as empty without throwing', async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, 'empty.png');
  await writeFile(file, '');
  assert.deepEqual(await inspectFile(file), {
    path: file,
    name: 'empty.png',
    bytes: 0,
    format: null,
    category: null,
    reason: 'The file is empty',
  });
});

test('U-DET-07 inspectFile fills size, category and the mismatch note', async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, 'photo.jpg');
  const data = await sharp({
    create: { width: 4, height: 4, channels: 4, background: '#00000000' },
  })
    .png()
    .toBuffer();
  await writeFile(file, data);
  assert.deepEqual(await inspectFile(file), {
    path: file,
    name: 'photo.jpg',
    bytes: data.length,
    format: 'png',
    category: 'image',
    note: 'Content is PNG, but the extension says .jpg',
  });
});

async function touch(path: string, content = 'x'): Promise<void> {
  await writeFile(path, content);
}

test('U-DET-09 folders expand recursively in stable sorted order, skipping hidden entries', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'b-folder', 'inner'), { recursive: true });
  await mkdir(join(root, '.hidden-folder'));
  await mkdir(join(root, '.duckvert-partial-1234'));
  await touch(join(root, 'c.txt'));
  await touch(join(root, 'B.txt'));
  await touch(join(root, 'a.txt'));
  await touch(join(root, '.hidden.txt'));
  await touch(join(root, 'b-folder', 'z.txt'));
  await touch(join(root, 'b-folder', 'inner', 'y.txt'));
  await touch(join(root, 'b-folder', '.DS_Store'));
  await touch(join(root, '.hidden-folder', 'x.txt'));
  await touch(join(root, '.duckvert-partial-1234', 'out.txt'));

  const expected = [
    join(root, 'B.txt'),
    join(root, 'a.txt'),
    join(root, 'b-folder', 'inner', 'y.txt'),
    join(root, 'b-folder', 'z.txt'),
    join(root, 'c.txt'),
  ];
  const first = await expandPaths([root]);
  assert.deepEqual(first, { files: expected, truncated: false, errors: [] });
  assert.deepEqual(await expandPaths([root]), first);
});

test('U-DET-09 explicitly given paths keep their order and are listed once', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'folder'));
  await touch(join(root, 'z.txt'));
  await touch(join(root, '.explicit.txt'));
  await touch(join(root, 'folder', 'a.txt'));
  const result = await expandPaths([
    join(root, 'z.txt'),
    join(root, 'folder'),
    join(root, '.explicit.txt'),
    join(root, 'folder', 'a.txt'),
  ]);
  assert.deepEqual(result.files, [
    join(root, 'z.txt'),
    join(root, 'folder', 'a.txt'),
    join(root, '.explicit.txt'),
  ]);
});

test('U-DET-10 expansion stops at the file limit and reports that it was truncated', async (t) => {
  const root = await tempDir(t);
  for (let i = 0; i < 7; i++) await touch(join(root, `f${i}.txt`));
  const cut = await expandPaths([root], 5);
  assert.equal(cut.files.length, 5);
  assert.equal(cut.truncated, true);
  assert.deepEqual(
    cut.files,
    [0, 1, 2, 3, 4].map((i) => join(root, `f${i}.txt`)),
  );
  const exact = await expandPaths([root], 7);
  assert.equal(exact.files.length, 7);
  assert.equal(exact.truncated, false);
});

test('U-DET-10 the default limit is 5,000 files', async (t) => {
  assert.equal(MAX_FILES, 5000);
  const root = await tempDir(t);
  const names = Array.from({ length: MAX_FILES + 1 }, (_, i) => join(root, `${i}.txt`));
  for (let i = 0; i < names.length; i += 500) {
    await Promise.all(names.slice(i, i + 500).map((name) => writeFile(name, '')));
  }
  const result = await expandPaths([root]);
  assert.equal(result.files.length, MAX_FILES);
  assert.equal(result.truncated, true);
  const inspected = await inspectPaths([root]);
  assert.equal(inspected.files.length, MAX_FILES);
  assert.equal(inspected.truncated, true);
});

test('U-DET-11 a symlink loop does not hang and a symlink to a file is followed once', {
  skip: process.platform === 'win32' ? 'symlinks need extra rights on Windows' : false,
}, async (t) => {
  const root = await tempDir(t);
  const outside = await tempDir(t);
  await mkdir(join(root, 'sub'));
  await touch(join(root, 'sub', 'a.txt'));
  await touch(join(outside, 'target.txt'));
  await symlink(root, join(root, 'sub', 'loop'));
  await symlink(join(root, 'sub'), join(root, 'z-again'));
  await symlink(join(outside, 'target.txt'), join(root, 'link.txt'));
  await symlink(join(outside, 'target.txt'), join(root, 'sub', 'second-link.txt'));
  await symlink(join(outside, 'missing.txt'), join(root, 'broken.txt'));

  const result = await expandPaths([root]);
  assert.deepEqual(result.files, [join(root, 'link.txt'), join(root, 'sub', 'a.txt')]);
  assert.deepEqual(result.errors, [
    {
      path: join(root, 'broken.txt'),
      reason: 'This shortcut points to a file that does not exist',
    },
  ]);
  assert.equal(result.truncated, false);
});

test('U-DET-12 a missing path yields an entry with a reason instead of throwing', async (t) => {
  const root = await tempDir(t);
  const missing = join(root, 'nope.png');
  await touch(join(root, 'ok.txt'), 'hello');
  const expanded = await expandPaths([missing, join(root, 'ok.txt')]);
  assert.deepEqual(expanded.files, [join(root, 'ok.txt')]);
  assert.deepEqual(expanded.errors, [
    { path: missing, reason: 'This file or folder could not be found' },
  ]);
  const inspected = await inspectPaths([missing, join(root, 'ok.txt')]);
  assert.deepEqual(inspected.files, [
    {
      path: missing,
      name: 'nope.png',
      bytes: 0,
      format: null,
      category: null,
      reason: 'This file or folder could not be found',
    },
    {
      path: join(root, 'ok.txt'),
      name: 'ok.txt',
      bytes: 5,
      format: 'txt',
      category: 'document',
    },
  ]);
  assert.equal((await inspectFile(missing)).reason, 'This file or folder could not be found');
});

const cannotChmod =
  process.platform === 'win32'
    ? 'POSIX permissions only'
    : process.getuid?.() === 0
      ? 'root can read anything'
      : false;

test('U-DET-12 an unreadable file or folder yields a reason', { skip: cannotChmod }, async (t) => {
  const root = await tempDir(t);
  const lockedDir = join(root, 'locked');
  const lockedFile = join(root, 'secret.txt');
  await mkdir(lockedDir);
  await touch(join(lockedDir, 'inside.txt'));
  await touch(lockedFile, 'secret');
  await chmod(lockedDir, 0o000);
  await chmod(lockedFile, 0o000);
  let expanded: Awaited<ReturnType<typeof expandPaths>>;
  let inspected: Awaited<ReturnType<typeof inspectPaths>>;
  try {
    expanded = await expandPaths([root]);
    inspected = await inspectPaths([root]);
  } finally {
    // Restore before tempDir's cleanup runs, or it cannot remove the folder.
    await chmod(lockedDir, 0o700);
    await chmod(lockedFile, 0o600);
  }
  assert.deepEqual(expanded.files, [lockedFile]);
  assert.deepEqual(expanded.errors, [
    { path: lockedDir, reason: 'Duckvert is not allowed to read this file or folder' },
  ]);
  assert.deepEqual(
    inspected.files.map((f) => [f.name, f.format, f.reason]),
    [
      ['locked', null, 'Duckvert is not allowed to read this file or folder'],
      ['secret.txt', null, 'Duckvert is not allowed to read this file or folder'],
    ],
  );
});

test('U-DET-13 inspectFile asks for only the first 4,100 bytes', async (t) => {
  const root = await tempDir(t);
  const file = join(root, 'big.png');
  await writeFile(file, bytes([png], 50_000));
  const requested: number[] = [];
  const info = await inspectFile(file, {
    readHead: async (path, size) => {
      requested.push(size ?? -1);
      return readHead(path, size);
    },
  });
  assert.equal(HEAD_BYTES, 4100);
  assert.deepEqual(requested, [HEAD_BYTES]);
  assert.equal(info.format, 'png');
  assert.equal(info.bytes, 50_000);
});

test('U-DET-13 readHead returns at most 4,100 bytes of a large file', async (t) => {
  const root = await tempDir(t);
  const file = join(root, 'big.bin');
  await writeFile(file, new Uint8Array(1_000_000).fill(7));
  assert.equal((await readHead(file)).length, HEAD_BYTES);
  assert.equal((await readHead(file, 10)).length, 10);
  assert.equal((await readHead(file, 1_000_000)).length, HEAD_BYTES);
  const small = join(root, 'small.bin');
  await writeFile(small, 'abc');
  assert.deepEqual([...(await readHead(small))], [97, 98, 99]);
});

test('U-DET-13 readHead never reads past 4,100 bytes of a stream whose remainder never arrives', {
  skip: process.platform === 'win32' ? 'needs a POSIX named pipe' : false,
  timeout: 5000,
}, async (t) => {
  const root = await tempDir(t);
  const fifo = join(root, 'pipe.png');
  execFileSync('mkfifo', [fifo]);
  // The writer sends exactly HEAD_BYTES and keeps the pipe open, so any attempt to read
  // further would block until the test times out.
  const writerOpened = open(fifo, 'w');
  const head = readHead(fifo);
  const writer = await writerOpened;
  try {
    await writer.write(bytes([png], HEAD_BYTES));
    const result = await head;
    assert.equal(result.length, HEAD_BYTES);
    assert.equal(detectFromBytes(result, 'pipe.png').format, 'png');
  } finally {
    await writer.close().catch(() => undefined);
  }
});

test('U-DET-13 inspectFile refuses a named pipe instead of reading it', {
  skip: process.platform === 'win32' ? 'needs a POSIX named pipe' : false,
}, async (t) => {
  const root = await tempDir(t);
  const fifo = join(root, 'pipe.png');
  execFileSync('mkfifo', [fifo]);
  const info = await inspectFile(fifo);
  assert.equal(info.format, null);
  assert.equal(info.reason, 'This is not a regular file');
  assert.deepEqual((await expandPaths([root])).files, []);
});
