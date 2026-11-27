import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded } from '../../../tests/helpers/seeded.ts';
import { ConvertError } from '../../shared/jobs.ts';
import {
  type CsvCell,
  type CsvDelimiter,
  detectDelimiter,
  detectType,
  parseCsv,
  uniqueHeaders,
  writeCsv,
} from './csv.ts';

const raw = { header: false, detectTypes: false } as const;

function rowsOf(text: string, options = {}): CsvCell[][] {
  return parseCsv(text, { ...raw, ...options }).table.rows;
}

test('U-CSV-01 plain rows, quoted fields, and delimiter, quote and newline inside quotes', () => {
  assert.deepEqual(rowsOf('a,b,c\n1,2,3\n'), [
    ['a', 'b', 'c'],
    ['1', '2', '3'],
  ]);
  assert.deepEqual(rowsOf('"a","b"\n'), [['a', 'b']]);
  assert.deepEqual(rowsOf('"x,y",z\n'), [['x,y', 'z']]);
  assert.deepEqual(rowsOf('"say ""hi""",z\n'), [['say "hi"', 'z']]);
  assert.deepEqual(rowsOf('"line1\nline2\r\nline3\rline4",z\n'), [
    ['line1\nline2\r\nline3\rline4', 'z'],
  ]);
  assert.deepEqual(rowsOf('"",x\n'), [['', 'x']]);
  assert.deepEqual(rowsOf('a,,c\n'), [['a', null, 'c']]);
  assert.deepEqual(rowsOf('a,b,\n'), [['a', 'b', null]]);
  assert.deepEqual(rowsOf('a,b,'), [['a', 'b', null]]);
});

test('U-CSV-02 LF, CRLF and lone CR line endings; final line with and without a newline', () => {
  const expected = [
    ['a', 'b'],
    ['1', '2'],
  ];
  for (const eol of ['\n', '\r\n', '\r']) {
    assert.deepEqual(rowsOf(`a,b${eol}1,2${eol}`), expected, JSON.stringify(eol));
    assert.deepEqual(rowsOf(`a,b${eol}1,2`), expected, JSON.stringify(eol));
  }
  assert.deepEqual(rowsOf('a,b\r\n1,2\n'), expected);
});

test('U-CSV-03 byte-order mark is removed from the first header', () => {
  const result = parseCsv('﻿name,age\nAda,36\n');
  assert.deepEqual(result.table.header, ['name', 'age']);
  assert.deepEqual(result.table.rows, [['Ada', 36]]);
  assert.equal(detectDelimiter('﻿"a;b";c\n1;2\n'), ';');
});

test('U-CSV-04 delimiter detection for comma, semicolon, tab and pipe', () => {
  const cases: [string, CsvDelimiter][] = [
    ['a,b,c\n1,2,3\n4,5,6\n', ','],
    ['a;b;c\n1,5;2,5;3\n4;5;6\n', ';'],
    ['a\tb\tc\n1\t2\t3\n', '\t'],
    ['a|b|c\n1|2|3\n', '|'],
  ];
  for (const [text, delimiter] of cases) {
    assert.equal(detectDelimiter(text), delimiter, JSON.stringify(text));
    assert.equal(parseCsv(text).delimiter, delimiter);
  }
});

test('U-CSV-04 a single-column file is read with a comma', () => {
  assert.equal(detectDelimiter('name\nAda\nGrace\n'), ',');
  assert.deepEqual(parseCsv('name\nAda\nGrace\n').table, {
    header: ['name'],
    rows: [['Ada'], ['Grace']],
  });
});

test('U-CSV-04 a delimiter that appears only inside quotes is not chosen', () => {
  const text = '"a;b"|"c;d"\n"1;2"|"3;4"\n"5;6"|"7;8"\n';
  assert.equal(detectDelimiter(text), '|');
  assert.equal(detectDelimiter('"a,b"\n"c,d"\n'), ',');
  assert.equal(detectDelimiter('"x;y"\n"z;w"\n'), ',');
});

test('U-CSV-04 an explicit delimiter overrides detection', () => {
  const result = parseCsv('a;b,c\n1;2,3\n', { delimiter: ',', header: false, detectTypes: false });
  assert.equal(result.delimiter, ',');
  assert.deepEqual(result.table.rows[0], ['a;b', 'c']);
});

test('U-CSV-05 empty file gives no header and no rows', () => {
  for (const text of ['', '﻿', '\n\n', '\r\n']) {
    const result = parseCsv(text);
    assert.deepEqual(result.table, { header: null, rows: [] }, JSON.stringify(text));
    assert.deepEqual(result.warnings, []);
  }
});

test('U-CSV-05 header only gives the header and zero rows', () => {
  assert.deepEqual(parseCsv('a,b,c').table, { header: ['a', 'b', 'c'], rows: [] });
  assert.deepEqual(parseCsv('a,b,c\r\n').table, { header: ['a', 'b', 'c'], rows: [] });
});

test('U-CSV-05 blank lines in the middle and at the end are skipped', () => {
  const result = parseCsv('\na,b\n\n1,2\n\r\n\r3,4\n\n\n');
  assert.deepEqual(result.table, {
    header: ['a', 'b'],
    rows: [
      [1, 2],
      [3, 4],
    ],
  });
});

test('U-CSV-06 short rows are padded with empty values', () => {
  const result = parseCsv('a,b,c\n1\n2,3\n');
  assert.deepEqual(result.table.rows, [
    [1, null, null],
    [2, 3, null],
  ]);
  assert.deepEqual(result.warnings, []);
});

test('U-CSV-06 long rows keep extra cells under generated names, with one warning', () => {
  const result = parseCsv('a,b\n1,2,3\n4,5,6,7\n8\n');
  assert.deepEqual(result.table.header, ['a', 'b', 'column_3', 'column_4']);
  assert.deepEqual(result.table.rows, [
    [1, 2, 3, null],
    [4, 5, 6, 7],
    [8, null, null, null],
  ]);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0]?.code, 'extra-columns');
  assert.match(result.warnings[0]?.message ?? '', /column_3 to column_4/);
});

test('U-CSV-06 without a header, rows are padded to the widest row', () => {
  const result = parseCsv('1,2\n3,4,5\n', { header: false });
  assert.equal(result.table.header, null);
  assert.deepEqual(result.table.rows, [
    [1, 2, null],
    [3, 4, 5],
  ]);
  assert.equal(result.warnings[0]?.code, 'extra-columns');
});

test('U-CSV-07 duplicate and empty header names become unique', () => {
  assert.deepEqual(uniqueHeaders(['name', 'name', '', 'name']), [
    'name',
    'name_2',
    'column_3',
    'name_3',
  ]);
  assert.deepEqual(parseCsv('id,,id\n1,2,3\n').table.header, ['id', 'column_2', 'id_2']);
  // A name the file really contains keeps its spelling; the generated one moves aside.
  assert.deepEqual(uniqueHeaders(['', 'column_1']), ['column_1_2', 'column_1']);
  assert.deepEqual(uniqueHeaders(['a', 'a', 'a_2']), ['a', 'a_3', 'a_2']);
});

test('U-CSV-08 unterminated quote fails with input-corrupt and the line number', () => {
  const cases: [string, number][] = [
    ['"abc', 1],
    ['a,b\n1,"unclosed\nmore\n', 2],
    ['a,b\r\n1,2\r\n"x""y\r\n', 3],
    ['a\r1\r\r"oops', 4],
    ['"multi\nline",2\n3,"open', 3],
  ];
  for (const [text, line] of cases) {
    assert.throws(
      () => parseCsv(text),
      (error: unknown) =>
        error instanceof ConvertError &&
        error.code === 'input-corrupt' &&
        error.message === `Unclosed quote starting on line ${line}.`,
      JSON.stringify(text),
    );
  }
});

test('U-CSV-09 integers, decimals, negatives, exponents and booleans are typed', () => {
  const typed: [string, CsvCell][] = [
    ['0', 0],
    ['42', 42],
    ['-7', -7],
    ['3.14', 3.14],
    ['0.5', 0.5],
    ['-0.25', -0.25],
    ['1e5', 100000],
    ['2.5E-3', 0.0025],
    ['-1e+2', -100],
    ['123456789012345', 123456789012345],
    ['true', true],
    ['FALSE', false],
    ['True', true],
  ];
  for (const [input, expected] of typed) assert.equal(detectType(input), expected, input);
});

test('U-CSV-09 leading zeros, long numbers and look-alikes stay text', () => {
  const text = [
    '007',
    '-007',
    '00.5',
    '1234567890123456',
    '12345678901234567890',
    '0.1234567890123456',
    '+1',
    '1,5',
    '',
    'NaN',
    'Infinity',
    '-Infinity',
    ' 1',
    '1 ',
    ' true',
    '.5',
    '5.',
    '0x10',
    '1e400',
    '1e-400',
    '-0',
    '1_000',
    'truex',
    'f',
    '12abc',
  ];
  for (const input of text) assert.equal(detectType(input), input, JSON.stringify(input));
});

test('U-CSV-09 parsed cells: empty is null, quoted empty is text, header is not typed', () => {
  const result = parseCsv('1,true,x\n007,,""\n" 5","3",false\n');
  assert.deepEqual(result.table.header, ['1', 'true', 'x']);
  assert.deepEqual(result.table.rows, [
    ['007', null, ''],
    [' 5', 3, false],
  ]);
  assert.deepEqual(parseCsv('a\n1\n', { detectTypes: false }).table.rows, [['1']]);
});

test('U-CSV-10 writer quotes fields with the delimiter, a quote, a newline or edge spaces', () => {
  const quoted = ['a,b', 'say "hi"', 'x\ny', 'x\ry', ' lead', 'trail ', '\ttab'];
  for (const value of quoted) {
    assert.equal(writeCsv([[value]]), `"${value.replaceAll('"', '""')}"\r\n`, value);
  }
});

test('U-CSV-10 writer leaves every other field unquoted', () => {
  const plain = ['abc', 'a b', 'a;b', 'a|b', "it's", 'é漢🦆', '=1+2', ''];
  for (const value of plain) assert.equal(writeCsv([[value]]), `${value}\r\n`, value);
  assert.equal(writeCsv([[1.5, -2, true, false, null, 'x']]), '1.5,-2,true,false,,x\r\n');
  assert.equal(writeCsv([['a;b', 'c,d']], { delimiter: ';' }), '"a;b";c,d\r\n');
});

test('U-CSV-11 writer options: delimiter, byte-order mark, line ending', () => {
  const rows: CsvCell[][] = [
    ['a', 'b'],
    [1, 2],
  ];
  assert.equal(writeCsv(rows), 'a,b\r\n1,2\r\n');
  assert.equal(writeCsv(rows, { delimiter: '\t' }), 'a\tb\r\n1\t2\r\n');
  assert.equal(writeCsv(rows, { delimiter: '|', lineEnding: '\n' }), 'a|b\n1|2\n');
  assert.equal(writeCsv(rows, { bom: true }), '﻿a,b\r\n1,2\r\n');
  assert.equal(writeCsv([]), '');
  assert.throws(() => writeCsv(rows, { delimiter: '"' }), TypeError);
  assert.throws(() => writeCsv(rows, { delimiter: '' }), TypeError);
});

test('U-CSV-12 values that look like formulas are written unchanged', () => {
  const values = ['=SUM(A1:A2)', '+1', '-1', '@cmd', '=HYPERLINK("x")'];
  const out = writeCsv([values]);
  assert.equal(out, '=SUM(A1:A2),+1,-1,@cmd,"=HYPERLINK(""x"")"\r\n');
  assert.deepEqual(rowsOf(out), [values]);
});

test('U-CSV-13 seeded fuzz (seed 4180): parse(write(t)) equals t for 500 tables', () => {
  const rand = seeded(4180);
  const delimiters: CsvDelimiter[] = [',', ';', '\t', '|'];
  const alphabet = 'ab ,;|\t"\r\n\'é漢🦆=-';
  for (let n = 0; n < 500; n++) {
    const delimiter = rand.pick(delimiters);
    const lineEnding = rand.bool() ? '\n' : '\r\n';
    const columns = rand.int(1, 6);
    const rows: CsvCell[][] = [];
    for (let r = rand.int(0, 8); r > 0; r--) {
      const row: CsvCell[] = [];
      for (let c = 0; c < columns; c++) {
        // An empty cell is null; '' is written the same way and is not generated. A
        // one-column row with no value would be a blank line, which the parser skips.
        const empty = columns > 1 && rand.int(0, 5) === 0;
        row.push(empty ? null : rand.string(rand.int(1, 12), alphabet));
      }
      rows.push(row);
    }
    const text = writeCsv(rows, { delimiter, lineEnding, bom: rand.bool() });
    const result = parseCsv(text, { delimiter, header: false, detectTypes: false });
    assert.deepEqual(result.table.rows, rows, `table ${n}: ${JSON.stringify(text)}`);
    assert.deepEqual(result.warnings, []);
  }
});

test('U-CSV-13 seeded fuzz (seed 1405): auto-detection finds the delimiter of written tables', () => {
  const rand = seeded(1405);
  const delimiters: CsvDelimiter[] = [',', ';', '\t', '|'];
  for (let n = 0; n < 100; n++) {
    const delimiter = rand.pick(delimiters);
    const rows: CsvCell[][] = [];
    for (let r = rand.int(2, 10); r > 0; r--) {
      rows.push([rand.string(5, 'abc,;|\t"\n'), rand.string(4, 'xyz '), rand.string(3, 'pq')]);
    }
    assert.equal(detectDelimiter(writeCsv(rows, { delimiter })), delimiter, `table ${n}`);
  }
});

test('U-CSV-14 a 50 MB file parses within the memory budget', { timeout: 30_000 }, (t) => {
  const lines = ['id,name,note,price,active,date,code'];
  let size = lines[0]?.length ?? 0;
  for (let i = 0; size < 50 * 1024 * 1024; i++) {
    const line = `${i},name ${i},"quoted, ${i} ""x""",${i * 0.5},${i % 2 === 0},2026-11-27,007`;
    lines.push(line);
    size += line.length + 1;
  }
  const text = `${lines.join('\n')}\n`;
  lines.length = 0;

  const heapBefore = process.memoryUsage().heapUsed;
  const started = performance.now();
  const result = parseCsv(text);
  const elapsed = performance.now() - started;
  const heapGrowth = process.memoryUsage().heapUsed - heapBefore;
  t.diagnostic(
    `parsed ${(text.length / 1048576).toFixed(1)} MB, ${result.table.rows.length} rows in ` +
      `${elapsed.toFixed(0)} ms; heap grew ${(heapGrowth / 1048576).toFixed(0)} MB`,
  );

  assert.deepEqual(result.table.rows[1], [
    1,
    'name 1',
    'quoted, 1 "x"',
    0.5,
    false,
    '2026-11-27',
    '007',
  ]);
  assert.ok(elapsed < 15_000, `took ${elapsed} ms`);
  assert.ok(heapGrowth < 1024 * 1024 * 1024, `heap grew ${heapGrowth} bytes`);
});
