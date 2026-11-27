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

/**
 * Highest quality in [min, max] whose output is ≤ maxBytes. The best quality is tried first,
 * so a generous target costs one encode; otherwise a binary search over the rest. With the
 * defaults this is at most 8 encodes. Results over the limit are never returned as `best`,
 * even when the encoder is not monotonic.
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
  const tryQ = async (q: number): Promise<boolean> => {
    const buffer = await encode(q);
    encodes++;
    const attempt = { buffer, quality: q, scale };
    if (!smallest || buffer.length < smallest.buffer.length) smallest = attempt;
    if (buffer.length <= maxBytes) {
      if (!best || q > best.quality) best = attempt;
      return true;
    }
    return false;
  };
  if (!(await tryQ(max))) {
    let lo = min;
    let hi = max - 1;
    while (lo <= hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (await tryQ(mid)) lo = mid + 1;
      else hi = mid - 1;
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
