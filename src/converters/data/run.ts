// Data conversions among csv, tsv, json, yaml, xml and xlsx (CONVERSIONS.md section 9).
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseAllDocuments, stringify } from 'yaml';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { sanitizeSegment } from '../../shared/naming.ts';
import { str } from '../lib/media-run.ts';
import { decodeText } from '../lib/text.ts';
import { MARGINS_MM } from '../markup/descriptor.ts';
import type { ConverterRunner, PageSetup, RunContext, RunRequest, RunResult } from '../types.ts';
import { type CsvDelimiter, parseCsv, writeCsv } from './csv.ts';
import { TABULAR } from './descriptor.ts';
import {
  firstRepeated,
  type NamedTable,
  rowsToTable,
  type Table,
  tableRows,
  tableToTree,
  treeToTable,
} from './shapes.ts';
import { columnNeeds, layoutTable, type Orientation, partsOf, tablePage } from './table-page.ts';
import { readXlsx, writeXlsx } from './xlsx.ts';
import { readXml, writeXml } from './xml.ts';

export { decodeText };

export const MAX_DATA_BYTES = 200 * 1024 * 1024;
export const MAX_PDF_CELLS = 500_000;

type Source =
  | { kind: 'tables'; tables: NamedTable[]; many: boolean }
  | { kind: 'tree'; value: unknown };

/** JSON with line and column in errors, and integers beyond 2^53 kept as text. */
export function parseJson(text: string, warnings: Warning[]): unknown {
  let big = 0;
  try {
    const value = JSON.parse(text, function (
      this: unknown,
      _key: string,
      v: unknown,
      context?: { source?: string },
    ) {
      if (
        typeof v === 'number' &&
        !Number.isSafeInteger(v) &&
        context?.source &&
        /^-?\d+$/.test(context.source)
      ) {
        big++;
        return context.source;
      }
      return v;
    } as (this: unknown, key: string, value: unknown) => unknown);
    if (big > 0)
      warnings.push({
        code: 'large-integer-as-text',
        message: `${big} very large number${big === 1 ? ' was' : 's were'} kept as text so no digits are lost.`,
      });
    return value;
  } catch {
    const pos = jsonErrorOffset(text);
    const before = text.slice(0, pos);
    const line = before.split('\n').length;
    const column = pos - before.lastIndexOf('\n');
    throw new ConvertError(
      'input-corrupt',
      `The JSON is not valid at line ${line}, column ${column}.`,
    );
  }
}

/**
 * Offset of the first character that makes `text` invalid JSON. V8's message gives a position
 * only for some errors, so the grammar is walked here to point the user at the right place.
 */
export function jsonErrorOffset(text: string): number {
  let i = 0;
  const ws = () => {
    while (i < text.length && ' \t\n\r'.includes(text[i] as string)) i++;
  };
  const fail = (): never => {
    throw i;
  };
  const literal = (word: string) => {
    for (const ch of word) {
      if (text[i] !== ch) fail();
      i++;
    }
  };
  const string = () => {
    i++;
    while (i < text.length && text[i] !== '"') {
      const c = text.charCodeAt(i);
      if (c < 0x20) fail();
      if (text[i] === '\\') {
        i++;
        if (text[i] === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) fail();
          i += 4;
        } else if (!'"\\/bfnrt'.includes(text[i] ?? 'x')) fail();
      }
      i++;
    }
    if (i >= text.length) fail();
    i++;
  };
  const number = () => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m || m[0] === '' || m[0] === '-') fail();
    i += (m as RegExpExecArray)[0].length;
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      ws();
      if (text[i] === '}') {
        i++;
        return;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') fail();
        string();
        ws();
        if (text[i] !== ':') fail();
        i++;
        value();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === '}') {
          i++;
          return;
        } else fail();
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (text[i] === ']') {
        i++;
        return;
      }
      for (;;) {
        value();
        ws();
        if (text[i] === ',') i++;
        else if (text[i] === ']') {
          i++;
          return;
        } else fail();
      }
    }
    if (c === '"') string();
    else if (c === 't') literal('true');
    else if (c === 'f') literal('false');
    else if (c === 'n') literal('null');
    else if (c === '-' || (c !== undefined && c >= '0' && c <= '9')) number();
    else fail();
  };
  try {
    value();
    ws();
    if (i < text.length) fail();
    return text.length;
  } catch (at) {
    return typeof at === 'number' ? Math.min(at, text.length) : 0;
  }
}

export function parseYaml(text: string): unknown {
  const docs = parseAllDocuments(text, {
    version: '1.2',
    schema: 'core',
    merge: true,
    uniqueKeys: false,
  });
  const list = Array.isArray(docs) ? docs : [docs];
  for (const d of list) {
    const e = d.errors[0];
    if (e) throw new ConvertError('input-corrupt', `The YAML is not valid: ${e.message}`);
  }
  const values = list.map((d) => d.toJS({ maxAliasCount: 1000 }));
  return values.length === 1 ? values[0] : values;
}

async function checkSize(path: string): Promise<void> {
  if ((await stat(path)).size > MAX_DATA_BYTES)
    throw new ConvertError('too-large', 'Data files over 200 MB are not supported.');
}

function delimiterFor(format: string, o: RunRequest['options']): CsvDelimiter | 'auto' {
  const d = str(o.delimiter, 'auto');
  return format === 'tsv' || d === 'tab' ? '\t' : (d as CsvDelimiter | 'auto');
}

async function read(req: RunRequest, warnings: Warning[]): Promise<Source> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  await checkSize(first.path);
  const o = req.options;
  const header = o.header !== false;
  if (first.format === 'xlsx') {
    const mode = str(o.sheet, 'first');
    const sheet = mode === 'name' ? str(o.sheetName, '') : (mode as 'first' | 'all');
    const book = await readXlsx(first.path, { sheet });
    warnings.push(...book.warnings);
    return {
      kind: 'tables',
      many: mode === 'all',
      tables: book.sheets.map((s) => ({ name: s.name, ...rowsToTable(s.rows, header) })),
    };
  }
  const text = decodeText(await readFile(first.path), warnings);
  switch (first.format) {
    case 'csv':
    case 'tsv': {
      const delimiter = delimiterFor(first.format, o);
      const r = parseCsv(text, { delimiter, header, detectTypes: o.detectTypes !== false });
      warnings.push(...r.warnings);
      return {
        kind: 'tables',
        many: false,
        tables: [{ name: 'Sheet1', header: r.table.header, rows: r.table.rows }],
      };
    }
    case 'json':
      return { kind: 'tree', value: parseJson(text, warnings) };
    case 'yaml':
      return { kind: 'tree', value: parseYaml(text) };
    case 'xml':
      return { kind: 'tree', value: readXml(text) };
    default:
      throw new ConvertError('unsupported-route', `Cannot read ${first.format}.`);
  }
}

function asTable(src: Source, from: string, warnings: Warning[]): Table {
  if (src.kind === 'tables') return src.tables[0] ?? { header: null, rows: [] };
  if (from === 'xml') {
    const repeated = firstRepeated(src.value);
    if (!repeated)
      throw new ConvertError(
        'shape-mismatch',
        'This data is not a table: the XML has no repeated element to use as rows.',
      );
    return treeToTable(repeated, warnings);
  }
  return treeToTable(src.value, warnings);
}

function asTree(src: Source): unknown {
  if (src.kind === 'tree') return src.value;
  if (src.many) return Object.fromEntries(src.tables.map((t) => [t.name, tableToTree(t)]));
  return tableToTree(src.tables[0] ?? { header: null, rows: [] });
}

/** CSV → PDF: the table as a page, printed by main's print window. No LibreOffice. */
async function toPdf(req: RunRequest, ctx: RunContext, path: string): Promise<RunResult> {
  await checkSize(path);
  const o = req.options;
  const warnings: Warning[] = [];
  const text = decodeText(await readFile(path), warnings);
  // The values are shown, not computed with: they stay exactly as written (1.50, 007), and the
  // header keeps its empty and repeated names.
  const parsed = parseCsv(text, {
    delimiter: delimiterFor('csv', o),
    header: false,
    detectTypes: false,
  });
  warnings.push(...parsed.warnings);
  const rows = parsed.table.rows.map((r) => r.map((cell) => (cell === null ? '' : String(cell))));
  if (rows.length === 0) throw new ConvertError('input-corrupt', 'The file has no rows.');
  const cells = rows.length * (rows[0]?.length ?? 0);
  if (cells > MAX_PDF_CELLS)
    throw new ConvertError(
      'too-large',
      `This table has ${cells.toLocaleString('en')} cells; a PDF can take ${MAX_PDF_CELLS.toLocaleString('en')}.`,
    );
  const pageSize = str(o.pageSize, 'A4') as PageSetup['pageSize'];
  const marginMm = MARGINS_MM[str(o.margins, 'narrow')] ?? 10;
  const layout = layoutTable(columnNeeds(rows, o.header !== false), {
    pageSize,
    marginMm,
    orientation: str(o.orientation, 'auto') as Orientation,
  });
  const base = req.baseName || 'data';
  const out = join(req.stagingDir, `${base}.pdf`);
  const header = o.header === false ? null : (rows[0] ?? null);
  const body = header ? rows.slice(1) : rows;
  const prints = layout.bands.flatMap((band) =>
    partsOf(body, band.columns).map(([start, end]) => ({ band, start, end })),
  );
  const print = async (i: number, target: string) => {
    const job = prints[i];
    if (!job) throw new ConvertError('internal', 'No such part.');
    const page = join(req.stagingDir, 'duckvert-page.html');
    await writeFile(
      page,
      tablePage(body.slice(job.start, job.end), job.band, {
        title: base,
        header,
        fontPt: layout.fontPt,
      }),
    );
    try {
      await ctx.host.printToPdf(page, target, {
        pageSize,
        marginMm,
        landscape: layout.landscape,
        printBackground: true,
      });
    } finally {
      await rm(page, { force: true });
    }
    ctx.progress((i + 1) / prints.length);
  };
  if (prints.length === 1) {
    await print(0, out);
    return { outputs: [out], warnings };
  }
  // pdf-lib is loaded only for a table that needs joining.
  const { joinPdfs } = await import('../lib/pdf.ts');
  const parts: string[] = [];
  for (let i = 0; i < prints.length; i++) {
    if (ctx.signal.aborted) throw new ConvertError('cancelled');
    const part = join(req.stagingDir, `part-${i}.pdf`);
    await print(i, part);
    parts.push(part);
  }
  await writeFile(out, await joinPdfs(parts, base));
  for (const part of parts) await rm(part, { force: true });
  return { outputs: [out], warnings };
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  if (req.to === 'pdf') return toPdf(req, ctx, first.path);
  const warnings: Warning[] = [];
  const src = await read(req, warnings);
  const o = req.options;
  const to = req.to;
  const base = req.baseName || 'data';
  const indent = typeof o.indent === 'number' ? o.indent : 2;
  const outPath = (name: string, ext: string) => join(req.stagingDir, `${name}.${ext}`);

  if (to === 'csv' || to === 'tsv') {
    const d = str(o.delimiterOut, ',');
    const delimiter = to === 'tsv' ? '\t' : d === 'tab' ? '\t' : d;
    const write = async (t: Table, path: string) =>
      writeFile(path, writeCsv(tableRows(t), { delimiter, bom: o.bom === true }));
    if (src.kind === 'tables' && src.many && src.tables.length > 1) {
      const outputs: string[] = [];
      const used = new Set<string>();
      for (const t of src.tables) {
        let name = sanitizeSegment(t.name, { windows: true, caseInsensitive: true });
        while (used.has(name.toLowerCase())) name = `${name}_`;
        used.add(name.toLowerCase());
        const p = outPath(name, to);
        await write(t, p);
        outputs.push(p);
      }
      return { outputs, warnings, keepNames: true };
    }
    const p = outPath(base, to);
    await write(asTable(src, first.format, warnings), p);
    return { outputs: [p], warnings };
  }

  if (to === 'xlsx') {
    const tables =
      src.kind === 'tables'
        ? src.many
          ? src.tables
          : src.tables.slice(0, 1)
        : [{ name: 'Sheet1', ...asTable(src, first.format, warnings) }];
    const p = outPath(base, 'xlsx');
    const r = await writeXlsx(
      p,
      tables.map((t) => ({ name: t.name, rows: tableRows(t) })),
    );
    warnings.push(...r.warnings);
    return { outputs: [p], warnings };
  }

  const tree = TABULAR.includes(first.format)
    ? asTree(src)
    : src.kind === 'tree'
      ? src.value
      : asTree(src);
  let text: string;
  if (to === 'json') text = `${JSON.stringify(tree, null, indent)}\n`;
  else if (to === 'yaml')
    text = stringify(tree, { indent: Math.max(1, indent), version: '1.2', lineWidth: 0 });
  else if (to === 'xml')
    text = writeXml(
      tree,
      { root: str(o.rootName, 'rows'), row: str(o.rowName, 'row'), indent },
      warnings,
    );
  else throw new ConvertError('unsupported-route', `Cannot write ${to}.`);
  const p = outPath(base, to);
  await writeFile(p, text);
  return { outputs: [p], warnings };
}

export const dataRunner: ConverterRunner = {
  id: 'data',
  run: (req, ctx) => {
    ctx.progress(null);
    return run(req, ctx);
  },
};
