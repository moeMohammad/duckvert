// PDF → one image per page. Pages are rendered and written one at a time, so a long document
// never has more than one page in memory.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { ConvertError } from '../../shared/jobs.ts';
import { selectedPages } from '../../shared/pages.ts';
import { loadPdf, openPdfium } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

export const pdfToImagesRunner: ConverterRunner = {
  id: 'pdf-to-images',
  async run(req, ctx) {
    const first = req.inputs[0];
    if (!first) throw new ConvertError('internal', 'No input.');
    const o = req.options;
    const dpi = typeof o.dpi === 'number' ? o.dpi : 150;
    const quality = typeof o.quality === 'number' ? o.quality : 85;
    // pdf-lib gives the clear "password-protected" and "damaged" errors before rendering.
    await loadPdf(first.path);
    const doc = await openPdfium(first.path);
    try {
      const sel = selectedPages(typeof o.pages === 'string' ? o.pages : '', doc.getPageCount());
      if (!sel.ok) throw new ConvertError('shape-mismatch', sel.error);
      const outputs: string[] = [];
      for (let i = 0; i < sel.pages.length; i++) {
        if (ctx.signal.aborted) throw new ConvertError('cancelled');
        const n = sel.pages[i] as number;
        const page = doc.getPage(n - 1);
        try {
          // pdfium's own scaling floors the page size first (841.89 pt → 841); give it the
          // exact pixel size instead so every page is size × DPI / 72, rounded.
          const size = page.getOriginalSize();
          const width = Math.max(1, Math.round((size.originalWidth * dpi) / 72));
          const height = Math.max(1, Math.round((size.originalHeight * dpi) / 72));
          const r = await page.render({ width, height, render: 'bitmap', colorSpace: 'RGBA' });
          let img = sharp(Buffer.from(r.data), {
            raw: { width: r.width, height: r.height, channels: 4 },
          }).flatten({ background: '#ffffff' });
          const ext = req.to === 'jpg' ? 'jpg' : req.to;
          if (req.to === 'jpg') img = img.jpeg({ quality });
          else if (req.to === 'webp') img = img.webp({ quality });
          else img = img.png({ compressionLevel: 9 });
          const path = join(req.stagingDir, `page-${String(n).padStart(6, '0')}.${ext}`);
          await writeFile(path, await img.toBuffer());
          outputs.push(path);
        } finally {
          page.close();
        }
        ctx.progress((i + 1) / sel.pages.length, `page ${n}`);
      }
      return { outputs, warnings: [] };
    } finally {
      doc.destroy();
    }
  },
};
