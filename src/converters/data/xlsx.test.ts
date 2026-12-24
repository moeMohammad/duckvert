import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, hasFixture } from '../../../tests/helpers/fixtures.ts';
import { seeded } from '../../../tests/helpers/seeded.ts';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { ConvertError, type ErrorCode } from '../../shared/jobs.ts';
import { openZip, writeZip } from '../lib/zip.ts';
import {
  type Cell,
  cleanSheetNames,
  columnIndex,
  columnLetters,
  decodeXEscapes,
  encodeCellText,
  isDateFormatCode,
  isDateFormatId,
  parseCellRef,
  readXlsx,
  type Sheet,
  serialToIso,
  writeXlsx,
} from './xlsx.ts';

// --- Hand-built workbooks --------------------------------------------------------------------

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

interface BookSpec {
  sheets: { name: string; data?: string; xml?: string; state?: string; type?: string }[];
  sharedStrings?: string;
  styles?: string;
  workbookPr?: string;
  ns?: { main: string; rel: string };
}

type T = Parameters<typeof tempDir>[0];

/** Writes a minimal workbook from XML fragments; `data` is the inside of `<sheetData>`. */
async function book(t: T, spec: BookSpec): Promise<string> {
  const main = spec.ns?.main ?? MAIN;
  const rel = spec.ns?.rel ?? REL;
  const sheetRels = spec.sheets
    .map(
      (s, i) =>
        `<Relationship Id="rId${i + 1}" Type="${rel}/${s.type ?? 'worksheet'}" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join('');
  const extraRels =
    (spec.sharedStrings !== undefined
      ? `<Relationship Id="rSS" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>`
      : '') +
    (spec.styles !== undefined
      ? `<Relationship Id="rST" Type="${rel}/styles" Target="styles.xml"/>`
      : '');
  const parts: { name: string; data: Buffer }[] = [
    {
      name: '_rels/.rels',
      data: Buffer.from(
        `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(
        `${HEAD}<workbook xmlns="${main}" xmlns:r="${rel}">${spec.workbookPr ?? ''}<sheets>${spec.sheets
          .map(
            (s, i) =>
              `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`,
          )
          .join('')}</sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(
        `${HEAD}<Relationships xmlns="${PKG}">${sheetRels}${extraRels}</Relationships>`,
      ),
    },
    ...spec.sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(
        s.xml ??
          `${HEAD}<worksheet xmlns="${main}"><sheetData>${s.data ?? ''}</sheetData></worksheet>`,
      ),
    })),
  ];
  if (spec.sharedStrings !== undefined) {
    parts.push({
      name: 'xl/sharedStrings.xml',
      data: Buffer.from(`${HEAD}<sst xmlns="${main}">${spec.sharedStrings}</sst>`),
    });
  }
  if (spec.styles !== undefined) {
    parts.push({
      name: 'xl/styles.xml',
      data: Buffer.from(`${HEAD}<styleSheet xmlns="${main}">${spec.styles}</styleSheet>`),
    });
  }
  const file = join(await tempDir(t), 'book.xlsx');
  await writeZip(file, parts);
  return file;
}

/** Reads the first sheet of a one-sheet workbook built from `<sheetData>` content. */
async function rowsOf(t: T, data: string, extra: Omit<BookSpec, 'sheets'> = {}) {
  const file = await book(t, { ...extra, sheets: [{ name: 'S', data }] });
  const { sheets, warnings } = await readXlsx(file, { sheet: 'first' });
  return { rows: sheets[0]?.rows ?? [], warnings };
}

async function rejectsWith(promise: Promise<unknown>, code: ErrorCode): Promise<ConvertError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ConvertError, `expected ConvertError, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected rejection with ${code}`);
}

async function roundTrip(t: T, sheets: Sheet[]) {
  const file = join(await tempDir(t), 'out.xlsx');
  const written = await writeXlsx(file, sheets);
  const read = await readXlsx(file, { sheet: 'all' });
  return { file, written, read };
}

function trimTrailingNulls(rows: Cell[][]): Cell[][] {
  const out = rows.map((row) => {
    let end = row.length;
    while (end > 0 && row[end - 1] === null) end--;
    return row.slice(0, end);
  });
  let last = out.length;
  while (last > 0 && out[last - 1]?.length === 0) last--;
  return out.slice(0, last);
}

const DATE_STYLES =
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="0.00&quot;h&quot;"/></numFmts>' +
  '<cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="21"/></cellXfs>';

// --- Section 10 list -------------------------------------------------------------------------

test('U-XLS-01 column letters convert both ways and cell references parse', () => {
  const pairs: [string, number][] = [
    ['A', 0],
    ['Z', 25],
    ['AA', 26],
    ['AZ', 51],
    ['BA', 52],
    ['ZZ', 701],
    ['AAA', 702],
    ['XFD', 16_383],
  ];
  for (const [letters, index] of pairs) {
    assert.equal(columnIndex(letters), index, letters);
    assert.equal(columnLetters(index), letters, String(index));
  }
  assert.equal(columnIndex('xfd'), 16_383);
  assert.equal(columnIndex(''), -1);
  assert.equal(columnIndex('AAAA'), -1);
  assert.equal(columnIndex('A1'), -1);
  assert.deepEqual(parseCellRef('BC12'), { col: 54, row: 11 });
  assert.deepEqual(parseCellRef('XFD1048576'), { col: 16_383, row: 1_048_575 });
  for (const bad of ['', 'A', '12', 'A0', '1A', 'A-1', '$A$1', 'A1:B2', 'ABCD1']) {
    assert.equal(parseCellRef(bad), null, bad);
  }
});

test('U-XLS-02 the date rule classifies number format codes', () => {
  const dates = [
    'yyyy-mm-dd',
    'd/m/yy',
    'mmm d, yyyy',
    'h:mm AM/PM',
    'hh:mm:ss',
    '[h]:mm:ss',
    '[mm]:ss',
    '[ss].0',
    '[$-409]dddd, mmmm d, yyyy',
    '[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy',
    '[Red]yyyy-mm-dd',
    'yyyy\\-mm\\-dd\\ hh:mm:ss',
    'DD.MM.YYYY',
    '"Date: "yyyy-mm-dd',
  ];
  const notDates = [
    'General',
    '0',
    '0.00',
    '#,##0.00',
    '0%',
    '0.00E+00',
    '@',
    '[Red]0.00',
    '[>100]0;0.0',
    '0.00 "days"',
    '0" hrs"',
    '"TRUE";"TRUE";"FALSE"',
    '#,##0\\ "sm"',
    '_("$"* #,##0.00_)',
    '[$€-407] #,##0.00',
  ];
  for (const code of dates) assert.equal(isDateFormatCode(code), true, code);
  for (const code of notDates) assert.equal(isDateFormatCode(code), false, code);

  const custom = new Map([
    [164, 'yyyy-mm-dd'],
    [165, '0.00'],
  ]);
  for (const id of [14, 22, 27, 36, 45, 47, 50, 58, 164]) {
    assert.equal(isDateFormatId(id, custom), true, String(id));
  }
  for (const id of [0, 1, 13, 23, 26, 37, 44, 48, 49, 59, 165, 166]) {
    assert.equal(isDateFormatId(id, custom), false, String(id));
  }
});

test('U-XLS-03 serials 59, 60 and 61 straddle the fictional 1900-02-29', () => {
  assert.equal(serialToIso(1, false), '1900-01-01');
  assert.equal(serialToIso(59, false), '1900-02-28');
  assert.equal(serialToIso(60, false), '1900-02-29');
  assert.equal(serialToIso(61, false), '1900-03-01');
  assert.equal(serialToIso(25_569, false), '1970-01-01');
  assert.equal(serialToIso(45_366, false), '2024-03-15');
  assert.equal(serialToIso(2_958_465, false), '9999-12-31');
});

test('U-XLS-04 the 1904 date system shifts serials by 1462 days', () => {
  assert.equal(serialToIso(0, true), '1904-01-01');
  assert.equal(serialToIso(1, true), '1904-01-02');
  assert.equal(serialToIso(43_904, true), '2024-03-15');
  assert.equal(serialToIso(43_904.5, true), '2024-03-15T12:00:00');
});

test('U-XLS-05 time-only values and date-times round to the nearest second', () => {
  assert.equal(serialToIso(0.5, false), '12:00:00');
  assert.equal(serialToIso(0.573263888888889, false), '13:45:30');
  assert.equal(serialToIso(0.25, true), '06:00:00');
  assert.equal(serialToIso(45_366.5732638889, false), '2024-03-15T13:45:30');
  assert.equal(serialToIso(36_526.0000115741, false), '2000-01-01T00:00:01');
  // 23:59:59.9 rounds up to midnight of the next day.
  assert.equal(serialToIso(45_366 + 86_399.9 / 86_400, false), '2024-03-16T00:00:00');
});

test('U-XLS-06 negative serials and serials past 9999-12-31 stay numbers', () => {
  assert.equal(serialToIso(-1, false), -1);
  assert.equal(serialToIso(2_958_466, false), 2_958_466);
  assert.equal(serialToIso(1e12, true), 1e12);
});

test('U-XLS-07 each cell type is read to the right value', async (t) => {
  const { rows } = await rowsOf(
    t,
    '<row r="1">' +
      '<c r="A1" t="s"><v>1</v></c>' +
      '<c r="B1" t="inlineStr"><is><t>inline</t></is></c>' +
      '<c r="C1" t="str"><f>"a"&amp;"b"</f><v>ab</v></c>' +
      '<c r="D1" t="b"><v>1</v></c>' +
      '<c r="E1" t="b"><v>0</v></c>' +
      '<c r="F1" t="d"><v>2024-03-15T10:20:30Z</v></c>' +
      '<c r="G1" s="1"><v>45366</v></c>' +
      '<c r="H1" t="n"><v>-12.5e2</v></c>' +
      '<c r="I1"><v>007</v></c>' +
      '<c r="J1" s="2"/>' +
      '<c r="K1" s="3"><v>1.5</v></c>' +
      '<c r="L1" s="4"><v>0.75</v></c>' +
      '<c r="M1"><f>A1</f><v>3</v></c>' +
      '<c r="N1" t="s"><v>0</v></c>' +
      '</row>',
    { sharedStrings: '<si><t>zero</t></si><si><t>one</t></si>', styles: DATE_STYLES },
  );
  assert.deepEqual(rows, [
    [
      'one',
      'inline',
      'ab',
      true,
      false,
      '2024-03-15T10:20:30Z',
      '2024-03-15',
      -1250,
      7,
      null,
      1.5,
      '18:00:00',
      3,
      'zero',
    ],
  ]);
});

test('U-XLS-08 error cells become null with one cell-errors warning per sheet', async (t) => {
  const file = await book(t, {
    sheets: [
      {
        name: 'One',
        data: '<row r="1"><c r="A1" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="B1" t="e"><v>#N/A</v></c><c r="C1"><v>1</v></c></row>',
      },
      { name: 'Two', data: '<row r="1"><c r="A1" t="e"><v>#REF!</v></c></row>' },
      { name: 'Three', data: '<row r="1"><c r="A1"><v>1</v></c></row>' },
    ],
  });
  const { sheets, warnings } = await readXlsx(file, { sheet: 'all' });
  assert.deepEqual(sheets[0]?.rows, [[null, null, 1]]);
  assert.deepEqual(sheets[1]?.rows, []);
  assert.deepEqual(
    warnings.map((w) => w.code),
    ['cell-errors', 'cell-errors'],
  );
  assert.match(warnings[0]?.message ?? '', /One.*2 cells/);
  assert.match(warnings[1]?.message ?? '', /Two.*1 cell /);
});

test('U-XLS-09 a formula without a cached value is null with one warning', async (t) => {
  const { rows, warnings } = await rowsOf(
    t,
    '<row r="1"><c r="A1"><f>B1*2</f></c><c r="B1"><v>2</v></c><c r="C1"><f>B1</f><v></v></c></row>' +
      '<row r="2"><c r="A2" t="str"><f>"x"</f><v></v></c></row>',
  );
  assert.deepEqual(rows, [[null, 2], ['']]);
  assert.deepEqual(
    warnings.map((w) => w.code),
    ['formulas-not-calculated'],
  );
});

test('U-XLS-10 rows and cells without r follow the previous ones', async (t) => {
  const { rows } = await rowsOf(
    t,
    '<row><c><v>1</v></c><c><v>2</v></c></row>' +
      '<row><c r="B2"><v>3</v></c><c><v>4</v></c></row>' +
      '<row r="5"><c><v>5</v></c></row>' +
      '<row><c><v>6</v></c><c r="D6"><v>7</v></c><c><v>8</v></c></row>',
  );
  assert.deepEqual(rows, [[1, 2], [null, 3, 4], [], [], [5], [6, null, null, 7, 8]]);
});

test('U-XLS-11 sparse sheets fill gaps with null and trim trailing empties', async (t) => {
  const { rows } = await rowsOf(
    t,
    '<row r="2" spans="1:9"><c r="C2"><v>1</v></c><c r="E2" s="0"/><c r="F2" t="s"/></row>' +
      '<row r="3"/>' +
      '<row r="4"><c r="A4"><v>2</v></c></row>' +
      '<row r="9"><c r="B9" s="0"/></row>',
  );
  assert.deepEqual(rows, [[], [null, null, 1], [], [2]]);
  const empty = await rowsOf(t, '');
  assert.deepEqual(empty.rows, []);
});

test('U-XLS-12 rich text, phonetic hints and _xHHHH_ escapes are decoded', async (t) => {
  const { rows } = await rowsOf(
    t,
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c>' +
      '<c r="D1" t="inlineStr"><is><r><t>in</t></r><r><rPr><i/></rPr><t xml:space="preserve"> line </t></r></is></c></row>',
    {
      sharedStrings:
        '<si><r><t>bold</t></r><r><rPr><b/></rPr><t xml:space="preserve"> and plain</t></r></si>' +
        '<si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh><phoneticPr fontId="1"/></si>' +
        '<si><t>a_x000D_&#10;b _x005F_x0041_ _x0041_ _xZZZZ_ &amp;#10;</t></si>',
    },
  );
  assert.deepEqual(rows, [
    ['bold and plain', '東京', 'a\r\nb _x0041_ A _xZZZZ_ &#10;', 'in line '],
  ]);
  assert.equal(decodeXEscapes('_x0009_tab'), '\ttab');
  assert.equal(
    encodeCellText('a\rb\u0001<&>_x0041_'),
    'a_x000D_b_x0001_&lt;&amp;&gt;_x005F_x0041_',
  );
});

test('U-XLS-13 sheet names are cleaned, cut and made unique', () => {
  assert.deepEqual(
    cleanSheetNames([
      'Data',
      'data',
      'DATA',
      'a/b\\c?d*e[f]g:h',
      "'quoted'",
      '  ',
      '[]',
      'x'.repeat(40),
      'x'.repeat(40),
      'Sheet7',
    ]),
    [
      'Data',
      'data (2)',
      'DATA (3)',
      'abcdefgh',
      'quoted',
      'Sheet6',
      'Sheet7',
      'x'.repeat(31),
      `${'x'.repeat(27)} (2)`,
      'Sheet7 (2)',
    ],
  );
  const [duck] = cleanSheetNames([`${'a'.repeat(30)}🦆`]);
  assert.equal(duck, 'a'.repeat(30), 'a surrogate pair is never split');
});

test('U-XLS-14 write then read returns the same values', async (t) => {
  const sheets: Sheet[] = [
    {
      name: 'People',
      rows: [
        ['name', 'age', 'member', 'joined'],
        ['Ada', 36, true, '1815-12-10'],
        ['Grace', 85.5, false],
        [],
        [null, -0.001, 1e21, 'x'],
      ],
    },
    { name: 'Empty', rows: [] },
    { name: 'Wide', rows: [[...Array.from({ length: 30 }, (_, i) => i)]] },
  ];
  const { read, written } = await roundTrip(t, sheets);
  assert.deepEqual(written.warnings, []);
  assert.deepEqual(read.warnings, []);
  assert.deepEqual(read.sheets, sheets);
});

// --- Further behaviour of the reader and writer ----------------------------------------------

test('U-XLS-15 sheet selection: first, all, by name, hidden and chart sheets', async (t) => {
  const file = await book(t, {
    sheets: [
      { name: 'Chart', type: 'chartsheet', xml: `${HEAD}<chartsheet xmlns="${MAIN}"/>` },
      { name: 'Visible', data: '<row r="1"><c r="A1"><v>1</v></c></row>' },
      { name: 'Hidden', state: 'hidden', data: '<row r="1"><c r="A1"><v>2</v></c></row>' },
    ],
  });
  const first = await readXlsx(file, { sheet: 'first' });
  assert.deepEqual(first.sheets, [{ name: 'Visible', rows: [[1]] }]);
  assert.deepEqual(
    first.warnings.map((w) => w.code),
    ['skipped-non-worksheet'],
  );
  const all = await readXlsx(file, { sheet: 'all' });
  assert.deepEqual(
    all.sheets.map((s) => s.name),
    ['Visible', 'Hidden'],
  );
  assert.match(all.warnings[0]?.message ?? '', /Chart/);
  const named = await readXlsx(file, { sheet: 'hidden' });
  assert.deepEqual(named.sheets, [{ name: 'Hidden', rows: [[2]] }]);
  assert.deepEqual(named.warnings, []);
  const missing = await rejectsWith(readXlsx(file, { sheet: 'Nope' }), 'shape-mismatch');
  assert.match(missing.message, /No sheet named 'Nope'/);
  await rejectsWith(readXlsx(file, { sheet: 'Chart' }), 'shape-mismatch');
});

test('U-XLS-16 a compound document is refused as password-protected or old .xls', async (t) => {
  const file = join(await tempDir(t), 'old.xlsx');
  await writeFile(file, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(508)]));
  const err = await rejectsWith(readXlsx(file, { sheet: 'first' }), 'input-unreadable');
  assert.match(err.message, /password-protected or in the old \.xls format/);
});

test('U-XLS-17 a ZIP without a workbook, or with broken XML, is input-corrupt', async (t) => {
  const dir = await tempDir(t);
  const noWorkbook = join(dir, 'a.xlsx');
  await writeZip(noWorkbook, [{ name: 'word/document.xml', data: Buffer.from('<w/>') }]);
  await rejectsWith(readXlsx(noWorkbook, { sheet: 'first' }), 'input-corrupt');
  const text = join(dir, 'b.xlsx');
  await writeFile(text, 'name,age\nAda,36\n');
  await rejectsWith(readXlsx(text, { sheet: 'first' }), 'input-corrupt');
  const badString = await book(t, {
    sheets: [{ name: 'S', data: '<row r="1"><c r="A1" t="s"><v>5</v></c></row>' }],
    sharedStrings: '<si><t>only one</t></si>',
  });
  await rejectsWith(readXlsx(badString, { sheet: 'first' }), 'input-corrupt');
  const badRef = await book(t, {
    sheets: [{ name: 'S', data: '<row r="1"><c r="1A"><v>5</v></c></row>' }],
  });
  await rejectsWith(readXlsx(badRef, { sheet: 'first' }), 'input-corrupt');
  await rejectsWith(readXlsx(join(dir, 'missing.xlsx'), { sheet: 'first' }), 'input-unreadable');
});

test('U-XLS-18 text longer than 32,767 characters is cut with a text-truncated warning', async (t) => {
  const long = `${'a'.repeat(32_766)}🦆tail`;
  const { read, written } = await roundTrip(t, [
    { name: 'S', rows: [[long, 'short', 'b'.repeat(40_000)]] },
  ]);
  assert.deepEqual(
    written.warnings.map((w) => w.code),
    ['text-truncated'],
  );
  assert.match(written.warnings[0]?.message ?? '', /^2 cells/);
  const row = read.sheets[0]?.rows[0] ?? [];
  assert.equal(row[0], 'a'.repeat(32_766), 'the emoji is dropped rather than split');
  assert.equal(row[1], 'short');
  assert.equal(row[2], 'b'.repeat(32_767));
});

test('U-XLS-19 the writer omits null, NaN and Infinity and refuses oversized sheets', async (t) => {
  const { read } = await roundTrip(t, [
    {
      name: 'S',
      rows: [[Number.NaN, 1, Number.POSITIVE_INFINITY, null, Number.NEGATIVE_INFINITY]],
    },
  ]);
  assert.deepEqual(read.sheets[0]?.rows, [[null, 1]]);
  const dir = await tempDir(t);
  const wide: Cell[] = new Array(16_385).fill(null);
  wide[16_384] = 1;
  await rejectsWith(writeXlsx(join(dir, 'w.xlsx'), [{ name: 'S', rows: [wide] }]), 'too-large');
  const tall: Cell[][] = new Array(1_048_577);
  tall[1_048_576] = [1];
  await rejectsWith(writeXlsx(join(dir, 't.xlsx'), [{ name: 'S', rows: tall }]), 'too-large');
  // Trailing nulls past the limits are not cells and are fine.
  const padded: Cell[] = new Array(20_000).fill(null);
  padded[0] = 'x';
  await writeXlsx(join(dir, 'p.xlsx'), [{ name: 'S', rows: [padded] }]);
});

test('U-XLS-20 the writer emits the parts in order, reproducibly, and one sheet when given none', async (t) => {
  const dir = await tempDir(t);
  const sheets: Sheet[] = [
    { name: 'A & "B" <C>', rows: [['x']] },
    { name: 'Two', rows: [[1]] },
  ];
  await writeXlsx(join(dir, '1.xlsx'), sheets);
  await writeXlsx(join(dir, '2.xlsx'), sheets);
  assert.deepEqual(await readFile(join(dir, '1.xlsx')), await readFile(join(dir, '2.xlsx')));
  const zip = await openZip(join(dir, '1.xlsx'));
  t.after(() => zip.close());
  assert.deepEqual(
    zip.entries.map((e) => e.name),
    [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ],
  );
  for (const e of zip.entries) {
    const xml = (await zip.read(e.name)).toString('utf8');
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'), e.name);
  }
  const workbook = (await zip.read('xl/workbook.xml')).toString('utf8');
  assert.match(workbook, /name="A &amp; &quot;B&quot; &lt;C&gt;"/);
  const names = (await readXlsx(join(dir, '1.xlsx'), { sheet: 'all' })).sheets.map((s) => s.name);
  assert.deepEqual(names, ['A & "B" <C>', 'Two']);

  await writeXlsx(join(dir, 'none.xlsx'), []);
  const none = await readXlsx(join(dir, 'none.xlsx'), { sheet: 'all' });
  assert.deepEqual(none.sheets, [{ name: 'Sheet1', rows: [] }]);
});

test('U-XLS-21 a Strict Open XML workbook with prefixed elements is read', async (t) => {
  const strictMain = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
  const strictRel = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
  const file = await book(t, {
    ns: { main: strictMain, rel: strictRel },
    sheets: [
      {
        name: 'S',
        xml: `${HEAD}<x:worksheet xmlns:x="${strictMain}"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" s="1"><x:v>45366</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      },
    ],
    sharedStrings: '<si><t>strict</t></si>',
    styles: DATE_STYLES,
  });
  const { sheets } = await readXlsx(file, { sheet: 'first' });
  assert.deepEqual(sheets, [{ name: 'S', rows: [['strict', '2024-03-15']] }]);
});

test('U-XLS-22 workbookPr date1904 selects the 1904 date system', async (t) => {
  for (const flag of ['1', 'true']) {
    const { rows } = await rowsOf(t, '<row r="1"><c r="A1" s="1"><v>43904</v></c></row>', {
      styles: DATE_STYLES,
      workbookPr: `<workbookPr date1904="${flag}"/>`,
    });
    assert.deepEqual(rows, [['2024-03-15']], flag);
  }
  const { rows } = await rowsOf(t, '<row r="1"><c r="A1" s="1"><v>43904</v></c></row>', {
    styles: DATE_STYLES,
    workbookPr: '<workbookPr date1904="false"/>',
  });
  assert.deepEqual(rows, [['2020-03-14']]);
});

test('U-XLS-23 part locations come from relationships, absolute or relative, any case', async (t) => {
  const xml = (s: string) => Buffer.from(`${HEAD}${s}`);
  const file = join(await tempDir(t), 'odd.xlsx');
  await writeZip(file, [
    {
      name: '_rels/.rels',
      data: xml(
        `<Relationships xmlns="${PKG}"><Relationship Id="r1" Type="${REL}/officeDocument" Target="/book/Main.xml"/></Relationships>`,
      ),
    },
    {
      name: 'book/Main.xml',
      data: xml(
        `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="a"/></sheets></workbook>`,
      ),
    },
    {
      name: 'book/_rels/Main.xml.rels',
      data: xml(
        `<Relationships xmlns="${PKG}">` +
          `<Relationship Id="a" Type="${REL}/worksheet" Target="../Sheets/One%20Sheet.XML"/>` +
          `<Relationship Id="b" Type="${REL}/sharedStrings" Target="/book/strings.xml"/>` +
          `<Relationship Id="c" Type="${REL}/hyperlink" Target="https://example.com" TargetMode="External"/>` +
          '</Relationships>',
      ),
    },
    {
      name: 'sheets/one sheet.xml',
      data: xml(
        `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
      ),
    },
    { name: 'book/strings.xml', data: xml(`<sst xmlns="${MAIN}"><si><t>found</t></si></sst>`) },
  ]);
  const { sheets } = await readXlsx(file, { sheet: 'first' });
  assert.deepEqual(sheets, [{ name: 'S', rows: [['found']] }]);
});

// --- Fixtures --------------------------------------------------------------------------------

async function checkFixture(name: string) {
  const file = fixture(`xlsx/${name}.xlsx`);
  const expected: unknown = JSON.parse(
    await readFile(fixture(`xlsx/${name}.expected.json`), 'utf8'),
  );
  const { sheets, warnings } = await readXlsx(file, { sheet: 'all' });
  assert.deepEqual({ sheets }, expected);
  assert.ok((await readFile(file)).length < 20 * 1024, 'fixture is under 20 KB');
  return warnings;
}

function needs(name: string, app: string) {
  return hasFixture(`xlsx/${name}.xlsx`)
    ? {}
    : { skip: `needs a workbook saved by ${app} (see tests/fixtures/xlsx/README.md)` };
}

test('U-XLS-24 inline-strings.xlsx reads to its expected values', async () => {
  const warnings = await checkFixture('inline-strings');
  assert.deepEqual(
    warnings.map((w) => w.code),
    ['formulas-not-calculated'],
  );
});

test('U-XLS-25 libreoffice-basic.xlsx reads to its expected values', async () => {
  const warnings = await checkFixture('libreoffice-basic');
  assert.deepEqual(
    warnings.map((w) => w.code),
    ['cell-errors'],
  );
});

test(
  'U-XLS-26 excel-basic.xlsx reads to its expected values',
  needs('excel-basic', 'Excel'),
  async () => {
    const warnings = await checkFixture('excel-basic');
    assert.deepEqual(
      warnings.map((w) => w.code),
      ['cell-errors'],
    );
  },
);

test(
  'U-XLS-27 excel-1904.xlsx reads to its expected values',
  needs('excel-1904', 'Excel for Mac using the 1904 date system'),
  async () => {
    const warnings = await checkFixture('excel-1904');
    assert.deepEqual(warnings, []);
  },
);

test(
  'U-XLS-28 excel-strict.xlsx reads to its expected values',
  needs('excel-strict', 'Excel as Strict Open XML'),
  async () => {
    const warnings = await checkFixture('excel-strict');
    assert.deepEqual(
      warnings.map((w) => w.code),
      ['cell-errors'],
    );
  },
);

test(
  'U-XLS-29 gsheets-basic.xlsx reads to its expected values',
  needs('gsheets-basic', 'Google Sheets'),
  async () => {
    const warnings = await checkFixture('gsheets-basic');
    assert.deepEqual(warnings, []);
  },
);

// A real workbook saved by Excel. It holds personal data, so it lives in the git-ignored
// tests/fixtures/local folder and the test skips without it. The expected values come from the
// sheet XML itself, read here with a few regular expressions, not from the reader under test.
function xmlText(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

test('U-XLS-34 a workbook saved by Excel (local fixture) reads to the values in its XML', {
  skip: hasFixture('excel-ios.xlsx')
    ? false
    : 'needs tests/fixtures/local/excel-ios.xlsx, a workbook saved by Excel (git-ignored)',
}, async (t) => {
  const file = fixture('excel-ios.xlsx');
  const zip = await openZip(file);
  t.after(() => zip.close());
  const sst = [
    ...(await zip.read('xl/sharedStrings.xml')).toString('utf8').matchAll(/<si>(.*?)<\/si>/gs),
  ].map((m) =>
    [...(m[1] ?? '').matchAll(/<t(?: [^>]*)?>(.*?)<\/t>/gs)]
      .map((x) => xmlText(x[1] ?? ''))
      .join(''),
  );
  const sheetXml = (await zip.read('xl/worksheets/sheet1.xml')).toString('utf8');
  const expected = new Map<string, Cell>();
  for (const m of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
    const v = /<v>(.*?)<\/v>/s.exec(m[3] ?? '')?.[1];
    if (v === undefined) continue;
    const type = /\bt="(\w+)"/.exec(m[2] ?? '')?.[1];
    expected.set(
      m[1] ?? '',
      type === 's'
        ? (sst[Number(v)] ?? '')
        : type === 'str'
          ? xmlText(v)
          : type === 'b'
            ? v === '1'
            : Number(v),
    );
  }
  assert.ok(expected.size > 50, `only ${expected.size} cells found in the XML`);
  const { sheets, warnings } = await readXlsx(file, { sheet: 'all' });
  assert.deepEqual(warnings, []);
  const rows = sheets[0]?.rows ?? [];
  const got = new Map<string, Cell>();
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      if (cell !== null) got.set(`${columnLetters(c)}${r + 1}`, cell);
    });
  });
  assert.deepEqual(got, expected);
  // Spot checks written by hand from the workbook.
  assert.deepEqual(rows[0], ['Group ID', 'Members Names', 'Members IDs', 'Project', 'Data']);
  assert.equal(rows[1]?.[0], 1);
  assert.equal(typeof rows[1]?.[2], 'number');
});

// --- TESTING.md 6.17 additions ---------------------------------------------------------------

test('U-XLS-30 a part with a DOCTYPE is rejected', async (t) => {
  const file = await book(t, {
    sheets: [
      {
        name: 'S',
        xml: `${HEAD}<!DOCTYPE worksheet [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&b;</t></is></c></row></sheetData></worksheet>`,
      },
    ],
  });
  const err = await rejectsWith(readXlsx(file, { sheet: 'first' }), 'input-corrupt');
  assert.match(err.message, /DOCTYPE/);
});

test('U-XLS-31 a cell at XFD1048576 fails with too-large instead of allocating', async (t) => {
  const file = await book(t, {
    sheets: [
      {
        name: 'S',
        data: '<row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row>',
      },
    ],
  });
  const before = process.memoryUsage().heapUsed;
  await rejectsWith(readXlsx(file, { sheet: 'first' }), 'too-large');
  assert.ok(process.memoryUsage().heapUsed - before < 50 * 1024 * 1024, 'no grid allocated');
});

test('U-XLS-32 seed 32: readXlsx(writeXlsx(s)) equals s for 200 random sheets', async (t) => {
  const rng = seeded(32);
  const dir = await tempDir(t);
  const randomCell = (): Cell => {
    switch (rng.int(0, 4)) {
      case 0:
        return null;
      case 1:
        return rng.bool();
      case 2:
        return rng.int(-1_000_000, 1_000_000) / rng.pick([1, 10, 1000, 3]);
      case 3:
        return rng.pick([0, 1e-300, 1.7976931348623157e308, 2 ** 53, -123.456e-7]);
      default:
        return rng.string(rng.int(0, 20));
    }
  };
  for (let n = 0; n < 200; n++) {
    const rows: Cell[][] = Array.from({ length: rng.int(0, 8) }, () =>
      Array.from({ length: rng.int(0, 8) }, randomCell),
    );
    const file = join(dir, `${n}.xlsx`);
    await writeXlsx(file, [{ name: `S${n}`, rows }]);
    const { sheets } = await readXlsx(file, { sheet: 'first' });
    assert.deepEqual(sheets[0]?.rows, trimTrailingNulls(rows), `sheet ${n}`);
  }
});

test('U-XLS-33 awkward strings survive a round trip', async (t) => {
  const strings = [
    'a & b',
    '<tag attr="x">',
    '> quoted \' and " ',
    '  leading and trailing  ',
    ' ',
    '',
    '\t tab and\nnewline\r\nand CR\r',
    'controls \u0000\u0001\u0008\u000b\u000c\u000e\u001f end',
    'not chars ￾￿',
    'emoji 🦆👩‍👩‍👧 and 漢字 é',
    'literal _x0041_ and _x005F_ and _x',
    '&amp; &#10; &lt;',
    ']]> <![CDATA[ x ]]>',
    '=SUM(A1:A2)',
  ];
  const { read } = await roundTrip(t, [{ name: 'S', rows: strings.map((s) => [s]) }]);
  assert.deepEqual(
    read.sheets[0]?.rows,
    strings.map((s) => [s]),
  );
});
