// The Merge tool's list of pages: which pages of which files, in the order they will be written.
import type { FileInfo } from '../../../shared/files.ts';
import type { JobInput } from '../../../shared/jobs.ts';
import { moveItem } from './reorder.ts';

export interface MergePage {
  path: string;
  /** 1-based. null = the whole file, while its page count is not known (or cannot be read). */
  page: number | null;
}

export interface MergeList {
  /** In the order their first pages appear; files with no page left come last. */
  files: FileInfo[];
  pages: MergePage[];
  /** Page count by path, once known. */
  counts: Record<string, number>;
}

export const EMPTY_MERGE: MergeList = { files: [], pages: [], counts: {} };

export const pageKey = (p: MergePage) => `${p.page ?? 'all'}:${p.path}`;

function pagesOf(path: string, count: number | undefined): MergePage[] {
  if (count === undefined) return [{ path, page: null }];
  return Array.from({ length: count }, (_, i) => ({ path, page: i + 1 }));
}

function withPages(m: MergeList, pages: MergePage[]): MergeList {
  const first = new Map<string, number>();
  pages.forEach((p, i) => {
    if (!first.has(p.path)) first.set(p.path, i);
  });
  const at = (f: FileInfo) => first.get(f.path) ?? pages.length;
  return { ...m, pages, files: [...m.files].sort((a, b) => at(a) - at(b)) };
}

/** Adds files at the end; one that is already listed stays where it is. */
export function addFiles(m: MergeList, added: FileInfo[]): MergeList {
  const known = new Set(m.files.map((f) => f.path));
  const fresh = added.filter((f) => !known.has(f.path) && known.add(f.path));
  return withPages({ ...m, files: [...m.files, ...fresh] }, [
    ...m.pages,
    ...fresh.flatMap((f) => pagesOf(f.path, undefined)),
  ]);
}

/** Puts a file's pages where the whole file stood. */
export function setPageCount(m: MergeList, path: string, count: number): MergeList {
  if (!m.pages.some((p) => p.path === path && p.page === null)) return m;
  return {
    ...m,
    counts: { ...m.counts, [path]: count },
    pages: m.pages.flatMap((p) => (p.path === path ? pagesOf(path, count) : [p])),
  };
}

export function removeFile(m: MergeList, path: string): MergeList {
  const { [path]: _, ...counts } = m.counts;
  return {
    files: m.files.filter((f) => f.path !== path),
    pages: m.pages.filter((p) => p.path !== path),
    counts,
  };
}

export function removePage(m: MergeList, index: number): MergeList {
  return withPages(
    m,
    m.pages.filter((_, i) => i !== index),
  );
}

/** Moves one page to another position in the list. */
export function movePage(m: MergeList, from: number, to: number): MergeList {
  return withPages(m, moveItem(m.pages, from, to));
}

/**
 * Moves all pages of a file, together, to the place of another file: in front of that file's
 * first page when moving up, behind its last page when moving down.
 */
export function moveFile(m: MergeList, from: number, to: number): MergeList {
  const path = m.files[from]?.path;
  const target = m.files[to]?.path;
  if (path === undefined || target === undefined || from === to) return m;
  const block = m.pages.filter((p) => p.path === path);
  const rest = m.pages.filter((p) => p.path !== path);
  const at =
    to < from
      ? rest.findIndex((p) => p.path === target)
      : rest.findLastIndex((p) => p.path === target) + 1;
  // No page of the target file is left, so it has no place in the order.
  if (block.length === 0 || (to < from ? at < 0 : at === 0)) return m;
  return withPages(m, rest.toSpliced(at, 0, ...block));
}

const inOrder = (m: MergeList) => m.files.flatMap((f) => pagesOf(f.path, m.counts[f.path]));

/** Every page of every file again, one file after the other. */
export function resetPages(m: MergeList): MergeList {
  return { ...m, pages: inOrder(m) };
}

export function isChanged(m: MergeList): boolean {
  const original = inOrder(m);
  return (
    original.length !== m.pages.length ||
    original.some((p, i) => pageKey(p) !== pageKey(m.pages[i] as MergePage))
  );
}

/** How many pages of a file will be merged. */
export function pagesUsed(m: MergeList): Map<string, number> {
  const used = new Map<string, number>();
  for (const p of m.pages) used.set(p.path, (used.get(p.path) ?? 0) + 1);
  return used;
}

/** Every file whole, in list order: for merging without looking at the pages. */
export function wholeFiles(m: MergeList): JobInput[] {
  return m.files.map((f) => ({ path: f.path, format: f.format ?? '' }));
}

/** One input per run of pages from the same file; a file that is whole and in order has no list. */
export function mergeInputs(m: MergeList): JobInput[] {
  const formats = new Map(m.files.map((f) => [f.path, f.format ?? '']));
  const runs: { path: string; pages: (number | null)[] }[] = [];
  for (const { path, page } of m.pages) {
    const last = runs.at(-1);
    if (last?.path === path) last.pages.push(page);
    else runs.push({ path, pages: [page] });
  }
  return runs.map(({ path, pages }) => {
    const input = { path, format: formats.get(path) ?? '' };
    const whole =
      pages[0] === null ||
      (pages.length === m.counts[path] && pages.every((page, i) => page === i + 1));
    return whole ? input : { ...input, pages: rangesText(pages as number[]) };
  });
}

/** [1, 2, 3, 7] → "1-3,7" */
function rangesText(pages: number[]): string {
  const ranges: [number, number][] = [];
  for (const page of pages) {
    const last = ranges.at(-1);
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
}
