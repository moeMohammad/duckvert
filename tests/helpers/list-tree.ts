import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** Recursive listing of files and folders (folders end in "/"), sorted, relative to `dir`. */
export async function listTree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .map((e) => {
      const rel = relative(dir, join(e.parentPath, e.name)).split('\\').join('/');
      return e.isDirectory() ? `${rel}/` : rel;
    })
    .sort();
}
