// ICO container: a directory of images, each stored as PNG (or as a BMP DIB in older files).
// The writer stores PNGs only, which every current system reads.
import { ConvertError } from '../../shared/jobs.ts';

export interface IcoImage {
  width: number;
  height: number;
  png: Buffer;
}

export interface IcoEntry {
  index: number;
  width: number;
  height: number;
  bitCount: number;
  size: number;
  offset: number;
  isPng: boolean;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function writeIco(images: readonly IcoImage[]): Buffer {
  if (images.length === 0 || images.length > 0xffff)
    throw new ConvertError('internal', 'An icon needs 1–65535 images.');
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    if (img.width < 1 || img.width > 256 || img.height < 1 || img.height > 256) {
      throw new ConvertError(
        'internal',
        `Icon images must be 1–256 pixels, got ${img.width}×${img.height}.`,
      );
    }
    const at = 6 + i * 16;
    // 256 is recorded as 0: the field is one byte.
    header.writeUInt8(img.width === 256 ? 0 : img.width, at);
    header.writeUInt8(img.height === 256 ? 0 : img.height, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(img.png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

export function readIcoDirectory(data: Buffer): IcoEntry[] {
  if (data.length < 6 || data.readUInt16LE(0) !== 0 || data.readUInt16LE(2) !== 1) {
    throw new ConvertError('input-corrupt', 'This file is not a valid icon.');
  }
  const count = data.readUInt16LE(4);
  if (count === 0 || data.length < 6 + count * 16)
    throw new ConvertError('input-corrupt', 'This icon file is damaged.');
  const out: IcoEntry[] = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    const size = data.readUInt32LE(at + 8);
    const offset = data.readUInt32LE(at + 12);
    if (offset + size > data.length || size === 0)
      throw new ConvertError('input-corrupt', 'This icon file is damaged.');
    out.push({
      index: i,
      width: data.readUInt8(at) || 256,
      height: data.readUInt8(at + 1) || 256,
      bitCount: data.readUInt16LE(at + 6),
      size,
      offset,
      isPng: data.subarray(offset, offset + 8).equals(PNG_SIGNATURE),
    });
  }
  return out;
}

/** The entry with the most pixels, then the deepest colour. */
export function largestEntry(entries: readonly IcoEntry[]): IcoEntry {
  const sorted = [...entries].sort(
    (a, b) => b.width * b.height - a.width * a.height || b.bitCount - a.bitCount,
  );
  const first = sorted[0];
  if (!first) throw new ConvertError('input-corrupt', 'This icon file is empty.');
  return first;
}

/** Parse "16, 32,48" into sorted unique sizes within 1–256. */
export function parseIcoSizes(text: string): number[] {
  const sizes = text
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 256);
  return [...new Set(sizes)].sort((a, b) => a - b);
}
