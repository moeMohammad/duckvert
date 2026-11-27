// The Compress levels per format, from CONVERSIONS.md section 4, in one place so the table and
// the code can be compared in one test (U-SIZ-16).
export type Level = 'light' | 'balanced' | 'strong';
export const LEVEL_IDS: readonly Level[] = ['light', 'balanced', 'strong'];

export function levelOf(v: unknown): Level {
  return LEVEL_IDS.find((l) => l === v) ?? 'balanced';
}

/** Lossy images: encoder quality. */
export const IMAGE_QUALITY: Record<'jpg' | 'webp' | 'avif', Record<Level, number>> = {
  jpg: { light: 85, balanced: 75, strong: 60 },
  webp: { light: 85, balanced: 75, strong: 60 },
  avif: { light: 60, balanced: 50, strong: 40 },
};

/** PNG: lossless at maximum effort, then palettes. */
export const PNG_LEVELS: Record<Level, { palette: boolean; colours: number }> = {
  light: { palette: false, colours: 256 },
  balanced: { palette: true, colours: 256 },
  strong: { palette: true, colours: 64 },
};

/**
 * GIF (ffmpeg): frame-rate cap, size factor and palette size. A fresh 256-colour palette
 * never made a GIF from a palette-aware encoder smaller in testing; 128 colours did.
 */
export const GIF_LEVELS: Record<Level, { fps: number | null; scale: number; colours: number }> = {
  light: { fps: null, scale: 1, colours: 128 },
  balanced: { fps: 15, scale: 0.8, colours: 128 },
  strong: { fps: 10, scale: 0.6, colours: 64 },
};

/** Video: the CRF quality preset of the Convert screen, and a height cap. */
export const VIDEO_LEVELS: Record<
  Level,
  { quality: 'high' | 'balanced' | 'small'; resolution: 'keep' | '720' }
> = {
  light: { quality: 'high', resolution: 'keep' },
  balanced: { quality: 'balanced', resolution: 'keep' },
  strong: { quality: 'small', resolution: '720' },
};

/** Lossy audio: bitrate in kbps. FLAC uses compression level 8 at every level. */
export const AUDIO_KBPS: Record<Level, number> = { light: 192, balanced: 128, strong: 96 };
export const FLAC_LEVEL = 8;

/** PDF: image resolution cap and JPEG quality. */
export const PDF_LEVELS: Record<Level, { dpi: number; quality: number }> = {
  light: { dpi: 150, quality: 80 },
  balanced: { dpi: 120, quality: 65 },
  strong: { dpi: 96, quality: 50 },
};
