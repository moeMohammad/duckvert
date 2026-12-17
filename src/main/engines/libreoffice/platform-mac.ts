// macOS: mount the dmg read-only, copy the app bundle out with ditto, always detach.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { run } from '../../../converters/lib/spawn.ts';

export function attachArgs(dmg: string, mountPoint: string): string[] {
  return ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mountPoint, dmg];
}

/** macOS paths, built with path.posix so the argument list is the same on every OS. */
export function dittoArgs(mountPoint: string, target: string): string[] {
  return [posix.join(mountPoint, 'LibreOffice.app'), posix.join(target, 'LibreOffice.app')];
}

export function detachArgs(mountPoint: string): string[] {
  return ['detach', mountPoint, '-force'];
}

type RunFn = (
  command: string,
  args: string[],
  options?: Parameters<typeof run>[2],
) => Promise<unknown>;

export async function extractMac(
  dmg: string,
  target: string,
  work: string,
  signal: AbortSignal,
  runFn: RunFn = run,
): Promise<void> {
  await mkdir(work, { recursive: true });
  const mountPoint = await mkdtemp(join(work, 'mnt-'));
  await runFn('/usr/bin/hdiutil', attachArgs(dmg, mountPoint), { signal, timeoutMs: 5 * 60_000 });
  try {
    await runFn('/usr/bin/ditto', dittoArgs(mountPoint, target), {
      signal,
      timeoutMs: 15 * 60_000,
    });
  } finally {
    // Always detach, even when the copy failed or was cancelled.
    await runFn('/usr/bin/hdiutil', detachArgs(mountPoint), { timeoutMs: 60_000 }).catch(() => {});
    await rm(mountPoint, { recursive: true, force: true }).catch(() => {});
  }
}
