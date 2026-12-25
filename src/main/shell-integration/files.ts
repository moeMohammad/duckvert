// Writing, checking and removing generated files, and quoting paths in them, shared by the Linux and macOS integrations.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Artefact } from './types.ts';

/** POSIX shell single quotes: the only character needing care is the quote itself. */
export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export async function writeArtefacts(artefacts: readonly Artefact[]): Promise<void> {
  for (const a of artefacts) {
    await mkdir(dirname(a.path), { recursive: true });
    await writeFile(a.path, a.content, { mode: a.mode });
  }
}

/** True when every file exists with exactly the expected content (so the right executable). */
export async function artefactsCurrent(artefacts: readonly Artefact[]): Promise<boolean> {
  if (artefacts.length === 0) return false;
  for (const a of artefacts) {
    try {
      if ((await readFile(a.path, 'utf8')) !== a.content) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function removeArtefacts(paths: readonly string[]): Promise<void> {
  for (const p of paths) await rm(p, { force: true, recursive: true });
}
