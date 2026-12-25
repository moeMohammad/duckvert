import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../helpers/paths.ts';
import { waitFor } from '../helpers/process.ts';

export interface PackagedApp {
  dir: string;
  executable: string;
  /** The binary that carries the fuse wire. */
  fuseBinary: string;
  resources: string;
}

/** The unpacked build from `electron-builder --dir` or `npm run dist`, if one exists. */
export function findPackagedApp(): PackagedApp | null {
  const dist = join(REPO_ROOT, 'dist');
  const candidates: PackagedApp[] = [
    {
      dir: join(dist, 'linux-unpacked'),
      executable: join(dist, 'linux-unpacked', 'duckvert'),
      fuseBinary: join(dist, 'linux-unpacked', 'duckvert'),
      resources: join(dist, 'linux-unpacked', 'resources'),
    },
    {
      dir: join(dist, 'win-unpacked'),
      executable: join(dist, 'win-unpacked', 'Duckvert.exe'),
      fuseBinary: join(dist, 'win-unpacked', 'Duckvert.exe'),
      resources: join(dist, 'win-unpacked', 'resources'),
    },
    {
      dir: join(dist, 'mac-arm64', 'Duckvert.app'),
      executable: join(dist, 'mac-arm64', 'Duckvert.app', 'Contents', 'MacOS', 'Duckvert'),
      fuseBinary: join(
        dist,
        'mac-arm64',
        'Duckvert.app',
        'Contents',
        'Frameworks',
        'Electron Framework.framework',
        'Electron Framework',
      ),
      resources: join(dist, 'mac-arm64', 'Duckvert.app', 'Contents', 'Resources'),
    },
  ];
  const platformDir = { linux: 'linux-unpacked', win32: 'win-unpacked', darwin: 'mac-arm64' }[
    process.platform as 'linux' | 'win32' | 'darwin'
  ];
  return (
    candidates.find((c) => c.dir.includes(platformDir ?? '?') && existsSync(c.executable)) ?? null
  );
}

export const NOT_BUILT =
  'no packaged app in dist/; run "npx electron-builder --dir" or "npm run dist" first';

/** Wait until the app's log has this text; false when the time runs out first. */
export function waitForLog(userData: string, text: string, timeoutMs = 30_000): Promise<boolean> {
  const log = join(userData, 'logs', 'main.log');
  return waitFor(() => existsSync(log) && readFileSync(log, 'utf8').includes(text), timeoutMs, 200);
}
