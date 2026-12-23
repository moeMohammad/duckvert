// Images → PDF: one page per image, in the given order. JPEGs are embedded unchanged (unless
// EXIF says they need turning); other images become PNG (with transparency) or JPEG.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, type PDFImage } from '@cantoo/pdf-lib';
import sharp, { type Metadata } from 'sharp';
import { ConvertError } from '../../shared/jobs.ts';
import { mapSharpError, PIXEL_LIMIT, readInput } from '../image/run.ts';
import { decodeToPng } from '../lib/bridge.ts';
import { forInput } from '../lib/for-input.ts';
import { largestEntry, readIcoDirectory } from '../lib/ico.ts';
import { MM_TO_PT, PAGE_SIZES, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner, RunContext, RunRequest } from '../types.ts';

interface Placed {
  image: PDFImage;
  widthPt: number;
  heightPt: number;
}

async function sourceFor(
  input: { path: string; format: string },
  req: RunRequest,
  ctx: RunContext,
): Promise<string | Buffer> {
  if (input.format === 'heic' || input.format === 'bmp')
    return decodeToPng(input.path, input.format, req.stagingDir, ctx);
  if (input.format === 'ico') {
    const data = await readFile(input.path);
    const e = largestEntry(readIcoDirectory(data));
    return e.isPng
      ? data.subarray(e.offset, e.offset + e.size)
      : decodeToPng(input.path, 'ico', req.stagingDir, ctx, { streamIndex: e.index });
  }
  return readInput(input.path);
}

async function embed(
  doc: PDFDocument,
  input: { path: string; format: string },
  req: RunRequest,
  ctx: RunContext,
  quality: number,
): Promise<Placed> {
  const src = await sourceFor(input, req, ctx);
  let meta: Metadata;
  try {
    meta = await sharp(src, {
      limitInputPixels: PIXEL_LIMIT,
      ...(input.format === 'svg' ? { density: 144 } : {}),
    }).metadata();
  } catch (err) {
    throw mapSharpError(err);
  }
  const dpi = meta.density && meta.density > 0 ? meta.density : 72;
  const orientation = meta.orientation ?? 1;
  const swap = orientation >= 5;
  const w = (swap ? meta.height : meta.width) ?? 0;
  const h = (swap ? meta.width : meta.height) ?? 0;
  if (w === 0 || h === 0) throw new ConvertError('input-corrupt', 'The image has no pixels.');
  let image: PDFImage;
  try {
    if (input.format === 'jpg' && orientation === 1 && meta.space !== 'cmyk') {
      image = await doc.embedJpg(await readFile(input.path));
    } else {
      const pipeline = sharp(src, {
        limitInputPixels: PIXEL_LIMIT,
        autoOrient: true,
        ...(input.format === 'svg' ? { density: 144 } : {}),
      });
      // Copied: sharp's wasm build returns a view into its memory, and pdf-lib's PNG decoder
      // reads the underlying ArrayBuffer from offset 0 ("The input is not a PNG file!").
      if (meta.hasAlpha)
        image = await doc.embedPng(new Uint8Array(await pipeline.png().toBuffer()));
      else
        image = await doc.embedJpg(
          new Uint8Array(await pipeline.toColourspace('srgb').jpeg({ quality }).toBuffer()),
        );
    }
  } catch (err) {
    throw err instanceof ConvertError ? err : mapSharpError(err);
  }
  return { image, widthPt: (w * 72) / dpi, heightPt: (h * 72) / dpi };
}

export const pdfFromImagesRunner: ConverterRunner = {
  id: 'pdf-from-images',
  async run(req, ctx) {
    const o = req.options;
    const pageSize = typeof o.pageSize === 'string' ? o.pageSize : 'fit';
    const orientation = typeof o.orientation === 'string' ? o.orientation : 'auto';
    const margin = (typeof o.marginMm === 'number' ? o.marginMm : 0) * MM_TO_PT;
    const quality = typeof o.quality === 'number' ? o.quality : 90;
    const doc = await PDFDocument.create();
    for (let i = 0; i < req.inputs.length; i++) {
      if (ctx.signal.aborted) throw new ConvertError('cancelled');
      const input = req.inputs[i] as { path: string; format: string };
      const placed = await forInput(input.path, () => embed(doc, input, req, ctx, quality));
      let pageW: number;
      let pageH: number;
      let drawW = placed.widthPt;
      let drawH = placed.heightPt;
      if (pageSize === 'fit') {
        pageW = drawW + 2 * margin;
        pageH = drawH + 2 * margin;
      } else {
        const [a, b] = PAGE_SIZES[pageSize] ?? PAGE_SIZES.a4 ?? [595.28, 841.89];
        const landscape = orientation === 'landscape' || (orientation === 'auto' && drawW > drawH);
        [pageW, pageH] = landscape ? [b, a] : [a, b];
        const scale = Math.min((pageW - 2 * margin) / drawW, (pageH - 2 * margin) / drawH);
        drawW *= scale;
        drawH *= scale;
      }
      const page = doc.addPage([pageW, pageH]);
      page.drawImage(placed.image, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
      ctx.progress((i + 1) / req.inputs.length);
    }
    const out = join(req.stagingDir, `${req.baseName || 'images'}.pdf`);
    await writeFile(out, await savePdf(doc));
    return { outputs: [out], warnings: [] };
  },
};
