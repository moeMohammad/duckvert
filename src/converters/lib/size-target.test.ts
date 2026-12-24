import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { REPO_ROOT } from '../../../tests/helpers/paths.ts';
import { tempDir } from '../../../tests/helpers/temp.ts';
import { imageRunner } from '../image/run.ts';
import type { RunContext } from '../types.ts';
import {
  AUDIO_KBPS,
  FLAC_LEVEL,
  GIF_LEVELS,
  IMAGE_QUALITY,
  LEVEL_IDS,
  PDF_LEVELS,
  PNG_LEVELS,
  VIDEO_LEVELS,
} from './compress-levels.ts';
import { requireDuration } from './media-run.ts';
import {
  audioKbpsFor,
  correctedKbps,
  encodeToSize,
  fitLadder,
  fitLossy,
  percentTarget,
  pickHeight,
  searchQuality,
  videoBudget,
} from './size-target.ts';

/** Size grows with quality, like a real encoder: 100 bytes per quality step, scaled by area. */
const fake =
  (log: number[] = []) =>
  async (q: number, scale = 1) => {
    log.push(q);
    return Buffer.alloc(Math.round(q * 100 * scale * scale));
  };

test('U-SIZ-01 image quality search returns the highest quality whose size is ≤ target', async () => {
  const r = await searchQuality((q) => fake()(q), 5_050);
  assert.equal(r.best?.quality, 50);
  assert.ok((r.best?.buffer.length ?? Infinity) <= 5_050);
});

test('U-SIZ-02 the search uses at most 8 encodes (95 first, then 7 probes)', async () => {
  for (const target of [2_000, 2_150, 5_050, 7_777, 9_400, 9_450]) {
    const log: number[] = [];
    await searchQuality((q) => fake(log)(q), target);
    assert.ok(log.length <= 8, `${target}: ${log.length} encodes`);
    assert.equal(log[0], 95);
  }
});

/** An encoder with a real one's shape: sizes climb slowly, then steeply near quality 100. */
const curved = (exponent: number) => async (q: number) =>
  Buffer.alloc(Math.round(200_000 * (101 - q) ** -exponent));

test('U-SIZ-17 the search picks the quality an exhaustive search would, in fewer tries than bisection', async () => {
  let total = 0;
  let cases = 0;
  for (const exponent of [0.4, 0.6, 0.9]) {
    const encode = curved(exponent);
    const top = (await encode(95)).length;
    for (let percent = 2; percent < 100; percent += 7) {
      const target = Math.round((top * percent) / 100);
      let expected: number | undefined;
      for (let q = 20; q <= 95; q++) if ((await encode(q)).length <= target) expected = q;
      const r = await searchQuality(encode, target);
      assert.equal(r.best?.quality, expected, `exponent ${exponent}, ${percent}%`);
      assert.ok(r.encodes <= 8);
      total += r.encodes;
      cases++;
    }
  }
  // Bisection needs 7 to 8 for each of these.
  assert.ok(total / cases <= 5.5, `${(total / cases).toFixed(2)} encodes on average`);
});

test('U-SIZ-18 a limit even the lowest quality misses is recognised in at most 4 encodes', async () => {
  const r = await searchQuality(curved(0.6), 100);
  assert.equal(r.best, null);
  assert.equal(r.smallest.quality, 20);
  assert.ok(r.encodes <= 4, `${r.encodes} encodes`);
});

test('U-SIZ-03 a target above the best-quality result costs one encode and keeps quality 95', async () => {
  const log: number[] = [];
  const r = await searchQuality((q) => fake(log)(q), 1_000_000);
  assert.deepEqual(log, [95]);
  assert.equal(r.best?.quality, 95);
});

test('U-SIZ-04 below the lowest quality, dimensions shrink and the search repeats, at most 4 rounds', async () => {
  const scales: number[] = [];
  const r = await fitLossy(async (q, s) => {
    scales.push(s);
    return fake()(q, s);
  }, 1_000);
  assert.ok(r.fits);
  assert.ok(r.scale < 1);
  assert.ok(new Set(scales).size <= 5, 'the first round plus at most 4 scaled rounds');
});

test('U-SIZ-05 an unreachable target returns the smallest result, marked as not fitting', async () => {
  const r = await fitLossy(async () => Buffer.alloc(50_000), 100);
  assert.equal(r.fits, false);
  assert.equal(r.buffer.length, 50_000);
  const ladder = await fitLadder(
    [
      { label: 'a', encode: async () => Buffer.alloc(900) },
      { label: 'b', encode: async () => Buffer.alloc(700) },
    ],
    10,
  );
  assert.equal(ladder.fits, false);
  assert.equal(ladder.buffer.length, 700);
});

test('U-SIZ-06 a non-monotonic encoder still terminates and never returns an over-target best', async () => {
  const sizes = new Map<number, number>();
  let seed = 7;
  const rnd = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const r = await searchQuality(async (q) => {
    if (!sizes.has(q)) sizes.set(q, Math.round(1000 + rnd() * 9000));
    return Buffer.alloc(sizes.get(q) ?? 0);
  }, 5_000);
  assert.ok(r.encodes <= 8);
  if (r.best) assert.ok(r.best.buffer.length <= 5_000);
  const seenUnder = [...sizes.values()].some((b) => b <= 5_000);
  if (seenUnder) assert.ok(r.best, 'a fitting result was seen, so one is returned');
});

test('U-SIZ-07 the PNG ladder runs in the documented order and stops at the first fit', async () => {
  const tried: string[] = [];
  const step = (label: string, bytes: number) => ({
    label,
    encode: async () => {
      tried.push(label);
      return Buffer.alloc(bytes);
    },
  });
  const r = await fitLadder(
    [
      step('lossless', 900),
      step('palette 256', 600),
      step('palette 128', 400),
      step('palette 64', 300),
    ],
    450,
  );
  assert.deepEqual(tried, ['lossless', 'palette 256', 'palette 128']);
  assert.equal(r.step, 'palette 128');
  assert.ok(r.fits);
});

test('U-SIZ-08 video bitrate arithmetic, including the 3% overhead', () => {
  // 10 MB over 60 s: 10e6 × 8 / 60 / 1000 × 0.97 = 1293.33 kbps; audio 20% = 258.7 → 128.
  const b = videoBudget(10_000_000, 60, 192, true);
  assert.ok(Math.abs(b.totalKbps - 1293.333) < 0.01, String(b.totalKbps));
  assert.equal(b.audioKbps, 128);
  assert.ok(Math.abs(b.videoKbps - 1165.333) < 0.01);
  const silent = videoBudget(1_000_000, 8, 128, false);
  assert.ok(Math.abs(silent.videoKbps - 970) < 0.01);
  assert.equal(silent.audioKbps, 0);
});

test('U-SIZ-09 the audio share is capped at 20% and snapped down to the ladder', () => {
  // 2 MB over 60 s: total 258.67 kbps, 20% = 51.7 → 48.
  assert.equal(videoBudget(2_000_000, 60, 192, true).audioKbps, 48);
  // Chosen audio below the share wins, snapped down: 100 → 96.
  assert.equal(videoBudget(100_000_000, 60, 100, true).audioKbps, 96);
  // Tiny totals still get the floor of 48.
  assert.equal(videoBudget(10_000, 60, 192, true).audioKbps, 48);
});

test('U-SIZ-10 resolution ladder: height steps down until bits per pixel pass; never below 240', () => {
  // 1920×1080 at 30 fps: H.264 needs 0.04 bpp.
  assert.equal(pickHeight(3000, 1920, 1080, 30, 'h264'), 1080);
  assert.equal(pickHeight(1200, 1920, 1080, 30, 'h264'), 720);
  // 300 kbps: 480p gives 0.024 bpp, 360p 0.043.
  assert.equal(pickHeight(300, 1920, 1080, 30, 'h264'), 360);
  assert.equal(pickHeight(10, 1920, 1080, 30, 'h264'), 240);
  // HEVC and VP9 tolerate fewer bits (0.03).
  assert.equal(pickHeight(1000, 1920, 1080, 30, 'hevc'), 720);
  assert.equal(pickHeight(1000, 1920, 1080, 30, 'h264'), 480);
  // A source smaller than 240 is never scaled up.
  assert.equal(pickHeight(1, 320, 180, 30, 'h264'), 180);
});

test('U-SIZ-11 one correction pass with the documented factor; never a third', async () => {
  assert.ok(Math.abs(correctedKbps(1000, 1_000_000, 1_250_000) - 776) < 1e-9);
  const passes: number[] = [];
  const over = await encodeToSize(
    async (k) => {
      passes.push(k);
      return 2_000_000;
    },
    1000,
    1_000_000,
  );
  assert.equal(over.passes, 2);
  assert.equal(passes.length, 2);
  assert.equal(over.fits, false);
  assert.ok(Math.abs((passes[1] ?? 0) - 485) < 1e-9);
  const fine = await encodeToSize(async () => 900_000, 1000, 1_000_000);
  assert.equal(fine.passes, 1);
  assert.ok(fine.fits);
});

test('U-SIZ-12 audio bitrate snaps down to the codec ladder and respects the floors', () => {
  const ladder = [320, 256, 192, 160, 128, 96, 64, 48, 32];
  // 1 MB over 60 s: 1e6 × 8 / 60 / 1000 × 0.98 = 130.7 → 128.
  assert.equal(audioKbpsFor(1_000_000, 60, ladder, 32), 128);
  assert.equal(audioKbpsFor(10_000, 600, ladder, 32), 32);
  assert.equal(audioKbpsFor(10_000, 600, [...ladder, 24, 16], 16), 16);
  assert.equal(audioKbpsFor(100_000_000, 10, ladder, 32), 320);
});

test('U-SIZ-13 a percentage target converts to bytes from the input size', () => {
  assert.equal(percentTarget(1_000_000, 50), 500_000);
  assert.equal(percentTarget(999, 5), 49);
  assert.equal(percentTarget(10, 5), 1);
});

test('U-SIZ-14 zero or unknown duration refuses the size option with a clear error', () => {
  for (const duration of [0, null, Number.NaN]) {
    assert.throws(
      () => requireDuration({ duration } as Parameters<typeof requireDuration>[0]),
      (e: Error & { code?: string }) => /length of this file is unknown/.test(e.message),
    );
  }
  assert.throws(() => videoBudget(1000, 0, 128, true), RangeError);
  assert.throws(() => audioKbpsFor(1000, 0, [128], 32), RangeError);
});

test('U-SIZ-15 a Compress result not smaller than the input is skipped as already-optimal', async (t) => {
  const dir = await tempDir(t);
  const src = join(dir, 'tiny.jpg');
  writeFileSync(
    src,
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } })
      .jpeg({ quality: 20 })
      .toBuffer(),
  );
  const ctx: RunContext = {
    signal: new AbortController().signal,
    progress: () => {},
    log: () => {},
    spawned: () => {},
    engines: { ffmpeg: '', ffprobe: '' },
    host: { printToPdf: async () => {} },
  };
  const r = await imageRunner.run(
    {
      op: 'compress',
      inputs: [{ path: src, format: 'jpg' }],
      to: 'jpg',
      options: { mode: 'level', level: 'light' },
      stagingDir: dir,
      baseName: 'tiny',
    },
    ctx,
  );
  assert.equal(r.skipped, 'already-optimal');
  assert.deepEqual(r.outputs, []);
});

test('U-SIZ-16 the Compress levels in code match CONVERSIONS.md section 4 for every format', () => {
  const doc = readFileSync(join(REPO_ROOT, 'docs', 'CONVERSIONS.md'), 'utf8');
  const row = (first: string) => {
    const line = doc.split('\n').find((l) => l.startsWith(`| ${first} |`));
    assert.ok(line, first);
    return line
      .split('|')
      .slice(3, 6)
      .map((c) => c.trim());
  };
  const nums = (cell: string | undefined) => (cell?.match(/\d+/g) ?? []).map(Number);
  for (const f of ['jpg', 'webp', 'avif'] as const) {
    const cells = row(f);
    for (const [i, l] of LEVEL_IDS.entries())
      assert.equal(IMAGE_QUALITY[f][l], nums(cells[i]).at(-1), `${f} ${l}`);
  }
  const png = row('png');
  assert.match(png[0] ?? '', /lossless/);
  assert.equal(PNG_LEVELS.light.palette, false);
  assert.deepEqual(nums(png[1]), [PNG_LEVELS.balanced.colours]);
  assert.deepEqual(nums(png[2]), [PNG_LEVELS.strong.colours]);
  const gif = row('gif');
  assert.equal(GIF_LEVELS.light.fps, null);
  assert.equal(GIF_LEVELS.light.scale, 1);
  assert.deepEqual(nums(gif[0]), [GIF_LEVELS.light.colours]);
  for (const [i, l] of (['balanced', 'strong'] as const).entries())
    assert.deepEqual(nums(gif[i + 1]), [
      GIF_LEVELS[l].fps,
      GIF_LEVELS[l].scale * 100,
      GIF_LEVELS[l].colours,
    ]);
  const video = row('mp4, mkv, webm, mov');
  assert.match(video[0] ?? '', /High/);
  assert.equal(VIDEO_LEVELS.light.quality, 'high');
  assert.match(video[1] ?? '', /Balanced/);
  assert.equal(VIDEO_LEVELS.balanced.quality, 'balanced');
  assert.match(video[2] ?? '', /Small.*720p/);
  assert.deepEqual(VIDEO_LEVELS.strong, { quality: 'small', resolution: '720' });
  const audio = row('mp3, m4a, aac, ogg, opus');
  for (const [i, l] of LEVEL_IDS.entries())
    assert.equal(AUDIO_KBPS[l], nums(audio[i])[0], `audio ${l}`);
  assert.equal(nums(row('flac')[0])[0], FLAC_LEVEL);
  const pdf = row('pdf');
  for (const [i, l] of LEVEL_IDS.entries())
    assert.deepEqual(nums(pdf[i]), [PDF_LEVELS[l].dpi, PDF_LEVELS[l].quality], `pdf ${l}`);
});
