// The first page of a PDF as a small picture, for the Merge list. Kept in memory: a preview is
// never written to disk.
import sharp from 'sharp';
import type { PdfPreviewData } from '../types.ts';
import { openPdfium } from './pdf.ts';

/** Longest side: sharp on a high-density screen at the size the list shows it. */
export const PREVIEW_PX = 256;

export async function previewPdf(path: string): Promise<PdfPreviewData> {
  const doc = await openPdfium(path);
  try {
    const page = doc.getPage(0);
    try {
      const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
      const scale = PREVIEW_PX / Math.max(w, h);
      const r = await page.render({
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
        render: 'bitmap',
        colorSpace: 'RGBA',
      });
      const image = await sharp(Buffer.from(r.data), {
        raw: { width: r.width, height: r.height, channels: 4 },
      })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 80 })
        .toBuffer();
      // Copied: sharp may return a view into a larger buffer, and all of it would be sent.
      return { pages: doc.getPageCount(), image: new Uint8Array(image) };
    } finally {
      page.close();
    }
  } finally {
    doc.destroy();
  }
}
