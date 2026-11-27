// Page ranges as people type them ("1-3, 7, 10-"), shared by the PDF runners and the UI.
export interface PageRange {
  /** 1-based, inclusive. */
  start: number;
  /** null = to the last page. */
  end: number | null;
}

export type RangeResult = { ok: true; ranges: PageRange[] } | { ok: false; error: string };

export function parseRanges(text: string): RangeResult {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, error: 'Enter at least one page or range.' };
  const ranges: PageRange[] = [];
  for (const part of trimmed.split(',')) {
    const p = part.trim();
    if (p === '') return { ok: false, error: 'There is an empty item between commas.' };
    const m = /^(\d+)\s*(?:(-)\s*(\d*))?$/.exec(p);
    if (!m) return { ok: false, error: `"${p}" is not a page number or a range like 2-5.` };
    const start = Number(m[1]);
    const end = m[2] ? (m[3] ? Number(m[3]) : null) : start;
    if (start < 1) return { ok: false, error: 'Pages are numbered from 1.' };
    if (end !== null && end < start) return { ok: false, error: `"${p}" ends before it starts.` };
    ranges.push({ start, end });
  }
  return { ok: true, ranges };
}

/** Each range as a list of page numbers, checked against the document's page count. */
export function resolveRanges(
  ranges: PageRange[],
  pageCount: number,
): { ok: true; groups: number[][] } | { ok: false; error: string } {
  const groups: number[][] = [];
  for (const r of ranges) {
    const end = r.end ?? pageCount;
    if (r.start > pageCount || end > pageCount) {
      return {
        ok: false,
        error: `Page ${Math.max(r.start, end)} does not exist; this PDF has ${pageCount} page${pageCount === 1 ? '' : 's'}.`,
      };
    }
    const g: number[] = [];
    for (let p = r.start; p <= end; p++) g.push(p);
    groups.push(g);
  }
  return { ok: true, groups };
}

export type SplitMode = 'ranges' | 'every' | 'single';

/** Page groups (1-based) for each split mode; one output file per group. */
export function splitGroups(
  mode: SplitMode,
  pageCount: number,
  o: { ranges?: string; every?: number },
): { ok: true; groups: number[][] } | { ok: false; error: string } {
  if (pageCount < 1) return { ok: false, error: 'The PDF has no pages.' };
  if (mode === 'single')
    return { ok: true, groups: Array.from({ length: pageCount }, (_, i) => [i + 1]) };
  if (mode === 'every') {
    const n = Math.floor(o.every ?? 0);
    if (!(n >= 1)) return { ok: false, error: 'Enter how many pages go in each file.' };
    const groups: number[][] = [];
    for (let p = 1; p <= pageCount; p += n)
      groups.push(Array.from({ length: Math.min(n, pageCount - p + 1) }, (_, i) => p + i));
    return { ok: true, groups };
  }
  const parsed = parseRanges(o.ranges ?? '');
  if (!parsed.ok) return parsed;
  return resolveRanges(parsed.ranges, pageCount);
}

/** The pages a range text selects, flattened and in order (for PDF → images). Empty text = all. */
export function selectedPages(
  text: string,
  pageCount: number,
): { ok: true; pages: number[] } | { ok: false; error: string } {
  if (text.trim() === '')
    return { ok: true, pages: Array.from({ length: pageCount }, (_, i) => i + 1) };
  const parsed = parseRanges(text);
  if (!parsed.ok) return parsed;
  const r = resolveRanges(parsed.ranges, pageCount);
  if (!r.ok) return r;
  return { ok: true, pages: [...new Set(r.groups.flat())] };
}
