// I-CMP and I-SIZ: Compress and max file size through the queue with real engines.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import type { Job, JobSpec, Op } from '../../src/shared/jobs.ts';
import type { OptionValue } from '../../src/shared/options.ts';
import { FFMPEG } from '../helpers/engines.ts';
import { fixture } from '../helpers/fixtures.ts';
import { probeImage, probeMedia, probePdf } from '../helpers/probes.ts';
import { runJob } from '../helpers/run-job.ts';
import { tempDir } from '../helpers/temp.ts';
import { COMPRESS_FIXTURE } from './fixture-map.ts';

type Ctx = Parameters<typeof tempDir>[0];

const IMAGE = ['jpg', 'webp', 'avif', 'png'];
const VIDEO = ['mp4', 'mkv', 'webm', 'mov'];
const AUDIO = ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac'];

async function run(
  t: Ctx,
  op: Op,
  src: string,
  from: string,
  to: string,
  options: Record<string, OptionValue>,
): Promise<{ job: Job; dir: string; input: string }> {
  const dir = await tempDir(t);
  const input = join(dir, basename(src));
  copyFileSync(src, input);
  const spec: JobSpec = {
    op,
    inputs: [{ path: input, format: from }],
    to,
    options,
    outputDir: null,
  };
  return { job: await runJob(spec, await tempDir(t)), dir, input };
}

const compress = (t: Ctx, format: string, options: Record<string, OptionValue>, src?: string) =>
  run(t, 'compress', src ?? fixture(COMPRESS_FIXTURE[format] ?? ''), format, format, options);

function output(job: Job): string {
  assert.equal(job.status, 'done', `${job.error?.code} ${job.error?.message}`);
  assert.equal(job.skipped, undefined, 'skipped as already optimised');
  const out = job.outputs[0]?.path;
  assert.ok(out);
  return out;
}

/** The output opens in the engine that reads its format, and has the expected type. */
async function opens(path: string, format: string): Promise<void> {
  if (IMAGE.includes(format)) {
    const p = await probeImage(path);
    const expected = { jpg: 'jpeg', png: 'png', webp: 'webp', avif: 'heif' }[format];
    assert.equal(p.format, expected);
  } else if (format === 'pdf') assert.ok((await probePdf(path)).pages >= 1);
  else {
    const p = await probeMedia(path);
    assert.ok(p.duration > 0, `${path} has no duration`);
  }
}

const sizes: Record<string, Record<string, number>> = {};
for (const format of [...IMAGE, 'gif', ...VIDEO, ...AUDIO, 'pdf']) {
  test(`I-CMP-01/02/05 ${format}: each level is smaller, same format, opens; strong ≤ balanced ≤ light`, async (t) => {
    const src = fixture(COMPRESS_FIXTURE[format] ?? '');
    const inBytes = statSync(src).size;
    sizes[format] = {};
    for (const level of ['light', 'balanced', 'strong']) {
      const options: Record<string, OptionValue> =
        format === 'flac' ? {} : { mode: 'level', level };
      const { job } = await compress(t, format, options);
      const out = output(job);
      assert.equal(extname(out), `.${format}`);
      assert.match(basename(out), /-compressed\.\w+$/, 'I-CMP-05');
      const bytes = statSync(out).size;
      assert.ok(bytes < inBytes, `${format} ${level}: ${bytes} ≥ ${inBytes}`);
      await opens(out, format);
      (sizes[format] as Record<string, number>)[level] = bytes;
    }
    const s = sizes[format] as Record<string, number>;
    // FLAC has no levels: it is lossless, and always uses the strongest compression.
    assert.ok(
      (s.strong ?? 0) <= (s.balanced ?? 0) && (s.balanced ?? 0) <= (s.light ?? 0),
      JSON.stringify(s),
    );
  });
}

test('I-CMP-03 Compress strips image metadata by default and applies orientation first', async (t) => {
  const src = fixture('exif-rotated.jpg');
  const before = await probeImage(src);
  const { job } = await compress(t, 'jpg', { mode: 'level', level: 'light' }, src);
  const after = await probeImage(output(job));
  assert.equal(before.orientation, 6);
  assert.equal(after.hasExif, false);
  assert.ok(after.orientation === undefined || after.orientation === 1);
  // Orientation 6 means the stored pixels are turned; the output is upright.
  assert.equal(after.width, before.height);
  assert.equal(after.height, before.width);
});

test('I-CMP-04 already-small inputs report already-optimal and write nothing', async (t) => {
  // A JPEG already stored at quality 30 cannot get smaller at Light (quality 85).
  const lowQuality = join(await tempDir(t), 'low.jpg');
  writeFileSync(lowQuality, await sharp(fixture('photo.jpg')).jpeg({ quality: 30 }).toBuffer());
  for (const [format, src, level] of [
    ['jpg', lowQuality, 'light'],
    ['pdf', fixture('text.pdf'), 'light'],
    ['pdf', fixture('text.pdf'), 'balanced'],
    ['pdf', fixture('text.pdf'), 'strong'],
  ] as const) {
    const { job, dir, input } = await compress(t, format, { mode: 'level', level }, src);
    assert.equal(job.status, 'done');
    assert.equal(
      job.skipped,
      'already-optimal',
      `${format} ${level}: ${JSON.stringify(job.outputs)}`,
    );
    assert.deepEqual(job.outputs, []);
    assert.deepEqual(readdirSync(dir), [basename(input)]);
  }
});

test('I-CMP-07 a 24-bit FLAC stays bit for bit the same', async (t) => {
  const src = join(await tempDir(t), 'big.flac');
  const ff = (args: string[]) => {
    const r = spawnSync(FFMPEG.ffmpeg, ['-v', 'error', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const noise = ['-f', 'lavfi', '-i', 'anoisesrc=d=1:a=0.3', '-sample_fmt', 's32'];
  ff([...noise, '-c:a', 'flac', '-compression_level', '0', src]);
  const pcm = (path: string) => ff(['-i', path, '-c:a', 'pcm_s24le', '-f', 'md5', '-']);
  const { job } = await compress(t, 'flac', {}, src);
  assert.equal(pcm(output(job)), pcm(src));
});

test('I-SIZ-12 H.265 with a size limit works in a folder with an apostrophe and a colon', async (t) => {
  const dir = join(await tempDir(t), process.platform === 'win32' ? "Bob's" : "Bob's: 1");
  mkdirSync(dir);
  const input = join(dir, 'clip.mp4');
  copyFileSync(fixture('clip.mp4'), input);
  const maxBytes = 60_000;
  const job = await runJob(
    {
      op: 'convert',
      inputs: [{ path: input, format: 'mp4' }],
      to: 'mkv',
      options: { codec: 'hevc', maxBytes },
      outputDir: null,
    },
    await tempDir(t),
  );
  const out = output(job);
  assert.ok(statSync(out).size <= maxBytes);
  assert.equal(probeMedia(out).streams.find((s) => s.type === 'video')?.codec, 'hevc');
});

test('I-CMP-06 wav, aiff, bmp and tiff are not offered in Compress', async (t) => {
  for (const [format, name] of [
    ['wav', 'tone.wav'],
    ['aiff', 'tone.aiff'],
    ['bmp', 'gradient.bmp'],
    ['tiff', 'gradient.tiff'],
  ] as const) {
    await assert.rejects(compress(t, format, {}, fixture(name)), /unsupported-route/, format);
  }
});

// ---------- max file size ----------

for (const format of IMAGE) {
  test(`I-SIZ-01 image ${format}, target 50%: fits (and jpg, webp, avif use at least 70% of it)`, async (t) => {
    const src = fixture(COMPRESS_FIXTURE[format] ?? '');
    const target = Math.floor(statSync(src).size / 2);
    const { job } = await compress(t, format, { mode: 'size', maxBytes: target });
    const bytes = statSync(output(job)).size;
    assert.ok(bytes <= target, `${bytes} > ${target}`);
    // PNG has no quality to search: its ladder stops at the first step that fits.
    if (format !== 'png') assert.ok(bytes >= target * 0.7, `${bytes} < 70% of ${target}`);
    assert.deepEqual(job.warnings, []);
  });
}

test('I-SIZ-02 image, a tiny target forces a resize: fits, aspect ratio kept', async (t) => {
  const src = fixture('photo.jpg');
  const before = await probeImage(src);
  const { job } = await compress(t, 'jpg', { mode: 'size', maxBytes: 3000 });
  const out = output(job);
  const after = await probeImage(out);
  assert.ok(statSync(out).size <= 3000);
  assert.ok(after.width < before.width);
  assert.ok(Math.abs(after.width / after.height - before.width / before.height) < 0.05);
});

test('I-SIZ-03 image, impossible target (100 bytes): target-size-missed, output still opens', async (t) => {
  // JPEG's own headers are larger than 100 bytes (WebP can get under it at 8 px).
  const { job } = await compress(t, 'jpg', { mode: 'size', maxBytes: 100 });
  const out = output(job);
  assert.ok(job.warnings.some((w) => w.code === 'target-size-missed'));
  await opens(out, 'jpg');
});

test('I-SIZ-04 video, target 50%: fits, duration unchanged, plays', async (t) => {
  const src = fixture('hq.mp4');
  const target = Math.floor(statSync(src).size / 2);
  const { job } = await compress(t, 'mp4', { mode: 'size', maxBytes: target });
  const out = output(job);
  assert.ok(statSync(out).size <= target, `${statSync(out).size} > ${target}`);
  const [a, b] = [await probeMedia(src), await probeMedia(out)];
  assert.ok(Math.abs(a.duration - b.duration) < 0.15, `${a.duration} → ${b.duration}`);
});

test('I-SIZ-05 video, a target forcing a resolution drop: fits, height stepped down', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'tall.mp4');
  const r = spawnSync(FFMPEG.ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x480:rate=30:duration=2',
    '-c:v',
    'libx264',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    '-y',
    src,
  ]);
  assert.equal(r.status, 0, String(r.stderr));
  // 60 KB over 2 s: about 230 kbps, too little for 480p H.264 at 30 fps.
  const target = 60_000;
  const { job } = await compress(t, 'mp4', { mode: 'size', maxBytes: target }, src);
  const out = output(job);
  assert.ok(statSync(out).size <= target, `${statSync(out).size}`);
  const v = (await probeMedia(out)).streams.find((s) => s.type === 'video');
  assert.ok((v?.height ?? 480) < 480, `height ${v?.height}`);
});

test('I-SIZ-06 video, impossible target: warning, playable file', async (t) => {
  const { job } = await compress(t, 'mp4', { mode: 'size', maxBytes: 2000 });
  const out = output(job);
  assert.ok(job.warnings.some((w) => w.code === 'target-size-missed'));
  assert.ok((await probeMedia(out)).duration > 1);
});

for (const format of ['mp3', 'm4a', 'ogg', 'opus']) {
  test(`I-SIZ-07 audio ${format}, target 50%: fits, duration unchanged`, async (t) => {
    const src = fixture(COMPRESS_FIXTURE[format] ?? '');
    const target = Math.floor(statSync(src).size / 2);
    const { job } = await compress(t, format, { mode: 'size', maxBytes: target });
    const out = output(job);
    assert.ok(statSync(out).size <= target, `${statSync(out).size} > ${target}`);
    const [a, b] = [await probeMedia(src), await probeMedia(out)];
    assert.ok(Math.abs(a.duration - b.duration) < 0.2, `${a.duration} → ${b.duration}`);
  });
}

test('I-SIZ-08 PDF, target 50%: fits on the image-heavy file; the text-only file gets a warning', async (t) => {
  const heavy = fixture('images.pdf');
  const target = Math.floor(statSync(heavy).size / 2);
  const { job } = await compress(t, 'pdf', { mode: 'size', maxBytes: target }, heavy);
  assert.ok(statSync(output(job)).size <= target);
  const text = fixture('text.pdf');
  const small = await compress(
    t,
    'pdf',
    { mode: 'size', maxBytes: Math.floor(statSync(text).size / 2) },
    text,
  );
  assert.equal(small.job.status, 'done');
  // Nothing smaller than the input exists, so nothing is written; the job says so.
  assert.ok(
    small.job.skipped === 'already-optimal' ||
      small.job.warnings.some((w) => w.code === 'target-size-missed'),
  );
});

test('I-SIZ-09 a size target combined with a manual quality option: the size target wins', async (t) => {
  const src = fixture('photo.png');
  const target = 8000;
  const { job } = await run(t, 'convert', src, 'png', 'jpg', { quality: 100, maxBytes: target });
  const out = output(job);
  assert.ok(statSync(out).size <= target, `${statSync(out).size}`);
});

test('I-SIZ-10 a percentage target in Compress behaves like the equivalent byte target', async (t) => {
  for (const format of ['jpg', 'mp3']) {
    const src = fixture(COMPRESS_FIXTURE[format] ?? '');
    const bytes = Math.floor((statSync(src).size * 40) / 100);
    const byPercent = await compress(t, format, { mode: 'percent', percent: 40 });
    const bySize = await compress(t, format, { mode: 'size', maxBytes: bytes });
    assert.equal(statSync(output(byPercent.job)).size, statSync(output(bySize.job)).size, format);
  }
});

test('I-SIZ-11 GIF, target 50%: fits and still animates', async (t) => {
  const src = fixture(COMPRESS_FIXTURE.gif ?? '');
  const target = Math.floor(statSync(src).size / 2);
  const { job } = await compress(t, 'gif', { mode: 'size', maxBytes: target });
  const out = output(job);
  assert.ok(statSync(out).size <= target, `${statSync(out).size} > ${target}`);
  assert.ok((await probeImage(out)).pages > 1, 'still animated');
});
