// Raster image conversion with sharp; HEIC, BMP and ICO go through the ffmpeg bridge.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { ConvertError, type Warning } from '../../shared/jobs.ts';
import type { OptionValue } from '../../shared/options.ts';
import { decodeToPng, encodeBmp } from '../lib/bridge.ts';
import { IMAGE_QUALITY, levelOf, PNG_LEVELS } from '../lib/compress-levels.ts';
import { largestEntry, parseIcoSizes, readIcoDirectory, writeIco } from '../lib/ico.ts';
import { fitLadder, fitLossy, formatBytes, percentTarget } from '../lib/size-target.ts';
import type { ConverterRunner, RunContext, RunRequest, RunResult } from '../types.ts';
import { DEFAULT_ICO_SIZES, IMAGE_SIZED } from './descriptor.ts';

/** sharp's default pixel limit (16383 × 16383); larger images are refused before decoding. */
export const PIXEL_LIMIT = 268_402_689;
const KEEPS_PROFILE = new Set(['jpg', 'png', 'tiff', 'webp', 'avif']);
const ANIMATED_TARGETS = new Set(['gif', 'webp']);
const EXT: Record<string, string> = {
  png: 'png',
  jpg: 'jpg',
  webp: 'webp',
  avif: 'avif',
  gif: 'gif',
  tiff: 'tif',
  bmp: 'bmp',
  ico: 'ico',
};

const COMPRESS_QUALITY: Record<string, Record<string, number>> = IMAGE_QUALITY;

interface Source {
  input: string | Buffer;
  meta: Metadata;
  /** Size after orientation, one frame. */
  width: number;
  height: number;
  pages: number;
  cmyk: boolean;
}

interface Plan {
  to: string;
  keepAnimation: boolean;
  quality: number;
  lossless: boolean;
  palette: boolean;
  colours: number;
  background: string;
  strip: boolean;
  density: number | undefined;
  /** Scale from the resize option, before any size-target scaling. */
  baseScale: number;
  pngEffort: 'normal' | 'max';
}

const str = (v: OptionValue | undefined, d: string) => (typeof v === 'string' ? v : d);
const num = (v: OptionValue | undefined, d: number) => (typeof v === 'number' ? v : d);
const bool = (v: OptionValue | undefined, d: boolean) => (typeof v === 'boolean' ? v : d);

function warn(code: Warning['code'], message: string): Warning {
  return { code, message };
}

export function mapSharpError(err: unknown): ConvertError {
  if (err instanceof ConvertError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/pixel limit/i.test(message)) {
    return new ConvertError('too-large', 'This image has too many pixels to convert safely.');
  }
  if (/ENOENT|EACCES|EPERM|EBUSY|no such file/i.test(message)) {
    return new ConvertError('input-unreadable', 'The file could not be read.');
  }
  return new ConvertError('input-corrupt', `The image could not be decoded: ${message}`);
}

/** Reads an input file, mapping a failure to a ConvertError. */
export async function readInput(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (err) {
    throw mapSharpError(err);
  }
}

async function loadSource(
  req: RunRequest,
  ctx: RunContext,
  density: number | undefined,
): Promise<Source> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  // sharp gets the bytes, not the path: libvips cannot open Windows paths over 260 characters,
  // reports a file locked by another program as undecodable, and can keep the file open.
  let input: string | Buffer;
  if (first.format === 'heic' || first.format === 'bmp') {
    input = await decodeToPng(first.path, first.format, req.stagingDir, ctx);
  } else if (first.format === 'ico') {
    const data = await readFile(first.path);
    const entry = largestEntry(readIcoDirectory(data));
    input = entry.isPng
      ? data.subarray(entry.offset, entry.offset + entry.size)
      : await decodeToPng(first.path, 'ico', req.stagingDir, ctx, { streamIndex: entry.index });
  } else {
    input = await readInput(first.path);
  }
  let meta: Metadata;
  try {
    meta = await sharp(input, {
      animated: true,
      limitInputPixels: false,
      ...(density ? { density } : {}),
    }).metadata();
  } catch (err) {
    throw mapSharpError(err);
  }
  const rawW = meta.width ?? 0;
  const rawH = meta.pageHeight ?? meta.height ?? 0;
  if (rawW === 0 || rawH === 0) throw new ConvertError('input-corrupt', 'The image has no pixels.');
  if (rawW * rawH > PIXEL_LIMIT) {
    throw new ConvertError(
      'too-large',
      `This image is ${rawW} × ${rawH} pixels, more than can be converted safely.`,
    );
  }
  const swap = (meta.orientation ?? 1) >= 5;
  return {
    input,
    meta,
    width: swap ? rawH : rawW,
    height: swap ? rawW : rawH,
    pages: meta.pages ?? 1,
    cmyk: meta.space === 'cmyk',
  };
}

function resizeScale(src: Source, options: RunRequest['options']): number {
  const mode = str(options.resize, 'none');
  if (mode === 'box') {
    const w = num(options.maxWidth, src.width);
    const h = num(options.maxHeight, src.height);
    return Math.min(1, w / src.width, h / src.height);
  }
  if (mode === 'percent') return num(options.percent, 100) / 100;
  return 1;
}

function dims(src: Source, scale: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(src.width * scale)),
    height: Math.max(1, Math.round(src.height * scale)),
  };
}

/** A sharp pipeline up to (not including) the encoder. */
function base(src: Source, plan: Plan, scale: number): Sharp {
  let img = sharp(src.input, {
    animated: plan.keepAnimation,
    limitInputPixels: PIXEL_LIMIT,
    autoOrient: true,
    ...(plan.density ? { density: plan.density } : {}),
  });
  const total = plan.baseScale * scale;
  if (total !== 1) {
    const d = dims(src, total);
    img = img.resize({ width: d.width, height: d.height, fit: 'fill' });
  }
  if (plan.to === 'jpg' || plan.to === 'bmp') img = img.flatten({ background: plan.background });
  if (src.cmyk) img = img.toColourspace('srgb');
  if (KEEPS_PROFILE.has(plan.to)) {
    if (!plan.strip) {
      img = src.cmyk ? img.keepExif().keepXmp() : img.keepMetadata();
    } else if (!src.cmyk) {
      img = img.keepIccProfile();
    }
  }
  return img;
}

function encode(
  img: Sharp,
  plan: Plan,
  quality = plan.quality,
  colours = plan.colours,
): Promise<Buffer> {
  switch (plan.to) {
    case 'jpg':
      return img.jpeg({ quality, chromaSubsampling: quality >= 90 ? '4:4:4' : '4:2:0' }).toBuffer();
    case 'webp':
      return img.webp({ quality, lossless: plan.lossless, effort: 4 }).toBuffer();
    case 'avif':
      return img.avif({ quality, lossless: plan.lossless, effort: 4 }).toBuffer();
    case 'png':
      return img
        .png({
          compressionLevel: 9,
          adaptiveFiltering: true,
          palette: plan.palette,
          ...(plan.palette ? { colours } : {}),
          effort: plan.pngEffort === 'max' ? 10 : 7,
        })
        .toBuffer();
    case 'gif':
      return img.gif({ colours, effort: 7 }).toBuffer();
    case 'tiff':
      return img.tiff({ compression: 'lzw' }).toBuffer();
    case 'bmp':
      return img.png().toBuffer();
    default:
      throw new ConvertError('unsupported-route', `Cannot write ${plan.to}.`);
  }
}

async function buildIco(
  src: Source,
  plan: Plan,
  options: RunRequest['options'],
  warnings: Warning[],
): Promise<Buffer> {
  const requested = parseIcoSizes(str(options.icoSizes, DEFAULT_ICO_SIZES));
  const upscale = bool(options.icoUpscale, false);
  const longest = Math.max(src.width, src.height) * plan.baseScale;
  let sizes = upscale ? requested : requested.filter((s) => s <= longest);
  const skipped = requested.filter((s) => !sizes.includes(s));
  if (sizes.length === 0) sizes = requested.slice(0, 1);
  if (sizes.length === 0) sizes = [Math.min(256, Math.max(1, Math.round(longest)))];
  const shown = skipped.filter((s) => !sizes.includes(s));
  if (shown.length > 0) {
    warnings.push(
      warn(
        'ico-size-skipped',
        `Sizes larger than the image were left out: ${shown.join(', ')} px.`,
      ),
    );
  }
  const images = [];
  for (const size of sizes) {
    const png = await sharp(src.input, {
      limitInputPixels: PIXEL_LIMIT,
      autoOrient: true,
      ...(plan.density ? { density: plan.density } : {}),
    })
      .resize({
        width: size,
        height: size,
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
    images.push({ width: size, height: size, png });
  }
  return writeIco(images);
}

async function run(req: RunRequest, ctx: RunContext): Promise<RunResult> {
  const first = req.inputs[0];
  if (!first) throw new ConvertError('internal', 'No input.');
  const compress = req.op === 'compress';
  const to = compress ? first.format : req.to;
  const o = req.options;
  const density = first.format === 'svg' ? num(o.density, 144) : undefined;
  const warnings: Warning[] = [];
  ctx.progress(null);
  const src = await loadSource(req, ctx, density);
  if (ctx.signal.aborted) throw new ConvertError('cancelled');

  const animatedSource = src.pages > 1 && (first.format === 'gif' || first.format === 'webp');
  const keepAnimation = animatedSource && ANIMATED_TARGETS.has(to);
  if (src.pages > 1 && !keepAnimation) {
    warnings.push(
      first.format === 'tiff' || first.format === 'heic' || first.format === 'ico'
        ? warn('first-page-only', `Only the first of ${src.pages} pages was converted.`)
        : warn(
            'first-frame-only',
            `Only the first of ${src.pages} frames was kept: ${to.toUpperCase()} cannot hold an animation.`,
          ),
    );
  }

  const level = levelOf(o.level);
  const png = PNG_LEVELS[level];
  const plan: Plan = {
    to,
    keepAnimation,
    quality: compress
      ? (COMPRESS_QUALITY[to]?.[level] ?? 75)
      : num(o.quality, to === 'avif' ? 55 : 82),
    lossless: !compress && bool(o.lossless, false),
    palette: compress ? to === 'png' && png.palette : bool(o.palette, false),
    colours: compress && to === 'png' ? png.colours : 256,
    background: str(o.background, '#ffffff'),
    strip: bool(o.stripMetadata, compress),
    density,
    baseScale: compress ? 1 : resizeScale(src, o),
    pngEffort: compress && level === 'light' ? 'max' : 'normal',
  };

  const inputBytes = (await stat(first.path)).size;
  let maxBytes: number | null = null;
  if (compress) {
    const mode = str(o.mode, 'level');
    if (mode === 'size') maxBytes = typeof o.maxBytes === 'number' ? o.maxBytes : null;
    if (mode === 'percent') maxBytes = percentTarget(inputBytes, num(o.percent, 50));
  } else if (IMAGE_SIZED.includes(to) && typeof o.maxBytes === 'number') {
    maxBytes = o.maxBytes;
  }

  let data: Buffer;
  try {
    if (to === 'ico') {
      data = await buildIco(src, plan, o, warnings);
    } else if (maxBytes !== null) {
      data = await fitToSize(src, plan, maxBytes, warnings);
    } else {
      data = await encode(base(src, plan, 1), plan);
    }
  } catch (err) {
    throw mapSharpError(err);
  }
  if (ctx.signal.aborted) throw new ConvertError('cancelled');

  if (compress && data.length >= inputBytes) {
    return { outputs: [], warnings: [], skipped: 'already-optimal' };
  }
  const out = join(req.stagingDir, `${req.baseName || 'output'}.${EXT[to] ?? to}`);
  if (to === 'bmp') await encodeBmp(data, out, req.stagingDir, ctx);
  else await writeFile(out, data);
  ctx.progress(1);
  return { outputs: [out], warnings };
}

async function fitToSize(
  src: Source,
  plan: Plan,
  maxBytes: number,
  warnings: Warning[],
): Promise<Buffer> {
  let buffer: Buffer;
  let fits: boolean;
  if (plan.to === 'png' || plan.to === 'gif') {
    const ladder =
      plan.to === 'png'
        ? [
            {
              label: 'lossless',
              encode: (s: number) =>
                encode(base(src, plan, s), { ...plan, palette: false, pngEffort: 'max' }),
            },
            ...[256, 128, 64].map((c) => ({
              label: `palette ${c}`,
              encode: (s: number) =>
                encode(base(src, plan, s), { ...plan, palette: true }, plan.quality, c),
            })),
          ]
        : [256, 128, 64].map((c) => ({
            label: `${c} colours`,
            encode: (s: number) => encode(base(src, plan, s), plan, plan.quality, c),
          }));
    const r = await fitLadder(ladder, maxBytes);
    buffer = r.buffer;
    fits = r.fits;
  } else {
    // A size target wins over the quality option.
    const r = await fitLossy(
      (q, s) => encode(base(src, { ...plan, lossless: false }, s), plan, q),
      maxBytes,
      {
        minScaleEdge: (s) => Math.min(src.width, src.height) * plan.baseScale * s >= 8,
      },
    );
    buffer = r.buffer;
    fits = r.fits;
  }
  if (!fits) {
    warnings.push(
      warn(
        'target-size-missed',
        `Could not get under ${formatBytes(maxBytes)}; the smallest result is ${formatBytes(buffer.length)}.`,
      ),
    );
  }
  return buffer;
}

export const imageRunner: ConverterRunner = { id: 'image', run };
