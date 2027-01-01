// I-PDF: images → PDF, merge, split, PDF → images and text, and the PDF error cases.
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { PREVIEW_PX, previewPdf } from '../../src/converters/lib/pdf-preview.ts';
import type { JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { probeImage, probePdf } from '../helpers/probes.ts';
import { ok, runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];

async function job(
  t: Ctx,
  op: JobSpec['op'],
  inputs: [string, string][],
  to: string,
  options: Record<string, OptionValue> = {},
) {
  const dir = await tempDir(t);
  const copies = inputs.map(([name, format], i) => {
    const p = join(dir, `${i}-${basename(name)}`);
    copyFileSync(isAbsolute(name) ? name : fixture(name), p);
    return { path: p, format };
  });
  const j = await runJob({ op, inputs: copies, to, options, outputDir: null }, dir);
  return { job: j, out: j.outputs[0]?.path ?? '', dir };
}

const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= tol;

/**
 * An uncompressed RGB TIFF with one solid-colour page per entry. Written by hand because sharp
 * only writes pages of one size.
 */
async function multiPageTiff(pages: [number, number, string][]): Promise<Buffer> {
  const parts: Buffer[] = [Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0])];
  let offset = 8;
  // Where the offset of the next page's directory goes: first the file header, then each page.
  let link: [Buffer, number] = [parts[0] as Buffer, 4];
  for (const [width, height, colour] of pages) {
    const pixels = await sharp({ create: { width, height, channels: 3, background: colour } })
      .raw()
      .toBuffer();
    const bits = Buffer.from([8, 0, 8, 0, 8, 0]);
    const entries: [tag: number, type: 3 | 4, count: number, value: number][] = [
      [256, 4, 1, width],
      [257, 4, 1, height],
      [258, 3, 3, offset + pixels.length],
      [259, 3, 1, 1],
      [262, 3, 1, 2],
      [273, 4, 1, offset],
      [277, 3, 1, 3],
      [278, 4, 1, height],
      [279, 4, 1, pixels.length],
    ];
    const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
    ifd.writeUInt16LE(entries.length, 0);
    for (const [i, [tag, type, count, value]] of entries.entries()) {
      ifd.writeUInt16LE(tag, 2 + i * 12);
      ifd.writeUInt16LE(type, 4 + i * 12);
      ifd.writeUInt32LE(count, 6 + i * 12);
      ifd.writeUInt32LE(value, 10 + i * 12);
    }
    link[0].writeUInt32LE(offset + pixels.length + bits.length, link[1]);
    link = [ifd, ifd.length - 4];
    parts.push(pixels, bits, ifd);
    offset += pixels.length + bits.length + ifd.length;
  }
  return Buffer.concat(parts);
}

const IMAGES: [string, string][] = [
  ['gradient.png', 'png'],
  ['gradient.jpg', 'jpg'],
  ['gradient.webp', 'webp'],
  ['gradient.avif', 'avif'],
  ['gradient.gif', 'gif'],
  ['gradient.tiff', 'tiff'],
  ['gradient.bmp', 'bmp'],
  ['sized.svg', 'svg'],
  ['gradient.ico', 'ico'],
];

test('I-PDF-01 one image → PDF for each format; fit, A4, Letter and margin', async (t) => {
  for (const [name, format] of IMAGES) {
    const { job: j, out } = await job(t, 'convert', [[name, format]], 'pdf');
    ok(j);
    const p = await probePdf(out);
    assert.equal(p.pages, 1, name);
  }
  const fit = await probePdf((await job(t, 'convert', [['gradient.png', 'png']], 'pdf')).out);
  assert.ok(
    near(fit.sizes[0]?.width ?? 0, 64) && near(fit.sizes[0]?.height ?? 0, 48),
    JSON.stringify(fit.sizes),
  );
  const a4 = await probePdf(
    (
      await job(t, 'convert', [['gradient.png', 'png']], 'pdf', {
        pageSize: 'a4',
        orientation: 'portrait',
      })
    ).out,
  );
  assert.ok(near(a4.sizes[0]?.width ?? 0, 595.28) && near(a4.sizes[0]?.height ?? 0, 841.89));
  const letter = await probePdf(
    (await job(t, 'convert', [['gradient.png', 'png']], 'pdf', { pageSize: 'letter' })).out,
  );
  assert.ok(
    near(letter.sizes[0]?.width ?? 0, 792) && near(letter.sizes[0]?.height ?? 0, 612),
    'auto landscape for a wide image',
  );
  const margin = await probePdf(
    (await job(t, 'convert', [['gradient.png', 'png']], 'pdf', { marginMm: 10 })).out,
  );
  assert.ok(near(margin.sizes[0]?.width ?? 0, 64 + 2 * 28.35, 1));
});

test('I-PDF-02 several images → one PDF in input order, mixed formats', async (t) => {
  const { job: j, out } = await job(
    t,
    'merge',
    [
      ['gradient.png', 'png'],
      ['pixel.png', 'png'],
      ['gradient.jpg', 'jpg'],
    ],
    'pdf',
  );
  ok(j);
  const p = await probePdf(out);
  assert.equal(p.pages, 3);
  assert.ok(near(p.sizes[1]?.width ?? 0, 1));
});

test('I-PDF-24 every page of a multi-page TIFF becomes a PDF page, alone and among other images', async (t) => {
  const dir = await tempDir(t);
  // Pages that differ in size and colour, so a repeated first page or a wrong order shows.
  const pages: [number, number, string][] = [
    [40, 30, '#ff0000'],
    [30, 50, '#00ff00'],
    [60, 20, '#0000ff'],
  ];
  const src = join(dir, 'scan.tiff');
  writeFileSync(src, await multiPageTiff(pages));
  const { job: j, out } = await job(t, 'convert', [[src, 'tiff']], 'pdf');
  ok(j);
  const p = await probePdf(out);
  assert.deepEqual(
    p.sizes.map((s) => [Math.round(s.width), Math.round(s.height)]),
    pages.map(([w, h]) => [w, h]),
  );
  const shots = await job(t, 'convert', [[out, 'pdf']], 'png', { dpi: 72 });
  ok(shots.job);
  for (const [i, [, , colour]] of pages.entries()) {
    const { dominant } = await sharp(readFileSync(shots.job.outputs[i]?.path ?? '')).stats();
    const strongest = (['r', 'g', 'b'] as const).filter((c) => dominant[c] > 128);
    assert.deepEqual(strongest, [
      ['r', 'g', 'b'][['#ff0000', '#00ff00', '#0000ff'].indexOf(colour)],
    ]);
  }

  const mixed = await job(
    t,
    'merge',
    [
      ['pixel.png', 'png'],
      [src, 'tiff'],
      ['gradient.jpg', 'jpg'],
    ],
    'pdf',
  );
  ok(mixed.job);
  assert.deepEqual(
    (await probePdf(mixed.out)).sizes.map((s) => Math.round(s.width)),
    [1, 40, 30, 60, 64],
  );
});

test('I-PDF-03 a JPEG is embedded without re-encoding', async (t) => {
  const { out } = await job(t, 'convert', [['photo.jpg', 'jpg']], 'pdf');
  const doc = await PDFDocument.load(readFileSync(out));
  const src = readFileSync(fixture('photo.jpg'));
  let found = false;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (
      obj instanceof PDFRawStream &&
      obj.dict.get(PDFName.of('Filter'))?.toString() === '/DCTDecode'
    ) {
      found = Buffer.from(obj.contents).equals(src);
    }
  }
  assert.ok(found, 'embedded stream differs from the source JPEG');
});

test('I-PDF-04 an image with transparency keeps it (PNG with a soft mask)', async (t) => {
  const { out } = await job(t, 'convert', [['transparent.png', 'png']], 'pdf');
  const doc = await PDFDocument.load(readFileSync(out));
  let smask = false;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.has(PDFName.of('SMask'))) smask = true;
  }
  assert.ok(smask);
});

test('I-PDF-05/06 merge: page count is the sum, order follows the input, sizes and text are kept', async (t) => {
  const { job: j, out } = await job(
    t,
    'merge',
    [
      ['text.pdf', 'pdf'],
      ['mixed.pdf', 'pdf'],
    ],
    'pdf',
  );
  ok(j);
  const p = await probePdf(out);
  assert.equal(p.pages, 6);
  assert.match(p.text(0), /Duckvert PDF fixture page 1/);
  assert.match(p.text(5), /Duckvert PDF fixture page 5/);
  assert.ok(near(p.sizes[2]?.width ?? 0, 612));
  assert.match(basename(out), /-merged\.pdf$/);
});

test('I-PDF-07 split by ranges, every N pages and one per page', async (t) => {
  const single = await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', { mode: 'single' });
  ok(single.job);
  assert.equal(single.job.outputs.length, 5);
  assert.match(basename(single.job.outputs[0]?.path ?? ''), /-001\.pdf$/);
  for (const o of single.job.outputs) assert.equal((await probePdf(o.path)).pages, 1);
  const every = await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', { mode: 'every', every: 2 });
  assert.deepEqual(
    await Promise.all(every.job.outputs.map(async (o) => (await probePdf(o.path)).pages)),
    [2, 2, 1],
  );
  const ranges = await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', {
    mode: 'ranges',
    ranges: '1-2, 4',
  });
  assert.deepEqual(
    await Promise.all(ranges.job.outputs.map(async (o) => (await probePdf(o.path)).pages)),
    [2, 1],
  );
});

/** Four pages that link to each other and share a form field; each draws a marker of its own. */
async function linkedPdf(t: Ctx): Promise<string> {
  const doc = await PDFDocument.create();
  const pages = [1, 2, 3, 4].map(() => doc.addPage([200, 200]));
  const { context } = doc;
  // Each page draws its own marker, uncompressed, so a part can be searched for it.
  pages.forEach((page, i) => {
    page.node.set(PDFName.of('Contents'), context.register(context.stream(`% MARKER-${i + 1}\n`)));
  });
  const link = (entry: Record<string, unknown>) =>
    context.register(
      context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], ...entry } as never),
    );
  const refs = pages.map((p) => p.ref);
  // Page 1 is a table of contents; the others link back to it. One field has a box on every page.
  const field = context.nextRef();
  const widgets = pages.map((p, i) =>
    context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Rect: [60, 60, 90, 90],
        P: p.ref,
        Parent: field,
        AP: { N: context.register(context.stream(`% WIDGET-${i + 1}\n`)) },
      }),
    ),
  );
  context.assign(field, context.obj({ FT: 'Tx', Kids: widgets }));
  pages.forEach((page, i) => {
    const links =
      i === 0
        ? [
            link({ Dest: [refs[1], 'Fit'] }),
            link({ A: { S: 'GoTo', D: [refs[2], 'Fit'] } }),
            link({ Dest: [refs[3], 'Fit'] }),
          ]
        : [link({ Dest: [refs[0], 'Fit'] })];
    page.node.set(PDFName.of('Annots'), context.obj([...links, widgets[i] as never]));
  });
  const src = join(await tempDir(t), 'linked.pdf');
  writeFileSync(src, await doc.save());
  return src;
}

/** The page contents and form boxes a file holds, wherever in it they are. */
async function markers(path: string): Promise<string[]> {
  const part = await PDFDocument.load(readFileSync(path));
  const found = new Set<string>();
  for (const [, object] of part.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const text = Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
    for (const m of text.match(/(MARKER|WIDGET)-\d/g) ?? []) found.add(m);
  }
  return [...found].sort();
}

test('I-PDF-23 a part holds nothing of the pages its links and form fields lead to', async (t) => {
  const src = await linkedPdf(t);
  const single = await job(t, 'split', [[src, 'pdf']], 'pdf', { mode: 'single' });
  ok(single.job);
  assert.deepEqual(
    await Promise.all(single.job.outputs.map((o) => markers(o.path))),
    [1, 2, 3, 4].map((n) => [`MARKER-${n}`, `WIDGET-${n}`]),
  );
  // Overlapping groups: a page used before is whole again the next time.
  const ranges = await job(t, 'split', [[src, 'pdf']], 'pdf', { mode: 'ranges', ranges: '1-2,2' });
  ok(ranges.job);
  assert.deepEqual(await Promise.all(ranges.job.outputs.map((o) => markers(o.path))), [
    ['MARKER-1', 'MARKER-2', 'WIDGET-1', 'WIDGET-2'],
    ['MARKER-2', 'WIDGET-2'],
  ]);
});

/** Merge with a page list per input; the same name may be listed again. */
async function mergePages(t: Ctx, inputs: [string, string?][]) {
  const dir = await tempDir(t);
  const list = inputs.map(([name, pages]) => {
    const path = join(dir, basename(name));
    if (!existsSync(path)) copyFileSync(isAbsolute(name) ? name : fixture(name), path);
    return { path, format: 'pdf', ...(pages === undefined ? {} : { pages }) };
  });
  const j = await runJob(
    { op: 'merge', inputs: list, to: 'pdf', options: {}, outputDir: null },
    dir,
  );
  return { job: j, out: j.outputs[0]?.path ?? '' };
}

test("I-PDF-26 merge takes the pages of several files in any order, and stores a file's shared content once", async (t) => {
  const { job: j, out } = await mergePages(t, [
    ['mixed.pdf', '5,1-2'],
    ['form.pdf', '2'],
    ['mixed.pdf', '4'],
    ['text.pdf'],
    ['mixed.pdf', '3'],
  ]);
  ok(j);
  assert.match(basename(out), /^mixed-merged/);
  const p = await probePdf(out);
  const source = await probePdf(fixture('mixed.pdf'));
  const form = await probePdf(fixture('form.pdf'));
  assert.equal(p.pages, 7);
  for (const [at, from] of [
    [0, 5],
    [1, 1],
    [2, 2],
    [4, 4],
    [6, 3],
  ] as const) {
    assert.match(p.text(at), new RegExp(`fixture page ${from}\\b`), `page ${at + 1}`);
    assert.ok(near(p.sizes[at]?.width ?? 0, source.sizes[from - 1]?.width ?? -1), `size ${at}`);
  }
  assert.equal(p.text(3), form.text(1));
  assert.match(p.text(5), /fixture page 1\b/);
  // A file counts once towards the size shown for the job.
  const distinct = [...new Set(j.spec.inputs.map((i) => i.path))];
  assert.equal(
    j.inputBytes,
    distinct.reduce((n, path) => n + statSync(path).size, 0),
  );

  // A picture that both pages draw is not stored again because the pages come apart.
  const doc = await PDFDocument.create();
  const picture = await doc.embedJpg(readFileSync(fixture('photo.jpg')));
  for (let i = 0; i < 2; i++)
    doc.addPage([200, 200]).drawImage(picture, { width: 200, height: 200 });
  const shared = join(await tempDir(t), 'shared.pdf');
  writeFileSync(shared, await doc.save());
  const apart = await mergePages(t, [[shared, '2'], ['text.pdf'], [shared, '1']]);
  ok(apart.job);
  assert.equal(imageStreams(await PDFDocument.load(readFileSync(apart.out))).length, 1);
});

test('I-PDF-27 merge: pages left out leave nothing behind, a page may be used twice, and a page that does not exist fails', async (t) => {
  const src = await linkedPdf(t);
  const some = await mergePages(t, [[src, '3'], ['text.pdf'], [src, '2']]);
  ok(some.job);
  assert.equal((await probePdf(some.out)).pages, 3);
  assert.deepEqual(await markers(some.out), ['MARKER-2', 'MARKER-3', 'WIDGET-2', 'WIDGET-3']);

  const twice = await mergePages(t, [['mixed.pdf', '2'], ['text.pdf'], ['mixed.pdf', '1-2']]);
  ok(twice.job);
  const p = await probePdf(twice.out);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => /page (\d)/.exec(p.text(i))?.[1]),
    ['2', '1', '1', '2'],
  );

  const missing = await mergePages(t, [['text.pdf'], ['mixed.pdf', '6']]);
  assert.equal(missing.job.error?.code, 'shape-mismatch');
  assert.equal(missing.job.error?.file, missing.job.spec.inputs[1]?.path);
  assert.equal(missing.out, '');
});

test('I-PDF-08 an open-ended range and overlapping ranges', async (t) => {
  const { job: j } = await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', {
    mode: 'ranges',
    ranges: '3-, 2-4',
  });
  ok(j);
  assert.deepEqual(
    await Promise.all(j.outputs.map(async (o) => (await probePdf(o.path)).pages)),
    [3, 3],
  );
});

test('I-PDF-09 invalid ranges fail before any output is written', async (t) => {
  const { job: j, dir } = await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', {
    mode: 'ranges',
    ranges: '2-9',
  });
  assert.equal(j.status, 'failed');
  assert.equal(j.error?.code, 'shape-mismatch');
  assert.deepEqual(
    readdirSync(dir).filter((f) => !f.startsWith('journal-')),
    ['0-mixed.pdf'],
  );
});

test('I-PDF-10 PDF → png, jpg, webp: one image per page at the DPI; page range', async (t) => {
  for (const to of ['png', 'jpg', 'webp']) {
    const { job: j } = await job(t, 'convert', [['text.pdf', 'pdf']], to, { dpi: 144 });
    ok(j);
    const img = await probeImage(j.outputs[0]?.path ?? '');
    assert.ok(Math.abs(img.width - Math.round((595.28 * 144) / 72)) <= 1, `${to} ${img.width}`);
    assert.ok(Math.abs(img.height - Math.round((841.89 * 144) / 72)) <= 1);
  }
  const some = await job(t, 'convert', [['mixed.pdf', 'pdf']], 'png', { dpi: 72, pages: '2, 4-5' });
  assert.equal(some.job.outputs.length, 3);
});

test('I-PDF-11 mixed page sizes give per-page image sizes', async (t) => {
  const { job: j } = await job(t, 'convert', [['mixed.pdf', 'pdf']], 'png', { dpi: 72 });
  const sizes = await Promise.all(j.outputs.map(async (o) => (await probeImage(o.path)).width));
  assert.deepEqual(
    sizes.map((w) => Math.round(w)),
    [595, 612, 842, 792, 595].map((x) => Math.round(x)),
  );
});

test('I-PDF-13 PDF → text returns the text; a scanned PDF gives an empty file and a warning', async (t) => {
  const a = await job(t, 'convert', [['mixed.pdf', 'pdf']], 'txt');
  ok(a.job);
  const text = readFileSync(a.out, 'utf8');
  for (let i = 1; i <= 5; i++) assert.match(text, new RegExp(`page ${i}`));
  const b = await job(t, 'convert', [['scanned.pdf', 'pdf']], 'txt');
  ok(b.job);
  assert.equal(readFileSync(b.out, 'utf8'), '');
  assert.ok(b.job.warnings.some((w) => w.code === 'no-text-layer'));
});

test('I-PDF-14 a password-protected PDF fails with encrypted-pdf in every PDF route', async (t) => {
  const cases: [JobSpec['op'], [string, string][], string, Record<string, OptionValue>][] = [
    [
      'merge',
      [
        ['encrypted.pdf', 'pdf'],
        ['text.pdf', 'pdf'],
      ],
      'pdf',
      {},
    ],
    ['split', [['encrypted.pdf', 'pdf']], 'pdf', { mode: 'single' }],
    ['convert', [['encrypted.pdf', 'pdf']], 'png', {}],
    ['convert', [['encrypted.pdf', 'pdf']], 'txt', {}],
  ];
  for (const [op, inputs, to, options] of cases) {
    const { job: j } = await job(t, op, inputs, to, options);
    assert.equal(j.error?.code, 'encrypted-pdf', `${op} → ${to}: ${j.error?.message}`);
  }
});

test('I-PDF-22 merge and images to PDF say which of their files failed', async (t) => {
  const cases: [JobSpec['op'], [string, string][], string][] = [
    [
      'merge',
      [
        ['text.pdf', 'pdf'],
        ['encrypted.pdf', 'pdf'],
      ],
      'encrypted-pdf',
    ],
    [
      'merge',
      [
        ['text.pdf', 'pdf'],
        ['truncated.pdf', 'pdf'],
      ],
      'input-corrupt',
    ],
    // A PDF named as an image: the image library cannot read it.
    [
      'merge',
      [
        ['gradient.png', 'png'],
        ['text.pdf', 'png'],
      ],
      'input-corrupt',
    ],
  ];
  for (const [op, inputs, code] of cases) {
    const { job: j } = await job(t, op, inputs, 'pdf');
    assert.equal(j.error?.code, code, j.error?.message);
    assert.equal(j.error?.file, j.spec.inputs[1]?.path);
  }
});

test('I-PDF-21 a PDF with restrictions but no open password works in every PDF route', async (t) => {
  const bytes = readFileSync(fixture('restricted.pdf'));
  await assert.rejects(PDFDocument.load(bytes), /encrypted/, 'the fixture is encrypted');
  const restricted: [string, string] = ['restricted.pdf', 'pdf'];
  const cases: [JobSpec['op'], [string, string][], string, Record<string, OptionValue>, number][] =
    [
      ['merge', [['mixed.pdf', 'pdf'], restricted], 'pdf', {}, 6],
      ['split', [restricted], 'pdf', { mode: 'single' }, 1],
      ['compress', [restricted], 'pdf', { mode: 'level', level: 'strong' }, 1],
    ];
  for (const [op, inputs, to, options, pages] of cases) {
    const { job: j, out } = await job(t, op, inputs, to, options);
    ok(j);
    // Loading without a password also shows that the result is not encrypted.
    const doc = await PDFDocument.load(readFileSync(out));
    assert.equal(doc.getPageCount(), pages, op);
    if (op === 'compress') assert.equal(doc.getTitle(), 'Restricted fixture');
    const text = await job(t, 'convert', [[out, 'pdf']], 'txt');
    ok(text.job);
    assert.match(readFileSync(text.out, 'utf8'), /Duckvert PDF fixture page 1/, op);
  }
  // The page renders the same as the unencrypted original, so streams were decrypted correctly.
  const png = await job(t, 'convert', [restricted], 'png');
  ok(png.job);
  const plain = await job(t, 'convert', [['photo-page.pdf', 'pdf']], 'png');
  ok(plain.job);
  const pixels = (p: string) => sharp(p).raw().toBuffer();
  assert.ok((await pixels(png.out)).equals(await pixels(plain.out)));
});

test('I-PDF-15 a truncated PDF fails with input-corrupt', async (t) => {
  for (const [op, to, options] of [
    ['split', 'pdf', { mode: 'single' }],
    ['convert', 'png', {}],
    ['convert', 'txt', {}],
  ] as const) {
    const { job: j } = await job(t, op, [['truncated.pdf', 'pdf']], to, options);
    assert.equal(j.error?.code, 'input-corrupt', `${op} → ${to}: ${j.status}`);
  }
});

test('I-PDF-16 a PDF 2.0 file and a PDF with form fields merge and split without losing pages', async (t) => {
  const m = await job(
    t,
    'merge',
    [
      ['v2.pdf', 'pdf'],
      ['form.pdf', 'pdf'],
    ],
    'pdf',
  );
  ok(m.job);
  assert.equal((await probePdf(m.out)).pages, 3);
  const s = await job(t, 'split', [['form.pdf', 'pdf']], 'pdf', { mode: 'single' });
  assert.equal(s.job.outputs.length, 2);
});

test('I-PDF-20 every PDF the app writes opens in pdfium, and in LibreOffice when present', async (t) => {
  const written = [
    (await job(t, 'convert', [['gradient.png', 'png']], 'pdf')).out,
    (
      await job(
        t,
        'merge',
        [
          ['text.pdf', 'pdf'],
          ['mixed.pdf', 'pdf'],
        ],
        'pdf',
      )
    ).out,
    ...(
      await job(t, 'split', [['mixed.pdf', 'pdf']], 'pdf', { mode: 'every', every: 3 })
    ).job.outputs.map((o) => o.path),
  ];
  for (const f of written) assert.ok((await probePdf(f)).pages >= 1);
  if (!testSoffice()) {
    t.diagnostic(`LibreOffice part skipped: ${NO_LIBREOFFICE}`);
    return;
  }
  for (const f of written) {
    const r = await job(t, 'convert', [[f, 'pdf']], 'docx');
    ok(r.job);
  }
});

test('I-PDF-01 an EXIF-rotated JPEG is placed upright', async (t) => {
  const { out } = await job(t, 'convert', [['exif-rotated.jpg', 'jpg']], 'pdf');
  const p = await probePdf(out);
  assert.ok((p.sizes[0]?.height ?? 0) > (p.sizes[0]?.width ?? 0));
});

function imageStreams(doc: PDFDocument) {
  const out: { filter: string; width: number; bytes: Uint8Array }[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFRawStream)) continue;
    if (String(o.dict.get(PDFName.of('Subtype'))) !== '/Image') continue;
    out.push({
      filter: String(o.dict.get(PDFName.of('Filter'))),
      width: Number(String(o.dict.get(PDFName.of('Width')))),
      bytes: o.contents,
    });
  }
  return out;
}

for (const level of ['light', 'balanced', 'strong'] as const) {
  test(`I-PDF-17 compress ${level}: smaller, same pages and text, images downsampled`, async (t) => {
    for (const name of ['photo-page.pdf', 'images.pdf']) {
      const src = fixture(name);
      const { job: j, out } = await job(t, 'compress', [[name, 'pdf']], 'pdf', { level });
      ok(j);
      assert.ok(j.outputs[0]?.path.endsWith('-compressed.pdf'), j.outputs[0]?.path);
      const before = await probePdf(src);
      const after = await probePdf(out);
      assert.ok(after.bytes.length < before.bytes.length, `${name}: ${after.bytes.length}`);
      assert.equal(after.pages, before.pages);
      assert.equal(after.allText(), before.allText());
      if (name === 'photo-page.pdf') {
        // A4's long side is 11.69 in; the level's DPI caps the 1900 px image.
        const cap = { light: 150, balanced: 120, strong: 96 }[level] * 11.69;
        const imgs = imageStreams(await PDFDocument.load(readFileSync(out)));
        const big = Math.max(...imgs.map((i) => i.width));
        // A stream is replaced only when the new one is smaller. At Light (quality 80) the
        // downsampled image can be bigger than the quality-70 original, which then stays.
        if (level === 'light') assert.ok(big <= Math.ceil(cap) || big === 1900, `${big} px`);
        else assert.ok(big <= Math.ceil(cap), `${big} px > ${cap}`);
        assert.ok(
          imgs.every((i) => i.filter === '/DCTDecode'),
          'the Flate image became JPEG',
        );
      }
    }
  });
}

test('I-PDF-18 compress leaves the CMYK image untouched and still produces a valid file', async (t) => {
  const { compressPdf } = await import('../../src/converters/pdf-compress/run.ts');
  const bytes = readFileSync(fixture('cmyk.pdf'));
  const out = await compressPdf(bytes, 'strong', {
    signal: new AbortController().signal,
    progress: () => {},
  });
  const before = imageStreams(await PDFDocument.load(bytes));
  const after = imageStreams(await PDFDocument.load(out));
  assert.equal(after.length, before.length);
  assert.deepEqual(
    after.map((i) => Buffer.from(i.bytes).toString('base64')),
    before.map((i) => Buffer.from(i.bytes).toString('base64')),
  );
  const dir = await tempDir(t);
  writeFileSync(join(dir, 'out.pdf'), out);
  assert.equal((await probePdf(join(dir, 'out.pdf'))).pages, 1);
  // Through the queue the file does not get smaller, so nothing is written.
  const { job: j } = await job(t, 'compress', [['cmyk.pdf', 'pdf']], 'pdf', { level: 'strong' });
  assert.equal(j.status, 'done');
  assert.ok(j.skipped === 'already-optimal' || (j.outputs[0]?.bytes ?? 0) < bytes.length);
});

test('I-PDF-25 a preview is the page asked for as a small JPEG, with the page count', async (t) => {
  const p = await previewPdf(fixture('mixed.pdf'), 1);
  assert.equal(p.pages, 5);
  const meta = await sharp(p.image).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.height, PREVIEW_PX);
  assert.ok(Math.abs((meta.width ?? 0) - (PREVIEW_PX * 595.28) / 841.89) <= 1, `${meta.width}`);
  // The page has a white background with dark text on it.
  const { channels } = await sharp(p.image).stats();
  assert.ok((channels[0]?.max ?? 0) > 240 && (channels[0]?.min ?? 255) < 128);
  await assert.rejects(previewPdf(fixture('encrypted.pdf'), 1));
  await assert.rejects(previewPdf(fixture('truncated.pdf'), 1));
  // Each page is its own picture, whatever was asked for before or at the same time.
  const dir = await tempDir(t);
  const colours = ['#ff0000', '#00ff00', '#0000ff'];
  const scan = join(dir, 'scan.tiff');
  writeFileSync(scan, await multiPageTiff(colours.map((c) => [40, 30, c])));
  const { out } = await job(t, 'convert', [[scan, 'tiff']], 'pdf');
  const strongest = async (page: number) => {
    const { channels } = await sharp((await previewPdf(out, page)).image).stats();
    return channels.findIndex((c) => c.mean > 128);
  };
  const [blue, other, red, green] = await Promise.all([
    strongest(3),
    previewPdf(fixture('text.pdf'), 1),
    strongest(1),
    strongest(2),
  ]);
  assert.deepEqual([red, green, blue, other.pages], [0, 1, 2, 1]);
  await assert.rejects(previewPdf(out, 4));
  // A file that is replaced while it is open shows its new pages.
  copyFileSync(fixture('text.pdf'), out);
  assert.equal((await previewPdf(out, 1)).pages, 1);
});
