// ffmpeg bridges for image formats sharp cannot read or write here: HEIC, BMP and old ICO
// entries are decoded to PNG, and BMP is encoded from PNG. Intermediates live in staging and
// are deleted as soon as they have been read.
import { randomBytes } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunContext } from '../types.ts';
import { runEngine } from './engine.ts';
import { ffmpegInputFor } from './ffmpeg-args.ts';

function tempName(stagingDir: string, ext: string): string {
  return join(stagingDir, `.bridge-${randomBytes(6).toString('hex')}.${ext}`);
}

/** Decode the main image (or stream `streamIndex`) of `input` into PNG bytes. */
export async function decodeToPng(
  input: string,
  format: string,
  stagingDir: string,
  ctx: RunContext,
  opts: { streamIndex?: number } = {},
): Promise<Buffer> {
  const out = tempName(stagingDir, 'png');
  // Phone HEIC photos are a grid of 512 px tiles held as a stream group. Only ffmpeg's own
  // stream selection joins the tiles (it inserts the grid filter) and applies the rotation;
  // `-map 0:v:0` would return the first tile alone.
  const map =
    opts.streamIndex !== undefined
      ? ['-map', `0:${opts.streamIndex}`]
      : format === 'heic'
        ? ['-an', '-sn', '-dn']
        : ['-map', '0:v:0'];
  try {
    await runEngine(
      ctx,
      ctx.engines.ffmpeg,
      [
        ...ffmpegInputFor(input, format),
        ...map,
        '-frames:v',
        '1',
        '-c:v',
        'png',
        '-f',
        'image2',
        out,
      ],
      { errorCode: 'input-corrupt' },
    );
    return await readFile(out);
  } finally {
    await rm(out, { force: true });
  }
}

/** Encode PNG bytes to a 24-bit BMP file at `outPath`. */
export async function encodeBmp(
  png: Buffer,
  outPath: string,
  stagingDir: string,
  ctx: RunContext,
): Promise<void> {
  const src = tempName(stagingDir, 'png');
  await writeFile(src, png);
  try {
    await runEngine(ctx, ctx.engines.ffmpeg, [
      ...ffmpegInputFor(src, 'png'),
      '-frames:v',
      '1',
      '-c:v',
      'bmp',
      '-pix_fmt',
      'bgr24',
      '-f',
      'image2',
      outPath,
    ]);
  } finally {
    await rm(src, { force: true });
  }
}
