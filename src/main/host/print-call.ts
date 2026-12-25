// Checks a worker's printToPdf call against the job it is running. The worker is not trusted
// to choose what the print window may read: main derives the allowed folders from the job.
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { PageSetup, RunRequest } from '../../converters/types.ts';

export const PAGE_SIZES: readonly PageSetup['pageSize'][] = ['A4', 'Letter', 'Legal', 'A3', 'A5'];
export const MAX_MARGIN_MM = 50;

export type PrintCall =
  | { ok: true; htmlPath: string; outPath: string; page: PageSetup; folders: string[] }
  | { ok: false; error: string };

/** Whether `path` is below `folder`. A name that only starts with two dots is not a way out. */
export function inside(folder: string, path: string): boolean {
  const rel = relative(resolve(folder), resolve(path));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function pageSetup(v: unknown): PageSetup | null {
  if (typeof v !== 'object' || v === null) return null;
  const p = v as Record<string, unknown>;
  if (!PAGE_SIZES.includes(p.pageSize as PageSetup['pageSize'])) return null;
  if (typeof p.landscape !== 'boolean' || typeof p.printBackground !== 'boolean') return null;
  if (
    typeof p.marginMm !== 'number' ||
    !Number.isFinite(p.marginMm) ||
    p.marginMm < 0 ||
    p.marginMm > MAX_MARGIN_MM
  )
    return null;
  return {
    pageSize: p.pageSize as PageSetup['pageSize'],
    landscape: p.landscape,
    marginMm: p.marginMm,
    printBackground: p.printBackground,
  };
}

/**
 * The page must be the job's own input or a file the runner wrote in staging; the PDF must go
 * into staging. The window may read the page's folder and, for a staged page, the source's
 * folder (so relative images next to a Markdown file load).
 */
export function checkPrintCall(args: unknown[], request: RunRequest | null): PrintCall {
  if (!request) return { ok: false, error: 'No job is running.' };
  const [htmlPath, outPath, rawPage] = args;
  if (typeof htmlPath !== 'string' || typeof outPath !== 'string' || !isAbsolute(htmlPath))
    return { ok: false, error: 'Bad arguments' };
  const page = pageSetup(rawPage);
  if (!page) return { ok: false, error: 'Bad page setup' };
  const staging = request.stagingDir;
  if (!inside(staging, outPath) || extname(outPath).toLowerCase() !== '.pdf')
    return { ok: false, error: 'The PDF must be written in the staging folder.' };
  const inputs = request.inputs.map((i) => resolve(i.path));
  const isInput = inputs.includes(resolve(htmlPath));
  if (!isInput && !inside(staging, htmlPath))
    return { ok: false, error: 'The page is neither the input nor in the staging folder.' };
  const folders = isInput
    ? [dirname(resolve(htmlPath))]
    : [dirname(resolve(htmlPath)), ...inputs.map((p) => dirname(p))];
  return { ok: true, htmlPath: resolve(htmlPath), outPath: resolve(outPath), page, folders };
}
