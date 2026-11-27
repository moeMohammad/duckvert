// Where the bundled ffmpeg lives. Never taken from PATH: the app only runs the binaries it ships.
import { join } from 'node:path';
import { run } from '../../converters/lib/spawn.ts';

export interface FfmpegLocation {
  root: string;
  ffmpeg: string;
  ffprobe: string;
}

export interface EngineEnv {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
  platform: NodeJS.Platform;
  arch: string;
}

export function ffmpegLocation(env: EngineEnv): FfmpegLocation {
  const root = env.isPackaged
    ? join(env.resourcesPath, 'ffmpeg')
    : join(env.appPath, 'resources', 'bin', `${env.platform}-${env.arch}`);
  const exe = env.platform === 'win32' ? '.exe' : '';
  return {
    root,
    ffmpeg: join(root, 'bin', `ffmpeg${exe}`),
    ffprobe: join(root, 'bin', `ffprobe${exe}`),
  };
}

let cachedVersion: Promise<string | null> | null = null;

/** "ffmpeg version n9.0.2-39-g7adfbe40dc-20261031 …" → "n9.0.2-39-g7adfbe40dc-20261031" */
export function ffmpegVersion(path: string): Promise<string | null> {
  cachedVersion ??= run(path, ['-hide_banner', '-version'], {
    captureStdout: true,
    timeoutMs: 5000,
  })
    .then((r) => /^ffmpeg version (\S+)/.exec(r.stdout)?.[1] ?? null)
    .catch(() => null);
  return cachedVersion;
}
