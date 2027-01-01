// A page of a PDF as a small picture, for Merge. Kept in memory: a preview is never written to
// disk.
import { stat } from 'node:fs/promises';
import type { PDFiumDocument } from '@hyzyla/pdfium';
import sharp from 'sharp';
import type { PdfPreviewData } from '../types.ts';
import { openPdfium } from './pdf.ts';

/** Longest side: sharp on a high-density screen at the size the page grid shows it. */
export const PREVIEW_PX = 320;

// Merge asks for the pages of a file one after the other, so the last file stays open: reading
// and parsing a large scan again for each page would take longer than drawing the page.
let open: { key: string; doc: PDFiumDocument } | null = null;
let last: Promise<unknown> = Promise.resolve();

function close(): void {
  open?.doc.destroy();
  open = null;
}

async function documentAt(path: string): Promise<PDFiumDocument> {
  const { size, mtimeMs } = await stat(path);
  const key = `${size}:${mtimeMs}:${path}`;
  if (open?.key !== key) {
    close();
    open = { key, doc: await openPdfium(path) };
  }
  return open.doc;
}

async function render(path: string, pageNumber: number): Promise<PdfPreviewData> {
  const doc = await documentAt(path);
  const pages = doc.getPageCount();
  if (pageNumber > pages) throw new Error(`Page ${pageNumber} of ${pages} was asked for.`);
  const page = doc.getPage(pageNumber - 1);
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
    return { pages, image: new Uint8Array(image) };
  } finally {
    page.close();
  }
}

/** `page` is 1-based. Calls wait for each other, because they share the open document. */
export function previewPdf(path: string, page: number): Promise<PdfPreviewData> {
  const result = last.then(() => render(path, page));
  last = result.catch(() => undefined);
  return result;
}
