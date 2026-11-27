import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { ConvertError } from '../../shared/jobs.ts';
import { loadPdf, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

export const pdfMergeRunner: ConverterRunner = {
  id: 'pdf-merge',
  async run(req, ctx) {
    const out = await PDFDocument.create();
    for (let i = 0; i < req.inputs.length; i++) {
      if (ctx.signal.aborted) throw new ConvertError('cancelled');
      const src = await loadPdf((req.inputs[i] as { path: string }).path);
      const pages = await out.copyPages(src, src.getPageIndices());
      for (const p of pages) out.addPage(p);
      ctx.progress((i + 1) / req.inputs.length);
    }
    const path = join(req.stagingDir, `${req.baseName || 'merged'}.pdf`);
    await writeFile(path, await savePdf(out));
    return { outputs: [path], warnings: [] };
  },
};
