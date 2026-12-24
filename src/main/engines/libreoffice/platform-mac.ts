// macOS: mount the dmg read-only, copy the app bundle out with ditto, always detach. Used for
// the LibreOffice download and for Duckvert's own updates.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';

export function attachArgs(dmg: string, mountPoint: string): string[] {
  return ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mountPoint, dmg];
}

/** macOS paths, built with path.posix so the argument list is the same on every OS. */
export function dittoArgs(mountPoint: string, target: string, app = 'LibreOffice.app'): string[] {
  return [posix.join(mountPoint, app), posix.join(target, app)];
}

export function detachArgs(mountPoint: string): string[] {
  return ['detach', mountPoint, '-force'];
}

type RunFn = (
  command: string,
  args: string[],
  options?: Parameters<typeof run>[2],
) => Promise<unknown>;

async function attachWithRetry(
  dmg: string,
  mountPoint: string,
  signal: AbortSignal,
  runFn: RunFn,
): Promise<void> {
  // macOS diskarbitrationd can reject a DMG attach transiently right after another image op.
  for (let attempt = 1; ; attempt++) {
    try {
      await runFn('/usr/bin/hdiutil', attachArgs(dmg, mountPoint), {
        signal,
        timeoutMs: 5 * 60_000,
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        attempt >= 3 ||
        signal.aborted ||
        !/no mountable file systems|resource temporarily unavailable/i.test(msg)
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export async function extractMac(
  dmg: string,
  target: string,
  work: string,
  signal: AbortSignal,
  runFn: RunFn = run,
  /** The bundle to copy out: LibreOffice's, or Duckvert's own for an update. */
  app = 'LibreOffice.app',
): Promise<void> {
  await mkdir(work, { recursive: true });
  const mountPoint = await mkdtemp(join(work, 'mnt-'));
  await attachWithRetry(dmg, mountPoint, signal, runFn);
  try {
    await runFn('/usr/bin/ditto', dittoArgs(mountPoint, target, app), {
      signal,
      timeoutMs: 15 * 60_000,
    });
  } finally {
    // Always detach, even when the copy failed or was cancelled.
    await runFn('/usr/bin/hdiutil', detachArgs(mountPoint), { timeoutMs: 60_000 }).catch(() => {});
    await rm(mountPoint, { recursive: true, force: true }).catch(() => {});
  }
}
