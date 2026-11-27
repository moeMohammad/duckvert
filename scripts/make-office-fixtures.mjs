// Builds the committed Office fixtures (tests/fixtures/office/) from small hand-written flat ODF
// files, using the LibreOffice installed on this machine. Run once when the fixtures change:
//   node scripts/make-office-fixtures.mjs [path-to-soffice]
// The outputs are committed; the tests do not run this script.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures', 'office');
const SOFFICE = process.argv[2] ?? 'soffice';
mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'duckvert-office-'));
const profile = pathToFileURL(join(work, 'profile')).href;

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:office-meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';

const png = (
  await sharp({ create: { width: 48, height: 32, channels: 3, background: '#3a7bd5' } })
    .png()
    .toBuffer()
).toString('base64');

function fodt(body, styles = '') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document ${NS} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">
<office:font-face-decls>${styles}</office:font-face-decls>
<office:automatic-styles/>
<office:body><office:text>${body}</office:text></office:body>
</office:document>`;
}

const TEXT_BODY = `
<text:h text:outline-level="1">Duckvert office fixture</text:h>
<text:p>This document has a heading, a table and an image. Quack.</text:p>
<table:table table:name="Facts"><table:table-column table:number-columns-repeated="2"/>
<table:table-row><table:table-cell office:value-type="string"><text:p>Name</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Value</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Ducks</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="42"><text:p>42</text:p></table:table-cell></table:table-row>
</table:table>
<text:p><draw:frame draw:name="duck" svg:width="2cm" svg:height="1.33cm" text:anchor-type="as-char"><draw:image><office:binary-data>${png}</office:binary-data></draw:image></draw:frame></text:p>
<text:h text:outline-level="2">Second heading</text:h>
<text:p>The end of the fixture.</text:p>`;

const MISSING_FONT = fodt(
  '<text:p text:style-name="Missing">Duckvert uses a font that is not installed.</text:p>'.replace(
    'text:style-name="Missing"',
    'text:style-name="P1"',
  ),
  '<style:font-face style:name="DuckvertMissingFont" svg:font-family="DuckvertMissingFont"/>',
).replace(
  '<office:automatic-styles/>',
  '<office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:text-properties style:font-name="DuckvertMissingFont" fo:font-size="14pt"/></style:style></office:automatic-styles>',
);

const TRACKED = fodt(`
<text:tracked-changes text:track-changes="true">
<text:changed-region text:id="ct1"><text:insertion><office:change-info><dc:creator>Duckvert</dc:creator><dc:date>2026-11-27T10:00:00</dc:date></office:change-info></text:insertion></text:changed-region>
</text:tracked-changes>
<text:p>Duckvert tracked change: <text:change-start text:change-id="ct1"/>inserted words<text:change-end text:change-id="ct1"/>.</text:p>`);

const SHEETS = `<?xml version="1.0" encoding="UTF-8"?>
<office:document ${NS} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.spreadsheet">
<office:body><office:spreadsheet>
<table:table table:name="Alpha">
<table:table-row><table:table-cell office:value-type="string"><text:p>name</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>count</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Mallard</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Teal</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="7.5"><text:p>7.5</text:p></table:table-cell></table:table-row>
</table:table>
<table:table table:name="Beta">
<table:table-row><table:table-cell office:value-type="string"><text:p>city</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>ducks</text:p></table:table-cell></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>Oslo</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="12"><text:p>12</text:p></table:table-cell></table:table-row>
</table:table>
</office:spreadsheet></office:body></office:document>`;

const SLIDES = `<?xml version="1.0" encoding="UTF-8"?>
<office:document ${NS} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation">
<office:body><office:presentation>
${[1, 2, 3]
  .map(
    (n) =>
      `<draw:page draw:name="Slide ${n}"><draw:frame presentation:class="title" svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>Duckvert slide ${n}</text:p></draw:text-box></draw:frame></draw:page>`,
  )
  .join('\n')}
</office:presentation></office:body></office:document>`;

const sources = {
  'text.fodt': fodt(TEXT_BODY),
  'missing-font.fodt': MISSING_FONT,
  'tracked.fodt': TRACKED,
  'empty.fodt': fodt('<text:p/>'),
  'sheets.fods': SHEETS,
  'slides.fodp': SLIDES,
};
for (const [name, xml] of Object.entries(sources)) writeFileSync(join(work, name), xml);

function convert(src, filter, outName) {
  const out = join(work, 'out');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  const r = spawnSync(
    SOFFICE,
    [
      '--headless',
      '--norestore',
      `-env:UserInstallation=${profile}`,
      '--convert-to',
      filter,
      '--outdir',
      out,
      join(work, src),
    ],
    { encoding: 'utf8' },
  );
  const produced = readdirSync(out)[0];
  if (r.status !== 0 || !produced)
    throw new Error(`soffice failed for ${src} → ${filter}: ${r.stderr}`);
  copyFileSync(join(out, produced), join(OUT, outName));
  const size = statSync(join(OUT, outName)).size;
  if (size > 100 * 1024) throw new Error(`${outName} is ${size} bytes, over 100 KB`);
  console.log(`${outName} ${size} bytes`);
}

convert('text.fodt', 'docx:MS Word 2007 XML', 'text.docx');
convert('text.fodt', 'doc:MS Word 97', 'text.doc');
convert('text.fodt', 'odt:writer8', 'text.odt');
convert('text.fodt', 'rtf:Rich Text Format', 'text.rtf');
convert('text.fodt', 'txt:Text (encoded):UTF8', 'text.txt');
convert('missing-font.fodt', 'docx:MS Word 2007 XML', 'missing-font.docx');
convert('tracked.fodt', 'docx:MS Word 2007 XML', 'tracked.docx');
convert('empty.fodt', 'docx:MS Word 2007 XML', 'empty.docx');
convert('sheets.fods', 'xlsx:Calc MS Excel 2007 XML', 'sheets.xlsx');
convert('sheets.fods', 'xls:MS Excel 97', 'sheets.xls');
convert('sheets.fods', 'ods:calc8', 'sheets.ods');
convert('slides.fodp', 'pptx:Impress MS PowerPoint 2007 XML', 'slides.pptx');
convert('slides.fodp', 'odp:impress8', 'slides.odp');
writeFileSync(
  join(OUT, 'corrupt.docx'),
  Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(200, 0x41)]),
);
rmSync(work, { recursive: true, force: true });
