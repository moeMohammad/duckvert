import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFNull, PDFRef } from '@cantoo/pdf-lib';
import { ConvertError } from '../../shared/jobs.ts';
import { type SplitMode, splitGroups } from '../../shared/pages.ts';
import { loadPdf, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

/**
 * copyPages follows every reference, so a link (or a form field shared with another page) would
 * bring whole pages into a part that must not hold them. This blanks the source's pages and their
 * annotations; the function it returns puts back the given pages (0-based) for one copy, then
 * blanks them again.
 */
function isolatePages(src: PDFDocument) {
  const { context } = src;
  const pages = src.getPages().map((page) => {
    const annots = page.node.Annots()?.asArray() ?? [];
    return [page.ref, ...annots.filter((a) => a instanceof PDFRef)].map(
      (ref) => [ref, context.lookup(ref) ?? PDFNull] as const,
    );
  });
  const blank = (page: number) => {
    for (const [ref] of pages[page] ?? []) context.assign(ref, PDFNull);
  };
  pages.forEach((_, i) => {
    blank(i);
  });
  return async <T>(group: number[], copy: () => Promise<T>): Promise<T> => {
    for (const i of group) for (const [ref, object] of pages[i] ?? []) context.assign(ref, object);
    const result = await copy();
    group.forEach(blank);
    return result;
  };
}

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
