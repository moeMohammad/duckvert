// RFC 4180 CSV parser and writer, written in-house instead of a CSV package
// (IMPLEMENTATION.md section 1). The parser makes one pass over the string with charCodeAt and
// slices whole fields, so a 50 MB file costs little more than the cells it produces.
import { ConvertError, type Warning } from '../../shared/jobs.ts';

export type CsvCell = string | number | boolean | null;

export interface CsvTable {
  header: string[] | null;
  rows: CsvCell[][];
}

export type CsvDelimiter = ',' | ';' | '\t' | '|';

export interface ParseOptions {
  /** Default 'auto'. */
  delimiter?: CsvDelimiter | 'auto';
  /** Default true: the first non-blank row gives the column names. */
  header?: boolean;
  /** Default true: numbers and booleans become typed cells (see detectType). */
  detectTypes?: boolean;
}

export interface ParseResult {
  table: CsvTable;
  delimiter: string;
  warnings: Warning[];
}

export interface WriteOptions {
  /** Default ','. */
  delimiter?: string;
  /** Default false. A UTF-8 byte-order mark makes Excel read the file as UTF-8. */
  bom?: boolean;
  /** Default '\r\n', the RFC 4180 line ending. */
  lineEnding?: '\n' | '\r\n';
}

const LF = 10;
const CR = 13;
const QUOTE = 34;
const BOM = '﻿';
const CANDIDATES: readonly CsvDelimiter[] = [',', ';', '\t', '|'];
// Enough records to see a pattern, with a character cap so a huge single-line file stays cheap.
const SNIFF_RECORDS = 20;
const SNIFF_CHARS = 1 << 20;
// Doubles hold 15 significant decimal digits exactly; anything longer is likely an ID.
const MAX_SIGNIFICANT_DIGITS = 15;
// No leading zeros (except a lone 0), no leading '+', no bare '.5' or '5.', no spaces.
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    const c = text.charCodeAt(i);
    if (c === LF || (c === CR && text.charCodeAt(i + 1) !== LF)) line++;
  }
  return line;
}

/**
 * Picks the delimiter that splits the first records most consistently, counting only
 * characters outside quotes. A file where no candidate appears is one column and gets ','.
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const start = text.startsWith(BOM) ? 1 : 0;
  const end = Math.min(text.length, start + SNIFF_CHARS);
  const counts: number[][] = CANDIDATES.map(() => []);
  const current = CANDIDATES.map(() => 0);
  let records = 0;
  let inQuotes = false;
  let atFieldStart = true;
  let lineHasContent = false;
  let i = start;
  for (; i < end && records < SNIFF_RECORDS; i++) {
    const c = text.charCodeAt(i);
    if (inQuotes) {
      if (c === QUOTE) {
        if (text.charCodeAt(i + 1) === QUOTE) i++;
        else inQuotes = false;
      }
      continue;
    }
    if (c === LF || c === CR) {
      if (c === CR && text.charCodeAt(i + 1) === LF) i++;
      if (lineHasContent) {
        for (let k = 0; k < CANDIDATES.length; k++) {
          counts[k]?.push(current[k] ?? 0);
          current[k] = 0;
        }
        records++;
      }
      lineHasContent = false;
      atFieldStart = true;
      continue;
    }
    lineHasContent = true;
    // The delimiter is unknown here, so a quote opens a field after any candidate.
    if (c === QUOTE && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }
    const k = CANDIDATES.indexOf(String.fromCharCode(c) as CsvDelimiter);
    if (k >= 0) {
      current[k] = (current[k] ?? 0) + 1;
      atFieldStart = true;
    } else {
      atFieldStart = false;
    }
  }
  // A record cut off by the character cap would skew the counts; one that ends the file is whole.
  if (lineHasContent && !inQuotes && i >= text.length) {
    for (let k = 0; k < CANDIDATES.length; k++) counts[k]?.push(current[k] ?? 0);
  }

  let best: CsvDelimiter = ',';
  let bestLines = 0;
  let bestMode = 0;
  for (let k = 0; k < CANDIDATES.length; k++) {
    const perLine = counts[k] ?? [];
    const frequency = new Map<number, number>();
    for (const n of perLine) if (n > 0) frequency.set(n, (frequency.get(n) ?? 0) + 1);
    for (const [mode, lines] of frequency) {
      if (lines > bestLines || (lines === bestLines && mode > bestMode)) {
        best = CANDIDATES[k] ?? ',';
        bestLines = lines;
        bestMode = mode;
      }
    }
  }
  return best;
}

function significantDigits(raw: string): number {
  let digits = 0;
  let leading = true;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 101 || c === 69) break; // e / E: the exponent is not part of the precision
    if (c < 48 || c > 57) continue;
    if (leading && c === 48) continue;
    leading = false;
    digits++;
  }
  return digits;
}

/**
 * The type a CSV value gets when type detection is on. Anything that would not survive being
 * written back as the same text, or that is commonly an identifier, stays text.
 */
export function detectType(raw: string): CsvCell {
  const first = raw.charCodeAt(0);
  // Cheap first-character test so ordinary text never reaches the regular expression.
  if (first === 116 || first === 84 || first === 102 || first === 70) {
    const lower = raw.length === 4 || raw.length === 5 ? raw.toLowerCase() : '';
    if (lower === 'true') return true;
    if (lower === 'false') return false;
    return raw;
  }
  if (!((first >= 48 && first <= 57) || first === 45)) return raw;
  if (!NUMBER.test(raw)) return raw;
  if (significantDigits(raw) > MAX_SIGNIFICANT_DIGITS) return raw;
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  // '-0' and underflowing exponents such as '1e-400' would come back as a different text.
  if (value === 0 && /[1-9]/.test(raw.split(/[eE]/)[0] ?? '')) return raw;
  if (Object.is(value, -0)) return raw;
  return value;
}

/**
 * Makes column names unique. Empty names become `column_N` (1-based position); a repeated
 * name becomes `name_2`, `name_3`. Names that appear first in the file keep their exact
 * spelling, so a generated name never displaces one the user wrote.
 */
export function uniqueHeaders(names: string[]): string[] {
  const out: (string | undefined)[] = new Array(names.length);
  const used = new Set<string>();
  names.forEach((name, i) => {
    if (name !== '' && !used.has(name)) {
      used.add(name);
      out[i] = name;
    }
  });
  return names.map((name, i) => {
    const claimed = out[i];
    if (claimed !== undefined) return claimed;
    const base = name === '' ? `column_${i + 1}` : name;
    let candidate = base;
    for (let n = 2; used.has(candidate); n++) candidate = `${base}_${n}`;
    used.add(candidate);
    return candidate;
  });
}

/**
 * Parses CSV text. An unquoted empty field is null; a quoted empty field (`""`) is ''. Lines
 * with no characters at all are skipped. Ragged rows are padded with null to the widest row.
 */
export function parseCsv(text: string, options: ParseOptions = {}): ParseResult {
  const useHeader = options.header ?? true;
  const detectTypes = options.detectTypes ?? true;
  const delimiter =
    options.delimiter === undefined || options.delimiter === 'auto'
      ? detectDelimiter(text)
      : options.delimiter;
  const d = delimiter.charCodeAt(0);
  const len = text.length;

  const rows: CsvCell[][] = [];
  // Cast so the closure's assignment is not narrowed away.
  let rawHeader = null as string[] | null;
  let headerPending = useHeader;
  let width = -1;
  let widest = 0;
  let longRows = 0;
  let row: CsvCell[] = [];

  const endRecord = () => {
    if (headerPending) {
      rawHeader = row.map((cell) => (cell === null ? '' : String(cell)));
      headerPending = false;
      width = rawHeader.length;
    } else {
      if (width < 0) width = row.length;
      if (row.length > width) longRows++;
      if (row.length > widest) widest = row.length;
      rows.push(row);
    }
    row = [];
  };

  let i = text.startsWith(BOM) ? 1 : 0;
  while (i < len) {
    let c = text.charCodeAt(i);
    if (row.length === 0 && (c === LF || c === CR)) {
      i += c === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
      continue;
    }
    // The header row is kept as written; type detection applies to data rows only.
    const typed = detectTypes && !headerPending;
    if (c === QUOTE) {
      const open = i;
      let value = '';
      let chunk = i + 1;
      for (;;) {
        const q = text.indexOf('"', chunk);
        if (q < 0) {
          throw new ConvertError(
            'input-corrupt',
            `Unclosed quote starting on line ${lineOf(text, open)}.`,
          );
        }
        if (text.charCodeAt(q + 1) === QUOTE) {
          value += text.slice(chunk, q + 1);
          chunk = q + 2;
          continue;
        }
        value += text.slice(chunk, q);
        i = q + 1;
        break;
      }
      // Text between the closing quote and the delimiter is not RFC 4180; keep it rather than
      // lose data.
      let k = i;
      while (k < len) {
        c = text.charCodeAt(k);
        if (c === d || c === LF || c === CR) break;
        k++;
      }
      if (k > i) value += text.slice(i, k);
      i = k;
      row.push(value === '' || !typed ? value : detectType(value));
    } else {
      let k = i;
      while (k < len) {
        c = text.charCodeAt(k);
        if (c === d || c === LF || c === CR) break;
        k++;
      }
      if (k === i) row.push(null);
      else {
        const raw = text.slice(i, k);
        row.push(typed ? detectType(raw) : raw);
      }
      i = k;
    }

    if (i >= len) break;
    c = text.charCodeAt(i);
    if (c === d) {
      i++;
      // A delimiter at the very end of the text closes an empty last field.
      if (i >= len) row.push(null);
      continue;
    }
    i += c === CR && text.charCodeAt(i + 1) === LF ? 2 : 1;
    endRecord();
  }
  if (row.length > 0) endRecord();

  const warnings: Warning[] = [];
  const columns = Math.max(width, widest, 0);
  for (const r of rows) while (r.length < columns) r.push(null);

  let header: string[] | null = null;
  const headerNames = rawHeader;
  if (headerNames !== null) {
    const names = headerNames.slice();
    while (names.length < columns) names.push('');
    header = uniqueHeaders(names);
  }
  if (longRows > 0) {
    const rowWord = longRows === 1 ? 'row has' : 'rows have';
    warnings.push({
      code: 'extra-columns',
      message:
        headerNames !== null
          ? `${longRows} ${rowWord} more values than the header. The extra values were kept in ${
              columns - width === 1
                ? `a new column named ${header?.[width] ?? ''}`
                : `new columns named ${header?.[width] ?? ''} to ${header?.[columns - 1] ?? ''}`
            }.`
          : `${longRows} ${rowWord} more values than the first row. Shorter rows were filled with empty values.`,
    });
  }
  return { table: { header, rows }, delimiter, warnings };
}

function needsQuotes(value: string, delimiter: string): boolean {
  if (value === '') return false;
  const first = value.charCodeAt(0);
  const last = value.charCodeAt(value.length - 1);
  // Readers that trim unquoted fields would lose these spaces.
  if (first === 32 || first === 9 || last === 32 || last === 9) return true;
  return (
    value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r')
  );
}

function formatCell(cell: CsvCell, delimiter: string): string {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell);
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  return needsQuotes(cell, delimiter) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

/**
 * Writes rows (the header, if any, is the first row). Every row ends with the line ending.
 *
 * Values that start with `=`, `+`, `-` or `@` are written unchanged: Duckvert converts data and
 * does not rewrite it. A spreadsheet program may treat such a cell as a formula when the file is
 * opened; prefixing them (the usual "CSV injection" escape) would corrupt negative numbers and
 * any text that really starts with those characters (U-CSV-12).
 */
export function writeCsv(rows: CsvCell[][], options: WriteOptions = {}): string {
  const delimiter = options.delimiter ?? ',';
  const eol = options.lineEnding ?? '\r\n';
  if (delimiter === '' || /["\r\n]/.test(delimiter)) {
    throw new TypeError('A CSV delimiter must be non-empty and contain no quote or line break.');
  }
  const lines: string[] = new Array(rows.length);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const cells: string[] = new Array(row.length);
    for (let c = 0; c < row.length; c++) cells[c] = formatCell(row[c] ?? null, delimiter);
    lines[r] = cells.join(delimiter) + eol;
  }
  return (options.bom ? BOM : '') + lines.join('');
}
