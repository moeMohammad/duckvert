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
