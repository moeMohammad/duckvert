import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface HasAfter {
  after(fn: () => unknown): void;
}

/** A unique folder under the OS temp folder, removed when the test ends. */
export async function tempDir(t: HasAfter, prefix = 'duckvert-test-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  // Windows releases a file a moment after the process holding it exits; retry for ~3 s.
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }));
  return dir;
}
