// I-MRK: the markup converter through the queue, printing with the real print window (a helper
// Electron, tests/helpers/print-host.ts) and converting to DOCX with real LibreOffice.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { openZip } from '../../src/converters/lib/zip.ts';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { fixture } from '../helpers/fixtures.ts';
import { httpFixtureServer } from '../helpers/http-server.ts';
import { NO_LIBREOFFICE, testSoffice } from '../helpers/libreoffice.ts';
import { probePdf } from '../helpers/probes.ts';
import { jobHarness, runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];

function spec(src: string, to: string, options: Record<string, OptionValue> = {}): JobSpec {
  const from = src.endsWith('.md') ? 'md' : 'html';
  return { op: 'convert', inputs: [{ path: src, format: from }], to, options, outputDir: null };
}

const done = (job: Job): string => {
  assert.equal(job.status, 'done', `${job.error?.code} ${job.error?.message}`);
  const out = job.outputs[0]?.path;
  assert.ok(out);
  return out;
};

/** The markup fixtures, copied with their image into a fresh folder. */
async function docFolder(t: Ctx): Promise<string> {
  const dir = await tempDir(t);
  for (const f of ['doc.md', 'page.html', 'pic.png', 'intl.md'])
    copyFileSync(fixture(`markup/${f}`), join(dir, f));
  return dir;
}

async function convert(t: Ctx, src: string, to: string, options = {}) {
  return done(await runJob(spec(src, to, options), await tempDir(t)));
}

/** First page as RGBA at 1 px per point. */
async function render(pdf: string) {
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(new Uint8Array(readFileSync(pdf)));
  try {
    const page = doc.getPage(0);
    const s = page.getOriginalSize();
    const r = await page.render({
      width: Math.round(s.originalWidth),
      height: Math.round(s.originalHeight),
      render: 'bitmap',
      colorSpace: 'RGBA',
    });
    page.close();
    return { data: r.data, width: r.width, height: r.height };
  } finally {
    doc.destroy();
    lib.destroy();
  }
}

function leftmostInk(img: { data: Uint8Array; width: number; height: number }): number {
  for (let x = 0; x < img.width; x++)
    for (let y = 0; y < img.height; y++) {
      const i = (y * img.width + x) * 4;
      if ((img.data[i] ?? 255) < 128 && (img.data[i + 3] ?? 0) > 128) return x;
    }
  return img.width;
}

function countColour(
  img: { data: Uint8Array; width: number; height: number },
  [r, g, b]: [number, number, number],
): number {
  let n = 0;
  for (let i = 0; i < img.data.length; i += 4)
    if (
      Math.abs((img.data[i] ?? 0) - r) < 6 &&
      Math.abs((img.data[i + 1] ?? 0) - g) < 6 &&
      Math.abs((img.data[i + 2] ?? 0) - b) < 6
    )
      n++;
  return n;
}

/** .box { background: #fde } in page.html fills a paragraph-wide band, thousands of pixels;
 * the gradient image has only a few pixels near that colour. */
const hasPink = (img: Parameters<typeof countColour>[0]) =>
  countColour(img, [0xff, 0xdd, 0xee]) > 2000;

test('I-MRK-01 md → html contains the heading, table, task list and code block', async (t) => {
  const dir = await docFolder(t);
  const html = readFileSync(await convert(t, join(dir, 'doc.md'), 'html'), 'utf8');
  assert.match(html, /<h1>Duck report<\/h1>/);
  assert.match(html, /<table>[\s\S]*<td>Mallard<\/td>[\s\S]*<td style="text-align:right">12<\/td>/);
  assert.match(html, /<input type="checkbox" disabled> count the ducks/);
  assert.match(html, /<input type="checkbox" disabled checked> feed the ducks/);
  assert.match(html, /<pre><code class="language-js">const quack/);
  assert.match(html, /<img src="pic.png" alt="A gradient">/);
});

test('I-MRK-02 raw <script> in Markdown never runs: escaped in html, inert in pdf', async (t) => {
  const dir = await docFolder(t);
  const html = readFileSync(await convert(t, join(dir, 'doc.md'), 'html'), 'utf8');
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&lt;script&gt;/);
  const pdf = await probePdf(await convert(t, join(dir, 'doc.md'), 'pdf'));
  // Had the script run, it would have replaced the whole page with its marker.
  assert.match(pdf.allText(), /Duck report/);
  assert.match(pdf.allText(), /The end\./);
});

test('I-MRK-03 md → pdf: pages, text and the relative image embedded', async (t) => {
  const dir = await docFolder(t);
  const pdf = await probePdf(await convert(t, join(dir, 'doc.md'), 'pdf'));
  assert.ok(pdf.pages >= 1);
  assert.match(pdf.allText(), /Mallard/);
  assert.match(pdf.allText(), /feed the ducks/);
  let images = 0;
  for (let p = 0; p < pdf.pages; p++) images += pdf.imageCount(p);
  assert.ok(images >= 1, 'pic.png next to the Markdown file is in the PDF');
});

test('I-MRK-04 hostile html → pdf: no request leaves, the script does not run, outside files stay out', async (t) => {
  const server = await httpFixtureServer();
  t.after(() => server.close());
  const root = await tempDir(t);
  const dir = join(root, 'site');
  const outside = join(root, 'outside');
  mkdirSync(dir);
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.html'), '<p>OUTSIDE-SECRET</p>');
  const green = await sharp({
    create: { width: 120, height: 120, channels: 3, background: { r: 0, g: 255, b: 0 } },
  })
    .png()
    .toBuffer();
  writeFileSync(join(outside, 'secret.png'), green);
  server.file('/x.png', green);
  const src = join(dir, 'hostile.html');
  writeFileSync(
    src,
    [
      '<html><head>',
      `<link rel="stylesheet" href="${server.url('/style.css')}">`,
      `<meta http-equiv="refresh" content="0;url=${server.url('/refresh')}">`,
      `<style>@import "${server.url('/import.css')}"; body { background: url(${server.url('/bg.png')}) }</style>`,
      '</head><body>',
      '<p>Visible text</p>',
      '<script>document.body.innerHTML = "SCRIPT-MARKER"; fetch("http://127.0.0.1:1/");</script>',
      `<img src="${server.url('/x.png')}">`,
      `<iframe src="${pathToFileURL(join(outside, 'secret.html')).href}"></iframe>`,
      `<img src="${pathToFileURL(join(outside, 'secret.png')).href}">`,
      `<object data="${server.url('/object')}"></object>`,
      `<video src="${server.url('/v.mp4')}"></video>`,
      '</body></html>',
    ].join('\n'),
  );
  const pdfPath = await convert(t, src, 'pdf');
  const pdf = await probePdf(pdfPath);
  assert.deepEqual(
    server.requests.map((r) => r.url),
    [],
  );
  assert.match(pdf.allText(), /Visible text/);
  assert.doesNotMatch(pdf.allText(), /SCRIPT-MARKER|OUTSIDE-SECRET/);
  // Both images are solid green; a broken-image icon is all Chromium may draw instead.
  assert.equal(countColour(await render(pdfPath), [0, 255, 0]), 0, 'an image loaded');
});

test('I-MRK-05 page size, margins, landscape and backgrounds change the output', async (t) => {
  const dir = await docFolder(t);
  const page = join(dir, 'page.html');
  const size = async (o: Record<string, OptionValue>) =>
    (await probePdf(await convert(t, page, 'pdf', o))).sizes[0];
  const near = (a: number | undefined, b: number) =>
    assert.ok(Math.abs((a ?? 0) - b) < 2, `${a} ≉ ${b}`);
  const a4 = await size({});
  near(a4?.width, 595);
  near(a4?.height, 842);
  const letter = await size({ pageSize: 'Letter' });
  near(letter?.width, 612);
  near(letter?.height, 792);
  const land = await size({ landscape: true });
  near(land?.width, 842);
  near(land?.height, 595);
  const none = leftmostInk(await render(await convert(t, page, 'pdf', { margins: 'none' })));
  const wide = leftmostInk(await render(await convert(t, page, 'pdf', { margins: 'wide' })));
  // 30 mm is 85 pt; the page's own body margin is the same in both.
  assert.ok(wide - none > 70, `ink starts at ${none} pt with no margin and ${wide} pt with wide`);
  assert.equal(hasPink(await render(await convert(t, page, 'pdf', {}))), true);
  assert.equal(
    hasPink(await render(await convert(t, page, 'pdf', { printBackground: false }))),
    false,
  );
});

async function docxText(path: string): Promise<string> {
  const zip = await openZip(path);
  try {
    assert.ok(zip.has('word/document.xml'));
    return (await zip.read('word/document.xml')).toString('utf8');
  } finally {
    await zip.close();
  }
}

test('I-MRK-06 md → docx and html → docx contain the text (LibreOffice)', async (t) => {
  if (!testSoffice()) {
    t.skip(NO_LIBREOFFICE);
    return;
  }
  const dir = await docFolder(t);
  const md = await docxText(await convert(t, join(dir, 'doc.md'), 'docx'));
  assert.match(md, /Duck report/);
  assert.match(md, /Mallard/);
  const html = await docxText(await convert(t, join(dir, 'page.html'), 'docx'));
  assert.match(html, /Page heading/);
  assert.match(html, /A paragraph in a box/);
});

test('I-MRK-10 pictures are inside the docx; nothing in it points at the source folder', async (t) => {
  if (!testSoffice()) {
    t.skip(NO_LIBREOFFICE);
    return;
  }
  const root = await tempDir(t);
  const dir = join(root, "Bob's & co");
  mkdirSync(join(dir, 'img'), { recursive: true });
  copyFileSync(fixture('markup/pic.png'), join(dir, 'img', 'duck 1.png'));
  copyFileSync(fixture('markup/pic.png'), join(root, 'outside.png'));
  const md = join(dir, 'notes.md');
  writeFileSync(md, '![a](<img/duck 1.png>)\n\n![b](../outside.png)\n\n![c](missing.png)\n');
  const page = join(dir, 'page.html');
  writeFileSync(
    page,
    `<img alt="a > b" src='img/duck&#32;1.png'><img src="../outside.png"><img src=missing.png>`,
  );
  for (const src of [md, page]) {
    const job = await runJob(spec(src, 'docx'), await tempDir(t));
    const zip = await openZip(done(job));
    try {
      const names = zip.entries.map((e) => e.name);
      assert.equal(names.filter((n) => n.startsWith('word/media/')).length, 1, names.join());
      const rels = (await zip.read('word/_rels/document.xml.rels')).toString();
      assert.doesNotMatch(rels, /file:|outside|missing/);
    } finally {
      await zip.close();
    }
    assert.match(job.warnings.find((w) => w.code === 'images-left-out')?.message ?? '', /^2 pic/);
  }
});

test('I-MRK-07 a 200-page document prints within the time limit', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'long.md');
  const para = 'Ducks paddle along the river while the long document keeps going. '.repeat(6);
  const parts: string[] = [];
  for (let i = 1; i <= 240; i++)
    parts.push(`## Section ${i}\n\n${para}\n\n${para}\n\n${para}\n\n${para}\n\n${para}\n`);
  writeFileSync(src, parts.join('\n'));
  const started = Date.now();
  const pdf = await probePdf(await convert(t, src, 'pdf'));
  const took = Date.now() - started;
  assert.ok(pdf.pages >= 200, `${pdf.pages} pages`);
  assert.ok(took < 120_000, `${took} ms`);
  assert.match(pdf.text(pdf.pages - 1), /Section 240|Ducks paddle/);
});

test('I-MRK-08 two print jobs at once both succeed', async (t) => {
  const dir = await docFolder(t);
  const h = jobHarness(await tempDir(t));
  const r = await h.queue.enqueue([
    spec(join(dir, 'doc.md'), 'pdf'),
    spec(join(dir, 'page.html'), 'pdf'),
  ]);
  assert.equal(r.rejected.length, 0);
  const jobs = await h.waitFor(r.ids);
  for (const j of jobs) {
    const pdf = await probePdf(done(j));
    assert.ok(pdf.pages >= 1, basename(j.spec.inputs[0]?.path ?? ''));
  }
  assert.match((await probePdf(done(jobs[0] as Job))).allText(), /Duck report/);
  assert.match((await probePdf(done(jobs[1] as Job))).allText(), /Page heading/);
});

test('I-MRK-09 Arabic, Chinese and emoji appear in the PDF text layer', async (t) => {
  const dir = await docFolder(t);
  const text = (await probePdf(await convert(t, join(dir, 'intl.md'), 'pdf'))).allText();
  assert.match(text, /你好，鸭子/);
  assert.match(text, /🦆/u);
  // Extracted Arabic can come out in presentation forms; compare after NFKC.
  assert.match(text.normalize('NFKC'), /مرحبا|ابحرم/);
});
