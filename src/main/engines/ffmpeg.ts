// Where the bundled ffmpeg lives. Never taken from PATH: the app only runs the binaries it ships.
import { join } from 'node:path';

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
