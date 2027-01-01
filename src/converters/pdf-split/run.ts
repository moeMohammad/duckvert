import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { ConvertError } from '../../shared/jobs.ts';
import { type SplitMode, splitGroups } from '../../shared/pages.ts';
import { isolatePages, loadPdf, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

export const pdfSplitRunner: ConverterRunner = {
  id: 'pdf-split',
  async run(req, ctx) {
    const first = req.inputs[0];
    if (!first) throw new ConvertError('internal', 'No input.');
    const src = await loadPdf(first.path);
    const o = req.options;
    const groups = splitGroups(
      (typeof o.mode === 'string' ? o.mode : 'single') as SplitMode,
      src.getPageCount(),
      {
        ranges: typeof o.ranges === 'string' ? o.ranges : '',
        every: typeof o.every === 'number' ? o.every : 1,
      },
    );
    // Ranges are checked before anything is written.
    if (!groups.ok) throw new ConvertError('shape-mismatch', groups.error);
    const outputs: string[] = [];
    const withPages = isolatePages(src);
    for (let i = 0; i < groups.groups.length; i++) {
      if (ctx.signal.aborted) throw new ConvertError('cancelled');
      const part = await PDFDocument.create();
      const group = (groups.groups[i] as number[]).map((p) => p - 1);
      const pages = await withPages(group, () => part.copyPages(src, group));
      for (const p of pages) part.addPage(p);
      const path = join(req.stagingDir, `part-${String(i + 1).padStart(6, '0')}.pdf`);
      await writeFile(path, await savePdf(part));
      outputs.push(path);
      ctx.progress((i + 1) / groups.groups.length);
    }
    return { outputs, warnings: [] };
  },
};
