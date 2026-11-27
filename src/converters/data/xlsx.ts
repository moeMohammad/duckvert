// In-house XLSX reader and writer for cell values (docs/XLSX-LIBRARY.md sections 5 and 6).
import { open } from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { openZip, writeZip, type ZipArchive } from '../lib/zip.ts';

export type Cell = string | number | boolean | null;

export interface Sheet {
  name: string;
  rows: Cell[][];
}

export interface ReadXlsxOptions {
  /** 'first', 'all', or the name of one sheet. */
  sheet: 'first' | 'all' | string;
}

// 64 MB, as first specified, peaked at 1.72 GB of memory; 40 MB keeps a worker near 1 GB.
export const XLSX_MAX_PART_SIZE = 40 * 1024 * 1024;
export const XLSX_MAX_CELLS = 5_000_000;
export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLUMNS = 16_384;
export const XLSX_MAX_TEXT = 32_767;
const XLSX_MAX_SHEET_NAME = 31;

const MSG_CORRUPT = 'This file is not a valid Excel workbook.';
const MSG_TOO_LARGE = 'This workbook is too large to convert. Try splitting it.';

// ---------------------------------------------------------------------------------------------
// Small pure helpers (exported for tests)

/** `A` → 0, `Z` → 25, `AA` → 26. Returns -1 for anything that is not 1–3 letters. */
export function columnIndex(letters: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return -1;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 0 → `A`, 26 → `AA`. */
export function columnLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** `BC12` → { row: 11, col: 54 } (both 0-based), or null when malformed. */
export function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^([A-Za-z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!m || m[1] === undefined || m[2] === undefined) return null;
  return { col: columnIndex(m[1]), row: Number(m[2]) - 1 };
}

const BUILTIN_DATE_IDS: readonly [number, number][] = [
  [14, 22],
  [27, 36],
  [45, 47],
  [50, 58],
];

/** Whether a number format code displays a date or time (section 5.2, "Date format rule"). */
export function isDateFormatCode(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"?/g, '')
    .replace(/\\./g, '')
    // `_x` pads by the width of x and `*x` repeats x; both name a literal character.
    .replace(/[_*]./g, '')
    .replace(/\[([^\]]*)\]?/g, (whole, inner: string) =>
      /^(h{1,2}|m{1,2}|s{1,2})$/i.test(inner) ? whole : '',
    );
  return /[dmyhs]/i.test(stripped);
}

export function isDateFormatId(id: number, customCodes: ReadonlyMap<number, string>): boolean {
  if (BUILTIN_DATE_IDS.some(([lo, hi]) => id >= lo && id <= hi)) return true;
  const code = customCodes.get(id);
  return code !== undefined && isDateFormatCode(code);
}

const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_SERIAL = 25_569;
const MAX_DATE_MS = Date.UTC(9999, 11, 31, 23, 59, 59);

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** Converts an Excel date serial to ISO text (section 5.4). Out-of-range serials stay numbers. */
export function serialToIso(serial: number, date1904: boolean): string | number {
  if (!Number.isFinite(serial) || serial < 0) return serial;
  const whole = Number.isInteger(serial);
  const timeOnly = serial > 0 && serial < 1;
  let s = date1904 ? serial + 1462 : serial;
  if (s === 60) return '1900-02-29';
  // Excel counts a 1900-02-29 that never existed, so serials before it are one day early.
  if (s < 60) s += 1;
  const ms = Math.round(((s - UNIX_EPOCH_SERIAL) * MS_PER_DAY) / 1000) * 1000;
  if (ms > MAX_DATE_MS) return serial;
  const d = new Date(ms);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (whole) return date;
  if (timeOnly) return time;
  return `${date}T${time}`;
}

/** Decodes Excel's `_xHHHH_` escapes; `_x005F_` protects a literal underscore. */
export function decodeXEscapes(text: string): string {
  if (!text.includes('_x')) return text;
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

// XML 1.0 cannot carry these at all; \r would be normalised to \n by any reader.
function isXmlUnsafe(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0xfffe || code === 0xffff;
}

function escapeUnsafe(text: string): string {
  let out = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (!isXmlUnsafe(code)) continue;
    out += `${text.slice(start, i)}_x${code.toString(16).toUpperCase().padStart(4, '0')}_`;
    start = i + 1;
  }
  return start === 0 ? text : out + text.slice(start);
}

/** Encodes text for an inline-string `<t>`: XML escapes plus `_xHHHH_` for unsafe characters. */
export function encodeCellText(text: string): string {
  return escapeUnsafe(text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_'))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Makes names valid and unique for Excel (section 6, "Sheet names"). */
export function cleanSheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    let base = trimName(cut(trimName(raw.replace(/[\\/?*[\]:]/g, '')), XLSX_MAX_SHEET_NAME));
    if (base === '') base = `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = trimName(cut(base, XLSX_MAX_SHEET_NAME - suffix.length)) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

function trimName(name: string): string {
  return name.replace(/^[' ]+|[' ]+$/g, '');
}

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

// ---------------------------------------------------------------------------------------------
// XML access

type Node = Record<string, unknown>;

const ARRAY_TAGS = new Set([
  'sheet',
  'Relationship',
  'si',
  'r',
  'row',
  'c',
  'xf',
  'numFmt',
  'mergeCell',
]);

// Entities are decoded by us (decodeXml) because the parser leaves numeric references such as
// `&#10;` undecoded; decoding everything in one place keeps `&amp;#10;` correct too.
const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  // The callbacks never look at the path, and building it costs about 15% on large sheets.
  jPath: false,
  isArray: (name, _path, _leaf, isAttribute) => !isAttribute && ARRAY_TAGS.has(name),
});

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXml(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[a-z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const cp = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

function parseXml(data: Buffer, part: string): Node {
  let text: string;
  if (data[0] === 0xff && data[1] === 0xfe) text = data.subarray(2).toString('utf16le');
  else text = data.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (/<!DOCTYPE/i.test(text)) {
    throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (${part} contains a DOCTYPE)`);
  }
  const root: unknown = parser.parse(text);
  const node = asNode(root);
  if (!node) throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (${part} is not XML)`);
  return node;
}

function asNode(value: unknown): Node | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Node)
    : undefined;
}

function child(node: Node | undefined, name: string): Node | undefined {
  return node ? asNode(node[name]) : undefined;
}

function children(node: Node | undefined, name: string): Node[] {
  if (!node) return [];
  const value = node[name];
  const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
  // An empty element such as `<row/>` parses as '' rather than an object.
  return items.map((item) => asNode(item) ?? {});
}

function attr(node: Node | undefined, name: string): string | undefined {
  const value = node?.[`@_${name}`];
  return typeof value === 'string' ? decodeXml(value) : undefined;
}

/** Text content of an element that may be a bare string or an object with `#text`. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return decodeXml(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  const node = asNode(value);
  const inner = node?.['#text'];
  return typeof inner === 'string' ? decodeXml(inner) : '';
}

/** Text of a shared-string item or an inline string: `t`, or the concatenated `r/t` runs. */
function richText(node: Node | undefined): string {
  if (!node) return '';
  let out = node.t !== undefined ? textOf(node.t) : '';
  for (const run of children(node, 'r')) out += textOf(run.t);
  return decodeXEscapes(out);
}

// ---------------------------------------------------------------------------------------------
// Reader

interface WorkbookSheet {
  name: string;
  part: string | null;
  kind: string;
}

interface ReadContext {
  zip: ZipArchive;
  lowerNames: Map<string, string>;
}

/** OPC part names are case-insensitive; prefer the exact name, then any case. */
function findPart(ctx: ReadContext, name: string): string | null {
  if (ctx.zip.has(name)) return name;
  return ctx.lowerNames.get(name.toLowerCase()) ?? null;
}

async function readPart(ctx: ReadContext, name: string): Promise<Node | null> {
  const found = findPart(ctx, name);
  if (found === null) return null;
  return parseXml(await ctx.zip.read(found), found);
}

function resolveTarget(baseDir: string, target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // A malformed escape is left as written; the lookup will then simply miss.
  }
  const joined = decoded.startsWith('/') ? decoded.slice(1) : `${baseDir}${decoded}`;
  const out: string[] = [];
  for (const seg of joined.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function dirOf(part: string): string {
  const i = part.lastIndexOf('/');
  return i < 0 ? '' : part.slice(0, i + 1);
}

function relsPathFor(part: string): string {
  const i = part.lastIndexOf('/');
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`;
}

interface Relationship {
  type: string;
  target: string;
}

async function readRels(ctx: ReadContext, part: string): Promise<Map<string, Relationship>> {
  const map = new Map<string, Relationship>();
  const xml = await readPart(ctx, relsPathFor(part));
  const base = dirOf(part);
  for (const rel of children(child(xml ?? undefined, 'Relationships'), 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (id === undefined || target === undefined || attr(rel, 'TargetMode') === 'External') {
      continue;
    }
    map.set(id, { type: attr(rel, 'Type') ?? '', target: resolveTarget(base, target) });
  }
  return map;
}

function relOfType(rels: Map<string, Relationship>, suffix: string): string | null {
  for (const rel of rels.values()) if (rel.type.endsWith(suffix)) return rel.target;
  return null;
}

async function findWorkbook(ctx: ReadContext): Promise<string> {
  const rootRels = await readRels(ctx, '');
  const fromRels = relOfType(rootRels, '/officeDocument');
  const part = fromRels !== null ? findPart(ctx, fromRels) : null;
  const wb = part ?? findPart(ctx, 'xl/workbook.xml');
  if (wb === null) throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (no workbook part)`);
  return wb;
}

async function readSharedStrings(ctx: ReadContext, part: string | null): Promise<string[]> {
  if (part === null) return [];
  const xml = await readPart(ctx, part);
  return children(child(xml ?? undefined, 'sst'), 'si').map(richText);
}

async function readDateStyles(ctx: ReadContext, part: string | null): Promise<boolean[]> {
  if (part === null) return [];
  const sheet = child((await readPart(ctx, part)) ?? undefined, 'styleSheet');
  const custom = new Map<number, string>();
  for (const fmt of children(child(sheet, 'numFmts'), 'numFmt')) {
    const id = Number(attr(fmt, 'numFmtId'));
    const code = attr(fmt, 'formatCode');
    if (Number.isInteger(id) && code !== undefined) custom.set(id, code);
  }
  return children(child(sheet, 'cellXfs'), 'xf').map((xf) => {
    const id = Number(attr(xf, 'numFmtId') ?? '0');
    return Number.isInteger(id) && isDateFormatId(id, custom);
  });
}

interface SheetContext {
  strings: string[];
  isDate: boolean[];
  date1904: boolean;
  errors: number;
  uncalculated: boolean;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function cellValue(c: Node, sc: SheetContext): Cell {
  const type = attr(c, 't') ?? 'n';
  if (type === 'inlineStr' && c.is !== undefined) return richText(asNode(c.is));
  if (c.v === undefined) {
    if (c.f !== undefined) sc.uncalculated = true;
    return null;
  }
  const v = textOf(c.v);
  switch (type) {
    case 's': {
      const s = /^\d+$/.test(v) ? sc.strings[Number(v)] : undefined;
      if (s === undefined) {
        throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (bad shared string ${v})`);
      }
      return s;
    }
    case 'str':
    case 'inlineStr':
      return decodeXEscapes(v);
    case 'd':
      return v;
    case 'b':
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
      return v === '' ? null : v;
    case 'e':
      sc.errors++;
      return null;
    default: {
      if (v === '') {
        if (c.f !== undefined) sc.uncalculated = true;
        return null;
      }
      // Anything that is not a plain decimal is kept as text rather than guessed at.
      if (!NUMBER.test(v)) return v;
      const n = Number(v);
      const style = attr(c, 's');
      if (style !== undefined && /^\d+$/.test(style) && sc.isDate[Number(style)]) {
        return serialToIso(n, sc.date1904);
      }
      return n;
    }
  }
}

function readSheet(xml: Node, name: string, sc: SheetContext): Cell[][] {
  const sheetData = child(child(xml, 'worksheet'), 'sheetData');
  // Cells are collected sparsely and the grid is sized only after the cell limit is checked,
  // so a lone cell at XFD1048576 cannot allocate a billion-cell array.
  const rows = new Map<number, Map<number, Cell>>();
  let lastRow = -1;
  let maxRow = -1;
  let maxCol = -1;
  for (const row of children(sheetData, 'row')) {
    const rowAttr = attr(row, 'r');
    let rowIndex = lastRow + 1;
    if (rowAttr !== undefined) {
      if (!/^[1-9][0-9]{0,6}$/.test(rowAttr)) {
        throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (bad row number ${rowAttr})`);
      }
      rowIndex = Number(rowAttr) - 1;
    }
    let curRow = rowIndex;
    let curCol = -1;
    for (const c of children(row, 'c')) {
      const ref = attr(c, 'r');
      if (ref !== undefined) {
        const pos = parseCellRef(ref);
        if (!pos) throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (bad cell ${ref})`);
        curRow = pos.row;
        curCol = pos.col;
      } else {
        curCol++;
      }
      if (curRow >= XLSX_MAX_ROWS || curCol >= XLSX_MAX_COLUMNS) {
        throw new ConvertError('too-large', `${MSG_TOO_LARGE} (a cell is outside the sheet grid)`);
      }
      const value = cellValue(c, sc);
      if (value === null) continue;
      let cells = rows.get(curRow);
      if (!cells) {
        cells = new Map();
        rows.set(curRow, cells);
      }
      cells.set(curCol, value);
      if (curRow > maxRow) maxRow = curRow;
      if (curCol > maxCol) maxCol = curCol;
    }
    lastRow = rowAttr === undefined ? curRow : rowIndex;
  }
  if ((maxRow + 1) * (maxCol + 1) > XLSX_MAX_CELLS) {
    throw new ConvertError(
      'too-large',
      `${MSG_TOO_LARGE} (sheet '${name}' spans ${maxRow + 1} rows by ${maxCol + 1} columns)`,
    );
  }
  const out: Cell[][] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cells = rows.get(r);
    if (!cells) {
      out.push([]);
      continue;
    }
    let width = 0;
    for (const col of cells.keys()) if (col + 1 > width) width = col + 1;
    const line: Cell[] = new Array(width).fill(null);
    for (const [col, value] of cells) line[col] = value;
    out.push(line);
  }
  return out;
}

async function checkSignature(file: string): Promise<void> {
  let head: Buffer;
  try {
    const fh = await open(file, 'r');
    try {
      head = Buffer.alloc(4);
      await fh.read(head, 0, 4, 0);
    } finally {
      await fh.close();
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
    throw new ConvertError('input-unreadable', `Could not open the file (${code}).`);
  }
  if (head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new ConvertError(
      'input-unreadable',
      'This workbook is password-protected or in the old .xls format.',
    );
  }
}

function warningNonWorksheet(name: string): Warning {
  return {
    code: 'skipped-non-worksheet',
    message: `Sheet '${name}' is a chart or macro sheet, not a table of cells, and was skipped.`,
  };
}

export async function readXlsx(
  file: string,
  opts: ReadXlsxOptions,
): Promise<{ sheets: Sheet[]; warnings: Warning[] }> {
  await checkSignature(file);
  const zip = await openZip(file, { maxEntrySize: XLSX_MAX_PART_SIZE });
  try {
    return await readWorkbook(zip, opts);
  } catch (err) {
    if (err instanceof ConvertError) throw err;
    const detail = err instanceof Error ? err.message : String(err);
    throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (${detail})`);
  } finally {
    await zip.close();
  }
}

async function readWorkbook(
  zip: ZipArchive,
  opts: ReadXlsxOptions,
): Promise<{ sheets: Sheet[]; warnings: Warning[] }> {
  const ctx: ReadContext = {
    zip,
    lowerNames: new Map(zip.entries.map((e) => [e.name.toLowerCase(), e.name])),
  };
  const wbPart = await findWorkbook(ctx);
  const wb = child((await readPart(ctx, wbPart)) ?? undefined, 'workbook');
  if (!wb) throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (no workbook element)`);
  const rels = await readRels(ctx, wbPart);
  const date1904Attr = attr(child(wb, 'workbookPr'), 'date1904');
  const date1904 = date1904Attr === '1' || date1904Attr === 'true';

  const all: WorkbookSheet[] = children(child(wb, 'sheets'), 'sheet').map((s, i) => {
    const rel = rels.get(attr(s, 'id') ?? '');
    const kind = rel ? (rel.type.split('/').pop() ?? '') : '';
    return {
      name: attr(s, 'name') ?? `Sheet${i + 1}`,
      part: rel ? rel.target : null,
      kind,
    };
  });
  const isWorksheet = (s: WorkbookSheet) => s.kind === 'worksheet';

  const warnings: Warning[] = [];
  let selected: WorkbookSheet[];
  if (opts.sheet === 'all') {
    selected = all.filter(isWorksheet);
    for (const s of all) if (!isWorksheet(s)) warnings.push(warningNonWorksheet(s.name));
  } else if (opts.sheet === 'first') {
    const index = all.findIndex(isWorksheet);
    selected = index < 0 ? [] : all.slice(index, index + 1);
    for (const s of all.slice(0, Math.max(index, 0))) warnings.push(warningNonWorksheet(s.name));
  } else {
    const wanted = opts.sheet;
    const match =
      all.find((s) => s.name === wanted) ??
      all.find((s) => s.name.toLowerCase() === wanted.toLowerCase());
    if (!match) {
      throw new ConvertError('shape-mismatch', `No sheet named '${wanted}' in this workbook.`);
    }
    if (!isWorksheet(match)) {
      throw new ConvertError(
        'shape-mismatch',
        `Sheet '${match.name}' is a chart or macro sheet and has no cells to convert.`,
      );
    }
    selected = [match];
  }
  if (selected.length === 0) {
    throw new ConvertError('shape-mismatch', 'This workbook has no sheets with cells.');
  }

  const strings = await readSharedStrings(
    ctx,
    relOfType(rels, '/sharedStrings') ?? findPart(ctx, 'xl/sharedStrings.xml'),
  );
  const isDate = await readDateStyles(
    ctx,
    relOfType(rels, '/styles') ?? findPart(ctx, 'xl/styles.xml'),
  );

  const sheets: Sheet[] = [];
  let uncalculated = false;
  for (const s of selected) {
    const xml = s.part === null ? null : await readPart(ctx, s.part);
    if (!xml) {
      throw new ConvertError('input-corrupt', `${MSG_CORRUPT} (sheet '${s.name}' is missing)`);
    }
    const sc: SheetContext = { strings, isDate, date1904, errors: 0, uncalculated: false };
    const rows = readSheet(xml, s.name, sc);
    sheets.push({ name: s.name, rows });
    if (sc.errors > 0) {
      warnings.push({
        code: 'cell-errors',
        message:
          sc.errors === 1
            ? `Sheet '${s.name}': 1 cell with an error (such as #DIV/0!) was left empty.`
            : `Sheet '${s.name}': ${sc.errors} cells with errors (such as #DIV/0!) were left empty.`,
      });
    }
    uncalculated ||= sc.uncalculated;
  }
  if (uncalculated) {
    warnings.push({
      code: 'formulas-not-calculated',
      message:
        'Some formulas have no saved result and were left empty. Open and save the workbook in a spreadsheet program to calculate them.',
    });
  }
  return { sheets, warnings };
}

// ---------------------------------------------------------------------------------------------
// Writer

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_PREFIX = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

function sheetXml(rows: readonly Cell[][], truncated: { count: number }): string {
  const lastRow = findLast(rows, (row) => row.some(isWritten));
  if (lastRow >= XLSX_MAX_ROWS) {
    throw new ConvertError('too-large', `${MSG_TOO_LARGE} (more than ${XLSX_MAX_ROWS} rows)`);
  }
  const out: string[] = [XML_HEADER, `<worksheet xmlns="${NS_MAIN}"><sheetData>`];
  for (let r = 0; r <= lastRow; r++) {
    const row = rows[r] ?? [];
    const lastCol = findLast(row, isWritten);
    if (lastCol < 0) continue;
    if (lastCol >= XLSX_MAX_COLUMNS) {
      throw new ConvertError(
        'too-large',
        `${MSG_TOO_LARGE} (more than ${XLSX_MAX_COLUMNS} columns)`,
      );
    }
    out.push(`<row r="${r + 1}">`);
    for (let c = 0; c <= lastCol; c++) {
      const value = row[c];
      if (value === undefined || !isWritten(value)) continue;
      const ref = `${columnLetters(c)}${r + 1}`;
      if (typeof value === 'number') {
        out.push(`<c r="${ref}"><v>${String(value)}</v></c>`);
      } else if (typeof value === 'boolean') {
        out.push(`<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`);
      } else {
        let text = value;
        if (text.length > XLSX_MAX_TEXT) {
          text = cut(text, XLSX_MAX_TEXT);
          truncated.count++;
        }
        out.push(
          `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${encodeCellText(text)}</t></is></c>`,
        );
      }
    }
    out.push('</row>');
  }
  out.push('</sheetData></worksheet>');
  return out.join('');
}

function isWritten(value: Cell | undefined): value is string | number | boolean {
  if (value === null || value === undefined) return false;
  return typeof value !== 'number' || Number.isFinite(value);
}

function findLast<T>(items: readonly T[], pred: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item !== undefined && pred(item)) return i;
  }
  return -1;
}

/**
 * Writes plain sheets with inline strings and no styles part. An empty list still produces
 * one empty sheet, because a workbook without sheets is invalid.
 */
export async function writeXlsx(file: string, sheets: Sheet[]): Promise<{ warnings: Warning[] }> {
  const list = sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [] }];
  const names = cleanSheetNames(list.map((s) => s.name));
  const truncated = { count: 0 };
  const sheetParts = list.map((s, i) => ({
    name: `xl/worksheets/sheet${i + 1}.xml`,
    data: Buffer.from(sheetXml(s.rows, truncated), 'utf8'),
  }));

  const overrides = sheetParts
    .map((p) => `<Override PartName="/${p.name}" ContentType="${CT_PREFIX}.worksheet+xml"/>`)
    .join('');
  const contentTypes =
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${CT_PREFIX}.sheet.main+xml"/>` +
    `${overrides}</Types>`;
  const rootRels =
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">` +
    `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
    '</Relationships>';
  const workbook =
    `${XML_HEADER}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
    names
      .map((n, i) => `<sheet name="${escapeAttr(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('') +
    '</sheets></workbook>';
  const workbookRels =
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">` +
    names
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('') +
    '</Relationships>';

  await writeZip(file, [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    ...sheetParts,
  ]);

  const warnings: Warning[] = [];
  if (truncated.count > 0) {
    warnings.push({
      code: 'text-truncated',
      message: `${truncated.count} cell${truncated.count === 1 ? '' : 's'} longer than ${XLSX_MAX_TEXT.toLocaleString('en-US')} characters ${truncated.count === 1 ? 'was' : 'were'} cut to fit Excel's limit.`,
    });
  }
  return { warnings };
}
