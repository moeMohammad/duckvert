// Minimal ZIP reader and writer for XLSX (docs/XLSX-LIBRARY.md sections 3 and 4).
// Entries are only ever inflated into memory and looked up by name, never extracted.
import { type FileHandle, open, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { crc32, deflateRaw, inflateRaw } from 'node:zlib';
import { ConvertError } from '../../shared/jobs.ts';

export interface ZipEntry {
  name: string;
  compressedSize: number;
  size: number;
  method: 0 | 8;
}

export interface ZipArchive {
  entries: ZipEntry[];
  has(name: string): boolean;
  read(name: string): Promise<Buffer>;
  close(): Promise<void>;
}

export interface ZipLimits {
  /** Largest declared uncompressed size of an entry that `read` accepts. */
  maxEntrySize?: number;
  maxEntries?: number;
}

export const ZIP_MAX_ENTRY_SIZE = 64 * 1024 * 1024;
export const ZIP_MAX_ENTRIES = 10_000;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const EOCD_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;

const inflateRawAsync = promisify(inflateRaw);
const deflateRawAsync = promisify(deflateRaw);
const utf8 = new TextDecoder('utf-8');

interface EntryInfo extends ZipEntry {
  flags: number;
  crc: number;
  localOffset: number;
  dataOffset: number;
}

function corrupt(detail: string): ConvertError {
  return new ConvertError('input-corrupt', `This file is not a valid ZIP archive (${detail}).`);
}

function tooLarge(detail: string): ConvertError {
  return new ConvertError(
    'too-large',
    `This workbook is too large to convert (${detail}). Try splitting it.`,
  );
}

function asConvertError(err: unknown, detail: string): ConvertError {
  if (err instanceof ConvertError) return err;
  return corrupt(`${detail}: ${err instanceof Error ? err.message : String(err)}`);
}

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, position + done);
    if (bytesRead === 0) throw corrupt('unexpected end of file');
    done += bytesRead;
  }
  return buf;
}

async function openForRead(file: string): Promise<FileHandle> {
  try {
    return await open(file, 'r');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
    throw new ConvertError('input-unreadable', `Could not open the file (${code}).`);
  }
}

/**
 * Finds the end-of-directory record. A comment may itself contain the signature, so prefer a
 * record whose comment ends exactly at the end of the file, then any record that fits.
 */
function findEocd(tail: Buffer): number {
  let fallback = -1;
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== SIG_EOCD) continue;
    const end = i + EOCD_SIZE + tail.readUInt16LE(i + 20);
    if (end === tail.length) return i;
    if (end < tail.length && fallback < 0) fallback = i;
  }
  return fallback;
}

function parseCentral(dir: Buffer, count: number, fileSize: number): EntryInfo[] {
  const entries: EntryInfo[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + CENTRAL_SIZE > dir.length) throw corrupt('directory is truncated');
    if (dir.readUInt32LE(pos) !== SIG_CENTRAL) throw corrupt('bad directory entry signature');
    const flags = dir.readUInt16LE(pos + 8);
    const method = dir.readUInt16LE(pos + 10);
    const crc = dir.readUInt32LE(pos + 16);
    const compressedSize = dir.readUInt32LE(pos + 20);
    const size = dir.readUInt32LE(pos + 24);
    const nameLen = dir.readUInt16LE(pos + 28);
    const extraLen = dir.readUInt16LE(pos + 30);
    const commentLen = dir.readUInt16LE(pos + 32);
    const localOffset = dir.readUInt32LE(pos + 42);
    if (compressedSize === U32_MAX || size === U32_MAX || localOffset === U32_MAX) {
      throw tooLarge('ZIP64 entry');
    }
    const nameStart = pos + CENTRAL_SIZE;
    const next = nameStart + nameLen + extraLen + commentLen;
    if (next > dir.length) throw corrupt('directory is truncated');
    if (method !== 0 && method !== 8) {
      if (flags & 1) {
        throw new ConvertError(
          'input-unreadable',
          'This workbook is password-protected or in the old .xls format.',
        );
      }
      throw corrupt(`unsupported compression method ${method}`);
    }
    if (method === 0 && compressedSize !== size) throw corrupt('stored entry sizes differ');
    if (localOffset + LOCAL_SIZE > fileSize) throw corrupt('entry offset is outside the file');
    const name = utf8.decode(dir.subarray(nameStart, nameStart + nameLen));
    entries.push({ name, compressedSize, size, method, flags, crc, localOffset, dataOffset: 0 });
    pos = next;
  }
  return entries;
}

/**
 * Opens a ZIP archive read-only. The directory and every local header are checked up front,
 * so overlapping entries (a classic zip-bomb trick) are refused before anything is inflated.
 */
export async function openZip(file: string, limits: ZipLimits = {}): Promise<ZipArchive> {
  const maxEntrySize = limits.maxEntrySize ?? ZIP_MAX_ENTRY_SIZE;
  const maxEntries = limits.maxEntries ?? ZIP_MAX_ENTRIES;
  const fh = await openForRead(file);
  let entries: EntryInfo[];
  try {
    entries = await readDirectory(fh, maxEntries);
  } catch (err) {
    await fh.close();
    throw asConvertError(err, 'directory');
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  let closed = false;

  return {
    entries: entries.map(({ name, compressedSize, size, method }) => ({
      name,
      compressedSize,
      size,
      method,
    })),
    has: (name) => byName.has(name),
    async read(name) {
      const entry = byName.get(name);
      if (!entry) throw corrupt(`missing part ${name}`);
      if (closed) throw new ConvertError('internal', 'ZIP archive is already closed.');
      try {
        return await readEntry(fh, entry, maxEntrySize);
      } catch (err) {
        throw asConvertError(err, name);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await fh.close();
    },
  };
}

async function readDirectory(fh: FileHandle, maxEntries: number): Promise<EntryInfo[]> {
  const fileSize = (await fh.stat()).size;
  if (fileSize < EOCD_SIZE) throw corrupt('file is too short');
  const tailLen = Math.min(fileSize, EOCD_SIZE + MAX_COMMENT);
  const tailStart = fileSize - tailLen;
  const tail = await readAt(fh, tailStart, tailLen);
  const at = findEocd(tail);
  if (at < 0) throw corrupt('no end-of-directory record');
  const eocdPos = tailStart + at;
  const diskNumber = tail.readUInt16LE(at + 4);
  const dirDisk = tail.readUInt16LE(at + 6);
  const onDisk = tail.readUInt16LE(at + 8);
  const total = tail.readUInt16LE(at + 10);
  const dirSize = tail.readUInt32LE(at + 12);
  const dirOffset = tail.readUInt32LE(at + 16);
  if (
    total === U16_MAX ||
    onDisk === U16_MAX ||
    dirSize === U32_MAX ||
    dirOffset === U32_MAX ||
    (at >= 20 && tail.readUInt32LE(at - 20) === SIG_ZIP64_LOCATOR)
  ) {
    throw tooLarge('ZIP64 archive');
  }
  if (diskNumber !== 0 || dirDisk !== 0 || onDisk !== total) {
    throw corrupt('multi-disk archives are not supported');
  }
  if (total > maxEntries) throw tooLarge(`more than ${maxEntries} entries`);
  if (dirOffset + dirSize > eocdPos) throw corrupt('directory is outside the file');

  const dir = await readAt(fh, dirOffset, dirSize);
  const entries = parseCentral(dir, total, fileSize);

  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.name)) throw corrupt(`duplicate entry ${e.name}`);
    seen.add(e.name);
  }

  // Each entry's local header plus data must sit before the next one and before the
  // directory; anything else means entries share bytes or the directory points into data.
  const sorted = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  let previousEnd = 0;
  for (const e of sorted) {
    if (e.localOffset < previousEnd) throw corrupt('entries overlap');
    const header = await readAt(fh, e.localOffset, LOCAL_SIZE);
    if (header.readUInt32LE(0) !== SIG_LOCAL) throw corrupt('bad local header signature');
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    e.dataOffset = e.localOffset + LOCAL_SIZE + nameLen + extraLen;
    previousEnd = e.dataOffset + e.compressedSize;
    if (previousEnd > dirOffset) throw corrupt('entry data overlaps the directory');
  }
  return entries;
}

async function readEntry(fh: FileHandle, entry: EntryInfo, maxEntrySize: number): Promise<Buffer> {
  if (entry.flags & 1) {
    throw new ConvertError(
      'input-unreadable',
      'This workbook is password-protected or in the old .xls format.',
    );
  }
  if (entry.size > maxEntrySize) {
    throw tooLarge(`part ${entry.name} is ${entry.size} bytes uncompressed`);
  }
  // Deflate never expands data by more than a few percent; a larger compressed size is a
  // lie that would otherwise make us read an unbounded amount into memory.
  if (entry.compressedSize > entry.size * 1.2 + 1024) {
    throw corrupt(`compressed size of ${entry.name} does not match its size`);
  }
  const raw = await readAt(fh, entry.dataOffset, entry.compressedSize);
  let data: Buffer;
  if (entry.method === 0) {
    data = raw;
  } else {
    try {
      // maxOutputLength must be at least 1; an empty entry still checks length below.
      data = await inflateRawAsync(raw, { maxOutputLength: Math.max(entry.size, 1) });
    } catch {
      throw corrupt(`${entry.name} does not decompress to its declared size`);
    }
  }
  if (data.length !== entry.size) throw corrupt(`${entry.name} has the wrong length`);
  if (crc32(data) !== entry.crc) throw corrupt(`${entry.name} fails its checksum`);
  return data;
}

/** Writes parts in the given order with a fixed timestamp, so the output is reproducible. */
export async function writeZip(
  file: string,
  parts: { name: string; data: Buffer }[],
): Promise<void> {
  if (parts.length >= U16_MAX) throw tooLarge(`${parts.length} parts`);
  const names = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    if (names.has(part.name)) throw new ConvertError('internal', `Duplicate ZIP part ${part.name}`);
    names.add(part.name);
    const name = Buffer.from(part.name, 'utf8');
    if (name.length > U16_MAX) throw new ConvertError('internal', 'ZIP part name is too long');
    if (part.data.length >= U32_MAX) throw tooLarge(`part ${part.name}`);
    const deflated = await deflateRawAsync(part.data, { level: 6 });
    const method = deflated.length < part.data.length ? 8 : 0;
    const body = method === 8 ? deflated : part.data;
    const crc = crc32(part.data);

    const local = Buffer.alloc(LOCAL_SIZE);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(part.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(CENTRAL_SIZE);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(part.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, body);
    centrals.push(central, name);
    offset += LOCAL_SIZE + name.length + body.length;
    if (offset >= U32_MAX) throw tooLarge('archive reaches 4 GB');
  }
  const dirSize = centrals.reduce((n, b) => n + b.length, 0);
  if (offset + dirSize >= U32_MAX) throw tooLarge('archive reaches 4 GB');
  const eocd = Buffer.alloc(EOCD_SIZE);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(dirSize, 12);
  eocd.writeUInt32LE(offset, 16);

  await writeFile(file, [...locals, ...centrals, eocd]);
}
