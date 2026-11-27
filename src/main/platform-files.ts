// File-system details that differ per platform.
import { join } from 'node:path';
import { run } from '../converters/lib/spawn.ts';

/** Give a folder the hidden attribute on Windows (dot-folders are already hidden elsewhere). */
export async function hideFolder(
  dir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform !== 'win32') return;
  const attrib = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'attrib.exe');
  await run(attrib, ['+h', dir], { timeoutMs: 5000 });
}

/** Folders on case-insensitive file systems compare names without case. */
export function isCaseInsensitive(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}
