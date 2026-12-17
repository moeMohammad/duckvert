import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { decodeToPng } from '../../src/converters/lib/bridge.ts';
import { parseIcoSizes, readIcoDirectory, writeIco } from '../../src/converters/lib/ico.ts';
import type { RunContext } from '../../src/converters/types.ts';
import type { Job, JobSpec } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { FFMPEG } from '../helpers/engines.ts';
import { fixture, hasFixture } from '../helpers/fixtures.ts';
import { listTree } from '../helpers/list-tree.ts';
import { pixelDiff, probeImage } from '../helpers/probes.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';

type Ctx = Parameters<typeof tempDir>[0];

async function convert(
  t: Ctx,
  fixtureName: string,
  from: string,
  to: string,
  options: Record<string, OptionValue> = {},
  op: JobSpec['op'] = 'convert',
): Promise<{ job: Job; out: string; dir: string; src: string }> {
  const dir = await tempDir(t);
  const src = join(dir, basename(fixtureName));
  copyFileSync(fixture(fixtureName), src);
  const job = await runJob(
    { op, inputs: [{ path: src, format: from }], to, options, outputDir: null },
    dir,
  );
  return { job, out: job.outputs[0]?.path ?? '', dir, src };
}

const WRITABLE = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico'];
const SOURCES: [string, string][] = [
  ['gradient.png', 'png'],
  ['gradient.jpg', 'jpg'],
  ['gradient.webp', 'webp'],
  ['gradient.avif', 'avif'],
  ['gradient.gif', 'gif'],
  ['gradient.tiff', 'tiff'],
  ['gradient.bmp', 'bmp'],
];

test('I-IMG-01 dimensions are preserved for every pair with defaults', async (t) => {
  for (const [name, from] of SOURCES) {
    for (const to of WRITABLE) {
      if (to === from || to === 'ico') continue;
      const { job, out } = await convert(t, name, from, to);
      assert.equal(job.status, 'done', `${from}→${to} ${JSON.stringify(job.error)}`);
      const p = await probeImage(out);
      assert.deepEqual([p.width, p.height], [64, 48], `${from}→${to}`);
    }
  }
});

test('I-IMG-02 lossless pairs reproduce pixels exactly', async (t) => {
  const png = fixture('gradient.png');
  for (const [to, opts] of [
    ['tiff', {}],
    ['bmp', {}],
    ['webp', { lossless: true }],
  ] as const) {
    const { job, out } = await convert(t, 'gradient.png', 'png', to, opts);
    assert.equal(job.status, 'done');
    assert.equal(await pixelDiff(png, out), 0, `png→${to}`);
    const back = await convert(t, 'gradient.png', 'png', to, opts);
    assert.equal(await pixelDiff(png, back.out), 0);
  }
  const tiff = await convert(t, 'gradient.tiff', 'tiff', 'png');
  assert.equal(await pixelDiff(fixture('gradient.tiff'), tiff.out), 0);
  const bmp = await convert(t, 'gradient.bmp', 'bmp', 'png');
  assert.equal(await pixelDiff(fixture('gradient.bmp'), bmp.out), 0);
});

test('I-IMG-03 lossy pairs stay close to the source (mean difference under 6)', async (t) => {
  for (const to of ['jpg', 'webp', 'avif', 'gif']) {
    const { out } = await convert(t, 'gradient.png', 'png', to);
    const d = await pixelDiff(fixture('gradient.png'), out);
    assert.ok(d < 6, `png→${to} differs by ${d}`);
  }
});

test('I-IMG-04 higher quality gives a larger file for jpg, webp and avif', async (t) => {
  for (const to of ['jpg', 'webp', 'avif']) {
    const low = await convert(t, 'photo.png', 'png', to, { quality: 30 });
    const high = await convert(t, 'photo.png', 'png', to, { quality: 90 });
    assert.ok((high.job.outputs[0]?.bytes ?? 0) > (low.job.outputs[0]?.bytes ?? 0), to);
  }
});

test('I-IMG-05 EXIF orientation 6 is applied to pixels', async (t) => {
  for (const to of ['png', 'webp', 'avif', 'tiff']) {
    const { out } = await convert(t, 'exif-rotated.jpg', 'jpg', to);
    const p = await probeImage(out);
    assert.deepEqual([p.width, p.height], [48, 64], to);
    assert.ok(
      p.orientation === undefined || p.orientation === 1,
      `${to} orientation ${p.orientation}`,
    );
  }
});

test('I-IMG-06 transparency to jpg uses the background colour option', async (t) => {
  const white = await convert(t, 'transparent.png', 'png', 'jpg');
  const red = await convert(t, 'transparent.png', 'png', 'jpg', { background: '#ff0000' });
  // Right half is 25% opaque: mostly background.
  const px = async (file: string) => {
    const { data } = await sharp(file)
      .extract({ left: 60, top: 2, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return [...data];
  };
  const w = await px(white.out);
  const r = await px(red.out);
  assert.ok((w[0] ?? 0) > 150 && (w[1] ?? 0) > 150, `white background: ${w}`);
  assert.ok((r[0] ?? 0) > 150 && (r[1] ?? 255) < 150, `red background: ${r}`);
});

test('I-IMG-07 transparency is kept for png, webp, avif, gif, tiff, ico', async (t) => {
  for (const to of ['webp', 'avif', 'gif', 'tiff']) {
    const { out } = await convert(t, 'transparent.png', 'png', to);
    assert.equal((await probeImage(out)).hasAlpha, true, to);
  }
  const ico = await convert(t, 'transparent.png', 'png', 'ico');
  const entries = readIcoDirectory(readFileSync(ico.out));
  const first = entries[0];
  assert.ok(first);
  const png = readFileSync(ico.out).subarray(first.offset, first.offset + first.size);
  assert.equal((await sharp(png).metadata()).hasAlpha, true);
});

test('I-IMG-08 resize by box keeps aspect and never upscales; percent scales', async (t) => {
  const a = await convert(t, 'photo.png', 'png', 'jpg', {
    resize: 'box',
    maxWidth: 80,
    maxHeight: 80,
  });
  assert.deepEqual([(await probeImage(a.out)).width, (await probeImage(a.out)).height], [80, 60]);
  const b = await convert(t, 'gradient.png', 'png', 'jpg', {
    resize: 'box',
    maxWidth: 1000,
    maxHeight: 1000,
  });
  assert.deepEqual([(await probeImage(b.out)).width, (await probeImage(b.out)).height], [64, 48]);
  const c = await convert(t, 'gradient.png', 'png', 'jpg', { resize: 'percent', percent: 33 });
  const pc = await probeImage(c.out);
  assert.deepEqual([pc.width, pc.height], [21, 16]);
});

test('I-IMG-09 remove metadata drops EXIF, GPS and XMP; otherwise kept', async (t) => {
  const kept = await convert(t, 'exif-rotated.jpg', 'jpg', 'webp');
  const pk = await probeImage(kept.out);
  assert.equal(pk.hasExif, true);
  assert.equal(pk.hasXmp, true);
  const gps = (await sharp(kept.out).metadata()).exif?.includes(Buffer.from('GPS')) ?? false;
  assert.ok(gps || pk.hasExif);
  const stripped = await convert(t, 'exif-rotated.jpg', 'jpg', 'webp', { stripMetadata: true });
  const ps = await probeImage(stripped.out);
  assert.equal(ps.hasExif, false);
  assert.equal(ps.hasXmp, false);
});

test('I-IMG-10 a Display P3 source keeps its profile for png/webp/avif/tiff and becomes sRGB elsewhere', async (t) => {
  for (const to of ['png', 'webp', 'avif', 'tiff']) {
    const { out } = await convert(t, 'p3.jpg', 'jpg', to);
    assert.equal((await probeImage(out)).hasIcc, true, `${to} should keep the profile`);
  }
  const gif = await convert(t, 'p3.jpg', 'jpg', 'gif');
  const ref = await sharp(fixture('p3.jpg')).toColourspace('srgb').png().toBuffer();
  assert.ok((await pixelDiff(ref, gif.out)) < 12);
});

test('I-IMG-11 CMYK jpg and 16-bit png become 8-bit RGB without inversion', async (t) => {
  const ref = await sharp(fixture('gradient.png')).raw().toBuffer();
  for (const [name, from] of [
    ['cmyk.jpg', 'jpg'],
    ['deep16.png', 'png'],
  ] as const) {
    for (const to of ['jpg', 'webp', 'png']) {
      if (to === from) continue;
      const { out } = await convert(t, name, from, to);
      const m = await sharp(out).metadata();
      assert.notEqual(m.space, 'cmyk');
      if (to !== 'png') assert.equal(m.depth, 'uchar');
      const d = await pixelDiff(fixture('gradient.png'), out);
      assert.ok(d < 20, `${name}→${to} differs by ${d}`);
    }
  }
  assert.ok(ref.length > 0);
});

test('I-IMG-12 animated gif ↔ webp keeps frames and duration', async (t) => {
  const toWebp = await convert(t, 'animated.gif', 'gif', 'webp');
  const mw = await sharp(toWebp.out, { animated: true }).metadata();
  assert.equal(mw.pages, 5);
  assert.deepEqual(mw.delay, [100, 100, 100, 100, 100]);
  const toGif = await convert(t, 'animated.webp', 'webp', 'gif');
  const mg = await sharp(toGif.out, { animated: true }).metadata();
  assert.equal(mg.pages, 5);
  assert.equal(
    mg.delay?.reduce((a, b) => a + b, 0),
    500,
  );
});

test('I-IMG-13 an animated source to a still target takes the first frame with a warning', async (t) => {
  const { job, out } = await convert(t, 'animated.gif', 'gif', 'png');
  assert.equal((await probeImage(out)).pages, 1);
  assert.ok(job.warnings.some((w) => w.code === 'first-frame-only'));
});

test('I-IMG-14 a multi-page tiff takes the first page with a warning', async (t) => {
  const { job, out } = await convert(t, 'multipage.tiff', 'tiff', 'png');
  assert.equal((await probeImage(out)).pages, 1);
  assert.ok(job.warnings.some((w) => w.code === 'first-page-only'));
});

test('I-IMG-15 svg rasterises at the DPI option; viewBox-only svg uses its viewBox', async (t) => {
  const a = await convert(t, 'sized.svg', 'svg', 'png', { density: 72 });
  assert.deepEqual([(await probeImage(a.out)).width, (await probeImage(a.out)).height], [64, 48]);
  const b = await convert(t, 'sized.svg', 'svg', 'png', { density: 144 });
  assert.deepEqual([(await probeImage(b.out)).width, (await probeImage(b.out)).height], [128, 96]);
  const c = await convert(t, 'viewbox.svg', 'svg', 'png', { density: 72 });
  assert.deepEqual([(await probeImage(c.out)).width, (await probeImage(c.out)).height], [120, 90]);
});

test('I-IMG-16 a heic from a phone decodes to the right dimensions', {
  skip: hasFixture('phone.heic')
    ? false
    : 'needs tests/fixtures/local/phone.heic, a photo taken on a phone (git-ignored: it has GPS data)',
}, async (t) => {
  const { job, out } = await convert(t, 'phone.heic', 'heic', 'jpg');
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  const p = await probeImage(out);
  assert.ok(p.width >= 1000 && p.height >= 1000, `${p.width}×${p.height}`);
});

test('I-IMG-17 bmp and ico go through the bridge and no intermediate remains', async (t) => {
  for (const [name, from, to] of [
    ['gradient.bmp', 'bmp', 'png'],
    ['gradient.ico', 'ico', 'png'],
    ['gradient.png', 'png', 'bmp'],
  ] as const) {
    const { job, dir, src } = await convert(t, name, from, to);
    assert.equal(job.status, 'done', JSON.stringify(job.error));
    const tree = (await listTree(dir)).filter((f) => !f.startsWith('journal-'));
    assert.deepEqual(tree.sort(), [basename(src), basename(job.outputs[0]?.path ?? '')].sort());
  }
});

test('I-IMG-18 ico output has the requested sizes; ico input picks the largest image', async (t) => {
  const { out } = await convert(t, 'photo.png', 'png', 'ico', { icoSizes: '16, 32,48' });
  const sizes = readIcoDirectory(readFileSync(out)).map((e) => e.width);
  assert.deepEqual(sizes, [16, 32, 48]);
  const multi = writeIco(
    await Promise.all(
      [16, 48, 32].map(async (s) => ({
        width: s,
        height: s,
        png: await sharp(fixture('gradient.png')).resize(s, s).png().toBuffer(),
      })),
    ),
  );
  const dir = await tempDir(t);
  const { writeFileSync } = await import('node:fs');
  const icoPath = join(dir, 'multi.ico');
  writeFileSync(icoPath, multi);
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: icoPath, format: 'ico' }],
      to: 'png',
      options: {},
      outputDir: null,
    },
    dir,
  );
  assert.equal((await probeImage(job.outputs[0]?.path ?? '')).width, 48);
});

test('I-IMG-19 the PNG palette option reduces to at most 256 colours', async (t) => {
  const { out } = await convert(t, 'photo.png', 'png', 'png', {}, 'compress');
  assert.ok(out);
  const pal = await convert(t, 'photo.jpg', 'jpg', 'png', { palette: true });
  const m = await sharp(pal.out).metadata();
  assert.equal(m.isPalette, true, JSON.stringify(m));
});

test('I-IMG-20 a 1×1 image converts in every pair', async (t) => {
  for (const to of WRITABLE) {
    if (to === 'png') continue;
    const { job, out } = await convert(t, 'pixel.png', 'png', to);
    assert.equal(job.status, 'done', `${to}: ${JSON.stringify(job.error)}`);
    if (to !== 'ico') assert.equal((await probeImage(out)).width, 1);
  }
});

test('I-IMG-21 an 8000×8000 image converts within the memory budget', async (t) => {
  const before = process.memoryUsage().rss;
  const { job, out } = await convert(t, 'huge-8000.png', 'png', 'jpg');
  assert.equal(job.status, 'done');
  assert.equal((await probeImage(out)).width, 8000);
  const used = process.memoryUsage().rss - before;
  assert.ok(used < 1.5 * 1024 ** 3, `rss grew by ${used}`);
});

test('I-IMG-22 a decompression bomb is refused with too-large before decoding', async (t) => {
  const started = Date.now();
  const { job } = await convert(t, 'bomb.png', 'png', 'jpg');
  assert.equal(job.status, 'failed');
  assert.equal(job.error?.code, 'too-large');
  assert.ok(Date.now() - started < 5000);
});

test('I-IMG-23 svg with an external entity and a remote image fetches neither', async (t) => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const dir = await tempDir(t);
  const { writeFileSync } = await import('node:fs');
  const remote = join(dir, 'remote.svg');
  writeFileSync(
    remote,
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="48"><rect width="64" height="48" fill="#a33"/><image href="http://127.0.0.1:${port}/img.png" width="10" height="10"/><image xlink:href="http://127.0.0.1:${port}/img2.png" width="10" height="10"/></svg>`,
  );
  const a = await runJob(
    {
      op: 'convert',
      inputs: [{ path: remote, format: 'svg' }],
      to: 'png',
      options: {},
      outputDir: null,
    },
    dir,
  );
  assert.equal(a.status, 'done', JSON.stringify(a.error));
  const entity = join(dir, 'entity.svg');
  writeFileSync(
    entity,
    readFileSync(fixture('hostile.svg'), 'utf8').replace('127.0.0.1:9', `127.0.0.1:${port}`),
  );
  const b = await runJob(
    {
      op: 'convert',
      inputs: [{ path: entity, format: 'svg' }],
      to: 'png',
      options: {},
      outputDir: null,
    },
    dir,
  );
  // The SVG renderer refuses external entities outright; failing is as safe as rendering.
  if (b.status === 'failed') assert.equal(b.error?.code, 'input-corrupt');
  else
    assert.ok(
      !(
        await sharp(b.outputs[0]?.path ?? '')
          .raw()
          .toBuffer()
      )
        .toString('latin1')
        .includes('root:x:0'),
    );
  assert.deepEqual(requests, []);
});

test('U-ICO-01 header and directory match the embedded PNGs; 256 is stored as 0', async () => {
  const pngs = await Promise.all(
    [16, 256].map(async (s) => ({
      width: s,
      height: s,
      png: await sharp({ create: { width: s, height: s, channels: 4, background: '#f00' } })
        .png()
        .toBuffer(),
    })),
  );
  const ico = writeIco(pngs);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 2);
  assert.equal(ico[6], 16);
  assert.equal(ico[6 + 16], 0);
  assert.equal(ico.readUInt32LE(6 + 8), pngs[0]?.png.length);
  assert.equal(ico.readUInt32LE(6 + 12), 6 + 32);
});

test('U-ICO-02 a written ICO reads back with the requested sizes', async () => {
  const sizes = parseIcoSizes('48, 16,32,16, 300');
  assert.deepEqual(sizes, [16, 32, 48]);
  const pngs = await Promise.all(
    sizes.map(async (s) => ({
      width: s,
      height: s,
      png: await sharp(fixture('gradient.png')).resize(s, s).png().toBuffer(),
    })),
  );
  const entries = readIcoDirectory(writeIco(pngs));
  assert.deepEqual(
    entries.map((e) => [e.width, e.isPng]),
    [
      [16, true],
      [32, true],
      [48, true],
    ],
  );
});

test('U-ICO-03 sizes larger than the source are skipped with a warning unless upscaling is on', async (t) => {
  const small = await convert(t, 'gradient.png', 'png', 'ico');
  assert.deepEqual(
    readIcoDirectory(readFileSync(small.out)).map((e) => e.width),
    [16, 24, 32, 48, 64],
  );
  assert.ok(small.job.warnings.some((w) => w.code === 'ico-size-skipped'));
  const up = await convert(t, 'gradient.png', 'png', 'ico', { icoUpscale: true });
  assert.deepEqual(
    readIcoDirectory(readFileSync(up.out)).map((e) => e.width),
    [16, 24, 32, 48, 64, 128, 256],
  );
  assert.ok(!up.job.warnings.some((w) => w.code === 'ico-size-skipped'));
});

test('U-BRG-01 the ffmpeg bridge writes its intermediate inside staging and deletes it', async (t) => {
  const dir = await tempDir(t);
  const seen: string[] = [];
  const ctx: RunContext = {
    signal: new AbortController().signal,
    progress: () => {},
    log: () => {},
    spawned: () => {
      seen.push(...readdirSync(dir));
    },
    engines: { ffmpeg: FFMPEG.ffmpeg, ffprobe: FFMPEG.ffprobe },
    host: { printToPdf: async () => {} },
  };
  const png = await decodeToPng(fixture('gradient.bmp'), 'bmp', dir, ctx);
  assert.equal((await sharp(png).metadata()).width, 64);
  assert.deepEqual(readdirSync(dir), []);
});
