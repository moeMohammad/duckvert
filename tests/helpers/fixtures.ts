import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_DIR, GENERATED_FIXTURES_DIR, LOCAL_FIXTURES_DIR } from './paths.ts';

const DIRS = [FIXTURES_DIR, GENERATED_FIXTURES_DIR, LOCAL_FIXTURES_DIR];

/** Absolute path of a fixture: committed ones first, then generated, then local (git-ignored). */
export function fixture(name: string): string {
  for (const dir of DIRS) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Fixture "${name}" is missing. Run "npm run fixtures" to generate fixtures, or add the committed file.`,
  );
}

export function hasFixture(name: string): boolean {
  return DIRS.some((dir) => existsSync(join(dir, name)));
}
