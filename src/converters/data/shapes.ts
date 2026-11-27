// The two shapes of data (CONVERSIONS.md section 9): tabular (csv, tsv, xlsx) and tree (json,
// yaml, xml), and the rules for turning one into the other. Pure functions.
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import { uniqueHeaders } from './csv.ts';

export type Cell = string | number | boolean | null;
export interface Table {
  /** Column names, or null when the source has no header row. */
  header: string[] | null;
  rows: Cell[][];
}
export interface NamedTable extends Table {
  name: string;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Tabular → tree: one object per row keyed by header; without a header, arrays of values. */
export function tableToTree(t: Table): Json {
  if (!t.header) return t.rows.map((r) => r.map((c) => c as Json));
  const header = t.header;
  return t.rows.map((r) => {
    const o: Record<string, Json> = {};
    header.forEach((h, i) => {
      o[h] = (r[i] ?? null) as Json;
    });
    return o;
  });
}

const NOT_A_TABLE = 'This data is not a table.';

/** The list of records a tree holds, or a ConvertError saying why it is not a table. */
export function recordsOf(value: unknown, warnings: Warning[]): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    const objects = value.filter(isObject);
    if (objects.length === value.length) return objects;
    if (objects.length === 0) {
      throw new ConvertError(
        'shape-mismatch',
        `${NOT_A_TABLE} It is a list of single values, not a list of records.`,
      );
    }
    throw new ConvertError(
      'shape-mismatch',
      `${NOT_A_TABLE} The list mixes records with single values.`,
    );
  }
  if (isObject(value)) {
    const arrays = Object.entries(value).filter(([, v]) => Array.isArray(v));
    const ofObjects = arrays.filter(
      ([, v]) => (v as unknown[]).length > 0 && (v as unknown[]).every(isObject),
    );
    if (ofObjects.length === 1 && arrays.length === 1) {
      const [key, list] = ofObjects[0] as [string, Record<string, unknown>[]];
      warnings.push({
        code: 'used-nested-array',
        message: `The table was taken from the list "${key}".`,
      });
      return list;
    }
    if (arrays.length > 1) {
      throw new ConvertError(
        'shape-mismatch',
        `${NOT_A_TABLE} It holds ${arrays.length} lists (${arrays.map(([k]) => k).join(', ')}); there is no single list of records to use.`,
      );
    }
    throw new ConvertError(
      'shape-mismatch',
      `${NOT_A_TABLE} It is a single record, not a list of records.`,
    );
  }
  throw new ConvertError('shape-mismatch', `${NOT_A_TABLE} It is a single value.`);
}

/** Flatten nested objects to a.b.c columns; arrays become JSON text. */
function flatten(o: Record<string, unknown>, prefix: string, out: [string, Cell][]): void {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix === '' ? k : `${prefix}.${k}`;
    if (isObject(v)) {
      if (Object.keys(v).length === 0) out.push([key, null]);
      else flatten(v, key, out);
    } else if (Array.isArray(v)) out.push([key, JSON.stringify(v)]);
    else if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      out.push([key, v]);
    else out.push([key, String(v)]);
  }
}

/** Tree → tabular: columns in first-seen order; missing keys give empty cells. */
export function treeToTable(value: unknown, warnings: Warning[]): Table {
  const records = recordsOf(value, warnings);
  if (records.length === 0) return { header: null, rows: [] };
  // Each record's path list; a key that already contains a dot keeps its own column.
  const flat = records.map((r) => {
    const out: [string, Cell][] = [];
    flatten(r, '', out);
    return out;
  });
  const order: string[] = [];
  const index = new Map<string, number>();
  const rowsByKey = flat.map((pairs) => {
    const seen = new Map<string, number>();
    const cells = new Map<number, Cell>();
    for (const [k, v] of pairs) {
      // Two different paths can flatten to the same text (`a.b` and `a` → `b`); number them.
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      const id = n === 1 ? k : `${k}\u0000${n}`;
      let col = index.get(id);
      if (col === undefined) {
        col = order.length;
        index.set(id, col);
        order.push(k);
      }
      cells.set(col, v);
    }
    return cells;
  });
  const header = uniqueHeaders(order);
  const rows = rowsByKey.map((cells) => header.map((_, i) => cells.get(i) ?? null));
  return { header, rows };
}

/** XML → tabular: the first element that repeats with record children. */
export function firstRepeated(value: unknown): unknown[] | null {
  const queue: unknown[] = [value];
  while (queue.length > 0) {
    const v = queue.shift();
    if (Array.isArray(v)) {
      if (v.length > 1 && v.every(isObject)) return v;
      queue.push(...v);
    } else if (isObject(v)) {
      queue.push(...Object.values(v));
    }
  }
  return null;
}

/** A table as rows including the header row (for CSV and XLSX writers). */
export function tableRows(t: Table): Cell[][] {
  return t.header ? [t.header, ...t.rows] : t.rows;
}

/** Rows (with or without a header row) → Table. */
export function rowsToTable(rows: Cell[][], header: boolean): Table {
  if (!header) return { header: null, rows };
  const [first, ...rest] = rows;
  if (!first) return { header: [], rows: [] };
  const width = Math.max(first.length, ...rest.map((r) => r.length));
  const names = uniqueHeaders(
    Array.from({ length: width }, (_, i) =>
      first[i] === null || first[i] === undefined ? '' : String(first[i]),
    ),
  );
  return { header: names, rows: rest.map((r) => names.map((_, i) => r[i] ?? null)) };
}
