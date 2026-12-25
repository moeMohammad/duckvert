// Markdown and HTML → HTML, PDF (Chromium, through main's print window) and DOCX (LibreOffice).
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { runSoffice } from '../lib/office-run.ts';
import { decodeText } from '../lib/text.ts';
import type { ConverterRunner, PageSetup, RunContext, RunRequest, RunResult } from '../types.ts';
import { MARGINS_MM } from './descriptor.ts';
import { inlineImages } from './inline-images.ts';
import { htmlDocument, offlineHtml, renderMarkdown } from './render.ts';

export const MAX_MARKUP_BYTES = 50 * 1024 * 1024;
/** The page handed to the print window or LibreOffice; not an output. */
const PAGE_FILE = 'duckvert-page.html';
const PAGE_SIZES: PageSetup['pageSize'][] = ['A4', 'Letter', 'Legal', 'A3', 'A5'];

export function pageSetup(o: RunRequest['options']): PageSetup {
  const size = PAGE_SIZES.find((s) => s === o.pageSize) ?? 'A4';
  const margins = typeof o.margins === 'string' ? o.margins : 'normal';
  return {
    pageSize: size,
    landscape: o.landscape === true,
    marginMm: MARGINS_MM[margins] ?? MARGINS_MM.normal ?? 20,
    printBackground: o.printBackground !== false,
  };
}

function folderUrl(path: string): string {
  const dir = dirname(path);
  return pathToFileURL(dir.endsWith(sep) ? dir : `${dir}${sep}`).href;
}

async function readText(path: string, warnings: Warning[]): Promise<string> {
  const size = (await stat(path)).size;
  if (size > MAX_MARKUP_BYTES)
    throw new ConvertError(
      'too-large',
      'This file is larger than the 50 MB limit for Markdown and HTML.',
    );
  if (size === 0) throw new ConvertError('input-corrupt', 'The file is empty.');
  return decodeText(await readFile(path), warnings);
}

async function toDocx(
  req: RunRequest,
  ctx: RunContext,
  html: string,
  src: string,
  out: string,
  warnings: Warning[],
) {
  const page = join(req.stagingDir, PAGE_FILE);
  const folder = folderUrl(src);
  await writeFile(page, offlineHtml(await inlineImages(html, folder, warnings), folder));
  try {
    await runSoffice(ctx, {
      input: page,
      stagingDir: req.stagingDir,
      filter: 'docx:MS Word 2007 XML',
      inFilter: 'HTML (StarWriter)',
      output: out,
    });
  } finally {
    await rm(page, { force: true });
  }
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  const warnings: Warning[] = [];
  const o = req.options;
  const base = req.baseName || basename(first.path, extname(first.path)) || 'document';
  const out = join(req.stagingDir, `${base}.${req.to}`);
  const text = await readText(first.path, warnings);
  ctx.progress(null);

  if (first.format === 'md') {
    const body = renderMarkdown(text, { gfm: o.gfm !== false });
    const doc = (baseHref?: string) =>
      htmlDocument(body, {
        title: basename(first.path, extname(first.path)),
        stylesheet: o.stylesheet !== false,
        ...(baseHref ? { baseHref } : {}),
      });
    if (req.to === 'html') await writeFile(out, doc());
    else if (req.to === 'pdf') {
      const page = join(req.stagingDir, PAGE_FILE);
      await writeFile(page, doc(folderUrl(first.path)));
      try {
        await ctx.host.printToPdf(page, out, pageSetup(o));
      } finally {
        await rm(page, { force: true });
      }
    } else if (req.to === 'docx') await toDocx(req, ctx, doc(), first.path, out, warnings);
    else throw new ConvertError('unsupported-route', `Cannot write ${req.to}.`);
  } else if (first.format === 'html') {
    if (req.to === 'pdf') await ctx.host.printToPdf(first.path, out, pageSetup(o));
    else if (req.to === 'docx') await toDocx(req, ctx, text, first.path, out, warnings);
    else throw new ConvertError('unsupported-route', `Cannot write ${req.to}.`);
  } else throw new ConvertError('unsupported-route', `Cannot read ${first.format}.`);

  ctx.progress(1);
  return { outputs: [out], warnings };
}

export const markupRunner: ConverterRunner = { id: 'markup', run };
