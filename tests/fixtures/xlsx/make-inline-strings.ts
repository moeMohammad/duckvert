// Regenerates inline-strings.xlsx and its expected values:
//   node tests/fixtures/xlsx/make-inline-strings.ts
// The workbook is hand-written XML (no styles, no shared strings) to exercise inline strings,
// rows and cells without `r`, prefixed namespaces, entities and `_xHHHH_` escapes.
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZip } from '../../../src/converters/lib/zip.ts';

const here = dirname(fileURLToPath(import.meta.url));
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const contentTypes = `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="${CT}.worksheet+xml"/>
</Types>`;

const rootRels = `${head}<Relationships xmlns="${PKG}">
<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const workbook = `${head}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>
<sheet name="Inline &amp; plain" sheetId="1" r:id="rId1"/>
<sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/>
</sheets></workbook>`;

const workbookRels = `${head}<Relationships xmlns="${PKG}">
<Relationship Id="rId1" Type="${REL}/worksheet" Target="/xl/worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;

// Sheet 1 uses a prefixed namespace and omits every `r` attribute except where noted.
const sheet1 = `${head}<x:worksheet xmlns:x="${MAIN}"><x:sheetData>
<x:row>
  <x:c t="inlineStr"><x:is><x:t>id</x:t></x:is></x:c>
  <x:c t="inlineStr"><x:is><x:t xml:space="preserve">  padded  </x:t></x:is></x:c>
  <x:c t="inlineStr"><x:is><x:r><x:t>rich </x:t></x:r><x:r><x:rPr><x:b/></x:rPr><x:t>text</x:t></x:r></x:is></x:c>
</x:row>
<x:row>
  <x:c><x:v>1</x:v></x:c>
  <x:c t="inlineStr"><x:is><x:t>a &amp; b &lt;c&gt; &quot;q&quot; &#233;&#x1F986;</x:t></x:is></x:c>
  <x:c t="inlineStr"><x:is><x:t>line1_x000D_&#10;line2 _x005F_x0041_</x:t></x:is></x:c>
  <x:c t="b"><x:v>1</x:v></x:c>
</x:row>
<x:row>
  <x:c><x:v>2.5e3</x:v></x:c>
  <x:c t="inlineStr"><x:is><x:t/></x:is></x:c>
  <x:c t="str"><x:f>"form"&amp;"ula"</x:f><x:v>formula</x:v></x:c>
  <x:c t="b"><x:v>0</x:v></x:c>
</x:row>
<x:row r="6">
  <x:c r="C6" t="inlineStr"><x:is><x:t>007</x:t></x:is></x:c>
  <x:c t="d"><x:v>2024-03-15T10:00:00</x:v></x:c>
</x:row>
<x:row>
  <x:c><x:f>SUM(A2:A3)</x:f></x:c>
  <x:c><x:v>-0.125</x:v></x:c>
</x:row>
</x:sheetData></x:worksheet>`;

const sheet2 = `${head}<worksheet xmlns="${MAIN}"><sheetData>
<row><c t="inlineStr"><is><t>only</t></is></c></row>
</sheetData></worksheet>`;

const parts = [
  ['[Content_Types].xml', contentTypes],
  ['_rels/.rels', rootRels],
  ['xl/workbook.xml', workbook],
  ['xl/_rels/workbook.xml.rels', workbookRels],
  ['xl/worksheets/sheet1.xml', sheet1],
  ['xl/worksheets/sheet2.xml', sheet2],
] as const;

await writeZip(
  join(here, 'inline-strings.xlsx'),
  parts.map(([name, xml]) => ({ name, data: Buffer.from(xml, 'utf8') })),
);

// Written by hand from the XML above, not by running the reader.
const expected = {
  sheets: [
    {
      name: 'Inline & plain',
      rows: [
        ['id', '  padded  ', 'rich text'],
        [1, 'a & b <c> "q" é🦆', 'line1\r\nline2 _x0041_', true],
        [2500, '', 'formula', false],
        [],
        [],
        [null, null, '007', '2024-03-15T10:00:00'],
        [null, -0.125],
      ],
    },
    { name: 'Hidden', rows: [['only']] },
  ],
};
await writeFile(
  join(here, 'inline-strings.expected.json'),
  `${JSON.stringify(expected, null, 2)}\n`,
);
