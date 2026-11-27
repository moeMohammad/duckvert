import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '../helpers/paths.ts';

export interface SourceFile {
  /** Repository-relative path with forward slashes. */
  rel: string;
  abs: string;
  text: string;
  isTest: boolean;
}

export function sourceFiles(root = 'src'): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (/\.(ts|tsx|mts|mjs|js)$/.test(e.name)) {
        const rel = relative(REPO_ROOT, abs).split('\\').join('/');
        out.push({
          rel,
          abs,
          text: readFileSync(abs, 'utf8'),
          isTest: /\.test\.tsx?$/.test(e.name),
        });
      }
    }
  };
  walk(join(REPO_ROOT, root));
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export interface ImportRef {
  specifier: string;
  typeOnly: boolean;
}

/** Static and dynamic import specifiers of a file. */
export function importsOf(text: string): ImportRef[] {
  const out: ImportRef[] = [];
  const stat = /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  for (const m of text.matchAll(stat)) {
    out.push({ specifier: m[3] ?? '', typeOnly: Boolean(m[2]) });
  }
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    out.push({ specifier: m[1] ?? '', typeOnly: false });
  }
  return out;
}

/** Package name of a bare specifier (`@scope/pkg/sub` → `@scope/pkg`); null for relative or node:. */
export function packageName(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:'))
    return null;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : (parts[0] ?? null);
}

/** Strip comments so policy greps do not trip over prose. */
export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}
