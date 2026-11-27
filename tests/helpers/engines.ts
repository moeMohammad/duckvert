import { ffmpegLocation } from '../../src/main/engines/ffmpeg.ts';
import { REPO_ROOT } from './paths.ts';

/** The bundled ffmpeg for this platform, as the app uses it in development. */
export const FFMPEG = ffmpegLocation({
  isPackaged: false,
  resourcesPath: '',
  appPath: REPO_ROOT,
  platform: process.platform,
  arch: process.arch,
});
