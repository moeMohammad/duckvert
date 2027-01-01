// CSV → PDF: a table laid out for paper, as an HTML page for the print window. Column widths are
// worked out here instead of by the browser: a fixed layout is much faster for long tables, and a
// column of long text cannot squeeze the others until their words break.

import { escapeHtml, OUTPUT_CSP, SANS_FONTS } from '../lib/html.ts';
import type { PageSetup } from '../types.ts';
import { detectType } from './csv.ts';

/** Paper in points, portrait. */
const PAPER_PT: Record<PageSetup['pageSize'], readonly [number, number]> = {
  A4: [595, 842],
  Letter: [612, 792],
  Legal: [612, 1008],
  A3: [842, 1191],
  A5: [420, 595],
};
const MM_TO_PT = 72 / 25.4;
/** Left and right padding of a cell plus its border. */
const CELL_EXTRA_PT = 9;
/** A longer word may break; a longer line wraps. In em, about 20 and 400 characters. */
const MAX_WORD = 12;
const MAX_LINE = 240;
/** Lines up to this length should not wrap, if a smaller font or a turned page avoids it. */
const SHORT_LINE = 18;
/** Column names are bold, which is wider. */
const BOLD = 1.12;
/** Room left on the page is shared out, up to this share of a column, for fonts that run wider. */
const SLACK = 0.1;

/** Tried in order; the first that fits every column on one page is used (see layoutTable). */
const SIZES = {
  portrait: [10, 9, 8],
  landscape: [10, 9, 8, 7],
} as const;

export type Orientation = 'auto' | 'portrait' | 'landscape';

/** What one column asks for, in em (multiples of the font size). */
export interface ColumnNeed {
  /** Its longest word: narrower than this, words break. */
  word: number;
  /** Its longest line: wider than this is empty space. */
  line: number;
}

/** Columns that share a page, left to right, each with its width in points. */
export interface Band {
  columns: number[];
  widths: number[];
}

export interface TableLayout {
  landscape: boolean;
  fontPt: number;
  /** More than one when the table is too wide for the paper. */
  bands: Band[];
}

/**
 * The width of each character in the widest of the system fonts in common use (DejaVu Sans, the
 * San Francisco and Inter families). An average will not do: in a column made for its longest
 * number, a font with wider digits would break that number over two lines.
 */
const CHAR_EM = new Float64Array(128).fill(0.65);
for (const [chars, em] of [
  ['il', 0.34],
  [' .,:;\'|!fjrt()[]{}/\\-"', 0.42],
  ['IJL', 0.58],
  ['ABCDEFGHKNOPQRSTUVXYZ', 0.8],
  ['<>=+~^#&', 0.85],
  ['mwMW%@', 1],
] as const)
  for (const char of chars) CHAR_EM[char.charCodeAt(0)] = em;
/** Accented Latin, Greek, Cyrillic, Arabic and the like. */
const OTHER_EM = 0.72;
/** From here on: Chinese, Japanese, Korean and emoji. */
const WIDE = 0x2e80;
const WIDE_EM = 1.2;
const charWidth = (code: number) => (code >= WIDE ? WIDE_EM : (CHAR_EM[code] ?? OTHER_EM));

export function columnNeeds(rows: readonly (readonly string[])[], header: boolean): ColumnNeed[] {
  const needs: ColumnNeed[] = [];
  for (const [r, row] of rows.entries()) {
    const weight = header && r === 0 ? BOLD : 1;
    row.forEach((text, c) => {
      let need = needs[c];
      if (!need) {
        need = { word: 1, line: 1 };
        needs[c] = need;
      }
      if (need.word >= MAX_WORD && need.line >= MAX_LINE) return;
      let word = 0;
      let line = 0;
      for (let i = 0; i < text.length && (need.word < MAX_WORD || need.line < MAX_LINE); i++) {
        const code = text.charCodeAt(i);
        if (code === 10) {
          word = 0;
          line = 0;
          continue;
        }
        const w = charWidth(code) * weight;
        line += w;
        // A line can break after any wide character, so those do not add up to a long word.
        word = code === 32 || code === 9 ? 0 : code >= WIDE ? w : word + w;
        if (word > need.word) need.word = Math.min(word, MAX_WORD);
        if (line > need.line) need.line = Math.min(line, MAX_LINE);
      }
    });
  }
  return needs;
}

const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);

/**
 * Share the width out. Every column gets room for its words; what is left goes evenly to the
 * columns whose lines would wrap, so short ones are complete first and long text takes the rest.
 */
function shareOut(columns: number[], needs: readonly ColumnNeed[], fontPt: number, width: number) {
  const points = (em: number) => em * fontPt + CELL_EXTRA_PT;
  const widths = columns.map((c) => points(needs[c]?.word ?? 1));
  const missing = columns
    .map((c, i) => ({ i, pt: points(needs[c]?.line ?? 1) - (widths[i] ?? 0) }))
    .sort((a, b) => a.pt - b.pt);
  let spare = Math.max(0, width - sum(widths));
  missing.forEach(({ i, pt }, done) => {
    const extra = Math.min(pt, spare / (missing.length - done));
    widths[i] = (widths[i] ?? 0) + extra;
    spare -= extra;
  });
  const slack = Math.min(SLACK, spare / sum(widths));
  return widths.map((w) => w * (1 + slack));
}

export function layoutTable(
  needs: readonly ColumnNeed[],
  page: { pageSize: PageSetup['pageSize']; marginMm: number; orientation: Orientation },
): TableLayout {
  const [short, long] = PAPER_PT[page.pageSize];
  const widthOf = (landscape: boolean) => (landscape ? long : short) - 2 * page.marginMm * MM_TO_PT;
  const least = (c: number, fontPt: number) => (needs[c]?.word ?? 1) * fontPt + CELL_EXTRA_PT;
  const all = needs.map((_, c) => c);

  const choices = (['portrait', 'landscape'] as const)
    .filter((o) => page.orientation === 'auto' || page.orientation === o)
    .flatMap((o) => SIZES[o].map((fontPt) => ({ landscape: o === 'landscape', fontPt })));
  const comfortable = (c: number, fontPt: number) =>
    Math.max(least(c, fontPt), Math.min(needs[c]?.line ?? 1, SHORT_LINE) * fontPt + CELL_EXTRA_PT);
  // First the largest type that keeps short values on one line, then one that keeps words whole.
  for (const room of [comfortable, least]) {
    for (const { landscape, fontPt } of choices) {
      const width = widthOf(landscape);
      if (sum(all.map((c) => room(c, fontPt))) <= width)
        return {
          landscape,
          fontPt,
          bands: [{ columns: all, widths: shareOut(all, needs, fontPt, width) }],
        };
    }
  }

  // Too wide for the paper: the columns that do not fit continue on further pages, as in a
  // spreadsheet program. The first column is repeated, so the rows can still be told apart.
  const { landscape, fontPt } = choices[choices.length - 1] ?? { landscape: true, fontPt: 7 };
  const width = widthOf(landscape);
  const groups: number[][] = [];
  let group = [0];
  for (const c of all.slice(1)) {
    const fits = sum([...group, c].map((x) => least(x, fontPt))) <= width;
    // A page always takes one new column, however wide.
    if (!fits && group.length > 1) {
      groups.push(group);
      group = [0];
    }
    group.push(c);
  }
  groups.push(group);
  return {
    landscape,
    fontPt,
    bands: groups.map((columns) => ({ columns, widths: shareOut(columns, needs, fontPt, width) })),
  };
}

const isNumber = (text: string) => typeof detectType(text) === 'number';

/**
 * Chromium's time to print a table grows much faster than its length: 50,000 cells take a few
 * seconds and 500,000 fail after a minute. Long tables are printed in parts of this size, which
 * are then joined.
 */
const PART_CELLS = 20_000;
const PART_CHARS = 1_000_000;

/** Row ranges `[start, end)` that are printed on their own. Always at least one. */
export function partsOf(
  rows: readonly (readonly string[])[],
  columns: readonly number[],
): [start: number, end: number][] {
  const parts: [number, number][] = [];
  let start = 0;
  let cells = 0;
  let chars = 0;
  rows.forEach((row, r) => {
    const length = columns.reduce((n, c) => n + (row[c]?.length ?? 0), 0);
    if (r > start && (cells + columns.length > PART_CELLS || chars + length > PART_CHARS)) {
      parts.push([start, r]);
      start = r;
      cells = 0;
      chars = 0;
    }
    cells += columns.length;
    chars += length;
  });
  parts.push([start, rows.length]);
  return parts;
}

/** One page file to print: these rows, in the columns of one band. */
export function tablePage(
  rows: readonly (readonly string[])[],
  band: Band,
  o: { title: string; header: readonly string[] | null; fontPt: number },
): string {
  const { columns, widths } = band;
  const { header } = o;
  const pt = (n: number) => `${Math.round(n * 100) / 100}pt`;
  const out: string[] = [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${OUTPUT_CSP}">`,
    `<title>${escapeHtml(o.title)}</title>`,
    `<style>
:root { color-scheme: light; }
body { margin: 0; font: ${o.fontPt}pt/1.35 ${SANS_FONTS}; color: #1f2328; }
table { table-layout: fixed; border-collapse: collapse; }
th, td { border: .5pt solid #b7bfc8; padding: 2pt 4pt; vertical-align: top; text-align: start; unicode-bidi: plaintext; white-space: pre-wrap; overflow-wrap: anywhere; }
th { background: #eff2f5; }
td.n { text-align: right; font-variant-numeric: tabular-nums; }
tr { break-inside: avoid; }
</style>`,
    '</head>',
    '<body>',
    `<table style="width:${pt(sum(widths))}">`,
    `<colgroup>${widths.map((w) => `<col style="width:${pt(w)}">`).join('')}</colgroup>`,
  ];
  if (header) {
    const cells = columns.map((c) => `<th scope="col">${escapeHtml(header[c] ?? '')}</th>`);
    // A <thead> is printed again at the top of every page.
    out.push(`<thead><tr>${cells.join('')}</tr></thead>`);
  }
  out.push('<tbody>');
  for (const row of rows) {
    let line = '<tr>';
    for (const c of columns) {
      const text = row[c] ?? '';
      line += `${isNumber(text) ? '<td class="n">' : '<td>'}${escapeHtml(text)}</td>`;
    }
    out.push(`${line}</tr>`);
  }
  out.push('</tbody></table>', '</body>', '</html>', '');
  return out.join('\n');
}
