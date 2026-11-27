// I-DAT: the data converter through the real queue and worker loop.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { parseCsv } from '../../src/converters/data/csv.ts';
import { parseYaml } from '../../src/converters/data/run.ts';
import { tableToTree } from '../../src/converters/data/shapes.ts';
import { readXlsx, writeXlsx } from '../../src/converters/data/xlsx.ts';
import { readXml } from '../../src/converters/data/xml.ts';
import { writeZip } from '../../src/converters/lib/zip.ts';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { listTree } from '../helpers/list-tree.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];

const STANDARD = [
  { name: 'Ada', age: 36, active: true, city: 'London' },
  { name: 'Grace', age: 85, active: false, city: 'New York, NY' },
];
const HEADER = ['name', 'age', 'active', 'city'];
const ROWS = STANDARD.map((r) => [r.name, r.age, r.active, r.city]);
const FORMATS = ['csv', 'tsv', 'json', 'yaml', 'xml', 'xlsx'] as const;

async function writeStandard(dir: string, format: string): Promise<string> {
  const path = join(dir, `standard.${format}`);
  switch (format) {
    case 'csv':
      writeFileSync(
        path,
        'name,age,active,city\r\nAda,36,true,London\r\nGrace,85,false,"New York, NY"\r\n',
      );
      break;
    case 'tsv':
      writeFileSync(
        path,
        'name\tage\tactive\tcity\nAda\t36\ttrue\tLondon\nGrace\t85\tfalse\tNew York, NY\n',
      );
      break;
    case 'json':
      writeFileSync(path, JSON.stringify(STANDARD, null, 2));
      break;
    case 'yaml':
      writeFileSync(
        path,
        '- name: Ada\n  age: 36\n  active: true\n  city: London\n- name: Grace\n  age: 85\n  active: false\n  city: "New York, NY"\n',
      );
      break;
    case 'xml':
      writeFileSync(
        path,
        '<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n  <row><name>Ada</name><age>36</age><active>true</active><city>London</city></row>\n  <row><name>Grace</name><age>85</age><active>false</active><city>New York, NY</city></row>\n</rows>\n',
      );
      break;
    case 'xlsx':
      await writeXlsx(path, [{ name: 'People', rows: [HEADER, ...ROWS] }]);
      break;
  }
  return path;
}

/** Reads an output back into records with the converter's own readers. */
async function readBack(path: string, format: string): Promise<unknown> {
  const text = () => readFileSync(path, 'utf8');
  switch (format) {
    case 'csv':
    case 'tsv':
      return tableToTree(parseCsv(text()).table);
    case 'json':
      return JSON.parse(text());
    case 'yaml':
      return parseYaml(text());
    case 'xml':
      return readXml(text());
    case 'xlsx': {
      const { sheets } = await readXlsx(path, { sheet: 'first' });
      const [header, ...rows] = sheets[0]?.rows ?? [];
      return tableToTree({ header: (header ?? []).map(String), rows });
    }
  }
  throw new Error(format);
}

function spec(
  src: string,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
): JobSpec {
  return { op: 'convert', inputs: [{ path: src, format: from }], to, options, outputDir: null };
}

async function convert(t: Ctx, from: string, to: string, src?: string, options = {}) {
  const dir = await tempDir(t);
  let input = src;
  if (input) {
    const copy = join(dir, basename(input));
    copyFileSync(input, copy);
    input = copy;
  } else input = await writeStandard(dir, from);
  const job = await runJob(spec(input, from, to, options), await tempDir(t));
  return { dir, job, input };
}

const done = (job: Job) => {
  assert.equal(job.status, 'done', `${job.error?.code} ${job.error?.message}`);
  return job.outputs.map((o) => o.path);
};

for (const from of FORMATS) {
  for (const to of FORMATS) {
    if (from === to) continue;
    test(`I-DAT-01 ${from} → ${to}: the standard data reads back unchanged`, async (t) => {
      const { job } = await convert(t, from, to);
      const [out] = done(job);
      assert.ok(out);
      assert.deepEqual(await readBack(out, to), STANDARD);
    });
  }
}

async function twoSheets(t: Ctx): Promise<string> {
  const dir = await tempDir(t);
  const path = join(dir, 'book.xlsx');
  await writeXlsx(path, [
    {
      name: 'People',
      rows: [
        ['name', 'age'],
        ['Ada', 36],
      ],
    },
    { name: 'Places', rows: [['city'], ['London']] },
  ]);
  return path;
}

test('I-DAT-02 xlsx with two sheets → csv with "all sheets" gives two files named after the sheets, in a folder named after the workbook', async (t) => {
  const { dir, job } = await convert(t, 'xlsx', 'csv', await twoSheets(t), { sheet: 'all' });
  const outs = done(job);
  assert.deepEqual(outs.map((p) => basename(p)).sort(), ['People.csv', 'Places.csv']);
  assert.equal(readFileSync(join(dir, 'book', 'People.csv'), 'utf8'), 'name,age\r\nAda,36\r\n');
  assert.equal(readFileSync(join(dir, 'book', 'Places.csv'), 'utf8'), 'city\r\nLondon\r\n');
});

test('I-DAT-03 xlsx with two sheets → json with "all sheets" gives an object keyed by sheet name', async (t) => {
  const { job } = await convert(t, 'xlsx', 'json', await twoSheets(t), { sheet: 'all' });
  const [out] = done(job);
  assert.deepEqual(JSON.parse(readFileSync(out ?? '', 'utf8')), {
    People: [{ name: 'Ada', age: 36 }],
    Places: [{ city: 'London' }],
  });
});

test('I-DAT-04 csv → xlsx writes numbers as numbers; the result opens in LibreOffice', async (t) => {
  const { job } = await convert(t, 'csv', 'xlsx');
  const [out] = done(job);
  assert.ok(out);
  const { sheets } = await readXlsx(out, { sheet: 'first' });
  assert.deepEqual(sheets[0]?.rows[1], ['Ada', 36, true, 'London']);
  assert.equal(typeof sheets[0]?.rows[2]?.[1], 'number');
  if (!testSoffice()) {
    t.skip(NO_LIBREOFFICE);
    return;
  }
  // LibreOffice must read the workbook; converting it to CSV checks the values survived.
  const ods = await runJob(spec(out, 'xlsx', 'ods'), await tempDir(t));
  const [odsPath] = done(ods);
  const back = await runJob(spec(odsPath ?? '', 'ods', 'csv'), await tempDir(t));
  const [csv] = done(back);
  assert.match(readFileSync(csv ?? '', 'utf8'), /Ada,36,(TRUE|true|1),London/);
});

const SHAPE_CASES: [string, string, string, RegExp][] = [
  ['a single value', 'json', '42', /single value/],
  ['a list of single values', 'json', '[1, 2, 3]', /list of single values/],
  ['a mixed list', 'json', '[{"a": 1}, 2]', /mixes/],
  ['two lists', 'json', '{"a": [{"x": 1}], "b": [{"y": 2}]}', /2 lists/],
  ['an XML file without repeated elements', 'xml', '<r><only>1</only></r>', /no repeated element/],
];

for (const [what, from, body, message] of SHAPE_CASES) {
  test(`I-DAT-05 ${what} → csv fails with shape-mismatch and an explanation`, async (t) => {
    const dir = await tempDir(t);
    const src = join(dir, `in.${from}`);
    writeFileSync(src, body);
    const job = await runJob(spec(src, from, 'csv'), await tempDir(t));
    assert.equal(job.status, 'failed');
    assert.equal(job.error?.code, 'shape-mismatch');
    assert.match(job.error?.message ?? '', message);
    assert.deepEqual(await listTree(dir), [basename(src)]);
  });
}

test('I-DAT-05 the shape fixture scalar.json → csv fails with shape-mismatch', async (t) => {
  const { job } = await convert(t, 'json', 'csv', fixture('scalar.json'));
  assert.equal(job.error?.code, 'shape-mismatch');
});

test('I-DAT-06 the zip-bomb .xlsx fails fast with too-large', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'bomb.xlsx');
  const sheet = Buffer.alloc(80 * 1024 * 1024, 0x20);
  sheet.write(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
  );
  await writeZip(src, [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
  const started = Date.now();
  const job = await runJob(spec(src, 'xlsx', 'csv'), await tempDir(t));
  assert.equal(job.error?.code, 'too-large');
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.deepEqual(await listTree(dir), ['bomb.xlsx']);
});
