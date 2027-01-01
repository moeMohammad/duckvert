// Images → PDF: one page per image (and per page of a TIFF), in the given order. JPEGs are
// embedded unchanged (unless EXIF says they need turning); other images become PNG (with
// transparency) or JPEG.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, type PDFImage } from '@cantoo/pdf-lib';
import sharp, { type Metadata, type SharpOptions } from 'sharp';
import { ConvertError } from '../../shared/jobs.ts';
import { mapSharpError, PIXEL_LIMIT, readImage } from '../image/run.ts';
import { forInput } from '../lib/for-input.ts';
import { MM_TO_PT, PAGE_SIZES, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

interface Placed {
  image: PDFImage;
  widthPt: number;
  heightPt: number;
}

interface Input {
  path: string;
  format: string;
}

/** A TIFF can hold several pages (scans, faxes); each has its own size, DPI and orientation. */
async function pageCount(src: Buffer, format: string): Promise<number> {
  if (format !== 'tiff') return 1;
  try {
    return (await sharp(src, { limitInputPixels: PIXEL_LIMIT }).metadata()).pages ?? 1;
  } catch (err) {
    throw mapSharpError(err);
  }
}

async function embed(
  doc: PDFDocument,
  src: Buffer,
  input: Input,
  pageIndex: number,
  quality: number,
): Promise<Placed> {
  const open: SharpOptions = {
    limitInputPixels: PIXEL_LIMIT,
    ...(input.format === 'svg' ? { density: 144 } : {}),
    ...(input.format === 'tiff' ? { page: pageIndex } : {}),
  };
  let meta: Metadata;
  try {
    meta = await sharp(src, open).metadata();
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
      image = await doc.embedJpg(src);
    } else {
      const pipeline = sharp(src, { ...open, autoOrient: true });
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
    const place = (placed: Placed) => {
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
      doc.addPage([pageW, pageH]).drawImage(placed.image, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    };
    for (let i = 0; i < req.inputs.length; i++) {
      const input = req.inputs[i] as Input;
      await forInput(input.path, async () => {
        if (ctx.signal.aborted) throw new ConvertError('cancelled');
        const src = await readImage(input, req, ctx);
        const pages = await pageCount(src, input.format);
        for (let p = 0; p < pages; p++) {
          if (ctx.signal.aborted) throw new ConvertError('cancelled');
          place(await embed(doc, src, input, p, quality));
          ctx.progress((i + (p + 1) / pages) / req.inputs.length);
        }
      });
    }
    const out = join(req.stagingDir, `${req.baseName || 'images'}.pdf`);
    await writeFile(out, await savePdf(doc));
    return { outputs: [out], warnings: [] };
  },
};
