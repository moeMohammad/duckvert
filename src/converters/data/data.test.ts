import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import type { OptionValue } from '../../shared/options.ts';
import type { RunContext } from '../types.ts';
import {
  dataRunner,
  decodeText,
  jsonErrorOffset,
  MAX_DATA_BYTES,
  parseJson,
  parseYaml,
} from './run.ts';
import { firstRepeated, tableToTree, treeToTable } from './shapes.ts';
import { readXml, writeXml } from './xml.ts';

const ctx: RunContext = {
  signal: new AbortController().signal,
  progress: () => {},
  log: () => {},
  spawned: () => {},
  engines: { ffmpeg: '', ffprobe: '' },
  host: { printToPdf: async () => {} },
};

async function convert(
  t: Parameters<typeof tempDir>[0],
  name: string,
  text: string | Buffer,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
) {
  const dir = await tempDir(t);
  const src = join(dir, name);
  writeFileSync(src, text);
  const r = await dataRunner.run(
    {
      op: 'convert',
      inputs: [{ path: src, format: from }],
      to,
      options,
      stagingDir: dir,
      baseName: 'out',
    },
    ctx,
  );
  return { ...r, text: r.outputs[0] ? readFileSync(r.outputs[0], 'utf8') : '' };
}

const shape = (fn: () => unknown, re: RegExp) =>
  assert.throws(
    fn,
    (e) => e instanceof ConvertError && e.code === 'shape-mismatch' && re.test(e.message),
  );

test('U-DAT-01 tabular → tree: objects keyed by header; without header, arrays of values', () => {
  assert.deepEqual(
    tableToTree({
      header: ['a', 'b'],
      rows: [
        [1, 'x'],
        [2, null],
      ],
    }),
    [
      { a: 1, b: 'x' },
      { a: 2, b: null },
    ],
  );
  assert.deepEqual(tableToTree({ header: null, rows: [[1, 'x']] }), [[1, 'x']]);
});

test('U-DAT-02 tree → tabular: first-seen column order; missing keys give empty cells', () => {
  const w: Warning[] = [];
  assert.deepEqual(
    treeToTable(
      [
        { a: 1, b: 2 },
        { c: 3, a: 4 },
      ],
      w,
    ),
    {
      header: ['a', 'b', 'c'],
      rows: [
        [1, 2, null],
        [4, null, 3],
      ],
    },
  );
});

test('U-DAT-03 nested objects flatten to a.b.c; arrays become JSON text; a dotted key stays distinct', () => {
  const w: Warning[] = [];
  const t = treeToTable([{ a: { b: { c: 1 } }, list: [1, 2], 'a.b': 'dotted' }], w);
  assert.deepEqual(t.header, ['a.b.c', 'list', 'a.b']);
  assert.deepEqual(t.rows[0], [1, '[1,2]', 'dotted']);
  const clash = treeToTable([{ 'x.y': 1, x: { y: 2 } }], w);
  assert.deepEqual(clash.header, ['x.y', 'x.y_2']);
  assert.deepEqual(clash.rows[0], [1, 2]);
});

test('U-DAT-04 an object with exactly one array of records uses it, with a warning', () => {
  const w: Warning[] = [];
  const t = treeToTable({ meta: { n: 2 }, items: [{ id: 1 }, { id: 2 }] }, w);
  assert.deepEqual(t.rows, [[1], [2]]);
  assert.equal(w[0]?.code, 'used-nested-array');
});

test('U-DAT-05 scalars, scalar arrays, mixed arrays and two arrays fail with explanations', () => {
  const w: Warning[] = [];
  shape(() => treeToTable(42, w), /single value/);
  shape(() => treeToTable([1, 2], w), /list of single values/);
  shape(() => treeToTable([{ a: 1 }, 2], w), /mixes/);
  shape(() => treeToTable({ a: [{ x: 1 }], b: [{ y: 2 }] }, w), /holds 2 lists/);
  shape(() => treeToTable({ a: 1 }, w), /single record/);
});

test('U-DAT-06 an empty array gives an empty output, not an error', () => {
  assert.deepEqual(treeToTable([], []), { header: null, rows: [] });
});

test('U-DAT-07 JSON: indent, non-ASCII kept, big integers as text with a warning, last duplicate key wins', async (t) => {
  const w: Warning[] = [];
  const v = parseJson('{"id": 12345678901234567890, "n": 1, "k": 1, "k": 2}', w);
  assert.deepEqual(v, { id: '12345678901234567890', n: 1, k: 2 });
  assert.equal(w[0]?.code, 'large-integer-as-text');
  const r = await convert(t, 'a.csv', 'name\nZoë 🦆\n', 'csv', 'json', { indent: 4 });
  assert.equal(r.text, '[\n    {\n        "name": "Zoë 🦆"\n    }\n]\n');
});

test('U-DAT-08 invalid JSON is input-corrupt with line and column', () => {
  assert.throws(
    () => parseJson('{\n  "a": 1,\n  "b": }', []),
    (e) =>
      e instanceof ConvertError && e.code === 'input-corrupt' && /line 3, column 8/.test(e.message),
  );
  assert.equal(jsonErrorOffset('[1, 2,]'), 6);
  assert.equal(jsonErrorOffset('{"a": tru}'), 9);
  assert.equal(jsonErrorOffset('[1] x'), 4);
  assert.equal(jsonErrorOffset('"open'), 5);
});

test('U-DAT-09 YAML: anchors resolve; multi-document → array; no/on/yes and dates stay strings', () => {
  assert.deepEqual(parseYaml('a: &x {v: 1}\nb: *x\n'), { a: { v: 1 }, b: { v: 1 } });
  assert.deepEqual(parseYaml('---\na: 1\n---\na: 2\n'), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(parseYaml('c: no\nd: on\ne: yes\nf: 2026-11-27\n'), {
    c: 'no',
    d: 'on',
    e: 'yes',
    f: '2026-11-27',
  });
});

test('U-DAT-10 YAML output quotes strings that look like numbers or booleans', async (t) => {
  const r = await convert(
    t,
    'a.json',
    JSON.stringify([{ zip: '01234', flag: 'true', n: 5 }]),
    'json',
    'yaml',
  );
  assert.deepEqual(parseYaml(r.text), [{ zip: '01234', flag: 'true', n: 5 }]);
  assert.match(r.text, /zip: "01234"|zip: '01234'/);
});

test('U-DAT-11 XML → tree: @_ attributes, #text, repeated elements as arrays, CDATA as text, namespaces kept', () => {
  const v = readXml(
    '<lib xmlns:dc="u"><book id="1"><dc:t>A</dc:t><n><![CDATA[x & y]]></n></book><book id="2"><dc:t>B</dc:t></book><mix a="1">text</mix></lib>',
  ) as Record<string, Record<string, unknown>>;
  const lib = v.lib as Record<string, unknown>;
  const books = lib.book as Record<string, unknown>[];
  assert.equal(books.length, 2);
  assert.equal(books[0]?.['@_id'], 1);
  assert.equal(books[0]?.['dc:t'], 'A');
  assert.equal(books[0]?.n, 'x & y');
  assert.deepEqual(lib.mix, { '@_a': 1, '#text': 'text' });
});

test('U-DAT-12 XML → tabular uses the first repeated element; none → shape-mismatch', async (t) => {
  assert.equal(firstRepeated({ a: { b: [{ x: 1 }, { x: 2 }] } })?.length, 2);
  const r = await convert(
    t,
    'a.xml',
    '<r><item><v>1</v></item><item><v>2</v></item></r>',
    'xml',
    'csv',
  );
  assert.equal(r.text, 'v\r\n1\r\n2\r\n');
  await assert.rejects(
    convert(t, 'b.xml', '<r><only>1</only></r>', 'xml', 'csv'),
    (e) => e instanceof ConvertError && e.code === 'shape-mismatch',
  );
});

test('U-DAT-13 tree → XML: root and row names, invalid names sanitised with a warning, text escaped', () => {
  const w: Warning[] = [];
  const xml = writeXml(
    [{ 'bad name': 'a < b & c', ok: 1 }],
    { root: 'people', row: 'person', indent: 0 },
    w,
  );
  assert.match(
    xml,
    /<people><person><bad_name>a &lt; b &amp; c<\/bad_name><ok>1<\/ok><\/person><\/people>/,
  );
  assert.equal(w[0]?.code, 'xml-names-sanitised');

  // Names that would become equal stay apart, and a field has one name in every row.
  const names: Warning[] = [];
  const rows = [{ 'a b': 1, a_b: 2, 'a?b': 3 }, { 'a?b': 4 }];
  assert.match(
    writeXml(rows, { root: 'rows', row: 'row', indent: 0 }, names),
    /<row><a_b_2>1<\/a_b_2><a_b>2<\/a_b><a_b_3>3<\/a_b_3><\/row><row><a_b_3>4<\/a_b_3><\/row>/,
  );
  assert.match(names[0]?.message ?? '', /^2 field names/);

  // XML allows letters of every script, so these headers are not touched.
  const intl = [{ 姓名: 'Li', 年龄: 30, اسم: 'x', größe: 1 }];
  const none: Warning[] = [];
  assert.deepEqual(readXml(writeXml(intl, { root: 'rows', row: 'row', indent: 0 }, none)), intl);
  assert.deepEqual(none, []);
});

test('U-DAT-14 an XML entity bomb is refused quickly', () => {
  const bomb =
    '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><l>&b;</l>';
  const started = Date.now();
  assert.throws(
    () => readXml(bomb),
    (e) => e instanceof ConvertError && e.code === 'input-corrupt',
  );
  assert.ok(Date.now() - started < 200);
});

test('U-DAT-15 round trips are lossless: csv→json→csv, json→yaml→json, json→xml→json, csv→xlsx→csv', async (t) => {
  const csv = 'name,age,note\r\nAda,36,"a, b"\r\nGrace,85,\r\n';
  const json = await convert(t, 'a.csv', csv, 'csv', 'json');
  const back = await convert(t, 'b.json', json.text, 'json', 'csv');
  assert.equal(back.text, csv);
  const data = [{ name: 'Ada', n: 1.5, ok: true, nothing: null, list: [1, 'x'] }];
  const yaml = await convert(t, 'c.json', JSON.stringify(data), 'json', 'yaml');
  const fromYaml = await convert(t, 'd.yaml', yaml.text, 'yaml', 'json');
  assert.deepEqual(JSON.parse(fromYaml.text), data);
  const xmlSafe = [
    { name: 'Ada', n: 1.5, ok: true },
    { name: 'Grace', n: 2, ok: false },
  ];
  const xml = await convert(t, 'e.json', JSON.stringify(xmlSafe), 'json', 'xml');
  const fromXml = await convert(t, 'f.xml', xml.text, 'xml', 'json');
  assert.deepEqual(JSON.parse(fromXml.text), xmlSafe);
  const dir = await tempDir(t);
  const src = join(dir, 'g.csv');
  writeFileSync(src, csv);
  const x = await dataRunner.run(
    {
      op: 'convert',
      inputs: [{ path: src, format: 'csv' }],
      to: 'xlsx',
      options: {},
      stagingDir: dir,
      baseName: 'g',
    },
    ctx,
  );
  const csv2 = await dataRunner.run(
    {
      op: 'convert',
      inputs: [{ path: x.outputs[0] ?? '', format: 'xlsx' }],
      to: 'csv',
      options: {},
      stagingDir: dir,
      baseName: 'h',
    },
    ctx,
  );
  assert.equal(readFileSync(csv2.outputs[0] ?? '', 'utf8'), csv);
});

test('U-DAT-16 byte-order marks are accepted; Latin-1 gives a warning, not silent garbage', async (t) => {
  for (const [name, from, body] of [
    ['a.csv', 'csv', 'name\nAda\n'],
    ['a.json', 'json', '[{"name":"Ada"}]'],
    ['a.xml', 'xml', '<rows><row><name>Ada</name></row></rows>'],
  ] as const) {
    const r = await convert(
      t,
      name,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)]),
      from,
      'json',
    );
    assert.deepEqual(JSON.parse(r.text), [{ name: 'Ada' }], name);
  }
  const w: Warning[] = [];
  assert.equal(decodeText(Buffer.from('Zoë', 'latin1'), w), 'Zoë');
  assert.equal(w[0]?.code, 'encoding-not-utf8');
});

test('U-DAT-17 files over the size limit fail with too-large before being read', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'big.csv');
  const { open } = await import('node:fs/promises');
  const h = await open(src, 'w');
  await h.truncate(MAX_DATA_BYTES + 1);
  await h.close();
  await assert.rejects(
    dataRunner.run(
      {
        op: 'convert',
        inputs: [{ path: src, format: 'csv' }],
        to: 'json',
        options: {},
        stagingDir: dir,
        baseName: 'x',
      },
      ctx,
    ),
    (e) => e instanceof ConvertError && e.code === 'too-large',
  );
});
