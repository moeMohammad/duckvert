// Format detection and folder expansion for files the user adds (IMPLEMENTATION.md section 4).
// Content wins over the extension; only the first HEAD_BYTES of a file are ever read.
import type { Dirent } from 'node:fs';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { FileInfo } from '../shared/files.ts';
import { extensionOf, type Format, formatFromExtension, getFormat } from '../shared/formats.ts';

export const HEAD_BYTES = 4100;
export const MAX_FILES = 5000;

export interface Detection {
  format: string | null;
  note?: string;
  reason?: string;
}

/** What the signature table found: a format, a definite rejection, or nothing (`undefined`). */
type Match = { format: string } | { format: null; reason: string } | undefined;

const MSG = {
  empty: 'The file is empty',
  unknownType: 'This file type is not supported',
  noType: 'The type of this file could not be recognised',
  archive: 'This is a ZIP archive. Archives are not supported',
  oldOffice:
    'This looks like an older Office file, but its extension does not say whether it is a Word, Excel or PowerPoint file',
  notFound: 'This file or folder could not be found',
  noPermission: 'Duckvert is not allowed to read this file or folder',
  unreadable: 'This file or folder could not be read',
  folder: 'This is a folder',
  special: 'This is not a regular file',
  brokenLink: 'This shortcut points to a file that does not exist',
} as const;

const notLike = (format: Format): string =>
  `The file content does not look like ${article(format.label)} ${format.label} file`;

// Acronyms are spelled out ('an MP3', 'an HTML'), except these, which are said as words.
const SAID_AS_WORD = new Set(['FLAC', 'HEIC']);

function article(label: string): string {
  const spelledVowelSound = /^[FHLMNRSX][A-Z0-9]/.test(label) && !SAID_AS_WORD.has(label);
  return /^[AEIOU]/.test(label) || spelledVowelSound ? 'an' : 'a';
}

// ---------------------------------------------------------------------------------------------
// Byte helpers. Every read is bounds-checked: a short or truncated file must never throw.

const byte = (b: Uint8Array, i: number): number => b[i] ?? -1;

function hasBytes(b: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset + expected.length > b.length) return false;
  return expected.every((value, i) => b[offset + i] === value);
}

function ascii(b: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > b.length) return '';
  return String.fromCharCode(...b.subarray(offset, offset + length));
}

const hasAscii = (b: Uint8Array, offset: number, text: string): boolean =>
  ascii(b, offset, text.length) === text;

function indexOfAscii(b: Uint8Array, text: string, from: number, to: number): number {
  const end = Math.min(to, b.length) - text.length;
  outer: for (let i = Math.max(0, from); i <= end; i++) {
    for (let j = 0; j < text.length; j++) {
      if (b[i + j] !== text.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

function u16le(b: Uint8Array, i: number): number {
  return i + 2 > b.length ? -1 : byte(b, i) | (byte(b, i + 1) << 8);
}

function u32le(b: Uint8Array, i: number): number {
  return i + 4 > b.length ? -1 : u16le(b, i) + u16le(b, i + 2) * 0x10000;
}

function u32be(b: Uint8Array, i: number): number {
  if (i + 4 > b.length) return -1;
  return byte(b, i) * 0x1000000 + ((byte(b, i + 1) << 16) | (byte(b, i + 2) << 8) | byte(b, i + 3));
}

// ---------------------------------------------------------------------------------------------
// ISO base media (ftyp brands)

const ISO_FAMILY = new Set(['mp4', 'm4a', 'mov', '3gp', 'heic', 'avif']);
const ISO_VIDEO_AUDIO = new Set(['mp4', 'm4a', 'mov', '3gp']);
const GENERIC_MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'iso7',
  'iso8',
  'iso9',
  'mp41',
  'mp42',
  'mp71',
  'avc1',
  'dash',
  'M4V ',
  'M4VH',
  'M4VP',
  'MSNV',
  'f4v ',
  'mmp4',
]);
const IMAGE_CONTAINER_BRANDS = new Set(['mif1', 'msf1', 'miaf']);

function specificBrand(brand: string): string | undefined {
  if (brand === 'qt  ') return 'mov';
  if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') return 'm4a';
  if (/^(heic|heix|heim|heis|hevc|hevx)$/.test(brand)) return 'heic';
  if (brand === 'avif' || brand === 'avis') return 'avif';
  if (/^3g[p2]/.test(brand)) return '3gp';
  return undefined;
}

function detectFtyp(b: Uint8Array, ext: Format | undefined): Match {
  const major = ascii(b, 8, 4);
  const specific = specificBrand(major);
  if (specific) return { format: specific };
  const boxEnd = Math.min(Math.max(u32be(b, 0), 16), b.length);
  for (let i = 16; i + 4 <= boxEnd; i += 4) {
    const found = specificBrand(ascii(b, i, 4));
    if (found) return { format: found };
  }
  if (IMAGE_CONTAINER_BRANDS.has(major)) return { format: 'heic' };
  // A generic brand does not say whether the file is video, audio-only or QuickTime, so an
  // extension from that group is trusted (an audio-only MP4 named .m4a stays m4a, no note).
  if (GENERIC_MP4_BRANDS.has(major)) {
    return { format: ext && ISO_VIDEO_AUDIO.has(ext.id) ? ext.id : 'mp4' };
  }
  if (ext && ISO_FAMILY.has(ext.id)) return { format: ext.id };
  return { format: null, reason: MSG.unknownType };
}

// ---------------------------------------------------------------------------------------------
// EBML (Matroska / WebM)

/** EBML variable-length integer. `keepMarker` for element IDs, which keep their length bits. */
function readVint(
  b: Uint8Array,
  offset: number,
  keepMarker: boolean,
): { value: number; length: number } | undefined {
  const first = byte(b, offset);
  if (first <= 0) return undefined;
  let length = 1;
  while (length <= 8 && (first & (0x80 >> (length - 1))) === 0) length++;
  if (length > 8 || offset + length > b.length) return undefined;
  let value = keepMarker ? first : first & (0xff >> length);
  for (let i = 1; i < length; i++) value = value * 256 + byte(b, offset + i);
  return { value, length };
}

function detectEbml(b: Uint8Array): Match {
  const headerSize = readVint(b, 4, false);
  if (!headerSize) return { format: 'mkv' };
  const end = Math.min(b.length, 4 + headerSize.length + headerSize.value);
  let pos = 4 + headerSize.length;
  while (pos < end) {
    const id = readVint(b, pos, true);
    if (!id) break;
    const size = readVint(b, pos + id.length, false);
    if (!size) break;
    const data = pos + id.length + size.length;
    if (id.value === 0x4282) {
      const docType = ascii(b, data, Math.min(size.value, end - data)).replace(/\0+$/, '');
      if (docType === 'webm') return { format: 'webm' };
      if (docType === 'matroska') return { format: 'mkv' };
      return { format: null, reason: MSG.unknownType };
    }
    pos = data + size.value;
  }
  return { format: 'mkv' };
}

// ---------------------------------------------------------------------------------------------
// Audio

function detectOgg(b: Uint8Array): Match {
  const segments = byte(b, 26);
  if (segments < 0) return { format: 'ogg' };
  let pageEnd = 27 + segments;
  for (let i = 0; i < segments; i++) pageEnd += Math.max(0, byte(b, 27 + i));
  return {
    format: indexOfAscii(b, 'OpusHead', 27 + segments, pageEnd) >= 0 ? 'opus' : 'ogg',
  };
}

/** MPEG audio frame (layer I–III) or ADTS AAC frame header at `i`. */
function frameAt(b: Uint8Array, i: number): 'mp3' | 'aac' | undefined {
  const b1 = byte(b, i + 1);
  const b2 = byte(b, i + 2);
  if (byte(b, i) !== 0xff || b1 < 0 || (b1 & 0xe0) !== 0xe0 || b2 < 0) return undefined;
  const layer = (b1 >> 1) & 3;
  if (layer === 0) {
    // ADTS: 12-bit sync and a valid sampling-frequency index.
    return (b1 & 0xf0) === 0xf0 && ((b2 >> 2) & 0xf) < 13 ? 'aac' : undefined;
  }
  const version = (b1 >> 3) & 3;
  const bitrate = b2 >> 4;
  const sampleRate = (b2 >> 2) & 3;
  return version !== 1 && bitrate !== 15 && sampleRate !== 3 ? 'mp3' : undefined;
}

function detectId3(b: Uint8Array, ext: Format | undefined): Match {
  let tagEnd = -1;
  const sizeBytes = [6, 7, 8, 9].map((i) => byte(b, i));
  if (sizeBytes.every((v) => v >= 0 && v < 0x80)) {
    const [s0 = 0, s1 = 0, s2 = 0, s3 = 0] = sizeBytes;
    const footer = (byte(b, 5) & 0x10) !== 0 ? 10 : 0;
    tagEnd = 10 + ((s0 << 21) | (s1 << 14) | (s2 << 7) | s3) + footer;
  }
  if (tagEnd > 0) {
    if (hasAscii(b, tagEnd, 'fLaC')) return { format: 'flac' };
    const frame = frameAt(b, tagEnd);
    if (frame) return { format: frame };
  }
  // The tag runs past the bytes we read (cover art), or padding follows it: an ID3 tag still
  // means audio, so keep an audio extension that can carry one and otherwise assume MP3.
  if (ext && (ext.id === 'flac' || ext.id === 'aac')) return { format: ext.id };
  return { format: 'mp3' };
}

// ---------------------------------------------------------------------------------------------
// Containers for office documents

const ODF_MIMETYPES: Record<string, string> = {
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
};
const OOXML = new Set(['docx', 'xlsx', 'pptx']);
const ODF = new Set(['odt', 'ods', 'odp']);
const OLE = new Set(['doc', 'xls', 'ppt']);

function detectZip(b: Uint8Array, ext: Format | undefined): Match {
  const nameLength = u16le(b, 26);
  const extraLength = u16le(b, 28);
  if (nameLength > 0 && ascii(b, 30, nameLength) === 'mimetype') {
    // ODF stores this entry first and uncompressed so it can be read exactly like this.
    const size = u32le(b, 18);
    const value = u16le(b, 8) === 0 ? ascii(b, 30 + nameLength + extraLength, size) : '';
    const id = Object.hasOwn(ODF_MIMETYPES, value) ? ODF_MIMETYPES[value] : undefined;
    return id ? { format: id } : { format: null, reason: MSG.unknownType };
  }
  if (ext && OOXML.has(ext.id)) return { format: ext.id };
  if (ext && ODF.has(ext.id)) return { format: null, reason: notLike(ext) };
  return { format: null, reason: MSG.archive };
}

function detectOle(ext: Format | undefined, extension: string): Match {
  if (ext && OLE.has(ext.id)) return { format: ext.id };
  return { format: null, reason: extension === '' ? MSG.oldOffice : MSG.unknownType };
}

// ---------------------------------------------------------------------------------------------
// Signature table

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const OLE2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ASF = [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11];
const BMP_DIB_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);

function matchSignature(b: Uint8Array, ext: Format | undefined, extension: string): Match {
  if (hasBytes(b, 0, PNG)) return { format: 'png' };
  if (hasBytes(b, 0, [0xff, 0xd8, 0xff])) return { format: 'jpg' };
  if (hasAscii(b, 0, 'GIF87a') || hasAscii(b, 0, 'GIF89a')) return { format: 'gif' };
  if (hasAscii(b, 0, '%PDF-')) return { format: 'pdf' };
  if (
    hasBytes(b, 0, [0x49, 0x49, 0x2a, 0x00]) ||
    hasBytes(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) ||
    hasBytes(b, 0, [0x49, 0x49, 0x2b, 0x00]) ||
    hasBytes(b, 0, [0x4d, 0x4d, 0x00, 0x2b])
  ) {
    return { format: 'tiff' };
  }
  if (hasAscii(b, 0, 'RIFF') || hasAscii(b, 0, 'RF64')) {
    const kind = ascii(b, 8, 4);
    if (kind === 'WAVE') return { format: 'wav' };
    if (kind === 'WEBP') return { format: 'webp' };
    if (kind === 'AVI ') return { format: 'avi' };
  }
  if (hasAscii(b, 0, 'FORM') && /^AIF[FC]$/.test(ascii(b, 8, 4))) return { format: 'aiff' };
  if (hasAscii(b, 0, 'OggS')) return detectOgg(b);
  if (hasAscii(b, 0, 'fLaC')) return { format: 'flac' };
  if (hasAscii(b, 0, 'ID3') && byte(b, 3) >= 2 && byte(b, 3) <= 4) return detectId3(b, ext);
  if (hasBytes(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return detectEbml(b);
  if (hasAscii(b, 4, 'ftyp') && b.length >= 12) return detectFtyp(b, ext);
  if (hasBytes(b, 0, ASF)) return { format: ext?.id === 'wma' ? 'wma' : 'wmv' };
  if (hasAscii(b, 0, 'FLV') && byte(b, 3) === 1) return { format: 'flv' };
  if (hasBytes(b, 0, [0x00, 0x00, 0x01, 0xba]) || hasBytes(b, 0, [0x00, 0x00, 0x01, 0xb3])) {
    return { format: 'mpeg' };
  }
  if (hasBytes(b, 0, [0x50, 0x4b, 0x03, 0x04])) return detectZip(b, ext);
  if (hasBytes(b, 0, OLE2)) return detectOle(ext, extension);
  if (hasAscii(b, 0, '{\\rtf')) return { format: 'rtf' };
  if (hasBytes(b, 0, [0x00, 0x00, 0x01, 0x00]) && u16le(b, 4) > 0 && byte(b, 9) === 0) {
    return { format: 'ico' };
  }
  if (
    hasAscii(b, 0, 'BM') &&
    u32le(b, 6) === 0 &&
    BMP_DIB_SIZES.has(u32le(b, 14)) &&
    u32le(b, 10) >= 14
  ) {
    return { format: 'bmp' };
  }
  // Two sync bytes one packet apart (three when the file is long enough). A single 'G' is not
  // enough: a TypeScript source file named .ts must not be taken for video.
  if (
    b.length > 188 &&
    byte(b, 0) === 0x47 &&
    byte(b, 188) === 0x47 &&
    (b.length <= 376 || byte(b, 376) === 0x47)
  ) {
    return { format: 'ts' };
  }
  // A UTF-16 byte-order mark (FF FE) also passes as an MPEG frame header; it is text.
  if (hasBytes(b, 0, [0xff, 0xfe]) || hasBytes(b, 0, [0xfe, 0xff])) return undefined;
  const frame = frameAt(b, 0);
  if (frame) return { format: frame };
  // PDF allows bytes before the header; only trust that when the name already says PDF.
  if (ext?.id === 'pdf' && indexOfAscii(b, '%PDF-', 0, 1024) >= 0) return { format: 'pdf' };
  return undefined;
}

function looksLikeText(b: Uint8Array): boolean {
  if (hasBytes(b, 0, [0xff, 0xfe]) || hasBytes(b, 0, [0xfe, 0xff])) return true;
  return !b.includes(0);
}

/** Decide a file's format from its first bytes and its name. Never throws. */
export function detectFromBytes(head: Uint8Array, fileName: string): Detection {
  if (head.length === 0) return { format: null, reason: MSG.empty };
  const extension = extensionOf(fileName);
  const ext = formatFromExtension(extension);
  const match = matchSignature(head, ext, extension);
  if (match) {
    if (match.format === null) return { format: null, reason: match.reason };
    const found = getFormat(match.format);
    if (extension !== '' && ext?.id !== match.format && found) {
      return {
        format: match.format,
        note: `Content is ${found.label}, but the extension says .${extension}`,
      };
    }
    return { format: match.format };
  }
  if (!ext) return { format: null, reason: extension === '' ? MSG.noType : MSG.unknownType };
  if (ext.signature || !looksLikeText(head)) return { format: null, reason: notLike(ext) };
  return { format: ext.id };
}

// ---------------------------------------------------------------------------------------------
// File system

/** Read at most `bytes` (capped at HEAD_BYTES) from the start of a file, never the whole file. */
export async function readHead(path: string, bytes: number = HEAD_BYTES): Promise<Uint8Array> {
  const want = Math.max(0, Math.min(Math.floor(bytes), HEAD_BYTES));
  const buffer = new Uint8Array(want);
  const handle = await open(path, 'r');
  try {
    let filled = 0;
    while (filled < want) {
      // Sequential reads (position null) so a pipe works as well as a regular file.
      const { bytesRead } = await handle.read(buffer, filled, want - filled, null);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function reasonFor(error: unknown): string {
  const code = errorCode(error);
  if (code === 'ENOENT' || code === 'ENOTDIR') return MSG.notFound;
  if (code === 'EACCES' || code === 'EPERM') return MSG.noPermission;
  return MSG.unreadable;
}

function unsupported(path: string, bytes: number, reason: string): FileInfo {
  return { path, name: basename(path), bytes, format: null, category: null, reason };
}

export async function inspectFile(
  path: string,
  deps: { readHead?: typeof readHead } = {},
): Promise<FileInfo> {
  const read = deps.readHead ?? readHead;
  let size: number;
  try {
    const info = await stat(path);
    if (info.isDirectory()) return unsupported(path, 0, MSG.folder);
    if (!info.isFile()) return unsupported(path, 0, MSG.special);
    size = info.size;
  } catch (error) {
    return unsupported(path, 0, reasonFor(error));
  }
  if (size === 0) return unsupported(path, 0, MSG.empty);
  let head: Uint8Array;
  try {
    head = await read(path, HEAD_BYTES);
  } catch (error) {
    return unsupported(path, size, reasonFor(error));
  }
  const detection = detectFromBytes(head, basename(path));
  const info: FileInfo = {
    path,
    name: basename(path),
    bytes: size,
    format: detection.format,
    category: detection.format === null ? null : (getFormat(detection.format)?.category ?? null),
  };
  if (detection.note) info.note = detection.note;
  if (detection.reason) info.reason = detection.reason;
  return info;
}

type Entry = { path: string } | { path: string; reason: string };

const compareNames = (a: Dirent, b: Dirent): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

// Hidden entries, which include the `.duckvert-partial-*` staging folders of unfinished jobs.
const isSkipped = (name: string): boolean => name.startsWith('.');

/**
 * Expand paths into an ordered list of files and failures. Explicitly given paths keep their
 * order and are never skipped; inside folders, entries are sorted by name and hidden entries
 * are left out. Each real file and folder is visited once, which also stops symlink loops.
 */
async function expand(
  paths: string[],
  maxFiles: number,
): Promise<{ entries: Entry[]; truncated: boolean }> {
  const entries: Entry[] = [];
  const seenFiles = new Set<string>();
  const seenDirs = new Set<string>();
  let count = 0;
  let truncated = false;

  async function addFile(path: string): Promise<boolean> {
    let real: string;
    try {
      real = await realpath(path);
    } catch (error) {
      entries.push({ path, reason: reasonFor(error) });
      return true;
    }
    if (seenFiles.has(real)) return true;
    if (count >= maxFiles) {
      truncated = true;
      return false;
    }
    seenFiles.add(real);
    entries.push({ path });
    count++;
    return true;
  }

  async function walk(dir: string): Promise<boolean> {
    let real: string;
    let children: Dirent[];
    try {
      real = await realpath(dir);
      if (seenDirs.has(real)) return true;
      seenDirs.add(real);
      children = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      entries.push({ path: dir, reason: reasonFor(error) });
      return true;
    }
    children.sort(compareNames);
    for (const child of children) {
      if (isSkipped(child.name)) continue;
      const path = join(dir, child.name);
      let isDir = child.isDirectory();
      let isFile = child.isFile();
      if (child.isSymbolicLink()) {
        try {
          const target = await stat(path);
          isDir = target.isDirectory();
          isFile = target.isFile();
        } catch (error) {
          entries.push({
            path,
            reason: errorCode(error) === 'ENOENT' ? MSG.brokenLink : reasonFor(error),
          });
          continue;
        }
      }
      // Sockets, pipes and devices are skipped: reading one could block or never end.
      const keepGoing = isDir ? await walk(path) : isFile ? await addFile(path) : true;
      if (!keepGoing) return false;
    }
    return true;
  }

  for (const path of paths) {
    let keepGoing = true;
    try {
      const info = await stat(path);
      if (info.isDirectory()) keepGoing = await walk(path);
      else if (info.isFile()) keepGoing = await addFile(path);
      else entries.push({ path, reason: MSG.special });
    } catch (error) {
      entries.push({ path, reason: reasonFor(error) });
    }
    if (!keepGoing) break;
  }
  return { entries, truncated };
}

export async function expandPaths(
  paths: string[],
  maxFiles: number = MAX_FILES,
): Promise<{ files: string[]; truncated: boolean; errors: { path: string; reason: string }[] }> {
  const { entries, truncated } = await expand(paths, maxFiles);
  const files: string[] = [];
  const errors: { path: string; reason: string }[] = [];
  for (const entry of entries) {
    if ('reason' in entry) errors.push(entry);
    else files.push(entry.path);
  }
  return { files, truncated, errors };
}

const INSPECT_CONCURRENCY = 16;

/** Expand and inspect, keeping the expansion order; failures become unsupported rows. */
export async function inspectPaths(
  paths: string[],
  maxFiles: number = MAX_FILES,
): Promise<{ files: FileInfo[]; truncated: boolean }> {
  const { entries, truncated } = await expand(paths, maxFiles);
  const files = new Array<FileInfo>(entries.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index];
      if (!entry) continue;
      files[index] =
        'reason' in entry
          ? unsupported(entry.path, 0, entry.reason)
          : await inspectFile(entry.path);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(INSPECT_CONCURRENCY, entries.length) }, () => worker()),
  );
  return { files, truncated };
}
