import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, type PDFPage } from '@cantoo/pdf-lib';
import { ConvertError, type JobInput } from '../../shared/jobs.ts';
import { selectedPages } from '../../shared/pages.ts';
import { forInput } from '../lib/for-input.ts';
import { isolatePages, loadPdf, savePdf } from '../lib/pdf.ts';
import type { ConverterRunner } from '../types.ts';

/** The wanted pages (0-based) of one file, in the order asked for, ready to be added to `out`. */
async function copyWanted(
  out: PDFDocument,
  src: PDFDocument,
  wanted: number[],
): Promise<PDFPage[]> {
  const unique = [...new Set(wanted)];
  const all = unique.length === src.getPageCount();
  const withPages = all ? null : isolatePages(src);
  const copied: PDFPage[] = [];
  // One copy call for the whole file, so that fonts and images its pages share are stored once.
  // A page that is asked for again needs a page object of its own, hence another round.
  let rest = wanted.map((page, slot) => ({ page, slot }));
  while (rest.length > 0) {
    const round = new Map<number, number>();
    const again: typeof rest = [];
    for (const r of rest) {
      if (round.has(r.page)) again.push(r);
      else round.set(r.page, r.slot);
    }
    const pages = [...round.keys()];
    const copy = () => out.copyPages(src, pages);
    const result = withPages ? await withPages(pages, copy) : await copy();
    [...round.values()].forEach((slot, i) => {
      copied[slot] = result[i] as PDFPage;
    });
    rest = again;
  }
  return copied;
}

export const pdfMergeRunner: ConverterRunner = {
  id: 'pdf-merge',
  async run(req, ctx) {
    const out = await PDFDocument.create();
    // Each file is read once, however often it is listed, and one file at a time is in memory.
    const byPath = new Map<string, { input: JobInput; index: number }[]>();
    req.inputs.forEach((input, index) => {
      const listed = byPath.get(input.path);
      if (listed) listed.push({ input, index });
      else byPath.set(input.path, [{ input, index }]);
    });
    const parts: PDFPage[][] = [];
    let done = 0;
    for (const [path, listed] of byPath) {
      if (ctx.signal.aborted) throw new ConvertError('cancelled');
      await forInput(path, async () => {
        const src = await loadPdf(path);
        const groups = listed.map(({ input }) => {
          const r = selectedPages(input.pages ?? '', src.getPageCount());
          if (!r.ok) throw new ConvertError('shape-mismatch', r.error);
          return r.pages.map((p) => p - 1);
        });
        const copied = await copyWanted(out, src, groups.flat());
        let at = 0;
        listed.forEach(({ index }, i) => {
          const { length } = groups[i] as number[];
          parts[index] = copied.slice(at, at + length);
          at += length;
        });
      });
      done += 1;
      ctx.progress(done / byPath.size);
    }
    for (const part of parts) for (const page of part) out.addPage(page);
    const path = join(req.stagingDir, `${req.baseName || 'merged'}.pdf`);
    await writeFile(path, await savePdf(out));
    return { outputs: [path], warnings: [] };
  },
};
