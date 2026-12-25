// File-system details that differ per platform.
import { join } from 'node:path';
import { run } from '../converters/lib/spawn.ts';

/** Give a folder the hidden attribute on Windows (dot-folders are already hidden elsewhere). */
export async function hideFolder(dir: string): Promise<void> {
  if (process.platform !== 'win32') return;
  const attrib = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'attrib.exe');
  await run(attrib, ['+h', dir], { timeoutMs: 5000 });
}
