// PDF compression (IMPLEMENTATION.md section 13): recompress embedded JPEG and plain 8-bit
// RGB or grey images, capped in size by the page, and save with object streams. Text, vectors
// and fonts are not touched. A stream is replaced only when the new one is smaller.
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFBool,
  type PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  type PDFRef,
} from '@cantoo/pdf-lib';
import sharp, { type Sharp } from 'sharp';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { PDF_LEVELS } from '../lib/compress-levels.ts';
import { missedWarning, num, str } from '../lib/media-run.ts';
import { loadPdf, readPdfBytes, savePdf } from '../lib/pdf.ts';
import { percentTarget } from '../lib/size-target.ts';
import type { ConverterRunner, RunContext, RunRequest, RunResult } from '../types.ts';
import type { PdfLevel } from './descriptor.ts';

const LEVEL_ORDER: PdfLevel[] = ['light', 'balanced', 'strong'];
/** Images this small are left alone: recompressing them saves nothing worth the risk. */
const MIN_IMAGE_BYTES = 2048;

export interface ImageInfo {
  ref: PDFRef;
  stream: PDFRawStream;
  kind: 'jpeg' | 'flate';
  width: number;
  height: number;
  channels: 1 | 3;
}

const name = (dict: PDFDict, key: string) => {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : null;
};
const number = (dict: PDFDict, key: string) => {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : null;
};

/** The single filter of a stream, or null for none or a chain of several. */
function singleFilter(dict: PDFDict): string | null {
  const f = dict.lookup(PDFName.of('Filter'));
  if (f instanceof PDFName) return f.decodeText();
  if (f instanceof PDFArray && f.size() === 1) {
    const only = f.lookup(0);
    return only instanceof PDFName ? only.decodeText() : null;
  }
  return null;
}

/** 1 or 3 for DeviceGray, DeviceRGB, or an ICC profile with that many components; else null. */
function channelsOf(dict: PDFDict): 1 | 3 | null {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs instanceof PDFName) {
    const n = cs.decodeText();
    return n === 'DeviceRGB' ? 3 : n === 'DeviceGray' ? 1 : null;
  }
  if (cs instanceof PDFArray && cs.size() === 2) {
    const kind = cs.lookup(0);
    const profile = cs.lookup(1);
    if (
      kind instanceof PDFName &&
      kind.decodeText() === 'ICCBased' &&
      profile instanceof PDFRawStream
    ) {
      const n = number(profile.dict, 'N');
      return n === 3 ? 3 : n === 1 ? 1 : null;
    }
  }
  return null;
}

/** Images this converter knows how to recompress; everything else is skipped. */
export function recompressible(doc: PDFDocument): ImageInfo[] {
  const out: ImageInfo[] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (name(d, 'Subtype') !== 'Image') continue;
    const mask = d.lookup(PDFName.of('ImageMask'));
    if (mask instanceof PDFBool && mask.asBoolean()) continue;
    if (d.has(PDFName.of('Decode')) || d.has(PDFName.of('Mask'))) continue;
    if (number(d, 'BitsPerComponent') !== 8) continue;
    const width = number(d, 'Width');
    const height = number(d, 'Height');
    if (!width || !height || width < 1 || height < 1) continue;
    const channels = channelsOf(d);
    if (!channels) continue;
    if (obj.contents.length < MIN_IMAGE_BYTES) continue;
    const filter = singleFilter(d);
    if (filter === 'DCTDecode')
      out.push({ ref, stream: obj, kind: 'jpeg', width, height, channels });
    else if (filter === 'FlateDecode' && !d.has(PDFName.of('DecodeParms')))
      out.push({ ref, stream: obj, kind: 'flate', width, height, channels });
  }
  return out;
}

/** Longest page side in inches: the most an image needs at the level's DPI. */
function longestPageInches(doc: PDFDocument): number {
  let max = 0;
  for (const p of doc.getPages()) {
    const { width, height } = p.getSize();
    max = Math.max(max, width, height);
  }
  return max / 72;
}

async function recompress(
  img: ImageInfo,
  capPx: number,
  quality: number,
): Promise<{ data: Buffer; width: number; height: number } | null> {
  let pipeline: Sharp;
  if (img.kind === 'jpeg') {
    pipeline = sharp(img.stream.contents, { limitInputPixels: 268_402_689 });
    const meta = await pipeline.metadata();
    if (meta.space === 'cmyk' || (meta.channels !== 1 && meta.channels !== 3)) return null;
    if (meta.channels !== img.channels) return null;
  } else {
    let raw: Buffer;
    try {
      raw = inflateSync(img.stream.contents);
    } catch {
      return null;
    }
    if (raw.length !== img.width * img.height * img.channels) return null;
    pipeline = sharp(raw, {
      raw: { width: img.width, height: img.height, channels: img.channels },
    });
  }
  const long = Math.max(img.width, img.height);
  let width = img.width;
  let height = img.height;
  if (long > capPx) {
    const f = capPx / long;
    width = Math.max(1, Math.round(img.width * f));
    height = Math.max(1, Math.round(img.height * f));
    pipeline = pipeline.resize(width, height, { fit: 'fill' });
  }
  if (img.channels === 1) pipeline = pipeline.toColourspace('b-w');
  const data = await pipeline.jpeg({ quality, mozjpeg: false }).toBuffer();
  return { data: Buffer.from(data), width, height };
}

/** One pass at a level; the input document is never modified. */
export async function compressPdf(
  bytes: Uint8Array,
  level: PdfLevel,
  ctx: Pick<RunContext, 'signal' | 'progress'>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const { dpi, quality } = PDF_LEVELS[level];
  const cap = Math.max(1, Math.round(dpi * longestPageInches(doc)));
  const images = recompressible(doc);
  for (let i = 0; i < images.length; i++) {
    if (ctx.signal.aborted) throw new ConvertError('cancelled');
    const img = images[i] as ImageInfo;
    const r = await recompress(img, cap, quality);
    if (r && r.data.length < img.stream.contents.length) {
      const dict = img.stream.dict.clone(doc.context);
      dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
      dict.set(PDFName.of('Width'), PDFNumber.of(r.width));
      dict.set(PDFName.of('Height'), PDFNumber.of(r.height));
      dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
      dict.delete(PDFName.of('DecodeParms'));
      dict.delete(PDFName.of('Length'));
      doc.context.assign(img.ref, PDFRawStream.of(dict, new Uint8Array(r.data)));
    }
    ctx.progress((i + 1) / Math.max(1, images.length));
  }
  return savePdf(doc);
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  // Validation (encrypted, damaged, page-less) happens on the way in, as for every PDF route.
  await loadPdf(first.path);
  const bytes = await readPdfBytes(first.path);
  const inputBytes = (await stat(first.path)).size;
  const o = req.options;
  const mode = str(o.mode, 'level');
  const warnings: Warning[] = [];
  let result: Uint8Array;
  const maxBytes =
    mode === 'percent'
      ? percentTarget(inputBytes, num(o.percent, 50))
      : mode === 'size' && typeof o.maxBytes === 'number'
        ? o.maxBytes
        : null;
  if (maxBytes === null) {
    const level = LEVEL_ORDER.find((l) => l === o.level) ?? 'balanced';
    result = await compressPdf(bytes, level, ctx);
  } else {
    let smallest: Uint8Array | null = null;
    for (const level of LEVEL_ORDER) {
      const r = await compressPdf(bytes, level, {
        signal: ctx.signal,
        progress: () => {},
      });
      if (!smallest || r.length < smallest.length) smallest = r;
      ctx.progress((LEVEL_ORDER.indexOf(level) + 1) / LEVEL_ORDER.length);
      if (r.length <= maxBytes) break;
    }
    result = smallest as Uint8Array;
    if (result.length > maxBytes) warnings.push(missedWarning(maxBytes, result.length));
  }
  if (result.length >= inputBytes) return { outputs: [], warnings: [], skipped: 'already-optimal' };
  const out = join(req.stagingDir, `${req.baseName || 'compressed'}.pdf`);
  await writeFile(out, result);
  return { outputs: [out], warnings };
}

export const pdfCompressRunner: ConverterRunner = { id: 'pdf-compress', run };
