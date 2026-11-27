// Pure builders for ffmpeg argument lists. Every list starts the same way so a crafted input
// cannot make ffmpeg read anything but local files, and stdin can never block it.
export const FFMPEG_PREFIX = [
  '-hide_banner',
  '-nostdin',
  '-y',
  '-protocol_whitelist',
  'file,pipe',
  '-progress',
  'pipe:1',
  '-nostats',
] as const;

export function ffmpegInput(input: string, extra: readonly string[] = []): string[] {
  return [...FFMPEG_PREFIX, ...extra, '-i', input];
}

/** ffprobe arguments for the JSON description of a file. */
export function ffprobeArgs(input: string): string[] {
  return [
    '-v',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    '-show_chapters',
    input,
  ];
}

/** The null output device: pass 1 of a two-pass encode writes nothing. */
export function nullDevice(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

/**
 * The demuxer for a detected input format. Forcing it keeps ffmpeg from treating a file as a
 * playlist (hls, concat) or an image sequence pattern, whatever its content claims.
 */
const DEMUXERS: Record<string, string[]> = {
  mp4: ['-f', 'mov'],
  mov: ['-f', 'mov'],
  m4a: ['-f', 'mov'],
  '3gp': ['-f', 'mov'],
  heic: ['-f', 'mov'],
  mkv: ['-f', 'matroska'],
  webm: ['-f', 'matroska'],
  avi: ['-f', 'avi'],
  flv: ['-f', 'flv'],
  wmv: ['-f', 'asf'],
  wma: ['-f', 'asf'],
  mpeg: ['-f', 'mpeg'],
  ts: ['-f', 'mpegts'],
  mp3: ['-f', 'mp3'],
  wav: ['-f', 'wav'],
  flac: ['-f', 'flac'],
  aac: ['-f', 'aac'],
  ogg: ['-f', 'ogg'],
  opus: ['-f', 'ogg'],
  aiff: ['-f', 'aiff'],
  gif: ['-f', 'gif'],
  ico: ['-f', 'ico'],
  png: ['-f', 'image2', '-pattern_type', 'none'],
  bmp: ['-f', 'image2', '-pattern_type', 'none'],
};

export function demuxerArgs(format: string): string[] {
  return DEMUXERS[format] ?? [];
}

/** Every ffmpeg run: the fixed prefix, the forced demuxer, then the input. */
export function ffmpegInputFor(input: string, format: string): string[] {
  return ffmpegInput(input, demuxerArgs(format));
}
