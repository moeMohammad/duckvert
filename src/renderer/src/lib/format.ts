// Number and size formatting, and parsing of sizes typed by the user.
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
const FACTOR: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 ? 0 : v < 10 ? 1 : 0;
  return `${v.toFixed(digits)} ${UNITS[i]}`;
}

/** Percentage saved, clamped to 0–100. */
export function savedPercent(input: number, output: number): number {
  if (!(input > 0) || !Number.isFinite(output) || output < 0) return 0;
  return Math.min(100, Math.max(0, Math.round((1 - output / input) * 100)));
}

/**
 * Parse "25", "25 MB", "1.5GB", "800kb", "2,5 mb". A bare number means MB.
 * Returns bytes, or null when the text is not a positive size.
 */
export function parseSize(text: string): number | null {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([kmgt]?b)?\s*$/i.exec(text);
  if (!m) return null;
  const value = Number((m[1] ?? '').replace(',', '.'));
  const unit = (m[2] ?? 'MB').toLowerCase();
  const factor = FACTOR[unit];
  if (!factor || !(value > 0)) return null;
  const bytes = Math.round(value * factor);
  return bytes > 0 ? bytes : null;
}

/** Bytes back to text in the most natural unit. */
export function sizeText(bytes: number): string {
  const u = bytes >= 1024 ** 3 ? 'GB' : bytes >= 1024 ** 2 ? 'MB' : 'KB';
  const v = bytes / (FACTOR[u.toLowerCase()] ?? 1);
  const s = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
  return `${s} ${u}`;
}
