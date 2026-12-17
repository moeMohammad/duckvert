import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { FFMPEG } from './engines.ts';

// libvips' operation cache keeps files open, and Windows then refuses to delete a test's temp
// folder (EBUSY). sharp is one instance per process, so this covers every test that loads it.
sharp.cache(false);

export interface ImageProbe {
  format: string | undefined;
  width: number;
  height: number;
  channels: number;
  pages: number;
  hasAlpha: boolean;
  orientation: number | undefined;
  hasExif: boolean;
  hasIcc: boolean;
  hasXmp: boolean;
  density: number | undefined;
}

/** sharp reads most formats; BMP and ICO are decoded to PNG by the bundled ffmpeg first. */
export async function readableImage(file: string | Buffer): Promise<string | Buffer> {
  if (typeof file !== 'string') return file;
  if (!/\.(bmp|ico)$/i.test(file)) return readFile(file);
  const r = spawnSync(
    FFMPEG.ffmpeg,
    ['-v', 'error', '-i', file, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
    {
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (r.status !== 0) throw new Error(`ffmpeg could not decode ${file}: ${r.stderr}`);
  return r.stdout;
}

export async function probeImage(file: string): Promise<ImageProbe> {
  const m = await sharp(await readableImage(file), {
    animated: true,
    limitInputPixels: false,
  }).metadata();
  return {
    format: m.format,
    width: m.width ?? 0,
    height: m.pageHeight ?? m.height ?? 0,
    channels: m.channels ?? 0,
    pages: m.pages ?? 1,
    hasAlpha: m.hasAlpha ?? false,
    orientation: m.orientation,
    hasExif: m.exif !== undefined,
    hasIcc: m.icc !== undefined,
    hasXmp: m.xmp !== undefined,
    density: m.density,
  };
}

export interface StreamProbe {
  index: number;
  type: string;
  codec: string;
  width?: number;
  height?: number;
  frameRate?: number;
  sampleRate?: number;
  channels?: number;
  bitRate?: number;
  duration?: number;
  tags: Record<string, string>;
  disposition: Record<string, number>;
}

export interface MediaProbe {
  container: string;
  duration: number;
  size: number;
  bitRate: number;
  streams: StreamProbe[];
  tags: Record<string, string>;
  chapters: number;
  raw: unknown;
}

function rate(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const [n, d] = value.split('/').map(Number);
  if (n === undefined || !Number.isFinite(n)) return undefined;
  if (d === undefined) return n;
  return d === 0 ? undefined : n / d;
}

export function probeMedia(file: string): MediaProbe {
  const r = spawnSync(
    FFMPEG.ffprobe,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-show_chapters',
      file,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) throw new Error(`ffprobe failed for ${file}: ${r.stderr}`);
  const json = JSON.parse(r.stdout) as {
    format: Record<string, unknown>;
    streams: Record<string, unknown>[];
    chapters?: unknown[];
  };
  const fmt = json.format;
  let duration = Number(fmt.duration ?? 0);
  // Raw ADTS (.aac) has no duration header; ffprobe estimates duration from the initial bitrate,
  // which can drift by >0.2 s on VBR streams. Sum packet durations for the real length.
  if (String(fmt.format_name ?? '') === 'aac') {
    const pk = spawnSync(
      FFMPEG.ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'packet=duration_time',
        '-of',
        'csv=p=0',
        file,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    if (pk.status === 0) {
      const sum = pk.stdout
        .trim()
        .split(/\r?\n/)
        .reduce((a, b) => a + Number(b || 0), 0);
      if (sum > 0) duration = sum;
    }
  }
  return {
    container: String(fmt.format_name ?? ''),
    duration,
    size: Number(fmt.size ?? 0),
    bitRate: Number(fmt.bit_rate ?? 0),
    tags: (fmt.tags as Record<string, string>) ?? {},
    chapters: json.chapters?.length ?? 0,
    streams: json.streams.map((s) => ({
      index: Number(s.index),
      type: String(s.codec_type),
      codec: String(s.codec_name),
      width: s.width === undefined ? undefined : Number(s.width),
      height: s.height === undefined ? undefined : Number(s.height),
      frameRate: rate(s.avg_frame_rate) ?? rate(s.r_frame_rate),
      sampleRate: s.sample_rate === undefined ? undefined : Number(s.sample_rate),
      channels: s.channels === undefined ? undefined : Number(s.channels),
      bitRate: s.bit_rate === undefined ? undefined : Number(s.bit_rate),
      duration: s.duration === undefined ? undefined : Number(s.duration),
      tags: (s.tags as Record<string, string>) ?? {},
      disposition: (s.disposition as Record<string, number>) ?? {},
    })),
    raw: json,
  };
}

/** Mean absolute difference per channel (0–255) between two images of equal size. */
export async function pixelDiff(a: string | Buffer, b: string | Buffer): Promise<number> {
  const [ra, rb] = await Promise.all(
    [a, b].map(async (x) =>
      sharp(await readableImage(x))
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true }),
    ),
  );
  if (!ra || !rb) throw new Error('decode failed');
  if (ra.info.width !== rb.info.width || ra.info.height !== rb.info.height) {
    throw new Error(
      `size differs: ${ra.info.width}x${ra.info.height} vs ${rb.info.width}x${rb.info.height}`,
    );
  }
  let sum = 0;
  for (let i = 0; i < ra.data.length; i++) sum += Math.abs((ra.data[i] ?? 0) - (rb.data[i] ?? 0));
  return sum / ra.data.length;
}

export interface PdfProbe {
  pages: number;
  sizes: { width: number; height: number }[];
  text(page: number): string;
  allText(): string;
  imageCount(page: number): number;
  bytes: Buffer;
}

let pdfium: Promise<import('@hyzyla/pdfium').PDFiumLibrary> | null = null;

/** Page count, page sizes (points), text and image counts, via pdfium. */
export async function probePdf(file: string): Promise<PdfProbe> {
  const { readFileSync } = await import('node:fs');
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  pdfium ??= PDFiumLibrary.init();
  const lib = await pdfium;
  const bytes = readFileSync(file);
  const doc = await lib.loadDocument(new Uint8Array(bytes));
  try {
    const pages = doc.getPageCount();
    const sizes: { width: number; height: number }[] = [];
    const texts: string[] = [];
    const images: number[] = [];
    for (let i = 0; i < pages; i++) {
      const page = doc.getPage(i);
      const s = page.getOriginalSize();
      sizes.push({ width: s.originalWidth, height: s.originalHeight });
      texts.push(page.getText());
      let n = 0;
      for (const o of page.objects()) if (o.type === 'image') n++;
      images.push(n);
      page.close();
    }
    return {
      pages,
      sizes,
      text: (p) => texts[p] ?? '',
      allText: () => texts.join('\n'),
      imageCount: (p) => images[p] ?? 0,
      bytes,
    };
  } finally {
    doc.destroy();
  }
}
