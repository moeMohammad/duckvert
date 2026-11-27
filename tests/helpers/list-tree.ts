import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** Recursive listing of files and folders (folders end in "/"), sorted, relative to `dir`. */
export async function listTree(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const e of entries) {
      const full = join(current, e.name);
      const rel = relative(dir, full).split('\\').join('/');
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        await walk(full);
      } else {
        out.push(rel);
      }
    }
  }
  await walk(dir);
  return out.sort();
}
