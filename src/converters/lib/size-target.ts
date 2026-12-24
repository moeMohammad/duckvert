// Landing under a maximum file size (IMPLEMENTATION.md section 13). The searches take encoder
// functions, so they are tested with fake encoders and used with sharp and ffmpeg.

export const QUALITY_MIN = 20;
export const QUALITY_MAX = 95;
export const MAX_SCALE_ROUNDS = 4;

export type QualityEncoder = (quality: number) => Promise<Buffer>;

export interface Attempt {
  buffer: Buffer;
  quality: number;
  scale: number;
}

export interface SearchResult {
  /** Highest quality that fits, if any did. */
  best: Attempt | null;
  /** Smallest result seen. */
  smallest: Attempt;
  encodes: number;
}

interface SizePoint {
  x: number;
  /** Natural log of size / limit: zero is exactly at the limit. */
  y: number;
}

// The log of an encoder's output size is close to a straight line over this axis: sizes climb
// slowly in the middle of the quality scale and steeply near 100.
const qualityAxis = (q: number) => -Math.log(101 - q);
const qualityAt = (x: number) => 101 - Math.exp(-x);
/** Slope assumed until one result under and one over the limit give the real one. */
const TYPICAL_SLOPE = 0.6;

/** The quality at which the size is expected to cross the limit. */
function crossing(under: SizePoint | null, over: SizePoint | null): number {
  if (!over) return QUALITY_MAX;
  const slope =
    under && over.y > under.y && over.x > under.x
      ? (over.y - under.y) / (over.x - under.x)
      : TYPICAL_SLOPE;
  return Math.floor(qualityAt(over.x - over.y / slope));
}

/**
 * Highest quality in [min, max] whose output is ≤ maxBytes. The best quality is tried first,
 * so a generous target costs one encode. After that each try goes where the sizes seen so far
 * say the limit is crossed, but never so far off centre that a plain binary search could not
 * finish the rest in the tries it would have left: with the defaults still at most 8 encodes,
 * usually 5, and 3 when nothing fits. Results over the limit are never returned as `best`, even
 * when the encoder is not monotonic.
 */
export async function searchQuality(
  encode: QualityEncoder,
  maxBytes: number,
  opts: { min?: number; max?: number; scale?: number } = {},
): Promise<SearchResult> {
  const min = opts.min ?? QUALITY_MIN;
  const max = opts.max ?? QUALITY_MAX;
  const scale = opts.scale ?? 1;
  let encodes = 0;
  let best: Attempt | null = null;
  let smallest: Attempt | null = null;
  let under: SizePoint | null = null;
  let over: SizePoint | null = null;
  const tryQ = async (q: number): Promise<boolean> => {
    const buffer = await encode(q);
    encodes++;
    const attempt = { buffer, quality: q, scale };
    if (!smallest || buffer.length < smallest.buffer.length) smallest = attempt;
    const point = { x: qualityAxis(q), y: Math.log(Math.max(1, buffer.length) / maxBytes) };
    if (buffer.length <= maxBytes) {
      if (!best || q > best.quality) best = attempt;
      under = point;
      return true;
    }
    over = point;
    return false;
  };
  if (!(await tryQ(max))) {
    let lo = min;
    let hi = max - 1;
    // Tries a binary search needs for [lo, hi]; each one left halves what may remain.
    let tries = Math.ceil(Math.log2(hi - lo + 2));
    while (lo <= hi) {
      tries--;
      const reach = 2 ** tries - 1;
      const guess = Math.max(lo, Math.min(hi, crossing(under, over)));
      const q = Math.min(lo + reach, Math.max(hi - reach, guess));
      if (await tryQ(q)) lo = q + 1;
      else hi = q - 1;
    }
  }
  if (!smallest) throw new Error('unreachable');
  return { best, smallest, encodes };
}

/** Scale factor for the next round: shrink area in proportion to the overshoot, with a margin. */
export function nextScale(scale: number, maxBytes: number, bytes: number): number {
  return scale * Math.sqrt(maxBytes / bytes) * 0.95;
}

export interface FitResult {
  buffer: Buffer;
  fits: boolean;
  quality: number | null;
  scale: number;
  encodes: number;
}

/**
 * Lossy images (jpg, webp, avif): search quality; if even the lowest quality is too big,
 * scale both dimensions down and search again, at most MAX_SCALE_ROUNDS times.
 */
export async function fitLossy(
  encodeAt: (quality: number, scale: number) => Promise<Buffer>,
  maxBytes: number,
  opts: { min?: number; max?: number; minScaleEdge?: (scale: number) => boolean } = {},
): Promise<FitResult> {
  let scale = 1;
  let encodes = 0;
  let smallest: Attempt | null = null;
  for (let round = 0; round <= MAX_SCALE_ROUNDS; round++) {
    const s = scale;
    const r = await searchQuality((q) => encodeAt(q, s), maxBytes, { ...opts, scale: s });
    encodes += r.encodes;
    if (!smallest || r.smallest.buffer.length < smallest.buffer.length) smallest = r.smallest;
    if (r.best)
      return { buffer: r.best.buffer, fits: true, quality: r.best.quality, scale: s, encodes };
    const next = nextScale(scale, maxBytes, r.smallest.buffer.length);
    if (opts.minScaleEdge && !opts.minScaleEdge(next)) break;
    scale = next;
  }
  if (!smallest) throw new Error('unreachable');
  return {
    buffer: smallest.buffer,
    fits: false,
    quality: smallest.quality,
    scale: smallest.scale,
    encodes,
  };
}

export interface LadderStep {
  label: string;
  encode(scale: number): Promise<Buffer>;
}

/**
 * Try fixed settings in order (PNG: lossless, palette 256/128/64; GIF: fewer colours), stop
 * at the first that fits; then shrink the last step's output, at most MAX_SCALE_ROUNDS times.
 */
export async function fitLadder(
  steps: readonly LadderStep[],
  maxBytes: number,
): Promise<{ buffer: Buffer; fits: boolean; step: string; scale: number; encodes: number }> {
  let encodes = 0;
  let smallest: { buffer: Buffer; step: string; scale: number } | null = null;
  const consider = (buffer: Buffer, step: string, scale: number) => {
    encodes++;
    if (!smallest || buffer.length < smallest.buffer.length) smallest = { buffer, step, scale };
    return buffer.length <= maxBytes;
  };
  for (const step of steps) {
    const buffer = await step.encode(1);
    if (consider(buffer, step.label, 1))
      return { buffer, fits: true, step: step.label, scale: 1, encodes };
  }
  const last = steps.at(-1);
  if (last) {
    let scale = 1;
    let bytes = (smallest as { buffer: Buffer } | null)?.buffer.length ?? maxBytes;
    for (let round = 0; round < MAX_SCALE_ROUNDS; round++) {
      scale = nextScale(scale, maxBytes, bytes);
      const buffer = await last.encode(scale);
      bytes = buffer.length;
      if (consider(buffer, last.label, scale))
        return { buffer, fits: true, step: last.label, scale, encodes };
    }
  }
  if (!smallest) throw new Error('no ladder steps');
  const s = smallest as { buffer: Buffer; step: string; scale: number };
  return { buffer: s.buffer, fits: false, step: s.step, scale: s.scale, encodes };
}

/** maxBytes for a Compress target given as a percentage of the input. */
export function percentTarget(inputBytes: number, percent: number): number {
  return Math.max(1, Math.floor((inputBytes * percent) / 100));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

// ---------- video and audio ----------

export const VIDEO_HEIGHTS = [1080, 720, 480, 360, 240] as const;
export const AUDIO_SHARE_LADDER = [128, 96, 64, 48] as const;
const CONTAINER_OVERHEAD = 0.97;

/** Bits per pixel per frame below which a codec visibly falls apart. */
export function bppThreshold(codec: string): number {
  return codec === 'h264' || codec === 'mpeg4' ? 0.04 : 0.03;
}

export interface VideoBudget {
  totalKbps: number;
  audioKbps: number;
  videoKbps: number;
}

/**
 * Split a size limit into video and audio bitrates. Audio gets at most 20% of the total,
 * snapped down to 128/96/64/48 kbps (48 is the floor).
 */
export function videoBudget(
  maxBytes: number,
  durationS: number,
  chosenAudioKbps: number,
  hasAudio: boolean,
): VideoBudget {
  if (!(durationS > 0)) throw new RangeError('duration must be positive');
  const totalKbps = ((maxBytes * 8) / durationS / 1000) * CONTAINER_OVERHEAD;
  if (!hasAudio) return { totalKbps, audioKbps: 0, videoKbps: totalKbps };
  const cap = Math.min(chosenAudioKbps, totalKbps * 0.2);
  const audioKbps =
    AUDIO_SHARE_LADDER.find((k) => k <= cap) ??
    AUDIO_SHARE_LADDER[AUDIO_SHARE_LADDER.length - 1] ??
    48;
  return { totalKbps, audioKbps, videoKbps: totalKbps - audioKbps };
}

/**
 * Highest height on the ladder (never above the source) whose bits-per-pixel stay above the
 * codec's threshold; never below 240 unless the source is smaller.
 */
export function pickHeight(
  videoKbps: number,
  srcWidth: number,
  srcHeight: number,
  fps: number,
  codec: string,
): number {
  const ladder = [srcHeight, ...VIDEO_HEIGHTS.filter((h) => h < srcHeight)];
  const threshold = bppThreshold(codec);
  for (const h of ladder) {
    const w = (h * srcWidth) / srcHeight;
    const bpp = (videoKbps * 1000) / (w * h * Math.max(1, fps));
    if (bpp >= threshold) return h;
  }
  return Math.min(srcHeight, 240);
}

/** The one correction after an encode that came out too big. */
export function correctedKbps(kbps: number, maxBytes: number, actualBytes: number): number {
  return ((kbps * maxBytes) / actualBytes) * CONTAINER_OVERHEAD;
}

/**
 * Encode at a bitrate; if the file is over the limit, encode once more at the corrected
 * bitrate. Never a third encode: the second result stands, fitting or not.
 */
export async function encodeToSize(
  encodeAt: (kbps: number) => Promise<number>,
  kbps: number,
  maxBytes: number,
): Promise<{ bytes: number; kbps: number; passes: 1 | 2; fits: boolean }> {
  const first = await encodeAt(kbps);
  if (first <= maxBytes) return { bytes: first, kbps, passes: 1, fits: true };
  const second = correctedKbps(kbps, maxBytes, first);
  const bytes = await encodeAt(second);
  return { bytes, kbps: second, passes: 2, fits: bytes <= maxBytes };
}

/** Bitrate for an audio-only size limit, snapped down to the codec's ladder, with a floor. */
export function audioKbpsFor(
  maxBytes: number,
  durationS: number,
  ladder: readonly number[],
  floor: number,
): number {
  if (!(durationS > 0)) throw new RangeError('duration must be positive');
  const kbps = ((maxBytes * 8) / durationS / 1000) * 0.98;
  const fit = ladder.find((k) => k <= kbps);
  return Math.max(floor, fit ?? floor);
}
