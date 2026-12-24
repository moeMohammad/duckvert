// macOS: mount the dmg read-only, copy the app bundle out with ditto, always detach. Used for
// the LibreOffice download and for Duckvert's own updates.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';

export function attachArgs(dmg: string, mountPoint: string): string[] {
  // The dmg was already verified by SHA-256 before extraction; -noverify avoids slow HFS CRC
  // checks that also flake under load on macOS VMs.
  return [
    'attach',
    '-nobrowse',
    '-readonly',
    '-noautoopen',
    '-noverify',
    '-mountpoint',
    mountPoint,
    dmg,
  ];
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
  const delaysMs = [1000, 2000, 3000, 5000];
  for (let attempt = 0; ; attempt++) {
    try {
      await runFn('/usr/bin/hdiutil', attachArgs(dmg, mountPoint), {
        signal,
        timeoutMs: 5 * 60_000,
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const delay = delaysMs[attempt];
      if (
        delay === undefined ||
        signal.aborted ||
        !/no mountable file systems|resource temporarily unavailable|resource busy/i.test(msg)
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delay));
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
  const rawMount = await mkdtemp(join(work, 'mnt-'));
  const mountPoint = await realpath(rawMount).catch(() => rawMount);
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
