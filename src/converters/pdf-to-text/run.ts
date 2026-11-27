// PDF → text: the text layer, page by page. A scanned PDF has none; the file is then empty
// and a warning says why (there is no OCR).
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConvertError } from '../../shared/jobs.ts';
import { loadPdf, openPdfium } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

export const pdfToTextRunner: ConverterRunner = {
  id: 'pdf-to-text',
  async run(req, ctx) {
    const first = req.inputs[0];
    if (!first) throw new ConvertError('internal', 'No input.');
    await loadPdf(first.path);
    const doc = await openPdfium(first.path);
    const pages: string[] = [];
    try {
      const count = doc.getPageCount();
      for (let i = 0; i < count; i++) {
        if (ctx.signal.aborted) throw new ConvertError('cancelled');
        const page = doc.getPage(i);
        try {
          pages.push(page.getText().replace(/\r\n?/g, '\n').trimEnd());
        } finally {
          page.close();
        }
        ctx.progress((i + 1) / count);
      }
    } finally {
      doc.destroy();
    }
    const text = pages.join('\n\n').trim();
    const out = join(req.stagingDir, `${req.baseName || 'text'}.txt`);
    await writeFile(out, text === '' ? '' : `${text}\n`);
    if (text === '') {
      return {
        outputs: [out],
        warnings: [
          {
            code: 'no-text-layer',
            message: 'This PDF has no text layer (it may be scanned), so the text file is empty.',
          },
        ],
        allowEmpty: true,
      };
    }
    return { outputs: [out], warnings: [] };
  },
};
