import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { seeded } from '../../../tests/helpers/seeded.ts';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { ConvertError, type ErrorCode } from '../../shared/jobs.ts';
import { openZip, writeZip } from './zip.ts';

// --- Hand-built archives -------------------------------------------------------------------
// The builder writes exactly the bytes it is told to, so each refusal can be provoked alone.

interface RawEntry {
  name: string;
  /** Bytes stored in the archive (already compressed when method is 8). */
  body: Buffer;
  method?: number;
  flags?: number;
  crc?: number;
  size?: number;
  compressedSize?: number;
  /** Write a data descriptor and zero the local header's CRC and sizes (flag bit 3). */
  descriptor?: boolean;
  localExtra?: Buffer;
  centralExtra?: Buffer;
  /** Override the local header offset recorded in the directory. */
  offset?: number;
}

interface RawOptions {
  comment?: Buffer;
  zip64Locator?: boolean;
  eocd?: Partial<{
    disk: number;
    dirDisk: number;
    onDisk: number;
    total: number;
    dirSize: number;
    dirOffset: number;
  }>;
  /** Extra bytes inserted between the last entry and the directory. */
  gap?: Buffer;
}

function deflated(data: Buffer): RawEntry['body'] {
  return deflateRawSync(data);
}

function stored(name: string, data: Buffer): RawEntry {
  return { name, body: data, method: 0, crc: crc32(data), size: data.length };
}

function compressed(name: string, data: Buffer): RawEntry {
  return { name, body: deflated(data), method: 8, crc: crc32(data), size: data.length };
}

function buildZip(entries: RawEntry[], opts: RawOptions = {}): Buffer {
  const chunks: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const method = e.method ?? 0;
    const flags = (e.flags ?? 0x0800) | (e.descriptor ? 0x0008 : 0);
    const crc = e.crc ?? crc32(e.body);
    const size = e.size ?? e.body.length;
    const csize = e.compressedSize ?? e.body.length;
    const localExtra = e.localExtra ?? Buffer.alloc(0);
    const centralExtra = e.centralExtra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(e.descriptor ? 0 : crc, 14);
    local.writeUInt32LE(e.descriptor ? 0 : csize, 18);
    local.writeUInt32LE(e.descriptor ? 0 : size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const parts = [local, name, localExtra, e.body];
    if (e.descriptor) {
      const desc = Buffer.alloc(16);
      desc.writeUInt32LE(0x08074b50, 0);
      desc.writeUInt32LE(crc, 4);
      desc.writeUInt32LE(csize, 8);
      desc.writeUInt32LE(size, 12);
      parts.push(desc);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(csize, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt32LE(e.offset ?? offset, 42);
    centrals.push(central, name, centralExtra);
    for (const p of parts) {
      chunks.push(p);
      offset += p.length;
    }
  }
  if (opts.gap) {
    chunks.push(opts.gap);
    offset += opts.gap.length;
  }
  const dir = Buffer.concat(centrals);
  chunks.push(dir);
  if (opts.zip64Locator) {
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    chunks.push(locator);
  }
  const comment = opts.comment ?? Buffer.alloc(0);
  const eocd = Buffer.alloc(22);
  const o = opts.eocd ?? {};
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(o.disk ?? 0, 4);
  eocd.writeUInt16LE(o.dirDisk ?? 0, 6);
  eocd.writeUInt16LE(o.onDisk ?? o.total ?? entries.length, 8);
  eocd.writeUInt16LE(o.total ?? entries.length, 10);
  eocd.writeUInt32LE(o.dirSize ?? dir.length, 12);
  eocd.writeUInt32LE(o.dirOffset ?? offset, 16);
  eocd.writeUInt16LE(comment.length, 20);
  chunks.push(eocd, comment);
  return Buffer.concat(chunks);
}

async function saved(t: Parameters<typeof tempDir>[0], bytes: Buffer, name = 'a.zip') {
  const file = join(await tempDir(t), name);
  await writeFile(file, bytes);
  return file;
}

async function rejectsWith(promise: Promise<unknown>, code: ErrorCode): Promise<ConvertError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ConvertError, `expected ConvertError, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected rejection with ${code}`);
}

/** Opens, reads every entry and closes; the archive is closed even when a read fails. */
async function readAll(file: string, limits?: Parameters<typeof openZip>[1]) {
  const zip = await openZip(file, limits);
  try {
    const out = new Map<string, Buffer>();
    for (const e of zip.entries) out.set(e.name, await zip.read(e.name));
    return out;
  } finally {
    await zip.close();
  }
}

const TEXT = Buffer.from(
  'hello hello hello hello hello hello hello hello hello hello\n'.repeat(20),
);
const noise = seeded(1);
const RANDOM = Buffer.from(Array.from({ length: 300 }, () => noise.int(0, 255)));

// --- Section 10 list -------------------------------------------------------------------------

test('U-ZIP-01 round trip of stored and deflated entries', async (t) => {
  const file = join(await tempDir(t), 'a.zip');
  await writeZip(file, [
    { name: 'text.txt', data: TEXT },
    { name: 'random.bin', data: RANDOM },
    { name: 'empty', data: Buffer.alloc(0) },
  ]);
  const zip = await openZip(file);
  t.after(() => zip.close());
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  assert.equal(byName.get('text.txt')?.method, 8, 'compressible data is deflated');
  assert.ok((byName.get('text.txt')?.compressedSize ?? 0) < TEXT.length);
  assert.equal(byName.get('random.bin')?.method, 0, 'incompressible data is stored');
  assert.equal(byName.get('random.bin')?.compressedSize, RANDOM.length);
  assert.deepEqual(await zip.read('text.txt'), TEXT);
  assert.deepEqual(await zip.read('random.bin'), RANDOM);
  assert.deepEqual(await zip.read('empty'), Buffer.alloc(0));
  assert.deepEqual(
    zip.entries.map((e) => e.name),
    ['text.txt', 'random.bin', 'empty'],
  );
});

test('U-ZIP-02 UTF-8 names round trip and are found by has()', async (t) => {
  const file = join(await tempDir(t), 'a.zip');
  const names = ['ünïcødé/文件.xml', '🦆.txt', 'a b/c.d'];
  await writeZip(
    file,
    names.map((name) => ({ name, data: Buffer.from(name) })),
  );
  const zip = await openZip(file);
  t.after(() => zip.close());
  assert.deepEqual(
    zip.entries.map((e) => e.name),
    names,
  );
  for (const name of names) {
    assert.ok(zip.has(name));
    assert.equal((await zip.read(name)).toString(), name);
  }
  assert.equal(zip.has('missing'), false);
});

test('U-ZIP-03 an archive written with data descriptors is read from the directory', async (t) => {
  const file = await saved(
    t,
    buildZip([
      { ...compressed('a.txt', TEXT), descriptor: true },
      { ...stored('b.bin', RANDOM), descriptor: true },
    ]),
  );
  const all = await readAll(file);
  assert.deepEqual(all.get('a.txt'), TEXT);
  assert.deepEqual(all.get('b.bin'), RANDOM);
});

test('U-ZIP-04 an archive with a comment and extra fields is read', async (t) => {
  const comment = Buffer.from('PK\x05\x06 looks like a signature but is only comment text');
  const file = await saved(
    t,
    buildZip(
      [
        {
          ...compressed('a.txt', TEXT),
          localExtra: Buffer.alloc(9, 1),
          centralExtra: Buffer.alloc(4, 2),
        },
      ],
      { comment },
    ),
  );
  const all = await readAll(file);
  assert.deepEqual(all.get('a.txt'), TEXT);
});

test('U-ZIP-05 an entry with a ZIP64 size marker is refused as too-large', async (t) => {
  const file = await saved(t, buildZip([{ ...stored('a', TEXT), size: 0xffffffff }]));
  await rejectsWith(openZip(file), 'too-large');
});

test('U-ZIP-06 an entry count of 0xFFFF is refused as too-large', async (t) => {
  const file = await saved(t, buildZip([stored('a', TEXT)], { eocd: { total: 0xffff } }));
  await rejectsWith(openZip(file), 'too-large');
});

test('U-ZIP-07 a ZIP64 end-of-directory locator is refused as too-large', async (t) => {
  const file = await saved(t, buildZip([stored('a', TEXT)], { zip64Locator: true }));
  await rejectsWith(openZip(file), 'too-large');
});

test('U-ZIP-08 an encrypted entry is refused as input-unreadable when read', async (t) => {
  const file = await saved(t, buildZip([{ ...stored('a', TEXT), flags: 0x0801 }]));
  const zip = await openZip(file);
  t.after(() => zip.close());
  const err = await rejectsWith(zip.read('a'), 'input-unreadable');
  assert.match(err.message, /password/);
});

test('U-ZIP-09 a compression method other than stored or deflate is input-corrupt', async (t) => {
  const file = await saved(t, buildZip([{ ...stored('a', TEXT), method: 12 }]));
  await rejectsWith(openZip(file), 'input-corrupt');
});

test('U-ZIP-10 a declared size over the limit is refused as too-large before inflating', async (t) => {
  const small = await saved(t, buildZip([compressed('a', TEXT)]));
  const zip = await openZip(small, { maxEntrySize: 100 });
  t.after(() => zip.close());
  await rejectsWith(zip.read('a'), 'too-large');
  // Default limit (64 MB): an entry that claims 65 MB is refused without being inflated.
  const big = await saved(
    t,
    buildZip([{ ...compressed('b', TEXT), size: 65 * 1024 * 1024, compressedSize: undefined }]),
    'b.zip',
  );
  await rejectsWith(readAll(big), 'too-large');
});

test('U-ZIP-11 data that inflates past its declared size is input-corrupt', async (t) => {
  const file = await saved(t, buildZip([{ ...compressed('a', TEXT), size: 100 }]));
  await rejectsWith(readAll(file), 'input-corrupt');
});

test('U-ZIP-12 data shorter than its declared size is input-corrupt', async (t) => {
  const deflatedEntry = await saved(
    t,
    buildZip([{ ...compressed('a', TEXT), size: TEXT.length + 10 }]),
  );
  await rejectsWith(readAll(deflatedEntry), 'input-corrupt');
  const storedEntry = await saved(t, buildZip([{ ...stored('a', TEXT), size: 5 }]), 'b.zip');
  await rejectsWith(readAll(storedEntry), 'input-corrupt');
});

test('U-ZIP-13 a wrong CRC is input-corrupt', async (t) => {
  const file = await saved(t, buildZip([{ ...compressed('a', TEXT), crc: 12345 }]));
  await rejectsWith(readAll(file), 'input-corrupt');
});

test('U-ZIP-14 more entries than the limit is refused as too-large', async (t) => {
  const entries = Array.from({ length: 10_001 }, (_, i) => stored(`e${i}`, Buffer.alloc(0)));
  const file = await saved(t, buildZip(entries));
  await rejectsWith(openZip(file), 'too-large');
  const few = await saved(t, buildZip(entries.slice(0, 5)), 'b.zip');
  await rejectsWith(openZip(few, { maxEntries: 4 }), 'too-large');
});

test('U-ZIP-15 a file that is not a ZIP archive is input-corrupt', async (t) => {
  const dir = await tempDir(t);
  const cases: [string, Buffer][] = [
    ['empty', Buffer.alloc(0)],
    ['short', Buffer.from('PK')],
    ['text', Buffer.from('just some text, no archive here at all '.repeat(10))],
  ];
  for (const [name, bytes] of cases) {
    const file = join(dir, name);
    await writeFile(file, bytes);
    await rejectsWith(openZip(file), 'input-corrupt');
  }
});

test('U-ZIP-16 a multi-disk archive is input-corrupt', async (t) => {
  const a = await saved(t, buildZip([stored('a', TEXT)], { eocd: { disk: 1 } }));
  await rejectsWith(openZip(a), 'input-corrupt');
  const b = await saved(t, buildZip([stored('a', TEXT)], { eocd: { dirDisk: 2 } }), 'b.zip');
  await rejectsWith(openZip(b), 'input-corrupt');
});

test('U-ZIP-17 a directory that runs past the end of the file is input-corrupt', async (t) => {
  const file = await saved(t, buildZip([stored('a', TEXT)], { eocd: { dirSize: 5000 } }));
  await rejectsWith(openZip(file), 'input-corrupt');
});

test('U-ZIP-18 the writer is reproducible: same parts give the same bytes', async (t) => {
  const dir = await tempDir(t);
  const parts = [
    { name: 'x/a.xml', data: TEXT },
    { name: 'b', data: RANDOM },
  ];
  await writeZip(join(dir, '1.zip'), parts);
  await writeZip(join(dir, '2.zip'), parts);
  const one = await readFile(join(dir, '1.zip'));
  assert.deepEqual(one, await readFile(join(dir, '2.zip')));
  // Fixed 1980-01-01 date in the first local header (offset 12) and UTF-8 flag (offset 6).
  assert.equal(one.readUInt16LE(12), 0x0021);
  assert.equal(one.readUInt16LE(10), 0);
  assert.equal(one.readUInt16LE(6), 0x0800);
});

test('U-ZIP-19 a missing file is input-unreadable and a missing part is input-corrupt', async (t) => {
  const dir = await tempDir(t);
  await rejectsWith(openZip(join(dir, 'nope.zip')), 'input-unreadable');
  const file = join(dir, 'a.zip');
  await writeZip(file, [{ name: 'a', data: TEXT }]);
  const zip = await openZip(file);
  t.after(() => zip.close());
  await rejectsWith(zip.read('b'), 'input-corrupt');
});

// --- TESTING.md 6.17 additions ---------------------------------------------------------------

/**
 * A raw deflate stream of `total` zero bytes: one literal, then (length 258, distance 1)
 * pairs, in a fixed-Huffman block. Built bit by bit so the test never holds the output.
 */
function zeroBomb(total: number): Buffer {
  const pairs = Math.ceil((total - 1) / 258);
  const out = Buffer.alloc(Math.ceil((3 + 8 + pairs * 13 + 7) / 8) + 1);
  let acc = 0;
  let bits = 0;
  let pos = 0;
  const put = (value: number, count: number) => {
    acc |= value << bits;
    bits += count;
    while (bits >= 8) {
      out[pos++] = acc & 0xff;
      acc >>>= 8;
      bits -= 8;
    }
  };
  const reversed = (code: number, len: number) => {
    let r = 0;
    for (let i = 0; i < len; i++) r = (r << 1) | ((code >> i) & 1);
    return r;
  };
  put(1, 1); // final block
  put(1, 2); // fixed Huffman
  put(reversed(0x30, 8), 8); // literal 0
  const pair = reversed(0xc5, 8); // length 258 (symbol 285), then distance code 0 (5 zero bits)
  for (let i = 0; i < pairs; i++) put(pair, 13);
  put(0, 7); // end of block
  if (bits > 0) out[pos++] = acc & 0xff;
  return out.subarray(0, pos);
}

test('U-ZIP-20 an entry that declares 1 KB but inflates to 1 GB is stopped at 1 KB', async (t) => {
  const declared = Buffer.alloc(1024);
  const bombEntry = (body: Buffer): RawEntry => ({
    name: 'xl/worksheets/sheet1.xml',
    body,
    method: 8,
    size: declared.length,
    crc: crc32(declared),
  });
  const before = process.memoryUsage().arrayBuffers;
  const started = performance.now();
  // 1 GB of zeros: its compressed size alone is impossible for a 1 KB entry.
  const gigabyte = await saved(t, buildZip([bombEntry(zeroBomb(1024 ** 3))]));
  const early = await rejectsWith(readAll(gigabyte), 'input-corrupt');
  assert.match(early.message, /compressed size/);
  // 256 KB from about 1.6 KB: plausible sizes, so the bounded inflate is what stops it.
  const small = zeroBomb(256 * 1024);
  assert.ok(small.length < 1.2 * 1024 + 1024, 'bomb passes the compressed-size check');
  const megabytes = await saved(t, buildZip([bombEntry(small)]), 'b.zip');
  const bounded = await rejectsWith(readAll(megabytes), 'input-corrupt');
  assert.match(bounded.message, /declared size/);
  assert.ok(performance.now() - started < 1500, 'stopped quickly');
  assert.ok(process.memoryUsage().arrayBuffers - before < 64 * 1024 * 1024, 'no large buffer');
});

test('U-ZIP-21 overlapping entries and a directory inside an entry are rejected', async (t) => {
  // Two directory entries share one local header and its data.
  const shared = buildZip([stored('a', TEXT), { ...stored('b', TEXT), offset: 0 }]);
  const overlapping = await saved(t, shared);
  await rejectsWith(openZip(overlapping), 'input-corrupt');

  // A stored entry whose data contains the directory that describes it.
  const name = Buffer.from('a');
  const prefix = Buffer.from('padding');
  const dirLen = 46 + name.length;
  const size = prefix.length + dirLen;
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(size, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(name.length, 28);
  const dir = Buffer.concat([central, name]);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(size, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(dirLen, 12);
  eocd.writeUInt32LE(30 + name.length + prefix.length, 16);
  const inside = await saved(t, Buffer.concat([local, name, prefix, dir, eocd]), 'b.zip');
  await rejectsWith(openZip(inside), 'input-corrupt');
});

test('U-ZIP-22 seed 22: openZip(writeZip(parts)) returns identical parts for 200 archives', async (t) => {
  const rng = seeded(22);
  const dir = await tempDir(t);
  for (let n = 0; n < 200; n++) {
    const count = rng.int(1, 6);
    const parts = Array.from({ length: count }, (_, i) => {
      const size = rng.int(0, 1500);
      const data = rng.bool()
        ? Buffer.from(rng.string(size))
        : Buffer.from(Array.from({ length: size }, () => rng.int(0, 255)));
      return { name: `${i}/${rng.string(rng.int(1, 12), 'abcXYZ_-.é漢🦆')}`, data };
    });
    const file = join(dir, `${n}.zip`);
    await writeZip(file, parts);
    const all = await readAll(file);
    assert.equal(all.size, parts.length, `archive ${n}`);
    for (const p of parts) assert.deepEqual(all.get(p.name), p.data, `archive ${n} ${p.name}`);
  }
});

test('U-ZIP-23 seed 23: flipping any single byte never throws anything but ConvertError', async (t) => {
  const dir = await tempDir(t);
  const source = join(dir, 'source.zip');
  await writeZip(source, [
    { name: 'a.txt', data: Buffer.from('a small text part') },
    { name: 'b.xml', data: Buffer.from('<x>hello hello hello hello</x>') },
  ]);
  const original = await readFile(source);
  const rng = seeded(23);
  const positions =
    original.length <= 200
      ? Array.from({ length: original.length }, (_, i) => i)
      : Array.from({ length: 200 }, () => rng.int(0, original.length - 1));
  const file = join(dir, 'mutated.zip');
  for (const pos of positions) {
    const mutated = Buffer.from(original);
    mutated[pos] = (mutated[pos] ?? 0) ^ (1 << rng.int(0, 7)) ^ (rng.bool() ? 0xff : 0);
    await writeFile(file, mutated);
    try {
      await readAll(file);
    } catch (err) {
      assert.ok(err instanceof ConvertError, `byte ${pos}: ${String(err)}`);
    }
  }
});
