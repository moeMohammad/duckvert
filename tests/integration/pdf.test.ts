// I-PDF: images → PDF, merge, split, PDF → images and text, and the PDF error cases.
import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { fixture } from '../helpers/fixtures.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { probeImage, probePdf } from '../helpers/probes.ts';
import { runJob } from '../helpers/run-job.ts';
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
    copyFileSync(name.startsWith('/') ? name : fixture(name), p);
    return { path: p, format };
  });
  const j = await runJob({ op, inputs: copies, to, options, outputDir: null }, dir);
  return { job: j, out: j.outputs[0]?.path ?? '', dir };
}

const ok = (j: Job) => assert.equal(j.status, 'done', JSON.stringify(j.error));
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= tol;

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

test('I-PDF-05 merge: page count is the sum, order follows the input, sizes are kept', async (t) => {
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
  assert.match(p.text(0), /page 1/);
  assert.ok(near(p.sizes[2]?.width ?? 0, 612));
  assert.match(basename(out), /-merged\.pdf$/);
});

test('I-PDF-06 merge keeps text selectable', async (t) => {
  const { out } = await job(
    t,
    'merge',
    [
      ['mixed.pdf', 'pdf'],
      ['text.pdf', 'pdf'],
    ],
    'pdf',
  );
  const p = await probePdf(out);
  assert.match(p.text(4), /Duckvert PDF fixture page 5/);
  assert.match(p.text(5), /Duckvert PDF fixture page 1/);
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

test('I-PDF-12 R-06 a 300-page PDF → images renders one page at a time within the memory budget', async (t) => {
  const before = process.memoryUsage().rss;
  let peak = before;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 20);
  const { job: j } = await job(t, 'convert', [['long.pdf', 'pdf']], 'jpg', { dpi: 72 });
  clearInterval(timer);
  ok(j);
  assert.equal(j.outputs.length, 300);
  t.diagnostic(`R-06 peak rss growth ${((peak - before) / 1048576).toFixed(0)} MB`);
  assert.ok(peak - before < 1.5 * 1024 ** 3);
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
  assert.ok(await sharp(fixture('exif-rotated.jpg')).metadata());
});
